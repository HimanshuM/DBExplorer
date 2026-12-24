package schemadiff

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"dbx/internal/domain"
)

// Renames: an object only in the source and one only in the target, of the
// same kind, with the same definition and no other candidate, are most
// likely one object renamed. The script renames it (keeping its data)
// instead of dropping one and creating the other, and says to check.
//
// Once a rename is decided, the target's snapshot is rewritten to the new
// name, also inside its definitions (defaults, constraints, indexes, views,
// triggers: Postgres rewrites those itself on a rename), so the rest of the
// comparison sees one object. Function bodies are left alone: Postgres
// doesn't rewrite them, so a body still using the old name is a difference.

const renameNote = "Looks renamed: %s only in the target and %s only in the source have the same definition. If they are different objects, replace this with a drop of the one and a create of the other."

// renames pairs up renamed objects and returns the target as if they had
// been renamed already, with the rename statements added.
func (b *builder) renames(source, target domain.SchemaSnapshot) domain.SchemaSnapshot {
	target = cloneSnapshot(target)
	b.renameTables(source, &target)
	b.renameSequences(source, &target)
	targetTables := map[string]int{}
	for i, t := range target.Tables {
		targetTables[tableKey(t)] = i
	}
	for _, s := range source.Tables {
		if i, ok := targetTables[tableKey(s)]; ok {
			b.renameColumns(s, &target.Tables[i], &target)
			b.renameConstraints(s, &target.Tables[i])
			b.renameIndexes(s, &target.Tables[i])
		}
	}
	return target
}

func cloneSnapshot(snapshot domain.SchemaSnapshot) domain.SchemaSnapshot {
	data, err := json.Marshal(snapshot)
	if err != nil {
		return snapshot
	}
	var clone domain.SchemaSnapshot
	if err := json.Unmarshal(data, &clone); err != nil {
		return snapshot
	}
	return clone
}

// pairUnique pairs the items only in the source with those only in the
// target that share a signature no other item on either side has.
func pairUnique[T any](onlySource, onlyTarget []T, signature func(T) string, pair func(s, t T)) {
	count := func(items []T) map[string]int {
		counts := map[string]int{}
		for _, item := range items {
			counts[signature(item)]++
		}
		return counts
	}
	sourceCounts, targetCounts := count(onlySource), count(onlyTarget)
	byTarget := map[string]T{}
	for _, item := range onlyTarget {
		byTarget[signature(item)] = item
	}
	for _, item := range onlySource {
		sig := signature(item)
		if sig == "" || sourceCounts[sig] != 1 || targetCounts[sig] != 1 {
			continue
		}
		pair(item, byTarget[sig])
	}
}

// unmatched splits out the items each side has under a name the other lacks.
func unmatched[T any](source, target []T, key func(T) string) (onlySource, onlyTarget []T) {
	match(source, target, key, func(T, T) {}, func(item T) { onlySource = append(onlySource, item) },
		func(item T) { onlyTarget = append(onlyTarget, item) })
	return onlySource, onlyTarget
}

// nameBoundary matches name where it isn't part of a longer name.
func nameBoundary(name string) *regexp.Regexp {
	return regexp.MustCompile(`(^|[^A-Za-z0-9_$."])` + regexp.QuoteMeta(name) + `($|[^A-Za-z0-9_$"])`)
}

func replaceName(text string, pattern *regexp.Regexp, replacement string) string {
	return pattern.ReplaceAllString(text, "${1}"+strings.ReplaceAll(replacement, "$", "$$")+"${2}")
}

// renameRelation rewrites the target's references to a table or sequence.
func renameRelation(target *domain.SchemaSnapshot, schema, oldName, newName string) {
	pattern := nameBoundary(qualified(schema, oldName))
	replacement := qualified(schema, newName)
	rewrite := func(text string) string { return replaceName(text, pattern, replacement) }
	for i := range target.Tables {
		t := &target.Tables[i]
		if t.PartitionOf == qualified(schema, oldName) {
			t.PartitionOf = replacement
		}
		for j := range t.Columns {
			t.Columns[j].Default = rewrite(t.Columns[j].Default)
		}
		for j := range t.Constraints {
			t.Constraints[j].Definition = rewrite(t.Constraints[j].Definition)
		}
		for j := range t.Indexes {
			t.Indexes[j].Definition = rewrite(t.Indexes[j].Definition)
		}
		for j := range t.Triggers {
			t.Triggers[j].Definition = rewrite(t.Triggers[j].Definition)
		}
	}
	for i := range target.Views {
		v := &target.Views[i]
		v.Definition = rewrite(v.Definition)
		for j := range v.Indexes {
			v.Indexes[j].Definition = rewrite(v.Indexes[j].Definition)
		}
		for j := range v.Reads {
			if v.Reads[j].Schema == schema && v.Reads[j].Name == oldName {
				v.Reads[j].Name = newName
			}
		}
	}
	for i := range target.Sequences {
		if target.Sequences[i].Schema == schema && target.Sequences[i].OwnedByTable == oldName {
			target.Sequences[i].OwnedByTable = newName
		}
	}
}

