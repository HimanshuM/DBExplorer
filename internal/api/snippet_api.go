package api

import (
	"dbx/internal/domain"
	"dbx/internal/service"
)

// SnippetAPI exposes saved queries (snippets) to the frontend.
type SnippetAPI struct {
	store *service.SnippetStore
}

func NewSnippetAPI(store *service.SnippetStore) *SnippetAPI {
	return &SnippetAPI{store: store}
}

func (a *SnippetAPI) ListSnippets() []domain.Snippet {
	return a.store.List()
}

// SaveSnippet creates a snippet when its ID is empty, or replaces the one with that ID.
func (a *SnippetAPI) SaveSnippet(snippet domain.Snippet) (domain.Snippet, error) {
	return a.store.Save(snippet)
}

func (a *SnippetAPI) DeleteSnippet(id string) error {
	return a.store.Delete(id)
}
