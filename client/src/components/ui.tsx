import type { MouseEventHandler, ReactNode } from "react";

/**
 * Core UI primitives shared by every page.
 *
 * Deliberately motion/three-free: these land in the eager/POS chunk, so
 * all animation lives in the pure-CSS utilities (`.press`) rather than a
 * JS animation library.
 *
 * Visual rules (see index.css tokens): panels are white on steamed-milk
 * paper with a hairline border and the 14px panel radius; controls use the
 * 10px box radius; pills are fully round. Labels are sentence case. Big
 * numbers use the display face via `.figure`.
 */

export type Tone = "default" | "ok" | "danger" | "warn";

const TONE_TEXT: Record<Tone, string> = {
  default: "text-ink",
  ok: "text-ok",
  danger: "text-danger",
  warn: "text-warn",
};

/**
 * One consistent content frame for every standard page: the same max
 * width, page padding, and section rhythm on every route (enforced by
 * page-frame-guard.test.ts). Login (centered login card) and POS
 * (full-bleed register) are the only deliberate exceptions.
 */
export function PageFrame({ children }: { children?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 sm:gap-8 sm:px-6 sm:py-10 lg:px-10">
      {children}
    </div>
  );
}

/**
 * Standard page header: title, an optional one-line description, and an
 * optional action cluster that wraps under the title on phones and sits to
 * the right from `sm` up. Use it on every framed page so titles line up.
 */
export function PageHeader({
  title,
  description,
  actions,
  eyebrow,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Optional small context line above the title (e.g. a date). */
  eyebrow?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1.5">
        {eyebrow ? (
          <p className="text-sm font-medium text-muted">{eyebrow}</p>
        ) : null}
        <h1 className="page-title">{title}</h1>
        {description ? (
          <p className="max-w-prose text-sm text-muted">{description}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          {actions}
        </div>
      ) : null}
    </header>
  );
}

/** White panel with an optional `title` + `action` header. */
export function Box({
  title,
  action,
  description,
  className = "",
  children,
}: {
  title?: ReactNode;
  action?: ReactNode;
  /** Optional one-line helper under the title. */
  description?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label={typeof title === "string" ? title : undefined}
      className={`rounded-[var(--radius-panel)] border border-line bg-surface p-4 sm:p-5 ${className}`.trim()}
    >
      {title ? (
        <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="text-lg font-semibold">{title}</h2>
            {description ? (
              <p className="text-xs text-muted">{description}</p>
            ) : null}
          </div>
          {action}
        </header>
      ) : null}
      {children}
    </section>
  );
}

/** Small labelled stat; `tone` colors the value text. */
export function StatChip({
  label,
  value,
  tone = "default",
  hint,
}: {
  label: ReactNode;
  value: ReactNode;
  tone?: Tone;
  hint?: ReactNode;
}) {
  return (
    <div className="rounded-box flex flex-col gap-0.5 border border-line bg-surface px-4 py-3">
      <p className="label text-xs text-muted">{label}</p>
      <p className={`figure text-xl ${TONE_TEXT[tone]}`}>{value}</p>
      {hint ? <p className="text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

export type BadgeTone = "neutral" | "danger" | "ok" | "warn" | "accent";

const BADGE_TONE: Record<BadgeTone, string> = {
  neutral: "bg-ink/[0.06] text-muted",
  danger: "bg-danger-tint text-danger",
  ok: "bg-ok-tint text-ok",
  warn: "bg-warn-tint text-warn",
  accent: "bg-accent-tint text-accent",
};

/** Compact tinted status pill. */
export function Badge({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: BadgeTone;
}) {
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${BADGE_TONE[tone]}`}
    >
      {children}
    </span>
  );
}

export type ButtonVariant = "primary" | "outline" | "danger" | "ghost" | "accent";
export type ButtonSize = "md" | "lg";

const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-ink text-paper hover:bg-ink/90",
  accent: "bg-accent text-white hover:bg-accent/90",
  outline:
    "border border-ink/15 bg-surface hover:border-ink/45 hover:bg-ink/[0.03]",
  danger: "border border-danger bg-surface text-danger hover:bg-danger/5",
  ghost: "text-muted underline hover:text-ink",
};

const BUTTON_SIZE: Record<ButtonSize, string> = {
  md: "min-h-11 px-4 py-2 text-sm font-semibold",
  lg: "min-h-12 px-5 py-3 text-base font-semibold",
};

/** Shared button. `loading` disables the control and sets `aria-busy`. */
export function Button({
  children,
  variant = "outline",
  size = "md",
  type = "button",
  disabled,
  loading,
  onClick,
  className = "",
  ariaLabel,
  ariaPressed,
}: {
  children: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  loading?: boolean;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  className?: string;
  ariaLabel?: string;
  ariaPressed?: boolean;
}) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading ? "true" : undefined}
      aria-label={ariaLabel}
      aria-pressed={ariaPressed}
      onClick={onClick}
      className={`press inline-flex items-center justify-center gap-2 rounded-box disabled:opacity-50 ${BUTTON_SIZE[size]} ${BUTTON_VARIANT[variant]} ${className}`.trim()}
    >
      {children}
    </button>
  );
}

/**
 * Segmented toggle group (period pickers, filters). Selection is exposed
 * through aria-pressed so the control reads as a toggle group.
 */
export function SegmentedControl<T extends string>({
  ariaLabel,
  options,
  selected,
  onChange,
}: {
  ariaLabel: string;
  options: readonly { value: T; label: string }[];
  selected: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex shrink-0 rounded-box bg-ink/[0.05] p-0.5"
    >
      {options.map((option) => {
        const isSelected = selected === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={isSelected}
            onClick={() => onChange(option.value)}
            className={`press min-h-11 rounded-[8px] px-3.5 text-xs font-semibold ${
              isSelected
                ? "bg-surface text-ink shadow-soft"
                : "text-muted hover:text-ink"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Centered "nothing to show" panel with an optional action node. */
export function EmptyState({
  message,
  children,
}: {
  message: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-box border border-dashed border-ink/15 bg-surface/60 px-4 py-8 text-center">
      <p className="text-sm text-muted">{message}</p>
      {children}
    </div>
  );
}
