package postgres

import (
	"context"
	"fmt"

	"dbx/internal/domain"
)

// ForeignKeyLinks lists the foreign keys that start or end at the tables with
// these OIDs: the rows they point to, and the rows that point to them.
//
// A foreign key into a partitioned table is listed once, by its own
// constraint, not again by the copies Postgres keeps for each partition.
func (e *Explorer) ForeignKeyLinks(ctx context.Context, database string, tableOIDs []uint32) ([]domain.ForeignKeyLink, error) {
	conn, err := e.open(ctx, database)
	if err != nil {
		return nil, err
	}
	defer conn.Close(ctx)

	rows, err := conn.Query(ctx, `
select c.conname,
       c.conrelid, sn.nspname, s.relname, c.conkey::int[],
       array(select a.attname from unnest(c.conkey) with ordinality k(attnum, i)
             join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum order by k.i),
       c.confrelid, tn.nspname, t.relname, c.confkey::int[],
       array(select a.attname from unnest(c.confkey) with ordinality k(attnum, i)
             join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.attnum order by k.i)
from pg_constraint c
join pg_class s on s.oid = c.conrelid
join pg_namespace sn on sn.oid = s.relnamespace
join pg_class t on t.oid = c.confrelid
join pg_namespace tn on tn.oid = t.relnamespace
where c.contype = 'f'
  and (c.conrelid = any($1::oid[]) or (c.confrelid = any($1::oid[]) and c.conparentid = 0))
order by c.conrelid, c.conname`, tableOIDs)
	if err != nil {
		return nil, fmt.Errorf("read foreign keys: %w", err)
	}
	defer rows.Close()
	links := []domain.ForeignKeyLink{}
	for rows.Next() {
		var link domain.ForeignKeyLink
		var columns, referenced []int32
		if err := rows.Scan(&link.Name,
			&link.TableOID, &link.Schema, &link.Table, &columns, &link.ColumnNames,
			&link.ReferencedTableOID, &link.ReferencedSchema, &link.ReferencedTable, &referenced, &link.ReferencedColumns,
		); err != nil {
			return nil, fmt.Errorf("read foreign keys: %w", err)
		}
		link.Columns = intsOf(columns)
		link.ReferencedNumbers = intsOf(referenced)
		links = append(links, link)
	}
	return links, rows.Err()
}
