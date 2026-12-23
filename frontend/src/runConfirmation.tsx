import { useEffect, useRef } from 'react';
import { AlertTriangle, FlaskConical } from 'lucide-react';
import { domain } from '../wailsjs/go/models';
import { EnvironmentBadge, environmentLabel, type Environment } from './environment';

export type RunConfirmationRequest = {
  check: domain.RunCheck;
  profileName: string;
  database: string;
  // Asked for by the user (Dry run) rather than required before a run.
  dryRun?: boolean;
  // The tab has an open manual-commit transaction, which the dry run can't see.
  inTransaction?: boolean;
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
          {request.dryRun ? <FlaskConical size={18} strokeWidth={2} /> : <AlertTriangle size={18} strokeWidth={2} />}
          <h2 id="run-confirmation-title">
            {request.dryRun ? `Dry run on ${request.profileName}` : `Confirm changes on ${request.profileName}`}
          </h2>
          <EnvironmentBadge environment={environment} />
        </header>
        {request.dryRun ? (
          <p className="run-confirmation-intro">
            Nothing was changed: {writes.length === 1 ? 'the statement' : `the ${writes.length} statements`} ran in a
            transaction on the <strong>{request.database}</strong> database that was rolled back. Sequences still
            advance and triggers still run in a dry run.
            {request.inTransaction && ' The dry run used its own session, so it doesn\'t see the uncommitted changes in this tab\'s transaction.'}
          </p>
        ) : (
          <p className="run-confirmation-intro">
            {writes.length === 1 ? 'This query modifies' : `These ${writes.length} statements modify`} the{' '}
            <strong>{request.database}</strong> database on a {environmentLabel(environment)} connection.
            Row counts come from a dry run that was rolled back.
          </p>
        )}

        <ol className="run-confirmation-statements">
          {writes.map((statement) => (
            <StatementSummary key={statement.index} statement={statement} dryRunMode={Boolean(request.dryRun)} />
          ))}
        </ol>

        <footer>
          <button type="button" ref={cancelRef} onClick={onCancel}>
            {request.dryRun ? 'Close' : 'Cancel'}
          </button>
          <button type="button" className="danger" onClick={onConfirm}>
            {environment === 'prod' ? 'Run on Prod' : 'Run'}
          </button>
        </footer>
      </div>
    </div>
  );
}

function StatementSummary({ statement, dryRunMode }: { statement: domain.StatementCheck; dryRunMode: boolean }) {
  const dryRun = statement.dryRun;
  return (
    <li className={statement.risky ? 'risky' : ''}>
      <div className="statement-heading">
        <span className={`statement-kind ${statement.kind}`}>{kindLabels[statement.kind] ?? statement.kind}</span>
        {dryRun && <span className="statement-impact">{impactText(statement.kind, dryRun)}</span>}
        {statement.reason && <span className="statement-reason">{statement.reason}</span>}
      </div>
      <pre className="statement-sql">{statement.text}</pre>
      {!dryRun && dryRunMode && (
        <div className="statement-note">Not dry-run: only INSERT, UPDATE, DELETE and MERGE are. Running it really changes the database.</div>
      )}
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
  const before = dryRun.previewBefore?.length ? dryRun.previewBefore : null;
  const changed = (rowIndex: number, columnIndex: number) => {
    const old = before?.[rowIndex];
    return Boolean(old) && !samePreviewValue(old![columnIndex], dryRun.previewRows[rowIndex][columnIndex]);
  };
  // With old values, show the columns that change (and the first one, which
  // usually names the row) rather than the first few.
  let columnIndexes = dryRun.preview.columns.map((_, index) => index);
  let hiddenNote = '';
  if (before) {
    const changing = columnIndexes.filter((index) => index === 0
      || dryRun.previewRows.some((_, rowIndex) => changed(rowIndex, index)));
    const unchanged = columnIndexes.length - changing.length;
    columnIndexes = changing;
    hiddenNote = unchanged > 0 ? ` (${unchanged} unchanged ${unchanged === 1 ? 'column' : 'columns'} not shown)` : '';
  }
  const hiddenColumns = columnIndexes.length - PREVIEW_COLUMN_LIMIT;
  columnIndexes = columnIndexes.slice(0, PREVIEW_COLUMN_LIMIT);
  if (hiddenColumns > 0) {
    hiddenNote = ` (${hiddenColumns} more columns not shown)`;
  }
  const shownRows = dryRun.previewRows.length;
  return (
    <div className={`statement-preview${before ? ' with-before' : ''}`}>
      <div className="statement-preview-caption">
        {shownRows < dryRun.rowsAffected ? `First ${shownRows} affected rows` : 'Affected rows'}
        {before && ', old → new values'}
        {hiddenNote}
      </div>
      <div className="statement-preview-scroll">
        <table>
          <thead>
            <tr>
              {columnIndexes.map((columnIndex) => (
                <th key={columnIndex}>{dryRun.preview.columns[columnIndex].name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {dryRun.previewRows.map((row, rowIndex) => {
              const keyChanged = Boolean(before) && !before![rowIndex];
              return (
                <tr key={rowIndex} title={keyChanged ? 'This row\'s key changes too, so its old values could not be matched: new values only.' : undefined}>
                  {columnIndexes.map((columnIndex) => (
                    <td key={columnIndex}>
                      {changed(rowIndex, columnIndex) ? (
                        <>
                          <span className="preview-old">{formatPreviewCell(before![rowIndex]![columnIndex])}</span>
                          <span className="preview-arrow" aria-label="becomes"> → </span>
                          <span className="preview-new">{formatPreviewCell(row[columnIndex])}</span>
                        </>
                      ) : (
                        <span className={keyChanged ? 'preview-new' : undefined}>{formatPreviewCell(row[columnIndex])}</span>
                      )}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function samePreviewValue(a: unknown, b: unknown) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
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
