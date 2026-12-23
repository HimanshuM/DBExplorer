package service

import (
	"context"

	"dbx/internal/domain"
	"dbx/internal/driver"
	"dbx/internal/sqlsafety"
)

// CheckRun decides, before a query runs, whether it is blocked by the tab
// being read-only or needs the user's confirmation, and dry-runs its
// data-modifying statements when confirmation is needed.
//
// Rules: on prod every write needs confirmation; on dev and staging only risky
// statements do (UPDATE/DELETE without WHERE, TRUNCATE, DROP, ALTER).
func (s *QueryService) CheckRun(ctx context.Context, req domain.RunQueryRequest) (domain.RunCheck, error) {
	return s.checkRun(ctx, req, false)
}

// DryRunQuery is CheckRun with every data-modifying statement dry-run, whether
// or not the run needs confirmation: the user asked what it would do.
func (s *QueryService) DryRunQuery(ctx context.Context, req domain.RunQueryRequest) (domain.RunCheck, error) {
	return s.checkRun(ctx, req, true)
}

func (s *QueryService) checkRun(ctx context.Context, req domain.RunQueryRequest, dryRun bool) (domain.RunCheck, error) {
	conn, profile, err := s.getOrOpenConn(ctx, req.ProfileID)
	if err != nil {
		return domain.RunCheck{}, err
	}

	check := domain.RunCheck{
		Environment: profile.EffectiveEnvironment(),
		ReadOnly:    req.ReadOnly,
		Statements:  sqlsafety.Analyze(req.SQL),
	}

	if req.ReadOnly {
		// Unrecognised statements (StatementOther) may not write at all; let
		// Postgres decide. Recognised writes would certainly be rejected.
		for _, statement := range check.Statements {
			if statement.Write && statement.Kind != domain.StatementOther {
				check.BlockedByReadOnly = true
			}
		}
		return check, nil
	}

	for _, statement := range check.Statements {
		if needsConfirmation(check.Environment, statement) {
			check.RequiresConfirmation = true
		}
	}
	if !check.RequiresConfirmation && !dryRun {
		return check, nil
	}

	dryRunner, ok := conn.QueryRunner().(driver.DryRunner)
	if !ok {
		return check, nil
	}
	var indexes []int
	var texts []string
	for i, statement := range check.Statements {
		if statement.Kind.IsDML() {
			indexes = append(indexes, i)
			texts = append(texts, statement.Text)
		}
	}
	if len(texts) == 0 {
		return check, nil
	}

	results, err := dryRunner.DryRun(ctx, req.Database, texts)
	for n, i := range indexes {
		var result domain.DryRunResult
		if err != nil {
			result = domain.DryRunResult{Error: err.Error(), Preview: domain.ResultSchema{Columns: []domain.ColumnDef{}}, PreviewRows: [][]any{}}
		} else {
			result = results[n]
		}
		check.Statements[i].DryRun = &result
	}
	return check, nil
}

func needsConfirmation(env domain.Environment, statement domain.StatementCheck) bool {
	if !statement.Write {
		return false
	}
	if env == domain.EnvironmentProd {
		return true
	}
	return statement.Risky
}
