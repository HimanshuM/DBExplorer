// Package schemadiff compares two schema snapshots and writes the statements
// that make the target's schema match the source's.
//
// The statements come in an order that respects dependencies: renames
// first; then foreign keys, views and triggers that are in the way are
// dropped; then schemas, types, sequences, functions, tables and columns are
// created or changed; then constraints, indexes, foreign keys, triggers,
// views, privileges and comments; and the statements that lose data (drops
// of tables, columns, sequences, types and schemas) come last.
package schemadiff

import (
	"cmp"
	"fmt"
	"slices"
	"strings"

	"dbx/internal/domain"
)

// Phases order the script; see the package comment.
const (
	phaseFunctionBodies = 1
	phaseRename         = 5
	phaseDropForeignKey = 10
	phaseDropView       = 11
	phaseDropTrigger    = 12
	phaseCreateSchema   = 20
	phaseType           = 21 // enums, then domains, then composite types (order)
	phaseSequence       = 22
	phaseFunction       = 23
	phaseCreateTable    = 30
	phaseCreatePart     = 31
	phaseAlterColumn    = 32 // before new columns: a new generated column may read a changed one
	phaseAddColumn      = 33
	phaseLateFunction   = 34 // functions that take or return a table's row type
	phaseDropConstraint = 40
	phaseDropIndex      = 41
	phaseDropColumn     = 42
	phaseAddConstraint  = 50
	phaseCreateIndex    = 51
	phaseAddForeignKey  = 52
	phaseOwnedBy        = 53
	phaseAddTrigger     = 54
	phaseTriggerState   = 55
	phaseView           = 60
	phaseViewIndex      = 61
	phaseGrant          = 65 // revokes, then grants (order)
	phaseComment        = 66
	phaseDropTable      = 70
	phaseDropFunction   = 71
	phaseDropSequence   = 72
	phaseDropType       = 73
	phaseDropSchema     = 74
)

// NotCompared lists what the comparison leaves out, for the UI to say so.
var NotCompared = []string{
	"owners", "column privileges", "aggregates", "row-level security policies", "rules",
	"extensions", "foreign tables", "event triggers", "operators, casts and collations",
}

type statement struct {
	phase, order, seq int
	domain.MigrationStatement
}

type builder struct {
	differences []domain.SchemaDifference
	statements  []statement
	current     int
	// Columns (by table, by tableKey) that change type or go, with the
	// difference each is for: a view that reads one blocks that, so it is
	// dropped first and created again.
	altered map[string]map[string]int
	// The target server's roles (nil when unknown): a grant to another fails.
	targetRoles map[string]bool
	// The source's tables, qualified, for functionPhase.
	sourceTables []string
	// Whether "SET LOCAL check_function_bodies" was added.
	functionBodies bool
}

// Compare returns the differences between the snapshots, seen from the
// target, and the statements that make the target match the source.
func Compare(source, target domain.SchemaSnapshot) domain.SchemaDiffResult {
	b := &builder{altered: map[string]map[string]int{}}
	if len(target.Roles) > 0 {
		b.targetRoles = map[string]bool{}
		for _, role := range target.Roles {
			b.targetRoles[role] = true
		}
	}
	for _, table := range source.Tables {
		b.sourceTables = append(b.sourceTables, qualified(table.Schema, table.Name))
	}
	// Objects renamed on one side are paired up first, under the source's names.
	target = b.renames(source, target)
	b.schemas(source.Schemas, target.Schemas)
	b.enums(source.Enums, target.Enums)
	b.domains(source.Domains, target.Domains)
	b.composites(source.Composites, target.Composites)
	b.sequences(source.Sequences, target.Sequences)
	b.functions(source.Functions, target.Functions)
	b.tables(source.Tables, target.Tables)
	b.views(source.Views, target.Views)

	slices.SortStableFunc(b.statements, func(a, c statement) int {
		return cmp.Or(cmp.Compare(a.phase, c.phase), cmp.Compare(a.order, c.order), cmp.Compare(a.seq, c.seq))
	})
	result := domain.SchemaDiffResult{
		Differences: b.differences,
		Statements:  make([]domain.MigrationStatement, 0, len(b.statements)),
		NotCompared: NotCompared,
	}
	if result.Differences == nil {
		result.Differences = []domain.SchemaDifference{}
	}
	for _, s := range b.statements {
		result.Statements = append(result.Statements, s.MigrationStatement)
	}
	if source.ServerVersion != target.ServerVersion {
		result.SourceVersion, result.TargetVersion = source.ServerVersion, target.ServerVersion
	}
	return result
}

