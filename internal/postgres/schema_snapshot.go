package postgres

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"

	"dbx/internal/domain"

	"github.com/jackc/pgx/v5"
)

// notExtensionMember leaves out objects that belong to an extension: the
// extension creates them, so they are not the schema's own.
const notExtensionMember = `not exists (select 1 from pg_depend d where d.classid = %s::regclass and d.objid = %s and d.deptype = 'e')`

// grantsOf is a SQL expression for an object's grants, as text[] of
// grantee, privilege and grantable joined by chr(31) (see parseGrants). An
// object with no privileges set has its kind's defaults (acldefault): "never
// granted" and "granted the defaults" then compare the same. The owner's own
// privileges are left out.
func grantsOf(acl, owner, kind string) string {
	return fmt.Sprintf(`coalesce((
  select array_agg(case when g.grantee = 0 then 'PUBLIC' else pg_get_userbyid(g.grantee) end
                   || chr(31) || g.privilege_type || chr(31) || g.is_grantable::text)
  from aclexplode(coalesce(%[1]s, acldefault('%[3]s', %[2]s))) g
  where g.grantee <> %[2]s), '{}')`, acl, owner, kind)
}

func parseGrants(encoded []string) []domain.SnapshotGrant {
	grants := make([]domain.SnapshotGrant, 0, len(encoded))
	for _, item := range encoded {
		parts := strings.Split(item, "\x1f")
		if len(parts) != 3 {
			continue
		}
		grants = append(grants, domain.SnapshotGrant{Grantee: parts[0], Privilege: parts[1], Grantable: parts[2] == "true"})
	}
	slices.SortFunc(grants, func(a, b domain.SnapshotGrant) int {
		return cmp.Or(cmp.Compare(a.Grantee, b.Grantee), cmp.Compare(a.Privilege, b.Privilege))
	})
	return grants
}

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
		Schemas: []domain.SnapshotSchema{}, Enums: []domain.SnapshotEnum{}, Domains: []domain.SnapshotDomain{},
		Composites: []domain.SnapshotComposite{}, Sequences: []domain.SnapshotSequence{}, Functions: []domain.SnapshotFunction{},
		Tables: []domain.SnapshotTable{}, Views: []domain.SnapshotView{}, Roles: []string{},
	}
	var versionNum int
	if err := tx.QueryRow(ctx, "select current_setting('server_version'), current_setting('server_version_num')::int").
		Scan(&snapshot.ServerVersion, &versionNum); err != nil {
		return domain.SchemaSnapshot{}, fmt.Errorf("read the server version: %w", err)
	}

	steps := []struct {
		what string
		read func(context.Context, pgx.Tx, *domain.SchemaSnapshot, int) error
	}{
		{"roles", readSnapshotRoles},
		{"schemas", readSnapshotSchemas},
		{"enum types", readSnapshotEnums},
		{"domains", readSnapshotDomains},
		{"composite types", readSnapshotComposites},
		{"sequences", readSnapshotSequences},
		{"functions", readSnapshotFunctions},
		{"tables and views", readSnapshotRelations},
	}
	for _, step := range steps {
		if err := step.read(ctx, tx, &snapshot, versionNum); err != nil {
			return domain.SchemaSnapshot{}, fmt.Errorf("read %s: %w", step.what, err)
		}
	}
	return snapshot, nil
}

// userSchemas is the condition on n (pg_namespace) for the schemas compared.
var userSchemas = `n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and ` +
	fmt.Sprintf(notExtensionMember, "'pg_namespace'", "n.oid")

func readSnapshotRoles(ctx context.Context, tx pgx.Tx, snapshot *domain.SchemaSnapshot, _ int) error {
	rows, err := tx.Query(ctx, `select rolname::text from pg_roles order by 1`)
	if err != nil {
		return err
	}
	snapshot.Roles, err = pgx.CollectRows(rows, pgx.RowTo[string])
	return err
}

