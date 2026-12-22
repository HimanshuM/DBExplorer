package postgres

import (
	"context"
	"fmt"
	"io"
)

// CopyCSV streams CSV text into COPY … FROM STDIN inside one transaction, on a
// session of its own. A dry run rolls the transaction back; otherwise it commits.
// It returns the rows copied.
func (qr *QueryRunner) CopyCSV(ctx context.Context, database string, copySQL string, data io.Reader, dryRun bool) (int64, error) {
	session, err := qr.sessionManager.AcquireDedicatedSession(ctx, database)
	if err != nil {
		return 0, fmt.Errorf("open a session: %w", err)
	}
	defer func() { _ = session.Close() }()
	conn := session.(*sessionHandle).conn

	if _, err := conn.Exec(ctx, "begin"); err != nil {
		return 0, err
	}
	tag, err := conn.PgConn().CopyFrom(ctx, data, copySQL)
	if err != nil {
		_, _ = conn.Exec(context.Background(), "rollback")
		return 0, err
	}
	end := "commit"
	if dryRun {
		end = "rollback"
	}
	if _, err := conn.Exec(ctx, end); err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}
