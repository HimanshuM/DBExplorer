package postgres

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"dbx/internal/domain"
	"dbx/internal/driver"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

const (
	resultSetIDDefault        = domain.ResultSetID("rs_1")
	pgCodeQueryCanceled       = "57014"
	pgCodeReadOnlyTransaction = "25006" // read_only_sql_transaction
)

type QueryRunner struct {
	profile        domain.ConnProfile
	sessionManager *SessionManager
	jobCounter     uint64
	registry       *JobRegistry
	emitter        JobEventEmitter

	txMu         sync.Mutex
	transactions map[domain.SessionID]*heldTransaction
}

type QueryRunnerOption func(*QueryRunner)

type JobEventEmitter interface {
	EmitQueued(ctx context.Context, summary domain.JobSummary)
	EmitStarted(ctx context.Context, summary domain.JobSummary)
	EmitResultSet(ctx context.Context, summary domain.JobSummary, schema domain.ResultSchema)
	EmitCompleted(ctx context.Context, summary domain.JobSummary)
	EmitFailed(ctx context.Context, summary domain.JobSummary)
	EmitCanceled(ctx context.Context, summary domain.JobSummary)
}

type noopJobEventEmitter struct{}

func (noopJobEventEmitter) EmitQueued(context.Context, domain.JobSummary)                         {}
func (noopJobEventEmitter) EmitStarted(context.Context, domain.JobSummary)                        {}
func (noopJobEventEmitter) EmitResultSet(context.Context, domain.JobSummary, domain.ResultSchema) {}
func (noopJobEventEmitter) EmitCompleted(context.Context, domain.JobSummary)                      {}
func (noopJobEventEmitter) EmitFailed(context.Context, domain.JobSummary)                         {}
func (noopJobEventEmitter) EmitCanceled(context.Context, domain.JobSummary)                       {}

type JobRegistry struct {
	mu   sync.RWMutex
	jobs map[domain.JobID]*Job
}

type Job struct {
	id         domain.JobID
	sessionID  domain.SessionID
	backendPID int
	profileID  domain.ConnProfileID
	database   string
	request    domain.RunQueryRequest

	mu sync.RWMutex

	status          domain.JobStatus
	createdAt       int64
	startedAt       int64
	endedAt         int64
	jobErr          *domain.JobError
	notice          string
	cancelRequested bool
	cancelStarted   bool
	sessionReleased bool
	disposed        bool

	// Ran in a transaction held open from an earlier job.
	inHeldTransaction bool
	// settleSession has run; transactionState is what it found.
	settled          bool
	transactionState domain.TransactionState

	// One entry per statement run, parallel to resultSets.
	results    []jobResult
	resultSets []domain.ResultSetSummary

	done chan struct{}
}

// jobResult holds what one statement returned.
type jobResult struct {
	schema domain.ResultSchema
	rows   [][]any
}

type jobHandle struct {
	id         domain.JobID
	sessionID  domain.SessionID
	backendPID int
}

func NewQueryRunner(profile domain.ConnProfile, sm *SessionManager, opts ...QueryRunnerOption) *QueryRunner {
	qr := &QueryRunner{
		profile:        profile,
		sessionManager: sm,
		registry:       NewJobRegistry(),
		emitter:        noopJobEventEmitter{},
		transactions:   make(map[domain.SessionID]*heldTransaction),
	}
	for _, opt := range opts {
		opt(qr)
	}
	if qr.emitter == nil {
		qr.emitter = noopJobEventEmitter{}
	}
	return qr
}

func WithJobEventEmitter(emitter JobEventEmitter) QueryRunnerOption {
	return func(qr *QueryRunner) {
		if emitter != nil {
			qr.emitter = emitter
		}
	}
}

func NewJobRegistry() *JobRegistry {
	return &JobRegistry{jobs: make(map[domain.JobID]*Job)}
}

func (r *JobRegistry) Put(job *Job) {
	r.mu.Lock()
	r.jobs[job.id] = job
	r.mu.Unlock()
}