func readSnapshotSchemas(ctx context.Context, tx pgx.Tx, snapshot *domain.SchemaSnapshot, _ int) error {
	rows, err := tx.Query(ctx, `
select n.nspname, coalesce(obj_description(n.oid, 'pg_namespace'), ''), `+grantsOf("n.nspacl", "n.nspowner", "n")+`
from pg_namespace n where `+userSchemas+` order by 1`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var schema domain.SnapshotSchema
		var grants []string
		if err := rows.Scan(&schema.Name, &schema.Comment, &grants); err != nil {
			rows.Close()
			return err
		}
		schema.Grants = parseGrants(grants)
		snapshot.Schemas = append(snapshot.Schemas, schema)
	}
	rows.Close()
	return rows.Err()
}

// userTypes is the condition on t (pg_type) and n for the types compared.
var userTypes = userSchemas + ` and ` + fmt.Sprintf(notExtensionMember, "'pg_type'", "t.oid")

func readSnapshotEnums(ctx context.Context, tx pgx.Tx, snapshot *domain.SchemaSnapshot, _ int) error {
	rows, err := tx.Query(ctx, `
select n.nspname, t.typname, array(select e.enumlabel from pg_enum e where e.enumtypid = t.oid order by e.enumsortorder),
       coalesce(obj_description(t.oid, 'pg_type'), ''), `+grantsOf("t.typacl", "t.typowner", "T")+`
from pg_type t
join pg_namespace n on n.oid = t.typnamespace
where t.typtype = 'e' and `+userTypes+`
order by 1, 2`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var enum domain.SnapshotEnum
		var grants []string
		if err := rows.Scan(&enum.Schema, &enum.Name, &enum.Labels, &enum.Comment, &grants); err != nil {
			rows.Close()
			return err
		}
		enum.Grants = parseGrants(grants)
		snapshot.Enums = append(snapshot.Enums, enum)
	}
	rows.Close()
	return rows.Err()
}

func readSnapshotDomains(ctx context.Context, tx pgx.Tx, snapshot *domain.SchemaSnapshot, _ int) error {
	rows, err := tx.Query(ctx, `
select n.nspname, t.typname, format_type(t.typbasetype, t.typtypmod),
       coalesce(case when t.typcollation <> b.typcollation then co.collname end, ''),
       coalesce(t.typdefault, ''), t.typnotnull,
       coalesce((select array_agg(k.conname::text || chr(31) || pg_get_constraintdef(k.oid) || chr(31) || coalesce(obj_description(k.oid, 'pg_constraint'), '') order by k.conname)
                 from pg_constraint k where k.contypid = t.oid and k.contype = 'c'), '{}'),
       coalesce(obj_description(t.oid, 'pg_type'), ''), `+grantsOf("t.typacl", "t.typowner", "T")+`
from pg_type t
join pg_namespace n on n.oid = t.typnamespace
join pg_type b on b.oid = t.typbasetype
left join pg_collation co on co.oid = t.typcollation
where t.typtype = 'd' and `+userTypes+`
order by 1, 2`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var d domain.SnapshotDomain
		var constraints, grants []string
		if err := rows.Scan(&d.Schema, &d.Name, &d.BaseType, &d.Collation, &d.Default, &d.NotNull, &constraints, &d.Comment, &grants); err != nil {
			rows.Close()
			return err
		}
		d.Constraints = []domain.SnapshotConstraint{}
		for _, item := range constraints {
			if parts := strings.SplitN(item, "\x1f", 3); len(parts) == 3 {
				d.Constraints = append(d.Constraints, domain.SnapshotConstraint{Name: parts[0], Type: "c", Definition: parts[1], Comment: parts[2]})
			}
		}
		d.Grants = parseGrants(grants)
		snapshot.Domains = append(snapshot.Domains, d)
	}
	rows.Close()
	return rows.Err()
}

