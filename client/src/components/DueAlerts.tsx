import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  fetchDueAlerts,
  type DueAlert,
  type DueAlertKind,
} from "../api/alerts";
import { manilaToday } from "../lib/dates";
import { formatPeso } from "../lib/formatPeso";
import { missedCyclesText } from "../lib/cycles";
import { BellIcon } from "./icons";

/**
 * Global due-soon alerts. Motion/three-free (the app shell is eager).
 *
 * The panel never opens on its own: it used to cover page content on every
 * route. A trigger with a live count sits in the side rail (tablet/desktop,
 * `variant="rail"`) or as a round bell in the phone corner
 * (`variant="phone"`); the count turns sili-red when anything is overdue.
 * The panel closes on Escape, an outside click, or a route change.
 *
 * Per-alert dismissals live for the current Manila business day only, and
 * the server's cycle key (kind:id:due_date) makes the next recurrence
 * re-alert. Instances stay in sync through a window event.
 */

export const DISMISS_KEY = "solace:due-alerts:dismissed:v1";
const SYNC_EVENT = "solace:due-alerts:dismissed";

const KIND_LABEL: Record<DueAlertKind, string> = {
  bill: "Bill",
  loan: "Loan",
  payable: "Payable",
};

const LEDGER: Record<DueAlertKind, { to: string; name: string }> = {
  bill: { to: "/finance/bills", name: "bills" },
  loan: { to: "/finance/loans", name: "loans" },
  payable: { to: "/finance/payables", name: "payables" },
};

interface Dismissals {
  date: string;
  keys: string[];
}

/** Stored keys are only valid for the business day that dismissed them. */
function readDismissed(): Dismissals {
  try {
    const raw = localStorage.getItem(DISMISS_KEY);
    if (raw === null) return { date: "", keys: [] };
    const parsed = JSON.parse(raw) as { date?: unknown; keys?: unknown };
    if (typeof parsed?.date === "string" && Array.isArray(parsed.keys)) {
      return {
        date: parsed.date,
        keys: parsed.keys.filter(
          (key): key is string => typeof key === "string",
        ),
      };
    }
  } catch {
    // Corrupt or unavailable storage reads as "nothing dismissed".
  }
  return { date: "", keys: [] };
}

function dayCount(days: number): string {
  return days === 1 ? "1 day" : `${days} days`;
}

export function dueStatusText(alert: Pick<DueAlert, "days_until">): string {
  if (alert.days_until < 0) {
    return `Overdue by ${dayCount(-alert.days_until)}`;
  }
  if (alert.days_until === 0) return "Due today";
  return `Due in ${dayCount(alert.days_until)}`;
}

