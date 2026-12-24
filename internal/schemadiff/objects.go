package schemadiff

import (
	"fmt"
	"slices"
	"strings"

	"dbx/internal/domain"
)

// Comments

func commentLiteral(comment string) string {
	if comment == "" {
		return "NULL"
	}
	return quoteLiteral(comment)
}

// setComment sets an object's comment, for the current difference. on is
// what follows COMMENT ON, e.g. "TABLE public.orders".
func (b *builder) setComment(on, comment string) {
	b.add(phaseComment, fmt.Sprintf("COMMENT ON %s IS %s;", on, commentLiteral(comment)))
}

// newComment comments an object the script creates.
func (b *builder) newComment(on, comment string) {
	if comment != "" {
		b.setComment(on, comment)
	}
}

// commentDifference records a changed comment of an object both sides have.
func (b *builder) commentDifference(d domain.SchemaDifference, on, source, target string) {
	if source == target {
		return
	}
	d.Kind = domain.DifferenceChanged
	d.Details = []string{"comment differs"}
	d.Source, d.Target = source, target
	b.diff(d)
	b.setComment(on, source)
}

// Privileges

// defaultGrants are what Postgres grants on a new object besides its owner's
// (acldefault): EXECUTE on functions and USAGE on types to PUBLIC.
func defaultGrants(on string) []domain.SnapshotGrant {
	switch strings.SplitN(on, " ", 2)[0] {
	case "FUNCTION", "PROCEDURE":
		return []domain.SnapshotGrant{{Grantee: "PUBLIC", Privilege: "EXECUTE"}}
	case "TYPE", "DOMAIN":
		return []domain.SnapshotGrant{{Grantee: "PUBLIC", Privilege: "USAGE"}}
	}
	return nil
}

func granteeName(grantee string) string {
	if grantee == "PUBLIC" {
		return "PUBLIC"
	}
	return quoteIdent(grantee)
}

// grantChanges writes the GRANT and REVOKE statements that turn the target's
// privileges into the source's, for the current difference, and describes
// them. on is what follows ON, e.g. "TABLE public.orders".
func (b *builder) grantChanges(on string, source, target []domain.SnapshotGrant) []string {
	type key struct{ grantee, privilege string }
	have := map[key]bool{} // grantable, by grantee and privilege, on the target
	for _, g := range target {
		have[key{g.Grantee, g.Privilege}] = g.Grantable
	}
	want := map[key]bool{}
	for _, g := range source {
		want[key{g.Grantee, g.Privilege}] = g.Grantable
	}

	// Statements per grantee: one for each of revoke, revoke grant option,
	// grant, and grant with grant option, each listing its privileges.
	type change struct {
		grantee, action string
		privileges      []string
	}
	var changes []*change
	note := func(grantee, action, privilege string) {
		for _, c := range changes {
			if c.grantee == grantee && c.action == action {
				c.privileges = append(c.privileges, privilege)
				return
			}
		}
		changes = append(changes, &change{grantee: grantee, action: action, privileges: []string{privilege}})
	}
	for _, g := range target {
		k := key{g.Grantee, g.Privilege}
		grantable, ok := want[k]
		switch {
		case !ok:
			note(g.Grantee, "revoke", g.Privilege)
		case g.Grantable && !grantable:
			note(g.Grantee, "revoke option", g.Privilege)
		}
	}
	for _, g := range source {
		k := key{g.Grantee, g.Privilege}
		grantable, ok := have[k]
		switch {
		case !ok && g.Grantable, ok && g.Grantable && !grantable:
			note(g.Grantee, "grant option", g.Privilege)
		case !ok:
			note(g.Grantee, "grant", g.Privilege)
		}
	}

	var details []string
	for _, c := range changes {
		privileges := strings.Join(c.privileges, ", ")
		grantee := granteeName(c.grantee)
		var sql, detail string
		order := 1
		switch c.action {
		case "revoke":
			sql = fmt.Sprintf("REVOKE %s ON %s FROM %s;", privileges, on, grantee)
			detail = fmt.Sprintf("revoke %s from %s", privileges, c.grantee)
			order = 0
		case "revoke option":
			sql = fmt.Sprintf("REVOKE GRANT OPTION FOR %s ON %s FROM %s;", privileges, on, grantee)
			detail = fmt.Sprintf("revoke the grant option for %s from %s", privileges, c.grantee)
			order = 0
		case "grant":
			sql = fmt.Sprintf("GRANT %s ON %s TO %s;", privileges, on, grantee)
			detail = fmt.Sprintf("grant %s to %s", privileges, c.grantee)
		case "grant option":
			sql = fmt.Sprintf("GRANT %s ON %s TO %s WITH GRANT OPTION;", privileges, on, grantee)
			detail = fmt.Sprintf("grant %s to %s, with the grant option", privileges, c.grantee)
		}
		statement := b.add(phaseGrant, sql)
		statement.order = order
		if order == 1 && c.grantee != "PUBLIC" && b.targetRoles != nil && !b.targetRoles[c.grantee] {
			statement.Review = fmt.Sprintf("The role %s doesn't exist on the target server: create it first, or leave this out.", c.grantee)
		}
		details = append(details, detail)
	}
	return details
}

