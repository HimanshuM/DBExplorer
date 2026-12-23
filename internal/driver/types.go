package driver

import (
	"context"
	"io"

	"dbx/internal/domain"
)

type Capabilities struct {
	ParallelQueries     bool `json:"parallelQueries"`
	CancelQuery         bool `json:"cancelQuery"`
	SchemaExplorer      bool `json:"schemaExplorer"`
	TableEditor         bool `json:"tableEditor"`
	StreamingResults    bool `json:"streamingResults"`
	TransactionalEditor bool `json:"transactionalEditor"`
}

type DriverFactory interface {
	Kind() domain.ConnectionKind
	DisplayName() string
	Capabilities() Capabilities
	Open(ctx context.Context, profile domain.ConnProfile, secret domain.SecretRef) (DriverConn, error)
	TestConnection(ctx context.Context, profile domain.ConnProfile, secret domain.SecretRef) (domain.ConnectionTestResult, error)
}

type DriverConn interface {
	Kind() domain.ConnectionKind
	Capabilities() Capabilities
	Close() error
	SessionManager() SessionManager
	QueryRunner() QueryRunner
	Explorer() Explorer
}

type SessionInfo struct {
	ID         domain.SessionID     `json:"id"`
	ProfileID  domain.ConnProfileID `json:"profileId"`
	Database   string               `json:"database"`
	BackendPID int                  `json:"backendPid"`
}

type SessionManager interface {
	AcquireDedicatedSession(ctx context.Context, database string) (SessionHandle, error)
	ReleaseDedicatedSession(ctx context.Context, sessionID domain.SessionID) error
}

type SessionHandle interface {
	Info() SessionInfo
	Close() error
}

type QueryRunner interface {
	RunQuery(ctx context.Context, req domain.RunQueryRequest) (JobHandle, error)
	CancelJob(ctx context.Context, jobID domain.JobID) error
	GetJob(ctx context.Context, jobID domain.JobID) (domain.JobSummary, error)
	GetResultSchema(ctx context.Context, req domain.GetResultSchemaRequest) (domain.ResultSchema, error)
	GetRows(ctx context.Context, req domain.GetRowsRequest) (domain.GetRowsResponse, error)
	DisposeJob(ctx context.Context, jobID domain.JobID) error
}

// DryRunner is implemented by query runners that can dry-run statements: run
// them in a transaction that is always rolled back and report their effect.
type DryRunner interface {
	DryRun(ctx context.Context, database string, statements []string) ([]domain.DryRunResult, error)
}

// TransactionRunner is implemented by query runners that can keep a
// manual-commit transaction open between runs (RunQueryRequest.ManualCommit).
type TransactionRunner interface {
	HasTransaction(id domain.SessionID) bool
	EndTransaction(ctx context.Context, id domain.SessionID, commit bool) error
	RollbackAll(ctx context.Context) int
}

// ActivityProvider is implemented by explorers that can show the server's
// sessions and locks, and cancel or end a session.
type ActivityProvider interface {
	Activity(ctx context.Context, database string) (domain.ActivitySnapshot, error)
	SignalBackend(ctx context.Context, database string, pid int, terminate bool) error
}

// ForeignKeyLinker is implemented by explorers that can list the foreign keys
// of tables by their OIDs, for links from result cells.
type ForeignKeyLinker interface {
	ForeignKeyLinks(ctx context.Context, database string, tableOIDs []uint32) ([]domain.ForeignKeyLink, error)
}

// SchemaSnapshotter is implemented by explorers that can read a database's
// structure for a schema comparison.
type SchemaSnapshotter interface {
	SchemaSnapshot(ctx context.Context, database string) (domain.SchemaSnapshot, error)
}

// CSVCopier is implemented by query runners that can bulk-load CSV text with COPY.
type CSVCopier interface {
	CopyCSV(ctx context.Context, database string, copySQL string, data io.Reader, dryRun bool) (int64, error)
}

// ServerInfoProvider is implemented by explorers that can describe their server.
type ServerInfoProvider interface {
	ServerInfo(ctx context.Context) (domain.ServerInfo, error)
}

type Explorer interface {
	ListDatabases(ctx context.Context) ([]domain.ExplorerDatabase, error)
	ListSchemas(ctx context.Context, database string) ([]domain.ExplorerSchema, error)
	ListSchemaObjects(ctx context.Context, database string, schema string) ([]domain.ExplorerObject, error)
	GetTableInfo(ctx context.Context, database string, schema string, table string) (domain.TableInfo, error)
	GetObjectInfo(ctx context.Context, database string, schema string, name string, kind domain.ExplorerObjectKind) (domain.ObjectInfo, error)
}

type JobHandle interface {
	ID() domain.JobID
	SessionID() domain.SessionID
	BackendPID() int
}
