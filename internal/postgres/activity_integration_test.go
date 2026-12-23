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

func TestActivityNamesLockedRelationsInOtherDatabases(t *testing.T) {
	env := startTestPostgres(t)
	ctx := context.Background()
	open := func(database string) *pgx.Conn {
		cfg, err := buildConnConfig(env.Profile, database)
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
	if _, err := open(env.Profile.Database).Exec(ctx, "create database other_db"); err != nil {
		t.Fatal(err)
	}
	other := open("other_db")
	if _, err := other.Exec(ctx, "create schema sales; create table sales.elsewhere (id int)"); err != nil {
		t.Fatal(err)
	}
	if _, err := other.Exec(ctx, "begin; lock table sales.elsewhere in share mode"); err != nil {
		t.Fatal(err)
	}

	explorer := NewExplorer(env.Profile)
	snapshot, err := explorer.Activity(ctx, env.Profile.Database)
	if err != nil {
		t.Fatalf("Activity: %v", err)
	}
	found := false
	for _, lock := range snapshot.Locks {
		if lock.PID == int(other.PgConn().PID()) && lock.Mode == "ShareLock" {
			if lock.Database != "other_db" || lock.Relation != "sales.elsewhere" {
				t.Fatalf("expected sales.elsewhere in other_db, got %+v", lock)
			}
			found = true
		}
	}
	if !found {
		t.Fatalf("the share lock in other_db is missing: %+v", snapshot.Locks)
	}
}
