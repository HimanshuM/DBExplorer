package domain

// Snippet is a saved query: a named, tagged piece of SQL kept apart from
// script files, for reuse in any tab.
type Snippet struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Tags        []string `json:"tags"`
	SQL         string   `json:"sql"`
	// Unix milliseconds.
	CreatedAt int64 `json:"createdAt"`
	UpdatedAt int64 `json:"updatedAt"`
}
