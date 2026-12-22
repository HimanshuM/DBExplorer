package api

import (
	"dbx/internal/domain"
	"dbx/internal/service"
)

// HistoryAPI exposes the query history to the frontend.
type HistoryAPI struct {
	store *service.HistoryStore
}

func NewHistoryAPI(store *service.HistoryStore) *HistoryAPI {
	return &HistoryAPI{store: store}
}

func (a *HistoryAPI) AddHistory(entry domain.HistoryEntry) (domain.HistoryEntry, error) {
	return a.store.Add(entry)
}

func (a *HistoryAPI) ListHistory(query domain.HistoryQuery) []domain.HistoryEntry {
	return a.store.List(query)
}

func (a *HistoryAPI) DeleteHistory(id string) error {
	return a.store.Delete(id)
}

func (a *HistoryAPI) ClearHistory(profileID domain.ConnProfileID) error {
	return a.store.Clear(profileID)
}
