package schemadiff

import (
	"strings"
	"testing"

	"dbx/internal/domain"
)

func TestQuoteIdent(t *testing.T) {
	for in, want := range map[string]string{
		"orders": "orders", "user": `"user"`, "Orders": `"Orders"`, "big table": `"big table"`,
		`a"b`: `"a""b"`, "_x1$": "_x1$", "1abc": `"1abc"`, "order": `"order"`,
	} {
		if got := quoteIdent(in); got != want {
			t.Errorf("quoteIdent(%q) = %s, want %s", in, got, want)
		}
	}
}

func snapshot(tables ...domain.SnapshotTable) domain.SchemaSnapshot {
	return domain.SchemaSnapshot{Schemas: []domain.SnapshotSchema{{Name: "public"}}, Tables: tables}
}

func scriptOf(result domain.SchemaDiffResult) []string {
	sql := make([]string, len(result.Statements))
	for i, s := range result.Statements {
		sql[i] = s.SQL
	}
	return sql
}

func indexOf(t *testing.T, statements []string, prefix string) int {
	t.Helper()
	for i, s := range statements {
		if strings.HasPrefix(s, prefix) {
			return i
		}
	}
	t.Fatalf("no statement starts with %q in:\n%s", prefix, strings.Join(statements, "\n"))
	return -1
}

func TestCompareOrdersStatementsByDependency(t *testing.T) {
	customers := domain.SnapshotTable{Schema: "public", Name: "customers",
		Columns:     []domain.SnapshotColumn{{Name: "id", Type: "integer", NotNull: true, Identity: "a"}, {Name: "tier", Type: "public.tier"}},
		Constraints: []domain.SnapshotConstraint{{Name: "customers_pkey", Type: "p", Definition: "PRIMARY KEY (id)"}},
	}
	orders := domain.SnapshotTable{Schema: "public", Name: "orders",
		Columns: []domain.SnapshotColumn{{Name: "id", Type: "bigint", NotNull: true}, {Name: "customer_id", Type: "integer"}},
		Constraints: []domain.SnapshotConstraint{
			{Name: "orders_customer_id_fkey", Type: "f", Definition: "FOREIGN KEY (customer_id) REFERENCES public.customers(id)"},
			{Name: "orders_pkey", Type: "p", Definition: "PRIMARY KEY (id)"},
		},
		Indexes: []domain.SnapshotIndex{{Name: "orders_customer_idx", Definition: "CREATE INDEX orders_customer_idx ON public.orders USING btree (customer_id)"}},
	}
	source := snapshot(customers, orders)
	source.Enums = []domain.SnapshotEnum{{Schema: "public", Name: "tier", Labels: []string{"gold", "silver"}}}
	source.Views = []domain.SnapshotView{{Schema: "public", Name: "big_orders", Definition: " SELECT id\n   FROM public.orders;"}}

	result := Compare(source, domain.SchemaSnapshot{Schemas: []domain.SnapshotSchema{{Name: "public"}}})
	sql := scriptOf(result)
	enum := indexOf(t, sql, "CREATE TYPE public.tier AS ENUM ('gold', 'silver');")
	createOrders := indexOf(t, sql, "CREATE TABLE public.orders")
	createCustomers := indexOf(t, sql, "CREATE TABLE public.customers")
	pkey := indexOf(t, sql, "ALTER TABLE public.customers ADD CONSTRAINT customers_pkey")
	fkey := indexOf(t, sql, "ALTER TABLE public.orders ADD CONSTRAINT orders_customer_id_fkey")
	index := indexOf(t, sql, "CREATE INDEX orders_customer_idx")
	view := indexOf(t, sql, "CREATE VIEW public.big_orders AS\n SELECT id\n   FROM public.orders;")
	if !(enum < createCustomers && createCustomers < pkey && createOrders < pkey && pkey < index && index < fkey && fkey < view) {
		t.Fatalf("statements out of order:\n%s", strings.Join(sql, "\n"))
	}
	if !strings.Contains(sql[createCustomers], "id integer GENERATED ALWAYS AS IDENTITY,\n  tier public.tier\n)") {
		t.Fatalf("unexpected CREATE TABLE:\n%s", sql[createCustomers])
	}
	if len(result.Differences) != 4 {
		t.Fatalf("expected the enum, 2 tables and the view, got %+v", result.Differences)
	}
}

