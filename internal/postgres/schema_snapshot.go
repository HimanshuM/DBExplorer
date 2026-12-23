package postgres

import (
	"cmp"
	"context"
	"fmt"
	"slices"

	"dbx/internal/domain"

	"github.com/jackc/pgx/v5"
)

// notExtensionMember leaves out objects that belong to an extension: the
// extension creates them, so they are not the schema's own.
const notExtensionMember = `not exists (select 1 from pg_depend d where d.classid = %s::regclass and d.objid = %s and d.deptype = 'e')`

// SchemaSnapshot reads the structure of the database's user schemas. It runs
// in one read-only, repeatable-read transaction, so it sees one moment, with
// search_path set to pg_catalog so every definition names its schemas.
func (e *Explorer) SchemaSnapshot(ctx context.Context, database string) (domain.SchemaSnapshot, error) {
	conn, err := e.open(ctx, database)
	if err != nil {
		return domain.SchemaSnapshot{}, err
	}
	defer conn.Close(ctx)

	tx, err := conn.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return domain.SchemaSnapshot{}, fmt.Errorf("begin schema snapshot: %w", err)
	}
	defer tx.Rollback(context.Background()) //nolint:errcheck // read-only
	if _, err := tx.Exec(ctx, "set local search_path = pg_catalog"); err != nil {
		return domain.SchemaSnapshot{}, fmt.Errorf("set search_path: %w", err)
	}

	snapshot := domain.SchemaSnapshot{
		Schemas: []string{}, Enums: []domain.SnapshotEnum{}, Sequences: []domain.SnapshotSequence{},
		Tables: []domain.SnapshotTable{}, Views: []domain.SnapshotView{},
	}
	if err := tx.QueryRow(ctx, "select current_setting('server_version')").Scan(&snapshot.ServerVersion); err != nil {
		return domain.SchemaSnapshot{}, fmt.Errorf("read the server version: %w", err)
	}

	steps := []struct {
		what string
		read func(context.Context, pgx.Tx, *domain.SchemaSnapshot) error
	}{
		{"schemas", readSnapshotSchemas},
		{"enum types", readSnapshotEnums},
		{"sequences", readSnapshotSequences},
		{"tables and views", readSnapshotRelations},
	}
	for _, step := range steps {
		if err := step.read(ctx, tx, &snapshot); err != nil {
			return domain.SchemaSnapshot{}, fmt.Errorf("read %s: %w", step.what, err)
		}
	}
	return snapshot, nil
}

// userSchemas is the condition on n (pg_namespace) for the schemas compared.
var userSchemas = `n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and ` +
	fmt.Sprintf(notExtensionMember, "'pg_namespace'", "n.oid")

func readSnapshotSchemas(ctx context.Context, tx pgx.Tx, snapshot *domain.SchemaSnapshot) error {
	rows, err := tx.Query(ctx, `select n.nspname from pg_namespace n where `+userSchemas+` order by 1`)
	if err != nil {
		return err
	}
	snapshot.Schemas, err = pgx.CollectRows(rows, pgx.RowTo[string])
	return err
}

func readSnapshotEnums(ctx context.Context, tx pgx.Tx, snapshot *domain.SchemaSnapshot) error {
	rows, err := tx.Query(ctx, `
select n.nspname, t.typname, array(select e.enumlabel from pg_enum e where e.enumtypid = t.oid order by e.enumsortorder)
from pg_type t
join pg_namespace n on n.oid = t.typnamespace
where t.typtype = 'e' and `+userSchemas+` and `+fmt.Sprintf(notExtensionMember, "'pg_type'", "t.oid")+`
order by 1, 2`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var enum domain.SnapshotEnum
		if err := rows.Scan(&enum.Schema, &enum.Name, &enum.Labels); err != nil {
			rows.Close()
			return err
		}
		snapshot.Enums = append(snapshot.Enums, enum)
	}
	rows.Close()
	return rows.Err()
}

