package service

import (
	"context"
	"errors"
	"sync"
	"testing"

	"dbx/internal/domain"
	"dbx/internal/driver"
	"dbx/internal/secrets"
)

// recordingListener remembers the profile events it is told about.
type recordingListener struct {
	saved   []domain.ConnProfile
	reconn  []bool
	deleted []domain.ConnProfileID
}

func (l *recordingListener) ProfileSaved(profile domain.ConnProfile, reconnect bool) {
	l.saved = append(l.saved, profile)
	l.reconn = append(l.reconn, reconnect)
}

func (l *recordingListener) ProfileDeleted(id domain.ConnProfileID) {
	l.deleted = append(l.deleted, id)
}

func clearPasswordProfile(id string) domain.ConnProfile {
	profile := postgresProfile(id, "")
	profile.Options[domain.ClearPasswordOption] = "true"
	return profile
}

func TestSaveProfileClearPasswordRemovesKeyringEntry(t *testing.T) {
	secretStore := secrets.NewMemoryStore()
	_ = secretStore.Set("p1", "s3cret")
	store := &recordingProfileStore{}
	service := NewConnectionServiceWithStore(driver.NewRegistry(), map[domain.ConnProfileID]domain.ConnProfile{
		"p1": postgresProfile("p1", ""),
	}, store).WithSecretStore(secretStore)

	if err := service.SaveProfile(context.Background(), clearPasswordProfile("p1")); err != nil {
		t.Fatalf("SaveProfile returned error: %v", err)
	}
	if _, err := secretStore.Get("p1"); !errors.Is(err, secrets.ErrNotFound) {
		t.Fatalf("expected keyring entry removed, got %v", err)
	}
	if _, ok := store.profiles[0].Options[domain.ClearPasswordOption]; ok {
		t.Fatalf("clear request was persisted: %+v", store.profiles[0])
	}
}

func TestSaveProfileClearPasswordRemovesFilePassword(t *testing.T) {
	store := &recordingProfileStore{}
	service := NewConnectionServiceWithStore(driver.NewRegistry(), map[domain.ConnProfileID]domain.ConnProfile{
		"p1": postgresProfile("p1", "in-file"),
	}, store)

	if err := service.SaveProfile(context.Background(), clearPasswordProfile("p1")); err != nil {
		t.Fatalf("SaveProfile returned error: %v", err)
	}
	if got := store.profiles[0].Password(); got != "" {
		t.Fatalf("expected password removed from the profile file, got %q", got)
	}
}

func TestSaveProfileClearPasswordReportsKeyringFailure(t *testing.T) {
	service := NewConnectionServiceWithStore(driver.NewRegistry(), map[domain.ConnProfileID]domain.ConnProfile{
		"p1": postgresProfile("p1", ""),
	}, &recordingProfileStore{}).WithSecretStore(failingSecretStore{})

	if err := service.SaveProfile(context.Background(), clearPasswordProfile("p1")); err == nil {
		t.Fatal("expected an error when the keyring entry cannot be removed")
	}
}

func TestSaveProfileBlankPasswordKeepsFilePassword(t *testing.T) {
	// Without a keyring the password lives in the profile file; saving the
	// form with the password left blank must not drop it.
	store := &recordingProfileStore{}
	service := NewConnectionServiceWithStore(driver.NewRegistry(), map[domain.ConnProfileID]domain.ConnProfile{
		"p1": postgresProfile("p1", "in-file"),
	}, store)

	edited := postgresProfile("p1", "")
	edited.Name = "Renamed"
	if err := service.SaveProfile(context.Background(), edited); err != nil {
		t.Fatalf("SaveProfile returned error: %v", err)
	}
	if got := store.profiles[0].Password(); got != "in-file" {
		t.Fatalf("expected file password kept, got %q", got)
	}
}

