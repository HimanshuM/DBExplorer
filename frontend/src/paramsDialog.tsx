import { useEffect, useMemo, useRef, useState } from 'react';
import { Braces } from 'lucide-react';
import {
  EMPTY_PARAM_VALUE,
  substituteSQLParams,
  type SQLParam,
  type SQLParamValue,
} from './sqlParams';

export type ParamsRequest = {
  sql: string;
  params: SQLParam[];
  /** The values used last time for this script, by placeholder label. */
  initialValues: Record<string, SQLParamValue>;
};

/** Asks for the values of a query's `:name` and `$1` placeholders before it runs. */
export function ParamsDialog({
  request,
  onRun,
  onCancel,
}: {
  request: ParamsRequest;
  onRun: (values: Record<string, SQLParamValue>) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<Record<string, SQLParamValue>>(() =>
    Object.fromEntries(request.params.map((param) => [param.label, request.initialValues[param.label] ?? EMPTY_PARAM_VALUE])),
  );
  const [showPreview, setShowPreview] = useState(false);
  const firstInputRef = useRef<HTMLInputElement>(null);
  const preview = useMemo(() => substituteSQLParams(request.sql, request.params, values), [request, values]);

  useEffect(() => {
    firstInputRef.current?.focus();
    firstInputRef.current?.select();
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

  const update = (label: string, change: Partial<SQLParamValue>) =>
    setValues((current) => ({ ...current, [label]: { ...current[label], ...change } }));

  return (
    <div className="modal-backdrop" role="presentation">
      <form
        className="params-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="params-dialog-title"
        onSubmit={(event) => {
          event.preventDefault();
          onRun(values);
        }}
      >
        <header>
          <Braces size={17} strokeWidth={2} />
          <h2 id="params-dialog-title">Query parameters</h2>
        </header>
        <p className="params-dialog-intro">
          Values are quoted as text, and Postgres converts them to the type the query needs. Tick{' '}
          <strong>SQL</strong> to insert a value as written, such as <code>now()</code> or <code>1, 2, 3</code>.
        </p>

        <div className="params-dialog-fields">
          {request.params.map((param, index) => {
            const value = values[param.label];
            const inputID = `param-${index}`;
            return (
              <div key={param.label} className="params-dialog-field">
                <label htmlFor={inputID}>
                  <code>{param.label}</code>
                  {param.occurrences.length > 1 && <small>×{param.occurrences.length}</small>}
                </label>
                <input
                  id={inputID}
                  ref={index === 0 ? firstInputRef : undefined}
                  type="text"
                  value={value.isNull ? '' : value.value}
                  placeholder={value.isNull ? 'NULL' : ''}
                  disabled={value.isNull}
                  spellCheck={false}
                  autoComplete="off"
                  className={value.raw ? 'raw' : ''}
                  onChange={(event) => update(param.label, { value: event.target.value })}
                />
                <label className="params-dialog-toggle" title="Insert the value as SQL instead of a quoted string">
                  <input
                    type="checkbox"
                    checked={value.raw}
                    disabled={value.isNull}
                    onChange={(event) => update(param.label, { raw: event.target.checked })}
                  />
                  SQL
                </label>
                <label className="params-dialog-toggle" title="Send NULL">
                  <input
                    type="checkbox"
                    checked={value.isNull}
                    onChange={(event) => update(param.label, { isNull: event.target.checked })}
                  />
                  NULL
                </label>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          className="params-dialog-preview-toggle"
          aria-expanded={showPreview}
          onClick={() => setShowPreview((shown) => !shown)}
        >
          {showPreview ? 'Hide' : 'Show'} the SQL that will run
        </button>
        {showPreview && <pre className="statement-sql params-dialog-preview">{preview}</pre>}

        <footer>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Run
          </button>
        </footer>
      </form>
    </div>
  );
}
