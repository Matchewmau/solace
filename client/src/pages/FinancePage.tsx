import { useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchDashboard, type UpcomingDue } from "../api/dashboard";
import {
  fetchFinanceMonth,
  type FinanceMonth,
  type MissingPaidDate,
  type UncollectedSale,
} from "../api/financeMonth";
import {
  deleteOwnerEntry,
  postOwnerEntry,
  type OwnerEntry,
  type OwnerEntryKind,
} from "../api/finance";
import { patchSalePaid, patchSaleVoid } from "../api/sales";
import { formatPeso } from "../lib/formatPeso";
import { missedCyclesText } from "../lib/cycles";
import { useBusinessDay } from "../lib/dates";
import { Bars } from "../components/charts";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Dialog, DialogActions } from "../components/Dialog";
import { Field } from "../components/Field";
import { Badge, Box, Button, PageFrame, PageHeader } from "../components/ui";
import { Reveal, StaggerGroup, StaggerSection } from "../components/motion";

/**
 * Finance (/finance): one month's books, picked with ?month=YYYY-MM.
 *
 * The statement is the page's anchor: collected money in, money out by
 * kind, and net, read top to bottom like a till slip. Beside it the month
 * is compared with the same days of last month. Anything that makes the
 * numbers wrong (orders never collected, payments with no date) is listed
 * with a way to fix it. Ledgers and upcoming dues are "as of today" and do
 * not change with the month. Lazy route chunk, motion imports are allowed.
 */

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;
const MONTHS_SHORT = MONTHS.map((name) => name.slice(0, 3));
const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Validated chart pair (dataviz validator, light surface): brand brown + blue. */
const IN_COLOR = "#9a5a26";
const OUT_COLOR = "#2a72a8";

const MONEY_OUT_KINDS = [
  { key: "expenses_cents", label: "Expenses", to: "/finance/expenses" },
  { key: "bills_cents", label: "Bills", to: "/finance/bills" },
  { key: "payables_cents", label: "Payables", to: "/finance/payables" },
  { key: "loans_cents", label: "Loan payments", to: "/finance/loans" },
  { key: "salaries_cents", label: "Salaries", to: "/finance/salaries" },
] as const;

const LEDGER_BY_KIND: Record<UpcomingDue["kind"], string> = {
  bill: "/finance/bills",
  payable: "/finance/payables",
  loan: "/finance/loans",
};
const DUE_KIND_LABEL: Record<UpcomingDue["kind"], string> = {
  bill: "Bill",
  payable: "Payable",
  loan: "Loan",
};
const DUES_SHOWN = 4;

const PANEL_LINK =
  "inline-flex min-h-11 items-center px-2 text-sm font-semibold text-muted underline underline-offset-2 hover:text-ink";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** `2026-10` → `October 2026`. */
export function monthLabel(month: string): string {
  const name = MONTHS[Number(month.slice(5, 7)) - 1];
  return name ? `${name} ${month.slice(0, 4)}` : month;
}

/** Step a YYYY-MM month by `delta` months. */
export function shiftMonth(month: string, delta: number): string {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7)) - 1 + delta;
  const y = year + Math.floor(index / 12);
  const m = ((index % 12) + 12) % 12;
  return `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** `2026-11-04` → `4 Nov`. */
function shortDate(date: string): string {
  return `${Number(date.slice(8, 10))} ${MONTHS_SHORT[Number(date.slice(5, 7)) - 1] ?? ""}`;
}

/** `2026-10-16 20:46:00` → `Fri 16 Oct, 8:46pm`. */
function stampLabel(stamp: string): string {
  const day = stamp.slice(0, 10);
  const weekday = WEEKDAYS_SHORT[new Date(`${day}T00:00:00Z`).getUTCDay()];
  const hour = Number(stamp.slice(11, 13));
  const minute = stamp.slice(14, 16);
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${weekday} ${shortDate(day)}, ${h12}:${minute}${hour < 12 ? "am" : "pm"}`;
}

/** The period the month figures cover: "1–4 December" while running. */
function periodLabel(data: FinanceMonth): string {
  const name = MONTHS[Number(data.month.slice(5, 7)) - 1];
  if (data.elapsed_days === 0) return "Not started yet";
  if (data.running) {
    return data.elapsed_days === 1 ? `1 ${name} so far` : `1–${data.elapsed_days} ${name} so far`;
  }
  return `Whole of ${name}`;
}

function compareLabel(data: FinanceMonth): string {
  const prev = MONTHS[Number(data.compare.month.slice(5, 7)) - 1];
  const through = Number(data.compare.through.slice(8, 10));
  return data.running ? `Same days of ${prev}, 1–${through}` : `All of ${prev}`;
}