func (b *builder) diff(d domain.SchemaDifference) {
	if d.Details == nil {
		d.Details = []string{}
	}
	b.differences = append(b.differences, d)
	b.current = len(b.differences) - 1
}

// add records a statement for the current difference.
func (b *builder) add(phase int, sql string) *statement {
	b.statements = append(b.statements, statement{
		phase: phase, seq: len(b.statements),
		MigrationStatement: domain.MigrationStatement{SQL: sql, Difference: b.current},
	})
	return &b.statements[len(b.statements)-1]
}

func (b *builder) destructive(phase int, sql string) {
	b.add(phase, sql).Destructive = true
}

func (b *builder) review(phase int, sql, note string) {
	b.add(phase, sql).Review = note
}

// match pairs up items of both sides by key: in source order, then the
// target's extras.
func match[T any](source, target []T, key func(T) string, both func(s, t T), onlySource, onlyTarget func(T)) {
	targetByKey := make(map[string]T, len(target))
	for _, item := range target {
		targetByKey[key(item)] = item
	}
	seen := make(map[string]bool, len(source))
	for _, item := range source {
		k := key(item)
		seen[k] = true
		if other, ok := targetByKey[k]; ok {
			both(item, other)
		} else {
			onlySource(item)
		}
	}
	for _, item := range target {
		if !seen[key(item)] {
			onlyTarget(item)
		}
	}
}

func (b *builder) schemas(source, target []domain.SnapshotSchema) {
	match(source, target, func(s domain.SnapshotSchema) string { return s.Name },
		func(s, t domain.SnapshotSchema) {
			on := "SCHEMA " + quoteIdent(s.Name)
			b.commentAndGrants(domain.SchemaDifference{ObjectType: "schema", Schema: s.Name, Name: s.Name}, on, on, s.Comment, t.Comment, s.Grants, t.Grants)
		},
		func(schema domain.SnapshotSchema) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceMissing, ObjectType: "schema", Schema: schema.Name, Name: schema.Name})
			b.add(phaseCreateSchema, fmt.Sprintf("CREATE SCHEMA %s;", quoteIdent(schema.Name)))
			on := "SCHEMA " + quoteIdent(schema.Name)
			b.newGrants(on, schema.Grants)
			b.newComment(on, schema.Comment)
		},
		func(schema domain.SnapshotSchema) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceExtra, ObjectType: "schema", Schema: schema.Name, Name: schema.Name})
			b.destructive(phaseDropSchema, fmt.Sprintf("DROP SCHEMA %s;", quoteIdent(schema.Name)))
		})
}

func enumKey(e domain.SnapshotEnum) string { return e.Schema + "\x00" + e.Name }

func enumLabels(labels []string) string {
	quoted := make([]string, len(labels))
	for i, label := range labels {
		quoted[i] = quoteLiteral(label)
	}
	return strings.Join(quoted, ", ")
}

func (b *builder) enums(source, target []domain.SnapshotEnum) {
	match(source, target, enumKey,
		func(s, t domain.SnapshotEnum) {
			name := qualified(s.Schema, s.Name)
			b.commentAndGrants(domain.SchemaDifference{ObjectType: "enum", Schema: s.Schema, Name: s.Name}, "TYPE "+name, "TYPE "+name, s.Comment, t.Comment, s.Grants, t.Grants)
			if slices.Equal(s.Labels, t.Labels) {
				return
			}
			b.diff(domain.SchemaDifference{
				Kind: domain.DifferenceChanged, ObjectType: "enum", Schema: s.Schema, Name: s.Name,
				Details: []string{"values differ"}, Source: enumLabels(s.Labels), Target: enumLabels(t.Labels),
			})
			// Values can only be added in place: when the target's are the
			// source's in the same order, add the rest where they belong.
			if !isSubsequence(t.Labels, s.Labels) {
				b.review(phaseType, fmt.Sprintf("-- ALTER TYPE %s: values were removed or reordered, which Postgres can't do in place.", name),
					"Recreate the type (and the columns that use it) by hand.")
				return
			}
			have := map[string]bool{}
			for _, label := range t.Labels {
				have[label] = true
			}
			for i, label := range s.Labels {
				if have[label] {
					continue
				}
				position := ""
				if i > 0 {
					position = " AFTER " + quoteLiteral(s.Labels[i-1])
				} else if len(t.Labels) > 0 {
					position = " BEFORE " + quoteLiteral(t.Labels[0])
				}
				b.add(phaseType, fmt.Sprintf("ALTER TYPE %s ADD VALUE %s%s;", name, quoteLiteral(label), position))
			}
		},
		func(e domain.SnapshotEnum) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceMissing, ObjectType: "enum", Schema: e.Schema, Name: e.Name, Source: enumLabels(e.Labels)})
			b.add(phaseType, fmt.Sprintf("CREATE TYPE %s AS ENUM (%s);", qualified(e.Schema, e.Name), enumLabels(e.Labels)))
			on := "TYPE " + qualified(e.Schema, e.Name)
			b.newGrants(on, e.Grants)
			b.newComment(on, e.Comment)
		},
		func(e domain.SnapshotEnum) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceExtra, ObjectType: "enum", Schema: e.Schema, Name: e.Name, Target: enumLabels(e.Labels)})
			statement := b.add(phaseDropType, fmt.Sprintf("DROP TYPE %s;", qualified(e.Schema, e.Name)))
			statement.order, statement.Destructive = 2, true
		})
}

