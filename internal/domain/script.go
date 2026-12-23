package domain

type ScriptTabState struct {
	ID        string        `json:"id"`
	Title     string        `json:"title"`
	Path      string        `json:"path"`
	SQL       string        `json:"sql"`
	SavedSQL  string        `json:"savedSql"`
	ProfileID ConnProfileID `json:"profileId"`
	Database  string        `json:"database"`
	// The editor's cursor, selection and scroll position (Monaco's view state, as JSON).
	ViewState string `json:"viewState,omitempty"`
	// What the tab ran last, so it can be run again after a restart.
	LastRun *LastRunState `json:"lastRun,omitempty"`
}

type LastRunState struct {
	SQL      string `json:"sql"`
	Database string `json:"database"`
	// Unix milliseconds.
	At     int64  `json:"at"`
	Status string `json:"status"`
	// e.g. "20 rows", "UPDATE 3", or the error.
	Summary string `json:"summary"`
}

// WorkspaceObjectTab is an open table, view or other object tab.
type WorkspaceObjectTab struct {
	ProfileID  ConnProfileID      `json:"profileId"`
	Database   string             `json:"database"`
	Schema     string             `json:"schema"`
	Name       string             `json:"name"`
	Kind       ExplorerObjectKind `json:"kind"`
	Section    string             `json:"section"`
	DataFilter string             `json:"dataFilter,omitempty"`
}

// WorkspaceActivityTab is an open Activity tab.
type WorkspaceActivityTab struct {
	ProfileID ConnProfileID `json:"profileId"`
	Database  string        `json:"database"`
}

// WorkspaceSchemaDiffTab is a Schema diff tab's choice of databases; its
// result isn't kept.
type WorkspaceSchemaDiffTab struct {
	SourceProfileID ConnProfileID `json:"sourceProfileId"`
	SourceDatabase  string        `json:"sourceDatabase"`
	TargetProfileID ConnProfileID `json:"targetProfileId"`
	TargetDatabase  string        `json:"targetDatabase"`
}

type ScriptWorkspace struct {
	Tabs        []ScriptTabState `json:"tabs"`
	ActiveTabID string           `json:"activeTabId"`
	// Tabs other than scripts, and which tab of any kind was in front.
	ObjectTabs           []WorkspaceObjectTab     `json:"objectTabs,omitempty"`
	ActivityTabs         []WorkspaceActivityTab   `json:"activityTabs,omitempty"`
	SchemaDiffTabs       []WorkspaceSchemaDiffTab `json:"schemaDiffTabs,omitempty"`
	ActiveWorkspaceTabID string                   `json:"activeWorkspaceTabId,omitempty"`
}

type SaveScriptRequest struct {
	Path            string        `json:"path"`
	Title           string        `json:"title"`
	SQL             string        `json:"sql"`
	ProfileID       ConnProfileID `json:"profileId"`
	Database        string        `json:"database"`
	ChooseLocation  bool          `json:"chooseLocation"`
	DefaultFilename string        `json:"defaultFilename"`
}

type SaveScriptResponse struct {
	Path  string `json:"path"`
	Title string `json:"title"`
}
