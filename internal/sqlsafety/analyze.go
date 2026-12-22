// Package sqlsafety classifies SQL statements (PostgreSQL dialect) so the app
// can tell reads from writes and flag risky statements before running them.
//
// It is a lexer, not a parser: it splits a script into statements and looks at
// top-level keywords, ignoring strings, comments, quoted identifiers and
// dollar-quoted bodies. It is a guide for the UI, not a security boundary:
// read-only enforcement is done by Postgres (default_transaction_read_only).
package sqlsafety

import (
	"strings"
	"unicode"

	"dbx/internal/domain"
)

type token struct {
	word  string // upper-cased keyword/identifier; "" for punctuation and literals
	depth int    // parenthesis depth
}

type rawStatement struct {
	text   string
	tokens []token
}

// Analyze splits sql into statements and classifies each one.
func Analyze(sql string) []domain.StatementCheck {
	statements := split(sql)
	checks := make([]domain.StatementCheck, 0, len(statements))
	for i, statement := range statements {
		check := classify(statement.tokens)
		check.Index = i
		check.Text = statement.text
		checks = append(checks, check)
	}
	return checks
}

// Statements splits sql into its statements, trimmed and without their
// semicolons, leaving out empty ones and ones that are only comments.
func Statements(sql string) []string {
	statements := split(sql)
	texts := make([]string, 0, len(statements))
	for _, statement := range statements {
		texts = append(texts, statement.text)
	}
	return texts
}

func split(sql string) []rawStatement {
	runes := []rune(sql)
	var statements []rawStatement
	start := 0
	depth := 0
	var tokens []token

	flush := func(end int) {
		text := strings.TrimSpace(string(runes[start:end]))
		if text != "" && len(tokens) > 0 {
			statements = append(statements, rawStatement{text: text, tokens: tokens})
		}
		tokens = nil
		depth = 0
	}

	for i := 0; i < len(runes); {
		r := runes[i]
		switch {
		case r == '-' && peek(runes, i+1) == '-':
			for i < len(runes) && runes[i] != '\n' {
				i++
			}
		case r == '/' && peek(runes, i+1) == '*':
			i = skipBlockComment(runes, i)
		case r == '\'':
			escapes := i > 0 && (runes[i-1] == 'e' || runes[i-1] == 'E') && (i < 2 || !isIdentRune(runes[i-2]))
			i = skipQuoted(runes, i, '\'', escapes)
			tokens = append(tokens, token{depth: depth})
		case r == '"':
			i = skipQuoted(runes, i, '"', false)
			tokens = append(tokens, token{word: `"`, depth: depth}) // quoted identifier: never a keyword
		case r == '$' && (i == 0 || !isIdentRune(runes[i-1])):
			if end, ok := skipDollarQuoted(runes, i); ok {
				i = end
				tokens = append(tokens, token{depth: depth})
			} else {
				i++ // positional parameter such as $1
			}
		case r == '(':
			depth++
			i++
		case r == ')':
			if depth > 0 {
				depth--
			}
			i++
		case r == ';':
			flush(i)
			i++
			start = i
		case isIdentStart(r):
			j := i
			for j < len(runes) && isIdentRune(runes[j]) {
				j++
			}
			tokens = append(tokens, token{word: strings.ToUpper(string(runes[i:j])), depth: depth})
			i = j
		default:
			i++
		}
	}
	flush(len(runes))
	return statements
}

func peek(runes []rune, i int) rune {
	if i < len(runes) {
		return runes[i]
	}
	return 0
}

func isIdentStart(r rune) bool { return r == '_' || unicode.IsLetter(r) }
func isIdentRune(r rune) bool {
	return r == '_' || r == '$' || unicode.IsLetter(r) || unicode.IsDigit(r)
}

func skipBlockComment(runes []rune, i int) int {
	nesting := 0
	for i < len(runes) {
		if runes[i] == '/' && peek(runes, i+1) == '*' {
			nesting++
			i += 2
			continue
		}
		if runes[i] == '*' && peek(runes, i+1) == '/' {
			nesting--
			i += 2
			if nesting == 0 {
				return i
			}
			continue
		}
		i++
	}
	return i
}

func skipQuoted(runes []rune, i int, quote rune, backslashEscapes bool) int {
	i++ // opening quote
	for i < len(runes) {
		switch {
		case backslashEscapes && runes[i] == '\\':
			i += 2
		case runes[i] == quote && peek(runes, i+1) == quote:
			i += 2 // doubled quote
		case runes[i] == quote:
			return i + 1
		default:
			i++
		}
	}
	return i
}

// skipDollarQuoted skips $tag$ ... $tag$ starting at runes[i] == '$'.
func skipDollarQuoted(runes []rune, i int) (int, bool) {
	j := i + 1
	if j < len(runes) && unicode.IsDigit(runes[j]) {
		return i, false
	}
	for j < len(runes) && runes[j] != '$' {
		if !(runes[j] == '_' || unicode.IsLetter(runes[j]) || unicode.IsDigit(runes[j])) {
			return i, false
		}
		j++
	}
	if j >= len(runes) {
		return i, false
	}
	tag := string(runes[i : j+1])
	rest := string(runes[j+1:])
	end := strings.Index(rest, tag)
	if end < 0 {
		return len(runes), true // unterminated: swallow the rest
	}
	return j + 1 + len([]rune(rest[:end])) + len([]rune(tag)), true
}

