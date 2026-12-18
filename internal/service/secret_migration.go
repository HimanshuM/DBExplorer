package service

import (
	"context"
	"fmt"
	"sort"

	"dbx/internal/domain"
	"dbx/internal/secrets"
)

// MigratePlaintextPasswords moves passwords found in the profiles (as loaded
// from the profile file) into secretStore, strips them from the profiles map,
// and rewrites the profile file. Each password is read back from the store
// before it is removed from the profile. It returns how many were migrated.
// On a store error it stops, keeping the remaining passwords where they are.
func MigratePlaintextPasswords(ctx context.Context, profiles map[domain.ConnProfileID]domain.ConnProfile, store ProfileStore, secretStore secrets.Store) (int, error) {
	ids := make([]string, 0, len(profiles))
	for id, profile := range profiles {
		if profile.Password() != "" {
			ids = append(ids, string(id))
		}
	}
	sort.Strings(ids)

	migrated := 0
	var migrateErr error
	for _, id := range ids {
		profile := profiles[domain.ConnProfileID(id)]
		password := profile.Password()
		if err := secretStore.Set(id, password); err != nil {
			migrateErr = fmt.Errorf("save password for profile %q to keyring: %w", id, err)
			break
		}
		stored, err := secretStore.Get(id)
		if err != nil {
			migrateErr = fmt.Errorf("read back password for profile %q from keyring: %w", id, err)
			break
		}
		if stored != password {
			migrateErr = fmt.Errorf("password for profile %q read back from keyring does not match", id)
			break
		}
		profiles[domain.ConnProfileID(id)] = profile.WithoutPassword()
		migrated++
	}

	if migrated > 0 {
		snapshot := make([]domain.ConnProfile, 0, len(profiles))
		for _, profile := range profiles {
			snapshot = append(snapshot, profile)
		}
		if err := store.SaveProfiles(ctx, snapshot); err != nil {
			return migrated, fmt.Errorf("rewrite profile file without passwords: %w", err)
		}
	}
	return migrated, migrateErr
}
