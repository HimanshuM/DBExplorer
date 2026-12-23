//go:build integration

package postgres

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"encoding/pem"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"dbx/internal/domain"

	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/ssh"
)

// startSSHServer runs a minimal SSH server that accepts the password "ssh-pass"
// or the given public key, and forwards direct-tcpip channels. It returns its
// address and host key fingerprint.
func startSSHServer(t *testing.T, clientKey ssh.PublicKey) (string, int, string) {
	t.Helper()
	_, hostPrivate, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	hostSigner, err := ssh.NewSignerFromKey(hostPrivate)
	if err != nil {
		t.Fatal(err)
	}
	config := &ssh.ServerConfig{
		PasswordCallback: func(meta ssh.ConnMetadata, password []byte) (*ssh.Permissions, error) {
			if meta.User() == "tunnel" && string(password) == "ssh-pass" {
				return nil, nil
			}
			return nil, errors.New("wrong password")
		},
		PublicKeyCallback: func(meta ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if clientKey != nil && string(key.Marshal()) == string(clientKey.Marshal()) {
				return nil, nil
			}
			return nil, errors.New("unknown key")
		},
	}
	config.AddHostKey(hostSigner)

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go serveSSH(conn, config)
		}
	}()
	address := listener.Addr().(*net.TCPAddr)
	return "127.0.0.1", address.Port, ssh.FingerprintSHA256(hostSigner.PublicKey())
}

func serveSSH(conn net.Conn, config *ssh.ServerConfig) {
	_, channels, requests, err := ssh.NewServerConn(conn, config)
	if err != nil {
		_ = conn.Close()
		return
	}
	go ssh.DiscardRequests(requests)
	for newChannel := range channels {
		if newChannel.ChannelType() != "direct-tcpip" {
			_ = newChannel.Reject(ssh.UnknownChannelType, "only port forwarding")
			continue
		}
		// RFC 4254 7.2: host to connect, port, originator address, port.
		payload := newChannel.ExtraData()
		hostLength := binary.BigEndian.Uint32(payload)
		host := string(payload[4 : 4+hostLength])
		port := binary.BigEndian.Uint32(payload[4+hostLength:])
		target, err := net.Dial("tcp", net.JoinHostPort(host, strconv.Itoa(int(port))))
		if err != nil {
			_ = newChannel.Reject(ssh.ConnectionFailed, err.Error())
			continue
		}
		channel, channelRequests, err := newChannel.Accept()
		if err != nil {
			_ = target.Close()
			continue
		}
		go ssh.DiscardRequests(channelRequests)
		go func() {
			defer channel.Close()
			defer target.Close()
			go func() { _, _ = io.Copy(target, channel) }()
			_, _ = io.Copy(channel, target)
		}()
	}
}

func connectThrough(t *testing.T, profile domain.ConnProfile) error {
	t.Helper()
	cfg, err := buildConnConfig(profile, profile.Database)
	if err != nil {
		return err
	}
	conn, err := pgx.ConnectConfig(context.Background(), cfg)
	if err != nil {
		return err
	}
	defer conn.Close(context.Background())
	var one int
	return conn.QueryRow(context.Background(), "select 1").Scan(&one)
}