func (r *JobRegistry) Get(jobID domain.JobID) (*Job, bool) {
	r.mu.RLock()
	job, ok := r.jobs[jobID]
	r.mu.RUnlock()
	return job, ok
}

func (r *JobRegistry) Delete(jobID domain.JobID) (*Job, bool) {
	r.mu.Lock()
	job, ok := r.jobs[jobID]
	if ok {
		delete(r.jobs, jobID)
	}
	r.mu.Unlock()
	return job, ok
}

func (qr *QueryRunner) RunQuery(ctx context.Context, req domain.RunQueryRequest) (driver.JobHandle, error) {
	var h *sessionHandle
	held := req.TransactionSessionID != ""
	// giveBack undoes taking the session when the job can't start.
	var giveBack func()
	if held {
		session, err := qr.claimTransaction(req.TransactionSessionID, req.Database)
		if err != nil {
			return nil, err
		}
		h = session
		giveBack = func() { qr.unclaimTransaction(h.info.ID) }
	} else {
		session, err := qr.sessionManager.AcquireDedicatedSession(ctx, req.Database)
		if err != nil {
			return nil, fmt.Errorf("acquire dedicated session: %w", err)
		}
		handle, ok := session.(*sessionHandle)
		if !ok {
			_ = session.Close()
			return nil, fmt.Errorf("internal session type assertion failed")
		}
		h = handle
		giveBack = func() { _ = session.Close() }

		// Each job has its own session, so this affects only this job. Postgres then
		// rejects any write (SQLSTATE 25006). It guards against accidents, not
		// against a script that deliberately turns it off again. A held transaction
		// keeps the mode it began with.
		if req.ReadOnly {
			if _, err := h.conn.Exec(ctx, "set default_transaction_read_only = on"); err != nil {
				giveBack()
				return nil, fmt.Errorf("make session read-only: %w", err)
			}
		}
	}

	var begin string
	switch {
	case req.RollBack && held:
		begin = "savepoint " + rollbackSavepoint
	case req.RollBack || req.ManualCommit:
		begin = "begin"
	}
	if begin != "" {
		if _, err := h.conn.Exec(ctx, begin); err != nil {
			giveBack()
			return nil, fmt.Errorf("start the transaction: %w", err)
		}
	}

	next := atomic.AddUint64(&qr.jobCounter, 1)
	jobID := domain.JobID(fmt.Sprintf("job_%d", next))

	now := time.Now().UnixMilli()
	job := &Job{
		id:         jobID,
		sessionID:  h.info.ID,
		backendPID: h.info.BackendPID,
		profileID:  req.ProfileID,
		database:   h.info.Database,
		request:    req,
		status:     domain.JobQueued,
		createdAt:  now,
		results:    make([]jobResult, 0),
		resultSets: make([]domain.ResultSetSummary, 0),
		done:       make(chan struct{}),
	}
	job.inHeldTransaction = held
	if req.RollBack {
		job.notice = rolledBackNotice
		if held {
			job.notice = rolledBackInTransactionNotice
		}
	}

	qr.registry.Put(job)
	queued := job.snapshot()
	qr.emitter.EmitQueued(ctx, queued)

	go qr.runJob(context.Background(), job, h)

	return &jobHandle{id: jobID, sessionID: h.info.ID, backendPID: h.info.BackendPID}, nil
}

const (
	rolledBackNotice              = "Ran inside a transaction that was rolled back, so no data changed."
	rolledBackInTransactionNotice = "Its changes were rolled back; the open transaction is as it was before."
)

func (qr *QueryRunner) runJob(ctx context.Context, job *Job, session *sessionHandle) {
	defer func() {
		qr.finishSession(job, session)
		closeJobDone(job)
	}()

	startedSnapshot := qr.markJobRunning(job)
	qr.emitter.EmitStarted(ctx, startedSnapshot)

	statements := make([]string, 0, len(job.request.Statements))
	for _, statement := range job.request.Statements {
		statements = append(statements, statement.Text)
	}
	if len(statements) <= 1 {
		qr.runSingleStatement(ctx, job, session, startedSnapshot)
		return
	}
	qr.runStatements(ctx, job, session, statements)
}

