package postgres

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"sync"
	"time"

	"dbx/internal/domain"
)

// Activity reads pg_stat_activity and pg_locks. Every session on the server is
// listed. Lock relations in other databases are named by asking each of them
// (see lockRelationNames); one that can't be reached keeps the relation's OID.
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
       case when l.relation is not null and l.database in (0, (select oid from pg_database where datname = current_database()))
            then l.relation::regclass::text else coalesce(l.relation::text, '') end,
       l.relation,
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
	var current string
	unnamed := map[string][]uint32{}
	var unnamedLocks []int
	var relationOIDs []uint32
	for rows.Next() {
		var lock domain.ActivityLock
		var pid *int32
		var relation *uint32
		var blockedBy []int32
		if err := rows.Scan(&pid, &lock.LockType, &lock.Mode, &lock.Granted, &lock.Relation, &relation, &lock.Database,
			&lock.Transaction, &lock.User, &lock.Query, &blockedBy); err != nil {
			return domain.ActivitySnapshot{}, fmt.Errorf("scan pg_locks: %w", err)
		}
		if pid != nil {
			lock.PID = int(*pid)
		}
		lock.BlockedBy = intsOf(blockedBy)
		oid := uint32(0)
		if relation != nil {
			oid = *relation
		}
		// A relation not named above is in another database.
		if oid != 0 && lock.Database != "" && lock.Relation == strconv.FormatUint(uint64(oid), 10) {
			unnamed[lock.Database] = append(unnamed[lock.Database], oid)
			unnamedLocks = append(unnamedLocks, len(snapshot.Locks))
		}
		relationOIDs = append(relationOIDs, oid)
		snapshot.Locks = append(snapshot.Locks, lock)
	}
	if err := rows.Err(); err != nil {
		return domain.ActivitySnapshot{}, fmt.Errorf("read pg_locks: %w", err)
	}
	rows.Close()

	if len(unnamed) > 0 {
		if err := conn.QueryRow(ctx, "select current_database()").Scan(&current); err != nil {
			return domain.ActivitySnapshot{}, fmt.Errorf("read the current database: %w", err)
		}
		delete(unnamed, current)
		names := e.lockNames.resolve(ctx, unnamed, e.relationNamesIn)
		for _, i := range unnamedLocks {
			lock := &snapshot.Locks[i]
			if name, ok := names[lockRelation{database: lock.Database, oid: relationOIDs[i]}]; ok {
				lock.Relation = name
			}
		}
	}
	return snapshot, nil
}

// relationNamesIn names the relations with the given OIDs in database.
func (e *Explorer) relationNamesIn(ctx context.Context, database string, oids []uint32) (map[uint32]string, error) {
	conn, err := e.open(ctx, database)
	if err != nil {
		return nil, err
	}
	defer conn.Close(ctx)
	rows, err := conn.Query(ctx, `select oid, oid::regclass::text from pg_class where oid = any($1::oid[])`, oids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	names := make(map[uint32]string, len(oids))
	for rows.Next() {
		var oid uint32
		var name string
		if err := rows.Scan(&oid, &name); err != nil {
			return nil, err
		}
		names[oid] = name
	}
	return names, rows.Err()
}

const (
	// How long a relation name looked up in another database is reused: the
	// Activity view polls every 2 seconds.
	lockNameTTL = time.Minute
	// How long a database that couldn't be reached isn't asked again.
	lockNameFailureTTL = 30 * time.Second
	// At most this many other databases are asked per snapshot.
	lockNameMaxDatabases = 8
	lockNameTimeout      = 3 * time.Second
)

type lockRelation struct {
	database string
	oid      uint32
}

type lockRelationName struct {
	name    string
	expires time.Time
}

// lockRelationNames caches the names of relations locked in databases other
// than the one the Activity view is connected to.
type lockRelationNames struct {
	mu     sync.Mutex
	names  map[lockRelation]lockRelationName
	failed map[string]time.Time
}

func (c *lockRelationNames) resolve(ctx context.Context, wanted map[string][]uint32, lookup func(context.Context, string, []uint32) (map[uint32]string, error)) map[lockRelation]string {
	now := time.Now()
	found := map[lockRelation]string{}
	missing := map[string][]uint32{}

	c.mu.Lock()
	if c.names == nil {
		c.names = map[lockRelation]lockRelationName{}
		c.failed = map[string]time.Time{}
	}
	for key, cached := range c.names {
		if now.After(cached.expires) {
			delete(c.names, key)
		}
	}
	for database, oids := range wanted {
		if until, ok := c.failed[database]; ok && now.Before(until) {
			continue
		}
		for _, oid := range oids {
			key := lockRelation{database: database, oid: oid}
			if cached, ok := c.names[key]; ok {
				found[key] = cached.name
			} else if !slices.Contains(missing[database], oid) {
				missing[database] = append(missing[database], oid)
			}
		}
	}
	c.mu.Unlock()

	databases := slices.Sorted(maps.Keys(missing))
	if len(databases) > lockNameMaxDatabases {
		databases = databases[:lockNameMaxDatabases]
	}
	for _, database := range databases {
		lookupCtx, cancel := context.WithTimeout(ctx, lockNameTimeout)
		names, err := lookup(lookupCtx, database, missing[database])
		cancel()
		c.mu.Lock()
		if err != nil {
			c.failed[database] = time.Now().Add(lockNameFailureTTL)
		} else {
			delete(c.failed, database)
			for oid, name := range names {
				key := lockRelation{database: database, oid: oid}
				c.names[key] = lockRelationName{name: name, expires: time.Now().Add(lockNameTTL)}
				found[key] = name
			}
		}
		c.mu.Unlock()
	}
	return found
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
