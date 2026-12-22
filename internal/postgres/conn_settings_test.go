package postgres

import (
	"strings"
	"testing"

	"dbx/internal/domain"
)

func TestBuildConnConfigQuotesValues(t *testing.T) {
	profile := domain.ConnProfile{Host: "db.local", Port: 5432, User: "o'brien", Database: "my db", SSLMode: "disable"}
	cfg, err := buildConnConfig(profile, "")
	if err != nil {
		t.Fatalf("buildConnConfig: %v", err)
	}
	if cfg.User != "o'brien" || cfg.Database != "my db" {
		t.Fatalf("values with quotes or spaces should survive, got user %q, database %q", cfg.User, cfg.Database)
	}
	if cfg.DialFunc == nil || cfg.LookupFunc == nil {
		t.Fatalf("pgx's dial and lookup functions should be set")
	}
}

func TestBuildConnConfigUsesSSLFiles(t *testing.T) {
	profile := domain.ConnProfile{Host: "db.local", Port: 5432, User: "u", Database: "d", SSLMode: "verify-full",
		SSL: domain.SSLSettings{RootCert: "/nonexistent/ca.pem"}}
	_, err := buildConnConfig(profile, "")
	// pgx reads the CA file while parsing: a missing one is reported up front.
	if err == nil || !strings.Contains(err.Error(), "/nonexistent/ca.pem") {
		t.Fatalf("expected an error naming the CA file, got %v", err)
	}
}

func TestBuildConnConfigTunnelsThroughSSH(t *testing.T) {
	profile := domain.ConnProfile{Host: "internal-db", Port: 5432, User: "u", Database: "d", SSLMode: "disable",
		SSH: domain.SSHTunnel{Enabled: true, Host: "bastion", User: "me", Auth: domain.SSHAuthPassword}}
	cfg, err := buildConnConfig(profile, "")
	if err != nil {
		t.Fatalf("buildConnConfig: %v", err)
	}
	// The database host is resolved by the SSH server, not here.
	hosts, err := cfg.LookupFunc(t.Context(), "internal-db")
	if err != nil || len(hosts) != 1 || hosts[0] != "internal-db" {
		t.Fatalf("expected the host passed through unresolved, got %v (err %v)", hosts, err)
	}
}
