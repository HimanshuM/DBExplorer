//go:build integration

package postgres

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestActivityShowsBlockingAndSignalsWork(t *testing.T) {
	env := startTestPostgres(t, "create table items (id int primary key)", "insert into items values (1)")
	ctx := context.Background()
	open := func() *pgx.Conn {
		cfg, err := buildConnConfig(env.Profile, env.Profile.Database)
		if err != nil {
			t.Fatal(err)
		}
		conn, err := pgx.ConnectConfig(ctx, cfg)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = conn.Close(context.Background()) })
		return conn
	}
	pidOf := func(conn *pgx.Conn) int { return int(conn.PgConn().PID()) }

	holder := open()
	if _, err := holder.Exec(ctx, "begin; update items set id = 1 where id = 1"); err != nil {
		t.Fatal(err)
	}
	waiter := open()
	waitErr := make(chan error, 1)
	go func() {
		_, err := waiter.Exec(ctx, "update items set id = 1 where id = 1")
		waitErr <- err
	}()

	explorer := NewExplorer(env.Profile)
	var blocked bool
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline) && !blocked; time.Sleep(100 * time.Millisecond) {
		snapshot, err := explorer.Activity(ctx, env.Profile.Database)
		if err != nil {
			t.Fatalf("Activity: %v", err)
		}
		if snapshot.ServerNow == 0 {
			t.Fatalf("no server clock")
		}
		for _, session := range snapshot.Sessions {
			if session.PID == pidOf(waiter) && len(session.BlockedBy) == 1 && session.BlockedBy[0] == pidOf(holder) {
				blocked = true
			}
		}
		if blocked {
			found := false
			for _, lock := range snapshot.Locks {
				if lock.PID == pidOf(waiter) && !lock.Granted && len(lock.BlockedBy) == 1 && lock.BlockedBy[0] == pidOf(holder) {
					found = true
				}
			}
			if !found {
				t.Fatalf("expected a waiting lock blocked by the holder, got %+v", snapshot.Locks)
			}
		}
	}
	if !blocked {
		t.Fatalf("the waiting session never showed as blocked by %d", pidOf(holder))
	}

	if err := explorer.SignalBackend(ctx, env.Profile.Database, pidOf(waiter), false); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	select {
	case err := <-waitErr:
		requireContains(t, errString(err), "canceling statement")
	case <-time.After(5 * time.Second):
		t.Fatalf("the canceled query did not stop")
	}

	if err := explorer.SignalBackend(ctx, env.Profile.Database, pidOf(holder), true); err != nil {
		t.Fatalf("terminate: %v", err)
	}
	if err := explorer.SignalBackend(ctx, env.Profile.Database, 999999, false); err == nil {
		t.Fatalf("signaling a missing PID should fail")
	}
}
