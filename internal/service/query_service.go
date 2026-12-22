package service

import (
	"context"
	"fmt"

	"dbx/internal/domain"
	"dbx/internal/driver"
	"dbx/internal/sqlsafety"
)

type QueryService struct {
	*connCache
}

func NewQueryService(registry *driver.Registry, profiles map[domain.ConnProfileID]domain.ConnProfile) *QueryService {
	return &QueryService{connCache: newConnCache(registry, profiles, true)}
}

// connForJob returns the connection that ran jobID: the profile's current
// connection, or one it replaced when the profile was edited after the job
// started. If no connection knows the job, the current one is returned so the
// caller gets its "not found" error.
func (s *QueryService) connForJob(ctx context.Context, profileID domain.ConnProfileID, jobID domain.JobID) (driver.DriverConn, error) {
	conn, _, err := s.getOrOpenConn(ctx, profileID)
	if err != nil {
		return nil, err
	}
	if _, err := conn.QueryRunner().GetJob(ctx, jobID); err == nil {
		return conn, nil
	}
	for _, old := range s.retiredConns(profileID) {
		if _, err := old.QueryRunner().GetJob(ctx, jobID); err == nil {
			return old, nil
		}
	}
	return conn, nil
}

func (s *QueryService) RunQuery(ctx context.Context, req domain.RunQueryRequest) (domain.RunQueryResponse, error) {
	conn, _, err := s.getOrOpenConn(ctx, req.ProfileID)
	if err != nil {
		return domain.RunQueryResponse{}, err
	}

	// The runner runs these one by one: the same split the safety check uses,
	// so what was checked is what runs.
	req.Statements = statementRanges(req.SQL)

	handle, err := conn.QueryRunner().RunQuery(ctx, req)
	if err != nil {
		return domain.RunQueryResponse{}, fmt.Errorf("run query: %w", err)
	}

	return domain.RunQueryResponse{JobID: handle.ID(), SessionID: handle.SessionID(), BackendPID: handle.BackendPID()}, nil
}

// EndTransaction commits or rolls back a manual-commit transaction. It may live
// on a connection the profile has since replaced, so those are searched too.
func (s *QueryService) EndTransaction(ctx context.Context, profileID domain.ConnProfileID, sessionID domain.SessionID, commit bool) error {
	conn, _, err := s.getOrOpenConn(ctx, profileID)
	if err != nil {
		return err
	}
	for _, candidate := range append([]driver.DriverConn{conn}, s.retiredConns(profileID)...) {
		runner, ok := candidate.QueryRunner().(driver.TransactionRunner)
		if ok && runner.HasTransaction(sessionID) {
			return runner.EndTransaction(ctx, sessionID, commit)
		}
	}
	return fmt.Errorf("%w: its connection was closed, so Postgres rolled it back", domain.ErrTransactionGone)
}

// RollbackAllTransactions rolls back every open manual-commit transaction.
func (s *QueryService) RollbackAllTransactions(ctx context.Context) int {
	count := 0
	for _, conn := range s.allConns() {
		if runner, ok := conn.QueryRunner().(driver.TransactionRunner); ok {
			count += runner.RollbackAll(ctx)
		}
	}
	return count
}

func (s *QueryService) GetJob(ctx context.Context, profileID domain.ConnProfileID, jobID domain.JobID) (domain.JobSummary, error) {
	conn, err := s.connForJob(ctx, profileID, jobID)
	if err != nil {
		return domain.JobSummary{}, err
	}
	return conn.QueryRunner().GetJob(ctx, jobID)
}

func (s *QueryService) GetResultSchema(ctx context.Context, profileID domain.ConnProfileID, req domain.GetResultSchemaRequest) (domain.ResultSchema, error) {
	conn, err := s.connForJob(ctx, profileID, req.JobID)
	if err != nil {
		return domain.ResultSchema{}, err
	}
	return conn.QueryRunner().GetResultSchema(ctx, req)
}

func (s *QueryService) GetRows(ctx context.Context, profileID domain.ConnProfileID, req domain.GetRowsRequest) (domain.GetRowsResponse, error) {
	conn, err := s.connForJob(ctx, profileID, req.JobID)
	if err != nil {
		return domain.GetRowsResponse{}, err
	}
	return conn.QueryRunner().GetRows(ctx, req)
}

func (s *QueryService) CancelJob(ctx context.Context, profileID domain.ConnProfileID, jobID domain.JobID) error {
	conn, err := s.connForJob(ctx, profileID, jobID)
	if err != nil {
		return err
	}
	if err := conn.QueryRunner().CancelJob(ctx, jobID); err == nil {
		return nil
	} else if fallbackErr := s.cancelUniqueLiveJob(ctx, profileID, jobID); fallbackErr == nil {
		return nil
	} else {
		return err
	}
}

func (s *QueryService) cancelUniqueLiveJob(ctx context.Context, requestedProfileID domain.ConnProfileID, jobID domain.JobID) error {
	s.mu.RLock()
	candidates := make([]driver.DriverConn, 0, len(s.conns))
	for profileID, conn := range s.conns {
		if profileID == requestedProfileID {
			continue
		}
		candidates = append(candidates, conn)
	}
	s.mu.RUnlock()

	matches := make([]driver.DriverConn, 0, 1)
	for _, conn := range candidates {
		summary, err := conn.QueryRunner().GetJob(ctx, jobID)
		if err != nil {
			continue
		}
		if summary.Status == domain.JobQueued || summary.Status == domain.JobRunning {
			matches = append(matches, conn)
		}
	}

	if len(matches) == 0 {
		return fmt.Errorf("job %q not found in other open connections", jobID)
	}
	if len(matches) > 1 {
		return fmt.Errorf("job %q is ambiguous across open connections", jobID)
	}

	return matches[0].QueryRunner().CancelJob(ctx, jobID)
}

func (s *QueryService) DisposeJob(ctx context.Context, profileID domain.ConnProfileID, jobID domain.JobID) error {
	conn, err := s.connForJob(ctx, profileID, jobID)
	if err != nil {
		return err
	}
	return conn.QueryRunner().DisposeJob(ctx, jobID)
}

func statementRanges(sql string) []domain.StatementRange {
	texts := sqlsafety.Statements(sql)
	ranges := make([]domain.StatementRange, 0, len(texts))
	for _, text := range texts {
		ranges = append(ranges, domain.StatementRange{Text: text})
	}
	return ranges
}