// isSubsequence reports whether every item of part is in whole, in order.
func isSubsequence(part, whole []string) bool {
	i := 0
	for _, item := range whole {
		if i < len(part) && part[i] == item {
			i++
		}
	}
	return i == len(part)
}

func sequenceKey(s domain.SnapshotSequence) string { return s.Schema + "\x00" + s.Name }

func sequenceOptions(s domain.SnapshotSequence) string {
	cycle := "NO CYCLE"
	if s.Cycle {
		cycle = "CYCLE"
	}
	return fmt.Sprintf("AS %s INCREMENT BY %d MINVALUE %d MAXVALUE %d START WITH %d CACHE %d %s",
		s.DataType, s.Increment, s.Min, s.Max, s.Start, s.Cache, cycle)
}

func sequenceOwner(s domain.SnapshotSequence) string {
	if s.OwnedByTable == "" {
		return "NONE"
	}
	return qualified(s.Schema, s.OwnedByTable) + "." + quoteIdent(s.OwnedByColumn)
}

func (b *builder) sequences(source, target []domain.SnapshotSequence) {
	match(source, target, sequenceKey,
		func(s, t domain.SnapshotSequence) {
			var details, options []string
			check := func(what string, differs bool, from, to any, option string) {
				if differs {
					details = append(details, fmt.Sprintf("%s: %v → %v", what, to, from))
					options = append(options, option)
				}
			}
			check("type", s.DataType != t.DataType, s.DataType, t.DataType, "AS "+s.DataType)
			check("increment", s.Increment != t.Increment, s.Increment, t.Increment, fmt.Sprintf("INCREMENT BY %d", s.Increment))
			check("minimum", s.Min != t.Min, s.Min, t.Min, fmt.Sprintf("MINVALUE %d", s.Min))
			check("maximum", s.Max != t.Max, s.Max, t.Max, fmt.Sprintf("MAXVALUE %d", s.Max))
			check("start", s.Start != t.Start, s.Start, t.Start, fmt.Sprintf("START WITH %d", s.Start))
			check("cache", s.Cache != t.Cache, s.Cache, t.Cache, fmt.Sprintf("CACHE %d", s.Cache))
			check("cycle", s.Cycle != t.Cycle, s.Cycle, t.Cycle, map[bool]string{true: "CYCLE", false: "NO CYCLE"}[s.Cycle])
			ownerChanged := sequenceOwner(s) != sequenceOwner(t)
			if ownerChanged {
				details = append(details, fmt.Sprintf("owned by: %s → %s", sequenceOwner(t), sequenceOwner(s)))
			}
			name := qualified(s.Schema, s.Name)
			on := "SEQUENCE " + name
			b.commentAndGrants(domain.SchemaDifference{ObjectType: "sequence", Schema: s.Schema, Name: s.Name}, on, on, s.Comment, t.Comment, s.Grants, t.Grants)
			if len(details) == 0 {
				return
			}
			b.diff(domain.SchemaDifference{
				Kind: domain.DifferenceChanged, ObjectType: "sequence", Schema: s.Schema, Name: s.Name,
				Details: details, Source: sequenceOptions(s), Target: sequenceOptions(t),
			})
			if len(options) > 0 {
				b.add(phaseSequence, fmt.Sprintf("ALTER SEQUENCE %s %s;", name, strings.Join(options, " ")))
			}
			if ownerChanged {
				b.add(phaseOwnedBy, fmt.Sprintf("ALTER SEQUENCE %s OWNED BY %s;", name, sequenceOwner(s)))
			}
		},
		func(s domain.SnapshotSequence) {
			name := qualified(s.Schema, s.Name)
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceMissing, ObjectType: "sequence", Schema: s.Schema, Name: s.Name, Source: sequenceOptions(s)})
			b.add(phaseSequence, fmt.Sprintf("CREATE SEQUENCE %s %s;", name, sequenceOptions(s)))
			b.newGrants("SEQUENCE "+name, s.Grants)
			b.newComment("SEQUENCE "+name, s.Comment)
			if s.OwnedByTable != "" {
				b.add(phaseOwnedBy, fmt.Sprintf("ALTER SEQUENCE %s OWNED BY %s;", name, sequenceOwner(s)))
			}
		},
		func(s domain.SnapshotSequence) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceExtra, ObjectType: "sequence", Schema: s.Schema, Name: s.Name, Target: sequenceOptions(s)})
			// IF EXISTS: dropping the table that owns it drops it too.
			b.destructive(phaseDropSequence, fmt.Sprintf("DROP SEQUENCE IF EXISTS %s;", qualified(s.Schema, s.Name)))
		})
}