// newGrants grants what the source has on an object the script creates,
// which starts with Postgres's defaults.
func (b *builder) newGrants(on string, source []domain.SnapshotGrant) {
	b.grantChanges(on, source, defaultGrants(on))
}

// grantsDifference records changed privileges of an object both sides have.
func (b *builder) grantsDifference(d domain.SchemaDifference, on string, source, target []domain.SnapshotGrant) {
	if slices.Equal(source, target) {
		return
	}
	d.Kind = domain.DifferenceChanged
	b.diff(d)
	details := b.grantChanges(on, source, target)
	b.differences[b.current].Details = append([]string{"privileges differ"}, details...)
}

// commentAndGrants compares both of an object's comment and privileges.
func (b *builder) commentAndGrants(d domain.SchemaDifference, commentOn, grantOn string, sComment, tComment string, sGrants, tGrants []domain.SnapshotGrant) {
	b.commentDifference(d, commentOn, sComment, tComment)
	if grantOn != "" {
		b.grantsDifference(d, grantOn, sGrants, tGrants)
	}
}

// Domains

func domainKey(d domain.SnapshotDomain) string { return d.Schema + "\x00" + d.Name }

func createDomain(d domain.SnapshotDomain) string {
	parts := []string{fmt.Sprintf("CREATE DOMAIN %s AS %s", qualified(d.Schema, d.Name), d.BaseType)}
	if d.Collation != "" {
		parts = append(parts, "COLLATE "+quoteIdent(d.Collation))
	}
	if d.Default != "" {
		parts = append(parts, "DEFAULT "+d.Default)
	}
	if d.NotNull {
		parts = append(parts, "NOT NULL")
	}
	for _, c := range d.Constraints {
		parts = append(parts, fmt.Sprintf("CONSTRAINT %s %s", quoteIdent(c.Name), c.Definition))
	}
	return strings.Join(parts, " ") + ";"
}

