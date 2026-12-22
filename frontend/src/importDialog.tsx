import { useEffect, useMemo, useState } from 'react';
import { FileUp, FolderOpen, LoaderCircle, TriangleAlert } from 'lucide-react';
import { domain } from '../wailsjs/go/models';
import { ChooseCSVFile, ImportCSV, PreviewCSV } from '../wailsjs/go/api/ImportAPI';
import { Dialog } from './components/Dialog';
import { Select } from './components/Select';
import { formatError } from './format';

export type ImportTarget = {
  profileID: string;
  profileName: string;
  prod: boolean;
  database: string;
  schema: string;
  table: string;
  columns: domain.TableColumnInfo[];
};

const PREVIEW_ROWS = 5;
const NOT_IMPORTED = '-1';

const DELIMITERS = [
  { value: '', label: 'Detect' },
  { value: ',', label: 'Comma ( , )' },
  { value: ';', label: 'Semicolon ( ; )' },
  { value: '\t', label: 'Tab' },
  { value: '|', label: 'Pipe ( | )' },
];

/**
 * Imports a CSV file into a table: pick the file, map its columns to the
 * table's, check it with a dry run (every row loaded and rolled back), then import
 * in one transaction.
 */
export function ImportDialog({ target, onClose, onImported }: {
  target: ImportTarget;
  onClose: () => void;
  onImported: (rows: number) => void;
}) {
  const [path, setPath] = useState('');
  const [options, setOptions] = useState<domain.CSVOptions>(() => domain.CSVOptions.createFrom({ delimiter: '', hasHeader: true, emptyAsNull: true }));
  const [preview, setPreview] = useState<domain.CSVPreview | null>(null);
  const [previewError, setPreviewError] = useState('');
  // Table column → CSV column index, or -1 when it isn't imported (it takes its default).
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [result, setResult] = useState<domain.ImportCSVResult | null>(null);
  const [busy, setBusy] = useState<'' | 'choosing' | 'reading' | 'dry-run' | 'import'>('');

  // Generated columns can't be written.
  const columns = useMemo(() => target.columns.filter((column) => !column.generated), [target.columns]);

  async function chooseFile() {
    setBusy('choosing');
    try {
      const chosen = await ChooseCSVFile();
      if (chosen) {
        setPath(chosen);
      } else if (!path) {
        onClose(); // cancelled before any file was picked
      }
    } catch (err) {
      setPreviewError(formatError(err));
    } finally {
      setBusy('');
    }
  }

  useEffect(() => {
    void chooseFile();
    // Only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Read the file again whenever it or how to read it changes, and match columns by name.
  useEffect(() => {
    if (!path) {
      return;
    }
    let canceled = false;
    setBusy('reading');
    setResult(null);
    PreviewCSV(path, options)
      .then((next) => {
        if (canceled) {
          return;
        }
        setPreview(next);
        setPreviewError('');
        setMapping(autoMap(columns, next, options.hasHeader));
      })
      .catch((err) => {
        if (!canceled) {
          setPreview(null);
          setPreviewError(formatError(err));
        }
      })
      .finally(() => {
        if (!canceled) {
          setBusy('');
        }
      });
    return () => {
      canceled = true;
    };
  }, [path, options, columns]);

  const mapped = columns.filter((column) => (mapping[column.name] ?? -1) >= 0);
  const missingRequired = columns.filter((column) => (mapping[column.name] ?? -1) < 0 && isRequired(column));
  const csvOptions = (preview?.headers ?? []).map((header, index) => ({
    value: String(index),
    label: `${header}${preview?.rows[0]?.[index] ? `  (e.g. ${truncate(preview.rows[0][index], 24)})` : ''}`,
  }));

  async function run(dryRun: boolean) {
    if (!preview) {
      return;
    }
    setBusy(dryRun ? 'dry-run' : 'import');
    setResult(null);
    try {
      const next = await ImportCSV(domain.ImportCSVRequest.createFrom({
        profileId: target.profileID,
        database: target.database,
        schema: target.schema,
        table: target.table,
        path,
        options,
        mapping: mapped.map((column) => ({ csvIndex: mapping[column.name], column: column.name })),
        dryRun,
      }));
      setResult(next);
      if (!dryRun && !next.error) {
        onImported(next.rows);
      }
    } catch (err) {
      setResult(domain.ImportCSVResult.createFrom({ dryRun, rows: 0, error: formatError(err), elapsedMs: 0 }));
    } finally {
      setBusy('');
    }
  }

  const rowCount = preview?.rowCount ?? 0;
  const canRun = Boolean(preview) && mapped.length > 0 && rowCount > 0 && !busy;
  const fileName = path.split(/[\\/]/).pop() ?? '';

  return (
    <Dialog
      title={`Import CSV into ${target.schema}.${target.table}`}
      icon={<FileUp size={18} strokeWidth={2} />}
      className="import-dialog"
      onClose={() => !busy.startsWith('import') && onClose()}
      footer={
        <>
          <span className={`import-status${result?.error ? ' failed' : result ? ' ok' : ''}`} role="status">
            {busy === 'dry-run' ? 'Checking every row…'
              : busy === 'import' ? 'Importing…'
              : result?.error ? result.error
              : result?.dryRun ? `Dry run: all ${result.rows.toLocaleString()} rows can be imported. Nothing was kept.`
              : missingRequired.length > 0 ? `Not mapped, and required: ${missingRequired.map((column) => column.name).join(', ')}`
              : ''}
          </span>
          <button type="button" onClick={onClose} disabled={busy === 'import'}>Cancel</button>
          <button type="button" onClick={() => void run(true)} disabled={!canRun} title="Load every row in a transaction that is rolled back: types and constraints are checked, nothing is kept">
            Dry run
          </button>
          <button
            type="button"
            className={target.prod ? 'danger' : 'primary'}
            onClick={() => void run(false)}
            disabled={!canRun}
            title="Import every row in one transaction: all of them, or none if one fails"
          >
            {busy === 'import' ? <LoaderCircle size={14} strokeWidth={2} className="spin" /> : null}
            Import {rowCount.toLocaleString()} {rowCount === 1 ? 'row' : 'rows'}{target.prod ? ' on Prod' : ''}
          </button>
        </>
      }
    >
      <div className="import-file">
        <button type="button" onClick={() => void chooseFile()} disabled={Boolean(busy)}>
          <FolderOpen size={14} strokeWidth={2} /> {path ? 'Choose another file…' : 'Choose a file…'}
        </button>
        <span className="import-path" title={path}>
          {fileName ? `${fileName} · ${rowCount.toLocaleString()} ${rowCount === 1 ? 'row' : 'rows'}` : 'No file chosen'}
        </span>
        {busy === 'reading' ? <LoaderCircle size={14} strokeWidth={2} className="spin" /> : null}
      </div>
      <div className="import-options">
        <label>
          Delimiter
          <Select
            ariaLabel="Delimiter"
            value={options.delimiter}
            options={DELIMITERS.map((option) => (
              option.value === '' && preview && !options.delimiter
                ? { ...option, label: `Detect (${DELIMITERS.find((candidate) => candidate.value === preview.delimiter)?.label ?? preview.delimiter})` }
                : option
            ))}
            onChange={(delimiter) => setOptions(domain.CSVOptions.createFrom({ ...options, delimiter }))}
          />
        </label>
        <label className="import-check">
          <input type="checkbox" checked={options.hasHeader} onChange={(event) => setOptions(domain.CSVOptions.createFrom({ ...options, hasHeader: event.target.checked }))} />
          First row is a header
        </label>
        <label className="import-check">
          <input type="checkbox" checked={options.emptyAsNull} onChange={(event) => setOptions(domain.CSVOptions.createFrom({ ...options, emptyAsNull: event.target.checked }))} />
          Empty values are NULL
        </label>
      </div>
      {previewError ? <div className="import-error"><TriangleAlert size={14} strokeWidth={2} /> {previewError}</div> : null}
      {preview ? (
        <>
          <div className="import-section-title">Columns</div>
          <div className="import-mapping">
            <table>
              <tbody>
                {columns.map((column) => (
                  <tr key={column.name}>
                    <td className="import-column">
                      <strong>{column.name}</strong>
                      <span>{column.dataType}</span>
                      {isRequired(column) ? <span className="import-required">required</span> : null}
                    </td>
                    <td>
                      <Select
                        ariaLabel={`CSV column for ${column.name}`}
                        value={String(mapping[column.name] ?? -1)}
                        options={[{ value: NOT_IMPORTED, label: column.default || column.identity ? '— not imported (default) —' : '— not imported —' }, ...csvOptions]}
                        onChange={(value) => {
                          setResult(null);
                          setMapping((current) => ({ ...current, [column.name]: Number(value) }));
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="import-section-title">Preview (first {Math.min(PREVIEW_ROWS, preview.rows.length)} of {rowCount.toLocaleString()} rows)</div>
          <div className="import-preview">
            {mapped.length === 0 ? (
              <div className="import-empty">Map at least one column.</div>
            ) : (
              <table>
                <thead>
                  <tr>{mapped.map((column) => <th key={column.name}>{column.name}</th>)}</tr>
                </thead>
                <tbody>
                  {preview.rows.slice(0, PREVIEW_ROWS).map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {mapped.map((column) => {
                        const value = row[mapping[column.name]] ?? '';
                        return (
                          <td key={column.name}>
                            {value === '' && options.emptyAsNull ? <span className="null-cell">NULL</span> : value}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      ) : null}
    </Dialog>
  );
}

/** NOT NULL with no default: the import fails unless a CSV column fills it. */
function isRequired(column: domain.TableColumnInfo) {
  return !column.nullable && !column.default && !column.identity;
}

/**
 * Maps each table column to the CSV column of the same name (ignoring case,
 * spaces and underscores). Without a header, columns are matched by position
 * when the counts agree, leaving identity columns out.
 */
function autoMap(columns: domain.TableColumnInfo[], preview: domain.CSVPreview, hasHeader: boolean) {
  const mapping: Record<string, number> = {};
  if (hasHeader) {
    const normalized = preview.headers.map(normalizeName);
    columns.forEach((column) => {
      mapping[column.name] = normalized.indexOf(normalizeName(column.name));
    });
    return mapping;
  }
  const fillable = columns.filter((column) => !column.identity);
  fillable.forEach((column, index) => {
    mapping[column.name] = fillable.length === preview.headers.length ? index : -1;
  });
  return mapping;
}

function normalizeName(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function truncate(text: string, length: number) {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}