func tableKey(t domain.SnapshotTable) string { return t.Schema + "\x00" + t.Name }

func columnDefinition(c domain.SnapshotColumn) string {
	parts := []string{quoteIdent(c.Name), c.Type}
	if c.Collation != "" {
		parts = append(parts, "COLLATE "+quoteIdent(c.Collation))
	}
	switch {
	case c.Generated:
		parts = append(parts, fmt.Sprintf("GENERATED ALWAYS AS (%s) STORED", c.Default))
	case c.Identity != "":
		parts = append(parts, "GENERATED "+identityKind(c.Identity)+" AS IDENTITY")
	case c.Default != "":
		parts = append(parts, "DEFAULT "+c.Default)
	}
	if c.NotNull && c.Identity == "" {
		parts = append(parts, "NOT NULL")
	}
	return strings.Join(parts, " ")
}

func identityKind(identity string) string {
	if identity == "a" {
		return "ALWAYS"
	}
	return "BY DEFAULT"
}

func createTable(t domain.SnapshotTable) string {
	name := qualified(t.Schema, t.Name)
	if t.PartitionOf != "" {
		sql := fmt.Sprintf("CREATE TABLE %s PARTITION OF %s %s", name, t.PartitionOf, t.PartitionBound)
		if t.PartitionKey != "" {
			sql += " PARTITION BY " + t.PartitionKey
		}
		return sql + ";"
	}
	columns := make([]string, len(t.Columns))
	for i, column := range t.Columns {
		columns[i] = "  " + columnDefinition(column)
	}
	sql := fmt.Sprintf("CREATE TABLE %s (\n%s\n)", name, strings.Join(columns, ",\n"))
	if t.PartitionKey != "" {
		sql += " PARTITION BY " + t.PartitionKey
	}
	return sql + ";"
}

// partitionDepth is how many parents a table has in the snapshot, so parents
// are created before (and dropped after) their partitions.
func partitionDepth(tables []domain.SnapshotTable, table domain.SnapshotTable) int {
	byName := make(map[string]domain.SnapshotTable, len(tables))
	for _, t := range tables {
		byName[qualified(t.Schema, t.Name)] = t
	}
	depth := 0
	for current := table; current.PartitionOf != "" && depth < 32; depth++ {
		parent, ok := byName[current.PartitionOf]
		if !ok {
			return depth + 1
		}
		current = parent
	}
	return depth
}

func (b *builder) tables(source, target []domain.SnapshotTable) {
	extra := map[string]bool{}
	match(source, target, tableKey, func(s, t domain.SnapshotTable) {}, func(domain.SnapshotTable) {},
		func(t domain.SnapshotTable) { extra[qualified(t.Schema, t.Name)] = true })

	match(source, target, tableKey,
		b.changedTable,
		func(t domain.SnapshotTable) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceMissing, ObjectType: "table", Schema: t.Schema, Name: t.Name, Source: createTable(t)})
			if t.PartitionOf != "" {
				b.add(phaseCreatePart, createTable(t)).order = partitionDepth(source, t)
			} else {
				b.add(phaseCreateTable, createTable(t))
			}
			for _, constraint := range t.Constraints {
				b.addConstraint(t, constraint)
			}
			for _, index := range t.Indexes {
				b.add(phaseCreateIndex, createIndex(index.Definition))
				b.newComment(indexOn(t.Schema, index), index.Comment)
			}
			for _, trigger := range t.Triggers {
				b.createTrigger(t, trigger)
			}
			name := qualified(t.Schema, t.Name)
			b.newGrants("TABLE "+name, t.Grants)
			b.newComment("TABLE "+name, t.Comment)
			for _, column := range t.Columns {
				b.newComment(columnOn(t, column), column.Comment)
			}
		},
		func(t domain.SnapshotTable) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceExtra, ObjectType: "table", Schema: t.Schema, Name: t.Name, Target: createTable(t)})
			if extra[t.PartitionOf] {
				b.add(phaseDropTable, fmt.Sprintf("-- %s is dropped with %s.", qualified(t.Schema, t.Name), t.PartitionOf)).Destructive = true
				return
			}
			b.destructive(phaseDropTable, fmt.Sprintf("DROP TABLE %s;", qualified(t.Schema, t.Name)))
		})
}

