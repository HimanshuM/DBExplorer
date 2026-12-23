package service

import (
	"context"
	"fmt"
	"sync"

	"dbx/internal/domain"
	"dbx/internal/driver"
	"dbx/internal/schemadiff"
)

// CompareSchemas reads both databases' structure, at the same time, and
// compares them: the result's statements make the target match the source.
func (s *ExplorerService) CompareSchemas(ctx context.Context, req domain.SchemaDiffRequest) (domain.SchemaDiffResult, error) {
	type side struct {
		what     string
		profile  domain.ConnProfileID
		database string
		snapshot domain.SchemaSnapshot
		err      error
	}
	sides := []*side{
		{what: "source", profile: req.SourceProfileID, database: req.SourceDatabase},
		{what: "target", profile: req.TargetProfileID, database: req.TargetDatabase},
	}
	if req.SourceProfileID == req.TargetProfileID && req.SourceDatabase == req.TargetDatabase {
		return domain.SchemaDiffResult{}, fmt.Errorf("the source and the target are the same database")
	}
	var wg sync.WaitGroup
	for _, current := range sides {
		wg.Add(1)
		go func() {
			defer wg.Done()
			current.snapshot, current.err = s.schemaSnapshot(ctx, current.profile, current.database)
		}()
	}
	wg.Wait()
	for _, current := range sides {
		if current.err != nil {
			return domain.SchemaDiffResult{}, fmt.Errorf("read the %s schema: %w", current.what, current.err)
		}
	}
	return schemadiff.Compare(sides[0].snapshot, sides[1].snapshot), nil
}

func (s *ExplorerService) schemaSnapshot(ctx context.Context, profileID domain.ConnProfileID, database string) (domain.SchemaSnapshot, error) {
	conn, profile, err := s.getOrOpenConn(ctx, profileID)
	if err != nil {
		return domain.SchemaSnapshot{}, err
	}
	snapshotter, ok := conn.Explorer().(driver.SchemaSnapshotter)
	if !ok {
		return domain.SchemaSnapshot{}, fmt.Errorf("this connection can't compare schemas")
	}
	if database == "" {
		database = profile.Database
	}
	return snapshotter.SchemaSnapshot(ctx, database)
}