func readSnapshotSequences(ctx context.Context, tx pgx.Tx, snapshot *domain.SchemaSnapshot) error {
	// An identity column's sequence (deptype 'i') is part of the column.
	rows, err := tx.Query(ctx, `
select n.nspname, c.relname, format_type(s.seqtypid, null), s.seqstart, s.seqincrement, s.seqmin, s.seqmax, s.seqcache, s.seqcycle,
       coalesce(owner.relname, ''), coalesce(owner.attname, '')
from pg_sequence s
join pg_class c on c.oid = s.seqrelid
join pg_namespace n on n.oid = c.relnamespace
left join lateral (
  select t.relname, a.attname
  from pg_depend d
  join pg_class t on t.oid = d.refobjid
  join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
  where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.refclassid = 'pg_class'::regclass and d.deptype = 'a'
  limit 1
) owner on true
where `+userSchemas+` and `+fmt.Sprintf(notExtensionMember, "'pg_class'", "c.oid")+`
  and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'i')
order by 1, 2`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var sequence domain.SnapshotSequence
		if err := rows.Scan(&sequence.Schema, &sequence.Name, &sequence.DataType, &sequence.Start, &sequence.Increment,
			&sequence.Min, &sequence.Max, &sequence.Cache, &sequence.Cycle, &sequence.OwnedByTable, &sequence.OwnedByColumn); err != nil {
			rows.Close()
			return err
		}
		snapshot.Sequences = append(snapshot.Sequences, sequence)
	}
	rows.Close()
	return rows.Err()
}