func columnOn(t domain.SnapshotTable, c domain.SnapshotColumn) string {
	return "COLUMN " + qualified(t.Schema, t.Name) + "." + quoteIdent(c.Name)
}

func constraintOn(t domain.SnapshotTable, c domain.SnapshotConstraint) string {
	return fmt.Sprintf("CONSTRAINT %s ON %s", quoteIdent(c.Name), qualified(t.Schema, t.Name))
}

func indexOn(schema string, i domain.SnapshotIndex) string {
	return "INDEX " + qualified(schema, i.Name)
}

// addConstraint adds a constraint, with its comment.
func (b *builder) addConstraint(t domain.SnapshotTable, c domain.SnapshotConstraint) {
	phase := phaseAddConstraint
	if c.Type == "f" {
		phase = phaseAddForeignKey
	}
	b.add(phase, fmt.Sprintf("ALTER TABLE %s ADD CONSTRAINT %s %s;", qualified(t.Schema, t.Name), quoteIdent(c.Name), c.Definition))
	b.newComment(constraintOn(t, c), c.Comment)
}

func (b *builder) dropConstraint(t domain.SnapshotTable, c domain.SnapshotConstraint) {
	phase := phaseDropConstraint
	if c.Type == "f" {
		phase = phaseDropForeignKey
	}
	b.add(phase, fmt.Sprintf("ALTER TABLE %s DROP CONSTRAINT %s;", qualified(t.Schema, t.Name), quoteIdent(c.Name)))
}

func (b *builder) changedTable(s, t domain.SnapshotTable) {
	name := qualified(s.Schema, s.Name)
	if s.PartitionKey != t.PartitionKey || s.PartitionOf != t.PartitionOf || s.PartitionBound != t.PartitionBound {
		b.diff(domain.SchemaDifference{
			Kind: domain.DifferenceChanged, ObjectType: "table", Schema: s.Schema, Name: s.Name,
			Details: []string{"partitioning differs"}, Source: createTable(s), Target: createTable(t),
		})
		b.review(phaseAlterColumn, fmt.Sprintf("-- %s: its partitioning differs, which can't be changed in place.", name),
			"Recreate the table, or detach and attach the partition, by hand.")
	}

	b.commentAndGrants(domain.SchemaDifference{ObjectType: "table", Schema: s.Schema, Name: s.Name}, "TABLE "+name, "TABLE "+name, s.Comment, t.Comment, s.Grants, t.Grants)
	match(s.Columns, t.Columns, func(c domain.SnapshotColumn) string { return c.Name },
		func(sc, tc domain.SnapshotColumn) {
			if b.changedColumn(s, sc, tc) {
				b.newComment(columnOn(s, sc), sc.Comment) // added again: the comment went with it
				return
			}
			b.commentDifference(domain.SchemaDifference{ObjectType: "column", Schema: s.Schema, Table: s.Name, Name: sc.Name}, columnOn(s, sc), sc.Comment, tc.Comment)
		},
		func(c domain.SnapshotColumn) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceMissing, ObjectType: "column", Schema: s.Schema, Table: s.Name, Name: c.Name, Source: columnDefinition(c)})
			sql := fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s;", name, columnDefinition(c))
			if c.NotNull && c.Default == "" && c.Identity == "" && !c.Generated {
				b.review(phaseAddColumn, sql, "NOT NULL with no default: this fails if the table has rows. Add a default, or add the column as NULL, fill it, then set NOT NULL.")
			} else {
				b.add(phaseAddColumn, sql)
			}
			b.newComment(columnOn(s, c), c.Comment)
		},
		func(c domain.SnapshotColumn) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceExtra, ObjectType: "column", Schema: s.Schema, Table: s.Name, Name: c.Name, Target: columnDefinition(c)})
			b.destructive(phaseDropColumn, fmt.Sprintf("ALTER TABLE %s DROP COLUMN %s;", name, quoteIdent(c.Name)))
			b.alter(s, c.Name)
		})

	b.constraints(s, s.Constraints, t.Constraints)
	b.indexes(s.Schema, s.Name, s.Indexes, t.Indexes, phaseCreateIndex)
	b.triggers(s, s.Triggers, t.Triggers)
}

