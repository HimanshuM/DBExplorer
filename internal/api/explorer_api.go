package api

import (
	"context"

	"dbx/internal/domain"
	"dbx/internal/service"
)

type ExplorerAPI struct {
	service *service.ExplorerService
}

func NewExplorerAPI(service *service.ExplorerService) *ExplorerAPI {
	return &ExplorerAPI{service: service}
}

func (a *ExplorerAPI) ListDatabases(profileID domain.ConnProfileID) ([]domain.ExplorerDatabase, error) {
	return a.service.ListDatabases(context.Background(), profileID)
}

func (a *ExplorerAPI) ServerInfo(profileID domain.ConnProfileID) (domain.ServerInfo, error) {
	return a.service.ServerInfo(context.Background(), profileID)
}

// GetForeignKeyLinks lists the foreign keys of the tables with these OIDs,
// for links from result cells to the rows they point to.
func (a *ExplorerAPI) GetForeignKeyLinks(profileID domain.ConnProfileID, database string, tableOIDs []uint32) ([]domain.ForeignKeyLink, error) {
	return a.service.ForeignKeyLinks(context.Background(), profileID, database, tableOIDs)
}

// CompareSchemas compares two databases' schemas, with the script that makes
// the target's match the source's. Nothing is run.
func (a *ExplorerAPI) CompareSchemas(req domain.SchemaDiffRequest) (domain.SchemaDiffResult, error) {
	return a.service.CompareSchemas(context.Background(), req)
}

// GetActivity lists the server's sessions and locks.
func (a *ExplorerAPI) GetActivity(profileID domain.ConnProfileID, database string) (domain.ActivitySnapshot, error) {
	return a.service.Activity(context.Background(), profileID, database)
}

// CancelBackend cancels the query a session is running.
func (a *ExplorerAPI) CancelBackend(profileID domain.ConnProfileID, database string, pid int) error {
	return a.service.SignalBackend(context.Background(), profileID, database, pid, false)
}

// TerminateBackend ends a session, rolling back its open transaction.
func (a *ExplorerAPI) TerminateBackend(profileID domain.ConnProfileID, database string, pid int) error {
	return a.service.SignalBackend(context.Background(), profileID, database, pid, true)
}

func (a *ExplorerAPI) ListSchemas(profileID domain.ConnProfileID, database string) ([]domain.ExplorerSchema, error) {
	return a.service.ListSchemas(context.Background(), profileID, database)
}

func (a *ExplorerAPI) ListSchemaObjects(profileID domain.ConnProfileID, database string, schema string) ([]domain.ExplorerObject, error) {
	return a.service.ListSchemaObjects(context.Background(), profileID, database, schema)
}

func (a *ExplorerAPI) GetTableInfo(profileID domain.ConnProfileID, database string, schema string, table string) (domain.TableInfo, error) {
	return a.service.GetTableInfo(context.Background(), profileID, database, schema, table)
}

func (a *ExplorerAPI) GetObjectInfo(profileID domain.ConnProfileID, database string, schema string, name string, kind domain.ExplorerObjectKind) (domain.ObjectInfo, error) {
	return a.service.GetObjectInfo(context.Background(), profileID, database, schema, name, kind)
}