func TestCompareEnumValues(t *testing.T) {
	enum := func(labels ...string) domain.SchemaSnapshot {
		return domain.SchemaSnapshot{Enums: []domain.SnapshotEnum{{Schema: "public", Name: "mood", Labels: labels}}}
	}
	added := scriptOf(Compare(enum("sad", "ok", "happy", "ecstatic"), enum("ok", "happy")))
	want := []string{
		"ALTER TYPE public.mood ADD VALUE 'sad' BEFORE 'ok';",
		"ALTER TYPE public.mood ADD VALUE 'ecstatic' AFTER 'happy';",
	}
	if strings.Join(added, "\n") != strings.Join(want, "\n") {
		t.Fatalf("got\n%s", strings.Join(added, "\n"))
	}
	reordered := Compare(enum("happy", "ok"), enum("ok", "happy"))
	if len(reordered.Statements) != 1 || reordered.Statements[0].Review == "" || !strings.HasPrefix(reordered.Statements[0].SQL, "--") {
		t.Fatalf("a reorder can only be flagged: %+v", reordered.Statements)
	}
}

func TestCompareColumnChanges(t *testing.T) {
	table := func(columns ...domain.SnapshotColumn) domain.SchemaSnapshot {
		return snapshot(domain.SnapshotTable{Schema: "public", Name: "t", Columns: columns})
	}
	result := Compare(
		table(
			domain.SnapshotColumn{Name: "id", Type: "bigint", NotNull: true},
			domain.SnapshotColumn{Name: "note", Type: "text", Default: "''::text"},
			domain.SnapshotColumn{Name: "added", Type: "integer", NotNull: true},
			domain.SnapshotColumn{Name: "seq", Type: "integer", NotNull: true, Identity: "d"},
		),
		table(
			domain.SnapshotColumn{Name: "id", Type: "integer", NotNull: true},
			domain.SnapshotColumn{Name: "note", Type: "text", NotNull: true},
			domain.SnapshotColumn{Name: "seq", Type: "integer", Default: "nextval('public.t_seq_seq'::regclass)"},
			domain.SnapshotColumn{Name: "gone", Type: "text"},
		),
	)
	sql := scriptOf(result)
	want := []string{
		"ALTER TABLE public.t ALTER COLUMN id TYPE bigint USING id::bigint;",
		"ALTER TABLE public.t ALTER COLUMN note DROP NOT NULL;",
		"ALTER TABLE public.t ALTER COLUMN note SET DEFAULT ''::text;",
		"ALTER TABLE public.t ALTER COLUMN seq DROP DEFAULT;",
		"ALTER TABLE public.t ALTER COLUMN seq SET NOT NULL;",
		"ALTER TABLE public.t ALTER COLUMN seq ADD GENERATED BY DEFAULT AS IDENTITY;",
		"ALTER TABLE public.t ADD COLUMN added integer NOT NULL;",
		"ALTER TABLE public.t DROP COLUMN gone;",
	}
	if strings.Join(sql, "\n") != strings.Join(want, "\n") {
		t.Fatalf("got\n%s", strings.Join(sql, "\n"))
	}
	if result.Statements[len(want)-2].Review == "" {
		t.Errorf("a NOT NULL column with no default needs a review note")
	}
	if !result.Statements[len(want)-1].Destructive {
		t.Errorf("dropping a column loses data")
	}
}

func TestComparePartitions(t *testing.T) {
	parent := domain.SnapshotTable{Schema: "public", Name: "events", PartitionKey: "RANGE (at)",
		Columns: []domain.SnapshotColumn{{Name: "at", Type: "date", NotNull: true}}}
	partition := domain.SnapshotTable{Schema: "public", Name: "a_events_2026", PartitionOf: "public.events",
		PartitionBound: "FOR VALUES FROM ('2026-01-01') TO ('2027-01-01')"}

	created := scriptOf(Compare(snapshot(partition, parent), snapshot()))
	if len(created) != 2 || !strings.HasSuffix(created[0], "PARTITION BY RANGE (at);") ||
		created[1] != "CREATE TABLE public.a_events_2026 PARTITION OF public.events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');" {
		t.Fatalf("the parent must come first:\n%s", strings.Join(created, "\n"))
	}
	dropped := Compare(snapshot(), snapshot(partition, parent))
	sql := scriptOf(dropped)
	if len(sql) != 2 || !strings.HasPrefix(sql[0], "-- ") || sql[1] != "DROP TABLE public.events;" {
		t.Fatalf("the partition goes with its parent:\n%s", strings.Join(sql, "\n"))
	}
}

func TestCompareSameSnapshotHasNoDifferences(t *testing.T) {
	s := snapshot(domain.SnapshotTable{Schema: "public", Name: "t",
		Columns:     []domain.SnapshotColumn{{Name: "id", Type: "integer"}},
		Constraints: []domain.SnapshotConstraint{{Name: "c", Type: "c", Definition: "CHECK (id > 0)"}}})
	if result := Compare(s, s); len(result.Differences) != 0 || len(result.Statements) != 0 {
		t.Fatalf("expected nothing, got %+v", result)
	}
}
