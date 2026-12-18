package service

import (
	"context"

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
