import { CircleAlert } from 'lucide-react';
import { domain } from '../wailsjs/go/models';
import { ErrorMessage } from './connectionErrors';
import { ResultTable } from './resultTable';
import { type StatementResult } from './types';

/** A run of several statements: a tab per statement, and the chosen one's result. */
export function StatementResults({
  statements,
  active,
  job,
  continueOnError,
  onSelect,
  onContinueOnErrorChange,
  onCopyText,
  onShownRowCountChange,
}: {
  statements: StatementResult[];
  active: number;
  job: domain.JobSummary | null;
  continueOnError: boolean;
  onSelect: (index: number) => void;
  onContinueOnErrorChange: (continueOnError: boolean) => void;
  onCopyText: (text: string, summary: string) => void;
  onShownRowCountChange: (shown: number | null) => void;
}) {
  const current = statements[Math.min(active, statements.length - 1)];
  const canceled = job?.status === 'canceled';

  return (
    <div className="statement-results">
      <div className="statement-strip">
        <div className="statement-tabs" role="tablist" aria-label="Statements">
          {statements.map((statement, index) => (
            <button
              key={statement.summary.resultSetId}
              type="button"
              role="tab"
              aria-selected={statement === current}
              className={`statement-tab${statement === current ? ' active' : ''}${statement.error ? ' failed' : ''}`}
              title={statement.summary.statement}
              onClick={() => onSelect(index)}
            >
              <span className="statement-number">{index + 1}</span>
              {statement.error && <CircleAlert size={12} strokeWidth={2.2} aria-label="failed" />}
              <span>{statementLabel(statement)}</span>
            </button>
          ))}
        </div>
        <label className="statement-continue" title="When a statement fails, run the ones after it anyway (applies to the next run)">
          <input type="checkbox" checked={continueOnError} onChange={(event) => onContinueOnErrorChange(event.target.checked)} />
          Continue after errors
        </label>
      </div>
      {(canceled && job?.error?.message) || job?.notice ? (
        <div className="statement-note" role="status">
          {[canceled ? job?.error?.message : '', job?.notice].filter(Boolean).join(' ')}
        </div>
      ) : null}
      {current.error ? (
        <div className="statement-body">
          <pre className="statement-sql statement-failed-sql">{current.summary.statement}</pre>
          <ErrorMessage message={current.error} />
        </div>
      ) : current.schema && current.rows && current.schema.columns.length > 0 ? (
        <ResultTable
          key={current.summary.resultSetId}
          schema={current.schema}
          rows={current.rows}
          linkSource={job ? { profileID: job.profileId, database: job.database } : undefined}
          onCopyText={onCopyText}
          onShownRowCountChange={onShownRowCountChange}
        />
      ) : (
        <div className="result-placeholder">
          <span className="placeholder-line">{commandSummary(current.summary)}</span>
          <pre className="statement-sql statement-done-sql">{current.summary.statement}</pre>
        </div>
      )}
    </div>
  );
}

/** Which statement to show first: the failed one, else the last that returned rows, else the last. */
export function defaultStatementIndex(statements: StatementResult[]) {
  const failed = statements.findIndex((statement) => statement.error);
  if (failed >= 0) {
    return failed;
  }
  for (let index = statements.length - 1; index >= 0; index -= 1) {
    if ((statements[index].schema?.columns.length ?? 0) > 0) {
      return index;
    }
  }
  return Math.max(0, statements.length - 1);
}

/** A run of several statements: the runner names each one's text in its result set. */
export function isMultiStatementJob(job: domain.JobSummary | null | undefined) {
  return Boolean(job?.resultSets?.some((resultSet) => resultSet.statement));
}

function statementLabel(statement: StatementResult) {
  if (statement.error) {
    return firstKeyword(statement.summary.statement);
  }
  if ((statement.schema?.columns.length ?? 0) > 0 && statement.rows) {
    const count = statement.rows.rowCountKnown ? statement.rows.rowCount : statement.rows.rows.length;
    return `${firstKeyword(statement.summary.statement)} · ${count.toLocaleString()} ${count === 1 ? 'row' : 'rows'}${statement.rows.rowCountKnown ? '' : '+'}`;
  }
  return statement.summary.commandTag || firstKeyword(statement.summary.statement);
}

function commandSummary(summary: domain.ResultSetSummary) {
  const tag = summary.commandTag || 'Done';
  const affects = /^(INSERT|UPDATE|DELETE|MERGE|COPY)\b/.test(tag);
  if (!affects) {
    return `${tag}: completed without rows to show.`;
  }
  return `${tag}: ${summary.rowsAffected.toLocaleString()} ${summary.rowsAffected === 1 ? 'row' : 'rows'} affected.`;
}

function firstKeyword(sql: string | undefined) {
  const word = /[A-Za-z]+/.exec((sql ?? '').replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' '))?.[0] ?? 'Statement';
  return word.toUpperCase();
}