func (b *builder) constraints(table domain.SnapshotTable, source, target []domain.SnapshotConstraint) {
	key := func(c domain.SnapshotConstraint) string { return c.Name }
	match(source, target, key,
		func(s, t domain.SnapshotConstraint) {
			if s.Type == t.Type && s.Definition == t.Definition {
				b.commentDifference(domain.SchemaDifference{ObjectType: "constraint", Schema: table.Schema, Table: table.Name, Name: s.Name}, constraintOn(table, s), s.Comment, t.Comment)
				return
			}
			b.diff(domain.SchemaDifference{
				Kind: domain.DifferenceChanged, ObjectType: "constraint", Schema: table.Schema, Table: table.Name, Name: s.Name,
				Details: []string{"definition differs"}, Source: s.Definition, Target: t.Definition,
			})
			b.dropConstraint(table, t)
			b.addConstraint(table, s)
		},
		func(c domain.SnapshotConstraint) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceMissing, ObjectType: "constraint", Schema: table.Schema, Table: table.Name, Name: c.Name, Source: c.Definition})
			b.addConstraint(table, c)
		},
		func(c domain.SnapshotConstraint) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceExtra, ObjectType: "constraint", Schema: table.Schema, Table: table.Name, Name: c.Name, Target: c.Definition})
			b.dropConstraint(table, c)
		})
}

func (b *builder) indexes(schema, table string, source, target []domain.SnapshotIndex, createPhase int) {
	key := func(i domain.SnapshotIndex) string { return i.Name }
	drop := func(i domain.SnapshotIndex) {
		b.add(phaseDropIndex, fmt.Sprintf("DROP INDEX %s;", qualified(schema, i.Name)))
	}
	match(source, target, key,
		func(s, t domain.SnapshotIndex) {
			if s.Definition == t.Definition {
				b.commentDifference(domain.SchemaDifference{ObjectType: "index", Schema: schema, Table: table, Name: s.Name}, indexOn(schema, s), s.Comment, t.Comment)
				return
			}
			b.diff(domain.SchemaDifference{
				Kind: domain.DifferenceChanged, ObjectType: "index", Schema: schema, Table: table, Name: s.Name,
				Details: []string{"definition differs"}, Source: s.Definition, Target: t.Definition,
			})
			drop(t)
			b.add(createPhase, createIndex(s.Definition))
			b.newComment(indexOn(schema, s), s.Comment)
		},
		func(i domain.SnapshotIndex) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceMissing, ObjectType: "index", Schema: schema, Table: table, Name: i.Name, Source: i.Definition})
			b.add(createPhase, createIndex(i.Definition))
			b.newComment(indexOn(schema, i), i.Comment)
		},
		func(i domain.SnapshotIndex) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceExtra, ObjectType: "index", Schema: schema, Table: table, Name: i.Name, Target: i.Definition})
			drop(i)
		})
}

