package service

import (
	"context"
	"fmt"
	"sync"

	"dbx/internal/domain"
	"dbx/internal/driver"
)

// ProfileListener is told when a profile is saved or deleted, so that a
// service holding connections can stop using ones opened with old settings.
type ProfileListener interface {
	// ProfileSaved reports the profile as stored. reconnect is true when its
	// connection settings or password changed, so open connections are stale.
	ProfileSaved(profile domain.ConnProfile, reconnect bool)
	ProfileDeleted(profileID domain.ConnProfileID)
}

// connCache keeps a service's own copy of the profiles and the connections
// opened from them. It is embedded by the query and explorer services.
type connCache struct {
	registry *driver.Registry
	mu       sync.RWMutex
	profiles map[domain.ConnProfileID]domain.ConnProfile
	conns    map[domain.ConnProfileID]driver.DriverConn
	// versions counts reconnecting saves per profile, so a connection opened
	// while the profile was being edited is not cached.
	versions map[domain.ConnProfileID]uint64
	// retired holds replaced connections when keepRetired is set, so that
	// jobs started on them can still be read after the profile is edited.
	retired     map[domain.ConnProfileID][]driver.DriverConn
	keepRetired bool
}

func newConnCache(registry *driver.Registry, profiles map[domain.ConnProfileID]domain.ConnProfile, keepRetired bool) *connCache {
	own := make(map[domain.ConnProfileID]domain.ConnProfile, len(profiles))
	for id, profile := range profiles {
		own[id] = profile
	}
	return &connCache{
		registry:    registry,
		profiles:    own,
		conns:       make(map[domain.ConnProfileID]driver.DriverConn),
		versions:    make(map[domain.ConnProfileID]uint64),
		retired:     make(map[domain.ConnProfileID][]driver.DriverConn),
		keepRetired: keepRetired,
	}
}

func (c *connCache) getOrOpenConn(ctx context.Context, profileID domain.ConnProfileID) (driver.DriverConn, domain.ConnProfile, error) {
	for {
		c.mu.RLock()
		profile, ok := c.profiles[profileID]
		conn, cached := c.conns[profileID]
		version := c.versions[profileID]
		c.mu.RUnlock()
		if !ok {
			return nil, domain.ConnProfile{}, fmt.Errorf("profile %q not found", profileID)
		}
		if cached {
			return conn, profile, nil
		}

		factory, ok := c.registry.Get(profile.Kind)
		if !ok {
			return nil, domain.ConnProfile{}, fmt.Errorf("no driver registered for kind %q", profile.Kind)
		}
		conn, err := factory.Open(ctx, profile, domain.SecretRef{KeyringKey: string(profile.ID)})
		if err != nil {
			return nil, domain.ConnProfile{}, fmt.Errorf("open connection for profile %q: %w", profileID, err)
		}

		c.mu.Lock()
		if _, still := c.profiles[profileID]; !still || c.versions[profileID] != version {
			// The profile was edited or deleted while connecting: this
			// connection used the old settings, so open again.
			c.mu.Unlock()
			_ = conn.Close()
			continue
		}
		if existing, exists := c.conns[profileID]; exists {
			c.mu.Unlock()
			_ = conn.Close()
			return existing, c.profileOr(profileID, profile), nil
		}
		c.conns[profileID] = conn
		c.mu.Unlock()
		return conn, profile, nil
	}
}

func (c *connCache) profileOr(profileID domain.ConnProfileID, fallback domain.ConnProfile) domain.ConnProfile {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if profile, ok := c.profiles[profileID]; ok {
		return profile
	}
	return fallback
}

func (c *connCache) ProfileSaved(profile domain.ConnProfile, reconnect bool) {
	c.mu.Lock()
	c.profiles[profile.ID] = profile
	var stale driver.DriverConn
	if reconnect {
		c.versions[profile.ID]++
		if conn, ok := c.conns[profile.ID]; ok {
			delete(c.conns, profile.ID)
			if c.keepRetired {
				c.retired[profile.ID] = append(c.retired[profile.ID], conn)
			} else {
				stale = conn
			}
		}
	}
	c.mu.Unlock()
	if stale != nil {
		_ = stale.Close()
	}
}

func (c *connCache) ProfileDeleted(profileID domain.ConnProfileID) {
	c.mu.Lock()
	delete(c.profiles, profileID)
	c.versions[profileID]++
	stale := c.retired[profileID]
	delete(c.retired, profileID)
	if conn, ok := c.conns[profileID]; ok {
		stale = append(stale, conn)
		delete(c.conns, profileID)
	}
	c.mu.Unlock()
	for _, conn := range stale {
		_ = conn.Close()
	}
}

// allConns returns every connection, current and retired.
func (c *connCache) allConns() []driver.DriverConn {
	c.mu.RLock()
	defer c.mu.RUnlock()
	var out []driver.DriverConn
	for _, conn := range c.conns {
		out = append(out, conn)
	}
	for _, list := range c.retired {
		out = append(out, list...)
	}
	return out
}

// retiredConns returns the replaced connections of a profile, newest first.
func (c *connCache) retiredConns(profileID domain.ConnProfileID) []driver.DriverConn {
	c.mu.RLock()
	defer c.mu.RUnlock()
	list := c.retired[profileID]
	out := make([]driver.DriverConn, 0, len(list))
	for i := len(list) - 1; i >= 0; i-- {
		out = append(out, list[i])
	}
	return out
}