var dmlKinds = map[string]domain.StatementKind{
	"INSERT": domain.StatementInsert,
	"UPDATE": domain.StatementUpdate,
	"DELETE": domain.StatementDelete,
	"MERGE":  domain.StatementMerge,
}

func classify(tokens []token) domain.StatementCheck {
	first := tokens[0].word
	switch first {
	case "SELECT":
		if hasTopLevel(tokens, "INTO") {
			return write(domain.StatementCreate, false, "SELECT INTO creates a table")
		}
		return read()
	case "VALUES", "TABLE", "SHOW", "FETCH":
		return read()
	case "WITH":
		return classifyWith(tokens)
	case "EXPLAIN":
		return classifyExplain(tokens)
	case "INSERT", "MERGE":
		return write(dmlKinds[first], false, "")
	case "UPDATE", "DELETE":
		return classifyUpdateDelete(dmlKinds[first], tokens, 1)
	case "TRUNCATE":
		return write(domain.StatementTruncate, true, "TRUNCATE removes every row")
	case "DROP":
		return write(domain.StatementDrop, true, "DROP removes the object and its data")
	case "ALTER":
		return write(domain.StatementAlter, true, "ALTER changes the schema")
	case "CREATE":
		return write(domain.StatementCreate, false, "")
	case "BEGIN", "START", "COMMIT", "END", "ROLLBACK", "ABORT", "SAVEPOINT", "RELEASE",
		"SET", "RESET", "DISCARD", "LISTEN", "UNLISTEN", "DECLARE", "CLOSE", "MOVE", "DEALLOCATE":
		return domain.StatementCheck{Kind: domain.StatementSession}
	default:
		// COPY, CALL, DO, GRANT, VACUUM, REFRESH, COMMENT, ... and anything unknown:
		// treat as a write so it is never run unannounced on a read-only connection.
		return write(domain.StatementOther, false, "")
	}
}

func read() domain.StatementCheck {
	return domain.StatementCheck{Kind: domain.StatementRead}
}

func write(kind domain.StatementKind, risky bool, reason string) domain.StatementCheck {
	return domain.StatementCheck{Kind: kind, Write: true, Risky: risky, Reason: reason}
}

func classifyUpdateDelete(kind domain.StatementKind, tokens []token, from int) domain.StatementCheck {
	check := write(kind, false, "")
	if !hasTopLevel(tokens[from:], "WHERE") {
		check.Risky = true
		check.Reason = "no WHERE clause: affects every row in the table"
	}
	return check
}

// classifyWith handles WITH ... <main statement>, including data-modifying CTEs.
func classifyWith(tokens []token) domain.StatementCheck {
	for i, tok := range tokens {
		if tok.depth != 0 {
			continue
		}
		switch tok.word {
		case "UPDATE", "DELETE":
			if prev := tokens[i-1]; prev.word == "ON" || prev.word == "FOR" {
				continue // ON DELETE / FOR UPDATE are not statements
			}
			return classifyUpdateDelete(dmlKinds[tok.word], tokens, i+1)
		case "INSERT", "MERGE":
			return write(dmlKinds[tok.word], false, "")
		case "SELECT", "VALUES", "TABLE":
			if kind, unfiltered, ok := nestedDML(tokens); ok {
				if unfiltered {
					return write(kind, true, "a WITH clause modifies every row in a table (no WHERE clause)")
				}
				return write(kind, false, "a WITH clause modifies data")
			}
			return read()
		}
	}
	return write(domain.StatementOther, false, "")
}

// nestedDML finds a data-modifying statement inside a CTE. unfiltered reports
// an UPDATE or DELETE with no WHERE clause at its own nesting level.
func nestedDML(tokens []token) (kind domain.StatementKind, unfiltered bool, ok bool) {
	for i, tok := range tokens {
		if tok.depth == 0 {
			continue
		}
		kind, ok := dmlKinds[tok.word]
		if !ok || (i > 0 && (tokens[i-1].word == "ON" || tokens[i-1].word == "FOR")) {
			continue
		}
		if kind == domain.StatementUpdate || kind == domain.StatementDelete {
			hasWhere := false
			for _, next := range tokens[i+1:] {
				if next.depth < tok.depth {
					break
				}
				if next.depth == tok.depth && next.word == "WHERE" {
					hasWhere = true
					break
				}
			}
			return kind, !hasWhere, true
		}
		return kind, false, true
	}
	return "", false, false
}

// classifyExplain: plain EXPLAIN only plans; EXPLAIN ANALYZE executes the statement.
func classifyExplain(tokens []token) domain.StatementCheck {
	analyze := false
	for i, tok := range tokens[1:] {
		if tok.word == "ANALYZE" || tok.word == "ANALYSE" {
			analyze = true
			continue
		}
		if tok.depth == 0 {
			switch tok.word {
			case "SELECT", "WITH", "INSERT", "UPDATE", "DELETE", "MERGE", "VALUES", "TABLE", "CREATE", "EXECUTE", "DECLARE":
				if !analyze {
					return read()
				}
				return classify(tokens[i+1:])
			}
		}
	}
	return read()
}

func hasTopLevel(tokens []token, word string) bool {
	for _, tok := range tokens {
		if tok.depth == 0 && tok.word == word {
			return true
		}
	}
	return false
}
