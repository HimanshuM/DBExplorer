package schemadiff

import (
	"strings"
	"testing"

	"dbx/internal/domain"
)

func grant(grantee, privilege string, grantable bool) domain.SnapshotGrant {
	return domain.SnapshotGrant{Grantee: grantee, Privilege: privilege, Grantable: grantable}
}

func TestComparePrivileges(t *testing.T) {
	table := func(grants ...domain.SnapshotGrant) domain.SchemaSnapshot {
		s := snapshot(domain.SnapshotTable{Schema: "public", Name: "t", Columns: []domain.SnapshotColumn{{Name: "id", Type: "integer"}}, Grants: grants})
		s.Roles = []string{"app", "auditor"}
		return s
	}
	result := Compare(
		table(grant("app", "SELECT", false), grant("app", "INSERT", false), grant("reporting", "SELECT", false), grant("auditor", "SELECT", false)),
		table(grant("app", "SELECT", false), grant("app", "DELETE", false), grant("auditor", "SELECT", true), grant("PUBLIC", "SELECT", false)),
	)
	sql := strings.Join(scriptOf(result), "\n")
	for _, want := range []string{
		"REVOKE DELETE ON TABLE public.t FROM app;",
		"REVOKE GRANT OPTION FOR SELECT ON TABLE public.t FROM auditor;",
		"REVOKE SELECT ON TABLE public.t FROM PUBLIC;",
		"GRANT INSERT ON TABLE public.t TO app;",
		"GRANT SELECT ON TABLE public.t TO reporting;",
	} {
		if !strings.Contains(sql, want) {
			t.Errorf("missing %q in:\n%s", want, sql)
		}
	}
	if strings.Index(sql, "REVOKE") > strings.Index(sql, "GRANT INSERT") {
		t.Errorf("revokes go before grants:\n%s", sql)
	}
	for _, s := range result.Statements {
		if strings.Contains(s.SQL, "TO reporting") && !strings.Contains(s.Review, "reporting doesn't exist") {
			t.Errorf("a grant to a role the target lacks needs a note: %+v", s)
		}
		if strings.Contains(s.SQL, "TO app") && s.Review != "" {
			t.Errorf("app exists on the target: %+v", s)
		}
	}
	if len(result.Differences) != 1 || result.Differences[0].Details[0] != "privileges differ" {
		t.Fatalf("expected one privileges difference, got %+v", result.Differences)
	}
}

func TestCompareNewFunctionGetsItsPrivilegesAndComes(t *testing.T) {
	orders := domain.SnapshotTable{Schema: "public", Name: "orders", Columns: []domain.SnapshotColumn{{Name: "id", Type: "integer"}}}
	source := snapshot(orders)
	source.Functions = []domain.SnapshotFunction{
		{Schema: "public", Name: "add_one", Kind: "f", Signature: "integer", Arguments: "x integer", Result: "integer",
			Definition: "CREATE OR REPLACE FUNCTION public.add_one(x integer)\n RETURNS integer\n LANGUAGE sql\nAS $function$select x + 1$function$",
			Grants:     []domain.SnapshotGrant{grant("app", "EXECUTE", false)}, Comment: "adds one"},
		{Schema: "public", Name: "recent", Kind: "f", Signature: "", Arguments: "", Result: "SETOF public.orders",
			Definition: "CREATE OR REPLACE FUNCTION public.recent()\n RETURNS SETOF public.orders\n LANGUAGE sql\nAS $function$select * from public.orders$function$"},
	}
	sql := scriptOf(Compare(source, snapshot()))
	off := indexOf(t, sql, "SET LOCAL check_function_bodies = false;")
	addOne := indexOf(t, sql, "CREATE OR REPLACE FUNCTION public.add_one")
	table := indexOf(t, sql, "CREATE TABLE public.orders")
	recent := indexOf(t, sql, "CREATE OR REPLACE FUNCTION public.recent")
	if !(off < addOne && addOne < table && table < recent) {
		t.Fatalf("a function returning a table's rows comes after the table, the others before:\n%s", strings.Join(sql, "\n"))
	}
	joined := strings.Join(sql, "\n")
	for _, want := range []string{
		"REVOKE EXECUTE ON FUNCTION public.add_one(x integer) FROM PUBLIC;",
		"GRANT EXECUTE ON FUNCTION public.add_one(x integer) TO app;",
		"COMMENT ON FUNCTION public.add_one(x integer) IS 'adds one';",
		"REVOKE EXECUTE ON FUNCTION public.recent() FROM PUBLIC;",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("missing %q in:\n%s", want, joined)
		}
	}
}

