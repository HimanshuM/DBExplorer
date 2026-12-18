//go:build keyringsmoke

package secrets

import (
	"errors"
	"testing"
)

func TestKeyringStoreRoundTrip(t *testing.T) {
	store := NewKeyringStore("db-explorer-selftest")
	if err := store.Set("profile-x", "pw-123"); err != nil {
		t.Fatalf("Set: %v", err)
	}
	if got, err := store.Get("profile-x"); err != nil || got != "pw-123" {
		t.Fatalf("Get: %q, %v", got, err)
	}
	if err := store.Delete("profile-x"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := store.Get("profile-x"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after delete, got %v", err)
	}
	if err := store.Delete("profile-x"); err != nil {
		t.Fatalf("deleting a missing secret should not fail: %v", err)
	}
}
