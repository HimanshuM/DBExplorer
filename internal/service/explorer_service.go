package service

import (
	"context"
	"fmt"

	"dbx/internal/domain"
	"dbx/internal/driver"
)

type ExplorerService struct {
	*connCache
}

func NewExplorerService(registry *driver.Registry, profiles map[domain.ConnProfileID]domain.ConnProfile) *ExplorerService {
	return &ExplorerService{connCache: newConnCache(registry, profiles, false)}
}

func (s *ExplorerService) ListDatabases(ctx context.Context, profileID domain.ConnProfileID) ([]domain.ExplorerDatabase, error) {
	conn, _, err := s.getOrOpenConn(ctx, profileID)
	if err != nil {
		return nil, err
	}
	return conn.Explorer().ListDatabases(ctx)
}

// ServerInfo describes the profile's server; empty when the driver can't tell.
func (s *ExplorerService) ServerInfo(ctx context.Context, profileID domain.ConnProfileID) (domain.ServerInfo, error) {
	conn, _, err := s.getOrOpenConn(ctx, profileID)
	if err != nil {
		return domain.ServerInfo{}, err
	}
	provider, ok := conn.Explorer().(driver.ServerInfoProvider)
	if !ok {
		return domain.ServerInfo{}, nil
	}
	return provider.ServerInfo(ctx)
}

// Activity lists the server's sessions and locks, connected to database (the
// profile's default when empty).
func (s *ExplorerService) Activity(ctx context.Context, profileID domain.ConnProfileID, database string) (domain.ActivitySnapshot, error) {
	provider, database, err := s.activityProvider(ctx, profileID, database)
	if err != nil {
		return domain.ActivitySnapshot{}, err
	}
	return provider.Activity(ctx, database)
}

// SignalBackend cancels a session's query, or with terminate ends the session.
func (s *ExplorerService) SignalBackend(ctx context.Context, profileID domain.ConnProfileID, database string, pid int, terminate bool) error {
	provider, database, err := s.activityProvider(ctx, profileID, database)
	if err != nil {
		return err
	}
	return provider.SignalBackend(ctx, database, pid, terminate)
}

// ForeignKeyLinks lists the foreign keys of the tables with these OIDs in
// database, for links from result cells to the rows they point to.
func (s *ExplorerService) ForeignKeyLinks(ctx context.Context, profileID domain.ConnProfileID, database string, tableOIDs []uint32) ([]domain.ForeignKeyLink, error) {
	conn, profile, err := s.getOrOpenConn(ctx, profileID)
	if err != nil {
		return nil, err
	}
	linker, ok := conn.Explorer().(driver.ForeignKeyLinker)
	if !ok || len(tableOIDs) == 0 {
		return []domain.ForeignKeyLink{}, nil
	}
	if database == "" {
		database = profile.Database
	}
	return linker.ForeignKeyLinks(ctx, database, tableOIDs)
}

func (s *ExplorerService) activityProvider(ctx context.Context, profileID domain.ConnProfileID, database string) (driver.ActivityProvider, string, error) {
	conn, profile, err := s.getOrOpenConn(ctx, profileID)
	if err != nil {
		return nil, "", err
	}
	provider, ok := conn.Explorer().(driver.ActivityProvider)
	if !ok {
		return nil, "", fmt.Errorf("this connection can't show activity")
	}
	if database == "" {
		database = profile.Database
	}
	return provider, database, nil
}

func (s *ExplorerService) ListSchemas(ctx context.Context, profileID domain.ConnProfileID, database string) ([]domain.ExplorerSchema, error) {
	conn, profile, err := s.getOrOpenConn(ctx, profileID)
	if err != nil {
		return nil, err
	}
	if database == "" {
		database = profile.Database
	}
	return conn.Explorer().ListSchemas(ctx, database)
}

func (s *ExplorerService) ListSchemaObjects(ctx context.Context, profileID domain.ConnProfileID, database string, schema string) ([]domain.ExplorerObject, error) {
	conn, profile, err := s.getOrOpenConn(ctx, profileID)
	if err != nil {
		return nil, err
	}
	if database == "" {
		database = profile.Database
	}
	return conn.Explorer().ListSchemaObjects(ctx, database, schema)
}

func (s *ExplorerService) GetTableInfo(ctx context.Context, profileID domain.ConnProfileID, database string, schema string, table string) (domain.TableInfo, error) {
	conn, profile, err := s.getOrOpenConn(ctx, profileID)
	if err != nil {
		return domain.TableInfo{}, err
	}
	if database == "" {
		database = profile.Database
	}
	return conn.Explorer().GetTableInfo(ctx, database, schema, table)
}

func (s *ExplorerService) GetObjectInfo(ctx context.Context, profileID domain.ConnProfileID, database string, schema string, name string, kind domain.ExplorerObjectKind) (domain.ObjectInfo, error) {
	conn, profile, err := s.getOrOpenConn(ctx, profileID)
	if err != nil {
		return domain.ObjectInfo{}, err
	}
	if database == "" {
		database = profile.Database
	}
	return conn.Explorer().GetObjectInfo(ctx, database, schema, name, kind)
}
