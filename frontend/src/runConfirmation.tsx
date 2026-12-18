import { useEffect, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { domain } from '../wailsjs/go/models';
import { EnvironmentBadge, environmentLabel, type Environment } from './environment';

export type RunConfirmationRequest = {
  check: domain.RunCheck;
  profileName: string;
  database: string;
};

const PREVIEW_COLUMN_LIMIT = 8;

const kindLabels: Record<string, string> = {
  insert: 'INSERT',
  update: 'UPDATE',
  delete: 'DELETE',
  merge: 'MERGE',
  truncate: 'TRUNCATE',
  drop: 'DROP',
  alter: 'ALTER',
  create: 'CREATE',
  other: 'Statement',
};

export function RunConfirmationDialog({
  request,
  onConfirm,
  onCancel,
}: {
  request: RunConfirmationRequest;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const environment = request.check.environment as Environment;
  const writes = request.check.statements.filter((statement) => statement.write);

  useEffect(() => {
    cancelRef.current?.focus(); // the safe choice is the default
  }, []);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onCancel]);

  return (
    <div className="modal-backdrop" role="presentation">
      <div className={`run-confirmation env-${environment}`} role="alertdialog" aria-modal="true" aria-labelledby="run-confirmation-title">
        <header>
          <AlertTriangle size={18} strokeWidth={2} />
          <h2 id="run-confirmation-title">
            Confirm changes on {request.profileName}
          </h2>
          <EnvironmentBadge environment={environment} />
        </header>
        <p className="run-confirmation-intro">
          {writes.length === 1 ? 'This query modifies' : `These ${writes.length} statements modify`} the{' '}
          <strong>{request.database}</strong> database on a {environmentLabel(environment)} connection.
          Row counts come from a dry run that was rolled back.
        </p>

        <ol className="run-confirmation-statements">
          {writes.map((statement) => (
            <StatementSummary key={statement.index} statement={statement} />
          ))}
        </ol>

        <footer>
          <button type="button" ref={cancelRef} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="danger" onClick={onConfirm}>
            {environment === 'prod' ? 'Run on Prod' : 'Run'}
          </button>
        </footer>
      </div>
    </div>
  );
}

function StatementSummary({ statement }: { statement: domain.StatementCheck }) {
  const dryRun = statement.dryRun;
  return (
    <li className={statement.risky ? 'risky' : ''}>
      <div className="statement-heading">
        <span className={`statement-kind ${statement.kind}`}>{kindLabels[statement.kind] ?? statement.kind}</span>
        {dryRun && <span className="statement-impact">{impactText(statement.kind, dryRun)}</span>}
        {statement.reason && <span className="statement-reason">{statement.reason}</span>}
      </div>
      <pre className="statement-sql">{statement.text}</pre>
      {dryRun?.error && <div className="statement-note error">Dry run failed: {dryRun.error}</div>}
      {dryRun?.note && <div className="statement-note">{dryRun.note}</div>}
      {dryRun && dryRun.previewRows.length > 0 && <PreviewTable dryRun={dryRun} />}
    </li>
  );
}

function impactText(kind: string, dryRun: domain.DryRunResult) {
  if (dryRun.error && !dryRun.estimated) {
    return 'Rows affected unknown';
  }
  const count = dryRun.rowsAffected.toLocaleString();
  const rows = dryRun.rowsAffected === 1 ? 'row' : 'rows';
  const verb = ({ insert: 'insert', update: 'update', delete: 'delete', merge: 'change' } as Record<string, string>)[kind] ?? 'affect';
  return dryRun.estimated ? `Would ${verb} about ${count} ${rows} (estimate)` : `Would ${verb} ${count} ${rows}`;
}

function PreviewTable({ dryRun }: { dryRun: domain.DryRunResult }) {
  const columns = dryRun.preview.columns.slice(0, PREVIEW_COLUMN_LIMIT);
  const hiddenColumns = dryRun.preview.columns.length - columns.length;
  const shownRows = dryRun.previewRows.length;
  return (
    <div className="statement-preview">
      <div className="statement-preview-caption">
        {shownRows < dryRun.rowsAffected ? `First ${shownRows} affected rows` : 'Affected rows'}
        {hiddenColumns > 0 && ` (${hiddenColumns} more columns not shown)`}
      </div>
      <div className="statement-preview-scroll">
        <table>
          <thead>
            <tr>
              {columns.map((column, columnIndex) => (
                <th key={columnIndex}>{column.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {dryRun.previewRows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {columns.map((_, columnIndex) => (
                  <td key={columnIndex}>{formatPreviewCell(row[columnIndex])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function formatPreviewCell(value: unknown) {
  if (value === null || value === undefined) {
    return <span className="null-cell">NULL</span>;
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}
