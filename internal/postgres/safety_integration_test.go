//go:build integration

package postgres

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"dbx/internal/domain"
	"github.com/jackc/pgx/v5"
)

const safetySeed = `create table items (id int primary key, v int not null);
insert into items select g, g from generate_series(1, 100) g;`

func itemCount(t *testing.T, env *testPostgresEnv) int {
	t.Helper()
	conn := connectTest(t, env)
	var count int
	if err := conn.QueryRow(context.Background(), "select count(*) from items").Scan(&count); err != nil {
		t.Fatalf("count items: %v", err)
	}
	return count
}

func connectTest(t *testing.T, env *testPostgresEnv) *pgx.Conn {
	t.Helper()
	cfg, err := buildConnConfig(env.Profile, env.Profile.Database)
	if err != nil {
		t.Fatal(err)
	}
	conn, err := pgx.ConnectConfig(context.Background(), cfg)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	return conn
}

func runAndWait(t *testing.T, qr *QueryRunner, env *testPostgresEnv, sql string, readOnly bool) domain.JobSummary {
	t.Helper()
	handle, err := qr.RunQuery(context.Background(), domain.RunQueryRequest{
		ProfileID: env.Profile.ID, Database: env.Profile.Database, SQL: sql, Mode: domain.RunStatement, ReadOnly: readOnly,
	})
	if err != nil {
		t.Fatalf("RunQuery(%q): %v", sql, err)
	}
	return waitForJobTerminal(t, context.Background(), qr, handle.ID(), 10*time.Second)
}