func (b *builder) domains(source, target []domain.SnapshotDomain) {
	match(source, target, domainKey,
		func(s, t domain.SnapshotDomain) {
			name := qualified(s.Schema, s.Name)
			base := domain.SchemaDifference{ObjectType: "domain", Schema: s.Schema, Name: s.Name}
			var details []string
			type pending struct{ sql, review string }
			var statements []pending
			alter := func(action string) string { return fmt.Sprintf("ALTER DOMAIN %s %s;", name, action) }
			if s.BaseType != t.BaseType || s.Collation != t.Collation {
				details = append(details, fmt.Sprintf("type: %s → %s", typeText(domain.SnapshotColumn{Type: t.BaseType, Collation: t.Collation}),
					typeText(domain.SnapshotColumn{Type: s.BaseType, Collation: s.Collation})))
				statements = append(statements, pending{
					sql:    fmt.Sprintf("-- %s: its type differs, which can't be changed in place.", name),
					review: "Create a new domain, move the columns that use it, then drop this one, by hand.",
				})
			}
			if s.Default != t.Default {
				details = append(details, fmt.Sprintf("default: %s → %s", orNone(t.Default), orNone(s.Default)))
				if s.Default == "" {
					statements = append(statements, pending{sql: alter("DROP DEFAULT")})
				} else {
					statements = append(statements, pending{sql: alter("SET DEFAULT " + s.Default)})
				}
			}
			if s.NotNull != t.NotNull {
				if s.NotNull {
					details = append(details, "NOT NULL: no → yes")
					statements = append(statements, pending{sql: alter("SET NOT NULL"), review: "Fails if a column of this domain has NULLs."})
				} else {
					details = append(details, "NOT NULL: yes → no")
					statements = append(statements, pending{sql: alter("DROP NOT NULL")})
				}
			}
			addCheck := func(c domain.SnapshotConstraint) pending {
				return pending{sql: alter(fmt.Sprintf("ADD CONSTRAINT %s %s", quoteIdent(c.Name), c.Definition)), review: "Checks every value already stored: fails if one doesn't pass."}
			}
			match(s.Constraints, t.Constraints, func(c domain.SnapshotConstraint) string { return c.Name },
				func(sc, tc domain.SnapshotConstraint) {
					if sc.Definition != tc.Definition {
						details = append(details, fmt.Sprintf("constraint %s: %s → %s", sc.Name, tc.Definition, sc.Definition))
						statements = append(statements, pending{sql: alter("DROP CONSTRAINT " + quoteIdent(tc.Name))}, addCheck(sc))
					}
				},
				func(c domain.SnapshotConstraint) {
					details = append(details, "constraint "+c.Name+" only in source")
					statements = append(statements, addCheck(c))
				},
				func(c domain.SnapshotConstraint) {
					details = append(details, "constraint "+c.Name+" only in target")
					statements = append(statements, pending{sql: alter("DROP CONSTRAINT " + quoteIdent(c.Name))})
				})
			if len(details) > 0 {
				d := base
				d.Kind, d.Details, d.Source, d.Target = domain.DifferenceChanged, details, createDomain(s), createDomain(t)
				b.diff(d)
				for _, p := range statements {
					statement := b.add(phaseType, p.sql)
					statement.order, statement.Review = 1, p.review
				}
			}
			b.commentAndGrants(base, "DOMAIN "+name, "DOMAIN "+name, s.Comment, t.Comment, s.Grants, t.Grants)
		},
		func(d domain.SnapshotDomain) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceMissing, ObjectType: "domain", Schema: d.Schema, Name: d.Name, Source: createDomain(d)})
			b.add(phaseType, createDomain(d)).order = 1
			on := "DOMAIN " + qualified(d.Schema, d.Name)
			b.newGrants(on, d.Grants)
			b.newComment(on, d.Comment)
		},
		func(d domain.SnapshotDomain) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceExtra, ObjectType: "domain", Schema: d.Schema, Name: d.Name, Target: createDomain(d)})
			statement := b.add(phaseDropType, fmt.Sprintf("DROP DOMAIN %s;", qualified(d.Schema, d.Name)))
			statement.order, statement.Destructive = 1, true
		})
}

// Composite types

func compositeKey(c domain.SnapshotComposite) string { return c.Schema + "\x00" + c.Name }

func attributeDefinition(a domain.SnapshotColumn) string {
	definition := quoteIdent(a.Name) + " " + a.Type
	if a.Collation != "" {
		definition += " COLLATE " + quoteIdent(a.Collation)
	}
	return definition
}

func createComposite(c domain.SnapshotComposite) string {
	attributes := make([]string, len(c.Attributes))
	for i, a := range c.Attributes {
		attributes[i] = "  " + attributeDefinition(a)
	}
	return fmt.Sprintf("CREATE TYPE %s AS (\n%s\n);", qualified(c.Schema, c.Name), strings.Join(attributes, ",\n"))
}

