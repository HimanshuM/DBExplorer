package domain

// HistoryEntry is one query run, as kept in the query history. It holds the
// SQL and what happened, never result data.
type HistoryEntry struct {
	ID          string        `json:"id"`
	ProfileID   ConnProfileID `json:"profileId"`
	ProfileName string        `json:"profileName"`
	Environment Environment   `json:"environment"`
	Database    string        `json:"database"`
	SQL         string        `json:"sql"`
	// Unix milliseconds.
	StartedAt  int64 `json:"startedAt"`
	DurationMs int64 `json:"durationMs"`
	// succeeded, failed or canceled.
	Status JobStatus `json:"status"`
	// Rows returned, or affected for a write; -1 when unknown.
	RowCount int64  `json:"rowCount"`
	Error    string `json:"error,omitempty"`
}

// HistoryQuery selects history entries, newest first.
type HistoryQuery struct {
	// Case-insensitive text to find in the SQL, connection or database name.
	Search string `json:"search"`
	// Only this connection's runs, when set.
	ProfileID ConnProfileID `json:"profileId"`
	// At most this many entries; 0 means the default.
	Limit int `json:"limit"`
}
