package domain

type CSVOptions struct {
	// One character; empty means detect it from the first line.
	Delimiter string `json:"delimiter"`
	HasHeader bool   `json:"hasHeader"`
	// An empty field becomes NULL; otherwise it is an empty string.
	EmptyAsNull bool `json:"emptyAsNull"`
}

// CSVPreview is the start of a CSV file, to map its columns before importing.
type CSVPreview struct {
	Path      string `json:"path"`
	Delimiter string `json:"delimiter"`
	// The header row, or "Column 1", "Column 2", … without one.
	Headers []string `json:"headers"`
	// The first data rows.
	Rows [][]string `json:"rows"`
	// Data rows in the whole file.
	RowCount int `json:"rowCount"`
}

// CSVColumnMapping loads a CSV column into a table column.
type CSVColumnMapping struct {
	CSVIndex int    `json:"csvIndex"`
	Column   string `json:"column"`
}

type ImportCSVRequest struct {
	ProfileID ConnProfileID      `json:"profileId"`
	Database  string             `json:"database"`
	Schema    string             `json:"schema"`
	Table     string             `json:"table"`
	Path      string             `json:"path"`
	Options   CSVOptions         `json:"options"`
	Mapping   []CSVColumnMapping `json:"mapping"`
	// Load the rows in a transaction that is rolled back: every type and
	// constraint is checked, and nothing is kept.
	DryRun bool `json:"dryRun"`
}

type ImportCSVResult struct {
	DryRun bool  `json:"dryRun"`
	Rows   int64 `json:"rows"`
	// Why the import failed; nothing was imported then.
	Error string `json:"error,omitempty"`
	// The file's line (counting the header) the error is about, when known.
	ErrorLine int   `json:"errorLine,omitempty"`
	ElapsedMs int64 `json:"elapsedMs"`
}
