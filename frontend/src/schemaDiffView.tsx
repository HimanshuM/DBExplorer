import { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, Copy, FileCode2, GitCompareArrows, LoaderCircle } from 'lucide-react';
import { domain } from '../wailsjs/go/models';
import { CompareSchemas, ListDatabases } from '../wailsjs/go/api/ExplorerAPI';
import { EnvironmentBadge, type Environment } from './environment';
import { formatError } from './format';
import type { SchemaDiffSide, SchemaDiffTab } from './types';

const KIND_LABELS: Record<string, string> = {
  missing: 'Only in source',
  extra: 'Only in target',
  changed: 'Different',
  renamed: 'Renamed',
};

const OBJECT_LABELS: Record<string, string> = {
  schema: 'Schema',
  enum: 'Enum type',
  domain: 'Domain',
  type: 'Composite type',
  sequence: 'Sequence',
  function: 'Function',
  procedure: 'Procedure',
  trigger: 'Trigger',
  table: 'Table',
  column: 'Column',
  constraint: 'Constraint',
  index: 'Index',
  view: 'View',
};

type Props = {
  tab: SchemaDiffTab;
  profiles: domain.ConnProfile[];
  onChange: (change: Partial<SchemaDiffTab>) => void;
  onOpenScript: (side: SchemaDiffSide, sql: string) => void;
  onCopy: (text: string) => void;
};

