package postgres

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"dbx/internal/domain"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
)

const (
	sshDialTimeout     = 15 * time.Second
	sshKeepAlivePeriod = 30 * time.Second
)

// tunnels shares one SSH client per tunnel setting: every connection of a
// profile (sessions, the explorer, cancel requests) is a channel over it.
var tunnels = &sshTunnels{clients: make(map[string]*sshTunnel)}

// sshIdleTimeout is how long an SSH client stays open with no connection
// through it. A tunnel whose settings changed, or whose profile was deleted,
// is closed this way once its last connection ends.
var sshIdleTimeout = 2 * time.Minute

type sshTunnels struct {
	mu      sync.Mutex
	clients map[string]*sshTunnel
}

type sshTunnel struct {
	client *ssh.Client
	open   int
	idle   *time.Timer
}

// HostKeyError says the SSH server's host key isn't trusted: unknown, or
// different from the one known (which may mean someone is in between).
type HostKeyError struct {
	Host        string
	Fingerprint string
	Changed     bool
}

func (e *HostKeyError) Error() string {
	if e.Changed {
		return fmt.Sprintf("the SSH host key of %s has CHANGED (now %s). It may have been reinstalled, or someone may be intercepting the connection: check with its administrator before trusting it", e.Host, e.Fingerprint)
	}
	return fmt.Sprintf("the SSH host key of %s is not trusted yet: %s. Check the fingerprint with its administrator, then trust it in the connection's SSH settings", e.Host, e.Fingerprint)
}

// sshDialer returns a pgx DialFunc that reaches addr (as the SSH server sees
// it) through the profile's tunnel.
func sshDialer(profile domain.ConnProfile) func(ctx context.Context, network, addr string) (net.Conn, error) {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		key := tunnelKey(profile)
		for attempt := 0; ; attempt++ {
			client, err := tunnels.acquire(ctx, key, profile)
			if err != nil {
				return nil, err
			}
			conn, err := client.DialContext(ctx, "tcp", addr)
			if err == nil {
				return &tunnelConn{Conn: conn, release: func() { tunnels.release(key, client) }}, nil
			}
			tunnels.release(key, client)
			// A client that died since it was cached: drop it and try once more.
			tunnels.drop(key, client)
			if attempt > 0 || ctx.Err() != nil {
				return nil, fmt.Errorf("open a tunnel to %s through SSH: %w", addr, err)
			}
		}
	}
}

// tunnelConn is a connection through a tunnel; closing it lets the tunnel go
// idle.
type tunnelConn struct {
	net.Conn
	once    sync.Once
	release func()
}

func (c *tunnelConn) Close() error {
	err := c.Conn.Close()
	c.once.Do(c.release)
	return err
}

// acquire returns the client for key, dialing it if needed, and counts one
// more connection on it until release.
func (t *sshTunnels) acquire(ctx context.Context, key string, profile domain.ConnProfile) (*ssh.Client, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	tunnel, ok := t.clients[key]
	if !ok {
		client, err := dialSSH(ctx, profile)
		if err != nil {
			return nil, err
		}
		tunnel = &sshTunnel{client: client}
		t.clients[key] = tunnel
		go t.keepAlive(key, client)
	}
	tunnel.open++
	if tunnel.idle != nil {
		tunnel.idle.Stop()
		tunnel.idle = nil
	}
	return tunnel.client, nil
}

// release counts one connection fewer on client, and closes the client after
// sshIdleTimeout once none is left.
func (t *sshTunnels) release(key string, client *ssh.Client) {
	t.mu.Lock()
	defer t.mu.Unlock()
	tunnel, ok := t.clients[key]
	if !ok || tunnel.client != client {
		return
	}
	tunnel.open--
	if tunnel.open > 0 {
		return
	}
	tunnel.idle = time.AfterFunc(sshIdleTimeout, func() {
		t.mu.Lock()
		current, ok := t.clients[key]
		if !ok || current != tunnel || tunnel.open > 0 {
			t.mu.Unlock()
			return
		}
		delete(t.clients, key)
		t.mu.Unlock()
		_ = client.Close()
	})
}

func (t *sshTunnels) drop(key string, client *ssh.Client) {
	t.forget(key, client)
	_ = client.Close()
}

// keepAlive pings the server so idle tunnels survive NAT and firewalls, and
// forgets the client once the server stops answering.
func (t *sshTunnels) keepAlive(key string, client *ssh.Client) {
	ticker := time.NewTicker(sshKeepAlivePeriod)
	defer ticker.Stop()
	done := make(chan struct{})
	go func() {
		_ = client.Wait()
		close(done)
	}()
	for {
		select {
		case <-done:
			t.forget(key, client)
			return
		case <-ticker.C:
			if _, _, err := client.SendRequest("keepalive@openssh.com", true, nil); err != nil {
				_ = client.Close()
				t.forget(key, client)
				return
			}
		}
	}
}

func (t *sshTunnels) forget(key string, client *ssh.Client) {
	t.mu.Lock()
	if tunnel, ok := t.clients[key]; ok && tunnel.client == client {
		if tunnel.idle != nil {
			tunnel.idle.Stop()
		}
		delete(t.clients, key)
	}
	t.mu.Unlock()
}

