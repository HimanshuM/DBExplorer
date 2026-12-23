package sqlsafety

import (
	"strings"
	"unicode"
)

// UpdateTarget reads the table an UPDATE statement changes, as written: the
// table (possibly schema-qualified and quoted) and the name its columns are
// referred to by (its alias, or else the table). ok is false for anything
// else: another kind of statement, an UPDATE inside WITH, or one that already
// has a RETURNING clause.
func UpdateTarget(statement string) (table, ref string, ok bool) {
	statements := split(statement)
	if len(statements) != 1 {
		return "", "", false
	}
	tokens := statements[0].tokens
	if tokens[0].word != "UPDATE" || hasTopLevel(tokens, "RETURNING") {
		return "", "", false
	}

	s := &scanner{runes: []rune(statements[0].text)}
	if !strings.EqualFold(s.word(), "UPDATE") {
		return "", "", false
	}
	start := s.skipSpace()
	if next := s.peekWord(); strings.EqualFold(next, "ONLY") {
		s.word()
		start = s.skipSpace()
	}
	if !s.qualifiedName() {
		return "", "", false
	}
	table = string(s.runes[start:s.pos])
	ref = table
	s.skipSpace()
	if s.peek() == '*' {
		s.pos++
	}

	s.skipSpace()
	if strings.EqualFold(s.peekWord(), "AS") {
		s.word()
		s.skipSpace()
	}
	if next := s.peekWord(); next != "" && !strings.EqualFold(next, "SET") {
		aliasStart := s.pos
		if !s.identifier() {
			return "", "", false
		}
		ref = string(s.runes[aliasStart:s.pos])
	}
	s.skipSpace()
	if !strings.EqualFold(s.peekWord(), "SET") {
		return "", "", false
	}
	return table, ref, true
}

type scanner struct {
	runes []rune
	pos   int
}

func (s *scanner) peek() rune { return peek(s.runes, s.pos) }

// skipSpace skips whitespace and comments and returns the new position.
func (s *scanner) skipSpace() int {
	for s.pos < len(s.runes) {
		switch r := s.runes[s.pos]; {
		case unicode.IsSpace(r):
			s.pos++
		case r == '-' && peek(s.runes, s.pos+1) == '-':
			for s.pos < len(s.runes) && s.runes[s.pos] != '\n' {
				s.pos++
			}
		case r == '/' && peek(s.runes, s.pos+1) == '*':
			s.pos = skipBlockComment(s.runes, s.pos)
		default:
			return s.pos
		}
	}
	return s.pos
}

// peekWord returns the unquoted word at the position (after space), or "".
func (s *scanner) peekWord() string {
	s.skipSpace()
	end := s.pos
	if end < len(s.runes) && isIdentStart(s.runes[end]) {
		for end < len(s.runes) && isIdentRune(s.runes[end]) {
			end++
		}
	}
	return string(s.runes[s.pos:end])
}

func (s *scanner) word() string {
	word := s.peekWord()
	s.pos += len([]rune(word))
	return word
}

// identifier consumes a plain or double-quoted identifier.
func (s *scanner) identifier() bool {
	s.skipSpace()
	if s.peek() == '"' {
		end := skipQuoted(s.runes, s.pos, '"', false)
		if end > len(s.runes) || s.runes[end-1] != '"' || end-s.pos < 3 {
			return false
		}
		s.pos = end
		return true
	}
	return s.word() != ""
}

// qualifiedName consumes identifier(.identifier)*, with no space around dots.
func (s *scanner) qualifiedName() bool {
	if !s.identifier() {
		return false
	}
	for s.peek() == '.' {
		s.pos++
		if s.peek() != '"' && !isIdentStart(s.peek()) {
			return false
		}
		if !s.identifier() {
			return false
		}
	}
	return true
}