func TestSSHTunnelReachesPostgres(t *testing.T) {
	env := startTestPostgres(t)
	// No known_hosts: only a pinned host key is trusted.
	t.Setenv("HOME", t.TempDir())

	clientPublic, clientPrivate, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	clientKey, _ := ssh.NewPublicKey(clientPublic)
	sshHost, sshPort, fingerprint := startSSHServer(t, clientKey)

	profile := env.Profile
	profile.SSH = domain.SSHTunnel{Enabled: true, Host: sshHost, Port: sshPort, User: "tunnel", Auth: domain.SSHAuthPassword, HostKey: fingerprint}
	profile = profile.WithOption(domain.SSHSecretOption, "ssh-pass")

	t.Run("password", func(t *testing.T) {
		if err := connectThrough(t, profile); err != nil {
			t.Fatalf("connect through the tunnel: %v", err)
		}
		// The explorer goes through the same tunnel.
		snapshot, err := NewExplorer(profile).Activity(context.Background(), profile.Database)
		if err != nil || len(snapshot.Sessions) == 0 {
			t.Fatalf("explorer through the tunnel: %+v (err %v)", snapshot, err)
		}
	})

	t.Run("wrong password", func(t *testing.T) {
		err := connectThrough(t, profile.WithOption(domain.SSHSecretOption, "nope"))
		requireContains(t, errString(err), "log in to the SSH server")
	})

	t.Run("unknown host key", func(t *testing.T) {
		unpinned := profile
		unpinned.SSH.HostKey = ""
		err := connectThrough(t, unpinned)
		var hostKeyErr *HostKeyError
		if !errors.As(err, &hostKeyErr) || hostKeyErr.Changed || hostKeyErr.Fingerprint != fingerprint {
			t.Fatalf("expected an unknown host key error with the fingerprint, got %v", err)
		}
	})

	t.Run("changed host key", func(t *testing.T) {
		wrong := profile
		wrong.SSH.HostKey = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
		err := connectThrough(t, wrong)
		var hostKeyErr *HostKeyError
		if !errors.As(err, &hostKeyErr) || !hostKeyErr.Changed {
			t.Fatalf("expected a changed host key error, got %v", err)
		}
	})

	t.Run("private key with passphrase", func(t *testing.T) {
		block, err := ssh.MarshalPrivateKeyWithPassphrase(clientPrivate, "", []byte("key-pass"))
		if err != nil {
			t.Fatal(err)
		}
		keyPath := filepath.Join(t.TempDir(), "id_ed25519")
		if err := os.WriteFile(keyPath, pem.EncodeToMemory(block), 0o600); err != nil {
			t.Fatal(err)
		}
		keyed := profile
		keyed.SSH.Auth = domain.SSHAuthKey
		keyed.SSH.KeyPath = keyPath

		err = connectThrough(t, keyed.WithoutOption(domain.SSHSecretOption))
		requireContains(t, errString(err), "passphrase")
		if err := connectThrough(t, keyed.WithOption(domain.SSHSecretOption, "key-pass")); err != nil {
			t.Fatalf("connect with a key: %v", err)
		}
	})
}

func (t *sshTunnels) count() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.clients)
}

func TestSSHTunnelClosesWhenIdle(t *testing.T) {
	env := startTestPostgres(t)
	t.Setenv("HOME", t.TempDir())
	previous := sshIdleTimeout
	sshIdleTimeout = 300 * time.Millisecond
	t.Cleanup(func() { sshIdleTimeout = previous })

	sshHost, sshPort, fingerprint := startSSHServer(t, nil)
	profile := env.Profile
	profile.SSH = domain.SSHTunnel{Enabled: true, Host: sshHost, Port: sshPort, User: "tunnel", Auth: domain.SSHAuthPassword, HostKey: fingerprint}
	profile = profile.WithOption(domain.SSHSecretOption, "ssh-pass")
	// Let tunnels from other tests close first.
	time.Sleep(2 * sshIdleTimeout)
	before := tunnels.count()

	cfg, err := buildConnConfig(profile, profile.Database)
	if err != nil {
		t.Fatal(err)
	}
	conn, err := pgx.ConnectConfig(context.Background(), cfg)
	if err != nil {
		t.Fatalf("connect through the tunnel: %v", err)
	}
	time.Sleep(3 * sshIdleTimeout)
	if got := tunnels.count(); got != before+1 {
		t.Fatalf("a tunnel in use must stay open: %d clients, expected %d", got, before+1)
	}
	var one int
	if err := conn.QueryRow(context.Background(), "select 1").Scan(&one); err != nil {
		t.Fatalf("query through the tunnel after a wait: %v", err)
	}

	_ = conn.Close(context.Background())
	deadline := time.Now().Add(5 * time.Second)
	for tunnels.count() != before {
		if time.Now().After(deadline) {
			t.Fatalf("the idle tunnel was not closed: %d clients, expected %d", tunnels.count(), before)
		}
		time.Sleep(50 * time.Millisecond)
	}

	// The next connection dials a new tunnel.
	if err := connectThrough(t, profile); err != nil {
		t.Fatalf("connect after the tunnel closed: %v", err)
	}
}
