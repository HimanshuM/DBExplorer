package postgres

import (
	"fmt"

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

	connString := fmt.Sprintf(
		"host=%s port=%d user=%s dbname=%s sslmode=%s",
		profile.Host,
		profile.Port,
		profile.User,
		targetDB,
		profile.SSLMode,
	)

	cfg, err := pgx.ParseConfig(connString)
	if err != nil {
		return nil, fmt.Errorf("parse postgres connection config: %w", err)
	}

	// The password is resolved from the keyring by the factory before the
	// connection is opened (see Factory.resolveSecret).
	if password := profile.Password(); password != "" {
		cfg.Password = password
	}
	return cfg, nil
}
