package domain

// SchemaSnapshot is the structure of a database's user schemas, as read from
// its catalog with search_path set to pg_catalog, so every name in a
// definition is schema-qualified and two snapshots compare as text.
type SchemaSnapshot struct {
	ServerVersion string              `json:"serverVersion"`
	Schemas       []SnapshotSchema    `json:"schemas"`
	Enums         []SnapshotEnum      `json:"enums"`
	Domains       []SnapshotDomain    `json:"domains"`
	Composites    []SnapshotComposite `json:"composites"`
	Sequences     []SnapshotSequence  `json:"sequences"`
	Functions     []SnapshotFunction  `json:"functions"`
	Tables        []SnapshotTable     `json:"tables"`
	Views         []SnapshotView      `json:"views"`
	// The server's roles: a grant to one the target lacks would fail.
	Roles []string `json:"roles"`
}

type SnapshotSchema struct {
	Name    string          `json:"name"`
	Comment string          `json:"comment"`
	Grants  []SnapshotGrant `json:"grants"`
}

// SnapshotGrant is one privilege an object's owner granted (the owner's
// own are left out: owners usually differ between environments). The
// grantee "PUBLIC" is everyone.
type SnapshotGrant struct {
	Grantee   string `json:"grantee"`
	Privilege string `json:"privilege"`
	Grantable bool   `json:"grantable"`
}

type SnapshotEnum struct {
	Schema  string          `json:"schema"`
	Name    string          `json:"name"`
	Labels  []string        `json:"labels"`
	Comment string          `json:"comment"`
	Grants  []SnapshotGrant `json:"grants"`
}

type SnapshotDomain struct {
	Schema    string `json:"schema"`
	Name      string `json:"name"`
	BaseType  string `json:"baseType"`
	Collation string `json:"collation"`
	Default   string `json:"default"`
	NotNull   bool   `json:"notNull"`
	// Its CHECK constraints.
	Constraints []SnapshotConstraint `json:"constraints"`
	Comment     string               `json:"comment"`
	Grants      []SnapshotGrant      `json:"grants"`
}

// SnapshotComposite is a composite type (CREATE TYPE ... AS (...)); its
// attributes use SnapshotColumn's name, type and collation.
type SnapshotComposite struct {
	Schema     string           `json:"schema"`
	Name       string           `json:"name"`
	Attributes []SnapshotColumn `json:"attributes"`
	Comment    string           `json:"comment"`
	Grants     []SnapshotGrant  `json:"grants"`
}

type SnapshotFunction struct {
	Schema string `json:"schema"`
	Name   string `json:"name"`
	// f function, p procedure, w window function.
	Kind string `json:"kind"`
	// The input argument types, e.g. "integer, text": with the name, what
	// tells functions apart.
	Signature string `json:"signature"`
	// The arguments as DROP, GRANT and COMMENT name them, e.g. "a integer".
	Arguments string `json:"arguments"`
	Result    string `json:"result"`
	// pg_get_functiondef: a whole CREATE OR REPLACE statement, without ";".
	Definition string          `json:"definition"`
	Comment    string          `json:"comment"`
	Grants     []SnapshotGrant `json:"grants"`
}

type SnapshotTrigger struct {
	Name       string `json:"name"`
	Definition string `json:"definition"`
	// O enabled, D disabled, R enabled on replicas only, A always.
	Enabled string `json:"enabled"`
	Comment string `json:"comment"`
}

type SnapshotSequence struct {
	Schema    string `json:"schema"`
	Name      string `json:"name"`
	DataType  string `json:"dataType"`
	Start     int64  `json:"start"`
	Increment int64  `json:"increment"`
	Min       int64  `json:"min"`
	Max       int64  `json:"max"`
	Cache     int64  `json:"cache"`
	Cycle     bool   `json:"cycle"`
	// The column that owns it (OWNED BY), as "table.column" in its schema, or "".
	OwnedByTable  string          `json:"ownedByTable"`
	OwnedByColumn string          `json:"ownedByColumn"`
	Comment       string          `json:"comment"`
	Grants        []SnapshotGrant `json:"grants"`
}