export function SchemaDiffView({ tab, profiles, onChange, onOpenScript, onCopy }: Props) {
  const [includeDestructive, setIncludeDestructive] = useState(false);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const result = tab.result;

  const profileName = (side: SchemaDiffSide) => {
    const profile = profiles.find((candidate) => candidate.id === side.profileID);
    return profile ? profile.name || profile.id : '';
  };
  const sideLabel = (side: SchemaDiffSide) => `${profileName(side)} / ${side.database}`;
  const ready = Boolean(tab.source.profileID && tab.source.database && tab.target.profileID && tab.target.database);
  const same = ready && tab.source.profileID === tab.target.profileID && tab.source.database === tab.target.database;

  async function compare() {
    if (!ready || same || tab.running) {
      return;
    }
    onChange({ running: true, error: '' });
    setSelected(null);
    try {
      const next = await CompareSchemas(domain.SchemaDiffRequest.createFrom({
        sourceProfileId: tab.source.profileID,
        sourceDatabase: tab.source.database,
        targetProfileId: tab.target.profileID,
        targetDatabase: tab.target.database,
      }));
      onChange({
        running: false,
        result: domain.SchemaDiffResult.createFrom(next),
        comparedAt: Date.now(),
        resultFor: sidesKey(tab.source, tab.target),
      });
    } catch (err) {
      onChange({ running: false, error: formatError(err), result: null });
    }
  }

  const differences = result?.differences ?? [];
  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return differences
      .map((difference, index) => ({ difference, index }))
      .filter(({ difference }) => !needle || differenceName(difference).toLowerCase().includes(needle)
        || difference.objectType.includes(needle));
  }, [differences, filter]);
  const counts = useMemo(() => ({
    missing: differences.filter((d) => d.kind === 'missing').length,
    extra: differences.filter((d) => d.kind === 'extra').length,
    changed: differences.filter((d) => d.kind === 'changed').length,
    renamed: differences.filter((d) => d.kind === 'renamed').length,
  }), [differences]);
  const statements = result?.statements ?? [];
  const destructiveCount = statements.filter((statement) => statement.destructive).length;
  const script = result
    ? buildScript(statements, includeDestructive, sideLabel(tab.source), sideLabel(tab.target), tab.comparedAt)
    : '';
  const selectedDifference = selected !== null ? differences[selected] : null;

  // A result is for the databases it compared: another choice makes it stale.
  const stale = Boolean(result) && tab.resultFor !== sidesKey(tab.source, tab.target);

  return (
    <div className="schema-diff">
      <div className="schema-diff-pickers">
        <SidePicker label="Source" side={tab.source} profiles={profiles} onChange={(source) => onChange({ source })} />
        <button
          type="button"
          className="icon-button schema-diff-swap"
          onClick={() => onChange({ source: tab.target, target: tab.source })}
          aria-label="Swap source and target"
          title="Swap source and target"
        >
          <ArrowLeftRight size={15} strokeWidth={2} />
        </button>
        <SidePicker label="Target" side={tab.target} profiles={profiles} onChange={(target) => onChange({ target })} />
        <button type="button" className="primary schema-diff-compare" onClick={() => void compare()} disabled={!ready || same || tab.running}>
          {tab.running ? <LoaderCircle size={14} strokeWidth={2} className="spin" /> : <GitCompareArrows size={14} strokeWidth={2} />}
          <span>{tab.running ? 'Comparing…' : 'Compare'}</span>
        </button>
      </div>
      <p className="schema-diff-explainer">
        The script makes the <strong>target</strong> match the <strong>source</strong>. Nothing runs from here:
        open the script in an editor, read it, then run it there.
      </p>

      {same && <div className="schema-diff-note">Pick two different databases.</div>}
      {tab.error && <div className="schema-diff-note error">{tab.error}</div>}
      {!result && !tab.error && !tab.running && (
        <div className="result-placeholder">Pick a source and a target database, then Compare.</div>
      )}

      {result && (
        <>
          <div className="schema-diff-summary">
            {differences.length === 0 ? (
              <span>The schemas match.</span>
            ) : (
              <span>
                {differences.length.toLocaleString()} {differences.length === 1 ? 'difference' : 'differences'}:{' '}
                {counts.missing} only in source, {counts.extra} only in target, {counts.changed} different
                {counts.renamed > 0 && `, ${counts.renamed} renamed`}
              </span>
            )}
            {stale && <span className="schema-diff-stale">This compared other databases: Compare again.</span>}
            {result.sourceVersion && (
              <span className="schema-diff-muted">
                Servers differ (source {result.sourceVersion}, target {result.targetVersion}): some definitions may differ in form only.
              </span>
            )}
            <span className="schema-diff-muted">Not compared: {(result.notCompared ?? []).join(', ')}.</span>
          </div>

          {differences.length > 0 && (
            <div className="schema-diff-body">
              <div className="schema-diff-list">
                <input
                  className="schema-diff-filter"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  placeholder="Filter by name or type"
                  aria-label="Filter differences"
                />
                <ul role="listbox" aria-label="Differences">
                  {shown.map(({ difference, index }) => (
                    <li
                      key={index}
                      role="option"
                      aria-selected={selected === index}
                      className={selected === index ? 'selected' : ''}
                      onClick={() => setSelected(selected === index ? null : index)}
                    >
                      <span className={`schema-diff-kind ${difference.kind}`}>{KIND_LABELS[difference.kind] ?? difference.kind}</span>
                      <span className="schema-diff-type">{OBJECT_LABELS[difference.objectType] ?? difference.objectType}</span>
                      <span className="schema-diff-name">{differenceName(difference)}</span>
                      {difference.details.length > 0 && <span className="schema-diff-details">{difference.details.join('; ')}</span>}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="schema-diff-script">
                {selectedDifference ? (
                  <DifferenceDetail
                    difference={selectedDifference}
                    statements={statements.filter((statement) => statement.difference === selected)}
                    onClose={() => setSelected(null)}
                  />
                ) : (
                  <>
                    <div className="schema-diff-script-toolbar">
                      <label title="Drops of tables, columns, sequences, types and schemas that are only in the target, and the like">
                        <input
                          type="checkbox"
                          checked={includeDestructive}
                          onChange={(event) => setIncludeDestructive(event.target.checked)}
                          disabled={destructiveCount === 0}
                        />
                        Include statements that lose data ({destructiveCount})
                      </label>
                      <span className="top-bar-spacer" />
                      <button type="button" onClick={() => onCopy(script)}>
                        <Copy size={13} strokeWidth={2} />
                        <span>Copy</span>
                      </button>
                      <button type="button" onClick={() => onOpenScript(tab.target, script)} title={`A new query tab on ${sideLabel(tab.target)}`}>
                        <FileCode2 size={13} strokeWidth={2} />
                        <span>Open in editor</span>
                      </button>
                    </div>
                    <pre className="schema-diff-sql">{script}</pre>
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function SidePicker({
  label,
  side,
  profiles,
  onChange,
}: {
  label: string;
  side: SchemaDiffSide;
  profiles: domain.ConnProfile[];
  onChange: (side: SchemaDiffSide) => void;
}) {
  const [databases, setDatabases] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const profile = profiles.find((candidate) => candidate.id === side.profileID);

  useEffect(() => {
    if (!side.profileID) {
      setDatabases([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    ListDatabases(side.profileID)
      .then((list) => {
        if (!cancelled) {
          setDatabases((list ?? []).map((database) => database.name));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(formatError(err));
          setDatabases([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [side.profileID]);

  // The chosen database stays listed while the list loads or if it's gone.
  const options = side.database && !databases.includes(side.database) ? [side.database, ...databases] : databases;
  return (
    <fieldset className="schema-diff-side">
      <legend>
        {label}
        {profile && <EnvironmentBadge environment={(profile.environment || 'dev') as Environment} />}
      </legend>
      <select
        aria-label={`${label} connection`}
        value={side.profileID}
        onChange={(event) => {
          const next = profiles.find((candidate) => candidate.id === event.target.value);
          onChange({ profileID: event.target.value, database: next?.database ?? '' });
        }}
      >
        <option value="">Connection…</option>
        {profiles.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>{candidate.name || candidate.id}</option>
        ))}
      </select>
      <select
        aria-label={`${label} database`}
        value={side.database}
        disabled={!side.profileID}
        onChange={(event) => onChange({ ...side, database: event.target.value })}
        title={error || undefined}
      >
        <option value="">{loading ? 'Loading…' : error ? 'Could not list databases' : 'Database…'}</option>
        {options.map((database) => (
          <option key={database} value={database}>{database}</option>
        ))}
      </select>
    </fieldset>
  );
}

function DifferenceDetail({
  difference,
  statements,
  onClose,
}: {
  difference: domain.SchemaDifference;
  statements: domain.MigrationStatement[];
  onClose: () => void;
}) {
  return (
    <div className="schema-diff-detail">
      <div className="schema-diff-script-toolbar">
        <span className={`schema-diff-kind ${difference.kind}`}>{KIND_LABELS[difference.kind]}</span>
        <strong>{OBJECT_LABELS[difference.objectType] ?? difference.objectType} {differenceName(difference)}</strong>
        <span className="top-bar-spacer" />
        <button type="button" onClick={onClose}>Back to the script</button>
      </div>
      {difference.details.length > 0 && (
        <ul className="schema-diff-detail-list">
          {difference.details.map((detail) => <li key={detail}>{detail}</li>)}
        </ul>
      )}
      <div className="schema-diff-sides">
        <div>
          <h4>Source</h4>
          <pre className="schema-diff-sql">{difference.source || '(not there)'}</pre>
        </div>
        <div>
          <h4>Target</h4>
          <pre className="schema-diff-sql">{difference.target || '(not there)'}</pre>
        </div>
      </div>
      <h4>Statements</h4>
      <pre className="schema-diff-sql">
        {statements.length > 0 ? statements.map((statement) => statementText(statement, true)).join('\n') : '(none)'}
      </pre>
    </div>
  );
}

function sidesKey(source: SchemaDiffSide, target: SchemaDiffSide) {
  return [source.profileID, source.database, target.profileID, target.database].join('\u0000');
}

export function differenceName(difference: domain.SchemaDifference) {
  if (difference.objectType === 'schema') {
    return difference.name;
  }
  const prefix = [difference.schema, difference.table].filter(Boolean).join('.');
  // A rename shows both names: public.orders.note → memo.
  if (difference.oldName) {
    return `${prefix}.${difference.oldName} → ${difference.name}`;
  }
  return `${prefix}.${difference.name}`;
}

function statementText(statement: domain.MigrationStatement, includeDestructive: boolean) {
  const lines: string[] = [];
  if (statement.review) {
    lines.push(`-- Review: ${statement.review}`);
  }
  if (statement.destructive && !includeDestructive) {
    lines.push('-- Loses data, left out (tick "Include statements that lose data"):');
    lines.push(...statement.sql.split('\n').map((line) => (line.startsWith('--') ? line : `-- ${line}`)));
  } else {
    lines.push(statement.sql);
  }
  return lines.join('\n');
}

/** The script: a header, then each statement, those that lose data commented out unless included. */
export function buildScript(
  statements: domain.MigrationStatement[],
  includeDestructive: boolean,
  source: string,
  target: string,
  comparedAt: number,
) {
  const header = [
    `-- Makes ${target} match ${source}.`,
    `-- Compared ${new Date(comparedAt || Date.now()).toLocaleString()}. Read it before running it, on ${target}.`,
  ];
  if (statements.length === 0) {
    return [...header, '-- Nothing to do: the schemas match.'].join('\n');
  }
  // Postgres changes schemas in transactions: if a statement fails, none of
  // them is kept, and the target is left as it was.
  return [
    ...header,
    '-- Run the whole script (Ctrl+Shift+Enter). It runs in one transaction: if a statement fails, nothing is changed.',
    '',
    'BEGIN;',
    '',
    ...statements.map((statement) => statementText(statement, includeDestructive)),
    '',
    'COMMIT;',
  ].join('\n');
}
