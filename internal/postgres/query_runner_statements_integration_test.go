//go:build integration

package postgres

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"dbx/internal/domain"
	"dbx/internal/sqlsafety"
)

// scriptRequest builds a request the way the query service does: the SQL split
// into the statements the runner runs one by one.
func scriptRequest(env *testPostgresEnv, sql string, continueOnError bool) domain.RunQueryRequest {
	var statements []domain.StatementRange
	for _, text := range sqlsafety.Statements(sql) {
		statements = append(statements, domain.StatementRange{Text: text})
	}
	limit := 100
	return domain.RunQueryRequest{
		ProfileID:       env.Profile.ID,
		Database:        env.Profile.Database,
		SQL:             sql,
		Statements:      statements,
		Mode:            domain.RunScript,
		Limit:           &limit,
		ContinueOnError: continueOnError,
	}
}

func runScript(t *testing.T, qr *QueryRunner, req domain.RunQueryRequest) domain.JobSummary {
	t.Helper()
	handle, err := qr.RunQuery(context.Background(), req)
	if err != nil {
		t.Fatalf("RunQuery returned error: %v", err)
	}
	return waitForJobTerminal(t, context.Background(), qr, handle.ID(), 15*time.Second)
}

func TestQueryRunnerRunsStatementsOnOneSession(t *testing.T) {
	env := startTestPostgres(t)
	qr := NewQueryRunner(env.Profile, NewSessionManager(env.Profile))

	// A transaction, a temporary table and a SET only work if every statement
	// runs on the same session.
	job := runScript(t, qr, scriptRequest(env, `
		begin;
		create temp table t (x int);
		insert into t values (1), (2), (3);
		set local statement_timeout = '5s';
		select x, current_setting('statement_timeout') as timeout from t order by x;
		commit;`, false))

	if job.Status != domain.JobSucceeded {
		t.Fatalf("expected succeeded job, got %+v", job)
	}
	if len(job.ResultSets) != 6 {
		t.Fatalf("expected 6 result sets, got %+v", job.ResultSets)
	}
	for i, summary := range job.ResultSets {
		if summary.StatementIndex != i || summary.Statement == "" || summary.Error != nil {
			t.Fatalf("unexpected result set %d: %+v", i, summary)
		}
	}
	if job.ResultSets[0].ResultSetID != resultSetIDDefault {
		t.Fatalf("the first statement should keep the default result set ID, got %q", job.ResultSets[0].ResultSetID)
	}
	if insert := job.ResultSets[2]; insert.CommandTag != "INSERT 0 3" || insert.RowsAffected != 3 {
		t.Fatalf("unexpected INSERT result: %+v", insert)
	}

	selectSet := job.ResultSets[4]
	schema, err := qr.GetResultSchema(context.Background(), domain.GetResultSchemaRequest{JobID: job.JobID, ResultSetID: selectSet.ResultSetID})
	if err != nil || len(schema.Columns) != 2 || schema.Columns[0].Name != "x" {
		t.Fatalf("unexpected SELECT schema %+v (err %v)", schema, err)
	}
	rows, err := qr.GetRows(context.Background(), domain.GetRowsRequest{JobID: job.JobID, ResultSetID: selectSet.ResultSetID, Count: 10})
	if err != nil {
		t.Fatalf("GetRows returned error: %v", err)
	}
	if rows.RowCount != 3 || requireInt32(t, rows.Rows[2][0]) != 3 || requireString(t, rows.Rows[0][1]) != "5s" {
		t.Fatalf("unexpected SELECT rows: %+v", rows)
	}

	// A statement without rows has an empty schema, not the previous one's.
	insertSchema, err := qr.GetResultSchema(context.Background(), domain.GetResultSchemaRequest{JobID: job.JobID, ResultSetID: job.ResultSets[2].ResultSetID})
	if err != nil || len(insertSchema.Columns) != 0 {
		t.Fatalf("expected no columns for INSERT, got %+v (err %v)", insertSchema, err)
	}
}

func TestQueryRunnerStopsAtFirstFailedStatement(t *testing.T) {
	env := startTestPostgres(t)
	qr := NewQueryRunner(env.Profile, NewSessionManager(env.Profile))

	job := runScript(t, qr, scriptRequest(env, "select 1; select * from no_such_table; select 3", false))

	if job.Status != domain.JobFailed {
		t.Fatalf("expected failed job, got %+v", job)
	}
	if len(job.ResultSets) != 2 {
		t.Fatalf("expected the run to stop after the failed statement, got %+v", job.ResultSets)
	}
	if job.ResultSets[0].Error != nil || job.ResultSets[1].Error == nil {
		t.Fatalf("expected only the second statement to fail: %+v", job.ResultSets)
	}
	requireContains(t, job.ResultSets[1].Error.Message, "no_such_table")
	if job.Notice != "" {
		t.Fatalf("no transaction was open, expected no notice, got %q", job.Notice)
	}
	if job.Error == nil || !strings.HasPrefix(job.Error.Message, "Statement 2: ") {
		t.Fatalf("expected the job error to name statement 2, got %+v", job.Error)
	}

	// The statement that succeeded before the failure still has its rows.
	rows, err := qr.GetRows(context.Background(), domain.GetRowsRequest{JobID: job.JobID, Count: 10})
	if err != nil || rows.RowCount != 1 {
		t.Fatalf("expected the first statement's row, got %+v (err %v)", rows, err)
	}
}