func TestCompareFunctionReturnTypeChange(t *testing.T) {
	function := func(result string) domain.SchemaSnapshot {
		return domain.SchemaSnapshot{Functions: []domain.SnapshotFunction{{Schema: "public", Name: "f", Kind: "f", Signature: "", Result: result,
			Definition: "CREATE OR REPLACE FUNCTION public.f()\n RETURNS " + result, Grants: []domain.SnapshotGrant{grant("PUBLIC", "EXECUTE", false)}}}}
	}
	result := Compare(function("bigint"), function("integer"))
	sql := scriptOf(result)
	drop := indexOf(t, sql, "DROP FUNCTION public.f();")
	create := indexOf(t, sql, "CREATE OR REPLACE FUNCTION public.f()\n RETURNS bigint;")
	if drop > create || result.Statements[drop].Review == "" {
		t.Fatalf("a changed return type needs a drop first, with a note:\n%s", strings.Join(sql, "\n"))
	}
	same := Compare(function("integer"), function("integer"))
	if len(same.Statements) != 0 {
		t.Fatalf("PUBLIC EXECUTE is the default: nothing to do, got %+v", same.Statements)
	}
}

func TestCompareTriggersAndComments(t *testing.T) {
	table := func(trigger domain.SnapshotTrigger, comment, columnComment string) domain.SchemaSnapshot {
		return snapshot(domain.SnapshotTable{Schema: "public", Name: "t", Comment: comment,
			Columns:  []domain.SnapshotColumn{{Name: "id", Type: "integer", Comment: columnComment}},
			Triggers: []domain.SnapshotTrigger{trigger}})
	}
	audit := domain.SnapshotTrigger{Name: "audit", Definition: "CREATE TRIGGER audit AFTER INSERT ON public.t FOR EACH ROW EXECUTE FUNCTION public.log()", Enabled: "O"}
	disabled := audit
	disabled.Enabled = "D"
	sql := strings.Join(scriptOf(Compare(table(disabled, "the t's", "it's the id"), table(audit, "old", ""))), "\n")
	for _, want := range []string{
		"ALTER TABLE public.t DISABLE TRIGGER audit;",
		"COMMENT ON TABLE public.t IS 'the t''s';",
		"COMMENT ON COLUMN public.t.id IS 'it''s the id';",
	} {
		if !strings.Contains(sql, want) {
			t.Errorf("missing %q in:\n%s", want, sql)
		}
	}
	cleared := strings.Join(scriptOf(Compare(table(audit, "", ""), table(audit, "old", ""))), "\n")
	if cleared != "COMMENT ON TABLE public.t IS NULL;" {
		t.Fatalf("a comment only the target has is removed, got:\n%s", cleared)
	}
}