// changedColumn changes a column both sides have; it reports whether the
// column is dropped and added again (so its comment is lost).
func (b *builder) changedColumn(table domain.SnapshotTable, s, t domain.SnapshotColumn) bool {
	if columnDefinition(s) == columnDefinition(t) {
		return false
	}
	name := qualified(table.Schema, table.Name)
	column := quoteIdent(s.Name)
	alter := func(action string) string {
		return fmt.Sprintf("ALTER TABLE %s ALTER COLUMN %s %s;", name, column, action)
	}
	var details []string
	describe := func(what, from, to string) {
		details = append(details, fmt.Sprintf("%s: %s → %s", what, orNone(from), orNone(to)))
	}
	type pending struct {
		sql, review string
		destructive bool
	}
	var statements []pending

	if s.Generated || t.Generated {
		// A generated column's expression can't be changed in place (before
		// Postgres 17), nor a column turned into or out of one.
		describe("generated", generatedText(t), generatedText(s))
		b.diff(domain.SchemaDifference{
			Kind: domain.DifferenceChanged, ObjectType: "column", Schema: table.Schema, Table: table.Name, Name: s.Name,
			Details: details, Source: columnDefinition(s), Target: columnDefinition(t),
		})
		b.alter(table, s.Name)
		b.add(phaseAlterColumn, fmt.Sprintf("ALTER TABLE %s DROP COLUMN %s;", name, column)).Destructive = true
		b.add(phaseAlterColumn, fmt.Sprintf("ALTER TABLE %s ADD COLUMN %s;", name, columnDefinition(s))).Destructive = true
		return true
	}

	typeChanged := s.Type != t.Type || s.Collation != t.Collation
	if typeChanged {
		describe("type", typeText(t), typeText(s))
		collate := ""
		if s.Collation != "" {
			collate = " COLLATE " + quoteIdent(s.Collation)
		}
		statements = append(statements, pending{
			sql:    alter(fmt.Sprintf("TYPE %s%s USING %s::%s", s.Type, collate, column, s.Type)),
			review: "Check that every value converts.",
		})
	}
	// Defaults go before identity (a column with a default can't become
	// one), NOT NULL before identity (which needs it).
	if s.Default != t.Default {
		describe("default", t.Default, s.Default)
		if s.Default == "" {
			statements = append(statements, pending{sql: alter("DROP DEFAULT")})
		}
	}
	if s.Identity != t.Identity {
		describe("identity", identityText(t.Identity), identityText(s.Identity))
	}
	if s.NotNull != t.NotNull && s.Identity == "" && t.Identity == "" {
		if s.NotNull {
			describe("NOT NULL", "no", "yes")
			statements = append(statements, pending{sql: alter("SET NOT NULL"), review: "Fails if the column has NULLs: fill them first."})
		} else {
			describe("NOT NULL", "yes", "no")
			statements = append(statements, pending{sql: alter("DROP NOT NULL")})
		}
	}
	switch {
	case s.Identity == t.Identity:
	case s.Identity == "":
		statements = append(statements, pending{sql: alter("DROP IDENTITY")})
		if !s.NotNull {
			statements = append(statements, pending{sql: alter("DROP NOT NULL")})
		}
	case t.Identity == "":
		if !t.NotNull {
			statements = append(statements, pending{sql: alter("SET NOT NULL"), review: "Fails if the column has NULLs: fill them first."})
		}
		statements = append(statements, pending{
			sql:    alter("ADD GENERATED " + identityKind(s.Identity) + " AS IDENTITY"),
			review: "The identity starts at 1: set it past the existing values with ALTER COLUMN ... RESTART WITH.",
		})
	default:
		statements = append(statements, pending{sql: alter("SET GENERATED " + identityKind(s.Identity))})
	}
	if s.Default != t.Default && s.Default != "" {
		statements = append(statements, pending{sql: alter("SET DEFAULT " + s.Default)})
	}

	b.diff(domain.SchemaDifference{
		Kind: domain.DifferenceChanged, ObjectType: "column", Schema: table.Schema, Table: table.Name, Name: s.Name,
		Details: details, Source: columnDefinition(s), Target: columnDefinition(t),
	})
	if typeChanged {
		b.alter(table, s.Name)
	}
	for _, p := range statements {
		statement := b.add(phaseAlterColumn, p.sql)
		statement.Review = p.review
		statement.Destructive = p.destructive
	}
	return false
}

func orNone(value string) string {
	if value == "" {
		return "none"
	}
	return value
}

func typeText(c domain.SnapshotColumn) string {
	if c.Collation != "" {
		return c.Type + " COLLATE " + c.Collation
	}
	return c.Type
}

func identityText(identity string) string {
	if identity == "" {
		return ""
	}
	return strings.ToLower(identityKind(identity))
}

func generatedText(c domain.SnapshotColumn) string {
	if !c.Generated {
		return ""
	}
	return c.Default
}

// createIndex is an index's definition as a statement. Postgres prints an
// index of a partitioned table as "ON ONLY", which would leave out the
// partitions' indexes: create it on the whole table.
func createIndex(definition string) string {
	return strings.Replace(definition, " ON ONLY ", " ON ", 1) + ";"
}

func viewKey(v domain.SnapshotView) string { return v.Schema + "\x00" + v.Name }

func viewOn(v domain.SnapshotView) string {
	return viewKind(v) + " " + qualified(v.Schema, v.Name)
}

func viewKind(v domain.SnapshotView) string {
	if v.Materialized {
		return "MATERIALIZED VIEW"
	}
	return "VIEW"
}

func createView(v domain.SnapshotView, replace bool) string {
	verb := "CREATE"
	if replace {
		verb = "CREATE OR REPLACE"
	}
	return fmt.Sprintf("%s %s %s AS\n%s;", verb, viewKind(v), qualified(v.Schema, v.Name), strings.TrimSuffix(strings.TrimRight(v.Definition, " \t\r\n"), ";"))
}

// alter records that a column of the table changes type or goes, for the
// current difference (see builder.altered). It is called after b.diff.
func (b *builder) alter(table domain.SnapshotTable, column string) {
	key := tableKey(table)
	if b.altered[key] == nil {
		b.altered[key] = map[string]int{}
	}
	b.altered[key][column] = b.current
}