func TestSaveProfileTellsListenersWhetherToReconnect(t *testing.T) {
	secretStore := secrets.NewMemoryStore()
	listener := &recordingListener{}
	base := postgresProfile("p1", "")
	base.Host = "db1"
	service := NewConnectionServiceWithStore(driver.NewRegistry(), map[domain.ConnProfileID]domain.ConnProfile{
		"p1": base,
	}, &recordingProfileStore{}).WithSecretStore(secretStore).AddListener(listener)

	renamed := base
	renamed.Name = "Renamed"
	renamed.Folder = "Team"
	renamed.Environment = domain.EnvironmentProd
	moved := renamed
	moved.Host = "db2"

	steps := []struct {
		name    string
		profile domain.ConnProfile
		want    bool
	}{
		{"name, folder and environment only", renamed, false},
		{"host changed", moved, true},
		{"new password", moved.WithPassword("new"), true},
		{"blank password, nothing else", moved, false},
		{"password removed", func() domain.ConnProfile { p := clearPasswordProfile("p1"); p.Host = "db2"; return p }(), true},
		{"new profile", postgresProfile("p2", ""), true},
	}
	for i, step := range steps {
		if err := service.SaveProfile(context.Background(), step.profile); err != nil {
			t.Fatalf("%s: SaveProfile returned error: %v", step.name, err)
		}
		if got := listener.reconn[i]; got != step.want {
			t.Fatalf("%s: reconnect = %v, want %v", step.name, got, step.want)
		}
		if listener.saved[i].Password() != "" {
			t.Fatalf("%s: listener was given the password", step.name)
		}
	}

	if err := service.DeleteProfile(context.Background(), "p2"); err != nil {
		t.Fatalf("DeleteProfile returned error: %v", err)
	}
	if len(listener.deleted) != 1 || listener.deleted[0] != "p2" {
		t.Fatalf("expected deletion of p2 reported, got %v", listener.deleted)
	}
}

// countingFactory opens a new fakeDriverConn for each call and remembers them.
type countingFactory struct {
	mu     sync.Mutex
	opened []*fakeDriverConn
	hosts  []string
	newRun func(index int) driver.QueryRunner
}

func (f *countingFactory) register(t *testing.T) *driver.Registry {
	t.Helper()
	registry := driver.NewRegistry()
	if err := registry.Register(&fakeDriverFactory{
		kind: domain.ConnectionKindPostgres,
		openFn: func(_ context.Context, profile domain.ConnProfile, _ domain.SecretRef) (driver.DriverConn, error) {
			f.mu.Lock()
			defer f.mu.Unlock()
			conn := &fakeDriverConn{runner: &fakeQueryRunner{}}
			if f.newRun != nil {
				conn.runner = f.newRun(len(f.opened))
			}
			f.opened = append(f.opened, conn)
			f.hosts = append(f.hosts, profile.Host)
			return conn, nil
		},
	}); err != nil {
		t.Fatalf("register factory: %v", err)
	}
	return registry
}

func TestQueryServiceReconnectsAfterConnectionSettingsChange(t *testing.T) {
	factory := &countingFactory{}
	profile := postgresProfile("p1", "")
	profile.Host = "db1"
	service := NewQueryService(factory.register(t), map[domain.ConnProfileID]domain.ConnProfile{"p1": profile})
	ctx := context.Background()

	if _, _, err := service.getOrOpenConn(ctx, "p1"); err != nil {
		t.Fatalf("open: %v", err)
	}

	renamed := profile
	renamed.Environment = domain.EnvironmentProd
	service.ProfileSaved(renamed, false)
	_, got, err := service.getOrOpenConn(ctx, "p1")
	if err != nil {
		t.Fatalf("open after rename: %v", err)
	}
	if len(factory.opened) != 1 {
		t.Fatalf("a change that keeps the connection settings reopened the connection")
	}
	if got.EffectiveEnvironment() != domain.EnvironmentProd {
		t.Fatalf("expected the updated profile, got environment %q", got.Environment)
	}

	moved := renamed
	moved.Host = "db2"
	service.ProfileSaved(moved, true)
	if _, _, err := service.getOrOpenConn(ctx, "p1"); err != nil {
		t.Fatalf("open after move: %v", err)
	}
	if len(factory.opened) != 2 || factory.hosts[1] != "db2" {
		t.Fatalf("expected a new connection to db2, got hosts %v", factory.hosts)
	}
}

