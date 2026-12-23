package postgres

import (
	"context"
	"fmt"

	"dbx/internal/domain"
)

// ForeignKeyLinks lists the foreign keys of the tables with these OIDs.
func (e *Explorer) ForeignKeyLinks(ctx context.Context, database string, tableOIDs []uint32) ([]domain.ForeignKeyLink, error) {
	conn, err := e.open(ctx, database)
	if err != nil {
		return nil, err
	}
	defer conn.Close(ctx)

	rows, err := conn.Query(ctx, `
select c.conrelid, c.conname, c.conkey::int[], n.nspname, t.relname,
       array(select a.attname
             from unnest(c.confkey) with ordinality k(attnum, i)
             join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.attnum
             order by k.i)
from pg_constraint c
join pg_class t on t.oid = c.confrelid
join pg_namespace n on n.oid = t.relnamespace
where c.contype = 'f' and c.conrelid = any($1::oid[])
order by c.conrelid, c.conname`, tableOIDs)
	if err != nil {
		return nil, fmt.Errorf("read foreign keys: %w", err)
	}
	defer rows.Close()
	links := []domain.ForeignKeyLink{}
	for rows.Next() {
		var link domain.ForeignKeyLink
		var columns []int32
		if err := rows.Scan(&link.TableOID, &link.Name, &columns, &link.ReferencedSchema, &link.ReferencedTable, &link.ReferencedColumns); err != nil {
			return nil, fmt.Errorf("read foreign keys: %w", err)
		}
		link.Columns = intsOf(columns)
		links = append(links, link)
	}
	return links, rows.Err()
}
