package service

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"dbx/internal/domain"
	"dbx/internal/driver"
	"dbx/internal/secrets"
)

// failingSecretStore simulates an unusable keyring.
type failingSecretStore struct{}

func (failingSecretStore) Get(string) (string, error) { return "", errors.New("no keyring") }
func (failingSecretStore) Set(string, string) error   { return errors.New("no keyring") }
func (failingSecretStore) Delete(string) error        { return errors.New("no keyring") }

func postgresProfile(id, password string) domain.ConnProfile {
	profile := domain.ConnProfile{ID: domain.ConnProfileID(id), Name: id, Kind: domain.ConnectionKindPostgres, Options: map[string]string{}}
	if password != "" {
		profile = profile.WithPassword(password)
	}
	return profile
}

func TestSaveProfileMovesPasswordToSecretStore(t *testing.T) {
	store := &recordingProfileStore{}
	secretStore := secrets.NewMemoryStore()
	service := NewConnectionServiceWithStore(driver.NewRegistry(), map[domain.ConnProfileID]domain.ConnProfile{}, store).WithSecretStore(secretStore)

	if err := service.SaveProfile(context.Background(), postgresProfile("p1", "s3cret")); err != nil {
		t.Fatalf("SaveProfile returned error: %v", err)
	}

	if got, err := secretStore.Get("p1"); err != nil || got != "s3cret" {
		t.Fatalf("expected password in secret store, got %q, %v", got, err)
	}
	if store.profiles[0].Password() != "" {
		t.Fatalf("password was persisted to the profile file: %+v", store.profiles[0])
	}
	listed, _ := service.GetProfile(context.Background(), "p1")
	if listed.Password() != "" {
		t.Fatalf("password is returned to callers: %+v", listed)
	}
}

func TestSaveProfileWithBlankPasswordKeepsSavedPassword(t *testing.T) {
	secretStore := secrets.NewMemoryStore()
	_ = secretStore.Set("p1", "s3cret")
	service := NewConnectionServiceWithStore(driver.NewRegistry(), map[domain.ConnProfileID]domain.ConnProfile{
		"p1": postgresProfile("p1", ""),
	}, &recordingProfileStore{}).WithSecretStore(secretStore)

	edited := postgresProfile("p1", "")
	edited.Host = "db.example"
	if err := service.SaveProfile(context.Background(), edited); err != nil {
		t.Fatalf("SaveProfile returned error: %v", err)
	}
	if got, _ := secretStore.Get("p1"); got != "s3cret" {
		t.Fatalf("saved password changed to %q", got)
	}
}

func TestSaveProfileFallsBackToProfileFileWithoutKeyring(t *testing.T) {
	store := &recordingProfileStore{}
	service := NewConnectionServiceWithStore(driver.NewRegistry(), map[domain.ConnProfileID]domain.ConnProfile{}, store).WithSecretStore(failingSecretStore{})

	if err := service.SaveProfile(context.Background(), postgresProfile("p1", "s3cret")); err != nil {
		t.Fatalf("SaveProfile returned error: %v", err)
	}
	if store.profiles[0].Password() != "s3cret" {
		t.Fatalf("expected password kept in profile when keyring fails, got %+v", store.profiles[0])
	}
}

func TestDeleteProfileRemovesSavedPassword(t *testing.T) {
	secretStore := secrets.NewMemoryStore()
	_ = secretStore.Set("p1", "s3cret")
	service := NewConnectionServiceWithStore(driver.NewRegistry(), map[domain.ConnProfileID]domain.ConnProfile{
		"p1": postgresProfile("p1", ""),
	}, &recordingProfileStore{}).WithSecretStore(secretStore)

	if err := service.DeleteProfile(context.Background(), "p1"); err != nil {
		t.Fatalf("DeleteProfile returned error: %v", err)
	}
	if _, err := secretStore.Get("p1"); !errors.Is(err, secrets.ErrNotFound) {
		t.Fatalf("expected saved password to be deleted, got %v", err)
	}
}

func TestMigratePlaintextPasswordsRewritesProfileFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "profiles.json")
	fileStore := NewFileProfileStore(path)
	if err := fileStore.SaveProfiles(context.Background(), []domain.ConnProfile{
		postgresProfile("with_pw", "s3cret"),
		postgresProfile("no_pw", ""),
	}); err != nil {
		t.Fatal(err)
	}
	profiles, err := fileStore.LoadProfiles(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	secretStore := secrets.NewMemoryStore()

	migrated, err := MigratePlaintextPasswords(context.Background(), profiles, fileStore, secretStore)
	if err != nil || migrated != 1 {
		t.Fatalf("expected 1 migrated, got %d, %v", migrated, err)
	}
	if got, _ := secretStore.Get("with_pw"); got != "s3cret" {
		t.Fatalf("expected password in secret store, got %q", got)
	}
	if profiles["with_pw"].Password() != "" {
		t.Fatal("password still in the in-memory profile")
	}
	data, _ := os.ReadFile(path)
	if strings.Contains(string(data), "s3cret") {
		t.Fatalf("password still in profile file:\n%s", data)
	}

	again, err := MigratePlaintextPasswords(context.Background(), profiles, fileStore, secretStore)
	if err != nil || again != 0 {
		t.Fatalf("expected second migration to be a no-op, got %d, %v", again, err)
	}
}

