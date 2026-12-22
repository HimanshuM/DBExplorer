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
	// Certificates for SSL, used with the SSL mode.
	SSL SSLSettings `json:"ssl,omitzero"`
	// Reach the server through an SSH tunnel.
	SSH SSHTunnel `json:"ssh,omitzero"`
}

// SSLSettings are paths to PEM files; each is optional.
type SSLSettings struct {
	// The CA certificate to check the server's against (verify-ca, verify-full).
	RootCert string `json:"rootCert,omitempty"`
	// A client certificate and its key, for servers that ask for one.
	Cert string `json:"cert,omitempty"`
	Key  string `json:"key,omitempty"`
}

type SSHAuth string

const (
	SSHAuthPassword SSHAuth = "password"
	SSHAuthKey      SSHAuth = "key"
	SSHAuthAgent    SSHAuth = "agent"
)

// SSHTunnel connects to the database through an SSH server: the profile's host
// and port are then as seen from that server (often localhost).
type SSHTunnel struct {
	Enabled bool    `json:"enabled,omitempty"`
	Host    string  `json:"host,omitempty"`
	Port    int     `json:"port,omitempty"`
	User    string  `json:"user,omitempty"`
	Auth    SSHAuth `json:"auth,omitempty"`
	// The private key file, for key authentication.
	KeyPath string `json:"keyPath,omitempty"`
	// The server's trusted host key fingerprint ("SHA256:…"). Empty means
	// check ~/.ssh/known_hosts.
	HostKey string `json:"hostKey,omitempty"`
}

// SSHSecretOption is the Options key that carries the SSH password, or the
// private key's passphrase, in transit. Like the password, it is never
// persisted: it lives in the keyring under SSHSecretKey.
const SSHSecretOption = "sshSecret"

// ClearSSHSecretOption asks for the saved SSH secret to be removed.
const ClearSSHSecretOption = "clearSshSecret"

// SSHSecretKey is the keyring key of a profile's SSH secret.
func SSHSecretKey(id ConnProfileID) string {
	return string(id) + ":ssh"
}

func (p ConnProfile) Option(name string) string {
	return p.Options[name]
}

// WithOption returns a copy of the profile with the option set; the Options map is copied.
func (p ConnProfile) WithOption(name, value string) ConnProfile {
	options := make(map[string]string, len(p.Options)+1)
	for key, existing := range p.Options {
		options[key] = existing
	}
	options[name] = value
	p.Options = options
	return p
}

// WithoutOption returns a copy of the profile without the option; the Options map is copied.
func (p ConnProfile) WithoutOption(name string) ConnProfile {
	if _, ok := p.Options[name]; !ok {
		return p
	}
	return p.withoutOption(name)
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
	// Where the SSH tunnel's password or key passphrase is kept.
	SSHKeyringKey string `json:"sshKeyringKey"`
}

// SecretRefFor names where a saved profile's secrets are kept.
func SecretRefFor(id ConnProfileID) SecretRef {
	return SecretRef{KeyringKey: string(id), SSHKeyringKey: SSHSecretKey(id)}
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
// same server, user, database, SSL settings, SSH tunnel and options. Name, folder and
// environment are not compared.
func (p ConnProfile) SameConnectionSettings(other ConnProfile) bool {
	if p.Kind != other.Kind || p.Host != other.Host || p.Port != other.Port ||
		p.User != other.User || p.Database != other.Database || p.SSLMode != other.SSLMode ||
		p.SSL != other.SSL || p.SSH != other.SSH || len(p.Options) != len(other.Options) {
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
