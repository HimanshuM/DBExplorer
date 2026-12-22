package postgres

import (
	"context"
	"errors"
	"fmt"

	"dbx/internal/domain"
	"dbx/internal/driver"
	"dbx/internal/secrets"
	"github.com/jackc/pgx/v5"
)

type Factory struct {
	jobEventEmitter JobEventEmitter
	secretStore     secrets.Store
}

type FactoryOption func(*Factory)

func NewFactory(opts ...FactoryOption) *Factory {
	f := &Factory{}
	for _, opt := range opts {
		opt(f)
	}
	return f
}

func WithFactoryJobEventEmitter(emitter JobEventEmitter) FactoryOption {
	return func(f *Factory) {
		f.jobEventEmitter = emitter
	}
}

// WithFactorySecretStore lets the factory resolve passwords from SecretRefs.
func WithFactorySecretStore(store secrets.Store) FactoryOption {
	return func(f *Factory) {
		f.secretStore = store
	}
}

// resolveSecret returns the profile carrying its password. A password already
// in the profile's options (e.g. typed into the connection form) wins over the
// stored one; otherwise it is looked up by secret.KeyringKey.
func (f *Factory) resolveSecret(profile domain.ConnProfile, secret domain.SecretRef) (domain.ConnProfile, error) {
	slots := []struct{ option, key, what string }{
		{domain.PasswordOption, secret.KeyringKey, "password"},
		{domain.SSHSecretOption, secret.SSHKeyringKey, "SSH secret"},
	}
	for _, slot := range slots {
		if profile.Option(slot.option) != "" || slot.key == "" || f.secretStore == nil {
			continue
		}
		value, err := f.secretStore.Get(slot.key)
		if errors.Is(err, secrets.ErrNotFound) {
			continue
		}
		if err != nil {
			return domain.ConnProfile{}, fmt.Errorf("read saved %s from keyring: %w", slot.what, err)
		}
		profile = profile.WithOption(slot.option, value)
	}
	return profile, nil
}

func (f *Factory) Kind() domain.ConnectionKind {
	return domain.ConnectionKindPostgres
}

func (f *Factory) DisplayName() string {
	return "PostgreSQL"
}

func (f *Factory) Capabilities() driver.Capabilities {
	return driver.Capabilities{
		ParallelQueries:     true,
		CancelQuery:         true,
		SchemaExplorer:      true,
		TableEditor:         true,
		StreamingResults:    true,
		TransactionalEditor: true,
	}
}

func (f *Factory) Open(ctx context.Context, profile domain.ConnProfile, secret domain.SecretRef) (driver.DriverConn, error) {
	_ = ctx
	profile, err := f.resolveSecret(profile, secret)
	if err != nil {
		return nil, err
	}
	return NewConnWithJobEventEmitter(profile, f.jobEventEmitter), nil
}

func (f *Factory) TestConnection(ctx context.Context, profile domain.ConnProfile, secret domain.SecretRef) (domain.ConnectionTestResult, error) {
	profile, err := f.resolveSecret(profile, secret)
	if err != nil {
		return domain.ConnectionTestResult{}, err
	}

	cfg, err := buildConnConfig(profile, profile.Database)
	if err != nil {
		return domain.ConnectionTestResult{}, err
	}

	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		return domain.ConnectionTestResult{OK: false, Message: fmt.Sprintf("connect failed: %v", err)}, nil
	}
	defer conn.Close(ctx)

	if err := conn.QueryRow(ctx, "select 1").Scan(new(int)); err != nil {
		return domain.ConnectionTestResult{OK: false, Message: fmt.Sprintf("test query failed: %v", err)}, nil
	}

	return domain.ConnectionTestResult{OK: true, Message: "ok"}, nil
}