// runSingleStatement runs the request's SQL as one query.
func (qr *QueryRunner) runSingleStatement(ctx context.Context, job *Job, session *sessionHandle, startedSnapshot domain.JobSummary) {
	schema, rows, resultSummary, runErr := qr.executeSingleResultQuery(ctx, session, job.request.SQL, job.request.Limit)
	qr.settleSession(job, session)
	if runErr == nil {
		job.mu.Lock()
		if !isTerminal(job.status) {
			job.results = []jobResult{{schema: schema, rows: rows}}
			job.resultSets = []domain.ResultSetSummary{resultSummary}
			job.status = domain.JobSucceeded
			job.startedAt = startedSnapshot.StartedAt
			job.endedAt = time.Now().UnixMilli()
			job.jobErr = nil
			jobSummary := job.snapshotLocked()
			job.mu.Unlock()

			qr.emitter.EmitResultSet(ctx, jobSummary, schema)
			qr.emitter.EmitCompleted(ctx, jobSummary)
			return
		}
		job.mu.Unlock()
		return
	}

	status, jobErr := qr.classifyExecutionError(job, runErr)
	qr.emitTerminal(ctx, qr.finishWithError(job, status, jobErr))
}

// runStatements runs several statements in order on the job's session, so
// transactions, SET and temporary tables carry from one to the next. Each
// statement gets a result set; a failed one carries its error. The run stops
// at the first failure unless the request says to continue, and always stops
// when the job is canceled.
func (qr *QueryRunner) runStatements(ctx context.Context, job *Job, session *sessionHandle, statements []string) {
	var firstErr *domain.JobError
	for i, statement := range statements {
		job.mu.RLock()
		canceled := job.cancelRequested
		job.mu.RUnlock()
		if canceled {
			qr.settleSession(job, session)
			qr.noteOpenTransaction(job, session)
			qr.emitTerminal(ctx, qr.finishWithError(job, domain.JobCanceled, &domain.JobError{
				Code:    "query_canceled",
				Message: fmt.Sprintf("Canceled before statement %d of %d.", i+1, len(statements)),
			}))
			return
		}

		schema, rows, summary, err := qr.executeSingleResultQuery(ctx, session, statement, job.request.Limit)
		summary.ResultSetID = resultSetIDFor(i)
		summary.StatementIndex = i
		summary.Statement = statement
		if err != nil {
			status, jobErr := qr.classifyExecutionError(job, err)
			if status == domain.JobCanceled {
				qr.settleSession(job, session)
				qr.noteOpenTransaction(job, session)
				qr.emitTerminal(ctx, qr.finishWithError(job, status, jobErr))
				return
			}
			schema = domain.ResultSchema{Columns: []domain.ColumnDef{}}
			rows = [][]any{}
			summary = domain.ResultSetSummary{
				ResultSetID:    resultSetIDFor(i),
				StatementIndex: i,
				Statement:      statement,
				RowCountKnown:  true,
				Error:          jobErr,
			}
			if firstErr == nil {
				firstErr = &domain.JobError{Code: jobErr.Code, Message: fmt.Sprintf("Statement %d: %s", i+1, jobErr.Message)}
			}
		}

		job.mu.Lock()
		if isTerminal(job.status) {
			job.mu.Unlock()
			return
		}
		job.results = append(job.results, jobResult{schema: schema, rows: rows})
		job.resultSets = append(job.resultSets, summary)
		snapshot := job.snapshotLocked()
		job.mu.Unlock()
		qr.emitter.EmitResultSet(ctx, snapshot, schema)

		if err != nil && !job.request.ContinueOnError {
			break
		}
	}

	qr.settleSession(job, session)
	qr.noteOpenTransaction(job, session)
	if firstErr != nil {
		qr.emitTerminal(ctx, qr.finishWithError(job, domain.JobFailed, firstErr))
		return
	}
	job.mu.Lock()
	if isTerminal(job.status) {
		job.mu.Unlock()
		return
	}
	job.status = domain.JobSucceeded
	job.endedAt = time.Now().UnixMilli()
	snapshot := job.snapshotLocked()
	job.mu.Unlock()
	qr.emitter.EmitCompleted(ctx, snapshot)
}