func (b *builder) renameTables(source domain.SchemaSnapshot, target *domain.SchemaSnapshot) {
	onlySource, onlyTarget := unmatched(source.Tables, target.Tables, tableKey)
	signature := func(t domain.SnapshotTable) string {
		if t.PartitionOf != "" || len(t.Columns) == 0 {
			return "" // partitions are left to their parent
		}
		columns := make([]string, len(t.Columns))
		for i, c := range t.Columns {
			columns[i] = columnDefinition(c)
		}
		return t.Schema + "\x00" + t.PartitionKey + "\x00" + strings.Join(columns, "\n")
	}
	pairUnique(onlySource, onlyTarget, signature, func(s, t domain.SnapshotTable) {
		b.diff(domain.SchemaDifference{
			Kind: domain.DifferenceRenamed, ObjectType: "table", Schema: s.Schema, Name: s.Name, OldName: t.Name,
			Details: []string{"same columns: most likely renamed from " + t.Name}, Source: createTable(s), Target: createTable(t),
		})
		statement := b.add(phaseRename, fmt.Sprintf("ALTER TABLE %s RENAME TO %s;", qualified(t.Schema, t.Name), quoteIdent(s.Name)))
		statement.order = 1
		statement.Review = fmt.Sprintf(renameNote, "table "+t.Name, s.Name)
		for i := range target.Tables {
			if tableKey(target.Tables[i]) == tableKey(t) {
				target.Tables[i].Name = s.Name
			}
		}
		renameRelation(target, t.Schema, t.Name, s.Name)
	})
}

func (b *builder) renameSequences(source domain.SchemaSnapshot, target *domain.SchemaSnapshot) {
	onlySource, onlyTarget := unmatched(source.Sequences, target.Sequences, sequenceKey)
	signature := func(s domain.SnapshotSequence) string {
		return s.Schema + "\x00" + sequenceOptions(s) + "\x00" + sequenceOwner(s)
	}
	pairUnique(onlySource, onlyTarget, signature, func(s, t domain.SnapshotSequence) {
		b.diff(domain.SchemaDifference{
			Kind: domain.DifferenceRenamed, ObjectType: "sequence", Schema: s.Schema, Name: s.Name, OldName: t.Name,
			Details: []string{"same settings: most likely renamed from " + t.Name}, Source: sequenceOptions(s), Target: sequenceOptions(t),
		})
		statement := b.add(phaseRename, fmt.Sprintf("ALTER SEQUENCE %s RENAME TO %s;", qualified(t.Schema, t.Name), quoteIdent(s.Name)))
		statement.order = 2
		statement.Review = fmt.Sprintf(renameNote, "sequence "+t.Name, s.Name)
		for i := range target.Sequences {
			if sequenceKey(target.Sequences[i]) == sequenceKey(t) {
				target.Sequences[i].Name = s.Name
			}
		}
		renameRelation(target, t.Schema, t.Name, s.Name)
	})
}

// columnPattern matches a column name in a definition: quoted, or as a
// whole word.
func renameColumnIn(text, oldName, newName string) string {
	if quoteIdent(oldName) != oldName {
		return strings.ReplaceAll(text, quoteIdent(oldName), quoteIdent(newName))
	}
	return replaceName(text, nameBoundary(oldName), quoteIdent(newName))
}

