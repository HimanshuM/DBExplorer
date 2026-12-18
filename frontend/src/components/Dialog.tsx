import { useEffect, useRef, type ReactNode } from 'react';

/**
 * A centred modal. Escape and a click on the backdrop call onClose. Focus
 * moves into the dialog on open, stays inside while it is open (Tab wraps),
 * and returns to where it was on close.
 */
export function Dialog({
  title,
  icon,
  onClose,
  children,
  footer,
  className = '',
  role = 'dialog',
  initialFocus,
}: {
  title: ReactNode;
  icon?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  role?: 'dialog' | 'alertdialog';
  /** CSS selector, inside the dialog, of the element to focus first. */
  initialFocus?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Escape, and Tab with focus outside the dialog (e.g. after the focused
  // button became disabled), are handled at the window so they always work.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const element = ref.current;
      if (!element || element.contains(document.activeElement)) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        focusable(element)[0]?.focus();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = ref.current;
    const first = (initialFocus && element?.querySelector<HTMLElement>(initialFocus)) || focusable(element)[0];
    first?.focus();
    return () => previous?.focus?.();
  }, [initialFocus]);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onCloseRef.current();
        }
      }}
    >
      <div
        ref={ref}
        className={`dialog ${className}`.trim()}
        role={role}
        aria-modal="true"
        aria-labelledby="dialog-title"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onCloseRef.current();
            return;
          }
          if (event.key === 'Tab') {
            const items = focusable(ref.current);
            if (items.length === 0) {
              return;
            }
            const first = items[0];
            const last = items[items.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <header className="dialog-header">
          {icon}
          <h2 id="dialog-title">{title}</h2>
        </header>
        <div className="dialog-body">{children}</div>
        {footer ? <footer className="dialog-footer">{footer}</footer> : null}
      </div>
    </div>
  );
}

function focusable(root: HTMLElement | null) {
  if (!root) {
    return [];
  }
  return Array.from(
    root.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex]:not([tabindex="-1"])'),
  ).filter((element) => !element.hasAttribute('disabled') && element.offsetParent !== null);
}

export type ConfirmRequest = {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
};

/** Asks a yes/no question; the safe choice (Cancel) has focus. */
export function ConfirmDialog({ request, onClose }: { request: ConfirmRequest; onClose: () => void }) {
  return (
    <Dialog
      title={request.title}
      role="alertdialog"
      className="confirm-dialog"
      onClose={onClose}
      initialFocus="[data-cancel]"
      footer={
        <>
          <button type="button" data-cancel onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={request.danger ? 'danger' : 'primary'}
            onClick={() => {
              onClose();
              request.onConfirm();
            }}
          >
            {request.confirmLabel}
          </button>
        </>
      }
    >
      <p className="dialog-text">{request.message}</p>
    </Dialog>
  );
}