func TestMigratePlaintextPasswordsKeepsPasswordsWithoutKeyring(t *testing.T) {
	store := &recordingProfileStore{}
	profiles := map[domain.ConnProfileID]domain.ConnProfile{"p1": postgresProfile("p1", "s3cret")}

	migrated, err := MigratePlaintextPasswords(context.Background(), profiles, store, failingSecretStore{})
	if err == nil || migrated != 0 {
		t.Fatalf("expected an error and nothing migrated, got %d, %v", migrated, err)
	}
	if profiles["p1"].Password() != "s3cret" {
		t.Fatal("password was removed although the keyring failed")
	}
	if store.profiles != nil {
		t.Fatal("profile file was rewritten although nothing was migrated")
	}
}

func TestSSHSecretIsKeptInTheKeyringLikeThePassword(t *testing.T) {
	store := &recordingProfileStore{}
	secretStore := secrets.NewMemoryStore()
	service := NewConnectionServiceWithStore(driver.NewRegistry(), map[domain.ConnProfileID]domain.ConnProfile{}, store).WithSecretStore(secretStore)
	key := domain.SSHSecretKey("p1")

	profile := postgresProfile("p1", "db-pass").WithOption(domain.SSHSecretOption, "ssh-pass")
	profile.SSH = domain.SSHTunnel{Enabled: true, Host: "bastion", Port: 22, User: "me", Auth: domain.SSHAuthPassword}
	if err := service.SaveProfile(context.Background(), profile); err != nil {
		t.Fatalf("SaveProfile: %v", err)
	}
	if got, _ := secretStore.Get(key); got != "ssh-pass" {
		t.Fatalf("expected the SSH secret in the keyring, got %q", got)
	}
	if got, _ := secretStore.Get("p1"); got != "db-pass" {
		t.Fatalf("the password should be stored apart, got %q", got)
	}
	saved := store.profiles[0]
	if saved.Option(domain.SSHSecretOption) != "" || saved.SSH.Host != "bastion" {
		t.Fatalf("the SSH secret must not reach the profile file: %+v", saved)
	}

	// Blank keeps it; clearing removes it.
	if err := service.SaveProfile(context.Background(), saved); err != nil {
		t.Fatal(err)
	}
	if got, _ := secretStore.Get(key); got != "ssh-pass" {
		t.Fatalf("a blank SSH secret should keep the saved one, got %q", got)
	}
	if err := service.SaveProfile(context.Background(), saved.WithOption(domain.ClearSSHSecretOption, "true")); err != nil {
		t.Fatal(err)
	}
	if _, err := secretStore.Get(key); !errors.Is(err, secrets.ErrNotFound) {
		t.Fatalf("expected the SSH secret removed, got %v", err)
	}
	if got, _ := secretStore.Get("p1"); got != "db-pass" {
		t.Fatalf("clearing the SSH secret must leave the password, got %q", got)
	}

	_ = secretStore.Set(key, "again")
	if err := service.DeleteProfile(context.Background(), "p1"); err != nil {
		t.Fatal(err)
	}
	if _, err := secretStore.Get(key); !errors.Is(err, secrets.ErrNotFound) {
		t.Fatalf("deleting the profile should remove its SSH secret, got %v", err)
	}
}

func TestMigratePlaintextPasswordsMovesTheSSHSecretToo(t *testing.T) {
	path := filepath.Join(t.TempDir(), "profiles.json")
	fileStore := NewFileProfileStore(path)
	withBoth := postgresProfile("both", "db-pass").WithOption(domain.SSHSecretOption, "ssh-pass")
	sshOnly := postgresProfile("ssh_only", "").WithOption(domain.SSHSecretOption, "only-ssh")
	if err := fileStore.SaveProfiles(context.Background(), []domain.ConnProfile{withBoth, sshOnly}); err != nil {
		t.Fatal(err)
	}
	profiles, err := fileStore.LoadProfiles(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	secretStore := secrets.NewMemoryStore()

	migrated, err := MigratePlaintextPasswords(context.Background(), profiles, fileStore, secretStore)
	if err != nil || migrated != 3 {
		t.Fatalf("expected 3 migrated, got %d, %v", migrated, err)
	}
	for key, want := range map[string]string{
		"both":                          "db-pass",
		domain.SSHSecretKey("both"):     "ssh-pass",
		domain.SSHSecretKey("ssh_only"): "only-ssh",
	} {
		if got, _ := secretStore.Get(key); got != want {
			t.Fatalf("keyring %q: expected %q, got %q", key, want, got)
		}
	}
	if _, err := secretStore.Get("ssh_only"); !errors.Is(err, secrets.ErrNotFound) {
		t.Fatalf("no database password should be stored for ssh_only, got %v", err)
	}
	data, _ := os.ReadFile(path)
	for _, secret := range []string{"db-pass", "ssh-pass", "only-ssh"} {
		if strings.Contains(string(data), secret) {
			t.Fatalf("%q still in profile file:\n%s", secret, data)
		}
	}
}
