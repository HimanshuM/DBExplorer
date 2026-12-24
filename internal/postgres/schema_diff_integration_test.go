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
create role diff_reader;
create schema sales;
comment on schema sales is 'Sales data';
grant usage on schema sales to diff_reader;
create domain public.email as text check (value like '%@%');
create type public.pair as (a int, b text);
create function public.add_one(x int) returns int language sql as $$ select x + 1 $$;
revoke execute on function public.add_one(int) from public;
grant execute on function public.add_one(int) to diff_reader;
create function public.touch() returns trigger language plpgsql as $$ begin new.note_at = now(); return new; end $$;
create procedure public.noop() language sql as $$ select 1 $$;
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
  invoice bigint default nextval('public.invoice_no'),
  memo text not null default ''
);
comment on table public.orders is 'Orders placed';
comment on column public.orders.total is 'In euros';
grant select on public.orders to diff_reader;
create function public.recent_orders() returns setof public.orders language sql as $$ select * from public.orders $$;
create table public.audit_log (id int, contact public.email, at timestamptz, note_at timestamptz);
create trigger audit_touch before insert on public.audit_log for each row execute function public.touch();
alter table public.audit_log disable trigger audit_touch;
create table public.contacts (id int primary key, phone text);
create index contacts_phone_idx on public.contacts (phone);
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
create type public.pair as (a bigint, c text);
create function public.add_one(x int) returns bigint language sql as $$ select (x + 1)::bigint $$;
create table public.people (id int primary key, phone text);
create index people_phone_idx on public.people (phone);
insert into public.people values (1, '555-0100');
create table public.orders (id serial primary key, customer_id int, total numeric(10,2), note text not null default '', mood public.mood);
insert into public.orders (total) values (10), (200);
create index orders_customer_idx on public.orders (customer_id);
comment on table public.orders is 'old comment';
grant delete on public.orders to diff_reader;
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
	if len(source.Tables) != 6 || len(source.Views) != 5 || len(source.Functions) != 4 || len(source.Domains) != 1 || len(source.Composites) != 1 || len(source.Enums) != 2 || len(source.Sequences) != 2 {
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
		"SET LOCAL check_function_bodies = false;",
		"ALTER TABLE public.people RENAME TO contacts;",
		"ALTER TABLE public.contacts RENAME CONSTRAINT people_pkey TO contacts_pkey;",
		"ALTER INDEX public.people_phone_idx RENAME TO contacts_phone_idx;",
		"ALTER TABLE public.orders RENAME COLUMN note TO memo;",
		"DROP FUNCTION public.add_one(x integer);",
		"REVOKE EXECUTE ON FUNCTION public.add_one(x integer) FROM PUBLIC;",
		"GRANT EXECUTE ON FUNCTION public.add_one(x integer) TO diff_reader;",
		"REVOKE DELETE ON TABLE public.orders FROM diff_reader;",
		"GRANT SELECT ON TABLE public.orders TO diff_reader;",
		"GRANT USAGE ON SCHEMA sales TO diff_reader;",
		"COMMENT ON TABLE public.orders IS 'Orders placed';",
		"COMMENT ON COLUMN public.orders.total IS 'In euros';",
		"COMMENT ON SCHEMA sales IS 'Sales data';",
		"ALTER TABLE public.audit_log DISABLE TRIGGER audit_touch;",
		"ALTER TYPE public.pair ALTER ATTRIBUTE a TYPE integer;",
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
	var contacts int
	if err := conn.QueryRow(ctx, "select count(*) from public.contacts").Scan(&contacts); err != nil || contacts != 1 {
		t.Fatalf("the renamed table should keep its row: %d, %v", contacts, err)
	}
	var partitionIndexes int
	if err := conn.QueryRow(ctx, "select count(*) from pg_indexes where tablename = 'events_2026'").Scan(&partitionIndexes); err != nil || partitionIndexes != 1 {
		t.Fatalf("the partition should have its index: %d, %v", partitionIndexes, err)
	}
}