func (b *builder) composites(source, target []domain.SnapshotComposite) {
	match(source, target, compositeKey,
		func(s, t domain.SnapshotComposite) {
			name := qualified(s.Schema, s.Name)
			base := domain.SchemaDifference{ObjectType: "type", Schema: s.Schema, Name: s.Name}
			var details []string
			type pending struct {
				sql, review string
				destructive bool
			}
			var statements []pending
			alter := func(action string) string { return fmt.Sprintf("ALTER TYPE %s %s;", name, action) }
			match(s.Attributes, t.Attributes, func(a domain.SnapshotColumn) string { return a.Name },
				func(sa, ta domain.SnapshotColumn) {
					if sa.Type != ta.Type || sa.Collation != ta.Collation {
						details = append(details, fmt.Sprintf("attribute %s: %s → %s", sa.Name, typeText(ta), typeText(sa)))
						collate := ""
						if sa.Collation != "" {
							collate = " COLLATE " + quoteIdent(sa.Collation)
						}
						statements = append(statements, pending{
							sql:    alter(fmt.Sprintf("ALTER ATTRIBUTE %s TYPE %s%s", quoteIdent(sa.Name), sa.Type, collate)),
							review: "Fails if a table column uses this type: add CASCADE to change those too.",
						})
					}
				},
				func(a domain.SnapshotColumn) {
					details = append(details, "attribute "+a.Name+" only in source")
					statements = append(statements, pending{sql: alter("ADD ATTRIBUTE " + attributeDefinition(a))})
				},
				func(a domain.SnapshotColumn) {
					details = append(details, "attribute "+a.Name+" only in target")
					statements = append(statements, pending{sql: alter("DROP ATTRIBUTE " + quoteIdent(a.Name)), destructive: true})
				})
			if len(details) > 0 {
				d := base
				d.Kind, d.Details, d.Source, d.Target = domain.DifferenceChanged, details, createComposite(s), createComposite(t)
				b.diff(d)
				for _, p := range statements {
					statement := b.add(phaseType, p.sql)
					statement.order, statement.Review, statement.Destructive = 2, p.review, p.destructive
				}
			}
			b.commentAndGrants(base, "TYPE "+name, "TYPE "+name, s.Comment, t.Comment, s.Grants, t.Grants)
		},
		func(c domain.SnapshotComposite) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceMissing, ObjectType: "type", Schema: c.Schema, Name: c.Name, Source: createComposite(c)})
			b.add(phaseType, createComposite(c)).order = 2
			on := "TYPE " + qualified(c.Schema, c.Name)
			b.newGrants(on, c.Grants)
			b.newComment(on, c.Comment)
		},
		func(c domain.SnapshotComposite) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceExtra, ObjectType: "type", Schema: c.Schema, Name: c.Name, Target: createComposite(c)})
			statement := b.add(phaseDropType, fmt.Sprintf("DROP TYPE %s;", qualified(c.Schema, c.Name)))
			statement.order, statement.Destructive = 0, true
		})
}

// Functions and procedures

func functionKey(f domain.SnapshotFunction) string {
	return f.Schema + "\x00" + f.Name + "(" + f.Signature + ")"
}

func functionObjectType(f domain.SnapshotFunction) string {
	if f.Kind == "p" {
		return "procedure"
	}
	return "function"
}

// functionOn names a function as DROP, GRANT and COMMENT do: "FUNCTION s.f(a integer)".
func functionOn(f domain.SnapshotFunction) string {
	return fmt.Sprintf("%s %s(%s)", strings.ToUpper(functionObjectType(f)), qualified(f.Schema, f.Name), f.Arguments)
}

func functionName(f domain.SnapshotFunction) string { return f.Name + "(" + f.Arguments + ")" }

// functionPhase: a function whose arguments or result name one of the
// source's tables (its row type) needs the table first; the others come
// before the tables, which may use them in defaults and checks.
func (b *builder) functionPhase(f domain.SnapshotFunction) int {
	types := f.Arguments + " " + f.Result
	for _, table := range b.sourceTables {
		if strings.Contains(types, table) {
			return phaseLateFunction
		}
	}
	return phaseFunction
}

// touchFunctions turns off the checking of function bodies at creation, as
// pg_dump does: a body may use tables, types or functions created later in
// the script.
func (b *builder) touchFunctions() {
	if b.functionBodies {
		return
	}
	b.functionBodies = true
	b.add(phaseFunctionBodies, "SET LOCAL check_function_bodies = false;")
}

