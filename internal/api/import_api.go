package api

import (
	"context"

	"dbx/internal/domain"
	"dbx/internal/service"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// ImportAPI loads CSV files into tables.
type ImportAPI struct {
	service *service.QueryService
	ctx     func() context.Context
}

func NewImportAPI(service *service.QueryService, ctx func() context.Context) *ImportAPI {
	return &ImportAPI{service: service, ctx: ctx}
}

// ChooseCSVFile asks for a file to import; empty when the dialog was cancelled.
func (a *ImportAPI) ChooseCSVFile() (string, error) {
	return runtime.OpenFileDialog(a.ctx(), runtime.OpenDialogOptions{
		Title: "Import CSV",
		Filters: []runtime.FileFilter{
			{DisplayName: "CSV and text files (*.csv, *.tsv, *.txt)", Pattern: "*.csv;*.tsv;*.txt"},
			{DisplayName: "All files (*.*)", Pattern: "*.*"},
		},
	})
}

// PreviewCSV reads the start of a CSV file and counts its rows.
func (a *ImportAPI) PreviewCSV(path string, options domain.CSVOptions) (domain.CSVPreview, error) {
	return a.service.PreviewCSV(path, options)
}

// ImportCSV loads a CSV file into a table in one transaction, or with DryRun
// checks every row and keeps nothing.
func (a *ImportAPI) ImportCSV(req domain.ImportCSVRequest) (domain.ImportCSVResult, error) {
	return a.service.ImportCSV(context.Background(), req)
}
