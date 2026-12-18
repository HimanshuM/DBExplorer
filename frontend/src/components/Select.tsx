import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

export type Option = {
  value: string;
  label: string;
};

type SelectProps = {
  options: Option[];
  value: string;
  disabled?: boolean;
  emptyLabel?: string;
  ariaLabel: string;
  /** id of a visible label element, used instead of ariaLabel when given. */
  labelledBy?: string;
  className?: string;
  onChange: (value: string) => void;
};

/**
 * A dropdown that keeps focus on its trigger button the whole time: options
 * never take focus, and it closes on a pointer press outside rather than on
 * blur. Focus and blur on click differ between Chromium and WebKitGTK (the
 * engine of the desktop window), so nothing here depends on them.
 */
export function Select({
  options,
  value,
  disabled = false,
  emptyLabel = 'Select',
  ariaLabel,
  labelledBy,
  className,
  onChange,
}: SelectProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listID = useId();
  const selectedIndex = useMemo(() => options.findIndex((option) => option.value === value), [options, value]);
  const selectedLabel = options[selectedIndex]?.label || emptyLabel;

  useEffect(() => {
    if (disabled) {
      setOpen(false);
    }
  }, [disabled]);

  useEffect(() => {
    if (!open) {
      return;
    }
    function handlePointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleFocusIn(event: FocusEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('focusin', handleFocusIn);
    window.addEventListener('blur', closeMenu);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('focusin', handleFocusIn);
      window.removeEventListener('blur', closeMenu);
    };
  }, [open]);

  useEffect(() => {
    if (open && activeIndex >= 0) {
      listRef.current
        ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeIndex]);

  function closeMenu() {
    setOpen(false);
  }

  function openMenu() {
    if (disabled || options.length === 0) {
      return;
    }
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  }

  function selectIndex(index: number) {
    const option = options[index];
    setOpen(false);
    triggerRef.current?.focus();
    if (option && option.value !== value) {
      onChange(option.value);
    }
  }

  return (
    <div ref={rootRef} className={className ? `connection-menu ${className}` : 'connection-menu'}>
      <button
        ref={triggerRef}
        type="button"
        className="connection-menu-trigger"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listID : undefined}
        aria-label={labelledBy ? undefined : ariaLabel}
        aria-labelledby={labelledBy}
        aria-activedescendant={open && activeIndex >= 0 ? `${listID}-${activeIndex}` : undefined}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={(event) => {
          if (disabled) {
            return;
          }
          const last = options.length - 1;
          switch (event.key) {
            case 'ArrowDown':
              event.preventDefault();
              if (open) setActiveIndex((index) => Math.min(last, index + 1));
              else openMenu();
              break;
            case 'ArrowUp':
              event.preventDefault();
              if (open) setActiveIndex((index) => Math.max(0, index - 1));
              else openMenu();
              break;
            case 'Home':
              if (open) {
                event.preventDefault();
                setActiveIndex(0);
              }
              break;
            case 'End':
              if (open) {
                event.preventDefault();
                setActiveIndex(last);
              }
              break;
            case 'Enter':
            case ' ':
              event.preventDefault();
              if (open && activeIndex >= 0) selectIndex(activeIndex);
              else openMenu();
              break;
            case 'Escape':
              if (open) {
                // Close the menu only, not a dialog it sits in.
                event.preventDefault();
                event.stopPropagation();
                closeMenu();
              }
              break;
            case 'Tab':
              closeMenu();
              break;
          }
        }}
      >
        <span>{selectedLabel}</span>
        <span className="connection-menu-chevron"><ChevronDown size={14} strokeWidth={2} /></span>
      </button>
      {open && (
        <div
          ref={listRef}
          id={listID}
          className="connection-menu-list"
          role="listbox"
          aria-label={ariaLabel}
          // Keep focus on the trigger: a press inside the list moves nothing.
          onMouseDown={(event) => event.preventDefault()}
        >
          {options.map((option, index) => {
            const selected = option.value === value;
            const classNames = ['connection-menu-option'];
            if (selected) classNames.push('selected');
            if (index === activeIndex) classNames.push('active');
            return (
              <div
                key={option.value}
                id={`${listID}-${index}`}
                data-index={index}
                className={classNames.join(' ')}
                role="option"
                aria-selected={selected}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => selectIndex(index)}
              >
                <span>{option.label}</span>
                {selected && (
                  <span className="connection-menu-check">
                    <Check size={14} strokeWidth={2} />
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
