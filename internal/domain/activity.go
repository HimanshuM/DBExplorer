package domain

// ActivitySnapshot is what the server is doing right now: its sessions (from
// pg_stat_activity) and their locks (from pg_locks).
type ActivitySnapshot struct {
	// The server's clock when the snapshot was taken, in Unix milliseconds:
	// durations are measured against it, not the local clock.
	ServerNow int64             `json:"serverNow"`
	Sessions  []ActivitySession `json:"sessions"`
	Locks     []ActivityLock    `json:"locks"`
}

type ActivitySession struct {
	PID         int    `json:"pid"`
	User        string `json:"user"`
	Database    string `json:"database"`
	Application string `json:"application"`
	Client      string `json:"client"`
	// e.g. "client backend", "autovacuum worker".
	BackendType string `json:"backendType"`
	// active, idle, idle in transaction, … (empty for background workers).
	State         string `json:"state"`
	WaitEventType string `json:"waitEventType"`
	WaitEvent     string `json:"waitEvent"`
	Query         string `json:"query"`
	// Unix milliseconds; 0 when not set.
	BackendStart int64 `json:"backendStart"`
	XactStart    int64 `json:"xactStart"`
	QueryStart   int64 `json:"queryStart"`
	StateChange  int64 `json:"stateChange"`
	// Sessions this one waits for (pg_blocking_pids).
	BlockedBy []int `json:"blockedBy"`
	// The session that took the snapshot.
	Own bool `json:"own"`
}

type ActivityLock struct {
	PID      int    `json:"pid"`
	LockType string `json:"lockType"`
	Mode     string `json:"mode"`
	Granted  bool   `json:"granted"`
	// The locked relation's name, or its OID when its database could not
	// be asked.
	Relation string `json:"relation"`
	Database string `json:"database"`
	// The transaction ID or virtual transaction ID, for those lock types.
	Transaction string `json:"transaction"`
	User        string `json:"user"`
	Query       string `json:"query"`
	// For a lock not granted: the sessions it waits for.
	BlockedBy []int `json:"blockedBy"`
}
