//go:build integration

package postgres

import (
	"context"
	"fmt"
	"testing"

	"dbx/internal/domain"
)

func TestForeignKeyLinksFollowResultColumns(t *testing.T) {
	env := startTestPostgres(t,
		`create schema sales`,
		`create table sales.customers (id int primary key, region text, code int, unique (region, code))`,
		`create table orders (id int primary key, customer_id int references sales.customers (id),
			region text, code int, foreign key (code, region) references sales.customers (code, region))`,
		`insert into sales.customers values (1, 'eu', 7)`,
		`insert into orders values (10, 1, 'eu', 7)`,
	)
	ctx := context.Background()
	qr := NewQueryRunner(env.Profile, NewSessionManager(env.Profile))

	job := runAndWait(t, qr, env, "select o.id, o.customer_id, o.customer_id + 0 as computed, o.region from orders o", true)
	if job.Status != domain.JobSucceeded || len(job.ResultSets) != 1 {
		t.Fatalf("query failed: %+v", job)
	}
	schema, err := qr.GetResultSchema(ctx, domain.GetResultSchemaRequest{JobID: job.JobID, ResultSetID: job.ResultSets[0].ResultSetID})
	if err != nil {
		t.Fatal(err)
	}
	columns := schema.Columns
	if columns[1].SourceTable == 0 || columns[1].SourceColumn != 2 || columns[1].SourceTable != columns[0].SourceTable {
		t.Fatalf("customer_id should come from orders column 2: %+v", columns[1])
	}
	if columns[2].SourceTable != 0 {
		t.Fatalf("a computed column has no source: %+v", columns[2])
	}

	links, err := NewExplorer(env.Profile).ForeignKeyLinks(ctx, env.Profile.Database, []uint32{columns[0].SourceTable})
	if err != nil {
		t.Fatalf("ForeignKeyLinks: %v", err)
	}
	if len(links) != 2 {
		t.Fatalf("expected 2 foreign keys, got %+v", links)
	}
	byColumns := map[string]domain.ForeignKeyLink{}
	for _, link := range links {
		if link.TableOID != columns[0].SourceTable || link.ReferencedSchema != "sales" || link.ReferencedTable != "customers" {
			t.Fatalf("unexpected link %+v", link)
		}
		byColumns[fmt.Sprint(link.Columns)] = link
	}
	if single := byColumns["[2]"]; fmt.Sprint(single.ReferencedColumns) != "[id]" {
		t.Fatalf("customer_id should reference id: %+v", links)
	}
	if composite := byColumns["[4 3]"]; fmt.Sprint(composite.ReferencedColumns) != "[code region]" {
		t.Fatalf("(code, region) should reference (code, region) in key order: %+v", links)
	}
}
