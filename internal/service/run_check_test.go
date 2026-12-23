package service

import (
	"context"
	"errors"
	"testing"

	"dbx/internal/domain"
	"dbx/internal/driver"
)

// dryRunningQueryRunner is a fake query runner that also implements driver.DryRunner.
type dryRunningQueryRunner struct {
	fakeQueryRunner
	calls [][]string
	err   error
}

func (r *dryRunningQueryRunner) DryRun(_ context.Context, _ string, statements []string) ([]domain.DryRunResult, error) {
	r.calls = append(r.calls, statements)
	if r.err != nil {
		return nil, r.err
	}
	results := make([]domain.DryRunResult, len(statements))
	for i := range statements {
		results[i] = domain.DryRunResult{RowsAffected: int64(10 * (i + 1))}
	}
	return results, nil
}

func newCheckRunService(t *testing.T, env domain.Environment, runner driver.QueryRunner) *QueryService {
	t.Helper()
	registry := driver.NewRegistry()
	conn := &fakeDriverConn{runner: runner, sessionManger: &fakeSessionManager{}}
	if err := registry.Register(&fakeDriverFactory{
		kind: domain.ConnectionKindPostgres,
		openFn: func(context.Context, domain.ConnProfile, domain.SecretRef) (driver.DriverConn, error) {
			return conn, nil
		},
	}); err != nil {
		t.Fatalf("register factory: %v", err)
	}
	return NewQueryService(registry, map[domain.ConnProfileID]domain.ConnProfile{
		"p1": {ID: "p1", Kind: domain.ConnectionKindPostgres, Environment: env},
	})
}

func checkRun(t *testing.T, service *QueryService, sql string, readOnly bool) domain.RunCheck {
	t.Helper()
	check, err := service.CheckRun(context.Background(), domain.RunQueryRequest{ProfileID: "p1", Database: "db", SQL: sql, ReadOnly: readOnly})
	if err != nil {
		t.Fatalf("CheckRun(%q) returned error: %v", sql, err)
	}
	return check
}

func TestCheckRunConfirmationRules(t *testing.T) {
	cases := []struct {
		env     domain.Environment
		sql     string
		confirm bool
	}{
		{domain.EnvironmentDev, "select * from t", false},
		{domain.EnvironmentDev, "insert into t values (1)", false},
		{domain.EnvironmentDev, "update t set a = 1 where id = 1", false},
		{domain.EnvironmentDev, "delete from t", true},
		{domain.EnvironmentDev, "drop table t", true},
		{domain.EnvironmentStaging, "truncate t", true},
		{domain.EnvironmentStaging, "create table x (id int)", false},
		{domain.EnvironmentProd, "select * from t", false},
		{domain.EnvironmentProd, "insert into t values (1)", true},
		{domain.EnvironmentProd, "update t set a = 1 where id = 1", true},
		{domain.EnvironmentProd, "vacuum t", true},
		{"", "delete from t", true}, // unset environment behaves as dev
		{"", "insert into t values (1)", false},
	}
	for _, tc := range cases {
		service := newCheckRunService(t, tc.env, &dryRunningQueryRunner{})
		check := checkRun(t, service, tc.sql, false)
		if check.RequiresConfirmation != tc.confirm {
			t.Errorf("env=%q %q: RequiresConfirmation=%v, want %v", tc.env, tc.sql, check.RequiresConfirmation, tc.confirm)
		}
	}
}

func TestCheckRunDryRunsEveryDMLStatementInOrder(t *testing.T) {
	runner := &dryRunningQueryRunner{}
	service := newCheckRunService(t, domain.EnvironmentProd, runner)

	check := checkRun(t, service, "insert into t values (1); select 1; delete from t where id = 1; drop table u", false)

	if len(runner.calls) != 1 || len(runner.calls[0]) != 2 {
		t.Fatalf("expected one dry run of the 2 DML statements, got %+v", runner.calls)
	}
	if runner.calls[0][0] != "insert into t values (1)" || runner.calls[0][1] != "delete from t where id = 1" {
		t.Fatalf("unexpected dry-run statements %+v", runner.calls[0])
	}
	if check.Statements[0].DryRun == nil || check.Statements[0].DryRun.RowsAffected != 10 {
		t.Errorf("insert dry run not attached: %+v", check.Statements[0].DryRun)
	}
	if check.Statements[2].DryRun == nil || check.Statements[2].DryRun.RowsAffected != 20 {
		t.Errorf("delete dry run not attached: %+v", check.Statements[2].DryRun)
	}
	if check.Statements[1].DryRun != nil || check.Statements[3].DryRun != nil {
		t.Error("only DML statements should be dry-run")
	}
}

