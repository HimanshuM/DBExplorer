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

	clearPassword := profile.ClearsPassword()
	profile = profile.WithoutClearPassword()
	newPassword := profile.Password()

	s.mu.RLock()
	previous, existed := s.profiles[profile.ID]
	s.mu.RUnlock()

	switch {
	case clearPassword:
		profile = profile.WithoutPassword()
		if s.secretStore != nil {
			if err := s.secretStore.Delete(string(profile.ID)); err != nil {
				return fmt.Errorf("remove saved password from keyring: %w", err)
			}
		}
	case newPassword != "":
		if s.secretStore != nil {
			if err := s.secretStore.Set(string(profile.ID), newPassword); err != nil {
				// No usable keyring (e.g. a headless session): fall back to the
				// profile file rather than losing the password.
				log.Printf("keyring unavailable, keeping password for profile %q in the profile file: %v", profile.ID, err)
			} else {
				profile = profile.WithoutPassword()
			}
		}
	case existed && previous.Password() != "":
		// A blank password means "keep the saved one". Usually it is in the
		// keyring and nothing needs doing; a password kept in the profile file
		// (no keyring) is carried over.
		profile = profile.WithPassword(previous.Password())
	}

	reconnect := !existed || clearPassword || newPassword != "" || !previous.SameConnectionSettings(profile)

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
		if err := s.secretStore.Delete(string(profileID)); err != nil {
			log.Printf("failed to delete saved password for profile %q: %v", profileID, err)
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
	secret := domain.SecretRef{KeyringKey: string(profile.ID)}
	if profile.ClearsPassword() {
		profile = profile.WithoutClearPassword().WithoutPassword()
		secret = domain.SecretRef{}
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
