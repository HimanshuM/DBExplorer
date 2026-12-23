//go:build integration

package postgres

import (
	"context"
	"strings"
	"testing"

	"dbx/internal/domain"
	"dbx/internal/schemadiff"

	"github.com/jackc/pgx/v5"
)

const schemaDiffSource = `
create schema sales;
create type sales.tier as enum ('bronze', 'silver', 'gold');
create type public.mood as enum ('sad', 'ok', 'happy');
create table sales.customers (
  id int generated always as identity primary key,
  name text not null check (length(name) > 0),
  tier sales.tier default 'bronze',
  email text collate "C" unique,
  created_at timestamptz not null default now()
);
create sequence public.invoice_no as bigint increment by 5 start with 1000;
create table public.orders (
  id bigserial primary key,
  customer_id int references sales.customers (id) on delete cascade,
  total numeric(12,2) not null default 0,
  mood public.mood,
  total_cents bigint generated always as ((total * 100)::bigint) stored,
  invoice bigint default nextval('public.invoice_no')
);
create index orders_customer_idx on public.orders (customer_id) where total > 0;
create table public.events (id int, at date not null) partition by range (at);
create table public.events_2026 partition of public.events for values from ('2026-01-01') to ('2027-01-01');
create index events_at_idx on public.events (at);
create view public.big_orders as select id, total from public.orders where total > 100;
create view public.big_order_count as select count(*) as n from public.big_orders;
create materialized view sales.customer_totals as select customer_id, sum(total) as total from public.orders group by customer_id;
create unique index customer_totals_idx on sales.customer_totals (customer_id);
create view public.order_moods as select mood from public.orders;
create view public.order_ids as select id, customer_id from public.orders;
`

const schemaDiffTarget = `
create type public.mood as enum ('ok', 'happy');
create table public.orders (id serial primary key, customer_id int, total numeric(10,2), note text not null default '', mood public.mood);
insert into public.orders (total) values (10), (200);
create index orders_customer_idx on public.orders (customer_id);
create table public.legacy (id int);
create view public.big_orders as select id from public.orders where total > 50;
create schema old;
create table old.stuff (id int);
create view public.order_moods as select mood from public.orders;
create view public.order_ids as select id, customer_id from public.orders;
`

func TestSchemaDiffScriptMakesTheTargetMatch(t *testing.T) {
	env := startTestPostgres(t)
	ctx := context.Background()
	admin := connectTest(t, env)
	for _, db := range []string{"diff_source", "diff_target"} {
		if _, err := admin.Exec(ctx, "create database "+db); err != nil {
			t.Fatal(err)
		}
	}
	execIn := func(database, sql string) {
		t.Helper()
		cfg, err := buildConnConfig(env.Profile, database)
		if err != nil {
			t.Fatal(err)
		}
		conn, err := pgx.ConnectConfig(ctx, cfg)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close(ctx)
		if _, err := conn.Exec(ctx, sql); err != nil {
			t.Fatalf("in %s: %v\n%s", database, err, sql)
		}
	}
	execIn("diff_source", schemaDiffSource)
	execIn("diff_target", schemaDiffTarget)

	explorer := NewExplorer(env.Profile)
	snap := func(database string) domain.SchemaSnapshot {
		t.Helper()
		s, err := explorer.SchemaSnapshot(ctx, database)
		if err != nil {
			t.Fatalf("snapshot %s: %v", database, err)
		}
		return s
	}
	source := snap("diff_source")
	if len(source.Tables) != 4 || len(source.Views) != 5 || len(source.Enums) != 2 || len(source.Sequences) != 2 {
		t.Fatalf("unexpected source snapshot: %d tables, %d views, %d enums, %d sequences (%+v)",
			len(source.Tables), len(source.Views), len(source.Enums), len(source.Sequences), source.Sequences)
	}

	result := schemadiff.Compare(source, snap("diff_target"))
	var script []string
	for _, statement := range result.Statements {
		script = append(script, statement.SQL)
	}
	text := strings.Join(script, "\n")
	t.Logf("script:\n%s", text)
	for _, want := range []string{
		"ALTER TYPE public.mood ADD VALUE 'sad' BEFORE 'ok';",
		"DROP VIEW public.big_orders;",
		"ALTER TABLE public.orders ALTER COLUMN id TYPE bigint USING id::bigint;",
		"CREATE INDEX events_at_idx ON public.events USING btree (at);",
		"DROP TABLE public.legacy;",
		"DROP SCHEMA old;",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the script lacks %q", want)
		}
	}

	// A view that reads only unchanged columns is left alone; one that reads
	// a column whose type changes is rebuilt, as part of that change.
	if strings.Contains(text, "order_moods") {
		t.Errorf("order_moods reads no changed column: it must not be in the script")
	}
	if !strings.Contains(text, "DROP VIEW public.order_ids;") || !strings.Contains(text, "CREATE VIEW public.order_ids AS") {
		t.Errorf("order_ids reads orders.id, whose type changes: it must be rebuilt")
	}
	for _, d := range result.Differences {
		if d.Name == "order_ids" || d.Name == "order_moods" {
			t.Errorf("an unchanged view is not a difference: %+v", d)
		}
		if d.ObjectType == "column" && d.Table == "orders" && d.Name == "id" && !strings.Contains(strings.Join(d.Details, ";"), "public.order_ids") {
			t.Errorf("the orders.id change should say it rebuilds order_ids: %v", d.Details)
		}
	}

	// The whole script, drops included, in one transaction.
	execIn("diff_target", "begin;\n"+text+"\ncommit;")

	after := schemadiff.Compare(source, snap("diff_target"))
	if len(after.Differences) != 0 {
		for _, d := range after.Differences {
			t.Errorf("still different: %s %s %s.%s.%s %v\n  source: %s\n  target: %s", d.Kind, d.ObjectType, d.Schema, d.Table, d.Name, d.Details, d.Source, d.Target)
		}
	}
	// The data that wasn't dropped is still there.
	cfg, _ := buildConnConfig(env.Profile, "diff_target")
	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	var count int
	var cents int64
	if err := conn.QueryRow(ctx, "select count(*), sum(total_cents) from public.orders").Scan(&count, &cents); err != nil || count != 2 || cents != 21000 {
		t.Fatalf("orders after the migration: %d rows, %d cents, %v", count, cents, err)
	}
	var partitionIndexes int
	if err := conn.QueryRow(ctx, "select count(*) from pg_indexes where tablename = 'events_2026'").Scan(&partitionIndexes); err != nil || partitionIndexes != 1 {
		t.Fatalf("the partition should have its index: %d, %v", partitionIndexes, err)
	}
}