// noteOpenTransaction warns when a script ends inside a transaction (a BEGIN
// without COMMIT, or a failure before it): the job's session closes when the
// job ends, and Postgres then rolls the transaction back.
func (qr *QueryRunner) noteOpenTransaction(job *Job, session *sessionHandle) {
	if job.request.RollBack || keepsTransaction(job.request) {
		return // the transaction is ours (or meant to stay open), and its state says so
	}
	var notice string
	switch session.conn.PgConn().TxStatus() {
	case 'T':
		notice = "The script ended inside a transaction without COMMIT, so its changes were rolled back."
	case 'E':
		notice = "The script's transaction failed, so its changes were rolled back."
	default:
		return
	}
	job.mu.Lock()
	job.notice = notice
	job.mu.Unlock()
}

func (qr *QueryRunner) emitTerminal(ctx context.Context, terminal domain.JobSummary) {
	switch terminal.Status {
	case domain.JobCanceled:
		qr.emitter.EmitCanceled(ctx, terminal)
	default:
		qr.emitter.EmitFailed(ctx, terminal)
	}
}

// resultSetIDFor names statement i's result set; the first keeps the ID a
// single-statement run uses.
func resultSetIDFor(i int) domain.ResultSetID {
	if i == 0 {
		return resultSetIDDefault
	}
	return domain.ResultSetID(fmt.Sprintf("rs_%d", i+1))
}

func (qr *QueryRunner) executeSingleResultQuery(ctx context.Context, session *sessionHandle, sql string, limit *int) (domain.ResultSchema, [][]any, domain.ResultSetSummary, error) {
	querySQL := sql
	rowLimit, hasRowLimit := normalizedRowLimit(limit)
	sqlLimited := false
	if hasRowLimit {
		if limitedSQL, ok := previewLimitedSQL(sql, rowLimit); ok {
			querySQL = limitedSQL
			sqlLimited = true
		}
	}

	rows, err := session.conn.Query(ctx, querySQL)
	if err != nil {
		return domain.ResultSchema{}, nil, domain.ResultSetSummary{}, err
	}
	defer rows.Close()

	fieldDescriptions := rows.FieldDescriptions()
	schema := buildSchema(fieldDescriptions, session.conn)
	typeNames := typeNamesForFields(fieldDescriptions, session.conn)
	storedRows := make([][]any, 0)
	rowCountKnown := true

	for rows.Next() {
		vals, err := rows.Values()
		if err != nil {
			return domain.ResultSchema{}, nil, domain.ResultSetSummary{}, fmt.Errorf("row decode: %w", err)
		}
		storedRows = append(storedRows, cloneRow(normalizeRow(vals, typeNames)))
		if hasRowLimit && !sqlLimited && len(storedRows) >= rowLimit {
			rowCountKnown = false
			rows.Close()
			break
		}
	}

	if err := rows.Err(); err != nil {
		return domain.ResultSchema{}, nil, domain.ResultSetSummary{}, err
	}
	if hasRowLimit && sqlLimited && len(storedRows) >= rowLimit {
		rowCountKnown = false
	}

	commandTag := rows.CommandTag()
	summary := domain.ResultSetSummary{
		ResultSetID:    resultSetIDDefault,
		StatementIndex: 0,
		CommandTag:     commandTag.String(),
		RowsAffected:   commandTag.RowsAffected(),
		RowCountKnown:  rowCountKnown,
		RowCount:       int64(len(storedRows)),
	}
	if len(fieldDescriptions) == 0 {
		schema = domain.ResultSchema{Columns: []domain.ColumnDef{}}
		summary.RowCountKnown = true
		summary.RowCount = 0
	}
	return schema, storedRows, summary, nil
}

func normalizedRowLimit(limit *int) (int, bool) {
	if limit == nil {
		return 0, false
	}
	if *limit < 0 {
		return 0, true
	}
	return *limit, true
}

