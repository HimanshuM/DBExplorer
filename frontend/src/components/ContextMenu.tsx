import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type LucideIcon } from 'lucide-react';

export type ContextMenuItem =
  | {
      kind?: 'item';
      label: string;
      icon?: LucideIcon;
      hint?: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    }
  | { kind: 'separator' };

export type ContextMenuState = {
  x: number;
  y: number;
  items: ContextMenuItem[];
  /** Element to give focus back to when the menu closes. */
  returnFocus?: HTMLElement | null;
};

const MARGIN = 6;

/** A small floating menu, opened at a point; closes on Escape, outside click, scroll or blur. */
export function ContextMenu({ menu, onClose }: { menu: ContextMenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: menu.x, top: menu.y });
  const actionable = menu.items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.kind !== 'separator' && !item.disabled)
    .map(({ index }) => index);
  const [focusIndex, setFocusIndex] = useState(actionable[0] ?? -1);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const { width, height } = element.getBoundingClientRect();
    setPosition({
      left: Math.max(MARGIN, Math.min(menu.x, window.innerWidth - width - MARGIN)),
      top: Math.max(MARGIN, Math.min(menu.y, window.innerHeight - height - MARGIN)),
    });
  }, [menu.x, menu.y]);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>(`[data-index="${focusIndex}"]`)?.focus();
  }, [focusIndex]);

  useEffect(() => {
    function close() {
      onClose();
    }
    function handlePointerDown(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) {
        onClose();
      }
    }
    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    window.addEventListener('wheel', close, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('wheel', close);
    };
  }, [onClose]);

  function move(step: number) {
    if (actionable.length === 0) {
      return;
    }
    const current = actionable.indexOf(focusIndex);
    const next = (current + step + actionable.length) % actionable.length;
    setFocusIndex(actionable[next]);
  }

  return (
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      style={{ left: position.left, top: position.top }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        switch (event.key) {
          case 'ArrowDown':
            event.preventDefault();
            move(1);
            break;
          case 'ArrowUp':
            event.preventDefault();
            move(-1);
            break;
          case 'Home':
            event.preventDefault();
            setFocusIndex(actionable[0] ?? -1);
            break;
          case 'End':
            event.preventDefault();
            setFocusIndex(actionable[actionable.length - 1] ?? -1);
            break;
          case 'Escape':
          case 'Tab':
            event.preventDefault();
            event.stopPropagation();
            onClose();
            break;
        }
      }}
    >
      {menu.items.map((item, index) => {
        if (item.kind === 'separator') {
          return <div key={`separator-${index}`} className="context-menu-separator" role="separator" />;
        }
        const Icon = item.icon;
        return (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            data-index={index}
            tabIndex={index === focusIndex ? 0 : -1}
            className={item.danger ? 'danger' : undefined}
            disabled={item.disabled}
            onMouseEnter={() => !item.disabled && setFocusIndex(index)}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
          >
            <span className="context-menu-icon">{Icon ? <Icon size={14} strokeWidth={1.9} /> : null}</span>
            <span className="context-menu-label">{item.label}</span>
            {item.hint ? <span className="context-menu-hint">{item.hint}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
