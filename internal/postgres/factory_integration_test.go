//go:build integration

package postgres

import (
	"context"
	"strings"
	"testing"

	"dbx/internal/domain"
)

func TestFactoryTestConnectionSucceeds(t *testing.T) {
	env := startTestPostgres(t)
	factory := NewFactory()

	result, err := factory.TestConnection(context.Background(), env.Profile, domain.SecretRef{})
	if err != nil {
		t.Fatalf("TestConnection returned error: %v", err)
	}
	if !result.OK {
		t.Fatalf("expected successful connection test, got %+v", result)
	}
	if result.Message != "ok" {
		t.Fatalf("expected success message %q, got %q", "ok", result.Message)
	}
}

func TestFactoryTestConnectionFailsWithWrongPassword(t *testing.T) {
	env := startTestPostgres(t)
	factory := NewFactory()
	profile := cloneProfile(env.Profile)
	profile.Options["password"] = "wrong-password"

	result, err := factory.TestConnection(context.Background(), profile, domain.SecretRef{})
	if err != nil {
		t.Fatalf("TestConnection returned unexpected error: %v", err)
	}
	if result.OK {
		t.Fatalf("expected connection test to fail, got %+v", result)
	}
	requireContains(t, result.Message, "connect failed")
}

func TestExplorerServerInfo(t *testing.T) {
	env := startTestPostgres(t)

	info, err := NewExplorer(env.Profile).ServerInfo(context.Background())
	if err != nil {
		t.Fatalf("ServerInfo returned error: %v", err)
	}
	if !strings.HasPrefix(info.Version, "PostgreSQL ") || strings.Contains(info.Version, "(") {
		t.Fatalf("unexpected version %q", info.Version)
	}
	if info.User != env.Profile.User {
		t.Fatalf("expected user %q, got %q", env.Profile.User, info.User)
	}
}