func previewLimitedSQL(sql string, limit int) (string, bool) {
	query := strings.TrimSpace(sql)
	for strings.HasSuffix(query, ";") {
		query = strings.TrimSpace(strings.TrimSuffix(query, ";"))
	}
	if query == "" || strings.Contains(query, ";") {
		return "", false
	}

	firstToken := strings.ToLower(query)
	if index := strings.IndexFunc(firstToken, func(r rune) bool {
		return r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '('
	}); index >= 0 {
		firstToken = firstToken[:index]
	}

	switch firstToken {
	case "select", "with", "values", "table":
		return fmt.Sprintf("select * from (\n%s\n) as dbx_preview_result limit %d", query, limit), true
	default:
		return "", false
	}
}

func (qr *QueryRunner) markJobRunning(job *Job) domain.JobSummary {
	now := time.Now().UnixMilli()
	job.mu.Lock()
	if job.status == domain.JobQueued {
		job.status = domain.JobRunning
		job.startedAt = now
	}
	snapshot := job.snapshotLocked()
	job.mu.Unlock()
	return snapshot
}

func (qr *QueryRunner) classifyExecutionError(job *Job, err error) (domain.JobStatus, *domain.JobError) {
	job.mu.RLock()
	cancelRequested := job.cancelRequested
	job.mu.RUnlock()

	if cancelRequested && isQueryCanceledError(err) {
		return domain.JobCanceled, &domain.JobError{Code: "query_canceled", Message: err.Error()}
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == pgCodeReadOnlyTransaction {
		return domain.JobFailed, &domain.JobError{
			Code:    "read_only",
			Message: "This query tries to modify data, but the tab is read-only, so Postgres rejected it. Turn on \"Allow writes\" for this tab to run it.",
		}
	}
	return domain.JobFailed, &domain.JobError{Code: "query_error", Message: err.Error()}
}

func (qr *QueryRunner) finishWithError(job *Job, status domain.JobStatus, jobErr *domain.JobError) domain.JobSummary {
	job.mu.Lock()
	if !isTerminal(job.status) {
		job.status = status
		if job.startedAt == 0 {
			job.startedAt = time.Now().UnixMilli()
		}
		job.endedAt = time.Now().UnixMilli()
		job.jobErr = jobErr
	}
	snapshot := job.snapshotLocked()
	job.mu.Unlock()
	return snapshot
}

func closeJobDone(job *Job) {
	job.mu.Lock()
	defer job.mu.Unlock()
	select {
	case <-job.done:
		return
	default:
		close(job.done)
	}
}

func (qr *QueryRunner) CancelJob(ctx context.Context, jobID domain.JobID) error {
	job, ok := qr.registry.Get(jobID)
	if !ok {
		return fmt.Errorf("job %q not found", jobID)
	}

	job.mu.Lock()
	if isTerminal(job.status) {
		job.mu.Unlock()
		return nil
	}
	if job.backendPID == 0 {
		job.mu.Unlock()
		return fmt.Errorf("job %q cannot be canceled: missing backend PID", jobID)
	}
	if job.cancelRequested {
		job.mu.Unlock()
		return nil
	}
	job.cancelRequested = true
	job.cancelStarted = true
	backendPID := job.backendPID
	database := job.database
	job.mu.Unlock()

	go qr.sendCancel(context.Background(), jobID, database, backendPID)
	_ = ctx
	return nil
}

func (qr *QueryRunner) sendCancel(ctx context.Context, jobID domain.JobID, database string, backendPID int) {
	defer qr.resetCancelStarted(jobID)

	cfg, err := buildConnConfig(qr.profile, database)
	if err != nil {
		return
	}

	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		return
	}
	defer conn.Close(ctx)

	var canceled bool
	if err := conn.QueryRow(ctx, "select pg_cancel_backend($1)", backendPID).Scan(&canceled); err != nil {
		return
	}
	if !canceled {
		return
	}
}