func readSnapshotComposites(ctx context.Context, tx pgx.Tx, snapshot *domain.SchemaSnapshot, _ int) error {
	rows, err := tx.Query(ctx, `
select n.nspname, t.typname,
       coalesce((select array_agg(a.attname::text || chr(31) || format_type(a.atttypid, a.atttypmod) || chr(31)
                                  || coalesce(case when a.attcollation <> at.typcollation then co.collname::text end, '') order by a.attnum)
                 from pg_attribute a
                 join pg_type at on at.oid = a.atttypid
                 left join pg_collation co on co.oid = a.attcollation
                 where a.attrelid = t.typrelid and a.attnum > 0 and not a.attisdropped), '{}'),
       coalesce(obj_description(t.oid, 'pg_type'), ''), `+grantsOf("t.typacl", "t.typowner", "T")+`
from pg_type t
join pg_namespace n on n.oid = t.typnamespace
join pg_class c on c.oid = t.typrelid
where t.typtype = 'c' and c.relkind = 'c' and `+userTypes+`
order by 1, 2`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var composite domain.SnapshotComposite
		var attributes, grants []string
		if err := rows.Scan(&composite.Schema, &composite.Name, &attributes, &composite.Comment, &grants); err != nil {
			rows.Close()
			return err
		}
		composite.Attributes = []domain.SnapshotColumn{}
		for _, item := range attributes {
			if parts := strings.SplitN(item, "\x1f", 3); len(parts) == 3 {
				composite.Attributes = append(composite.Attributes, domain.SnapshotColumn{Name: parts[0], Type: parts[1], Collation: parts[2]})
			}
		}
		composite.Grants = parseGrants(grants)
		snapshot.Composites = append(snapshot.Composites, composite)
	}
	rows.Close()
	return rows.Err()
}

