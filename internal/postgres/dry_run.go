package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"dbx/internal/domain"
	"dbx/internal/sqlsafety"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const (
	dryRunPreviewRows      = 20
	dryRunLockTimeout      = "2s"
	dryRunStatementTimeout = "10s"
	dryRunOverallTimeout   = 60 * time.Second
	pgCodeLockNotAvailable = "55P03"
	dryRunTotalColumn      = "dbx_dry_run_total"
)

// DryRun executes the given statements, in order, inside one transaction that
// is always rolled back, and reports what each would do. Earlier statements'
// effects are visible to later ones, as in a real run.
//
// It has real side effects a rollback cannot undo: sequences advance, and
// triggers or functions run (anything they do outside the database stays
// done). Row locks are held until the rollback, bounded by lock_timeout and
// statement_timeout; on a timeout the planner's estimate is reported instead.
func (qr *QueryRunner) DryRun(ctx context.Context, database string, statements []string) ([]domain.DryRunResult, error) {
	ctx, cancel := context.WithTimeout(ctx, dryRunOverallTimeout)
	defer cancel()

	cfg, err := buildConnConfig(qr.profile, database)
	if err != nil {
		return nil, err
	}
	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("connect for dry run: %w", err)
	}
	defer conn.Close(context.Background())

	tx, err := conn.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin dry run: %w", err)
	}
	defer tx.Rollback(context.Background()) //nolint:errcheck // always rolled back

	for _, setting := range []string{
		fmt.Sprintf("set local lock_timeout = '%s'", dryRunLockTimeout),
		fmt.Sprintf("set local statement_timeout = '%s'", dryRunStatementTimeout),
	} {
		if _, err := tx.Exec(ctx, setting); err != nil {
			return nil, fmt.Errorf("configure dry run: %w", err)
		}
	}

	results := make([]domain.DryRunResult, len(statements))
	for i, statement := range statements {
		results[i] = dryRunStatement(ctx, tx, statement)
	}
	return results, nil
}

func dryRunStatement(ctx context.Context, tx pgx.Tx, statement string) domain.DryRunResult {
	statement = strings.TrimSpace(strings.TrimRight(strings.TrimSpace(statement), ";"))

	// 0. An UPDATE of a table with a key: the rows before and after.
	var beforeErr error
	if table, ref, ok := sqlsafety.UpdateTarget(statement); ok {
		var result domain.DryRunResult
		result, beforeErr = withSavepoint(ctx, tx, func() (domain.DryRunResult, error) {
			return dryRunUpdateBeforeAfter(ctx, tx, statement, table, ref)
		})
		if beforeErr == nil {
			return result
		}
		if isTimeout(beforeErr) {
			return estimate(ctx, tx, statement, "The dry run timed out, because another session holds locks on these rows or the statement is slow. Showing the planner's estimate instead.")
		}
	}

	// 1. Preview: wrap it so the affected rows come back (needs RETURNING support).
	if result, err := withSavepoint(ctx, tx, func() (domain.DryRunResult, error) {
		return dryRunWithPreview(ctx, tx, statement)
	}); err == nil {
		if errors.Is(beforeErr, errNoKey) {
			result.Note = "The table has no primary key (or unique index on NOT NULL columns) to match rows by, so only the new values are shown."
		}
		return result
	} else if isTimeout(err) {
		return estimate(ctx, tx, statement, "The dry run timed out, because another session holds locks on these rows or the statement is slow. Showing the planner's estimate instead.")
	}

	// 2. Count only: run it as written (e.g. it already has RETURNING, or is a MERGE).
	result, err := withSavepoint(ctx, tx, func() (domain.DryRunResult, error) {
		return dryRunCountOnly(ctx, tx, statement)
	})
	if err == nil {
		return result
	}
	if isTimeout(err) {
		return estimate(ctx, tx, statement, "The dry run timed out, because another session holds locks on these rows or the statement is slow. Showing the planner's estimate instead.")
	}
	return domain.DryRunResult{Error: err.Error(), Preview: emptySchema(), PreviewRows: [][]any{}}
}