func (qr *QueryRunner) GetJob(ctx context.Context, jobID domain.JobID) (domain.JobSummary, error) {
	_ = ctx
	job, ok := qr.registry.Get(jobID)
	if !ok {
		return domain.JobSummary{}, fmt.Errorf("job %q not found", jobID)
	}
	return job.snapshot(), nil
}

func (qr *QueryRunner) GetResultSchema(ctx context.Context, req domain.GetResultSchemaRequest) (domain.ResultSchema, error) {
	_ = ctx
	job, ok := qr.registry.Get(req.JobID)
	if !ok {
		return domain.ResultSchema{}, fmt.Errorf("job %q not found", req.JobID)
	}
	job.mu.RLock()
	defer job.mu.RUnlock()
	index, ok := job.resultIndexLocked(req.ResultSetID)
	if !ok {
		if isDefaultResultSetID(req.ResultSetID) {
			// The job has not finished its first statement yet.
			return domain.ResultSchema{Columns: []domain.ColumnDef{}}, nil
		}
		return domain.ResultSchema{}, fmt.Errorf("result set %q not found for job %q", req.ResultSetID, req.JobID)
	}
	source := job.results[index].schema
	schema := domain.ResultSchema{Columns: make([]domain.ColumnDef, len(source.Columns))}
	copy(schema.Columns, source.Columns)
	return schema, nil
}

func (qr *QueryRunner) GetRows(ctx context.Context, req domain.GetRowsRequest) (domain.GetRowsResponse, error) {
	_ = ctx
	job, ok := qr.registry.Get(req.JobID)
	if !ok {
		return domain.GetRowsResponse{}, fmt.Errorf("job %q not found", req.JobID)
	}

	job.mu.RLock()
	defer job.mu.RUnlock()
	index, ok := job.resultIndexLocked(req.ResultSetID)
	if !ok {
		if isDefaultResultSetID(req.ResultSetID) {
			// The job has not finished its first statement yet.
			return domain.GetRowsResponse{Start: 0, Rows: [][]any{}, RowCountKnown: false}, nil
		}
		return domain.GetRowsResponse{}, fmt.Errorf("result set %q not found for job %q", req.ResultSetID, req.JobID)
	}

	rows := job.results[index].rows
	total := len(rows)
	start := min(max(req.Start, 0), total)
	end := min(start+max(req.Count, 0), total)
	paged := make([][]any, end-start)
	for i := start; i < end; i++ {
		paged[i-start] = cloneRow(rows[i])
	}
	if !isTerminal(job.status) {
		return domain.GetRowsResponse{Start: start, Rows: paged, RowCountKnown: false}, nil
	}
	rowCountKnown := true
	if index < len(job.resultSets) {
		rowCountKnown = job.resultSets[index].RowCountKnown
	}
	return domain.GetRowsResponse{Start: start, Rows: paged, RowCountKnown: rowCountKnown, RowCount: int64(total)}, nil
}

// resultIndexLocked finds a result set by ID; "" or the default ID mean the first.
func (j *Job) resultIndexLocked(id domain.ResultSetID) (int, bool) {
	if isDefaultResultSetID(id) {
		return 0, len(j.results) > 0
	}
	for i, summary := range j.resultSets {
		if summary.ResultSetID == id && i < len(j.results) {
			return i, true
		}
	}
	return 0, false
}

func (qr *QueryRunner) DisposeJob(ctx context.Context, jobID domain.JobID) error {
	_ = ctx

	job, ok := qr.registry.Get(jobID)
	if !ok {
		return nil
	}

	job.mu.Lock()
	if job.disposed {
		job.mu.Unlock()
		return nil
	}
	if !isTerminal(job.status) {
		status := job.status
		job.mu.Unlock()
		return fmt.Errorf("job %q is still %s", jobID, status)
	}
	job.disposed = true
	job.mu.Unlock()

	qr.registry.Delete(jobID)
	return nil
}

func (qr *QueryRunner) releaseJobSession(ctx context.Context, job *Job) {
	job.mu.Lock()
	if job.sessionReleased {
		job.mu.Unlock()
		return
	}
	job.sessionReleased = true
	sessionID := job.sessionID
	job.mu.Unlock()

	if qr.sessionManager == nil {
		return
	}

	_ = qr.sessionManager.ReleaseDedicatedSession(ctx, sessionID)
}