func readSnapshotRelations(ctx context.Context, tx pgx.Tx, snapshot *domain.SchemaSnapshot) error {
	rows, err := tx.Query(ctx, `
select c.oid, n.nspname, c.relname, c.relkind::text,
       coalesce(pg_get_partkeydef(c.oid), ''),
       coalesce((select quote_ident(pn.nspname) || '.' || quote_ident(pc.relname) from pg_inherits i
                 join pg_class pc on pc.oid = i.inhparent join pg_namespace pn on pn.oid = pc.relnamespace
                 where c.relispartition and i.inhrelid = c.oid), ''),
       coalesce(case when c.relispartition then pg_get_expr(c.relpartbound, c.oid) end, ''),
       coalesce(case when c.relkind in ('v', 'm') then pg_get_viewdef(c.oid, true) end, '')
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p', 'v', 'm') and `+userSchemas+` and `+fmt.Sprintf(notExtensionMember, "'pg_class'", "c.oid")+`
order by c.oid`) // creation order: a view comes after the views it reads
	if err != nil {
		return err
	}
	tables := map[uint32]int{}
	views := map[uint32]int{}
	var oids []uint32
	for rows.Next() {
		var oid uint32
		var schema, name, kind, partitionKey, partitionOf, bound, viewDef string
		if err := rows.Scan(&oid, &schema, &name, &kind, &partitionKey, &partitionOf, &bound, &viewDef); err != nil {
			rows.Close()
			return err
		}
		oids = append(oids, oid)
		switch kind {
		case "v", "m":
			views[oid] = len(snapshot.Views)
			snapshot.Views = append(snapshot.Views, domain.SnapshotView{
				Schema: schema, Name: name, Materialized: kind == "m", Definition: viewDef,
				Indexes: []domain.SnapshotIndex{}, Reads: []domain.SnapshotRef{},
			})
		default:
			tables[oid] = len(snapshot.Tables)
			snapshot.Tables = append(snapshot.Tables, domain.SnapshotTable{
				Schema: schema, Name: name, PartitionKey: partitionKey, PartitionOf: partitionOf, PartitionBound: bound,
				Columns: []domain.SnapshotColumn{}, Constraints: []domain.SnapshotConstraint{}, Indexes: []domain.SnapshotIndex{},
			})
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	// Tables by name; views stay in creation order (see above), which a
	// script creating them can follow. Positions are by OID, so re-index.
	sortedTables := slices.Clone(snapshot.Tables)
	slices.SortStableFunc(sortedTables, func(a, b domain.SnapshotTable) int {
		return cmp.Or(cmp.Compare(a.Schema, b.Schema), cmp.Compare(a.Name, b.Name))
	})
	position := make(map[string]int, len(sortedTables))
	for i, table := range sortedTables {
		position[table.Schema+"\x00"+table.Name] = i
	}
	for oid, index := range tables {
		table := snapshot.Tables[index]
		tables[oid] = position[table.Schema+"\x00"+table.Name]
	}
	snapshot.Tables = sortedTables
	if len(oids) == 0 {
		return nil
	}

	// Columns of tables; a partition's come from its parent.
	rows, err = tx.Query(ctx, `
select a.attrelid, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
       coalesce(pg_get_expr(ad.adbin, ad.adrelid), ''), a.attidentity::text, a.attgenerated <> '',
       coalesce(case when a.attcollation <> t.typcollation then co.collname end, '')
from pg_attribute a
join pg_class c on c.oid = a.attrelid
join pg_type t on t.oid = a.atttypid
left join pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
left join pg_collation co on co.oid = a.attcollation
where a.attrelid = any($1) and c.relkind in ('r', 'p') and not c.relispartition and a.attnum > 0 and not a.attisdropped
order by a.attrelid, a.attnum`, oids)
	if err != nil {
		return err
	}
	for rows.Next() {
		var oid uint32
		var column domain.SnapshotColumn
		if err := rows.Scan(&oid, &column.Name, &column.Type, &column.NotNull, &column.Default, &column.Identity, &column.Generated, &column.Collation); err != nil {
			rows.Close()
			return err
		}
		table := &snapshot.Tables[tables[oid]]
		table.Columns = append(table.Columns, column)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	// A table's own constraints: not the copies a partition gets from its
	// parent, nor ones inherited, nor NOT NULL (part of the column).
	rows, err = tx.Query(ctx, `
select conrelid, conname, contype::text, pg_get_constraintdef(oid)
from pg_constraint
where conrelid = any($1) and contype in ('p', 'u', 'c', 'f', 'x') and conparentid = 0 and conislocal
order by conrelid, conname`, oids)
	if err != nil {
		return err
	}
	for rows.Next() {
		var oid uint32
		var constraint domain.SnapshotConstraint
		if err := rows.Scan(&oid, &constraint.Name, &constraint.Type, &constraint.Definition); err != nil {
			rows.Close()
			return err
		}
		if index, ok := tables[oid]; ok {
			table := &snapshot.Tables[index]
			table.Constraints = append(table.Constraints, constraint)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	// What each view reads, from its rewrite rule's dependencies: a column
	// each (refobjsubid), or the whole row (0, then no columns are listed).
	rows, err = tx.Query(ctx, `
select w.ev_class, rn.nspname, r.relname,
       case when bool_or(d.refobjsubid = 0) then '{}'::text[]
            else array_agg(distinct a.attname::text order by a.attname::text) end
from pg_rewrite w
join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = w.oid and d.refclassid = 'pg_class'::regclass
join pg_class r on r.oid = d.refobjid
join pg_namespace rn on rn.oid = r.relnamespace
left join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid and d.refobjsubid > 0
where w.ev_class = any($1) and d.refobjid <> w.ev_class
group by 1, 2, 3
order by 1, 2, 3`, oids)
	if err != nil {
		return err
	}
	for rows.Next() {
		var oid uint32
		var ref domain.SnapshotRef
		if err := rows.Scan(&oid, &ref.Schema, &ref.Name, &ref.Columns); err != nil {
			rows.Close()
			return err
		}
		if position, ok := views[oid]; ok {
			view := &snapshot.Views[position]
			view.Reads = append(view.Reads, ref)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	// Indexes not made by a constraint, nor attached to a parent's index.
	rows, err = tx.Query(ctx, `
select i.indrelid, ic.relname, pg_get_indexdef(i.indexrelid)
from pg_index i
join pg_class ic on ic.oid = i.indexrelid
where i.indrelid = any($1) and not ic.relispartition
  and not exists (select 1 from pg_constraint k where k.conindid = i.indexrelid and k.contype in ('p', 'u', 'x'))
order by i.indrelid, ic.relname`, oids)
	if err != nil {
		return err
	}
	for rows.Next() {
		var oid uint32
		var index domain.SnapshotIndex
		if err := rows.Scan(&oid, &index.Name, &index.Definition); err != nil {
			rows.Close()
			return err
		}
		if position, ok := tables[oid]; ok {
			table := &snapshot.Tables[position]
			table.Indexes = append(table.Indexes, index)
		} else if position, ok := views[oid]; ok {
			view := &snapshot.Views[position]
			view.Indexes = append(view.Indexes, index)
		}
	}
	rows.Close()
	return rows.Err()
}
