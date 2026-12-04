import { useEffect, useRef, type ReactNode, type RefObject } from "react";

/**
 * Overlay primitives for the eager/POS chain.
 *
 * Both Dialog and BottomSheet deliberately avoid a JS animation library:
 * motion lives in the pure-CSS utilities (`.sheet-up`), keeping this file
 * on the eager/POS chain. The shared focus contract — trap Tab and restore
 * the opener's focus — lives here in {@link useDialogFocus} and is reused
 * verbatim by BottomSheet.
 */

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/**
 * On open: focus the panel and remember the previously focused element.
 * While open: Escape calls `onClose`, and Tab / Shift-Tab cycle within the
 * panel's focusable elements. On close / unmount: restore the opener's focus.
 *
 * Returns the ref to attach to the panel (which must be `tabIndex={-1}`).
 */
export function useDialogFocus(
  open: boolean,
  onClose: () => void,
): RefObject<HTMLDivElement | null> {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  // The page behind the overlay never scrolls. The panel itself owns any
  // overflow (see the Dialog / BottomSheet max-height classes).
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    restoreRef.current = previouslyFocused;
    panelRef.current?.focus();
    return () => previouslyFocused?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;

      const panel = panelRef.current;
      if (panel === null) return;
      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      if (focusable.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || active === panel || !panel.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !panel.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  return panelRef;
}

/**
 * Shared panel chrome for every centred modal: surface panel with the
 * panel radius and the floating-layer shadow, capped to the dynamic
 * viewport so a phone keyboard never cuts it off (the panel scrolls).
 */
export const DIALOG_PANEL_CLASS =
  "sheet-up max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto overscroll-contain rounded-[var(--radius-panel)] border border-line bg-surface px-5 pt-5 pb-[calc(1.5rem+env(safe-area-inset-bottom))] text-ink shadow-sheet outline-none sm:px-6 sm:pt-6";

/**
 * Title row shared by Dialog and BottomSheet. It sticks to the top of the
 * scrolling panel so the close control stays reachable on long forms.
 * The negative margins cancel the panel padding so the sticky band runs
 * edge to edge on the surface colour. Chrome measures a sticky `top` from
 * the scroll container's CONTENT edge (inside its padding), so `top` must
 * cancel the panel padding too; with `top-0` the header is pushed down by
 * the padding and covers the first line of the body.
 */
export function DialogHeader({
  title,
  onClose,
  closeLabel = "Close dialog",
}: {
  title: string;
  onClose: () => void;
  closeLabel?: string;
}) {
  return (
    <header className="sticky -top-5 z-10 -mx-5 -mt-5 mb-4 flex items-start justify-between gap-3 bg-surface px-5 pt-5 pb-2 sm:-top-6 sm:-mx-6 sm:-mt-6 sm:px-6 sm:pt-6">
      <h2 className="min-w-0 pt-1.5 text-xl font-semibold break-words">
        {title}
      </h2>
      <button
        type="button"
        onClick={onClose}
        aria-label={closeLabel}
        className="press -mr-2 -mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted hover:bg-ink/[0.05] hover:text-ink"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="h-5 w-5"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
        >
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </header>
  );
}

/**
 * Footer action row for dialogs and sheets. Phone: full-width buttons
 * stacked, primary last (nearest the thumb). From `sm`: one row aligned
 * right, primary last (rightmost). Put the secondary action first in the
 * markup and the primary action last.
 */
export function DialogActions({
  children,
  className = "",
}: {
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`mt-6 flex flex-col gap-2 *:w-full sm:flex-row sm:justify-end sm:*:w-auto ${className}`.trim()}
    >
      {children}
    </div>
  );
}

export function Dialog({
  open,
  onClose,
  title,
  children,
  className = "",
  closeLabel,
  backdropTestId = "dialog-backdrop",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children?: ReactNode;
  className?: string;
  /** Accessible name of the close control (default "Close dialog"). */
  closeLabel?: string;
  backdropTestId?: string;
}) {
  const panelRef = useDialogFocus(open, onClose);
  if (!open) return null;

  return (
    <div
      data-testid={backdropTestId}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4"
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className={`${DIALOG_PANEL_CLASS} ${className}`.trim()}
      >
        <DialogHeader title={title} onClose={onClose} closeLabel={closeLabel} />
        {children}
      </div>
    </div>
  );
}