type SnapshotTable struct {
	Schema string `json:"schema"`
	Name   string `json:"name"`
	// PARTITION BY ... of a partitioned table, e.g. "RANGE (at)".
	PartitionKey string `json:"partitionKey"`
	// For a partition: its parent (schema-qualified, quoted) and bound.
	PartitionOf    string               `json:"partitionOf"`
	PartitionBound string               `json:"partitionBound"`
	Columns        []SnapshotColumn     `json:"columns"`
	Constraints    []SnapshotConstraint `json:"constraints"`
	Indexes        []SnapshotIndex      `json:"indexes"`
	Triggers       []SnapshotTrigger    `json:"triggers"`
	Comment        string               `json:"comment"`
	Grants         []SnapshotGrant      `json:"grants"`
}

type SnapshotColumn struct {
	Name    string `json:"name"`
	Type    string `json:"type"`
	NotNull bool   `json:"notNull"`
	// The default expression, or for a generated column its expression.
	Default string `json:"default"`
	// "a" (ALWAYS) or "d" (BY DEFAULT) for an identity column.
	Identity  string `json:"identity"`
	Generated bool   `json:"generated"`
	Collation string `json:"collation"`
	Comment   string `json:"comment"`
}

type SnapshotConstraint struct {
	Name string `json:"name"`
	// p primary key, u unique, c check, f foreign key, x exclusion.
	Type       string `json:"type"`
	Definition string `json:"definition"`
	Comment    string `json:"comment"`
}

type SnapshotIndex struct {
	Name       string `json:"name"`
	Definition string `json:"definition"`
	Comment    string `json:"comment"`
}

type SnapshotView struct {
	Schema       string `json:"schema"`
	Name         string `json:"name"`
	Materialized bool   `json:"materialized"`
	Definition   string `json:"definition"`
	// Indexes of a materialized view.
	Indexes []SnapshotIndex `json:"indexes"`
	// The tables and views it reads directly.
	Reads   []SnapshotRef   `json:"reads"`
	Comment string          `json:"comment"`
	Grants  []SnapshotGrant `json:"grants"`
}

type SnapshotRef struct {
	Schema string `json:"schema"`
	Name   string `json:"name"`
	// The columns it uses; empty when it uses the whole row.
	Columns []string `json:"columns"`
}

// SchemaDiffRequest compares two databases: the script makes the target's
// schema match the source's.
type SchemaDiffRequest struct {
	SourceProfileID ConnProfileID `json:"sourceProfileId"`
	SourceDatabase  string        `json:"sourceDatabase"`
	TargetProfileID ConnProfileID `json:"targetProfileId"`
	TargetDatabase  string        `json:"targetDatabase"`
}

// SchemaDifferenceKind is a difference seen from the target.
type SchemaDifferenceKind string

const (
	DifferenceMissing SchemaDifferenceKind = "missing" // only in the source
	DifferenceExtra   SchemaDifferenceKind = "extra"   // only in the target
	DifferenceChanged SchemaDifferenceKind = "changed"
	// Only in each side under another name, with the same definition: most
	// likely renamed (Name is the source's, OldName the target's).
	DifferenceRenamed SchemaDifferenceKind = "renamed"
)

type SchemaDifference struct {
	Kind SchemaDifferenceKind `json:"kind"`
	// schema, enum, domain, type, sequence, function, procedure, table,
	// column, constraint, index, trigger, view.
	ObjectType string `json:"objectType"`
	Schema     string `json:"schema"`
	// The table a column, constraint, index or trigger belongs to.
	Table string `json:"table"`
	Name  string `json:"name"`
	// For a rename: the name on the target.
	OldName string `json:"oldName,omitempty"`
	// What differs, e.g. "type integer → bigint"; empty for missing/extra.
	Details []string `json:"details"`
	// The object as defined on each side, when it has a definition.
	Source string `json:"source"`
	Target string `json:"target"`
}

// MigrationStatement is one statement of the script, for one difference.
type MigrationStatement struct {
	SQL string `json:"sql"`
	// It loses data (drops a table, column, ...): left out of the script
	// unless the user asks for it.
	Destructive bool `json:"destructive"`
	// It can't be done for certain as generated, e.g. a column type change
	// that may not convert every value: the script says to review it.
	Review     string `json:"review"`
	Difference int    `json:"difference"`
}

type SchemaDiffResult struct {
	Differences []SchemaDifference   `json:"differences"`
	Statements  []MigrationStatement `json:"statements"`
	// Server versions, when they differ: definitions may then differ in
	// form only.
	SourceVersion string `json:"sourceVersion"`
	TargetVersion string `json:"targetVersion"`
	// Object types the comparison doesn't cover yet.
	NotCompared []string `json:"notCompared"`
}