func (b *builder) renameColumns(s domain.SnapshotTable, t *domain.SnapshotTable, target *domain.SchemaSnapshot) {
	onlySource, onlyTarget := unmatched(s.Columns, t.Columns, func(c domain.SnapshotColumn) string { return c.Name })
	signature := func(c domain.SnapshotColumn) string {
		c.Name, c.Comment = "", ""
		return columnDefinition(c)
	}
	pairUnique(onlySource, onlyTarget, signature, func(sc, tc domain.SnapshotColumn) {
		b.diff(domain.SchemaDifference{
			Kind: domain.DifferenceRenamed, ObjectType: "column", Schema: s.Schema, Table: s.Name, Name: sc.Name, OldName: tc.Name,
			Details: []string{"same definition: most likely renamed from " + tc.Name}, Source: columnDefinition(sc), Target: columnDefinition(tc),
		})
		statement := b.add(phaseRename, fmt.Sprintf("ALTER TABLE %s RENAME COLUMN %s TO %s;", qualified(s.Schema, s.Name), quoteIdent(tc.Name), quoteIdent(sc.Name)))
		statement.order = 3
		statement.Review = fmt.Sprintf(renameNote, "column "+tc.Name, sc.Name)
		for i := range t.Columns {
			if t.Columns[i].Name == tc.Name {
				t.Columns[i].Name = sc.Name
			} else {
				t.Columns[i].Default = renameColumnIn(t.Columns[i].Default, tc.Name, sc.Name)
			}
		}
		for i := range t.Constraints {
			t.Constraints[i].Definition = renameColumnIn(t.Constraints[i].Definition, tc.Name, sc.Name)
		}
		for i := range t.Indexes {
			t.Indexes[i].Definition = renameColumnIn(t.Indexes[i].Definition, tc.Name, sc.Name)
		}
		for i := range t.Triggers {
			t.Triggers[i].Definition = renameColumnIn(t.Triggers[i].Definition, tc.Name, sc.Name)
		}
		for i := range target.Sequences {
			seq := &target.Sequences[i]
			if seq.Schema == t.Schema && seq.OwnedByTable == t.Name && seq.OwnedByColumn == tc.Name {
				seq.OwnedByColumn = sc.Name
			}
		}
		for i := range target.Views {
			for j := range target.Views[i].Reads {
				ref := &target.Views[i].Reads[j]
				if ref.Schema == t.Schema && ref.Name == t.Name {
					for k, column := range ref.Columns {
						if column == tc.Name {
							ref.Columns[k] = sc.Name
						}
					}
				}
			}
		}
	})
}

func (b *builder) renameConstraints(s domain.SnapshotTable, t *domain.SnapshotTable) {
	onlySource, onlyTarget := unmatched(s.Constraints, t.Constraints, func(c domain.SnapshotConstraint) string { return c.Name })
	signature := func(c domain.SnapshotConstraint) string { return c.Type + "\x00" + c.Definition }
	pairUnique(onlySource, onlyTarget, signature, func(sc, tc domain.SnapshotConstraint) {
		b.diff(domain.SchemaDifference{
			Kind: domain.DifferenceRenamed, ObjectType: "constraint", Schema: s.Schema, Table: s.Name, Name: sc.Name, OldName: tc.Name,
			Details: []string{"same definition: most likely renamed from " + tc.Name}, Source: sc.Definition, Target: tc.Definition,
		})
		statement := b.add(phaseRename, fmt.Sprintf("ALTER TABLE %s RENAME CONSTRAINT %s TO %s;", qualified(s.Schema, s.Name), quoteIdent(tc.Name), quoteIdent(sc.Name)))
		statement.order = 4
		statement.Review = fmt.Sprintf(renameNote, "constraint "+tc.Name, sc.Name)
		for i := range t.Constraints {
			if t.Constraints[i].Name == tc.Name {
				t.Constraints[i].Name = sc.Name
			}
		}
	})
}

var indexName = regexp.MustCompile(`^(CREATE (?:UNIQUE )?INDEX )(\S+)( ON )`)

func (b *builder) renameIndexes(s domain.SnapshotTable, t *domain.SnapshotTable) {
	onlySource, onlyTarget := unmatched(s.Indexes, t.Indexes, func(i domain.SnapshotIndex) string { return i.Name })
	// The definition without the index's own name.
	signature := func(i domain.SnapshotIndex) string { return indexName.ReplaceAllString(i.Definition, "${1}${3}") }
	pairUnique(onlySource, onlyTarget, signature, func(si, ti domain.SnapshotIndex) {
		b.diff(domain.SchemaDifference{
			Kind: domain.DifferenceRenamed, ObjectType: "index", Schema: s.Schema, Table: s.Name, Name: si.Name, OldName: ti.Name,
			Details: []string{"same definition: most likely renamed from " + ti.Name}, Source: si.Definition, Target: ti.Definition,
		})
		statement := b.add(phaseRename, fmt.Sprintf("ALTER INDEX %s RENAME TO %s;", qualified(s.Schema, ti.Name), quoteIdent(si.Name)))
		statement.order = 4
		statement.Review = fmt.Sprintf(renameNote, "index "+ti.Name, si.Name)
		for i := range t.Indexes {
			if t.Indexes[i].Name == ti.Name {
				t.Indexes[i].Name = si.Name
				t.Indexes[i].Definition = si.Definition
			}
		}
	})
}
