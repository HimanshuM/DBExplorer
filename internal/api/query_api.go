package api

import (
	"context"

	"dbx/internal/domain"
	"dbx/internal/service"
)

type QueryAPI struct {
	service *service.QueryService
}

func NewQueryAPI(service *service.QueryService) *QueryAPI {
	return &QueryAPI{service: service}
}

func (a *QueryAPI) RunQuery(req domain.RunQueryRequest) (domain.RunQueryResponse, error) {
	return a.service.RunQuery(context.Background(), req)
}

// CheckRun reports, before running req, whether it is blocked by a read-only
// tab or needs confirmation, with dry-run results for data-modifying statements.
func (a *QueryAPI) CheckRun(req domain.RunQueryRequest) (domain.RunCheck, error) {
	return a.service.CheckRun(context.Background(), req)
}

// DryRunQuery is CheckRun with every data-modifying statement dry-run (in a
// transaction that is rolled back), whether or not the run needs confirmation.
func (a *QueryAPI) DryRunQuery(req domain.RunQueryRequest) (domain.RunCheck, error) {
	return a.service.DryRunQuery(context.Background(), req)
}

// CommitTransaction commits a manual-commit transaction and closes its session.
func (a *QueryAPI) CommitTransaction(profileID domain.ConnProfileID, sessionID domain.SessionID) error {
	return a.service.EndTransaction(context.Background(), profileID, sessionID, true)
}

// RollbackTransaction rolls back a manual-commit transaction and closes its session.
func (a *QueryAPI) RollbackTransaction(profileID domain.ConnProfileID, sessionID domain.SessionID) error {
	return a.service.EndTransaction(context.Background(), profileID, sessionID, false)
}

// RollbackAllTransactions rolls back every open manual-commit transaction. The
// page calls it when it loads: no transaction from before can belong to it.
func (a *QueryAPI) RollbackAllTransactions() int {
	return a.service.RollbackAllTransactions(context.Background())
}

func (a *QueryAPI) GetJob(profileID domain.ConnProfileID, jobID domain.JobID) (domain.JobSummary, error) {
	return a.service.GetJob(context.Background(), profileID, jobID)
}

func (a *QueryAPI) GetResultSchema(profileID domain.ConnProfileID, req domain.GetResultSchemaRequest) (domain.ResultSchema, error) {
	return a.service.GetResultSchema(context.Background(), profileID, req)
}

func (a *QueryAPI) GetRows(profileID domain.ConnProfileID, req domain.GetRowsRequest) (domain.GetRowsResponse, error) {
	return a.service.GetRows(context.Background(), profileID, req)
}

func (a *QueryAPI) CancelJob(profileID domain.ConnProfileID, jobID domain.JobID) error {
	return a.service.CancelJob(context.Background(), profileID, jobID)
}

func (a *QueryAPI) DisposeJob(profileID domain.ConnProfileID, jobID domain.JobID) error {
	return a.service.DisposeJob(context.Background(), profileID, jobID)
}
