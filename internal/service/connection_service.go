package service

import (
	"context"
	"fmt"
	"log"
	"sort"
	"sync"

	"dbx/internal/domain"
	"dbx/internal/driver"
	"dbx/internal/secrets"
)

type ConnectionService struct {
	registry     *driver.Registry
	profiles     map[domain.ConnProfileID]domain.ConnProfile
	profileStore ProfileStore
	secretStore  secrets.Store
	listeners    []ProfileListener
	mu           sync.RWMutex
}

func NewConnectionService(registry *driver.Registry, profiles map[domain.ConnProfileID]domain.ConnProfile) *ConnectionService {
	return &ConnectionService{registry: registry, profiles: profiles}
}

func NewConnectionServiceWithStore(registry *driver.Registry, profiles map[domain.ConnProfileID]domain.ConnProfile, store ProfileStore) *ConnectionService {
	return &ConnectionService{registry: registry, profiles: profiles, profileStore: store}
}

// WithSecretStore makes the service keep passwords in store instead of in the
// profiles. Without one, passwords stay in the profile options (and the file).
func (s *ConnectionService) WithSecretStore(store secrets.Store) *ConnectionService {
	s.secretStore = store
	return s
}

func (s *ConnectionService) ListProfiles(ctx context.Context) ([]domain.ConnProfile, error) {
	_ = ctx
	s.mu.RLock()
	defer s.mu.RUnlock()

	ids := make([]string, 0, len(s.profiles))
	for id := range s.profiles {
		ids = append(ids, string(id))
	}
	sort.Strings(ids)

	profiles := make([]domain.ConnProfile, 0, len(ids))
	for _, id := range ids {
		profiles = append(profiles, s.profiles[domain.ConnProfileID(id)])
	}
	return profiles, nil
}

func (s *ConnectionService) GetProfile(ctx context.Context, id domain.ConnProfileID) (domain.ConnProfile, error) {
	_ = ctx
	s.mu.RLock()
	defer s.mu.RUnlock()

	profile, ok := s.profiles[id]
	if !ok {
		return domain.ConnProfile{}, fmt.Errorf("profile %q not found", id)
	}
	return profile, nil
}

// AddListener registers l to be told about every saved or deleted profile.
func (s *ConnectionService) AddListener(l ProfileListener) *ConnectionService {
	s.listeners = append(s.listeners, l)
	return s
}

func (s *ConnectionService) SaveProfile(ctx context.Context, profile domain.ConnProfile) error {
	if profile.Kind == "" {
		return fmt.Errorf("profile kind cannot be empty")
	}

	s.mu.RLock()
	previous, existed := s.profiles[profile.ID]
	s.mu.RUnlock()

	var secretsChanged bool
	for _, slot := range profileSecrets(profile.ID) {
		var changed bool
		var err error
		profile, changed, err = s.storeSecret(profile, previous, existed, slot)
		if err != nil {
			return err
		}
		secretsChanged = secretsChanged || changed
	}

	reconnect := !existed || secretsChanged || !previous.SameConnectionSettings(profile)

	s.mu.Lock()
	s.profiles[profile.ID] = profile
	profiles := s.snapshotProfilesLocked()
	s.mu.Unlock()

	for _, listener := range s.listeners {
		listener.ProfileSaved(profile, reconnect)
	}

	if s.profileStore != nil {
		if err := s.profileStore.SaveProfiles(ctx, profiles); err != nil {
			return err
		}
	}
	return nil
}

// secretSlot is a secret the connection form can send in a profile's options.
type secretSlot struct {
	option      string // carries a new value
	clearOption string // "true" removes the saved one
	keyringKey  string
	what        string
}

func profileSecrets(id domain.ConnProfileID) []secretSlot {
	return []secretSlot{
		{option: domain.PasswordOption, clearOption: domain.ClearPasswordOption, keyringKey: string(id), what: "password"},
		{option: domain.SSHSecretOption, clearOption: domain.ClearSSHSecretOption, keyringKey: domain.SSHSecretKey(id), what: "SSH secret"},
	}
}

