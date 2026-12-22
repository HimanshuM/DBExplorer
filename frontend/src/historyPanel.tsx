import { ArrowRightLeft, BookmarkPlus, Copy, CornerDownLeft, History, LoaderCircle, Search, SquarePen, Trash2, X } from 'lucide-react';
import { domain } from '../wailsjs/go/models';
import { EnvironmentBadge, type Environment } from './environment';
import { SidePaneTabs, type SidePaneView } from './sidePaneTabs';

export type HistoryScope = 'all' | 'connection';

/** The query history, shown in the right-hand pane. */
export function HistoryPanel({
  entries,
  loading,
  error,
  search,
  scope,
  connectionName,
  onSearchChange,
  onScopeChange,
  onOpen,
  onInsert,
  onCopy,
  onSaveAsSnippet,
  onRunOn,
  onDelete,
  onClear,
  onClose,
  onViewChange,
}: {
  entries: domain.HistoryEntry[];
  loading: boolean;
  error: string;
  search: string;
  scope: HistoryScope;
  /** The active connection's name, for the "this connection" filter; empty when none. */
  connectionName: string;
  onSearchChange: (search: string) => void;
  onScopeChange: (scope: HistoryScope) => void;
  onOpen: (entry: domain.HistoryEntry) => void;
  onInsert: (entry: domain.HistoryEntry) => void;
  onCopy: (entry: domain.HistoryEntry) => void;
  onSaveAsSnippet: (entry: domain.HistoryEntry) => void;
  /** Offer the connections to run the entry on, in a menu below `anchor`. */
  onRunOn: (entry: domain.HistoryEntry, anchor: HTMLElement) => void;
  onDelete: (entry: domain.HistoryEntry) => void;
  onClear: () => void;
  onClose: () => void;
  onViewChange: (view: SidePaneView) => void;
}) {
  const now = Date.now();

  return (
    <aside className="history-pane" aria-label="Query history">
      <header className="pane-header">
        <SidePaneTabs view="history" onChange={onViewChange} />
        <div className="pane-header-actions">
          <button
            type="button"
            aria-label="Clear history"
            title={scope === 'connection' && connectionName ? `Clear the history of ${connectionName}` : 'Clear all history'}
            onClick={onClear}
            disabled={entries.length === 0}
          >
            <Trash2 size={14} strokeWidth={2} />
          </button>
          <button type="button" aria-label="Close history" title="Close history" onClick={onClose}>
            <X size={15} strokeWidth={2} />
          </button>
        </div>
      </header>
      <div className="history-toolbar">
        <div className="explorer-filter history-search">
          <Search size={13} strokeWidth={2} />
          <input
            value={search}
            placeholder="Search SQL, connection, database"
            aria-label="Search the query history"
            spellCheck={false}
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                onSearchChange('');
              }
            }}
          />
          {search && (
            <button type="button" aria-label="Clear search" title="Clear search" onClick={() => onSearchChange('')}>
              <X size={13} strokeWidth={2} />
            </button>
          )}
        </div>
        <div className="history-scope" role="radiogroup" aria-label="Which runs to show">
          <button
            type="button"
            role="radio"
            aria-checked={scope === 'all'}
            className={scope === 'all' ? 'active' : undefined}
            onClick={() => onScopeChange('all')}
          >
            All connections
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={scope === 'connection'}
            className={scope === 'connection' ? 'active' : undefined}
            disabled={!connectionName}
            title={connectionName ? `Only runs on ${connectionName}` : 'Select a connection first'}
            onClick={() => onScopeChange('connection')}
          >
            {connectionName || 'This connection'}
          </button>
        </div>
      </div>
      <div className="history-list">
        {error ? (
          <div className="message error">{error}</div>
        ) : loading && entries.length === 0 ? (
          <div className="empty-tree"><LoaderCircle size={15} strokeWidth={2} className="spin" /></div>
        ) : entries.length === 0 ? (
          <div className="empty-state">
            <History size={22} strokeWidth={1.6} />
            <p>{search ? 'No run matches your search' : 'Queries you run appear here'}</p>
          </div>
        ) : (
          entries.map((entry) => (
            <article
              key={entry.id}
              className={`history-entry ${entry.status}`}
              tabIndex={0}
              title="Double-click or Enter to open in a new tab"
              onDoubleClick={() => onOpen(entry)}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) {
                  return;
                }
                if (event.key === 'Enter') {
                  event.preventDefault();
                  onOpen(entry);
                } else if (event.key === 'Delete') {
                  event.preventDefault();
                  onDelete(entry);
                }
              }}
            >
              <div className="history-entry-meta">
                <span className={`history-status ${entry.status}`} aria-label={entry.status} />
                <time dateTime={new Date(entry.startedAt).toISOString()} title={new Date(entry.startedAt).toLocaleString()}>
                  {timeAgo(entry.startedAt, now)}
                </time>
                <span>{formatMs(entry.durationMs)}</span>
                {entry.status === 'succeeded' && entry.rowCount >= 0 && (
                  <span>{entry.rowCount === 1 ? '1 row' : `${entry.rowCount.toLocaleString()} rows`}</span>
                )}
                {entry.status !== 'succeeded' && <span className={`history-status-label ${entry.status}`}>{entry.status}</span>}
                <span className="history-entry-actions">
                  <button type="button" aria-label="Open in a new tab" title="Open in a new tab" onClick={() => onOpen(entry)}>
                    <SquarePen size={13} strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    aria-label="Run on a connection"
                    title="Run on a connection…"
                    aria-haspopup="menu"
                    onClick={(event) => onRunOn(entry, event.currentTarget)}
                  >
                    <ArrowRightLeft size={13} strokeWidth={2} />
                  </button>
                  <button type="button" aria-label="Insert into the editor" title="Insert into the editor" onClick={() => onInsert(entry)}>
                    <CornerDownLeft size={13} strokeWidth={2} />
                  </button>
                  <button type="button" aria-label="Copy SQL" title="Copy SQL" onClick={() => onCopy(entry)}>
                    <Copy size={13} strokeWidth={2} />
                  </button>
                  <button type="button" aria-label="Save as snippet" title="Save as snippet" onClick={() => onSaveAsSnippet(entry)}>
                    <BookmarkPlus size={13} strokeWidth={2} />
                  </button>
                  <button type="button" aria-label="Delete from history" title="Delete from history" onClick={() => onDelete(entry)}>
                    <Trash2 size={13} strokeWidth={2} />
                  </button>
                </span>
              </div>
              <pre className="history-sql">{entry.sql.trim()}</pre>
              {entry.error && <div className="history-error">{entry.error}</div>}
              <div className="history-entry-source">
                <EnvironmentBadge environment={(entry.environment || 'dev') as Environment} compact />
                <span>{entry.profileName || 'Deleted connection'}</span>
                {entry.database && <span className="history-database">{entry.database}</span>}
              </div>
            </article>
          ))
        )}
      </div>
    </aside>
  );
}

function timeAgo(then: number, now: number) {
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} d ago`;
  return new Date(then).toLocaleDateString();
}

function formatMs(ms: number) {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
  return `${Math.floor(ms / 60000)} m ${Math.round((ms % 60000) / 1000)} s`;
}
