package domain

type ConnectionKind string

const ConnectionKindPostgres ConnectionKind = "postgres"

type ConnProfile struct {
	ID       ConnProfileID  `json:"id"`
	Name     string         `json:"name"`
	Folder   string         `json:"folder,omitempty"`
	Kind     ConnectionKind `json:"kind"`
	Host     string         `json:"host"`
	Port     int            `json:"port"`
	User     string         `json:"user"`
	Database string         `json:"database"`
	SSLMode  string         `json:"sslMode"`
	// Environment is dev, staging or prod; empty means dev.
	Environment Environment       `json:"environment,omitempty"`
	Options     map[string]string `json:"options"`
}

// EffectiveEnvironment returns the profile's environment, treating unset or
// unknown values as dev.
func (p ConnProfile) EffectiveEnvironment() Environment {
	switch p.Environment {
	case EnvironmentStaging, EnvironmentProd:
		return p.Environment
	}
	return EnvironmentDev
}

// ServerInfo describes the server behind a connection, for display.
type ServerInfo struct {
	// Product and version as the server reports them, e.g. "PostgreSQL 16.4".
	Version string `json:"version"`
	// The role the session is logged in as.
	User string `json:"user"`
}

type ConnectionTestResult struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

type SecretRef struct {
	KeyringKey string `json:"keyringKey"`
}

// PasswordOption is the Options key that carries a password in transit
// (from the connection form, or resolved from the keyring at connect time).
// It is never persisted to the profile file.
const PasswordOption = "password"

// ClearPasswordOption is an Options key the connection form sends, set to
// "true", to remove the saved password. It is never persisted.
const ClearPasswordOption = "clearPassword"

// ClearsPassword reports whether the profile asks for its saved password to be
// removed.
func (p ConnProfile) ClearsPassword() bool {
	return p.Options[ClearPasswordOption] == "true"
}

// WithoutClearPassword returns a copy of the profile without the
// ClearPasswordOption request.
func (p ConnProfile) WithoutClearPassword() ConnProfile {
	if _, ok := p.Options[ClearPasswordOption]; !ok {
		return p
	}
	return p.withoutOption(ClearPasswordOption)
}

// SameConnectionSettings reports whether two profiles connect the same way:
// same server, user, database, SSL mode and options. Name, folder and
// environment are not compared.
func (p ConnProfile) SameConnectionSettings(other ConnProfile) bool {
	if p.Kind != other.Kind || p.Host != other.Host || p.Port != other.Port ||
		p.User != other.User || p.Database != other.Database || p.SSLMode != other.SSLMode ||
		len(p.Options) != len(other.Options) {
		return false
	}
	for key, value := range p.Options {
		if otherValue, ok := other.Options[key]; !ok || otherValue != value {
			return false
		}
	}
	return true
}

// Password returns the password carried in the profile's options, if any.
func (p ConnProfile) Password() string {
	return p.Options[PasswordOption]
}

// WithPassword returns a copy of the profile carrying password. The Options
// map is copied, so the receiver is never modified.
func (p ConnProfile) WithPassword(password string) ConnProfile {
	options := make(map[string]string, len(p.Options)+1)
	for key, value := range p.Options {
		options[key] = value
	}
	options[PasswordOption] = password
	p.Options = options
	return p
}

// WithoutPassword returns a copy of the profile with no password in its
// options. The Options map is copied, so the receiver is never modified.
func (p ConnProfile) WithoutPassword() ConnProfile {
	return p.withoutOption(PasswordOption)
}

func (p ConnProfile) withoutOption(name string) ConnProfile {
	options := make(map[string]string, len(p.Options))
	for key, value := range p.Options {
		if key != name {
			options[key] = value
		}
	}
	p.Options = options
	return p
}
