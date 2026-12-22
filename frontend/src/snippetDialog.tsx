import { useState } from 'react';
import { BookMarked, LoaderCircle } from 'lucide-react';
import { domain } from '../wailsjs/go/models';
import { Dialog } from './components/Dialog';

export type SnippetDraft = {
  id: string;
  name: string;
  description: string;
  /** Comma-separated, as typed. */
  tags: string;
  sql: string;
};

export function snippetDraft(snippet?: Partial<domain.Snippet>): SnippetDraft {
  return {
    id: snippet?.id ?? '',
    name: snippet?.name ?? '',
    description: snippet?.description ?? '',
    tags: (snippet?.tags ?? []).join(', '),
    sql: snippet?.sql ?? '',
  };
}

/** Creates or edits a snippet. */
export function SnippetDialog({
  initial,
  existingTags,
  onSave,
  onClose,
}: {
  initial: SnippetDraft;
  /** Tags already in use, offered while typing. */
  existingTags: string[];
  /** Saves the snippet; a rejected promise's message is shown in the dialog. */
  onSave: (snippet: domain.Snippet) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const editing = Boolean(initial.id);
  const lastTagStart = draft.tags.lastIndexOf(',') + 1;
  const typedTags = draft.tags.slice(0, lastTagStart);

  async function save() {
    if (!draft.name.trim()) {
      setError('Give the snippet a name.');
      return;
    }
    if (!draft.sql.trim()) {
      setError('The snippet has no SQL.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(domain.Snippet.createFrom({
        id: draft.id,
        name: draft.name,
        description: draft.description,
        tags: draft.tags.split(','),
        sql: draft.sql,
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  }

  const update = (change: Partial<SnippetDraft>) => setDraft((current) => ({ ...current, ...change }));

  return (
    <Dialog
      title={editing ? 'Edit snippet' : 'Save as snippet'}
      icon={<BookMarked size={16} strokeWidth={2} />}
      className="snippet-dialog"
      initialFocus="input[name=name]"
      onClose={() => !saving && onClose()}
      footer={
        <>
          <div className="dialog-footer-status" aria-live="polite">
            {error && <span className="test-status failed">{error}</span>}
          </div>
          <button type="button" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="snippet-form" className="primary" disabled={saving}>
            {saving ? <LoaderCircle size={14} strokeWidth={2} className="spin" /> : null}
            {editing ? 'Save' : 'Save snippet'}
          </button>
        </>
      }
    >
      <form
        id="snippet-form"
        className="connection-form snippet-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!saving) {
            void save();
          }
        }}
        onKeyDown={(event) => {
          // Ctrl+Enter saves from any field, the SQL box included (where Enter is a new line).
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            event.currentTarget.requestSubmit();
          }
        }}
      >
        <label className="span-2">
          <span>Name</span>
          <input name="name" value={draft.name} disabled={saving} onChange={(event) => update({ name: event.target.value })} />
        </label>
        <label className="span-2">
          <span>Tags</span>
          <input
            value={draft.tags}
            list="snippet-tags"
            placeholder="Comma-separated, e.g. reports, ops"
            disabled={saving}
            onChange={(event) => update({ tags: event.target.value })}
          />
          {/* Suggests the next tag: each option is what's typed so far plus a tag not yet used. */}
          <datalist id="snippet-tags">
            {existingTags
              .filter((tag) => !draft.tags.toLowerCase().split(',').map((part) => part.trim()).includes(tag.toLowerCase()))
              .map((tag) => (
                <option key={tag} value={`${typedTags}${typedTags ? ' ' : ''}${tag}`} />
              ))}
          </datalist>
        </label>
        <label className="span-2">
          <span>Description</span>
          <input
            value={draft.description}
            placeholder="Optional"
            disabled={saving}
            onChange={(event) => update({ description: event.target.value })}
          />
        </label>
        <label className="span-2">
          <span>SQL</span>
          <textarea
            className="snippet-sql-input"
            value={draft.sql}
            rows={10}
            spellCheck={false}
            disabled={saving}
            onChange={(event) => update({ sql: event.target.value })}
          />
        </label>
      </form>
    </Dialog>
  );
}