/* ---------------------------------------------------------------- pieces */

function ChevronIcon({ dir }: { dir: "left" | "right" }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="h-4 w-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={dir === "left" ? "M10 3.5 5.5 8 10 12.5" : "M6 3.5 10.5 8 6 12.5"} />
    </svg>
  );
}

function MonthPicker({
  month,
  currentMonth,
  firstMonth,
  onChange,
}: {
  month: string;
  currentMonth: string;
  firstMonth: string | null;
  onChange: (month: string) => void;
}) {
  const earliest = firstMonth && firstMonth < currentMonth ? firstMonth : currentMonth;
  const canBack = month > earliest;
  const canForward = month < currentMonth;
  const stepButton =
    "press flex h-11 w-11 items-center justify-center rounded-box text-ink hover:bg-ink/[0.05] disabled:cursor-not-allowed disabled:text-ink/25 disabled:hover:bg-transparent";
  return (
    <div className="flex items-center gap-2">
      {month !== currentMonth ? (
        <Button
          variant="ghost"
          className="whitespace-nowrap px-3"
          onClick={() => onChange(currentMonth)}
        >
          This month
        </Button>
      ) : null}
      <div
        role="group"
        aria-label="Month"
        className="flex items-center rounded-[var(--radius-panel)] border border-line bg-surface p-1"
      >
        <button
          type="button"
          className={stepButton}
          aria-label={`Previous month, ${monthLabel(shiftMonth(month, -1))}`}
          disabled={!canBack}
          onClick={() => onChange(shiftMonth(month, -1))}
        >
          <ChevronIcon dir="left" />
        </button>
        <p aria-live="polite" className="min-w-36 px-2 text-center text-base font-semibold">
          {monthLabel(month)}
        </p>
        <button
          type="button"
          className={stepButton}
          aria-label={`Next month, ${monthLabel(shiftMonth(month, 1))}`}
          disabled={!canForward}
          onClick={() => onChange(shiftMonth(month, 1))}
        >
          <ChevronIcon dir="right" />
        </button>
      </div>
    </div>
  );
}

/** One statement line: label, dotted leader, amount. */
function StatementLine({
  label,
  value,
  sub = false,
  to,
  note,
}: {
  label: ReactNode;
  value: string;
  sub?: boolean;
  to?: string;
  note?: string;
}) {
  const text = to ? (
    <Link to={to} className="underline-offset-2 hover:text-accent hover:underline">
      {label}
    </Link>
  ) : (
    label
  );
  return (
    <div className={sub ? "pl-4 text-sm text-muted" : "text-base font-semibold"}>
      <div className="flex items-baseline">
        <dt className="shrink-0">{text}</dt>
        <span aria-hidden="true" className="leader" />
        <dd className={`figure shrink-0 ${sub ? "text-sm text-ink/80" : "text-lg"}`}>{value}</dd>
      </div>
      {note ? <p className="text-xs text-muted">{note}</p> : null}
    </div>
  );
}

/**
 * Owner money: separate statement block under Net. Top-ups and withdrawals
 * move cash but are not sales or spending, so they never touch net.
 */
function OwnerLines({ data, onManage }: { data: FinanceMonth; onManage: () => void }) {
  const owner = data.owner;
  return (
    <section
      aria-label="Owner money"
      className="mt-4 border-t border-dashed border-ink/20 pt-3"
    >
      <dl className="flex flex-col gap-2">
        <StatementLine
          label="Owner money"
          value={formatPeso(owner?.net_cents ?? 0)}
          note="Top-ups and withdrawals. Not sales or spending, so not in net."
        />
        {owner && owner.top_ups_cents > 0 ? (
          <StatementLine sub label="Top-ups" value={formatPeso(owner.top_ups_cents)} />
        ) : null}
        {owner && owner.withdrawals_cents > 0 ? (
          <StatementLine sub label="Withdrawals" value={formatPeso(-owner.withdrawals_cents)} />
        ) : null}
      </dl>
      <div className="-ml-2 mt-1">
        <button type="button" onClick={onManage} className={PANEL_LINK}>
          {owner && owner.count > 0 ? "View owner money" : "Record owner money"}
        </button>
      </div>
    </section>
  );
}

const OWNER_KIND_LABEL: Record<OwnerEntryKind, string> = {
  top_up: "Top-up",
  withdrawal: "Withdrawal",
};