// blockedViews are the target's views that read an altered column, directly
// or through other such views, each with the difference that blocks it.
func (b *builder) blockedViews(target []domain.SnapshotView) map[string]int {
	blocked := map[string]int{}
	blocker := func(ref domain.SnapshotRef) (int, bool) {
		key := ref.Schema + "\x00" + ref.Name
		if difference, ok := blocked[key]; ok {
			return difference, true
		}
		columns := b.altered[key]
		if len(ref.Columns) == 0 { // the whole row
			for _, difference := range columns {
				return difference, true
			}
		}
		for _, column := range ref.Columns {
			if difference, ok := columns[column]; ok {
				return difference, true
			}
		}
		return 0, false
	}
	for changed := true; changed; {
		changed = false
		for _, view := range target {
			if _, done := blocked[viewKey(view)]; done {
				continue
			}
			for _, ref := range view.Reads {
				if difference, ok := blocker(ref); ok {
					blocked[viewKey(view)] = difference
					changed = true
					break
				}
			}
		}
	}
	return blocked
}

func (b *builder) views(source, target []domain.SnapshotView) {
	blocked := b.blockedViews(target)
	// Dropped in reverse creation order: a view before the views it reads.
	dropOrder := map[string]int{}
	for i, view := range target {
		dropOrder[viewKey(view)] = len(target) - i
	}
	dropView := func(v domain.SnapshotView) {
		b.add(phaseDropView, fmt.Sprintf("DROP %s %s;", viewKind(v), qualified(v.Schema, v.Name))).order = dropOrder[viewKey(v)]
	}
	// A view created, or created again, gets its privileges, comment and
	// indexes from the source.
	recreate := func(v domain.SnapshotView) {
		b.add(phaseView, createView(v, false))
		for _, index := range v.Indexes {
			b.add(phaseViewIndex, createIndex(index.Definition))
			b.newComment(indexOn(v.Schema, index), index.Comment)
		}
		b.newGrants("TABLE "+qualified(v.Schema, v.Name), v.Grants)
		b.newComment(viewOn(v), v.Comment)
	}
	keep := func(s, t domain.SnapshotView) {
		name := qualified(s.Schema, s.Name)
		b.commentAndGrants(domain.SchemaDifference{ObjectType: "view", Schema: s.Schema, Name: s.Name}, viewOn(s), "TABLE "+name, s.Comment, t.Comment, s.Grants, t.Grants)
	}
	match(source, target, viewKey,
		func(s, t domain.SnapshotView) {
			same := s.Materialized == t.Materialized && s.Definition == t.Definition
			if difference, ok := blocked[viewKey(t)]; ok {
				if same {
					// Not a difference itself: the column change it blocks
					// drops and creates it again.
					b.current = difference
					blocker := &b.differences[difference]
					blocker.Details = append(blocker.Details, fmt.Sprintf("%s %s is dropped first and created again: it reads the column", strings.ToLower(viewKind(s)), qualified(s.Schema, s.Name)))
				} else {
					b.diff(domain.SchemaDifference{
						Kind: domain.DifferenceChanged, ObjectType: "view", Schema: s.Schema, Name: s.Name,
						Details: []string{"definition differs"}, Source: createView(s, false), Target: createView(t, false),
					})
				}
				dropView(t)
				recreate(s)
				return
			}
			if same {
				b.indexes(s.Schema, s.Name, s.Indexes, t.Indexes, phaseViewIndex)
				keep(s, t)
				return
			}
			b.diff(domain.SchemaDifference{
				Kind: domain.DifferenceChanged, ObjectType: "view", Schema: s.Schema, Name: s.Name,
				Details: []string{"definition differs"}, Source: createView(s, false), Target: createView(t, false),
			})
			if s.Materialized || t.Materialized {
				// A materialized view can't be replaced: drop and create it (with its indexes).
				dropView(t)
				recreate(s)
				return
			}
			b.review(phaseView, createView(s, true), "Fails if the view's columns were removed, renamed or retyped: then drop it first, with the views that read it.")
			keep(s, t) // CREATE OR REPLACE keeps them
		},
		func(v domain.SnapshotView) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceMissing, ObjectType: "view", Schema: v.Schema, Name: v.Name, Source: createView(v, false)})
			recreate(v)
		},
		func(v domain.SnapshotView) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceExtra, ObjectType: "view", Schema: v.Schema, Name: v.Name, Target: createView(v, false)})
			// IF EXISTS: an extra view that reads another one goes with it.
			b.add(phaseDropView, fmt.Sprintf("DROP %s IF EXISTS %s CASCADE;", viewKind(v), qualified(v.Schema, v.Name)))
		})
}