func (qr *QueryRunner) resetCancelStarted(jobID domain.JobID) {
	// State is not forced here; terminal status is resolved by the runner based on
	// the actual execution error so cancellation races don't clobber natural completion.
	job, ok := qr.registry.Get(jobID)
	if !ok {
		return
	}

	job.mu.Lock()
	job.cancelStarted = false
	job.mu.Unlock()
}

func (j *Job) snapshot() domain.JobSummary {
	j.mu.RLock()
	defer j.mu.RUnlock()
	return j.snapshotLocked()
}

func (j *Job) snapshotLocked() domain.JobSummary {
	resultSets := cloneResultSetSummaries(j.resultSets)

	var copiedErr *domain.JobError
	if j.jobErr != nil {
		errCopy := *j.jobErr
		copiedErr = &errCopy
	}

	summary := domain.JobSummary{
		JobID:      j.id,
		ProfileID:  j.profileID,
		Database:   j.database,
		Status:     j.status,
		StartedAt:  j.startedAt,
		EndedAt:    j.endedAt,
		Error:      copiedErr,
		ResultSets: resultSets,
		Notice:     j.notice,
	}
	if j.transactionState != domain.TransactionNone {
		summary.TransactionState = j.transactionState
		summary.TransactionSessionID = j.sessionID
	}
	return summary
}

func (h *jobHandle) ID() domain.JobID {
	return h.id
}

func (h *jobHandle) SessionID() domain.SessionID {
	return h.sessionID
}

func (h *jobHandle) BackendPID() int {
	return h.backendPID
}

func buildSchema(fields []pgconn.FieldDescription, conn *pgx.Conn) domain.ResultSchema {
	typeNames := typeNamesForFields(fields, conn)
	columns := make([]domain.ColumnDef, 0, len(fields))
	for i, f := range fields {
		columns = append(columns, domain.ColumnDef{
			Name: string(f.Name),
			Type: domain.ColumnType{
				DBTypeName: typeNames[i],
				Category:   categoryForType(typeNames[i]),
				IsArray:    false,
				Nullable:   true,
			},
			Nullable:     true,
			SourceTable:  f.TableOID,
			SourceColumn: int(f.TableAttributeNumber),
		})
	}
	return domain.ResultSchema{Columns: columns}
}

func typeNamesForFields(fields []pgconn.FieldDescription, conn *pgx.Conn) []string {
	typeNames := make([]string, len(fields))
	for i, f := range fields {
		typeNames[i] = "unknown"
		if t, ok := conn.TypeMap().TypeForOID(f.DataTypeOID); ok && t != nil {
			typeNames[i] = t.Name
		}
	}
	return typeNames
}

func categoryForType(dbTypeName string) string {
	t := strings.ToLower(dbTypeName)
	switch t {
	case "text", "varchar", "bpchar", "name", "uuid":
		return "text"
	case "int2", "int4", "int8", "float4", "float8", "numeric":
		return "number"
	case "bool":
		return "bool"
	case "json", "jsonb":
		return "json"
	case "date", "timestamp", "timestamptz":
		return "datetime"
	case "bytea":
		return "binary"
	default:
		return "other"
	}
}

func isTerminal(status domain.JobStatus) bool {
	return status == domain.JobSucceeded || status == domain.JobFailed || status == domain.JobCanceled
}

func isQueryCanceledError(err error) bool {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return pgErr.Code == pgCodeQueryCanceled
	}
	return strings.Contains(strings.ToLower(err.Error()), "canceling statement due to user request")
}

func isDefaultResultSetID(resultSetID domain.ResultSetID) bool {
	return resultSetID == "" || resultSetID == resultSetIDDefault
}

func cloneResultSetSummaries(resultSets []domain.ResultSetSummary) []domain.ResultSetSummary {
	if len(resultSets) == 0 {
		return []domain.ResultSetSummary{}
	}
	copied := make([]domain.ResultSetSummary, len(resultSets))
	copy(copied, resultSets)
	return copied
}

