package service

import (
	"bufio"
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"dbx/internal/domain"
	"dbx/internal/driver"

	"github.com/jackc/pgx/v5/pgconn"
)

const csvPreviewRows = 50

var csvDelimiters = []rune{',', ';', '\t', '|'}

// PreviewCSV reads the start of a CSV file and counts its rows.
func (s *QueryService) PreviewCSV(path string, options domain.CSVOptions) (domain.CSVPreview, error) {
	file, err := os.Open(path)
	if err != nil {
		return domain.CSVPreview{}, fmt.Errorf("open %s: %w", path, err)
	}
	defer file.Close()

	reader, delimiter, err := newCSVReader(file, options.Delimiter)
	if err != nil {
		return domain.CSVPreview{}, err
	}
	preview := domain.CSVPreview{Path: path, Delimiter: string(delimiter), Headers: []string{}, Rows: [][]string{}}
	width := 0
	first := true
	for {
		record, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return domain.CSVPreview{}, fmt.Errorf("read %s: %w", path, err)
		}
		if first && options.HasHeader {
			first = false
			preview.Headers = append([]string{}, record...)
			width = max(width, len(record))
			continue
		}
		first = false
		width = max(width, len(record))
		if len(preview.Rows) < csvPreviewRows {
			preview.Rows = append(preview.Rows, append([]string{}, record...))
		}
		preview.RowCount++
	}
	for len(preview.Headers) < width {
		preview.Headers = append(preview.Headers, fmt.Sprintf("Column %d", len(preview.Headers)+1))
	}
	return preview, nil
}

// ImportCSV loads the mapped CSV columns into the table with COPY, in one
// transaction: every row goes in, or (on the first bad row) none does. A dry run
// does the same and rolls back. Problems with the data come back in the result.
func (s *QueryService) ImportCSV(ctx context.Context, req domain.ImportCSVRequest) (domain.ImportCSVResult, error) {
	result := domain.ImportCSVResult{DryRun: req.DryRun}
	if err := validateCSVMapping(req.Mapping); err != nil {
		return result, err
	}
	conn, _, err := s.getOrOpenConn(ctx, req.ProfileID)
	if err != nil {
		return result, err
	}
	copier, ok := conn.QueryRunner().(driver.CSVCopier)
	if !ok {
		return result, fmt.Errorf("this connection can't import CSV")
	}
	file, err := os.Open(req.Path)
	if err != nil {
		return result, fmt.Errorf("open %s: %w", req.Path, err)
	}
	defer file.Close()
	reader, _, err := newCSVReader(file, req.Options.Delimiter)
	if err != nil {
		return result, err
	}

	columns := make([]string, len(req.Mapping))
	for i, mapping := range req.Mapping {
		columns[i] = quoteIdent(mapping.Column)
	}
	copySQL := fmt.Sprintf("COPY %s.%s (%s) FROM STDIN WITH (FORMAT csv)",
		quoteIdent(req.Schema), quoteIdent(req.Table), strings.Join(columns, ", "))

	stream := &csvStream{reader: reader, options: req.Options, mapping: req.Mapping}
	pipeReader, pipeWriter := io.Pipe()
	streamed := make(chan struct{})
	go func() {
		defer close(streamed)
		pipeWriter.CloseWithError(stream.writeTo(pipeWriter))
	}()

	started := time.Now()
	rows, err := copier.CopyCSV(ctx, req.Database, copySQL, pipeReader, req.DryRun)
	_ = pipeReader.CloseWithError(io.ErrClosedPipe) // stops the writer if COPY ended early
	<-streamed                                      // its line numbers are complete now
	result.ElapsedMs = time.Since(started).Milliseconds()
	if err != nil {
		result.Error, result.ErrorLine = stream.describe(err)
		return result, nil
	}
	result.Rows = rows
	return result, nil
}

// csvStream turns the file's records into the CSV text COPY reads: only the
// mapped columns, every value quoted, and an unquoted empty field for NULL.
type csvStream struct {
	reader  *csv.Reader
	options domain.CSVOptions
	mapping []domain.CSVColumnMapping
	// For each record sent, its line in the file. Postgres numbers COPY's lines
	// by record (a quoted value spanning lines still counts once).
	fileLines []int
}