func (b *builder) functions(source, target []domain.SnapshotFunction) {
	match(source, target, functionKey,
		func(s, t domain.SnapshotFunction) {
			base := domain.SchemaDifference{ObjectType: functionObjectType(s), Schema: s.Schema, Name: functionName(s)}
			recreated := false
			if s.Definition != t.Definition {
				d := base
				d.Kind, d.Source, d.Target = domain.DifferenceChanged, s.Definition+";", t.Definition+";"
				d.Details = []string{"definition differs"}
				phase := b.functionPhase(s)
				if s.Result != t.Result || s.Kind != t.Kind {
					// CREATE OR REPLACE can't change what a function returns.
					d.Details = append(d.Details, fmt.Sprintf("returns: %s → %s", orNone(t.Result), orNone(s.Result)))
					b.diff(d)
					b.touchFunctions()
					b.review(phase, fmt.Sprintf("DROP %s;", functionOn(t)), "Fails if a view, trigger, default or other function uses it: drop those first, or use CASCADE and create them again.")
					b.add(phase, s.Definition+";")
					recreated = true
				} else {
					b.diff(d)
					b.touchFunctions()
					b.add(phase, s.Definition+";")
				}
			}
			on := functionOn(s)
			if recreated {
				b.newGrants(on, s.Grants)
				b.newComment(on, s.Comment)
				return
			}
			b.commentAndGrants(base, on, on, s.Comment, t.Comment, s.Grants, t.Grants)
		},
		func(f domain.SnapshotFunction) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceMissing, ObjectType: functionObjectType(f), Schema: f.Schema, Name: functionName(f), Source: f.Definition + ";"})
			b.touchFunctions()
			b.add(b.functionPhase(f), f.Definition+";")
			b.newGrants(functionOn(f), f.Grants)
			b.newComment(functionOn(f), f.Comment)
		},
		func(f domain.SnapshotFunction) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceExtra, ObjectType: functionObjectType(f), Schema: f.Schema, Name: functionName(f), Target: f.Definition + ";"})
			b.review(phaseDropFunction, fmt.Sprintf("DROP %s;", functionOn(f)), "Fails if something the script keeps still uses it.")
		})
}

// Triggers

var triggerStates = map[string]string{"O": "ENABLE", "D": "DISABLE", "R": "ENABLE REPLICA", "A": "ENABLE ALWAYS"}

func (b *builder) createTrigger(table domain.SnapshotTable, t domain.SnapshotTrigger) {
	b.add(phaseAddTrigger, t.Definition+";")
	if t.Enabled != "" && t.Enabled != "O" {
		b.add(phaseTriggerState, fmt.Sprintf("ALTER TABLE %s %s TRIGGER %s;", qualified(table.Schema, table.Name), triggerStates[t.Enabled], quoteIdent(t.Name)))
	}
	b.newComment(triggerOn(table, t), t.Comment)
}

func triggerOn(table domain.SnapshotTable, t domain.SnapshotTrigger) string {
	return fmt.Sprintf("TRIGGER %s ON %s", quoteIdent(t.Name), qualified(table.Schema, table.Name))
}

func (b *builder) triggers(table domain.SnapshotTable, source, target []domain.SnapshotTrigger) {
	drop := func(t domain.SnapshotTrigger) {
		b.add(phaseDropTrigger, fmt.Sprintf("DROP TRIGGER %s ON %s;", quoteIdent(t.Name), qualified(table.Schema, table.Name)))
	}
	match(source, target, func(t domain.SnapshotTrigger) string { return t.Name },
		func(s, t domain.SnapshotTrigger) {
			base := domain.SchemaDifference{ObjectType: "trigger", Schema: table.Schema, Table: table.Name, Name: s.Name}
			if s.Definition != t.Definition {
				d := base
				d.Kind, d.Details, d.Source, d.Target = domain.DifferenceChanged, []string{"definition differs"}, s.Definition, t.Definition
				b.diff(d)
				drop(t)
				b.createTrigger(table, s)
				return
			}
			if s.Enabled != t.Enabled {
				d := base
				d.Kind = domain.DifferenceChanged
				d.Details = []string{fmt.Sprintf("state: %s → %s", strings.ToLower(triggerStates[t.Enabled]), strings.ToLower(triggerStates[s.Enabled]))}
				b.diff(d)
				b.add(phaseTriggerState, fmt.Sprintf("ALTER TABLE %s %s TRIGGER %s;", qualified(table.Schema, table.Name), triggerStates[s.Enabled], quoteIdent(s.Name)))
			}
			b.commentDifference(base, triggerOn(table, s), s.Comment, t.Comment)
		},
		func(t domain.SnapshotTrigger) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceMissing, ObjectType: "trigger", Schema: table.Schema, Table: table.Name, Name: t.Name, Source: t.Definition})
			b.createTrigger(table, t)
		},
		func(t domain.SnapshotTrigger) {
			b.diff(domain.SchemaDifference{Kind: domain.DifferenceExtra, ObjectType: "trigger", Schema: table.Schema, Table: table.Name, Name: t.Name, Target: t.Definition})
			drop(t)
		})
}