// storeSecret moves a secret the form sent into the keyring (or removes the
// saved one). A blank value keeps the saved one. It reports whether the secret
// changed.
func (s *ConnectionService) storeSecret(profile, previous domain.ConnProfile, existed bool, slot secretSlot) (domain.ConnProfile, bool, error) {
	clear := profile.Option(slot.clearOption) == "true"
	profile = profile.WithoutOption(slot.clearOption)
	value := profile.Option(slot.option)

	switch {
	case clear:
		profile = profile.WithoutOption(slot.option)
		if s.secretStore != nil {
			if err := s.secretStore.Delete(slot.keyringKey); err != nil {
				return profile, false, fmt.Errorf("remove saved %s from keyring: %w", slot.what, err)
			}
		}
		return profile, true, nil
	case value != "":
		if s.secretStore != nil {
			if err := s.secretStore.Set(slot.keyringKey, value); err != nil {
				// No usable keyring (e.g. a headless session): fall back to the
				// profile file rather than losing the secret.
				log.Printf("keyring unavailable, keeping the %s for profile %q in the profile file: %v", slot.what, profile.ID, err)
			} else {
				profile = profile.WithoutOption(slot.option)
			}
		}
		return profile, true, nil
	case existed && previous.Option(slot.option) != "":
		// Blank means "keep the saved one". Usually it is in the keyring and
		// nothing needs doing; one kept in the profile file (no keyring) is
		// carried over.
		return profile.WithOption(slot.option, previous.Option(slot.option)), false, nil
	}
	return profile, false, nil
}

func (s *ConnectionService) DeleteProfile(ctx context.Context, profileID domain.ConnProfileID) error {
	s.mu.Lock()
	if _, ok := s.profiles[profileID]; !ok {
		s.mu.Unlock()
		return fmt.Errorf("profile %q not found", profileID)
	}
	delete(s.profiles, profileID)
	profiles := s.snapshotProfilesLocked()
	s.mu.Unlock()

	for _, listener := range s.listeners {
		listener.ProfileDeleted(profileID)
	}

	if s.profileStore != nil {
		if err := s.profileStore.SaveProfiles(ctx, profiles); err != nil {
			return err
		}
	}
	if s.secretStore != nil {
		for _, slot := range profileSecrets(profileID) {
			if err := s.secretStore.Delete(slot.keyringKey); err != nil {
				log.Printf("failed to delete saved %s for profile %q: %v", slot.what, profileID, err)
			}
		}
	}
	return nil
}

func (s *ConnectionService) TestConnection(ctx context.Context, profileID domain.ConnProfileID) (domain.ConnectionTestResult, error) {
	profile, err := s.GetProfile(ctx, profileID)
	if err != nil {
		return domain.ConnectionTestResult{}, err
	}

	return s.TestConnectionProfile(ctx, profile)
}

func (s *ConnectionService) TestConnectionProfile(ctx context.Context, profile domain.ConnProfile) (domain.ConnectionTestResult, error) {
	factory, ok := s.registry.Get(profile.Kind)
	if !ok {
		return domain.ConnectionTestResult{}, fmt.Errorf("no driver registered for kind %q", profile.Kind)
	}

	// For a saved profile edited in the form with the password left blank, the
	// factory falls back to the password saved in the keyring, unless the form
	// asks for the saved password to be removed.
	secret := domain.SecretRefFor(profile.ID)
	if profile.ClearsPassword() {
		profile = profile.WithoutClearPassword().WithoutPassword()
		secret.KeyringKey = ""
	}
	if profile.Option(domain.ClearSSHSecretOption) == "true" {
		profile = profile.WithoutOption(domain.ClearSSHSecretOption).WithoutOption(domain.SSHSecretOption)
		secret.SSHKeyringKey = ""
	}
	return factory.TestConnection(ctx, profile, secret)
}

func (s *ConnectionService) snapshotProfilesLocked() []domain.ConnProfile {
	ids := make([]string, 0, len(s.profiles))
	for id := range s.profiles {
		ids = append(ids, string(id))
	}
	sort.Strings(ids)

	profiles := make([]domain.ConnProfile, 0, len(ids))
	for _, id := range ids {
		profiles = append(profiles, s.profiles[domain.ConnProfileID(id)])
	}
	return profiles
}
