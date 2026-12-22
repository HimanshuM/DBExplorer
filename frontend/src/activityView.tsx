import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Ban, Lock, LoaderCircle, Pause, Play, Power, RefreshCw, SquarePen, Users } from 'lucide-react';
import { domain } from '../wailsjs/go/models';
import { CancelBackend, GetActivity, TerminateBackend } from '../wailsjs/go/api/ExplorerAPI';
import { ClearableInput } from './components/ClearableInput';
import { ErrorMessage } from './connectionErrors';
import { formatError } from './format';

const REFRESH_MS = 2000;
/** An open transaction older than this is flagged: it holds locks and blocks vacuum. */
const LONG_TRANSACTION_MS = 60_000;

type ActivityViewProps = {
  profileID: string;
  profileName: string;
  database: string;
  prod: boolean;
  /** Asks the user to confirm; resolves true to go ahead. */
  confirm: (request: { title: string; message: string; confirmLabel: string; danger?: boolean }) => Promise<boolean>;
  onOpenSQL: (sql: string) => void;
  onNotify: (message: string, kind: 'error' | 'info') => void;
};

/** Live pg_stat_activity and pg_locks for one connection, with cancel and terminate. */
export function ActivityView({ profileID, profileName, database, prod, confirm, onOpenSQL, onNotify }: ActivityViewProps) {
  const [snapshot, setSnapshot] = useState<domain.ActivitySnapshot | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [paused, setPaused] = useState(false);
  const [view, setView] = useState<'sessions' | 'locks'>('sessions');
  const [filter, setFilter] = useState('');
  const [hideIdle, setHideIdle] = useState(true);
  const [onlyBlocking, setOnlyBlocking] = useState(true);
  const [selectedPID, setSelectedPID] = useState<number | null>(null);
  const loadingRef = useRef(false);

  const refresh = useCallback(async () => {
    if (loadingRef.current) {
      return;
    }
    loadingRef.current = true;
    setLoading(true);
    try {
      setSnapshot(await GetActivity(profileID, database));
      setError('');
    } catch (err) {
      setError(formatError(err));
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [profileID, database]);

  useEffect(() => {
    void refresh();
    if (paused) {
      return undefined;
    }
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh, paused]);

  const now = snapshot?.serverNow ?? Date.now();
  // Sessions others wait for: shown even when idle, since they matter most.
  const blockers = useMemo(() => new Set((snapshot?.sessions ?? []).flatMap((session) => session.blockedBy)), [snapshot]);

  const sessions = useMemo(() => {
    const text = filter.trim().toLowerCase();
    return (snapshot?.sessions ?? [])
      .filter((session) => !hideIdle || blockers.has(session.pid) || (!session.own && session.backendType === 'client backend' && session.state !== 'idle'))
      .filter((session) => !text || [session.pid, session.user, session.database, session.application, session.client, session.state, session.query]
        .some((value) => String(value).toLowerCase().includes(text)))
      .sort((a, b) => rank(a, blockers) - rank(b, blockers) || sessionAge(b, now) - sessionAge(a, now));
  }, [snapshot, filter, hideIdle, blockers, now]);

  const locks = useMemo(() => {
    const text = filter.trim().toLowerCase();
    return (snapshot?.locks ?? [])
      .filter((lock) => !onlyBlocking || !lock.granted || blockers.has(lock.pid))
      .filter((lock) => !text || [lock.pid, lock.relation, lock.lockType, lock.mode, lock.user, lock.query]
        .some((value) => String(value).toLowerCase().includes(text)));
  }, [snapshot, filter, onlyBlocking, blockers]);

  const selected = snapshot?.sessions.find((session) => session.pid === selectedPID) ?? null;
  const waiting = (snapshot?.sessions ?? []).filter((session) => session.blockedBy.length > 0).length;

  async function signal(session: domain.ActivitySession, terminate: boolean) {
    const what = `session ${session.pid}${session.user ? ` (${session.user}` : ''}${session.application ? `, ${session.application}` : ''}${session.user ? ')' : ''}`;
    if (terminate || prod) {
      const ok = await confirm(terminate
        ? {
            title: 'Terminate this session?',
            message: `This ends ${what} on ${profileName}. Its running query stops and its open transaction is rolled back.`,
            confirmLabel: 'Terminate session',
            danger: true,
          }
        : {
            title: 'Cancel this query?',
            message: `This cancels the query ${what} is running on ${profileName}.`,
            confirmLabel: 'Cancel query',
            danger: true,
          });
      if (!ok) {
        return;
      }
    }
    try {
      await (terminate ? TerminateBackend : CancelBackend)(profileID, database, session.pid);
      onNotify(terminate ? `Terminated session ${session.pid}.` : `Sent cancel to session ${session.pid}.`, 'info');
      void refresh();
    } catch (err) {
      onNotify(formatError(err), 'error');
    }
  }

  return (
    <div className="activity-view">
      <header className="activity-toolbar">
        <div className="value-panel-modes" role="tablist" aria-label="Show">
          <button type="button" role="tab" aria-selected={view === 'sessions'} className={view === 'sessions' ? 'active' : ''} onClick={() => setView('sessions')}>
            <Users size={13} strokeWidth={2} /> Sessions
          </button>
          <button type="button" role="tab" aria-selected={view === 'locks'} className={view === 'locks' ? 'active' : ''} onClick={() => setView('locks')}>
            <Lock size={13} strokeWidth={2} /> Locks
          </button>
        </div>
        <ClearableInput value={filter} onChange={setFilter} placeholder="Filter by PID, user, app, query…" ariaLabel="Filter activity" inputClassName="activity-filter" />
        <label className="activity-check">
          {view === 'sessions' ? (
            <>
              <input type="checkbox" checked={hideIdle} onChange={(event) => setHideIdle(event.target.checked)} />
              Hide idle and background
            </>
          ) : (
            <>
              <input type="checkbox" checked={onlyBlocking} onChange={(event) => setOnlyBlocking(event.target.checked)} />
              Only waiting and blocking
            </>
          )}
        </label>
        <span className="activity-summary">
          {snapshot ? `${snapshot.sessions.length} sessions` : ''}
          {waiting > 0 ? <strong className="activity-waiting"> · {waiting} waiting on locks</strong> : null}
        </span>
        <button
          type="button"
          className="icon-button table-icon-button"
          aria-pressed={!paused}
          aria-label={paused ? 'Resume auto-refresh' : 'Pause auto-refresh'}
          title={paused ? 'Resume auto-refresh' : `Pause auto-refresh (every ${REFRESH_MS / 1000} s)`}
          onClick={() => setPaused((current) => !current)}
        >
          {paused ? <Play size={14} strokeWidth={2} /> : <Pause size={14} strokeWidth={2} />}
        </button>
        <button type="button" className="icon-button table-icon-button" aria-label="Refresh now" title="Refresh now" onClick={() => void refresh()}>
          {loading ? <LoaderCircle size={14} strokeWidth={2} className="spin" /> : <RefreshCw size={14} strokeWidth={2} />}
        </button>
      </header>
      {error ? <ErrorMessage message={error} /> : null}
      <div className="activity-scroll">
        {!snapshot ? (
          <div className="result-placeholder">{error ? '' : 'Loading activity…'}</div>
        ) : view === 'sessions' ? (
          <table className="activity-table">
            <thead>
              <tr>
                <th className="number">PID</th>
                <th>User</th>
                <th>Database</th>
                <th>Application</th>
                <th>State</th>
                <th>Waiting for</th>
                <th className="number" title="How long the query has run (active), the transaction has been open (idle in transaction), or the session has been idle">Duration</th>
                <th>Query</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((session) => {
                const age = sessionAge(session, now);
                const longTransaction = session.state.startsWith('idle in transaction') && age >= LONG_TRANSACTION_MS;
                return (
                  <tr
                    key={session.pid}
                    className={[
                      session.pid === selectedPID ? 'selected' : '',
                      session.blockedBy.length > 0 ? 'blocked' : '',
                      blockers.has(session.pid) ? 'blocking' : '',
                    ].filter(Boolean).join(' ') || undefined}
                    onClick={() => setSelectedPID(session.pid)}
                  >
                    <td className="number">{session.pid}</td>
                    <td>{session.user}</td>
                    <td>{session.database}</td>
                    <td className="activity-app" title={session.application}>{session.own ? 'this view' : session.application || session.backendType}</td>
                    <td><span className={`activity-state ${stateClass(session.state)}`}>{session.state || '—'}</span></td>
                    <td>
                      {session.blockedBy.length > 0 ? (
                        <span className="activity-blocked-by">
                          lock held by {session.blockedBy.map((pid, index) => (
                            <button key={pid} type="button" className="table-link" onClick={(event) => { event.stopPropagation(); setSelectedPID(pid); }}>
                              {index > 0 ? ', ' : ''}{pid}
                            </button>
                          ))}
                        </span>
                      ) : session.waitEventType ? `${session.waitEventType}: ${session.waitEvent}` : ''}
                    </td>
                    <td className={`number${longTransaction ? ' activity-long' : ''}`}>{formatAge(age)}</td>
                    <td className="activity-query" title={session.query}>{oneLine(session.query)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <table className="activity-table">
            <thead>
              <tr>
                <th className="number">PID</th>
                <th>Relation</th>
                <th>Lock type</th>
                <th>Mode</th>
                <th>Granted</th>
                <th>Waiting for</th>
                <th>User</th>
                <th>Query</th>
              </tr>
            </thead>
            <tbody>
              {locks.map((lock, index) => (
                <tr
                  key={`${lock.pid}-${lock.lockType}-${lock.mode}-${lock.relation}-${lock.transaction}-${index}`}
                  className={[lock.pid === selectedPID ? 'selected' : '', lock.granted ? '' : 'blocked'].filter(Boolean).join(' ') || undefined}
                  onClick={() => setSelectedPID(lock.pid)}
                >
                  <td className="number">{lock.pid || '—'}</td>
                  <td>{lock.relation || (lock.transaction ? `${lock.lockType} ${lock.transaction}` : lock.database)}</td>
                  <td>{lock.lockType}</td>
                  <td>{lock.mode}</td>
                  <td>{lock.granted ? 'yes' : <strong className="activity-waiting">waiting</strong>}</td>
                  <td>{lock.blockedBy.join(', ')}</td>
                  <td>{lock.user}</td>
                  <td className="activity-query" title={lock.query}>{oneLine(lock.query)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {snapshot && (view === 'sessions' ? sessions : locks).length === 0 ? (
          <div className="activity-empty">
            {view === 'sessions'
              ? (hideIdle ? 'No active sessions. Untick "Hide idle and background" to see every session.' : 'No sessions match.')
              : (onlyBlocking ? 'No session is waiting on a lock.' : 'No locks match.')}
          </div>
        ) : null}
      </div>
      {selected ? (
        <footer className="activity-detail">
          <div className="activity-detail-head">
            <strong>Session {selected.pid}</strong>
            <span>
              {[selected.user, selected.database, selected.application, selected.client, selected.backendType].filter(Boolean).join(' · ')}
            </span>
            <span className="activity-detail-actions">
              <button type="button" disabled={!selected.query} onClick={() => onOpenSQL(selected.query)} title="Open the query in a new tab">
                <SquarePen size={14} strokeWidth={2} /> Open in editor
              </button>
              <button type="button" disabled={selected.own || selected.state !== 'active'} onClick={() => void signal(selected, false)} title="pg_cancel_backend: stop the running query">
                <Ban size={14} strokeWidth={2} /> Cancel query
              </button>
              <button type="button" className="danger-text" disabled={selected.own} onClick={() => void signal(selected, true)} title="pg_terminate_backend: end the session, rolling back its transaction">
                <Power size={14} strokeWidth={2} /> Terminate
              </button>
            </span>
          </div>
          <dl className="activity-detail-times">
            <div><dt>Connected</dt><dd>{timeText(selected.backendStart)}</dd></div>
            <div><dt>Transaction since</dt><dd>{timeText(selected.xactStart)}</dd></div>
            <div><dt>Query since</dt><dd>{timeText(selected.queryStart)}</dd></div>
            <div><dt>State since</dt><dd>{timeText(selected.stateChange)}</dd></div>
          </dl>
          <pre className="activity-detail-query">{selected.query || 'No query.'}</pre>
        </footer>
      ) : null}
    </div>
  );
}

/** Waiting sessions first, then the ones they wait for, then active, then the rest. */
function rank(session: domain.ActivitySession, blockers: Set<number>) {
  if (session.blockedBy.length > 0) {
    return 0;
  }
  if (blockers.has(session.pid)) {
    return 1;
  }
  if (session.state === 'active') {
    return 2;
  }
  if (session.state.startsWith('idle in transaction')) {
    return 3;
  }
  return 4;
}

/** The age that matters for the session's state, in milliseconds. */
function sessionAge(session: domain.ActivitySession, now: number) {
  const since = session.state === 'active'
    ? session.queryStart
    : session.state.startsWith('idle in transaction')
      ? session.xactStart || session.stateChange
      : session.stateChange || session.backendStart;
  return since ? Math.max(0, now - since) : 0;
}

function formatAge(ms: number) {
  if (ms <= 0) {
    return '';
  }
  if (ms < 1000) {
    return `${ms} ms`;
  }
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) {
    return `${(ms / 1000).toFixed(seconds < 10 ? 1 : 0)} s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ${seconds % 60}s`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function stateClass(state: string) {
  if (state === 'active') {
    return 'active';
  }
  if (state.startsWith('idle in transaction')) {
    return state.includes('aborted') ? 'aborted' : 'in-transaction';
  }
  return 'idle';
}

function timeText(ms: number) {
  return ms ? new Date(ms).toLocaleString() : '—';
}

function oneLine(query: string) {
  return query.replace(/\s+/g, ' ').trim();
}
