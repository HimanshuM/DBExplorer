package service

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"dbx/internal/domain"
)

const snippetFileVersion = 1

// ErrSnippetNotFound is returned when saving a snippet whose ID is unknown.
var ErrSnippetNotFound = errors.New("snippet not found")

type snippetFile struct {
	Version  int              `json:"version"`
	Snippets []domain.Snippet `json:"snippets"`
}

// SnippetStore keeps saved queries in one JSON file.
type SnippetStore struct {
	path     string
	mu       sync.Mutex
	snippets []domain.Snippet
}

// NewSnippetStore loads the snippets at path. A missing file is an empty set.
func NewSnippetStore(path string) (*SnippetStore, error) {
	store := &SnippetStore{path: path}
	payload, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return store, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read snippets: %w", err)
	}
	var file snippetFile
	if err := json.Unmarshal(payload, &file); err != nil {
		return nil, fmt.Errorf("decode snippets: %w", err)
	}
	for _, snippet := range file.Snippets {
		if snippet.ID != "" {
			store.snippets = append(store.snippets, snippet)
		}
	}
	return store, nil
}

// List returns every snippet, by name (case-insensitive).
func (s *SnippetStore) List() []domain.Snippet {
	s.mu.Lock()
	defer s.mu.Unlock()
	result := slices.Clone(s.snippets)
	slices.SortStableFunc(result, func(a, b domain.Snippet) int {
		return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
	})
	return result
}

// Save creates a snippet (empty ID) or replaces an existing one, and returns
// it as stored: name and tags tidied, timestamps set.
func (s *SnippetStore) Save(snippet domain.Snippet) (domain.Snippet, error) {
	snippet.Name = strings.TrimSpace(snippet.Name)
	snippet.Description = strings.TrimSpace(snippet.Description)
	snippet.Tags = normalizeTags(snippet.Tags)
	if snippet.Name == "" {
		return domain.Snippet{}, errors.New("a snippet needs a name")
	}
	if strings.TrimSpace(snippet.SQL) == "" {
		return domain.Snippet{}, errors.New("a snippet needs some SQL")
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UnixMilli()
	next := slices.Clone(s.snippets)
	if snippet.ID == "" {
		snippet.ID = newSnippetID()
		snippet.CreatedAt = now
		snippet.UpdatedAt = now
		next = append(next, snippet)
	} else {
		index := slices.IndexFunc(next, func(existing domain.Snippet) bool { return existing.ID == snippet.ID })
		if index < 0 {
			return domain.Snippet{}, ErrSnippetNotFound
		}
		snippet.CreatedAt = next[index].CreatedAt
		snippet.UpdatedAt = now
		next[index] = snippet
	}
	if err := s.writeLocked(next); err != nil {
		return domain.Snippet{}, err
	}
	s.snippets = next
	return snippet, nil
}

// Delete removes a snippet; an unknown ID is not an error.
func (s *SnippetStore) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := slices.DeleteFunc(slices.Clone(s.snippets), func(snippet domain.Snippet) bool { return snippet.ID == id })
	if len(next) == len(s.snippets) {
		return nil
	}
	if err := s.writeLocked(next); err != nil {
		return err
	}
	s.snippets = next
	return nil
}

// normalizeTags trims tags and drops empty ones and repeats (ignoring case),
// keeping the first spelling and the order given.
func normalizeTags(tags []string) []string {
	result := []string{}
	seen := map[string]bool{}
	for _, tag := range tags {
		tag = strings.TrimSpace(tag)
		key := strings.ToLower(tag)
		if tag == "" || seen[key] {
			continue
		}
		seen[key] = true
		result = append(result, tag)
	}
	return result
}

// writeLocked replaces the file atomically.
func (s *SnippetStore) writeLocked(snippets []domain.Snippet) error {
	payload, err := json.MarshalIndent(snippetFile{Version: snippetFileVersion, Snippets: snippets}, "", "  ")
	if err != nil {
		return fmt.Errorf("encode snippets: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return fmt.Errorf("create snippets directory: %w", err)
	}
	tmpPath := s.path + ".tmp"
	if err := os.WriteFile(tmpPath, payload, 0o600); err != nil {
		return fmt.Errorf("write snippets: %w", err)
	}
	if err := os.Rename(tmpPath, s.path); err != nil {
		os.Remove(tmpPath)
		return fmt.Errorf("save snippets: %w", err)
	}
	return nil
}

func newSnippetID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("s_%x_%s", time.Now().UnixMilli(), hex.EncodeToString(b[:]))
}
