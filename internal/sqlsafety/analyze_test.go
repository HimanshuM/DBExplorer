package sqlsafety

import (
	"testing"

	"dbx/internal/domain"
)

func TestAnalyzeClassifiesStatements(t *testing.T) {
	cases := []struct {
		sql   string
		kind  domain.StatementKind
		write bool
		risky bool
	}{
		{"select * from orders", domain.StatementRead, false, false},
		{"SELECT 'delete from x' AS s", domain.StatementRead, false, false},
		{"select 1 -- ; drop table x", domain.StatementRead, false, false},
		{"select /* delete /* nested */ drop */ 1", domain.StatementRead, false, false},
		{`select "delete" from t`, domain.StatementRead, false, false},
		{"values (1), (2)", domain.StatementRead, false, false},
		{"show search_path", domain.StatementRead, false, false},
		{"select * from orders for update", domain.StatementRead, false, false},
		{"select * into backup from orders", domain.StatementCreate, true, false},
		{"insert into t values (1)", domain.StatementInsert, true, false},
		{"update t set a = 1 where id = 2", domain.StatementUpdate, true, false},
		{"update t set a = 1", domain.StatementUpdate, true, true},
		{"update t set a = (select max(b) from u where u.id = 1)", domain.StatementUpdate, true, true},
		{"delete from t where id in (1, 2)", domain.StatementDelete, true, false},
		{"DELETE FROM t", domain.StatementDelete, true, true},
		{"delete from t using u where t.id = u.id", domain.StatementDelete, true, false},
		{"truncate orders", domain.StatementTruncate, true, true},
		{"drop table orders", domain.StatementDrop, true, true},
		{"alter table orders add column x int", domain.StatementAlter, true, true},
		{"create index on orders (id)", domain.StatementCreate, true, false},
		{"create table t (id int references u on delete cascade)", domain.StatementCreate, true, false},
		{"merge into t using u on t.id = u.id when matched then delete", domain.StatementMerge, true, false},
		{"with x as (select 1) select * from x", domain.StatementRead, false, false},
		{"with x as (select id from t) delete from t where id in (select id from x)", domain.StatementDelete, true, false},
		{"with x as (select 1) delete from t", domain.StatementDelete, true, true},
		{"with gone as (delete from t returning *) select * from gone", domain.StatementDelete, true, true},
		{"with gone as (delete from t where id = 1 returning *) select * from gone", domain.StatementDelete, true, false},
		{"with x as (update t set a = (select 1 where true) returning *) select * from x", domain.StatementUpdate, true, true},
		{"explain select * from t", domain.StatementRead, false, false},
		{"explain delete from t", domain.StatementRead, false, false},
		{"explain analyze delete from t", domain.StatementDelete, true, true},
		{"explain (analyze, buffers) update t set a = 1 where id = 1", domain.StatementUpdate, true, false},
		// What the editor's Explain and Explain Analyze send.
		{"EXPLAIN (FORMAT JSON)\ndelete from t", domain.StatementRead, false, false},
		{"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)\ndelete from t", domain.StatementDelete, true, true},
		{"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)\n-- tidy up\nupdate t set a = 1 where id = 1", domain.StatementUpdate, true, false},
		{"begin", domain.StatementSession, false, false},
		{"set statement_timeout = '5s'", domain.StatementSession, false, false},
		{"do $$ begin delete from t; end $$", domain.StatementOther, true, false},
		{"copy t from stdin", domain.StatementOther, true, false},
		{"vacuum t", domain.StatementOther, true, false},
		{"select E'it\\'s; delete' as s", domain.StatementRead, false, false},
		{"select $1::int", domain.StatementRead, false, false},
	}
	for _, tc := range cases {
		checks := Analyze(tc.sql)
		if len(checks) != 1 {
			t.Errorf("%q: expected 1 statement, got %d: %+v", tc.sql, len(checks), checks)
			continue
		}
		got := checks[0]
		if got.Kind != tc.kind || got.Write != tc.write || got.Risky != tc.risky {
			t.Errorf("%q: got kind=%s write=%v risky=%v (%s), want kind=%s write=%v risky=%v",
				tc.sql, got.Kind, got.Write, got.Risky, got.Reason, tc.kind, tc.write, tc.risky)
		}
	}
}

func TestAnalyzeSplitsScripts(t *testing.T) {
	sql := `
select 'a;b';
-- comment only;
create function f() returns int language plpgsql as $body$
begin
  delete from t; return 1;
end
$body$;
delete from t where id = 1;;
`
	checks := Analyze(sql)
	if len(checks) != 3 {
		t.Fatalf("expected 3 statements, got %d: %+v", len(checks), checks)
	}
	want := []domain.StatementKind{domain.StatementRead, domain.StatementCreate, domain.StatementDelete}
	for i, check := range checks {
		if check.Kind != want[i] || check.Index != i {
			t.Errorf("statement %d: got %s (index %d), want %s", i, check.Kind, check.Index, want[i])
		}
	}
	if checks[2].Text != "delete from t where id = 1" {
		t.Errorf("unexpected statement text %q", checks[2].Text)
	}
}

func TestAnalyzeEmptyInput(t *testing.T) {
	for _, sql := range []string{"", "  ;; ", "-- just a comment", "/* block */"} {
		if checks := Analyze(sql); len(checks) != 0 {
			t.Errorf("%q: expected no statements, got %+v", sql, checks)
		}
	}
}