// tunnelKey identifies a tunnel by everything that makes it: a changed setting
// or secret gets a new client.
func tunnelKey(profile domain.ConnProfile) string {
	tunnel := profile.SSH
	return strings.Join([]string{
		tunnel.Host, strconv.Itoa(sshPort(tunnel)), tunnel.User, string(tunnel.Auth),
		tunnel.KeyPath, tunnel.HostKey, profile.Option(domain.SSHSecretOption),
	}, "\x00")
}

func sshPort(tunnel domain.SSHTunnel) int {
	if tunnel.Port > 0 {
		return tunnel.Port
	}
	return 22
}

func dialSSH(ctx context.Context, profile domain.ConnProfile) (*ssh.Client, error) {
	tunnel := profile.SSH
	if tunnel.Host == "" || tunnel.User == "" {
		return nil, errors.New("the SSH tunnel needs a host and a user")
	}
	auth, err := sshAuth(profile)
	if err != nil {
		return nil, err
	}
	address := net.JoinHostPort(tunnel.Host, strconv.Itoa(sshPort(tunnel)))
	config := &ssh.ClientConfig{
		User:            tunnel.User,
		Auth:            auth,
		HostKeyCallback: hostKeyCallback(tunnel),
		Timeout:         sshDialTimeout,
	}

	dialer := net.Dialer{Timeout: sshDialTimeout}
	conn, err := dialer.DialContext(ctx, "tcp", address)
	if err != nil {
		return nil, fmt.Errorf("reach the SSH server %s: %w", address, err)
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	sshConn, channels, requests, err := ssh.NewClientConn(conn, address, config)
	if err != nil {
		_ = conn.Close()
		var hostKeyErr *HostKeyError
		if errors.As(err, &hostKeyErr) {
			return nil, hostKeyErr
		}
		return nil, fmt.Errorf("log in to the SSH server %s as %s: %w", address, tunnel.User, err)
	}
	_ = conn.SetDeadline(time.Time{})
	return ssh.NewClient(sshConn, channels, requests), nil
}

func sshAuth(profile domain.ConnProfile) ([]ssh.AuthMethod, error) {
	tunnel := profile.SSH
	secret := profile.Option(domain.SSHSecretOption)
	switch tunnel.Auth {
	case domain.SSHAuthKey:
		if tunnel.KeyPath == "" {
			return nil, errors.New("choose the private key file for the SSH tunnel")
		}
		pem, err := os.ReadFile(expandHome(tunnel.KeyPath))
		if err != nil {
			return nil, fmt.Errorf("read the SSH private key: %w", err)
		}
		signer, err := ssh.ParsePrivateKey(pem)
		var missing *ssh.PassphraseMissingError
		if errors.As(err, &missing) {
			if secret == "" {
				return nil, errors.New("the SSH private key is protected by a passphrase: enter it in the connection's SSH settings")
			}
			signer, err = ssh.ParsePrivateKeyWithPassphrase(pem, []byte(secret))
		}
		if err != nil {
			return nil, fmt.Errorf("read the SSH private key: %w", err)
		}
		return []ssh.AuthMethod{ssh.PublicKeys(signer)}, nil
	case domain.SSHAuthAgent:
		socket := os.Getenv("SSH_AUTH_SOCK")
		if socket == "" {
			return nil, errors.New("no SSH agent is running (SSH_AUTH_SOCK is not set)")
		}
		conn, err := net.Dial("unix", socket)
		if err != nil {
			return nil, fmt.Errorf("reach the SSH agent: %w", err)
		}
		return []ssh.AuthMethod{ssh.PublicKeysCallback(agent.NewClient(conn).Signers)}, nil
	default:
		if secret == "" {
			return nil, errors.New("enter the SSH password in the connection's SSH settings")
		}
		// Some servers only offer keyboard-interactive for passwords.
		answer := func(_, _ string, questions []string, _ []bool) ([]string, error) {
			answers := make([]string, len(questions))
			for i := range answers {
				answers[i] = secret
			}
			return answers, nil
		}
		return []ssh.AuthMethod{ssh.Password(secret), ssh.KeyboardInteractive(answer)}, nil
	}
}

// hostKeyCallback trusts the fingerprint pinned in the profile; without one,
// it checks ~/.ssh/known_hosts. Anything else fails with a HostKeyError.
func hostKeyCallback(tunnel domain.SSHTunnel) ssh.HostKeyCallback {
	return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		fingerprint := ssh.FingerprintSHA256(key)
		if tunnel.HostKey != "" {
			if tunnel.HostKey == fingerprint {
				return nil
			}
			return &HostKeyError{Host: hostname, Fingerprint: fingerprint, Changed: true}
		}
		home, _ := os.UserHomeDir()
		check, err := knownhosts.New(filepath.Join(home, ".ssh", "known_hosts"))
		if err != nil {
			return &HostKeyError{Host: hostname, Fingerprint: fingerprint}
		}
		err = check(hostname, remote, key)
		var keyErr *knownhosts.KeyError
		if errors.As(err, &keyErr) {
			return &HostKeyError{Host: hostname, Fingerprint: fingerprint, Changed: len(keyErr.Want) > 0}
		}
		return err
	}
}

func expandHome(path string) string {
	if rest, ok := strings.CutPrefix(path, "~/"); ok {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, rest)
		}
	}
	return path
}