func TestQueryRunnerContinuesAfterFailedStatementWhenAsked(t *testing.T) {
	env := startTestPostgres(t)
	qr := NewQueryRunner(env.Profile, NewSessionManager(env.Profile))

	job := runScript(t, qr, scriptRequest(env, "select 1; select * from no_such_table; select 3 as three", true))

	if job.Status != domain.JobFailed {
		t.Fatalf("a run with a failed statement should still report failure, got %+v", job)
	}
	if len(job.ResultSets) != 3 || job.ResultSets[1].Error == nil || job.ResultSets[2].Error != nil {
		t.Fatalf("expected all three statements, only the second failed: %+v", job.ResultSets)
	}
	rows, err := qr.GetRows(context.Background(), domain.GetRowsRequest{JobID: job.JobID, ResultSetID: job.ResultSets[2].ResultSetID, Count: 10})
	if err != nil || len(rows.Rows) != 1 || requireInt32(t, rows.Rows[0][0]) != 3 {
		t.Fatalf("expected the third statement's row, got %+v (err %v)", rows, err)
	}
}

func TestQueryRunnerCancelStopsRemainingStatements(t *testing.T) {
	env := startTestPostgres(t)
	qr := NewQueryRunner(env.Profile, NewSessionManager(env.Profile))

	handle, err := qr.RunQuery(context.Background(), scriptRequest(env, "select 1; select pg_sleep(10); select 3", true))
	if err != nil {
		t.Fatalf("RunQuery returned error: %v", err)
	}
	waitForJobStatus(t, context.Background(), qr, handle.ID(), domain.JobRunning, 3*time.Second)
	time.Sleep(300 * time.Millisecond) // into the sleep
	if err := qr.CancelJob(context.Background(), handle.ID()); err != nil {
		t.Fatalf("CancelJob returned error: %v", err)
	}

	job := waitForJobTerminal(t, context.Background(), qr, handle.ID(), 10*time.Second)
	if job.Status != domain.JobCanceled {
		t.Fatalf("expected canceled job, got %+v", job)
	}
	if len(job.ResultSets) != 1 {
		t.Fatalf("expected only the first statement's result, even with continue-on-error, got %+v", job.ResultSets)
	}
}

func TestQueryRunnerWarnsWhenScriptLeavesTransactionOpen(t *testing.T) {
	env := startTestPostgres(t, "create table items (id int)")
	qr := NewQueryRunner(env.Profile, NewSessionManager(env.Profile))

	open := runScript(t, qr, scriptRequest(env, "begin; insert into items values (1)", false))
	if open.Status != domain.JobSucceeded {
		t.Fatalf("expected succeeded job, got %+v", open)
	}
	requireContains(t, open.Notice, "without COMMIT")

	failed := runScript(t, qr, scriptRequest(env, "begin; insert into items values (2); select * from no_such_table; commit", false))
	if failed.Status != domain.JobFailed {
		t.Fatalf("expected failed job, got %+v", failed)
	}
	requireContains(t, failed.Notice, "failed")

	committed := runScript(t, qr, scriptRequest(env, "begin; insert into items values (3); commit", false))
	if committed.Notice != "" {
		t.Fatalf("a committed script needs no notice, got %q", committed.Notice)
	}

	// Only the committed row is there: the others were rolled back.
	check := runScript(t, qr, scriptRequest(env, "select count(*) as n from items; select max(id) from items", false))
	rows, err := qr.GetRows(context.Background(), domain.GetRowsRequest{JobID: check.JobID, Count: 1})
	if err != nil || len(rows.Rows) != 1 {
		t.Fatalf("GetRows: %+v (err %v)", rows, err)
	}
	if n, ok := rows.Rows[0][0].(int64); !ok || n != 1 {
		t.Fatalf("expected exactly the committed row, got %v", rows.Rows[0][0])
	}
}

func TestQueryRunnerRollBackLeavesDataUnchanged(t *testing.T) {
	env := startTestPostgres(t, "create table items (id int)", "insert into items values (1), (2), (3)")
	qr := NewQueryRunner(env.Profile, NewSessionManager(env.Profile))

	// What Explain Analyze of a write sends: the DELETE really runs, then is undone.
	req := scriptRequest(env, "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)\ndelete from items where id <= 2", false)
	req.Mode = domain.RunStatement
	req.RollBack = true
	explained := runScript(t, qr, req)
	if explained.Status != domain.JobSucceeded {
		t.Fatalf("expected succeeded job, got %+v", explained)
	}
	requireContains(t, explained.Notice, "rolled back")
	rows, err := qr.GetRows(context.Background(), domain.GetRowsRequest{JobID: explained.JobID, Count: 1})
	if err != nil || len(rows.Rows) != 1 {
		t.Fatalf("GetRows: %+v (err %v)", rows, err)
	}
	plan, _ := rows.Rows[0][0].(string)
	if plan == "" {
		encoded, _ := json.Marshal(rows.Rows[0][0])
		plan = string(encoded)
	}
	requireContains(t, plan, "ModifyTable")
	requireContains(t, plan, "Actual Rows")

	check := runScript(t, qr, scriptRequest(env, "select count(*) as n from items", false))
	counted, err := qr.GetRows(context.Background(), domain.GetRowsRequest{JobID: check.JobID, Count: 1})
	if err != nil || len(counted.Rows) != 1 {
		t.Fatalf("GetRows: %+v (err %v)", counted, err)
	}
	if n, ok := counted.Rows[0][0].(int64); !ok || n != 3 {
		t.Fatalf("expected all 3 rows still there, got %v", counted.Rows[0][0])
	}
}