func TestSafetyAgainstRealPostgres(t *testing.T) {
	env := startTestPostgres(t, safetySeed)
	qr := NewQueryRunner(env.Profile, NewSessionManager(env.Profile))
	ctx := context.Background()

	t.Run("read-only session rejects writes", func(t *testing.T) {
		job := runAndWait(t, qr, env, "delete from items where id = 1", true)
		if job.Status != domain.JobFailed || job.Error == nil || job.Error.Code != "read_only" {
			t.Fatalf("expected a read_only failure, got %+v (error %+v)", job, job.Error)
		}
		if got := itemCount(t, env); got != 100 {
			t.Fatalf("read-only delete changed data: %d rows", got)
		}
		if job := runAndWait(t, qr, env, "select count(*) from items", true); job.Status != domain.JobSucceeded {
			t.Fatalf("read-only select failed: %+v", job.Error)
		}
	})

	t.Run("read-only does not leak into the next job", func(t *testing.T) {
		job := runAndWait(t, qr, env, "update items set v = v where id = 1", false)
		if job.Status != domain.JobSucceeded {
			t.Fatalf("write in a non-read-only job failed: %+v", job.Error)
		}
	})

	t.Run("dry run counts, previews and rolls back", func(t *testing.T) {
		results, err := qr.DryRun(ctx, env.Profile.Database, []string{
			"delete from items where id <= 30",
			"update items set v = v + 1 where id > 90;",
			"insert into items (id, v) select g, 0 from generate_series(1000, 1004) g",
			"update items set v = 1 where id <= 30", // sees the delete above: 0 rows
			"delete from items returning id",        // has RETURNING: count-only path
		})
		if err != nil {
			t.Fatalf("DryRun: %v", err)
		}
		want := []int64{30, 10, 5, 0, 75}
		for i, result := range results {
			if result.Error != "" || result.RowsAffected != want[i] || result.Estimated {
				t.Errorf("statement %d: got %+v, want %d rows", i, result, want[i])
			}
		}
		if n := len(results[0].PreviewRows); n != dryRunPreviewRows {
			t.Errorf("expected %d preview rows, got %d", dryRunPreviewRows, n)
		}
		if cols := results[0].Preview.Columns; len(cols) != 2 || cols[0].Name != "id" || cols[1].Name != "v" {
			t.Errorf("unexpected preview columns %+v", cols)
		}
		if n := len(results[4].PreviewRows); n != dryRunPreviewRows {
			t.Errorf("expected the statement's own RETURNING rows as preview, got %d", n)
		}
		if got := itemCount(t, env); got != 100 {
			t.Fatalf("dry run was not rolled back: %d rows", got)
		}
	})

	t.Run("dry run of an UPDATE shows the rows before and after", func(t *testing.T) {
		conn := connectTest(t, env)
		if _, err := conn.Exec(ctx, `create table "Odd Notes" (id int, note text)
			; insert into "Odd Notes" values (1, 'a'), (2, 'b')
			; create table keyed (code text primary key, n int)
			; insert into keyed values ('x', 1), ('y', 2)`); err != nil {
			t.Fatal(err)
		}
		results, err := qr.DryRun(ctx, env.Profile.Database, []string{
			"update items i set v = v * 10 from (select 3 as id) s where i.id = s.id",
			"update keyed set code = code || '2', n = n + 1 where code = 'x'", // changes its key
			`update "Odd Notes" set note = 'z' where id = 1`,                  // no key
		})
		if err != nil {
			t.Fatalf("DryRun: %v", err)
		}
		for i, result := range results {
			if result.Error != "" || result.RowsAffected != 1 {
				t.Fatalf("statement %d: %+v", i, result)
			}
		}

		withFrom := results[0]
		if cols := withFrom.Preview.Columns; len(cols) != 2 || cols[0].Name != "id" || cols[1].Name != "v" {
			t.Fatalf("expected only the table's columns, got %+v", cols)
		}
		if len(withFrom.PreviewBefore) != 1 || withFrom.PreviewBefore[0] == nil {
			t.Fatalf("expected the old row, got %+v", withFrom.PreviewBefore)
		}
		before, after := withFrom.PreviewBefore[0][1], withFrom.PreviewRows[0][1]
		if fmt.Sprint(after) != fmt.Sprint(toInt(before)*10) {
			t.Fatalf("expected the new value to be ten times the old one: before %v, after %v", before, after)
		}

		keyChanged := results[1]
		if len(keyChanged.PreviewBefore) != 1 || keyChanged.PreviewBefore[0] != nil {
			t.Fatalf("a changed key can't be matched to its old row: %+v", keyChanged.PreviewBefore)
		}

		noKey := results[2]
		if noKey.PreviewBefore != nil || !strings.Contains(noKey.Note, "no primary key") || len(noKey.PreviewRows) != 1 {
			t.Fatalf("expected new values only with a note, got %+v", noKey)
		}
		var note string
		if err := conn.QueryRow(ctx, `select note from "Odd Notes" where id = 1`).Scan(&note); err != nil || note != "a" {
			t.Fatalf("dry run was not rolled back: %q, %v", note, err)
		}
	})

	t.Run("dry run of a statement that cannot return rows", func(t *testing.T) {
		results, err := qr.DryRun(ctx, env.Profile.Database, []string{
			"merge into items t using (select 1 as id) s on t.id = s.id when matched then update set v = 7",
		})
		if err != nil {
			t.Fatalf("DryRun: %v", err)
		}
		if results[0].RowsAffected != 1 || results[0].Error != "" || !strings.Contains(results[0].Note, "only the count") {
			t.Fatalf("unexpected merge dry run: %+v", results[0])
		}
	})

	t.Run("dry run reports statement errors", func(t *testing.T) {
		results, err := qr.DryRun(ctx, env.Profile.Database, []string{"delete from no_such_table", "delete from items where id = 1"})
		if err != nil {
			t.Fatalf("DryRun: %v", err)
		}
		if !strings.Contains(results[0].Error, "no_such_table") {
			t.Errorf("expected an error for the missing table, got %+v", results[0])
		}
		if results[1].Error != "" || results[1].RowsAffected != 1 {
			t.Errorf("a failed statement must not break the next one: %+v", results[1])
		}
	})

	t.Run("dry run falls back to an estimate when rows are locked", func(t *testing.T) {
		locker := connectTest(t, env)
		tx, err := locker.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx) //nolint:errcheck
		if _, err := tx.Exec(ctx, "select * from items where id = 50 for update"); err != nil {
			t.Fatal(err)
		}

		started := time.Now()
		results, err := qr.DryRun(ctx, env.Profile.Database, []string{"update items set v = 0 where id = 50"})
		if err != nil {
			t.Fatalf("DryRun: %v", err)
		}
		if !results[0].Estimated || results[0].RowsAffected != 1 || !strings.Contains(results[0].Note, "timed out") {
			t.Fatalf("expected a planner estimate after the lock timeout, got %+v", results[0])
		}
		if elapsed := time.Since(started); elapsed > 8*time.Second {
			t.Fatalf("lock timeout did not bound the dry run: took %s", elapsed)
		}
	})
}

func toInt(value any) int64 {
	switch v := value.(type) {
	case int64:
		return v
	case int32:
		return int64(v)
	case float64:
		return int64(v)
	}
	return 0
}