/** List the month's owner entries (with delete) and record a new one. */
function OwnerMoneyDialog({
  open,
  month,
  entries,
  today,
  onClose,
  onChanged,
}: {
  open: boolean;
  month: string;
  entries: OwnerEntry[];
  today: string;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const monthEnd = shiftMonth(month, 1) + "-01";
  const defaultDate = today.slice(0, 7) === month ? today : prevDay(monthEnd);
  const [kind, setKind] = useState<OwnerEntryKind>("top_up");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(defaultDate);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const amount_cents = Math.round(Number(amount) * 100);
    if (!Number.isInteger(amount_cents) || amount_cents <= 0) {
      setError("Enter an amount above zero.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today) {
      setError("Date must be today or an earlier day.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await postOwnerEntry({ kind, amount_cents, date, note });
      setAmount("");
      setNote("");
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that entry.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: number) => {
    setBusy(true);
    setError(null);
    try {
      await deleteOwnerEntry(id);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete that entry.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={`Owner money, ${monthLabel(month)}`}>
      <p className="text-sm text-muted">
        Cash you put into the business or take out of it. It is never counted as a sale or an
        expense.
      </p>
      {entries.length > 0 ? (
        <ul aria-label="Owner entries" className="mt-3 divide-y divide-line">
          {entries.map((entry) => (
            <li key={entry.id} className="flex items-center justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <p className="text-sm font-semibold">
                  {OWNER_KIND_LABEL[entry.kind]},{" "}
                  {formatPeso(entry.kind === "withdrawal" ? -entry.amount_cents : entry.amount_cents)}
                </p>
                <p className="text-xs text-muted">
                  {shortDate(entry.date)}
                  {entry.note ? `, ${entry.note}` : ""}
                </p>
              </div>
              <Button
                variant="ghost"
                className="px-3"
                disabled={busy}
                ariaLabel={`Delete ${OWNER_KIND_LABEL[entry.kind].toLowerCase()} of ${formatPeso(entry.amount_cents)} on ${shortDate(entry.date)}`}
                onClick={() => void remove(entry.id)}
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        aria-label="Owner money form"
        className="mt-4 flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label="Type">
          <select
            className="field"
            value={kind}
            onChange={(event) => setKind(event.target.value as OwnerEntryKind)}
          >
            <option value="top_up">Top-up (money in from the owner)</option>
            <option value="withdrawal">Withdrawal (money out to the owner)</option>
          </select>
        </Field>
        <Field label="Amount (₱)">
          <input
            className="field"
            type="number"
            min="0"
            step="0.01"
            required
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            aria-label="Owner money amount in pesos"
          />
        </Field>
        <Field label="Date">
          <input
            className="field"
            type="date"
            required
            max={today}
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </Field>
        <Field label="Note" hint="Optional">
          <input
            className="field"
            type="text"
            maxLength={280}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <DialogActions>
          <Button onClick={onClose}>Close</Button>
          <Button type="submit" variant="primary" disabled={busy} loading={busy}>
            Save
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function prevDay(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

function Statement({ data, onOwner }: { data: FinanceMonth; onOwner: () => void }) {
  const kinds = MONEY_OUT_KINDS.filter((kind) => data.money_out.by_kind[kind.key] > 0);
  const netTone = data.net_cents >= 0 ? "text-ok" : "text-danger";
  return (
    <section aria-label="Month statement" className="receipt-wrap">
      <div className="receipt px-5 pt-5 sm:px-7 sm:pt-6">
        <header className="mb-5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="font-display text-2xl font-semibold">{monthLabel(data.month)}</h2>
          <p className="text-sm text-muted">{periodLabel(data)}</p>
        </header>
        <dl className="flex flex-col gap-2">
          <StatementLine label="Money in" value={formatPeso(data.money_in.total_cents)} />
          <StatementLine sub label="Cash" value={formatPeso(data.money_in.cash_cents)} />
          <StatementLine sub label="GCash" value={formatPeso(data.money_in.gcash_cents)} />
          {data.money_in.uncollected_count > 0 ? (
            <StatementLine
              sub
              label={`Not collected (${data.money_in.uncollected_count})`}
              value={formatPeso(data.money_in.uncollected_cents)}
              note="Rung up but never marked paid, so not counted above."
            />
          ) : null}
          <div className="mt-3">
            <StatementLine
              label="Money out"
              value={
                data.money_out.total_cents > 0
                  ? formatPeso(-data.money_out.total_cents)
                  : formatPeso(0)
              }
            />
          </div>
          {kinds.length === 0 ? (
            <p className="pl-4 text-sm text-muted">Nothing paid out yet.</p>
          ) : (
            kinds.map((kind) => (
              <StatementLine
                key={kind.key}
                sub
                to={kind.to}
                label={kind.label}
                value={formatPeso(data.money_out.by_kind[kind.key])}
              />
            ))
          )}
        </dl>
        <div className="mt-5 border-t-2 border-dashed border-ink/20 pt-4">
          <div className="flex items-baseline justify-between gap-4">
            <p className="text-base font-semibold">Net</p>
            <p
              data-testid="statement-net"
              className={`figure text-4xl [overflow-wrap:anywhere] sm:text-5xl ${netTone}`}
            >
              {formatPeso(data.net_cents)}
            </p>
          </div>
          <p className="mt-1 text-xs text-muted">
            {data.money_in.count} paid {data.money_in.count === 1 ? "sale" : "sales"}. Money in
            minus everything paid out, by the day it was paid.
          </p>
        </div>
        <OwnerLines data={data} onManage={onOwner} />
      </div>
    </section>
  );
}

type DeltaKind = "higher-is-good" | "higher-is-bad";

function Delta({ now, before, kind }: { now: number; before: number; kind: DeltaKind }) {
  const diff = now - before;
  if (diff === 0) return <span className="text-sm text-muted">No change</span>;
  const up = diff > 0;
  const good = kind === "higher-is-good" ? up : !up;
  const pct = before !== 0 ? Math.round((Math.abs(diff) / Math.abs(before)) * 100) : null;
  return (
    <span className={`text-sm font-semibold ${good ? "text-ok" : "text-danger"}`}>
      <span aria-hidden="true">{up ? "▲" : "▼"} </span>
      {up ? "Up " : "Down "}
      {formatPeso(Math.abs(diff))}
      {pct !== null && pct < 1000 ? ` (${pct}%)` : before === 0 ? " (new)" : ""}
    </span>
  );
}

function CompareRow({
  label,
  now,
  before,
  kind,
}: {
  label: string;
  now: number;
  before: number;
  kind: DeltaKind;
}) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted">was {formatPeso(before)}</p>
      </div>
      <Delta now={now} before={before} kind={kind} />
    </li>
  );
}

function Compare({ data }: { data: FinanceMonth }) {
  return (
    <Box title="Against last month" description={compareLabel(data)}>
      <ul className="divide-y divide-line">
        <CompareRow
          label="Money in"
          now={data.money_in.total_cents}
          before={data.compare.money_in_cents}
          kind="higher-is-good"
        />
        <CompareRow
          label="Money out"
          now={data.money_out.total_cents}
          before={data.compare.money_out_cents}
          kind="higher-is-bad"
        />
        <CompareRow
          label="Net"
          now={data.net_cents}
          before={data.compare.net_cents}
          kind="higher-is-good"
        />
      </ul>
    </Box>
  );
}

function FigureRow({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <li className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted">{hint}</p>
      </div>
      <p className="figure shrink-0 text-lg">{value}</p>
    </li>
  );
}

function KeyFigures({ data }: { data: FinanceMonth }) {
  const income = data.money_in.total_cents;
  const days = data.elapsed_days;
  const count = data.money_in.count;
  const margin = income > 0 ? Math.round((data.net_cents / income) * 100) : null;
  const cashShare = income > 0 ? Math.round((data.money_in.cash_cents / income) * 100) : null;
  return (
    <Box title="Key figures">
      <ul className="divide-y divide-line">
        <FigureRow
          label="Average a day"
          value={days > 0 ? formatPeso(Math.round(income / days)) : "—"}
          hint={days > 0 ? `money in over ${days} ${days === 1 ? "day" : "days"}` : "month not started"}
        />
        <FigureRow
          label="Average sale"
          value={count > 0 ? formatPeso(Math.round(income / count)) : "—"}
          hint={count > 0 ? `across ${count} paid ${count === 1 ? "sale" : "sales"}` : "no paid sales yet"}
        />
        <FigureRow
          label="Net margin"
          value={margin === null ? "—" : `${margin}%`}
          hint={
            margin === null
              ? "no money in yet"
              : margin < 0
                ? "paid out more than came in"
                : "of money in kept after paying out"
          }
        />
        <li className="py-3 first:pt-0 last:pb-0">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium">Cash and GCash</p>
              <p className="text-xs text-muted">check GCash against the app's history</p>
            </div>
            <p className="shrink-0 text-sm font-semibold">
              {cashShare === null ? "—" : `${cashShare}% cash, ${100 - cashShare}% GCash`}
            </p>
          </div>
          {cashShare !== null ? (
            <div aria-hidden="true" className="mt-2 flex h-2 gap-0.5 overflow-hidden rounded-full">
              <span className="rounded-l-full bg-ink" style={{ width: `${cashShare}%` }} />
              <span className="flex-1 rounded-r-full bg-accent-soft" />
            </div>
          ) : null}
        </li>
        <FigureRow
          label="Sales this year"
          value={formatPeso(data.ytd_sales_cents)}
          hint={`paid sales since 1 January ${data.month.slice(0, 4)}, for your BIR records`}
        />
      </ul>
    </Box>
  );
}

/* ------------------------------------------------------------ daily chart */

function DailyChart({ data }: { data: FinanceMonth }) {
  const [active, setActive] = useState<number | null>(null);
  const days = data.by_day;
  const max = days.reduce((peak, day) => Math.max(peak, day.in_cents, day.out_cents), 0);
  const lastDay = days.length;
  const ticks = new Set([1, 5, 10, 15, 20, 25, lastDay]);
  const shown = active !== null ? days[active] : null;
  const height = (cents: number) => (max > 0 ? `${Math.max((cents / max) * 100, cents > 0 ? 2 : 0)}%` : "0%");

  return (
    <Box
      title="Day by day"
      description="Money in and money out on each day"
      action={
        <div className="flex items-center gap-4 text-xs text-muted">
          <span className="flex items-center gap-1.5">
            <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm" style={{ background: IN_COLOR }} />
            Money in
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm" style={{ background: OUT_COLOR }} />
            Money out
          </span>
        </div>
      }
    >
      {max === 0 ? (
        <p className="py-6 text-center text-sm text-muted">No money in or out this month yet.</p>
      ) : (
        <>
          <p aria-live="polite" className="mb-3 min-h-5 text-sm">
            {shown ? (
              <>
                <span className="font-semibold">{stampLabel(`${shown.date} 00:00`).split(",")[0]}</span>
                <span className="text-muted">: in </span>
                <span className="font-semibold">{formatPeso(shown.in_cents)}</span>
                <span className="text-muted">, out </span>
                <span className="font-semibold">{formatPeso(shown.out_cents)}</span>
                <span className="text-muted">, net </span>
                <span
                  className={`font-semibold ${shown.in_cents - shown.out_cents >= 0 ? "text-ok" : "text-danger"}`}
                >
                  {formatPeso(shown.in_cents - shown.out_cents)}
                </span>
              </>
            ) : (
              <span className="text-muted">Point at a day to see its figures.</span>
            )}
          </p>
          <div
            role="group"
            aria-label="Daily money in and out. Use arrow keys to move between days."
            tabIndex={0}
            className="rounded-box outline-none focus-visible:ring-2 focus-visible:ring-accent"
            onFocus={() => setActive((current) => current ?? 0)}
            onBlur={() => setActive(null)}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight") {
                event.preventDefault();
                setActive((current) => Math.min((current ?? -1) + 1, lastDay - 1));
              } else if (event.key === "ArrowLeft") {
                event.preventDefault();
                setActive((current) => Math.max((current ?? 1) - 1, 0));
              } else if (event.key === "Escape") {
                setActive(null);
              }
            }}
            onMouseLeave={() => setActive(null)}
          >
            <div className="relative flex h-40 items-end gap-[2px] border-b border-line sm:h-48">
              {days.map((day, index) => {
                const future = data.running && day.date > data.date;
                return (
                  <div
                    key={day.date}
                    data-day={day.date}
                    className={`flex h-full min-w-0 flex-1 items-end justify-center gap-[2px] rounded-t-sm ${
                      active === index ? "bg-ink/[0.05]" : ""
                    } ${future ? "opacity-30" : ""}`}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => setActive(index)}
                  >
                    <span
                      className="block w-full max-w-2.5 rounded-t-[3px]"
                      style={{ height: height(day.in_cents), background: IN_COLOR }}
                    />
                    <span
                      className="block w-full max-w-2.5 rounded-t-[3px]"
                      style={{ height: height(day.out_cents), background: OUT_COLOR }}
                    />
                  </div>
                );
              })}
            </div>
            <div aria-hidden="true" className="mt-1.5 flex gap-[2px] text-[11px] text-muted">
              {days.map((day, index) => (
                <span key={day.date} className="min-w-0 flex-1 text-center">
                  {ticks.has(index + 1) ? index + 1 : ""}
                </span>
              ))}
            </div>
          </div>
          <table className="sr-only">
            <caption>Money in and out by day, {monthLabel(data.month)}</caption>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">Money in</th>
                <th scope="col">Money out</th>
              </tr>
            </thead>
            <tbody>
              {days
                .filter((day) => day.in_cents > 0 || day.out_cents > 0)
                .map((day) => (
                  <tr key={day.date}>
                    <th scope="row">{shortDate(day.date)}</th>
                    <td>{formatPeso(day.in_cents)}</td>
                    <td>{formatPeso(day.out_cents)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </>
      )}
    </Box>
  );
}

/* ----------------------------------------------------------- needs fixing */

type SaleAction = { sale: UncollectedSale; action: "collect" | "void" };

function NeedsFixing({
  uncollected,
  missing,
  onAction,
}: {
  uncollected: UncollectedSale[];
  missing: MissingPaidDate[];
  onAction: (action: SaleAction) => void;
}) {
  if (uncollected.length === 0 && missing.length === 0) return null;
  const total = uncollected.reduce((sum, sale) => sum + sale.total_cents, 0);
  return (
    <section
      aria-label="Needs fixing"
      className="rounded-[var(--radius-panel)] border border-warn/30 bg-warn-tint p-4 sm:p-5"
    >
      <header className="mb-3">
        <h2 className="text-lg font-semibold">Needs fixing</h2>
        <p className="text-sm text-ink/75">
          These leave the numbers wrong until they are sorted out.
        </p>
      </header>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {uncollected.length > 0 ? (
          <div className="rounded-box border border-line bg-surface p-4">
            <h3 className="font-semibold">
              {uncollected.length} {uncollected.length === 1 ? "order" : "orders"} never marked paid,{" "}
              {formatPeso(total)}
            </h3>
            <p className="mb-2 text-xs text-muted">
              Mark each one collected if the money came in, or void it if it never did.
            </p>
            <ul className="divide-y divide-line">
              {uncollected.map((sale) => (
                <li key={sale.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">
                      Order #{sale.daily_seq}, {formatPeso(sale.total_cents)}
                    </p>
                    <p className="text-xs text-muted">
                      {stampLabel(sale.created_at)}, {sale.payment === "gcash" ? "GCash" : "Cash"}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      className="px-3"
                      ariaLabel={`Mark order #${sale.daily_seq} from ${shortDate(sale.created_at.slice(0, 10))} collected`}
                      onClick={() => onAction({ sale, action: "collect" })}
                    >
                      Collected
                    </Button>
                    <Button
                      variant="ghost"
                      className="px-3"
                      ariaLabel={`Void order #${sale.daily_seq} from ${shortDate(sale.created_at.slice(0, 10))}`}
                      onClick={() => onAction({ sale, action: "void" })}
                    >
                      Void
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {missing.length > 0 ? (
          <div className="rounded-box border border-line bg-surface p-4">
            <h3 className="font-semibold">
              {missing.length} paid {missing.length === 1 ? "item has" : "items have"} no payment date
            </h3>
            <p className="mb-2 text-xs text-muted">
              They count in no month at all. Open the ledger and set the day it was paid.
            </p>
            <ul className="divide-y divide-line">
              {missing.map((item) => (
                <li key={`${item.kind}-${item.id}`} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">
                      {item.label}, {formatPeso(item.amount_cents)}
                    </p>
                    <p className="text-xs text-muted">
                      {item.kind === "bill" ? "Bill" : "Payable"}, was due {shortDate(item.due_date)}
                    </p>
                  </div>
                  <Link
                    to={item.kind === "bill" ? "/finance/bills" : "/finance/payables"}
                    className={PANEL_LINK}
                  >
                    Set date
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/* ------------------------------------------------------- ledgers and dues */

function ChevronRight() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="h-4 w-4 shrink-0 text-muted"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M6 3.5 10.5 8 6 12.5" />
    </svg>
  );
}

function LedgerLink({
  title,
  value,
  hint,
  to,
  extra,
}: {
  title: string;
  value: string;
  hint: string;
  to: string;
  extra?: ReactNode;
}) {
  return (
    <li>
      <Link
        to={to}
        className="card-interactive flex min-h-16 items-center gap-3 rounded-box border border-line bg-surface px-4 py-3"
      >
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{title}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
            <span>{hint}</span>
            {extra}
          </p>
        </div>
        <p className="figure shrink-0 text-lg">{value}</p>
        <ChevronRight />
      </Link>
    </li>
  );
}

function DueBadge({ due }: { due: UpcomingDue }) {
  if (due.overdue) return <Badge tone="danger">Overdue</Badge>;
  if (due.days_until === 0) return <Badge tone="warn">Due today</Badge>;
  if (due.days_until === 1) return <Badge tone="warn">Due tomorrow</Badge>;
  if (due.days_until <= 3) return <Badge tone="warn">Due in {due.days_until} days</Badge>;
  return null;
}

function DueRow({ due }: { due: UpcomingDue }) {
  return (
    <>
      <div className="min-w-0">
        <Link
          to={LEDGER_BY_KIND[due.kind]}
          className="font-semibold underline-offset-2 hover:text-accent hover:underline"
        >
          {due.label}
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
          <Badge>{DUE_KIND_LABEL[due.kind]}</Badge>
          <DueBadge due={due} />
          <span>
            {due.overdue ? "Was due " : "Due "}
            {due.due.length === 10 ? shortDate(due.due) : due.due}
          </span>
          {missedCyclesText(due.cycles, due.installment_cents) ? (
            <span className="font-semibold text-danger">
              {missedCyclesText(due.cycles, due.installment_cents)}
            </span>
          ) : null}
        </div>
      </div>
      <p className="figure shrink-0 text-base">{formatPeso(due.amount_cents)}</p>
    </>
  );
}

function LoadingSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading finance">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="h-80 rounded-[var(--radius-panel)] bg-ink/[0.06]" />
        <div className="h-80 rounded-[var(--radius-panel)] bg-ink/[0.05]" />
      </div>
      <div className="h-48 rounded-[var(--radius-panel)] bg-ink/[0.05]" />
    </div>
  );
}

/* ------------------------------------------------------------------- page */

export default function FinancePage() {
  const today = useBusinessDay();
  const currentMonth = today.slice(0, 7);
  const [params, setParams] = useSearchParams();
  const requested = params.get("month");
  const month =
    requested && MONTH_RE.test(requested) && requested <= currentMonth ? requested : currentMonth;
  const queryClient = useQueryClient();

  const [duesOpen, setDuesOpen] = useState(false);
  const [ownerOpen, setOwnerOpen] = useState(false);
  const [pending, setPending] = useState<SaleAction | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const monthQuery = useQuery({
    queryKey: ["finance-month", month],
    queryFn: () => fetchFinanceMonth(month),
    placeholderData: keepPreviousData,
  });
  const dashboardQuery = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => fetchDashboard(),
  });

  const data = monthQuery.data;
  const dash = dashboardQuery.data;
  const dues = dash?.upcoming_dues ?? [];

  const changeMonth = (next: string) => {
    setParams(next === currentMonth ? {} : { month: next }, { replace: true });
  };

  const runAction = async () => {
    if (!pending) return;
    setActionBusy(true);
    setActionError(null);
    try {
      // A forgotten order: the money came in the day it was rung up.
      if (pending.action === "collect")
        await patchSalePaid(pending.sale.id, 1, undefined, pending.sale.created_at.slice(0, 10));
      else await patchSaleVoid(pending.sale.id, 1);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["finance-month"] }),
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
        queryClient.invalidateQueries({ queryKey: ["sales"] }),
      ]);
      setPending(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not update the order.");
    } finally {
      setActionBusy(false);
    }
  };

  const pendingDay = pending ? pending.sale.created_at.slice(0, 10) : "";

  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <Reveal>
          <PageHeader
            title="Finance"
            description="One month's money: what came in, what went out, and what is left."
            actions={
              <MonthPicker
                month={month}
                currentMonth={currentMonth}
                firstMonth={data?.first_month ?? null}
                onChange={changeMonth}
              />
            }
          />
        </Reveal>
        {monthQuery.isLoading ? (
          <LoadingSkeleton />
        ) : monthQuery.isError || !data ? (
          <Box>
            <div className="flex flex-col items-start gap-3">
              <p role="alert" className="text-base font-semibold">
                Could not load finance.
              </p>
              <Button variant="outline" onClick={() => void monthQuery.refetch()}>
                Retry
              </Button>
            </div>
          </Box>
        ) : (
          <StaggerGroup className="flex flex-col gap-6 sm:gap-8">
            <StaggerSection>
              <div
                className={`grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-6 ${
                  monthQuery.isPlaceholderData ? "opacity-60" : ""
                }`}
              >
                <Statement data={data} onOwner={() => setOwnerOpen(true)} />
                <div className="flex flex-col gap-4">
                  <Compare data={data} />
                  <KeyFigures data={data} />
                </div>
              </div>
            </StaggerSection>
            <StaggerSection>
              <NeedsFixing
                uncollected={data.uncollected}
                missing={data.missing_paid_date}
                onAction={(action) => {
                  setActionError(null);
                  setPending(action);
                }}
              />
            </StaggerSection>
            <StaggerSection>
              <DailyChart data={data} />
            </StaggerSection>
            <StaggerSection>
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                <Box
                  title="Expenses by category"
                  description={monthLabel(data.month)}
                  action={
                    <Link to="/finance/expenses" className={PANEL_LINK}>
                      Open expenses
                    </Link>
                  }
                >
                  <Bars
                    orientation="horizontal"
                    items={data.expenses_by_category.map((row) => ({
                      label: row.category,
                      value: row.total_cents,
                    }))}
                    formatValue={formatPeso}
                    emptyMessage={`No expenses logged for ${monthLabel(data.month)}.`}
                  />
                </Box>
                <Box
                  title="Coming due"
                  description="As of today: overdue and the next 7 days"
                  action={
                    dues.length > DUES_SHOWN ? (
                      <Button variant="ghost" className="px-2" onClick={() => setDuesOpen(true)}>
                        View all {dues.length}
                      </Button>
                    ) : undefined
                  }
                >
                  {dashboardQuery.isLoading ? (
                    <p aria-busy="true" className="text-sm text-muted">
                      Loading dues…
                    </p>
                  ) : dues.length === 0 ? (
                    <p className="text-sm text-muted">Nothing due in the next 7 days.</p>
                  ) : (
                    <ul className="divide-y divide-line">
                      {dues.slice(0, DUES_SHOWN).map((due, index) => (
                        <li
                          key={`${due.kind}-${due.label}-${due.due}-${index}`}
                          className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0"
                        >
                          <DueRow due={due} />
                        </li>
                      ))}
                    </ul>
                  )}
                </Box>
              </div>
            </StaggerSection>
            {dash ? (
              <StaggerSection ariaLabel="Ledgers">
                <div className="mb-3 flex flex-col gap-0.5">
                  <h2 className="text-lg font-semibold">Ledgers</h2>
                  <p className="text-xs text-muted">
                    Balances as of today. Open a ledger to add, edit, or mark items paid.
                  </p>
                </div>
                <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 xl:grid-cols-3">
                  <LedgerLink
                    title="Bills"
                    value={formatPeso(dash.unpaid_bills_cents)}
                    hint={`${dash.unpaid_bills_count ?? 0} unpaid`}
                    to="/finance/bills"
                  />
                  <LedgerLink
                    title="Expenses"
                    value={formatPeso(dash.expenses_month_cents)}
                    hint={`${dash.expenses_month_count ?? 0} this month`}
                    to="/finance/expenses"
                  />
                  <LedgerLink
                    title="Payables"
                    value={formatPeso(dash.unpaid_payables_cents)}
                    hint={`${dash.unpaid_payables_count ?? 0} open`}
                    to="/finance/payables"
                    extra={
                      (dash.overdue_payables_count ?? 0) > 0 ? (
                        <Badge tone="danger">{dash.overdue_payables_count} overdue</Badge>
                      ) : undefined
                    }
                  />
                  <LedgerLink
                    title="Loans"
                    value={formatPeso(dash.outstanding_loans_cents)}
                    hint={`${dash.outstanding_loans_count ?? 0} outstanding`}
                    to="/finance/loans"
                  />
                  <LedgerLink
                    title="Salaries"
                    value={formatPeso(dash.salaries_month_cents ?? 0)}
                    hint={`${dash.salaries_month_count ?? 0} paid this month`}
                    to="/finance/salaries"
                  />
                </ul>
              </StaggerSection>
            ) : null}
          </StaggerGroup>
        )}
      </PageFrame>
      <Dialog open={duesOpen} onClose={() => setDuesOpen(false)} title="Everything coming due">
        <p className="text-sm text-muted">
          {dues.length} {dues.length === 1 ? "item" : "items"},{" "}
          {formatPeso(dues.reduce((sum, due) => sum + due.amount_cents, 0))}. Overdue and the next 7
          days.
        </p>
        <ul className="mt-4 max-h-[60vh] divide-y divide-line overflow-y-auto">
          {dues.map((due, index) => (
            <li
              key={`${due.kind}-${due.label}-${due.due}-${index}`}
              className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0"
            >
              <DueRow due={due} />
            </li>
          ))}
        </ul>
      </Dialog>
      {ownerOpen && data ? (
        <OwnerMoneyDialog
          open
          month={data.month}
          entries={data.owner?.entries ?? []}
          today={today}
          onClose={() => setOwnerOpen(false)}
          onChanged={() => queryClient.invalidateQueries({ queryKey: ["finance-month"] })}
        />
      ) : null}
      <ConfirmDialog
        open={pending !== null}
        title={
          pending?.action === "collect"
            ? `Mark order #${pending.sale.daily_seq} collected?`
            : `Void order #${pending?.sale.daily_seq ?? ""}?`
        }
        message={
          pending
            ? pending.action === "collect"
              ? `Counts ${formatPeso(pending.sale.total_cents)} as money in on ${shortDate(pendingDay)}, the day it was rung up.`
              : `Removes ${formatPeso(pending.sale.total_cents)} from sales for ${shortDate(pendingDay)}. Use this if the money never came in.`
            : ""
        }
        confirmLabel={pending?.action === "collect" ? "Mark collected" : "Void order"}
        pending={actionBusy}
        error={actionError}
        onCancel={() => setPending(null)}
        onConfirm={() => void runAction()}
      />
    </main>
  );
}