func cloneRow(row []any) []any {
	copied := make([]any, len(row))
	for i, value := range row {
		copied[i] = cloneValue(value)
	}
	return copied
}

func normalizeRow(row []any, typeNames []string) []any {
	normalized := make([]any, len(row))
	for i, value := range row {
		typeName := ""
		if i < len(typeNames) {
			typeName = typeNames[i]
		}
		normalized[i] = normalizeValue(value, typeName)
	}
	return normalized
}

func normalizeValue(value any, dbTypeName string) any {
	typeName := strings.ToLower(dbTypeName)
	switch v := value.(type) {
	case time.Time:
		return formatTimeValue(v, typeName)
	case pgtype.InfinityModifier:
		if v == pgtype.NegativeInfinity {
			return "-infinity"
		}
		return "infinity"
	case pgtype.Time:
		if !v.Valid {
			return nil
		}
		return formatTimeOfDay(v.Microseconds)
	case pgtype.Interval:
		if !v.Valid {
			return nil
		}
		return formatInterval(v)
	}

	if typeName != "uuid" {
		return value
	}

	switch v := value.(type) {
	case [16]byte:
		return formatUUIDBytes(v[:])
	case []byte:
		if len(v) == 16 {
			return formatUUIDBytes(v)
		}
		return string(v)
	default:
		return value
	}
}

// formatTimeValue renders dates and timestamps as ISO 8601 text that every
// browser engine parses (the grid sorts and filters date columns): a date
// without a time, a timestamp without a zone (Postgres stores none), and a
// timestamptz with the offset of the zone it was read in.
func formatTimeValue(value time.Time, typeName string) string {
	switch typeName {
	case "date":
		return value.Format("2006-01-02")
	case "timestamp":
		return value.Format("2006-01-02T15:04:05.999999")
	default:
		return value.Format("2006-01-02T15:04:05.999999-07:00")
	}
}

// formatTimeOfDay renders a time of day like Postgres: HH:MM:SS with the
// fraction only when there is one.
func formatTimeOfDay(microseconds int64) string {
	seconds := microseconds / 1_000_000
	text := fmt.Sprintf("%02d:%02d:%02d", seconds/3600, seconds/60%60, seconds%60)
	return text + fraction(microseconds%1_000_000)
}

// formatInterval renders an interval in Postgres's default output style, e.g.
// "1 year 2 mons 3 days 04:05:06.5" or "-00:00:01".
func formatInterval(value pgtype.Interval) string {
	var parts []string
	years, months := value.Months/12, value.Months%12
	if years != 0 {
		parts = append(parts, plural(int64(years), "year", "years"))
	}
	if months != 0 {
		parts = append(parts, plural(int64(months), "mon", "mons"))
	}
	if value.Days != 0 {
		parts = append(parts, plural(int64(value.Days), "day", "days"))
	}
	if value.Microseconds != 0 || len(parts) == 0 {
		micros := value.Microseconds
		sign := ""
		if micros < 0 {
			sign = "-"
			micros = -micros
		}
		parts = append(parts, sign+formatTimeOfDay(micros))
	}
	return strings.Join(parts, " ")
}

func plural(n int64, one, many string) string {
	if n == 1 || n == -1 {
		return fmt.Sprintf("%d %s", n, one)
	}
	return fmt.Sprintf("%d %s", n, many)
}

func fraction(microseconds int64) string {
	if microseconds == 0 {
		return ""
	}
	return "." + strings.TrimRight(fmt.Sprintf("%06d", microseconds), "0")
}

func formatUUIDBytes(value []byte) string {
	if len(value) != 16 {
		return string(value)
	}
	return fmt.Sprintf("%x-%x-%x-%x-%x", value[0:4], value[4:6], value[6:8], value[8:10], value[10:16])
}

func cloneValue(value any) any {
	switch v := value.(type) {
	case []byte:
		if v == nil {
			return []byte(nil)
		}
		copied := make([]byte, len(v))
		copy(copied, v)
		return copied
	default:
		return value
	}
}
