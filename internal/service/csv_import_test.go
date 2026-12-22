package service

import (
	"os"
	"path/filepath"
	"testing"

	"dbx/internal/domain"
)

func writeCSV(t *testing.T, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "data.csv")
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestDetectDelimiter(t *testing.T) {
	cases := map[string]rune{
		"a,b,c\n1,2,3":          ',',
		"a;b;c\n1;2;3":          ';',
		"a\tb\tc":               '\t',
		"a|b":                   '|',
		`"x;y",b,c` + "\n1,2,3": ',', // a delimiter inside quotes doesn't count
		"single":                ',',
	}
	for head, want := range cases {
		if got := detectDelimiter(head); got != want {
			t.Errorf("detectDelimiter(%q) = %q, want %q", head, got, want)
		}
	}
}

func TestPreviewCSV(t *testing.T) {
	service := &QueryService{}
	path := writeCSV(t, "\uFEFFname;email\nAda;ada@x.test\nBob\n\"Multi\nline\";m@x.test;extra\n")

	preview, err := service.PreviewCSV(path, domain.CSVOptions{HasHeader: true})
	if err != nil {
		t.Fatalf("PreviewCSV: %v", err)
	}
	if preview.Delimiter != ";" || preview.RowCount != 3 {
		t.Fatalf("unexpected preview: %+v", preview)
	}
	// The BOM is skipped, and a wider row adds a generic header.
	if len(preview.Headers) != 3 || preview.Headers[0] != "name" || preview.Headers[2] != "Column 3" {
		t.Fatalf("unexpected headers: %q", preview.Headers)
	}
	if preview.Rows[2][0] != "Multi\nline" || len(preview.Rows[1]) != 1 {
		t.Fatalf("unexpected rows: %q", preview.Rows)
	}

	noHeader, err := service.PreviewCSV(path, domain.CSVOptions{Delimiter: ";"})
	if err != nil || noHeader.RowCount != 4 || noHeader.Headers[0] != "Column 1" {
		t.Fatalf("without a header: %+v (err %v)", noHeader, err)
	}
}

func TestValidateCSVMapping(t *testing.T) {
	if validateCSVMapping(nil) == nil {
		t.Errorf("an empty mapping should be refused")
	}
	if validateCSVMapping([]domain.CSVColumnMapping{{CSVIndex: 0, Column: "a"}, {CSVIndex: 1, Column: "a"}}) == nil {
		t.Errorf("a column mapped twice should be refused")
	}
	if err := validateCSVMapping([]domain.CSVColumnMapping{{CSVIndex: 1, Column: "a"}, {CSVIndex: 0, Column: "b"}}); err != nil {
		t.Errorf("a valid mapping was refused: %v", err)
	}
}
