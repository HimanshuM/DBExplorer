import { ChevronRight } from 'lucide-react';
import { type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

export type Command = {
  id: string;
  label: string;
  /** Shown on the right, e.g. "View" or "Connection". */
  group: string;
  shortcut?: string;
  icon?: LucideIcon;
  /** When set, the command is listed but can't run, with this as the reason. */
  disabledReason?: string;
  run: () => void;
};

/**
 * Lists every command; typing filters them by a fuzzy match (the typed
 * characters, in order, anywhere in "group: label"). Enter runs the
 * highlighted one.
 */
export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null);

  const visible = useMemo(() => rankCommands(commands, query), [commands, query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  function close(restoreFocus = true) {
    onClose();
    if (restoreFocus) {
      previousFocusRef.current?.focus?.();
    }
  }

  function run(command: Command | undefined) {
    if (!command || command.disabledReason) {
      return;
    }
    close();
    // After the palette is gone, so the command can move focus where it wants.
    window.setTimeout(command.run, 0);
  }

  return (
    <div className="quick-open-backdrop" onMouseDown={() => close()}>
      <section
        className="quick-open command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="quick-open-input-row">
          <ChevronRight size={16} strokeWidth={2} />
          <input
            ref={inputRef}
            value={query}
            placeholder="Type a command"
            aria-label="Search commands"
            aria-controls="command-palette-list"
            aria-activedescendant={visible[activeIndex] ? `command-${visible[activeIndex].id}` : undefined}
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                close();
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveIndex((index) => Math.min(index + 1, visible.length - 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveIndex((index) => Math.max(index - 1, 0));
              } else if (event.key === 'PageDown') {
                event.preventDefault();
                setActiveIndex((index) => Math.min(index + 8, visible.length - 1));
              } else if (event.key === 'PageUp') {
                event.preventDefault();
                setActiveIndex((index) => Math.max(index - 8, 0));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                run(visible[activeIndex]);
              }
            }}
          />
        </div>
        <div ref={listRef} id="command-palette-list" className="quick-open-list keyboard-nav" role="listbox">
          {visible.length === 0 ? (
            <div className="quick-open-empty">No command matches "{query}"</div>
          ) : (
            visible.map((command, index) => {
              const Icon = command.icon;
              return (
                <div
                  key={command.id}
                  id={`command-${command.id}`}
                  data-index={index}
                  role="option"
                  aria-selected={index === activeIndex}
                  aria-disabled={Boolean(command.disabledReason) || undefined}
                  title={command.disabledReason}
                  className={[
                    'quick-open-item',
                    'command-item',
                    index === activeIndex ? 'active' : '',
                    command.disabledReason ? 'disabled' : '',
                  ].filter(Boolean).join(' ')}
                  onMouseMove={() => setActiveIndex(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => run(command)}
                >
                  <span className="quick-open-icon">{Icon ? <Icon size={15} strokeWidth={1.8} /> : null}</span>
                  <span className="quick-open-label">
                    <strong>{command.label}</strong>
                    {command.disabledReason ? <span>{command.disabledReason}</span> : null}
                  </span>
                  <span className="command-meta">
                    {command.shortcut ? <kbd>{command.shortcut}</kbd> : null}
                    <span className="quick-open-kind">{command.group}</span>
                  </span>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}

/** Commands matching query, best first; all commands in order when it's empty. */
export function rankCommands(commands: Command[], query: string): Command[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return commands;
  }
  return commands
    .map((command, order) => ({ command, order, score: fuzzyScore(`${command.group}: ${command.label}`.toLowerCase(), command.label.toLowerCase(), needle) }))
    .filter((match) => match.score > 0)
    .sort((left, right) => right.score - left.score || left.order - right.order)
    .map((match) => match.command);
}

/**
 * 0 when needle's characters don't all appear in order in haystack. Higher
 * for matches in the label itself, at word starts, and consecutive.
 */
function fuzzyScore(haystack: string, label: string, needle: string): number {
  const inLabel = label.indexOf(needle);
  if (inLabel !== -1) {
    return 1000 - inLabel + (inLabel === 0 || label[inLabel - 1] === ' ' ? 200 : 0);
  }
  let score = 1;
  let position = -1;
  let previous = -2;
  for (const char of needle) {
    position = haystack.indexOf(char, position + 1);
    if (position === -1) {
      return 0;
    }
    if (position === previous + 1) score += 5;
    if (position === 0 || ' :'.includes(haystack[position - 1])) score += 8;
    previous = position;
  }
  return score;
}
