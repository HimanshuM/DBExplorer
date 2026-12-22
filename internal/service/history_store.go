package service

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"dbx/internal/domain"
)

const (
	// DefaultHistoryLimit is how many runs the history keeps.
	DefaultHistoryLimit = 5000
	defaultHistoryPage  = 200
	// The file is appended to, and rewritten to the newest entries once it
	// holds this many more than the limit, so trimming is rare.
	historyTrimSlack = 500
	// Larger SQL is cut, so one huge script can't bloat the file.
	maxHistorySQLBytes = 64 * 1024
)

// HistoryStore keeps the query history in a JSON Lines file, oldest first.
type HistoryStore struct {
	path    string
	limit   int
	mu      sync.Mutex
	entries []domain.HistoryEntry
	inFile  int
}

// NewHistoryStore loads the history at path. A missing file is an empty
// history; unreadable lines are skipped.
func NewHistoryStore(path string, limit int) (*HistoryStore, error) {
	if limit <= 0 {
		limit = DefaultHistoryLimit
	}
	store := &HistoryStore{path: path, limit: limit}
	file, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return store, nil
	}
	if err != nil {
		return nil, fmt.Errorf("open query history: %w", err)
	}
	defer file.Close()

	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*maxHistorySQLBytes)
	for scanner.Scan() {
		var entry domain.HistoryEntry
		if err := json.Unmarshal(scanner.Bytes(), &entry); err != nil || entry.ID == "" {
			continue
		}
		store.entries = append(store.entries, entry)
		store.inFile++
	}
	if err := scanner.Err(); err != nil {
		log.Printf("query history: stopped reading at a bad line: %v", err)
	}
	if len(store.entries) > limit {
		store.entries = store.entries[len(store.entries)-limit:]
	}
	return store, nil
}

// Add records a run and returns it with its ID set.
func (s *HistoryStore) Add(entry domain.HistoryEntry) (domain.HistoryEntry, error) {
	entry.ID = newHistoryID()
	if entry.StartedAt == 0 {
		entry.StartedAt = time.Now().UnixMilli()
	}
	if len(entry.SQL) > maxHistorySQLBytes {
		entry.SQL = truncateUTF8(entry.SQL, maxHistorySQLBytes)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.entries = append(s.entries, entry)
	if len(s.entries) > s.limit {
		s.entries = s.entries[len(s.entries)-s.limit:]
	}

	if s.inFile+1 > s.limit+historyTrimSlack {
		return entry, s.rewriteLocked()
	}
	if err := s.appendLocked(entry); err != nil {
		return entry, err
	}
	s.inFile++
	return entry, nil
}

// List returns matching entries, newest first.
func (s *HistoryStore) List(query domain.HistoryQuery) []domain.HistoryEntry {
	limit := query.Limit
	if limit <= 0 {
		limit = defaultHistoryPage
	}
	search := strings.ToLower(strings.TrimSpace(query.Search))

	s.mu.Lock()
	defer s.mu.Unlock()
	result := make([]domain.HistoryEntry, 0, min(limit, len(s.entries)))
	for i := len(s.entries) - 1; i >= 0 && len(result) < limit; i-- {
		entry := s.entries[i]
		if query.ProfileID != "" && entry.ProfileID != query.ProfileID {
			continue
		}
		if search != "" && !historyMatches(entry, search) {
			continue
		}
		result = append(result, entry)
	}
	return result
}

// Delete removes one entry; an unknown ID is not an error.
func (s *HistoryStore) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, entry := range s.entries {
		if entry.ID == id {
			s.entries = append(s.entries[:i], s.entries[i+1:]...)
			return s.rewriteLocked()
		}
	}
	return nil
}

// Clear removes every entry, or only one connection's when profileID is set.
func (s *HistoryStore) Clear(profileID domain.ConnProfileID) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	kept := s.entries[:0]
	for _, entry := range s.entries {
		if profileID != "" && entry.ProfileID != profileID {
			kept = append(kept, entry)
		}
	}
	s.entries = kept
	return s.rewriteLocked()
}

func historyMatches(entry domain.HistoryEntry, search string) bool {
	return strings.Contains(strings.ToLower(entry.SQL), search) ||
		strings.Contains(strings.ToLower(entry.ProfileName), search) ||
		strings.Contains(strings.ToLower(entry.Database), search)
}

func (s *HistoryStore) appendLocked(entry domain.HistoryEntry) error {
	line, err := json.Marshal(entry)
	if err != nil {
		return fmt.Errorf("encode history entry: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return fmt.Errorf("create history directory: %w", err)
	}
	file, err := os.OpenFile(s.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return fmt.Errorf("open query history: %w", err)
	}
	defer file.Close()
	if _, err := file.Write(append(line, '\n')); err != nil {
		return fmt.Errorf("write query history: %w", err)
	}
	return nil
}

// rewriteLocked replaces the file with the entries in memory, atomically.
func (s *HistoryStore) rewriteLocked() error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return fmt.Errorf("create history directory: %w", err)
	}
	tmp, err := os.CreateTemp(filepath.Dir(s.path), ".history-*.jsonl")
	if err != nil {
		return fmt.Errorf("rewrite query history: %w", err)
	}
	defer os.Remove(tmp.Name())

	writer := bufio.NewWriter(tmp)
	for _, entry := range s.entries {
		line, err := json.Marshal(entry)
		if err != nil {
			tmp.Close()
			return fmt.Errorf("encode history entry: %w", err)
		}
		writer.Write(line)
		writer.WriteByte('\n')
	}
	if err := writer.Flush(); err != nil {
		tmp.Close()
		return fmt.Errorf("rewrite query history: %w", err)
	}
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return fmt.Errorf("rewrite query history: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("rewrite query history: %w", err)
	}
	if err := os.Rename(tmp.Name(), s.path); err != nil {
		return fmt.Errorf("rewrite query history: %w", err)
	}
	s.inFile = len(s.entries)
	return nil
}

func newHistoryID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("h_%x_%s", time.Now().UnixMilli(), hex.EncodeToString(b[:]))
}

// truncateUTF8 cuts s to at most n bytes without splitting a character.
func truncateUTF8(s string, n int) string {
	if len(s) <= n {
		return s
	}
	cut := n
	for cut > 0 && (s[cut]&0xC0) == 0x80 {
		cut--
	}
	return s[:cut]
}