func readSnapshotSequences(ctx context.Context, tx pgx.Tx, snapshot *domain.SchemaSnapshot, _ int) error {
	// An identity column's sequence (deptype 'i') is part of the column.
	rows, err := tx.Query(ctx, `
select n.nspname, c.relname, format_type(s.seqtypid, null), s.seqstart, s.seqincrement, s.seqmin, s.seqmax, s.seqcache, s.seqcycle,
       coalesce(owner.relname, ''), coalesce(owner.attname, ''),
       coalesce(obj_description(c.oid, 'pg_class'), ''), `+grantsOf("c.relacl", "c.relowner", "s")+`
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
		var grants []string
		if err := rows.Scan(&sequence.Schema, &sequence.Name, &sequence.DataType, &sequence.Start, &sequence.Increment,
			&sequence.Min, &sequence.Max, &sequence.Cache, &sequence.Cycle, &sequence.OwnedByTable, &sequence.OwnedByColumn,
			&sequence.Comment, &grants); err != nil {
			rows.Close()
			return err
		}
		sequence.Grants = parseGrants(grants)
		snapshot.Sequences = append(snapshot.Sequences, sequence)
	}
	rows.Close()
	return rows.Err()
}

// readSnapshotFunctions reads functions and procedures; aggregates (which
// pg_get_functiondef can't print) are left out.
func readSnapshotFunctions(ctx context.Context, tx pgx.Tx, snapshot *domain.SchemaSnapshot, _ int) error {
	rows, err := tx.Query(ctx, `
select n.nspname, p.proname, p.prokind::text, oidvectortypes(p.proargtypes), pg_get_function_identity_arguments(p.oid),
       coalesce(pg_get_function_result(p.oid), ''), pg_get_functiondef(p.oid),
       coalesce(obj_description(p.oid, 'pg_proc'), ''), `+grantsOf("p.proacl", "p.proowner", "f")+`
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where p.prokind in ('f', 'p', 'w') and `+userSchemas+` and `+fmt.Sprintf(notExtensionMember, "'pg_proc'", "p.oid")+`
order by 1, 2, 4`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var function domain.SnapshotFunction
		var grants []string
		if err := rows.Scan(&function.Schema, &function.Name, &function.Kind, &function.Signature, &function.Arguments,
			&function.Result, &function.Definition, &function.Comment, &grants); err != nil {
			rows.Close()
			return err
		}
		function.Definition = strings.TrimRight(function.Definition, " \t\r\n")
		function.Grants = parseGrants(grants)
		snapshot.Functions = append(snapshot.Functions, function)
	}
	rows.Close()
	return rows.Err()
}

func readSnapshotRelations(ctx context.Context, tx pgx.Tx, snapshot *domain.SchemaSnapshot, versionNum int) error {
	rows, err := tx.Query(ctx, `
select c.oid, n.nspname, c.relname, c.relkind::text,
       coalesce(pg_get_partkeydef(c.oid), ''),
       coalesce((select quote_ident(pn.nspname) || '.' || quote_ident(pc.relname) from pg_inherits i
                 join pg_class pc on pc.oid = i.inhparent join pg_namespace pn on pn.oid = pc.relnamespace
                 where c.relispartition and i.inhrelid = c.oid), ''),
       coalesce(case when c.relispartition then pg_get_expr(c.relpartbound, c.oid) end, ''),
       coalesce(case when c.relkind in ('v', 'm') then pg_get_viewdef(c.oid, true) end, ''),
       coalesce(obj_description(c.oid, 'pg_class'), ''), `+grantsOf("c.relacl", "c.relowner", "r")+`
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
		var schema, name, kind, partitionKey, partitionOf, bound, viewDef, comment string
		var grants []string
		if err := rows.Scan(&oid, &schema, &name, &kind, &partitionKey, &partitionOf, &bound, &viewDef, &comment, &grants); err != nil {
			rows.Close()
			return err
		}
		oids = append(oids, oid)
		switch kind {
		case "v", "m":
			views[oid] = len(snapshot.Views)
			snapshot.Views = append(snapshot.Views, domain.SnapshotView{
				Schema: schema, Name: name, Materialized: kind == "m", Definition: viewDef,
				Indexes: []domain.SnapshotIndex{}, Reads: []domain.SnapshotRef{}, Comment: comment, Grants: parseGrants(grants),
			})
		default:
			tables[oid] = len(snapshot.Tables)
			snapshot.Tables = append(snapshot.Tables, domain.SnapshotTable{
				Schema: schema, Name: name, PartitionKey: partitionKey, PartitionOf: partitionOf, PartitionBound: bound,
				Columns: []domain.SnapshotColumn{}, Constraints: []domain.SnapshotConstraint{}, Indexes: []domain.SnapshotIndex{},
				Triggers: []domain.SnapshotTrigger{}, Comment: comment, Grants: parseGrants(grants),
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
       coalesce(case when a.attcollation <> t.typcollation then co.collname end, ''),
       coalesce(col_description(a.attrelid, a.attnum), '')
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
		if err := rows.Scan(&oid, &column.Name, &column.Type, &column.NotNull, &column.Default, &column.Identity,
			&column.Generated, &column.Collation, &column.Comment); err != nil {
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
select conrelid, conname, contype::text, pg_get_constraintdef(oid), coalesce(obj_description(oid, 'pg_constraint'), '')
from pg_constraint
where conrelid = any($1) and contype in ('p', 'u', 'c', 'f', 'x') and conparentid = 0 and conislocal
order by conrelid, conname`, oids)
	if err != nil {
		return err
	}
	for rows.Next() {
		var oid uint32
		var constraint domain.SnapshotConstraint
		if err := rows.Scan(&oid, &constraint.Name, &constraint.Type, &constraint.Definition, &constraint.Comment); err != nil {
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

	// Triggers a table was given: not internal ones (foreign keys), nor the
	// copies a partition gets from its parent's (Postgres 13 and later).
	ownTriggers := "not t.tgisinternal"
	if versionNum >= 130000 {
		ownTriggers += " and t.tgparentid = 0"
	}
	rows, err = tx.Query(ctx, `
select t.tgrelid, t.tgname, pg_get_triggerdef(t.oid), t.tgenabled::text, coalesce(obj_description(t.oid, 'pg_trigger'), '')
from pg_trigger t
where t.tgrelid = any($1) and `+ownTriggers+`
order by t.tgrelid, t.tgname`, oids)
	if err != nil {
		return err
	}
	for rows.Next() {
		var oid uint32
		var trigger domain.SnapshotTrigger
		if err := rows.Scan(&oid, &trigger.Name, &trigger.Definition, &trigger.Enabled, &trigger.Comment); err != nil {
			rows.Close()
			return err
		}
		if index, ok := tables[oid]; ok {
			table := &snapshot.Tables[index]
			table.Triggers = append(table.Triggers, trigger)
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
select i.indrelid, ic.relname, pg_get_indexdef(i.indexrelid), coalesce(obj_description(i.indexrelid, 'pg_class'), '')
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
		if err := rows.Scan(&oid, &index.Name, &index.Definition, &index.Comment); err != nil {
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
