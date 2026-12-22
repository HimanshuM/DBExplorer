package postgres

import (
	"context"
	"errors"
	"fmt"

	"dbx/internal/domain"
)

// A manual-commit transaction outlives the run that began it: its session is
// held here between runs, until Commit or Rollback ends it and closes the session.
type heldTransaction struct {
	session *sessionHandle
	// A job is running on the session; only one at a time.
	busy bool
	// Rolled back by RollbackAll while busy: close it when the job ends.
	abandoned bool
}

// The savepoint Explain Analyze uses to undo its statement inside an open transaction.
const rollbackSavepoint = "dbx_rollback"

func keepsTransaction(req domain.RunQueryRequest) bool {
	return req.ManualCommit || req.TransactionSessionID != ""
}

// claimTransaction marks an open transaction busy for a new job and returns its session.
func (qr *QueryRunner) claimTransaction(id domain.SessionID, database string) (*sessionHandle, error) {
	qr.txMu.Lock()
	defer qr.txMu.Unlock()
	held, ok := qr.transactions[id]
	if !ok {
		return nil, fmt.Errorf("%w: its connection was closed, so Postgres rolled it back", domain.ErrTransactionGone)
	}
	if held.busy {
		return nil, errors.New("a query is already running in this transaction")
	}
	if database != "" && held.session.info.Database != database {
		return nil, fmt.Errorf("the open transaction is on database %q, not %q: commit or roll it back first", held.session.info.Database, database)
	}
	held.busy = true
	return held.session, nil
}

func (qr *QueryRunner) unclaimTransaction(id domain.SessionID) {
	qr.txMu.Lock()
	defer qr.txMu.Unlock()
	if held, ok := qr.transactions[id]; ok {
		held.busy = false
	}
}

// HasTransaction reports whether this runner holds the open transaction id.
func (qr *QueryRunner) HasTransaction(id domain.SessionID) bool {
	qr.txMu.Lock()
	defer qr.txMu.Unlock()
	_, ok := qr.transactions[id]
	return ok
}

// RollbackAll rolls back every open transaction, for when the UI that owned them
// is gone (a reload). A transaction with a job running is closed when the job ends.
// It returns how many there were.
func (qr *QueryRunner) RollbackAll(ctx context.Context) int {
	qr.txMu.Lock()
	var idle []domain.SessionID
	count := len(qr.transactions)
	for id, held := range qr.transactions {
		if held.busy {
			held.abandoned = true
			continue
		}
		idle = append(idle, id)
		delete(qr.transactions, id)
	}
	qr.txMu.Unlock()
	for _, id := range idle {
		// Closing the session rolls the transaction back.
		_ = qr.sessionManager.ReleaseDedicatedSession(ctx, id)
	}
	return count
}

// EndTransaction commits or rolls back an open transaction and closes its session.
func (qr *QueryRunner) EndTransaction(ctx context.Context, id domain.SessionID, commit bool) error {
	qr.txMu.Lock()
	held, ok := qr.transactions[id]
	switch {
	case !ok:
		qr.txMu.Unlock()
		return fmt.Errorf("%w: its connection was closed, so Postgres rolled it back", domain.ErrTransactionGone)
	case held.busy:
		qr.txMu.Unlock()
		return errors.New("a query is still running in this transaction: wait for it, or cancel it, first")
	}
	delete(qr.transactions, id)
	qr.txMu.Unlock()
	// Closing the session also rolls back whatever is left, e.g. after a failed COMMIT.
	defer func() { _ = qr.sessionManager.ReleaseDedicatedSession(context.Background(), id) }()

	if !commit {
		if _, err := held.session.conn.Exec(ctx, "rollback"); err != nil {
			return fmt.Errorf("roll back: %w", err)
		}
		return nil
	}
	tag, err := held.session.conn.Exec(ctx, "commit")
	if err != nil {
		return fmt.Errorf("commit: %w", err)
	}
	// COMMIT of a failed transaction "succeeds" with a ROLLBACK tag.
	if tag.String() == "ROLLBACK" {
		return errors.New("the transaction had failed, so Postgres rolled it back instead of committing it")
	}
	return nil
}

// settleSession runs once a job's statements are done, before its final status is
// published: it undoes a RollBack run and records whether a transaction is left open.
func (qr *QueryRunner) settleSession(job *Job, session *sessionHandle) {
	job.mu.Lock()
	if job.settled {
		job.mu.Unlock()
		return
	}
	job.settled = true
	inHeld := job.inHeldTransaction
	job.mu.Unlock()

	ctx := context.Background()
	if job.request.RollBack {
		if inHeld {
			// Back to where the open transaction was, which also clears a failure since.
			_, _ = session.conn.Exec(ctx, "rollback to savepoint "+rollbackSavepoint)
			_, _ = session.conn.Exec(ctx, "release savepoint "+rollbackSavepoint)
		} else {
			_, _ = session.conn.Exec(ctx, "rollback")
		}
	}
	if !keepsTransaction(job.request) {
		return
	}
	state := domain.TransactionNone
	switch session.conn.PgConn().TxStatus() {
	case 'T':
		state = domain.TransactionOpen
	case 'E':
		state = domain.TransactionFailed
	}
	job.mu.Lock()
	job.transactionState = state
	job.mu.Unlock()
}

// finishSession hands a session with an open transaction back to the held list,
// and closes any other.
func (qr *QueryRunner) finishSession(job *Job, session *sessionHandle) {
	qr.settleSession(job, session)
	job.mu.Lock()
	state := job.transactionState
	inHeld := job.inHeldTransaction
	if state != domain.TransactionNone {
		job.sessionReleased = true // held, not closed: DisposeJob must leave it alone
	}
	job.mu.Unlock()

	if state != domain.TransactionNone {
		qr.txMu.Lock()
		previous, ok := qr.transactions[session.info.ID]
		abandoned := ok && previous.abandoned
		if abandoned {
			delete(qr.transactions, session.info.ID)
		} else {
			qr.transactions[session.info.ID] = &heldTransaction{session: session}
		}
		qr.txMu.Unlock()
		if !abandoned {
			return
		}
		job.mu.Lock()
		job.sessionReleased = false
		job.mu.Unlock()
		qr.releaseJobSession(context.Background(), job)
		return
	}
	if inHeld {
		// The script ended the transaction itself (COMMIT or ROLLBACK).
		qr.txMu.Lock()
		delete(qr.transactions, session.info.ID)
		qr.txMu.Unlock()
	}
	qr.releaseJobSession(context.Background(), job)
}
