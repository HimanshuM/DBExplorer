//go:build integration

package postgres

import (
	"context"
	"errors"
	"testing"

	"dbx/internal/domain"
)

// countItems counts the committed rows, from a session of its own.
func countItems(t *testing.T, qr *QueryRunner, env *testPostgresEnv) int64 {
	t.Helper()
	job := runScript(t, qr, scriptRequest(env, "select count(*) from items", false))
	rows, err := qr.GetRows(context.Background(), domain.GetRowsRequest{JobID: job.JobID, Count: 1})
	if err != nil || len(rows.Rows) != 1 {
		t.Fatalf("count: %+v (err %v)", rows, err)
	}
	n, _ := rows.Rows[0][0].(int64)
	return n
}

func manualRequest(env *testPostgresEnv, sql string, session domain.SessionID) domain.RunQueryRequest {
	req := scriptRequest(env, sql, false)
	req.ManualCommit = true
	req.TransactionSessionID = session
	return req
}

func TestManualCommitKeepsTransactionOpenUntilCommit(t *testing.T) {
	env := startTestPostgres(t, "create table items (id int)")
	qr := NewQueryRunner(env.Profile, NewSessionManager(env.Profile))

	first := runScript(t, qr, manualRequest(env, "insert into items values (1)", ""))
	if first.Status != domain.JobSucceeded || first.TransactionState != domain.TransactionOpen || first.TransactionSessionID == "" {
		t.Fatalf("expected an open transaction, got %+v", first)
	}
	session := first.TransactionSessionID

	// A second run continues the same transaction and sees its own uncommitted row.
	second := runScript(t, qr, manualRequest(env, "insert into items values (2); select count(*) from items", session))
	if second.Status != domain.JobSucceeded || second.TransactionSessionID != session {
		t.Fatalf("expected the same open transaction, got %+v", second)
	}
	rows, _ := qr.GetRows(context.Background(), domain.GetRowsRequest{JobID: second.JobID, ResultSetID: second.ResultSets[1].ResultSetID, Count: 1})
	if n, _ := rows.Rows[0][0].(int64); n != 2 {
		t.Fatalf("the transaction should see its 2 rows, got %v", rows.Rows)
	}
	if n := countItems(t, qr, env); n != 0 {
		t.Fatalf("other sessions must not see uncommitted rows, got %d", n)
	}

	if err := qr.EndTransaction(context.Background(), session, true); err != nil {
		t.Fatalf("commit: %v", err)
	}
	if qr.HasTransaction(session) {
		t.Fatalf("a committed transaction should be gone")
	}
	if n := countItems(t, qr, env); n != 2 {
		t.Fatalf("expected 2 committed rows, got %d", n)
	}
	if err := qr.EndTransaction(context.Background(), session, true); !errors.Is(err, domain.ErrTransactionGone) {
		t.Fatalf("ending it twice should report it gone, got %v", err)
	}
}

func TestManualCommitRollbackAndFailedTransaction(t *testing.T) {
	env := startTestPostgres(t, "create table items (id int)")
	qr := NewQueryRunner(env.Profile, NewSessionManager(env.Profile))

	open := runScript(t, qr, manualRequest(env, "insert into items values (1)", ""))
	if err := qr.EndTransaction(context.Background(), open.TransactionSessionID, false); err != nil {
		t.Fatalf("rollback: %v", err)
	}
	if n := countItems(t, qr, env); n != 0 {
		t.Fatalf("rolled back rows must be gone, got %d", n)
	}

	// A failed statement leaves the transaction failed; COMMIT then rolls back.
	open = runScript(t, qr, manualRequest(env, "insert into items values (1)", ""))
	failed := runScript(t, qr, manualRequest(env, "select * from no_such_table", open.TransactionSessionID))
	if failed.Status != domain.JobFailed || failed.TransactionState != domain.TransactionFailed {
		t.Fatalf("expected a failed transaction, got %+v", failed)
	}
	err := qr.EndTransaction(context.Background(), open.TransactionSessionID, true)
	requireContains(t, errString(err), "rolled it back instead of committing")
	if n := countItems(t, qr, env); n != 0 {
		t.Fatalf("a failed transaction must not commit, got %d", n)
	}
}

func TestManualCommitScriptThatCommitsItselfClosesTheSession(t *testing.T) {
	env := startTestPostgres(t, "create table items (id int)")
	qr := NewQueryRunner(env.Profile, NewSessionManager(env.Profile))

	job := runScript(t, qr, manualRequest(env, "insert into items values (1); commit", ""))
	if job.Status != domain.JobSucceeded || job.TransactionState != domain.TransactionNone || job.TransactionSessionID != "" {
		t.Fatalf("expected no open transaction, got %+v", job)
	}
	if job.Notice != "" {
		t.Fatalf("no notice expected, got %q", job.Notice)
	}
	if n := countItems(t, qr, env); n != 1 {
		t.Fatalf("expected the committed row, got %d", n)
	}
}

func TestExplainAnalyzeInsideOpenTransactionKeepsIt(t *testing.T) {
	env := startTestPostgres(t, "create table items (id int)")
	qr := NewQueryRunner(env.Profile, NewSessionManager(env.Profile))

	open := runScript(t, qr, manualRequest(env, "insert into items values (1), (2)", ""))
	explain := scriptRequest(env, "EXPLAIN (ANALYZE, FORMAT JSON)\ndelete from items", false)
	explain.RollBack = true
	explain.TransactionSessionID = open.TransactionSessionID
	explained := runScript(t, qr, explain)
	if explained.Status != domain.JobSucceeded || explained.TransactionState != domain.TransactionOpen {
		t.Fatalf("expected the transaction still open, got %+v", explained)
	}
	requireContains(t, explained.Notice, "open transaction is as it was")

	check := runScript(t, qr, manualRequest(env, "select count(*) from items", open.TransactionSessionID))
	rows, _ := qr.GetRows(context.Background(), domain.GetRowsRequest{JobID: check.JobID, Count: 1})
	if n, _ := rows.Rows[0][0].(int64); n != 2 {
		t.Fatalf("the transaction's rows should survive the explained delete, got %v", rows.Rows)
	}
	if err := qr.EndTransaction(context.Background(), open.TransactionSessionID, false); err != nil {
		t.Fatalf("rollback: %v", err)
	}
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func TestRollbackAllEndsEveryOpenTransaction(t *testing.T) {
	env := startTestPostgres(t, "create table items (id int)")
	qr := NewQueryRunner(env.Profile, NewSessionManager(env.Profile))

	first := runScript(t, qr, manualRequest(env, "insert into items values (1)", ""))
	second := runScript(t, qr, manualRequest(env, "insert into items values (2)", ""))
	if n := qr.RollbackAll(context.Background()); n != 2 {
		t.Fatalf("expected 2 open transactions, got %d", n)
	}
	if qr.HasTransaction(first.TransactionSessionID) || qr.HasTransaction(second.TransactionSessionID) {
		t.Fatalf("no transaction should be left")
	}
	if n := countItems(t, qr, env); n != 0 {
		t.Fatalf("both transactions should be rolled back, got %d rows", n)
	}
}
