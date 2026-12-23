package domain

// Environment tags a connection profile. Profiles without one are Dev.
type Environment string

const (
	EnvironmentDev     Environment = "dev"
	EnvironmentStaging Environment = "staging"
	EnvironmentProd    Environment = "prod"
)

// StatementKind is what a SQL statement does, as far as safety checks care.
type StatementKind string

const (
	StatementRead     StatementKind = "read"
	StatementSession  StatementKind = "session" // BEGIN, SET, COMMIT, ...
	StatementInsert   StatementKind = "insert"
	StatementUpdate   StatementKind = "update"
	StatementDelete   StatementKind = "delete"
	StatementMerge    StatementKind = "merge"
	StatementTruncate StatementKind = "truncate"
	StatementDrop     StatementKind = "drop"
	StatementAlter    StatementKind = "alter"
	StatementCreate   StatementKind = "create"
	StatementOther    StatementKind = "other" // COPY, CALL, DO, GRANT, VACUUM, unknown...
)

// IsDML reports whether a dry run can execute the statement and roll it back
// to count the rows it affects.
func (k StatementKind) IsDML() bool {
	switch k {
	case StatementInsert, StatementUpdate, StatementDelete, StatementMerge:
		return true
	}
	return false
}

// StatementCheck describes one statement of a script.
type StatementCheck struct {
	Index  int           `json:"index"`
	Text   string        `json:"text"`
	Kind   StatementKind `json:"kind"`
	Write  bool          `json:"write"`
	Risky  bool          `json:"risky"`
	Reason string        `json:"reason,omitempty"`
	DryRun *DryRunResult `json:"dryRun,omitempty"`
}

// DryRunResult is what a statement would do, measured by running it in a
// transaction that is always rolled back.
type DryRunResult struct {
	RowsAffected int64        `json:"rowsAffected"`
	Estimated    bool         `json:"estimated"` // planner estimate instead of an actual count
	Note         string       `json:"note,omitempty"`
	Preview      ResultSchema `json:"preview"`
	PreviewRows  [][]any      `json:"previewRows"`
	// For an UPDATE: each preview row's values before the change, matched by
	// the table's key; a nil row when its key changed too. Empty when the old
	// values can't be matched (no key, or not a plain UPDATE).
	PreviewBefore [][]any `json:"previewBefore,omitempty"`
	Error         string  `json:"error,omitempty"`
}

// RunCheck is the safety verdict for a RunQueryRequest, computed before it runs.
type RunCheck struct {
	Environment          Environment      `json:"environment"`
	ReadOnly             bool             `json:"readOnly"`
	BlockedByReadOnly    bool             `json:"blockedByReadOnly"`
	RequiresConfirmation bool             `json:"requiresConfirmation"`
	Statements           []StatementCheck `json:"statements"`
}
