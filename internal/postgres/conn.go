package postgres

import (
	"context"
	"fmt"
	"strings"

	"dbx/internal/domain"
	"dbx/internal/driver"
	"github.com/jackc/pgx/v5"
)

type Conn struct {
	profile        domain.ConnProfile
	sessionManager *SessionManager
	queryRunner    *QueryRunner
	explorer       *Explorer
}

func NewConn(profile domain.ConnProfile) *Conn {
	return NewConnWithJobEventEmitter(profile, nil)
}

func NewConnWithJobEventEmitter(profile domain.ConnProfile, emitter JobEventEmitter) *Conn {
	sm := NewSessionManager(profile)
	qr := NewQueryRunner(profile, sm, WithJobEventEmitter(emitter))
	explorer := NewExplorer(profile)
	return &Conn{profile: profile, sessionManager: sm, queryRunner: qr, explorer: explorer}
}

func (c *Conn) Kind() domain.ConnectionKind {
	return domain.ConnectionKindPostgres
}

func (c *Conn) Capabilities() driver.Capabilities {
	return NewFactory().Capabilities()
}

func (c *Conn) Close() error {
	return nil
}

func (c *Conn) SessionManager() driver.SessionManager {
	return c.sessionManager
}

func (c *Conn) QueryRunner() driver.QueryRunner {
	return c.queryRunner
}

func (c *Conn) Explorer() driver.Explorer {
	return c.explorer
}

func buildConnConfig(profile domain.ConnProfile, database string) (*pgx.ConnConfig, error) {
	targetDB := profile.Database
	if database != "" {
		targetDB = database
	}

	if targetDB == "" {
		return nil, fmt.Errorf("database cannot be empty")
	}

	// Settings left empty take libpq's defaults (e.g. port 5432).
	settings := []string{"dbname=" + connValue(targetDB)}
	if profile.Port > 0 {
		settings = append(settings, fmt.Sprintf("port=%d", profile.Port))
	}
	for _, setting := range []struct{ name, value string }{
		{"host", profile.Host},
		{"user", profile.User},
		{"sslmode", profile.SSLMode},
		{"sslrootcert", expandHome(profile.SSL.RootCert)},
		{"sslcert", expandHome(profile.SSL.Cert)},
		{"sslkey", expandHome(profile.SSL.Key)},
	} {
		if setting.value != "" {
			settings = append(settings, setting.name+"="+connValue(setting.value))
		}
	}

	cfg, err := pgx.ParseConfig(strings.Join(settings, " "))
	if err != nil {
		return nil, fmt.Errorf("parse postgres connection config: %w", err)
	}

	if profile.SSH.Enabled {
		// The host is as the SSH server sees it: don't look it up here.
		cfg.LookupFunc = func(_ context.Context, host string) ([]string, error) { return []string{host}, nil }
		cfg.DialFunc = sshDialer(profile)
	}

	// The password is resolved from the keyring by the factory before the
	// connection is opened (see Factory.resolveSecret).
	if password := profile.Password(); password != "" {
		cfg.Password = password
	}
	return cfg, nil
}

// connValue quotes a value for a libpq keyword/value connection string.
func connValue(value string) string {
	return "'" + strings.NewReplacer(`\`, `\\`, `'`, `\'`).Replace(value) + "'"
}
