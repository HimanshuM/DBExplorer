package postgres

import (
	"testing"

	"dbx/internal/domain"
	"dbx/internal/secrets"
)

func TestFactoryResolveSecret(t *testing.T) {
	store := secrets.NewMemoryStore()
	_ = store.Set("p1", "from-keyring")
	factory := NewFactory(WithFactorySecretStore(store))
	saved := domain.ConnProfile{ID: "p1", Options: map[string]string{"application_name": "dbx"}}

	resolved, err := factory.resolveSecret(saved, domain.SecretRef{KeyringKey: "p1"})
	if err != nil || resolved.Password() != "from-keyring" {
		t.Fatalf("expected keyring password, got %q, %v", resolved.Password(), err)
	}
	if saved.Password() != "" || len(saved.Options) != 1 {
		t.Fatalf("resolveSecret modified the caller's profile options: %+v", saved.Options)
	}

	typed := saved.WithPassword("typed")
	if resolved, _ := factory.resolveSecret(typed, domain.SecretRef{KeyringKey: "p1"}); resolved.Password() != "typed" {
		t.Fatalf("a typed password should win over the saved one, got %q", resolved.Password())
	}

	if resolved, err := factory.resolveSecret(domain.ConnProfile{ID: "new"}, domain.SecretRef{KeyringKey: "new"}); err != nil || resolved.Password() != "" {
		t.Fatalf("expected no password for an unsaved profile, got %q, %v", resolved.Password(), err)
	}

	cfg, err := buildConnConfig(resolved.WithPassword("from-keyring"), "postgres")
	if err != nil || cfg.Password != "from-keyring" {
		t.Fatalf("expected connection config to carry the password, got %q, %v", cfg.Password, err)
	}
}
