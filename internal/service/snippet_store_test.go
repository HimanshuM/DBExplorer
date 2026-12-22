package service

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"dbx/internal/domain"
)

func TestSnippetStoreSaveListAndReload(t *testing.T) {
	path := filepath.Join(t.TempDir(), "snippets.json")
	store, err := NewSnippetStore(path)
	if err != nil {
		t.Fatalf("NewSnippetStore: %v", err)
	}

	locks, err := store.Save(domain.Snippet{
		Name: "  Blocked sessions ",
		Tags: []string{"ops", " Locks", "", "OPS", "locks"},
		SQL:  "select * from pg_locks where not granted",
	})
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if locks.ID == "" || locks.CreatedAt == 0 || locks.UpdatedAt != locks.CreatedAt {
		t.Fatalf("expected an ID and timestamps, got %+v", locks)
	}
	if locks.Name != "Blocked sessions" {
		t.Fatalf("name not trimmed: %q", locks.Name)
	}
	if want := []string{"ops", "Locks"}; !reflect.DeepEqual(locks.Tags, want) {
		t.Fatalf("tags = %q, want %q", locks.Tags, want)
	}
	if _, err := store.Save(domain.Snippet{Name: "active queries", SQL: "select * from pg_stat_activity"}); err != nil {
		t.Fatalf("Save: %v", err)
	}

	reloaded, err := NewSnippetStore(path)
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	got := reloaded.List()
	if len(got) != 2 || got[0].Name != "active queries" || got[1].Name != "Blocked sessions" {
		t.Fatalf("expected both snippets sorted by name ignoring case, got %+v", got)
	}
	if got[0].Tags == nil {
		t.Fatalf("tags should be an empty list, not null, so the frontend can map over them")
	}
}

func TestSnippetStoreUpdateKeepsCreatedAt(t *testing.T) {
	store, _ := NewSnippetStore(filepath.Join(t.TempDir(), "snippets.json"))
	created, _ := store.Save(domain.Snippet{Name: "a", SQL: "select 1"})

	created.SQL = "select 2"
	created.CreatedAt = 1 // ignored: the store keeps the original
	updated, err := store.Save(created)
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if updated.ID != created.ID || updated.SQL != "select 2" || updated.CreatedAt == 1 {
		t.Fatalf("unexpected update result %+v", updated)
	}
	if list := store.List(); len(list) != 1 || list[0].SQL != "select 2" {
		t.Fatalf("expected one updated snippet, got %+v", list)
	}

	if _, err := store.Save(domain.Snippet{ID: "s_missing", Name: "b", SQL: "select 1"}); !errors.Is(err, ErrSnippetNotFound) {
		t.Fatalf("expected ErrSnippetNotFound for an unknown ID, got %v", err)
	}
}

func TestSnippetStoreRejectsEmptyNameOrSQL(t *testing.T) {
	store, _ := NewSnippetStore(filepath.Join(t.TempDir(), "snippets.json"))
	if _, err := store.Save(domain.Snippet{Name: " ", SQL: "select 1"}); err == nil {
		t.Fatal("expected an error for a blank name")
	}
	if _, err := store.Save(domain.Snippet{Name: "x", SQL: " \n "}); err == nil {
		t.Fatal("expected an error for blank SQL")
	}
	if len(store.List()) != 0 {
		t.Fatal("nothing should have been saved")
	}
}

func TestSnippetStoreDelete(t *testing.T) {
	path := filepath.Join(t.TempDir(), "snippets.json")
	store, _ := NewSnippetStore(path)
	keep, _ := store.Save(domain.Snippet{Name: "keep", SQL: "select 1"})
	drop, _ := store.Save(domain.Snippet{Name: "drop", SQL: "select 2"})

	if err := store.Delete(drop.ID); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if err := store.Delete("s_unknown"); err != nil {
		t.Fatalf("deleting an unknown ID should not fail: %v", err)
	}
	reloaded, _ := NewSnippetStore(path)
	if list := reloaded.List(); len(list) != 1 || list[0].ID != keep.ID {
		t.Fatalf("expected only %q left, got %+v", keep.ID, list)
	}
}

func TestSnippetStoreFailedWriteKeepsMemoryUnchanged(t *testing.T) {
	dir := t.TempDir()
	// A directory where the file should be makes the rename fail.
	path := filepath.Join(dir, "snippets.json")
	if err := os.Mkdir(path, 0o700); err != nil {
		t.Fatal(err)
	}
	store := &SnippetStore{path: path}
	if _, err := store.Save(domain.Snippet{Name: "a", SQL: "select 1"}); err == nil {
		t.Fatal("expected the save to fail")
	}
	if len(store.List()) != 0 {
		t.Fatal("a failed save must not show up in the list")
	}
}

func TestNewSnippetStoreMissingAndCorruptFiles(t *testing.T) {
	dir := t.TempDir()
	if store, err := NewSnippetStore(filepath.Join(dir, "none.json")); err != nil || len(store.List()) != 0 {
		t.Fatalf("a missing file should be an empty store, got %v", err)
	}
	bad := filepath.Join(dir, "bad.json")
	os.WriteFile(bad, []byte("{not json"), 0o600)
	if _, err := NewSnippetStore(bad); err == nil {
		t.Fatal("expected an error for a corrupt file, so it is not overwritten")
	}
}