func (s *csvStream) writeTo(out io.Writer) error {
	writer := bufio.NewWriterSize(out, 64*1024)
	first := true
	var line strings.Builder
	for {
		record, err := s.reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		if first && s.options.HasHeader {
			first = false
			continue
		}
		first = false
		fileLine, _ := s.reader.FieldPos(0)

		line.Reset()
		for i, mapping := range s.mapping {
			if i > 0 {
				line.WriteByte(',')
			}
			value := ""
			if mapping.CSVIndex < len(record) {
				value = record[mapping.CSVIndex]
			}
			if value == "" && s.options.EmptyAsNull {
				continue
			}
			line.WriteByte('"')
			line.WriteString(strings.ReplaceAll(value, `"`, `""`))
			line.WriteByte('"')
		}
		line.WriteByte('\n')
		s.fileLines = append(s.fileLines, fileLine)
		if _, err := writer.WriteString(line.String()); err != nil {
			return err
		}
	}
	return writer.Flush()
}

var copyLinePattern = regexp.MustCompile(`\bline (\d+)`)

// describe explains a failed COPY in terms of the file: Postgres numbers the
// lines it was sent, which differ from the file's when it has a header or
// skipped columns.
func (s *csvStream) describe(err error) (string, int) {
	var parseErr *csv.ParseError
	if errors.As(err, &parseErr) {
		return fmt.Sprintf("Line %d of the file can't be read: %v", parseErr.StartLine, parseErr.Err), parseErr.StartLine
	}
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return err.Error(), 0
	}
	message := pgErr.Message
	if pgErr.Detail != "" {
		message += ". " + pgErr.Detail
	}
	match := copyLinePattern.FindStringSubmatch(pgErr.Where)
	if match == nil {
		return message, 0
	}
	copyLine, _ := strconv.Atoi(match[1])
	index := copyLine - 1
	if index < 0 || index >= len(s.fileLines) {
		return message, 0
	}
	column := ""
	if _, after, found := strings.Cut(pgErr.Where, ", column "); found {
		name, _, _ := strings.Cut(after, ":")
		column = fmt.Sprintf(" (column %s)", name)
	}
	return fmt.Sprintf("Line %d%s: %s", s.fileLines[index], column, message), s.fileLines[index]
}

func validateCSVMapping(mapping []domain.CSVColumnMapping) error {
	if len(mapping) == 0 {
		return fmt.Errorf("map at least one CSV column to a table column")
	}
	seen := make(map[string]bool, len(mapping))
	for _, m := range mapping {
		if m.CSVIndex < 0 || m.Column == "" {
			return fmt.Errorf("a column mapping is incomplete")
		}
		if seen[m.Column] {
			return fmt.Errorf("column %q is mapped twice", m.Column)
		}
		seen[m.Column] = true
	}
	return nil
}

// newCSVReader reads CSV with the delimiter given, or the one the first line
// uses most. A UTF-8 byte order mark is skipped.
func newCSVReader(file io.Reader, delimiter string) (*csv.Reader, rune, error) {
	buffered := bufio.NewReaderSize(file, 64*1024)
	if bom, err := buffered.Peek(3); err == nil && string(bom) == "\uFEFF" {
		_, _ = buffered.Discard(3)
	}
	comma := []rune(delimiter)
	var chosen rune
	switch {
	case len(comma) == 1:
		chosen = comma[0]
	case len(comma) == 0:
		head, _ := buffered.Peek(64 * 1024)
		chosen = detectDelimiter(string(head))
	default:
		return nil, 0, fmt.Errorf("the delimiter must be one character")
	}
	reader := csv.NewReader(buffered)
	reader.Comma = chosen
	reader.FieldsPerRecord = -1 // rows may have fewer or more fields
	reader.LazyQuotes = true
	reader.ReuseRecord = false
	return reader, chosen, nil
}

// detectDelimiter picks the candidate that appears most on the first line,
// outside quotes; a comma when none does.
func detectDelimiter(head string) rune {
	firstLine, _, _ := strings.Cut(head, "\n")
	counts := map[rune]int{}
	inQuotes := false
	for _, char := range firstLine {
		if char == '"' {
			inQuotes = !inQuotes
			continue
		}
		if !inQuotes {
			counts[char]++
		}
	}
	best := ','
	for _, candidate := range csvDelimiters {
		if counts[candidate] > counts[best] {
			best = candidate
		}
	}
	return best
}

func quoteIdent(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}
