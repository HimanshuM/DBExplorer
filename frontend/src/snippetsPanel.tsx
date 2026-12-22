import { useMemo } from 'react';
import { BookMarked, Copy, CornerDownLeft, LoaderCircle, Pencil, Plus, Search, SquarePen, Trash2, X } from 'lucide-react';
import { domain } from '../wailsjs/go/models';
import { SidePaneTabs, type SidePaneView } from './sidePaneTabs';

/** Saved queries, shown in the right-hand pane. */
export function SnippetsPanel({
  snippets,
  loading,
  error,
  search,
  tag,
  onViewChange,
  onSearchChange,
  onTagChange,
  onNew,
  onInsert,
  onOpen,
  onCopy,
  onEdit,
  onDelete,
  onClose,
}: {
  snippets: domain.Snippet[];
  loading: boolean;
  error: string;
  search: string;
  /** Only snippets with this tag, when set. */
  tag: string;
  onViewChange: (view: SidePaneView) => void;
  onSearchChange: (search: string) => void;
  onTagChange: (tag: string) => void;
  onNew: () => void;
  onInsert: (snippet: domain.Snippet) => void;
  onOpen: (snippet: domain.Snippet) => void;
  onCopy: (snippet: domain.Snippet) => void;
  onEdit: (snippet: domain.Snippet) => void;
  onDelete: (snippet: domain.Snippet) => void;
  onClose: () => void;
}) {
  const tags = useMemo(() => allTags(snippets), [snippets]);
  const shown = useMemo(() => filterSnippets(snippets, search, tag), [snippets, search, tag]);

  return (
    <aside className="history-pane snippets-pane" aria-label="Snippets">
      <header className="pane-header">
        <SidePaneTabs view="snippets" onChange={onViewChange} />
        <div className="pane-header-actions">
          <button type="button" aria-label="New snippet" title="New snippet" onClick={onNew}>
            <Plus size={15} strokeWidth={2} />
          </button>
          <button type="button" aria-label="Close snippets" title="Close" onClick={onClose}>
            <X size={15} strokeWidth={2} />
          </button>
        </div>
      </header>
      <div className="history-toolbar">
        <div className="explorer-filter history-search">
          <Search size={13} strokeWidth={2} />
          <input
            value={search}
            placeholder="Search name, tags, SQL"
            aria-label="Search snippets"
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
        {tags.length > 0 && (
          <div className="snippet-tag-filter" role="group" aria-label="Filter by tag">
            {tags.map((candidate) => (
              <button
                key={candidate}
                type="button"
                className={`snippet-tag${tag.toLowerCase() === candidate.toLowerCase() ? ' active' : ''}`}
                aria-pressed={tag.toLowerCase() === candidate.toLowerCase()}
                onClick={() => onTagChange(tag.toLowerCase() === candidate.toLowerCase() ? '' : candidate)}
              >
                {candidate}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="history-list">
        {error ? (
          <div className="message error">{error}</div>
        ) : loading && snippets.length === 0 ? (
          <div className="empty-tree"><LoaderCircle size={15} strokeWidth={2} className="spin" /></div>
        ) : shown.length === 0 ? (
          <div className="empty-state">
            <BookMarked size={22} strokeWidth={1.6} />
            {snippets.length === 0 ? (
              <>
                <p>Save queries you reuse as snippets.</p>
                <p className="empty-state-hint">Right-click in the editor and choose "Save as snippet…", or press +.</p>
              </>
            ) : (
              <p>No snippet matches</p>
            )}
          </div>
        ) : (
          shown.map((snippet) => (
            <article
              key={snippet.id}
              className="history-entry snippet-entry"
              tabIndex={0}
              title="Double-click or Enter to insert into the editor"
              onDoubleClick={() => onInsert(snippet)}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) {
                  return;
                }
                if (event.key === 'Enter') {
                  event.preventDefault();
                  onInsert(snippet);
                } else if (event.key === 'Delete') {
                  event.preventDefault();
                  onDelete(snippet);
                }
              }}
            >
              <div className="history-entry-meta snippet-entry-meta">
                <strong className="snippet-name">{snippet.name}</strong>
                <span className="history-entry-actions">
                  <button type="button" aria-label="Insert into the editor" title="Insert into the editor" onClick={() => onInsert(snippet)}>
                    <CornerDownLeft size={13} strokeWidth={2} />
                  </button>
                  <button type="button" aria-label="Open in a new tab" title="Open in a new tab" onClick={() => onOpen(snippet)}>
                    <SquarePen size={13} strokeWidth={2} />
                  </button>
                  <button type="button" aria-label="Copy SQL" title="Copy SQL" onClick={() => onCopy(snippet)}>
                    <Copy size={13} strokeWidth={2} />
                  </button>
                  <button type="button" aria-label="Edit snippet" title="Edit snippet" onClick={() => onEdit(snippet)}>
                    <Pencil size={13} strokeWidth={2} />
                  </button>
                  <button type="button" aria-label="Delete snippet" title="Delete snippet" onClick={() => onDelete(snippet)}>
                    <Trash2 size={13} strokeWidth={2} />
                  </button>
                </span>
              </div>
              {snippet.description && <p className="snippet-description">{snippet.description}</p>}
              <pre className="history-sql">{snippet.sql.trim()}</pre>
              {snippet.tags.length > 0 && (
                <div className="snippet-tags">
                  {snippet.tags.map((snippetTag) => (
                    <button
                      key={snippetTag}
                      type="button"
                      className="snippet-tag"
                      title={`Only snippets tagged ${snippetTag}`}
                      onClick={() => onTagChange(snippetTag)}
                    >
                      {snippetTag}
                    </button>
                  ))}
                </div>
              )}
            </article>
          ))
        )}
      </div>
    </aside>
  );
}

/** Every tag in use, once each (ignoring case), sorted. */
export function allTags(snippets: domain.Snippet[]) {
  const byKey = new Map<string, string>();
  for (const snippet of snippets) {
    for (const tag of snippet.tags ?? []) {
      if (!byKey.has(tag.toLowerCase())) {
        byKey.set(tag.toLowerCase(), tag);
      }
    }
  }
  return [...byKey.values()].sort((left, right) => left.localeCompare(right));
}

/** Snippets with the tag (if any) whose name, description, tags or SQL contain every search word. */
export function filterSnippets(snippets: domain.Snippet[], search: string, tag: string) {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const wantedTag = tag.toLowerCase();
  return snippets.filter((snippet) => {
    const tags = (snippet.tags ?? []).map((candidate) => candidate.toLowerCase());
    if (wantedTag && !tags.includes(wantedTag)) {
      return false;
    }
    const haystack = [snippet.name, snippet.description, snippet.sql, ...tags].join('\n').toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}
