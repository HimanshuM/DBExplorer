import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight, type LucideIcon } from 'lucide-react';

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
  | {
      /** Opens a nested menu to the side; ArrowRight or Enter opens it, ArrowLeft or Escape goes back. */
      kind: 'submenu';
      label: string;
      icon?: LucideIcon;
      disabled?: boolean;
      items: ContextMenuItem[];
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
  useEffect(() => {
    function close() {
      onClose();
    }
    function handlePointerDown(event: PointerEvent) {
      // Submenus render inside their parent menu, so one check covers every level.
      if (!(event.target as Element | null)?.closest?.('.context-menu')) {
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

  return <MenuLevel items={menu.items} anchor={{ x: menu.x, y: menu.y }} onClose={onClose} />;
}

type Anchor = { x: number; y: number; /** The parent item's left edge, to flip a submenu that won't fit on the right. */ flipX?: number };

function MenuLevel({
  items,
  anchor,
  onClose,
  onBack,
}: {
  items: ContextMenuItem[];
  anchor: Anchor;
  onClose: () => void;
  /** Set on a submenu: closes just this level and focuses its parent item. */
  onBack?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: anchor.x, top: anchor.y });
  const actionable = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.kind !== 'separator' && !item.disabled)
    .map(({ index }) => index);
  const [focusIndex, setFocusIndex] = useState(actionable[0] ?? -1);
  const [open, setOpen] = useState<{ index: number; anchor: Anchor; focus: boolean } | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const { width, height } = element.getBoundingClientRect();
    let left = anchor.x;
    if (anchor.flipX !== undefined && left + width > window.innerWidth - MARGIN) {
      left = anchor.flipX - width;
    }
    setPosition({
      left: Math.max(MARGIN, Math.min(left, window.innerWidth - width - MARGIN)),
      top: Math.max(MARGIN, Math.min(anchor.y, window.innerHeight - height - MARGIN)),
    });
  }, [anchor.x, anchor.y, anchor.flipX]);

  useEffect(() => {
    if (open?.focus) {
      return;
    }
    ref.current?.querySelector<HTMLElement>(`:scope > [data-index="${focusIndex}"]`)?.focus();
  }, [focusIndex, open]);

  function move(step: number) {
    if (actionable.length === 0) {
      return;
    }
    const current = actionable.indexOf(focusIndex);
    const next = (current + step + actionable.length) % actionable.length;
    setFocusIndex(actionable[next]);
  }

  function openSubmenu(index: number, focus: boolean) {
    const button = ref.current?.querySelector<HTMLElement>(`:scope > [data-index="${index}"]`);
    if (!button) {
      return;
    }
    const box = button.getBoundingClientRect();
    setFocusIndex(index);
    setOpen({ index, focus, anchor: { x: box.right + 2, y: box.top - 5, flipX: box.left - 2 } });
  }

  const openItem = open ? items[open.index] : undefined;

  return (
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      style={{ left: position.left, top: position.top }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        // Keys pressed inside a submenu bubble up through this element: leave them to the submenu.
        if ((event.target as HTMLElement).closest('.context-menu') !== event.currentTarget) {
          return;
        }
        const focused = items[focusIndex];
        switch (event.key) {
          case 'ArrowDown':
            event.preventDefault();
            setOpen(null);
            move(1);
            break;
          case 'ArrowUp':
            event.preventDefault();
            setOpen(null);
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
          case 'ArrowRight':
            if (focused?.kind === 'submenu') {
              event.preventDefault();
              openSubmenu(focusIndex, true);
            }
            break;
          case 'ArrowLeft':
            if (onBack) {
              event.preventDefault();
              onBack();
            }
            break;
          case 'Escape':
            event.preventDefault();
            event.stopPropagation();
            if (onBack) {
              onBack();
            } else {
              onClose();
            }
            break;
          case 'Tab':
            event.preventDefault();
            event.stopPropagation();
            onClose();
            break;
        }
      }}
    >
      {items.map((item, index) => {
        if (item.kind === 'separator') {
          return <div key={`separator-${index}`} className="context-menu-separator" role="separator" />;
        }
        const Icon = item.icon;
        const submenu = item.kind === 'submenu';
        return (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            data-index={index}
            aria-haspopup={submenu ? 'menu' : undefined}
            aria-expanded={submenu ? open?.index === index : undefined}
            tabIndex={index === focusIndex ? 0 : -1}
            className={[item.kind !== 'submenu' && item.danger ? 'danger' : '', open?.index === index ? 'open' : '']
              .filter(Boolean)
              .join(' ') || undefined}
            disabled={item.disabled}
            onMouseEnter={() => {
              if (item.disabled) {
                return;
              }
              if (submenu) {
                openSubmenu(index, false);
              } else {
                setOpen(null);
                setFocusIndex(index);
              }
            }}
            onClick={() => {
              if (item.kind === 'submenu') {
                openSubmenu(index, true);
                return;
              }
              onClose();
              item.onSelect();
            }}
          >
            <span className="context-menu-icon">{Icon ? <Icon size={14} strokeWidth={1.9} /> : null}</span>
            <span className="context-menu-label">{item.label}</span>
            {submenu ? (
              <span className="context-menu-hint"><ChevronRight size={13} strokeWidth={1.9} /></span>
            ) : item.hint ? (
              <span className="context-menu-hint">{item.hint}</span>
            ) : null}
          </button>
        );
      })}
      {open && openItem?.kind === 'submenu' ? (
        <SubmenuLevel
          key={open.index}
          items={openItem.items}
          anchor={open.anchor}
          focusFirst={open.focus}
          onClose={onClose}
          onBack={() => {
            setOpen(null);
            ref.current?.querySelector<HTMLElement>(`:scope > [data-index="${open.index}"]`)?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

/** A submenu takes focus only when opened from the keyboard; on hover the pointer moves into it. */
function SubmenuLevel(props: { items: ContextMenuItem[]; anchor: Anchor; focusFirst: boolean; onClose: () => void; onBack: () => void }) {
  const { focusFirst, ...rest } = props;
  const holder = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!focusFirst) {
      return;
    }
    holder.current?.querySelector<HTMLElement>('.context-menu > button:not(:disabled)')?.focus();
  }, [focusFirst]);
  return (
    <span ref={holder} className="context-submenu-holder">
      <MenuLevel {...rest} />
    </span>
  );
}
