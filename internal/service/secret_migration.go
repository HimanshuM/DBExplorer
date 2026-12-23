package service

import (
	"context"
	"fmt"
	"sort"

	"dbx/internal/domain"
	"dbx/internal/secrets"
)

// MigratePlaintextPasswords moves the secrets found in the profiles (as
// loaded from the profile file) into secretStore: the database password and
// the SSH password or key passphrase. It strips them from the profiles map
// and rewrites the profile file. Each secret is read back from the store
// before it is removed from the profile. It returns how many were migrated.
// On a store error it stops, keeping the remaining secrets where they are.
func MigratePlaintextPasswords(ctx context.Context, profiles map[domain.ConnProfileID]domain.ConnProfile, store ProfileStore, secretStore secrets.Store) (int, error) {
	ids := make([]string, 0, len(profiles))
	for id := range profiles {
		ids = append(ids, string(id))
	}
	sort.Strings(ids)

	migrated := 0
	var migrateErr error
migrate:
	for _, id := range ids {
		profileID := domain.ConnProfileID(id)
		for _, slot := range profileSecrets(profileID) {
			profile := profiles[profileID]
			secret := profile.Option(slot.option)
			if secret == "" {
				continue
			}
			if err := secretStore.Set(slot.keyringKey, secret); err != nil {
				migrateErr = fmt.Errorf("save %s for profile %q to keyring: %w", slot.what, id, err)
				break migrate
			}
			stored, err := secretStore.Get(slot.keyringKey)
			if err != nil {
				migrateErr = fmt.Errorf("read back %s for profile %q from keyring: %w", slot.what, id, err)
				break migrate
			}
			if stored != secret {
				migrateErr = fmt.Errorf("%s for profile %q read back from keyring does not match", slot.what, id)
				break migrate
			}
			profiles[profileID] = profile.WithoutOption(slot.option)
			migrated++
		}
	}

	if migrated > 0 {
		snapshot := make([]domain.ConnProfile, 0, len(profiles))
		for _, profile := range profiles {
			snapshot = append(snapshot, profile)
		}
		if err := store.SaveProfiles(ctx, snapshot); err != nil {
			return migrated, fmt.Errorf("rewrite profile file without secrets: %w", err)
		}
	}
	return migrated, migrateErr
}