// withSavepoint runs fn and rolls back to a savepoint if it fails, so the
// transaction stays usable for the next statement.
func withSavepoint(ctx context.Context, tx pgx.Tx, fn func() (domain.DryRunResult, error)) (domain.DryRunResult, error) {
	if _, err := tx.Exec(ctx, "savepoint dbx_dry_run"); err != nil {
		return domain.DryRunResult{}, err
	}
	result, err := fn()
	if err != nil {
		if _, rbErr := tx.Exec(ctx, "rollback to savepoint dbx_dry_run"); rbErr != nil {
			return domain.DryRunResult{}, fmt.Errorf("%w (and rollback to savepoint failed: %v)", err, rbErr)
		}
		return domain.DryRunResult{}, err
	}
	_, _ = tx.Exec(ctx, "release savepoint dbx_dry_run")
	return result, nil
}

func dryRunWithPreview(ctx context.Context, tx pgx.Tx, statement string) (domain.DryRunResult, error) {
	sql := fmt.Sprintf("with dbx_dry_run as (\n%s\nreturning *\n) select count(*) over () as %s, * from dbx_dry_run limit %d",
		statement, dryRunTotalColumn, dryRunPreviewRows)
	rows, err := tx.Query(ctx, sql)
	if err != nil {
		return domain.DryRunResult{}, err
	}
	defer rows.Close()

	fields := rows.FieldDescriptions()
	conn := tx.Conn()
	schema := buildSchema(fields[1:], conn)
	typeNames := typeNamesForFields(fields[1:], conn)
	result := domain.DryRunResult{Preview: schema, PreviewRows: [][]any{}}
	for rows.Next() {
		values, err := rows.Values()
		if err != nil {
			return domain.DryRunResult{}, err
		}
		if total, ok := values[0].(int64); ok {
			result.RowsAffected = total
		}
		result.PreviewRows = append(result.PreviewRows, cloneRow(normalizeRow(values[1:], typeNames)))
	}
	if err := rows.Err(); err != nil {
		return domain.DryRunResult{}, err
	}
	return result, nil
}

// errNoKey: the table has no key to match old rows to new ones by.
var errNoKey = errors.New("the table has no primary key or unique index on NOT NULL columns")

// dryRunUpdateBeforeAfter runs the UPDATE in a data-modifying CTE and joins its
// new rows back to the table by its key. The main query sees the table as it
// was before the CTE changed it, so the join yields the old values.
func dryRunUpdateBeforeAfter(ctx context.Context, tx pgx.Tx, statement, table, ref string) (domain.DryRunResult, error) {
	var key []string
	err := tx.QueryRow(ctx, `
select array(select a.attname from unnest(i.indkey) with ordinality k(attnum, n)
             join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum order by k.n)
from pg_index i
where i.indrelid = $1::regclass and i.indisunique and i.indpred is null and 0 <> all (i.indkey)
  and not exists (select 1 from pg_attribute a
                  where a.attrelid = i.indrelid and a.attnum = any (i.indkey) and not a.attnotnull)
order by i.indisprimary desc, i.indnkeyatts
limit 1`, table).Scan(&key)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && len(key) == 0) {
		return domain.DryRunResult{}, errNoKey
	}
	if err != nil {
		return domain.DryRunResult{}, err
	}
	join := make([]string, len(key))
	for i, column := range key {
		quoted := pgx.Identifier{column}.Sanitize()
		join[i] = fmt.Sprintf("dbx_before.%s = dbx_after.%s", quoted, quoted)
	}
	sql := fmt.Sprintf("with dbx_after as (\n%s\nreturning %s.*\n) select count(*) over () as %s, dbx_after.*, dbx_before.* from dbx_after left join %s dbx_before on %s limit %d",
		statement, ref, dryRunTotalColumn, table, strings.Join(join, " and "), dryRunPreviewRows)
	rows, err := tx.Query(ctx, sql)
	if err != nil {
		return domain.DryRunResult{}, err
	}
	defer rows.Close()

	fields := rows.FieldDescriptions()
	width := (len(fields) - 1) / 2
	conn := tx.Conn()
	after := fields[1 : 1+width]
	schema := buildSchema(after, conn)
	typeNames := typeNamesForFields(after, conn)
	result := domain.DryRunResult{Preview: schema, PreviewRows: [][]any{}, PreviewBefore: [][]any{}}
	keyIndexes := make([]int, 0, len(key))
	for i, field := range after {
		if slices.Contains(key, field.Name) {
			keyIndexes = append(keyIndexes, i)
		}
	}
	for rows.Next() {
		values, err := rows.Values()
		if err != nil {
			return domain.DryRunResult{}, err
		}
		if total, ok := values[0].(int64); ok {
			result.RowsAffected = total
		}
		result.PreviewRows = append(result.PreviewRows, cloneRow(normalizeRow(values[1:1+width], typeNames)))
		before := values[1+width:]
		// Key columns are NOT NULL, so a NULL key means no old row matched:
		// the UPDATE changed the key.
		matched := len(keyIndexes) > 0
		for _, i := range keyIndexes {
			if before[i] == nil {
				matched = false
			}
		}
		if matched {
			result.PreviewBefore = append(result.PreviewBefore, cloneRow(normalizeRow(before, typeNames)))
		} else {
			result.PreviewBefore = append(result.PreviewBefore, nil)
		}
	}
	if err := rows.Err(); err != nil {
		return domain.DryRunResult{}, err
	}
	return result, nil
}

