import type { ReactNode } from "react";

/**
 * Labelled form row. The control lives inside the `<label>`, so native
 * association works for inputs, selects, and textareas alike. Label is
 * sentence case at medium weight; the hint is muted; an `error` line (if
 * given) replaces the hint in the danger tone.
 */
export function Field({
  label,
  hint,
  error,
  className = "",
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={`flex min-w-0 flex-col gap-1.5 text-sm ${className}`.trim()}>
      <span className="font-medium text-ink">{label}</span>
      {children}
      {error ? (
        <span className="text-xs font-medium text-danger">{error}</span>
      ) : hint ? (
        <span className="text-xs text-muted">{hint}</span>
      ) : null}
    </label>
  );
}
