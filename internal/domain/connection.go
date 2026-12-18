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
	options := make(map[string]string, len(p.Options))
	for key, value := range p.Options {
		if key != PasswordOption {
			options[key] = value
		}
	}
	p.Options = options
	return p
}
