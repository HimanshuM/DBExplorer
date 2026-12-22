import { BookMarked, History } from 'lucide-react';

export type SidePaneView = 'history' | 'snippets';

/** The right-hand pane's switch between the query history and saved snippets. */
export function SidePaneTabs({ view, onChange }: { view: SidePaneView; onChange: (view: SidePaneView) => void }) {
  return (
    <div className="side-pane-tabs" role="tablist" aria-label="Right pane">
      <button
        type="button"
        role="tab"
        aria-selected={view === 'history'}
        className={view === 'history' ? 'active' : undefined}
        onClick={() => onChange('history')}
      >
        <History size={13} strokeWidth={2} /> History
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === 'snippets'}
        className={view === 'snippets' ? 'active' : undefined}
        onClick={() => onChange('snippets')}
      >
        <BookMarked size={13} strokeWidth={2} /> Snippets
      </button>
    </div>
  );
}