func TestCompareRenames(t *testing.T) {
	columns := []domain.SnapshotColumn{{Name: "id", Type: "integer", NotNull: true}, {Name: "email", Type: "text"}}
	source := snapshot(domain.SnapshotTable{Schema: "public", Name: "customers", Columns: columns,
		Constraints: []domain.SnapshotConstraint{{Name: "customers_pkey", Type: "p", Definition: "PRIMARY KEY (id)"}},
		Indexes:     []domain.SnapshotIndex{{Name: "customers_email_idx", Definition: "CREATE INDEX customers_email_idx ON public.customers USING btree (email)"}},
	})
	source.Views = []domain.SnapshotView{{Schema: "public", Name: "v", Definition: " SELECT id\n   FROM public.customers;",
		Reads: []domain.SnapshotRef{{Schema: "public", Name: "customers", Columns: []string{"id"}}}}}
	target := snapshot(domain.SnapshotTable{Schema: "public", Name: "clients",
		Columns:     []domain.SnapshotColumn{{Name: "id", Type: "integer", NotNull: true}, {Name: "mail", Type: "text"}},
		Constraints: []domain.SnapshotConstraint{{Name: "clients_pkey", Type: "p", Definition: "PRIMARY KEY (id)"}},
		Indexes:     []domain.SnapshotIndex{{Name: "clients_mail_idx", Definition: "CREATE INDEX clients_mail_idx ON public.clients USING btree (mail)"}},
	})
	target.Views = []domain.SnapshotView{{Schema: "public", Name: "v", Definition: " SELECT id\n   FROM public.clients;",
		Reads: []domain.SnapshotRef{{Schema: "public", Name: "clients", Columns: []string{"id"}}}}}
	// The column was renamed too, so the tables' columns differ: no table rename.
	if result := Compare(source, target); !strings.Contains(strings.Join(scriptOf(result), "\n"), "DROP TABLE public.clients;") {
		t.Fatalf("tables with different columns are not a rename:\n%s", strings.Join(scriptOf(result), "\n"))
	}

	target.Tables[0].Columns[1].Name = "email"
	target.Tables[0].Indexes[0] = domain.SnapshotIndex{Name: "clients_email_idx", Definition: "CREATE INDEX clients_email_idx ON public.clients USING btree (email)"}
	result := Compare(source, target)
	want := []string{
		"ALTER TABLE public.clients RENAME TO customers;",
		"ALTER TABLE public.customers RENAME CONSTRAINT clients_pkey TO customers_pkey;",
		"ALTER INDEX public.clients_email_idx RENAME TO customers_email_idx;",
	}
	if got := strings.Join(scriptOf(result), "\n"); got != strings.Join(want, "\n") {
		t.Fatalf("expected only the renames (the view follows the table), got:\n%s", got)
	}
	for _, d := range result.Differences {
		if d.Kind != domain.DifferenceRenamed {
			t.Errorf("unexpected difference %+v", d)
		}
	}
	for _, s := range result.Statements {
		if s.Review == "" {
			t.Errorf("a rename is a guess: it needs a note: %+v", s)
		}
	}

	// A column renamed, used by an index: renamed, and the index matches.
	sourceColumns := snapshot(domain.SnapshotTable{Schema: "public", Name: "t",
		Columns: []domain.SnapshotColumn{{Name: "id", Type: "integer"}, {Name: "full_name", Type: "text"}},
		Indexes: []domain.SnapshotIndex{{Name: "t_name_idx", Definition: "CREATE INDEX t_name_idx ON public.t USING btree (full_name)"}}})
	targetColumns := snapshot(domain.SnapshotTable{Schema: "public", Name: "t",
		Columns: []domain.SnapshotColumn{{Name: "id", Type: "integer"}, {Name: "name", Type: "text"}},
		Indexes: []domain.SnapshotIndex{{Name: "t_name_idx", Definition: "CREATE INDEX t_name_idx ON public.t USING btree (name)"}}})
	if got := strings.Join(scriptOf(Compare(sourceColumns, targetColumns)), "\n"); got != "ALTER TABLE public.t RENAME COLUMN name TO full_name;" {
		t.Fatalf("expected a column rename only, got:\n%s", got)
	}

	// Two candidates: no guess.
	ambiguous := snapshot(domain.SnapshotTable{Schema: "public", Name: "t",
		Columns: []domain.SnapshotColumn{{Name: "a", Type: "text"}, {Name: "b", Type: "text"}}})
	other := snapshot(domain.SnapshotTable{Schema: "public", Name: "t",
		Columns: []domain.SnapshotColumn{{Name: "c", Type: "text"}, {Name: "d", Type: "text"}}})
	for _, s := range Compare(ambiguous, other).Statements {
		if strings.Contains(s.SQL, "RENAME") {
			t.Fatalf("two columns of the same type can't be told apart: %s", s.SQL)
		}
	}
}

func TestCompareDomainsAndComposites(t *testing.T) {
	source := domain.SchemaSnapshot{
		Domains: []domain.SnapshotDomain{{Schema: "public", Name: "email", BaseType: "text", NotNull: true,
			Constraints: []domain.SnapshotConstraint{{Name: "email_check", Type: "c", Definition: "CHECK ((VALUE ~~ '%@%'::text))"}},
			Grants:      []domain.SnapshotGrant{grant("PUBLIC", "USAGE", false)}}},
		Composites: []domain.SnapshotComposite{{Schema: "public", Name: "pair", Attributes: []domain.SnapshotColumn{{Name: "a", Type: "integer"}, {Name: "b", Type: "text"}},
			Grants: []domain.SnapshotGrant{grant("PUBLIC", "USAGE", false)}}},
	}
	target := domain.SchemaSnapshot{
		Composites: []domain.SnapshotComposite{{Schema: "public", Name: "pair", Attributes: []domain.SnapshotColumn{{Name: "a", Type: "bigint"}, {Name: "c", Type: "text"}},
			Grants: []domain.SnapshotGrant{grant("PUBLIC", "USAGE", false)}}},
	}
	sql := scriptOf(Compare(source, target))
	want := []string{
		"CREATE DOMAIN public.email AS text NOT NULL CONSTRAINT email_check CHECK ((VALUE ~~ '%@%'::text));",
		"ALTER TYPE public.pair ALTER ATTRIBUTE a TYPE integer;",
		"ALTER TYPE public.pair ADD ATTRIBUTE b text;",
		"ALTER TYPE public.pair DROP ATTRIBUTE c;",
	}
	if strings.Join(sql, "\n") != strings.Join(want, "\n") {
		t.Fatalf("got\n%s", strings.Join(sql, "\n"))
	}
}
