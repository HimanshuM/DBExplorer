package service

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"dbx/internal/domain"
)

func historyEntry(profile, sql string) domain.HistoryEntry {
	return domain.HistoryEntry{
		ProfileID:   domain.ConnProfileID(profile),
		ProfileName: strings.ToUpper(profile),
		Database:    "app",
		SQL:         sql,
		Status:      domain.JobSucceeded,
		RowCount:    1,
	}
}

func TestHistoryStoreAddListAndReload(t *testing.T) {
	path := filepath.Join(t.TempDir(), "history.jsonl")
	store, err := NewHistoryStore(path, 10)
	if err != nil {
		t.Fatalf("NewHistoryStore: %v", err)
	}
	for _, sql := range []string{"select 1", "select 2", "update t set x = 1"} {
		if _, err := store.Add(historyEntry("p1", sql)); err != nil {
			t.Fatalf("Add: %v", err)
		}
	}
	added, _ := store.Add(historyEntry("p2", "select name from users"))
	if added.ID == "" || added.StartedAt == 0 {
		t.Fatalf("expected an ID and start time, got %+v", added)
	}

	got := store.List(domain.HistoryQuery{})
	if len(got) != 4 || got[0].SQL != "select name from users" || got[3].SQL != "select 1" {
		t.Fatalf("expected newest first, got %v", sqls(got))
	}
	if got := store.List(domain.HistoryQuery{ProfileID: "p1", Limit: 2}); len(got) != 2 || got[0].SQL != "update t set x = 1" {
		t.Fatalf("profile filter with limit: %v", sqls(got))
	}
	if got := store.List(domain.HistoryQuery{Search: "USERS"}); len(got) != 1 {
		t.Fatalf("search by SQL: %v", sqls(got))
	}
	if got := store.List(domain.HistoryQuery{Search: "p2"}); len(got) != 1 {
		t.Fatalf("search by connection name: %v", sqls(got))
	}

	reloaded, err := NewHistoryStore(path, 10)
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	if got := reloaded.List(domain.HistoryQuery{}); len(got) != 4 || got[0].ID != added.ID {
		t.Fatalf("reloaded history differs: %v", sqls(got))
	}
	info, _ := os.Stat(path)
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("history file mode %v, want 0600", info.Mode().Perm())
	}
}

func TestHistoryStoreKeepsNewestAndTrimsFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "history.jsonl")
	store, _ := NewHistoryStore(path, 3)
	total := 3 + historyTrimSlack + 5
	for i := 0; i < total; i++ {
		if _, err := store.Add(historyEntry("p1", fmt.Sprintf("select %d", i))); err != nil {
			t.Fatalf("Add %d: %v", i, err)
		}
	}
	got := store.List(domain.HistoryQuery{})
	if len(got) != 3 || got[0].SQL != fmt.Sprintf("select %d", total-1) {
		t.Fatalf("expected the newest 3, got %v", sqls(got))
	}
	data, _ := os.ReadFile(path)
	if lines := strings.Count(string(data), "\n"); lines > 3+historyTrimSlack {
		t.Fatalf("file was never trimmed: %d lines", lines)
	}
	reloaded, _ := NewHistoryStore(path, 3)
	if got := reloaded.List(domain.HistoryQuery{}); len(got) != 3 || got[0].SQL != fmt.Sprintf("select %d", total-1) {
		t.Fatalf("reloaded: %v", sqls(got))
	}
}

func TestHistoryStoreDeleteAndClear(t *testing.T) {
	path := filepath.Join(t.TempDir(), "history.jsonl")
	store, _ := NewHistoryStore(path, 10)
	first, _ := store.Add(historyEntry("p1", "select 1"))
	store.Add(historyEntry("p1", "select 2"))
	store.Add(historyEntry("p2", "select 3"))

	if err := store.Delete(first.ID); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if err := store.Delete("unknown"); err != nil {
		t.Fatalf("Delete unknown: %v", err)
	}
	if got := sqls(store.List(domain.HistoryQuery{})); strings.Join(got, ",") != "select 3,select 2" {
		t.Fatalf("after delete: %v", got)
	}
	if err := store.Clear("p1"); err != nil {
		t.Fatalf("Clear p1: %v", err)
	}
	if got := sqls(store.List(domain.HistoryQuery{})); strings.Join(got, ",") != "select 3" {
		t.Fatalf("after clearing p1: %v", got)
	}
	if err := store.Clear(""); err != nil {
		t.Fatalf("Clear all: %v", err)
	}
	reloaded, _ := NewHistoryStore(path, 10)
	if got := reloaded.List(domain.HistoryQuery{}); len(got) != 0 {
		t.Fatalf("expected an empty history on disk, got %v", sqls(got))
	}
}

func TestHistoryStoreSkipsBadLinesAndTruncatesHugeSQL(t *testing.T) {
	path := filepath.Join(t.TempDir(), "history.jsonl")
	if err := os.WriteFile(path, []byte("not json\n{\"id\":\"h1\",\"sql\":\"select 1\"}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := NewHistoryStore(path, 10)
	if err != nil {
		t.Fatalf("NewHistoryStore: %v", err)
	}
	if got := store.List(domain.HistoryQuery{}); len(got) != 1 || got[0].ID != "h1" {
		t.Fatalf("expected the one good line, got %+v", got)
	}

	huge := strings.Repeat("é", maxHistorySQLBytes) // 2 bytes each
	added, _ := store.Add(historyEntry("p1", huge))
	if len(added.SQL) > maxHistorySQLBytes || !strings.HasPrefix(huge, added.SQL) {
		t.Fatalf("huge SQL not cut at a character boundary: %d bytes", len(added.SQL))
	}
}

func sqls(entries []domain.HistoryEntry) []string {
	out := make([]string, len(entries))
	for i, entry := range entries {
		out[i] = entry.SQL
	}
	return out
}