func TestCheckRunSkipsDryRunWithoutConfirmation(t *testing.T) {
	runner := &dryRunningQueryRunner{}
	service := newCheckRunService(t, domain.EnvironmentDev, runner)
	checkRun(t, service, "insert into t values (1)", false)
	if len(runner.calls) != 0 {
		t.Fatalf("expected no dry run, got %+v", runner.calls)
	}
}

func TestCheckRunReportsDryRunFailurePerStatement(t *testing.T) {
	runner := &dryRunningQueryRunner{err: errors.New("connect failed")}
	service := newCheckRunService(t, domain.EnvironmentDev, runner)

	check := checkRun(t, service, "delete from t", false)
	if !check.RequiresConfirmation {
		t.Fatal("a failed dry run must still require confirmation")
	}
	if check.Statements[0].DryRun == nil || check.Statements[0].DryRun.Error != "connect failed" {
		t.Fatalf("expected the dry-run error on the statement, got %+v", check.Statements[0].DryRun)
	}
}

func TestCheckRunWithoutDryRunnerStillRequiresConfirmation(t *testing.T) {
	service := newCheckRunService(t, domain.EnvironmentDev, &fakeQueryRunner{})
	check := checkRun(t, service, "delete from t", false)
	if !check.RequiresConfirmation || check.Statements[0].DryRun != nil {
		t.Fatalf("expected confirmation without dry run, got %+v", check)
	}
}

func TestCheckRunReadOnly(t *testing.T) {
	runner := &dryRunningQueryRunner{}
	service := newCheckRunService(t, domain.EnvironmentProd, runner)

	if check := checkRun(t, service, "select * from t", true); check.BlockedByReadOnly || check.RequiresConfirmation {
		t.Errorf("a read in a read-only tab must not be blocked: %+v", check)
	}
	if check := checkRun(t, service, "update t set a = 1 where id = 1", true); !check.BlockedByReadOnly || check.RequiresConfirmation {
		t.Errorf("a write in a read-only tab must be blocked, without confirmation: %+v", check)
	}
	if check := checkRun(t, service, "call refresh_report()", true); check.BlockedByReadOnly {
		t.Errorf("an unrecognised statement is left to Postgres, not blocked: %+v", check)
	}
	if len(runner.calls) != 0 {
		t.Fatalf("read-only checks must never dry-run, got %+v", runner.calls)
	}
}

func TestDryRunQueryDryRunsWithoutConfirmation(t *testing.T) {
	runner := &dryRunningQueryRunner{}
	service := newCheckRunService(t, domain.EnvironmentDev, runner)
	check, err := service.DryRunQuery(context.Background(), domain.RunQueryRequest{ProfileID: "p1", Database: "db", SQL: "insert into t values (1); select 1"})
	if err != nil {
		t.Fatalf("DryRunQuery: %v", err)
	}
	if check.RequiresConfirmation || len(runner.calls) != 1 || check.Statements[0].DryRun == nil || check.Statements[1].DryRun != nil {
		t.Fatalf("expected the insert dry-run without confirmation, got %+v (calls %+v)", check, runner.calls)
	}

	readOnly, err := service.DryRunQuery(context.Background(), domain.RunQueryRequest{ProfileID: "p1", Database: "db", SQL: "delete from t", ReadOnly: true})
	if err != nil || !readOnly.BlockedByReadOnly || len(runner.calls) != 1 {
		t.Fatalf("a read-only tab must not dry-run writes: %+v, %v (calls %+v)", readOnly, err, runner.calls)
	}
}
