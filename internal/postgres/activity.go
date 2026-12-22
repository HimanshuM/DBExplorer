package postgres

import (
	"context"
	"fmt"

	"dbx/internal/domain"
)

// Activity reads pg_stat_activity and pg_locks. Every session on the server is
// listed; lock relations are named only for the database connected to.
func (e *Explorer) Activity(ctx context.Context, database string) (domain.ActivitySnapshot, error) {
	conn, err := e.open(ctx, database)
	if err != nil {
		return domain.ActivitySnapshot{}, err
	}
	defer conn.Close(ctx)

	snapshot := domain.ActivitySnapshot{Sessions: []domain.ActivitySession{}, Locks: []domain.ActivityLock{}}
	if err := conn.QueryRow(ctx, `select (extract(epoch from clock_timestamp()) * 1000)::bigint`).Scan(&snapshot.ServerNow); err != nil {
		return domain.ActivitySnapshot{}, fmt.Errorf("read the server clock: %w", err)
	}

	rows, err := conn.Query(ctx, `
select a.pid,
       coalesce(a.usename, ''),
       coalesce(a.datname, ''),
       coalesce(a.application_name, ''),
       coalesce(host(a.client_addr), ''),
       coalesce(a.backend_type, ''),
       coalesce(a.state, ''),
       coalesce(a.wait_event_type, ''),
       coalesce(a.wait_event, ''),
       coalesce(a.query, ''),
       coalesce((extract(epoch from a.backend_start) * 1000)::bigint, 0),
       coalesce((extract(epoch from a.xact_start) * 1000)::bigint, 0),
       coalesce((extract(epoch from a.query_start) * 1000)::bigint, 0),
       coalesce((extract(epoch from a.state_change) * 1000)::bigint, 0),
       pg_blocking_pids(a.pid),
       a.pid = pg_backend_pid()
from pg_stat_activity a
order by a.pid`)
	if err != nil {
		return domain.ActivitySnapshot{}, fmt.Errorf("read pg_stat_activity: %w", err)
	}
	for rows.Next() {
		var session domain.ActivitySession
		var blockedBy []int32
		if err := rows.Scan(
			&session.PID, &session.User, &session.Database, &session.Application, &session.Client,
			&session.BackendType, &session.State, &session.WaitEventType, &session.WaitEvent, &session.Query,
			&session.BackendStart, &session.XactStart, &session.QueryStart, &session.StateChange,
			&blockedBy, &session.Own,
		); err != nil {
			rows.Close()
			return domain.ActivitySnapshot{}, fmt.Errorf("scan pg_stat_activity: %w", err)
		}
		session.BlockedBy = intsOf(blockedBy)
		snapshot.Sessions = append(snapshot.Sessions, session)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return domain.ActivitySnapshot{}, fmt.Errorf("read pg_stat_activity: %w", err)
	}

	// Every session holds a lock on its own virtual transaction ID: leave those out.
	rows, err = conn.Query(ctx, `
select l.pid,
       l.locktype,
       l.mode,
       l.granted,
       case when l.relation is not null and l.database = (select oid from pg_database where datname = current_database())
            then l.relation::regclass::text else coalesce(l.relation::text, '') end,
       coalesce(d.datname, ''),
       coalesce(l.transactionid::text, l.virtualxid, ''),
       coalesce(a.usename, ''),
       coalesce(a.query, ''),
       case when l.granted then '{}'::int[] else pg_blocking_pids(l.pid) end
from pg_locks l
left join pg_database d on d.oid = l.database
left join pg_stat_activity a on a.pid = l.pid
where l.pid is distinct from pg_backend_pid()
  and not (l.locktype = 'virtualxid' and l.granted)
order by l.granted, l.pid
limit 2000`)
	if err != nil {
		return domain.ActivitySnapshot{}, fmt.Errorf("read pg_locks: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var lock domain.ActivityLock
		var pid *int32
		var blockedBy []int32
		if err := rows.Scan(&pid, &lock.LockType, &lock.Mode, &lock.Granted, &lock.Relation, &lock.Database,
			&lock.Transaction, &lock.User, &lock.Query, &blockedBy); err != nil {
			return domain.ActivitySnapshot{}, fmt.Errorf("scan pg_locks: %w", err)
		}
		if pid != nil {
			lock.PID = int(*pid)
		}
		lock.BlockedBy = intsOf(blockedBy)
		snapshot.Locks = append(snapshot.Locks, lock)
	}
	if err := rows.Err(); err != nil {
		return domain.ActivitySnapshot{}, fmt.Errorf("read pg_locks: %w", err)
	}
	return snapshot, nil
}

// SignalBackend cancels the session's running query, or with terminate ends the session.
func (e *Explorer) SignalBackend(ctx context.Context, database string, pid int, terminate bool) error {
	conn, err := e.open(ctx, database)
	if err != nil {
		return err
	}
	defer conn.Close(ctx)

	function := "pg_cancel_backend"
	if terminate {
		function = "pg_terminate_backend"
	}
	var signaled bool
	if err := conn.QueryRow(ctx, "select "+function+"($1)", pid).Scan(&signaled); err != nil {
		return fmt.Errorf("%s(%d): %w", function, pid, err)
	}
	if !signaled {
		return fmt.Errorf("no session with PID %d (it may have ended already)", pid)
	}
	return nil
}

func intsOf(values []int32) []int {
	out := make([]int, len(values))
	for i, value := range values {
		out[i] = int(value)
	}
	return out
}