/** Alerts query + today's dismissals, shared by every trigger instance. */
export function useDueAlerts() {
  const [dismissed, setDismissed] = useState<Dismissals>(readDismissed);
  const today = manilaToday();
  const activeKeys = dismissed.date === today ? dismissed.keys : [];

  useEffect(() => {
    const sync = () => setDismissed(readDismissed());
    window.addEventListener(SYNC_EVENT, sync);
    return () => window.removeEventListener(SYNC_EVENT, sync);
  }, []);

  const alertsQuery = useQuery({
    queryKey: ["due-alerts"],
    queryFn: fetchDueAlerts,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  const alerts = alertsQuery.isError ? [] : (alertsQuery.data?.alerts ?? []);
  const visible = alerts.filter((alert) => !activeKeys.includes(alert.key));

  const persist = useCallback(
    (keys: string[]) => {
      const day = manilaToday();
      const current = readDismissed();
      const base = current.date === day ? current.keys : [];
      const next = [...new Set([...base, ...keys])];
      setDismissed({ date: day, keys: next });
      try {
        localStorage.setItem(
          DISMISS_KEY,
          JSON.stringify({ date: day, keys: next }),
        );
      } catch {
        // Storage unavailable (private mode) — the in-memory hide still holds.
      }
      window.dispatchEvent(new Event(SYNC_EVENT));
    },
    [],
  );

  return {
    visible,
    overdueCount: visible.filter((alert) => alert.overdue).length,
    dismiss: (key: string) => persist([key]),
    dismissAll: () => persist(visible.map((alert) => alert.key)),
  };
}

function triggerLabel(count: number, overdue: number): string {
  const due = `${count} due ${count === 1 ? "alert" : "alerts"}`;
  return overdue > 0 ? `${due}, ${overdue} overdue` : due;
}

function CountBadge({ count, overdue }: { count: number; overdue: boolean }) {
  return (
    <span
      data-count=""
      className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-bold leading-none ${
        overdue ? "bg-danger text-white" : "bg-accent-soft text-ink"
      }`}
    >
      {count}
    </span>
  );
}

export default function DueAlerts({
  variant = "phone",
}: {
  /** `rail`: row inside the side nav; `phone`: bell in the top corner of the page (scrolls away with it). */
  variant?: "rail" | "phone";
}) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const { visible, overdueCount, dismiss, dismissAll } = useDueAlerts();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    function onPointer(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  useEffect(() => {
    if (open && visible.length === 0) setOpen(false);
  }, [open, visible.length]);

  if (visible.length === 0) return null;

  const hasOverdue = overdueCount > 0;
  const label = triggerLabel(visible.length, overdueCount);

  const trigger =
    variant === "rail" ? (
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={label}
        onClick={() => setOpen((value) => !value)}
        className={`press focus-paper flex min-h-11 w-full items-center gap-3 rounded-box px-3 py-2.5 text-[15px] font-semibold max-lg:justify-center max-lg:px-0 ${
          open ? "bg-paper/10 text-paper" : "text-paper/75 hover:bg-paper/10 hover:text-paper"
        }`}
      >
        <span className="relative">
          <BellIcon className="h-5 w-5 shrink-0" />
          <span className="absolute -top-2 -right-2.5 lg:hidden">
            <CountBadge count={visible.length} overdue={hasOverdue} />
          </span>
        </span>
        <span className="max-lg:hidden">Dues</span>
        <span className="ml-auto max-lg:hidden">
          <CountBadge count={visible.length} overdue={hasOverdue} />
        </span>
      </button>
    ) : (
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={label}
        onClick={() => setOpen((value) => !value)}
        className="press relative flex h-11 w-11 items-center justify-center rounded-full border border-line bg-surface text-ink shadow-float"
      >
        <BellIcon className="h-5 w-5" />
        <span className="absolute -top-1 -right-1">
          <CountBadge count={visible.length} overdue={hasOverdue} />
        </span>
      </button>
    );

  const panelPosition =
    variant === "rail"
      ? "fixed bottom-3 left-[5.75rem] lg:left-[15.75rem]"
      : "absolute top-full right-0 mt-2";

  return (
    <div
      ref={rootRef}
      className={variant === "rail" ? "w-full" : "absolute top-3 right-3 z-40"}
    >
      {trigger}
      {open ? (
        <section
          role="dialog"
          aria-label="Due soon"
          className={`${panelPosition} z-50 w-[min(22rem,calc(100vw-1.5rem))] rounded-[var(--radius-panel)] border border-line bg-surface p-4 text-ink shadow-float sheet-up`}
        >
          <header className="mb-2 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">Due soon</h2>
              <p className="text-xs text-muted">
                {hasOverdue
                  ? `${overdueCount} overdue, ${visible.length - overdueCount} coming up`
                  : `${visible.length} coming up`}
              </p>
            </div>
            <button
              type="button"
              onClick={dismissAll}
              className="press inline-flex min-h-11 items-center rounded-box px-2 text-xs font-semibold text-muted hover:bg-ink/[0.04] hover:text-ink"
            >
              Hide all for today
            </button>
          </header>
          <ul
            role="status"
            aria-live="polite"
            className="max-h-[60vh] divide-y divide-line overflow-y-auto"
          >
            {visible.map((alert) => {
              const ledger = LEDGER[alert.kind];
              return (
                <li
                  key={alert.key}
                  className="flex items-center justify-between gap-2 py-2.5"
                >
                  <Link
                    to={ledger.to}
                    aria-label={`View ${alert.label} in ${ledger.name}`}
                    className="group -mx-1 flex min-w-0 flex-1 flex-col rounded-box px-1 py-0.5 hover:bg-ink/[0.03]"
                  >
                    <span className="flex items-baseline gap-2">
                      <span className="truncate text-sm font-semibold group-hover:underline">
                        {alert.label}
                      </span>
                      <span className="text-xs text-muted">
                        {KIND_LABEL[alert.kind]}
                      </span>
                    </span>
                    <span className="flex items-baseline gap-2 text-xs">
                      <span className="font-semibold text-ink">
                        {formatPeso(alert.amount_cents)}
                      </span>
                      {missedCyclesText(alert.cycles, alert.installment_cents) ? (
                        <span className="text-muted">
                          {missedCyclesText(alert.cycles, alert.installment_cents)}
                        </span>
                      ) : null}
                      <span
                        className={`font-semibold ${
                          alert.overdue
                            ? "text-danger"
                            : alert.days_until === 0
                              ? "text-warn"
                              : "text-muted"
                        }`}
                      >
                        {dueStatusText(alert)}
                      </span>
                    </span>
                  </Link>
                  <button
                    type="button"
                    aria-label={`Hide ${alert.label} for today`}
                    onClick={() => dismiss(alert.key)}
                    className="press flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full text-lg leading-none text-muted hover:bg-ink/[0.04] hover:text-ink"
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