func TestQueryServiceReadsJobsFromReplacedConnection(t *testing.T) {
	// Job "old" ran on the first connection; after the profile is edited the
	// results must still be readable.
	factory := &countingFactory{newRun: func(index int) driver.QueryRunner {
		owned := domain.JobID("old")
		if index > 0 {
			owned = "new"
		}
		return &fakeQueryRunner{
			getJobFn: func(_ context.Context, id domain.JobID) (domain.JobSummary, error) {
				if id != owned {
					return domain.JobSummary{}, errors.New("job not found")
				}
				return domain.JobSummary{JobID: id}, nil
			},
			getRowsFn: func(_ context.Context, req domain.GetRowsRequest) (domain.GetRowsResponse, error) {
				if req.JobID != owned {
					return domain.GetRowsResponse{}, errors.New("job not found")
				}
				return domain.GetRowsResponse{RowCount: int64(index + 1)}, nil
			},
		}
	}}
	service := NewQueryService(factory.register(t), map[domain.ConnProfileID]domain.ConnProfile{"p1": postgresProfile("p1", "")})
	ctx := context.Background()

	if _, _, err := service.getOrOpenConn(ctx, "p1"); err != nil {
		t.Fatalf("open: %v", err)
	}
	service.ProfileSaved(postgresProfile("p1", ""), true)

	rows, err := service.GetRows(ctx, "p1", domain.GetRowsRequest{JobID: "old"})
	if err != nil || rows.RowCount != 1 {
		t.Fatalf("expected rows from the replaced connection, got %+v, %v", rows, err)
	}
	rows, err = service.GetRows(ctx, "p1", domain.GetRowsRequest{JobID: "new"})
	if err != nil || rows.RowCount != 2 {
		t.Fatalf("expected rows from the current connection, got %+v, %v", rows, err)
	}
	if _, err := service.GetRows(ctx, "p1", domain.GetRowsRequest{JobID: "missing"}); err == nil {
		t.Fatal("expected an error for an unknown job")
	}
}

func TestProfileDeletedClosesConnections(t *testing.T) {
	factory := &countingFactory{}
	service := NewExplorerService(factory.register(t), map[domain.ConnProfileID]domain.ConnProfile{"p1": postgresProfile("p1", "")})
	ctx := context.Background()

	if _, _, err := service.getOrOpenConn(ctx, "p1"); err != nil {
		t.Fatalf("open: %v", err)
	}
	service.ProfileSaved(postgresProfile("p1", ""), true)
	if factory.opened[0].closeCalls != 1 {
		t.Fatalf("expected the explorer's stale connection closed")
	}
	if _, _, err := service.getOrOpenConn(ctx, "p1"); err != nil {
		t.Fatalf("reopen: %v", err)
	}
	service.ProfileDeleted("p1")
	if factory.opened[1].closeCalls != 1 {
		t.Fatalf("expected the connection closed on delete")
	}
	if _, _, err := service.getOrOpenConn(ctx, "p1"); err == nil {
		t.Fatal("expected a deleted profile to be unknown")
	}
}

func TestServicesKeepTheirOwnProfileCopy(t *testing.T) {
	profiles := map[domain.ConnProfileID]domain.ConnProfile{"p1": postgresProfile("p1", "")}
	service := NewQueryService(driver.NewRegistry(), profiles)
	delete(profiles, "p1")
	service.mu.RLock()
	_, ok := service.profiles["p1"]
	service.mu.RUnlock()
	if !ok {
		t.Fatal("the service shares its profile map with the caller")
	}
}

func TestTestConnectionProfileIgnoresSavedPasswordWhenClearing(t *testing.T) {
	var gotSecret domain.SecretRef
	var gotProfile domain.ConnProfile
	registry := driver.NewRegistry()
	if err := registry.Register(&fakeDriverFactory{
		kind: domain.ConnectionKindPostgres,
		testFn: func(_ context.Context, profile domain.ConnProfile, secret domain.SecretRef) (domain.ConnectionTestResult, error) {
			gotProfile, gotSecret = profile, secret
			return domain.ConnectionTestResult{OK: true}, nil
		},
	}); err != nil {
		t.Fatalf("register factory: %v", err)
	}
	service := NewConnectionService(registry, map[domain.ConnProfileID]domain.ConnProfile{})

	if _, err := service.TestConnectionProfile(context.Background(), clearPasswordProfile("p1")); err != nil {
		t.Fatalf("TestConnectionProfile returned error: %v", err)
	}
	if gotSecret.KeyringKey != "" {
		t.Fatalf("expected no keyring lookup, got %+v", gotSecret)
	}
	if _, ok := gotProfile.Options[domain.ClearPasswordOption]; ok {
		t.Fatalf("clear request passed to the driver: %+v", gotProfile)
	}
}
