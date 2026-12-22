package domain

import "errors"

type RunMode string

const (
	RunSelection RunMode = "selection"
	RunStatement RunMode = "statement"
	RunScript    RunMode = "script"
)

type StatementRange struct {
	StartOffset int    `json:"startOffset"`
	EndOffset   int    `json:"endOffset"`
	Text        string `json:"text"`
}

type RunQueryRequest struct {
	ProfileID  ConnProfileID    `json:"profileId"`
	Database   string           `json:"database"`
	SQL        string           `json:"sql"`
	Statements []StatementRange `json:"statements"`
	Mode       RunMode          `json:"mode"`
	Limit      *int             `json:"limit"`
	ReadOnly   bool             `json:"readOnly"`
	// With several statements, run the rest after one fails instead of stopping.
	ContinueOnError bool `json:"continueOnError"`
	// Run inside a transaction that is always rolled back, so the data is left
	// as it was (Explain Analyze of a write). Safety checks still apply as usual.
	RollBack bool `json:"rollBack"`
	// Manual commit: begin a transaction and keep it open after the run, on a
	// session held until CommitTransaction or RollbackTransaction.
	ManualCommit bool `json:"manualCommit"`
	// Run inside this open transaction (from a previous job's summary).
	TransactionSessionID SessionID `json:"transactionSessionId"`
}

// TransactionState says whether a manual-commit run left its transaction open.
type TransactionState string

const (
	TransactionNone   TransactionState = ""
	TransactionOpen   TransactionState = "open"
	TransactionFailed TransactionState = "failed" // a statement failed: only a rollback is possible
)

// ErrTransactionGone: the transaction's session is gone (closed or lost), so
// Postgres rolled the transaction back.
var ErrTransactionGone = errors.New("the transaction is no longer open")

type RunQueryResponse struct {
	JobID      JobID     `json:"jobId"`
	SessionID  SessionID `json:"sessionId"`
	BackendPID int       `json:"backendPid"`
}

type JobStatus string

const (
	JobQueued    JobStatus = "queued"
	JobRunning   JobStatus = "running"
	JobSucceeded JobStatus = "succeeded"
	JobFailed    JobStatus = "failed"
	JobCanceled  JobStatus = "canceled"
)

type JobError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type ResultSetSummary struct {
	ResultSetID    ResultSetID `json:"resultSetId"`
	StatementIndex int         `json:"statementIndex"`
	CommandTag     string      `json:"commandTag"`
	RowsAffected   int64       `json:"rowsAffected"`
	RowCountKnown  bool        `json:"rowCountKnown"`
	RowCount       int64       `json:"rowCount"`
	// The statement's text, when the run had several statements.
	Statement string `json:"statement,omitempty"`
	// Why this statement failed, when the run had several statements.
	Error *JobError `json:"error,omitempty"`
}

type JobSummary struct {
	JobID      JobID              `json:"jobId"`
	ProfileID  ConnProfileID      `json:"profileId"`
	Database   string             `json:"database"`
	Status     JobStatus          `json:"status"`
	StartedAt  int64              `json:"startedAt"`
	EndedAt    int64              `json:"endedAt"`
	Error      *JobError          `json:"error"`
	ResultSets []ResultSetSummary `json:"resultSets"`
	// Something the user should know about how the run ended, e.g. that it
	// left a transaction open, which was rolled back.
	Notice string `json:"notice,omitempty"`
	// Set when the run left a manual-commit transaction open: pass the session
	// ID back to keep running in it, or to commit or roll it back.
	TransactionState     TransactionState `json:"transactionState,omitempty"`
	TransactionSessionID SessionID        `json:"transactionSessionId,omitempty"`
}

type GetResultSchemaRequest struct {
	JobID       JobID       `json:"jobId"`
	ResultSetID ResultSetID `json:"resultSetId"`
}

type GetRowsRequest struct {
	JobID       JobID       `json:"jobId"`
	ResultSetID ResultSetID `json:"resultSetId"`
	Start       int         `json:"start"`
	Count       int         `json:"count"`
}