func dryRunCountOnly(ctx context.Context, tx pgx.Tx, statement string) (domain.DryRunResult, error) {
	rows, err := tx.Query(ctx, statement)
	if err != nil {
		return domain.DryRunResult{}, err
	}
	defer rows.Close()

	fields := rows.FieldDescriptions()
	conn := tx.Conn()
	result := domain.DryRunResult{Preview: emptySchema(), PreviewRows: [][]any{}}
	typeNames := typeNamesForFields(fields, conn)
	if len(fields) > 0 {
		result.Preview = buildSchema(fields, conn) // the statement's own RETURNING rows
	}
	for rows.Next() {
		if len(fields) == 0 || len(result.PreviewRows) >= dryRunPreviewRows {
			continue
		}
		values, err := rows.Values()
		if err != nil {
			return domain.DryRunResult{}, err
		}
		result.PreviewRows = append(result.PreviewRows, cloneRow(normalizeRow(values, typeNames)))
	}
	if err := rows.Err(); err != nil {
		return domain.DryRunResult{}, err
	}
	result.RowsAffected = rows.CommandTag().RowsAffected()
	if len(fields) == 0 {
		result.Note = "This statement can't return the affected rows, so only the count is shown."
	}
	return result, nil
}

// estimate asks the planner how many rows the statement would touch, without running it.
func estimate(ctx context.Context, tx pgx.Tx, statement, note string) domain.DryRunResult {
	result := domain.DryRunResult{Estimated: true, Note: note, Preview: emptySchema(), PreviewRows: [][]any{}}
	_, err := withSavepoint(ctx, tx, func() (domain.DryRunResult, error) {
		var raw []byte
		if err := tx.QueryRow(ctx, "explain (format json) "+statement).Scan(&raw); err != nil {
			return domain.DryRunResult{}, err
		}
		rows, err := plannedRows(raw)
		if err != nil {
			return domain.DryRunResult{}, err
		}
		result.RowsAffected = rows
		return result, nil
	})
	if err != nil {
		result.Error = fmt.Sprintf("could not estimate the affected rows: %v", err)
	}
	return result
}

// plannedRows reads the row estimate from EXPLAIN (FORMAT JSON) output. For a
// write, the top node is ModifyTable (estimating 0 returned rows); the rows it
// modifies are its input's estimate.
func plannedRows(raw []byte) (int64, error) {
	type plan struct {
		NodeType string  `json:"Node Type"`
		PlanRows float64 `json:"Plan Rows"`
		Plans    []plan  `json:"Plans"`
	}
	var explained []struct {
		Plan plan `json:"Plan"`
	}
	if err := json.Unmarshal(raw, &explained); err != nil || len(explained) == 0 {
		return 0, fmt.Errorf("unexpected EXPLAIN output: %v", err)
	}
	top := explained[0].Plan
	if top.NodeType == "ModifyTable" && len(top.Plans) > 0 {
		return int64(top.Plans[0].PlanRows), nil
	}
	return int64(top.PlanRows), nil
}

func isTimeout(err error) bool {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return pgErr.Code == pgCodeLockNotAvailable || pgErr.Code == pgCodeQueryCanceled
	}
	return false
}

func emptySchema() domain.ResultSchema {
	return domain.ResultSchema{Columns: []domain.ColumnDef{}}
}
