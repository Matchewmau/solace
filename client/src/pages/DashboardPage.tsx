import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  fetchDashboard,
  type Dashboard,
  type MoneyOutByKind,
  type UpcomingDue,
} from "../api/dashboard";
import { formatPeso } from "../lib/formatPeso";
import { missedCyclesText } from "../lib/cycles";
import { Bars } from "../components/charts";
import {
  Badge,
  Box,
  Button,
  PageFrame,
  PageHeader,
  SegmentedControl,
  StatChip,
  type BadgeTone,
} from "../components/ui";
import { Reveal, StaggerGroup, StaggerSection } from "../components/motion";

/**
 * Owner home screen (/dashboard). Answers two questions, in order:
 * "how is today going?" (the till-receipt hero) and "what needs me?"
 * (overdue and upcoming dues, unpaid orders, low stock). Below sit the
 * month's money (in, out, net, where it went, what is still owed) and the
 * sales charts.
 *
 * Net rules: the month total is the only net. Month net = money in − money
 * out (payments, including salaries, bills, payables, loans, and expenses).
 * Bills, payables, and loans still owed are memo lines — never subtracted
 * into net. Average/day is the mean of the month's daily sales totals for
 * days that actually had sales.
 *
 * Lazy route chunk, so the motion primitives are allowed here.
 */

const KIND_LABEL: Record<UpcomingDue["kind"], string> = {
  bill: "Bill",
  payable: "Payable",
  loan: "Loan",
};

const KIND_LEDGER: Record<UpcomingDue["kind"], string> = {
  bill: "/finance/bills",
  payable: "/finance/payables",
  loan: "/finance/loans",
};

/** Money-out kinds in display order, with chart colors from the palette. */
const OUT_KINDS: Array<{
  key: keyof MoneyOutByKind;
  label: string;
  color: string;
}> = [
  { key: "salaries_cents", label: "Salaries", color: "#1e1915" },
  { key: "bills_cents", label: "Bills", color: "#9a5a26" },
  { key: "expenses_cents", label: "Expenses", color: "#c8925f" },
  { key: "payables_cents", label: "Payables", color: "#4c7a3d" },
  { key: "loans_cents", label: "Loans", color: "#b8b2aa" },
];

const PAY_COLOR = { cash: "#9a5a26", gcash: "#1e1915" } as const;

type SalesPeriod = "week" | "month";
type BestSellerPeriod = "week" | "month";

const PERIODS: { value: "week" | "month"; label: string }[] = [
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
];

const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function utcDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

const WEEKDAYS_LONG = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const MONTHS_LONG = [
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

/** "Wednesday, 14 October" — built by hand so it never depends on ICU data. */
function longDate(date: string): string {
  const d = utcDate(date);
  return `${weekdayName(date)}, ${d.getUTCDate()} ${MONTHS_LONG[d.getUTCMonth()]}`;
}

function weekdayName(date: string): string {
  return WEEKDAYS_LONG[utcDate(date).getUTCDay()] ?? "";
}

function monthName(month: string): string {
  return MONTHS_LONG[Number(month.slice(5, 7)) - 1] ?? month;
}

/** Week views keep the day-of-month; the dense month view uses the weekday. */
function dayLabel(date: string, period: SalesPeriod): string {
  const weekday = WEEKDAYS_SHORT[utcDate(date).getUTCDay()];
  if (!weekday) return date.slice(-2);
  return period === "month" ? weekday : `${weekday} ${date.slice(-2)}`;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function daysLabel(days: number): string {
  if (days < 0) return `Overdue by ${plural(-days, "day")}`;
  if (days === 0) return "Due today";
  return `Due in ${plural(days, "day")}`;
}

/**
 * Like-for-like comparison sentence, or null when there is nothing fair
 * to compare against. A dip is stated plainly, not alarmed: mid-day totals
 * are naturally behind a full day.
 */
export function compareText(
  now: number,
  before: number,
  against: string,
): { text: string; tone: "ok" | "muted" } | null {
  if (before <= 0) return null;
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return { text: `Level with ${against}`, tone: "muted" };
  return pct > 0
    ? { text: `Up ${pct}% on ${against}`, tone: "ok" }
    : { text: `Down ${Math.abs(pct)}% on ${against}`, tone: "muted" };
}

/** Average of daily totals on days that had sales. */
function averageSellingDay(data: Dashboard): { cents: number; days: number } {
  const selling = (data.sales_by_day_month ?? []).filter(
    (day) => day.total_cents > 0,
  );
  if (selling.length === 0) return { cents: 0, days: 0 };
  const sum = selling.reduce((total, day) => total + day.total_cents, 0);
  return { cents: Math.round(sum / selling.length), days: selling.length };
}

const actionLink =
  "press inline-flex min-h-11 items-center justify-center gap-2 rounded-box px-4 py-2 text-sm font-semibold";

function LoadingSkeleton() {
  return (
    <div
      className="grid gap-4 lg:grid-cols-12"
      aria-busy="true"
      aria-label="Loading dashboard"
    >
      <div className="h-80 rounded-[var(--radius-panel)] bg-ink/[0.06] lg:col-span-5" />
      <div className="h-80 rounded-[var(--radius-panel)] bg-ink/[0.06] lg:col-span-7" />
      <div className="h-40 rounded-[var(--radius-panel)] bg-ink/[0.06] lg:col-span-12" />
    </div>
  );
}

/** One receipt line: label, dotted leader, amount. */
function ReceiptLine({
  label,
  value,
  strong,
}: {
  label: ReactNode;
  value: ReactNode;
  strong?: boolean;
}) {
  return (
    <li
      className={`flex items-baseline text-sm ${strong ? "font-semibold text-ink" : "text-ink"}`}
    >
      <span className="shrink-0">{label}</span>
      <span aria-hidden="true" className="leader" />
      <span className="shrink-0 font-semibold">{value}</span>
    </li>
  );
}

/** Two-tone cash/GCash share bar with its legend. */
function SplitBar({ cash, gcash }: { cash: number; gcash: number }) {
  const total = cash + gcash;
  if (total <= 0) return null;
  const cashPct = Math.round((cash / total) * 100);
  return (
    <div className="flex flex-col gap-1.5">
      <div
        role="img"
        aria-label={`Cash ${cashPct}%, GCash ${100 - cashPct}%`}
        className="flex h-2 overflow-hidden rounded-full bg-ink/10"
      >
        <span style={{ width: `${cashPct}%`, background: PAY_COLOR.cash }} />
        <span style={{ width: `${100 - cashPct}%`, background: PAY_COLOR.gcash }} />
      </div>
      <p className="flex justify-between text-xs text-muted">
        <span>Cash {cashPct}%</span>
        <span>GCash {100 - cashPct}%</span>
      </p>
    </div>
  );
}

/** Today's takings as a till receipt — the one loud element on the page. */
function TodayReceipt({ data }: { data: Dashboard }) {
  const day = data.income_day;
  const lastWeekDay = weekdayName(data.date);
  const compare = data.sales_compare
    ? compareText(
        day.total_cents,
        data.sales_compare.same_day_last_week_cents,
        `last ${lastWeekDay}`,
      )
    : null;
  const avgTicket = day.count > 0 ? Math.round(day.total_cents / day.count) : 0;
  const open = data.open_orders_today;

  return (
    <div className="receipt-wrap">
      <section
        aria-label="Today's sales"
        className="receipt flex flex-col gap-5 px-5 pt-5 sm:px-6 sm:pt-6"
      >
        <header className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Today's sales</h2>
            <p className="text-xs text-muted">{longDate(data.date)}</p>
          </div>
          <Link
            to="/today"
            className="press inline-flex min-h-11 items-center rounded-box px-2 text-sm font-semibold text-accent hover:bg-accent-tint"
          >
            See orders
          </Link>
        </header>

        <div className="flex flex-col gap-1">
          <p data-testid="today-total" className="figure text-5xl leading-none sm:text-6xl">
            {formatPeso(day.total_cents)}
          </p>
          {compare ? (
            <p
              className={`text-sm font-medium ${compare.tone === "ok" ? "text-ok" : "text-muted"}`}
            >
              {compare.text}
            </p>
          ) : day.total_cents === 0 ? (
            <p className="text-sm text-muted">No sales yet today.</p>
          ) : null}
        </div>

        <ul className="flex flex-col gap-2 border-t border-dashed border-ink/20 pt-4">
          <ReceiptLine label="Cash" value={formatPeso(day.cash_cents)} />
          <ReceiptLine label="GCash" value={formatPeso(day.gcash_cents)} />
          <ReceiptLine label="Orders" value={day.count} />
          <ReceiptLine label="Average order" value={formatPeso(avgTicket)} />
          {data.sales_compare ? (
            <ReceiptLine
              label="Yesterday"
              value={formatPeso(data.sales_compare.yesterday_cents)}
            />
          ) : null}
        </ul>

        <SplitBar cash={day.cash_cents} gcash={day.gcash_cents} />

        {open && open.count > 0 ? (
          <Link
            to="/pos"
            className="press flex min-h-11 items-center justify-between gap-3 rounded-box bg-warn-tint px-3 py-2 text-sm text-warn hover:brightness-[0.98]"
          >
            <span className="font-semibold">
              {plural(open.count, "unpaid order")} to collect
            </span>
            <span className="font-semibold">{formatPeso(open.total_cents)}</span>
          </Link>
        ) : null}
      </section>
    </div>
  );
}

type AttentionItem = {
  key: string;
  to: string;
  title: string;
  meta: string;
  amount?: string;
  badge: { text: string; tone: BadgeTone };
  /** Sort weight: lower comes first. */
  rank: number;
};

function attentionItems(data: Dashboard): AttentionItem[] {
  const items: AttentionItem[] = data.upcoming_dues.map((due, index) => {
    const overdue = due.overdue === true || due.days_until < 0;
    return {
      key: `due-${due.kind}-${due.label}-${due.due}-${index}`,
      to: KIND_LEDGER[due.kind],
      title: due.label,
      meta: [
        `${KIND_LABEL[due.kind]}, due ${due.due}`,
        missedCyclesText(due.cycles, due.installment_cents),
      ]
        .filter(Boolean)
        .join(", "),
      amount: formatPeso(due.amount_cents),
      badge: {
        text: daysLabel(due.days_until),
        tone: overdue ? "danger" : due.days_until === 0 ? "warn" : "neutral",
      },
      rank: overdue ? 0 : due.days_until === 0 ? 2 : 3 + due.days_until,
    };
  });

  const low = data.low_stock;
  if (low && low.count > 0) {
    const names = low.items.slice(0, 3).map((item) => item.name);
    const more = low.count - names.length;
    items.push({
      key: "low-stock",
      to: "/inventory",
      title: `${plural(low.count, "item")} running low`,
      meta: more > 0 ? `${names.join(", ")} and ${more} more` : names.join(", "),
      badge: { text: "Restock", tone: "danger" },
      rank: 1,
    });
  }

  return items.sort((a, b) => a.rank - b.rank);
}

/** Rows shown before the list hands off to the finance page. */
const ATTENTION_LIMIT = 6;

function NeedsAttention({ data }: { data: Dashboard }) {
  const allItems = attentionItems(data);
  const items = allItems.slice(0, ATTENTION_LIMIT);
  const hidden = allItems.length - items.length;
  const overdue = data.upcoming_dues.filter(
    (due) => due.overdue === true || due.days_until < 0,
  ).length;

  return (
    <Box
      title="Needs attention"
      description={
        items.length === 0
          ? undefined
          : overdue > 0
            ? `${plural(overdue, "payment")} overdue`
            : "Nothing overdue"
      }
      className="h-full"
      action={
        <Link
          to="/finance"
          className="press inline-flex min-h-11 items-center rounded-box px-2 text-sm font-semibold text-accent hover:bg-accent-tint"
        >
          Open finance
        </Link>
      }
    >
      {items.length === 0 ? (
        <div className="flex flex-col items-start gap-1 rounded-box bg-ok-tint px-4 py-5">
          <p className="font-semibold text-ok">All clear</p>
          <p className="text-sm text-muted">
            Nothing overdue or due this week, and stock is above its limits.
          </p>
        </div>
      ) : (
        <ul aria-label="Upcoming dues" className="-mx-2 flex flex-col">
          {items.map((item) => (
            <li key={item.key}>
              <Link
                to={item.to}
                className="flex min-h-14 items-center gap-3 rounded-box px-2 py-2 hover:bg-ink/[0.03]"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-semibold text-ink">
                    {item.title}
                  </span>
                  <span className="truncate text-xs text-muted">{item.meta}</span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  {item.amount ? (
                    <span
                      className={`text-sm font-semibold ${item.badge.tone === "danger" ? "text-danger" : "text-ink"}`}
                    >
                      {item.amount}
                    </span>
                  ) : null}
                  <Badge tone={item.badge.tone}>{item.badge.text}</Badge>
                </span>
              </Link>
            </li>
          ))}
          {hidden > 0 ? (
            <li className="px-2 pt-2">
              <Link
                to="/finance"
                className="inline-flex min-h-11 items-center text-sm font-semibold text-accent hover:underline"
              >
                {hidden} more in finance
              </Link>
            </li>
          ) : null}
        </ul>
      )}
    </Box>
  );
}

/** Stacked bar of where the month's money went, plus a legend. */
function MoneyOutBreakdown({ byKind }: { byKind: MoneyOutByKind }) {
  const parts = OUT_KINDS.map((kind) => ({
    ...kind,
    value: byKind[kind.key] ?? 0,
  }));
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  if (total <= 0) {
    return <p className="text-sm text-muted">No money out yet this month.</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      <div
        role="img"
        aria-label="Money out by kind"
        className="flex h-3 overflow-hidden rounded-full bg-ink/10"
      >
        {parts
          .filter((part) => part.value > 0)
          .map((part) => (
            <span
              key={part.key}
              title={`${part.label}: ${formatPeso(part.value)}`}
              style={{
                width: `${(part.value / total) * 100}%`,
                background: part.color,
              }}
            />
          ))}
      </div>
      <ul className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-3">
        {parts.map((part) => (
          <li key={part.key} data-out-kind={part.label} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ background: part.color }}
            />
            <span className="text-muted">{part.label}</span>
            <span className="ml-auto font-semibold">{formatPeso(part.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MonthSummary({ data }: { data: Dashboard }) {
  const average = averageSellingDay(data);
  const prevMonthIndex = (Number(data.month.slice(5, 7)) + 10) % 12;
  const prevMonthLabel = MONTHS_LONG[prevMonthIndex] ?? "last month";
  const compare = data.sales_compare
    ? compareText(
        data.income_month.total_cents,
        data.sales_compare.prev_month_to_date_cents,
        `${prevMonthLabel} so far`,
      )
    : null;
  const owed =
    data.unpaid_bills_cents +
    data.unpaid_payables_cents +
    data.outstanding_loans_cents;

  return (
    <Box
      title={`${monthName(data.month)} so far`}
      description="Net is money in minus every payment made this month, including salaries, bills, payables, loans, and expenses."
    >
      <div className="flex flex-col gap-6">
        <div
          role="region"
          aria-label="Money strip"
          className="grid grid-cols-2 gap-3 sm:grid-cols-4"
        >
          <StatChip
            label="Money in"
            value={formatPeso(data.income_month.total_cents)}
            hint={compare?.text}
          />
          <StatChip
            label="Money out"
            value={formatPeso(data.money_out_month_cents ?? 0)}
          />
          <StatChip
            label="Net"
            value={formatPeso(data.net_month_cents)}
            tone={data.net_month_cents >= 0 ? "ok" : "danger"}
          />
          <StatChip
            label="Average day"
            value={formatPeso(average.cents)}
            hint={`Over ${plural(average.days, "selling day")}`}
          />
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <div className="flex flex-col gap-3">
            <h3 className="text-sm font-semibold">Where the money went</h3>
            {data.money_out_month_by_kind ? (
              <MoneyOutBreakdown byKind={data.money_out_month_by_kind} />
            ) : (
              <p className="text-sm text-muted">No breakdown available.</p>
            )}
          </div>
          <div className="flex flex-col gap-3">
            <h3 className="text-sm font-semibold">How customers paid</h3>
            {data.income_month.total_cents > 0 ? (
              <SplitBar
                cash={data.income_month.cash_cents}
                gcash={data.income_month.gcash_cents}
              />
            ) : (
              <p className="text-sm text-muted">No payments this month.</p>
            )}
            <div
              role="region"
              aria-label="Still owed"
              className="mt-1 flex flex-col gap-1.5 rounded-box bg-paper px-3 py-3 text-sm"
            >
              <p className="flex items-baseline justify-between">
                <span className="font-semibold">Still owed</span>
                <span className="figure text-base">{formatPeso(owed)}</span>
              </p>
              <p className="text-xs text-muted">
                Not counted in net until paid.
              </p>
              <ul className="mt-1 flex flex-col gap-1">
                <li className="flex justify-between">
                  <Link to="/finance/bills" className="text-muted hover:text-ink hover:underline">
                    Bills ({data.unpaid_bills_count ?? 0})
                  </Link>
                  <span>{formatPeso(data.unpaid_bills_cents)}</span>
                </li>
                <li className="flex justify-between">
                  <Link to="/finance/payables" className="text-muted hover:text-ink hover:underline">
                    Payables ({data.unpaid_payables_count ?? 0})
                  </Link>
                  <span>{formatPeso(data.unpaid_payables_cents)}</span>
                </li>
                <li className="flex justify-between">
                  <Link to="/finance/loans" className="text-muted hover:text-ink hover:underline">
                    Loans ({data.outstanding_loans_count ?? 0})
                  </Link>
                  <span>{formatPeso(data.outstanding_loans_cents)}</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </Box>
  );
}

export default function DashboardPage() {
  const dashboardQuery = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => fetchDashboard(),
  });
  const [salesPeriod, setSalesPeriod] = useState<SalesPeriod>("week");
  const [bestSellerPeriod, setBestSellerPeriod] =
    useState<BestSellerPeriod>("month");

  const data = dashboardQuery.data;

  const salesByDay =
    salesPeriod === "week" ? data?.sales_by_day_week : data?.sales_by_day_month;
  const salesBars = (salesByDay ?? []).map((day) => ({
    label: dayLabel(day.date, salesPeriod),
    value: day.total_cents,
  }));

  const bestSellerRows =
    bestSellerPeriod === "week"
      ? data?.best_sellers_week
      : data?.best_sellers_month;
  // Ranked by quantity — Bars keeps the caller's order, so sort here.
  const bestSellers = [...(bestSellerRows ?? [])]
    .sort((a, b) => b.qty - a.qty)
    .map((item) => ({ label: item.name, value: item.qty }));

  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <PageHeader
          eyebrow={data ? longDate(data.date) : undefined}
          title="Dashboard"
          actions={
            <>
              <Link to="/pos" className={`${actionLink} bg-ink text-paper hover:bg-ink/90`}>
                New sale
              </Link>
              <Link
                to="/finance/expenses"
                className={`${actionLink} border border-ink/15 bg-surface hover:border-ink/45`}
              >
                Add expense
              </Link>
              <Link
                to="/inventory"
                className={`${actionLink} border border-ink/15 bg-surface hover:border-ink/45`}
              >
                Count stock
              </Link>
            </>
          }
        />
        {dashboardQuery.isLoading ? (
          <LoadingSkeleton />
        ) : dashboardQuery.isError || !data ? (
          <div className="flex flex-col items-start gap-4 rounded-[var(--radius-panel)] border border-line bg-surface p-6">
            <p role="alert" className="text-lg font-semibold">
              Could not load the dashboard.
            </p>
            <p className="text-sm text-muted">
              Check the connection, then try again.
            </p>
            <Button
              variant="outline"
              onClick={() => {
                void dashboardQuery.refetch();
              }}
            >
              Try again
            </Button>
          </div>
        ) : (
          <StaggerGroup className="flex flex-col gap-6 sm:gap-8">
            <StaggerSection
              ariaLabel="Today"
              className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6"
            >
              <Reveal className="lg:col-span-5">
                <TodayReceipt data={data} />
              </Reveal>
              <div className="lg:col-span-7">
                <NeedsAttention data={data} />
              </div>
            </StaggerSection>

            <StaggerSection ariaLabel="This month">
              <MonthSummary data={data} />
            </StaggerSection>

            <StaggerSection
              ariaLabel="Charts"
              className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6"
            >
              <Box
                title="Sales"
                className="lg:col-span-7"
                action={
                  <SegmentedControl
                    ariaLabel="Sales period"
                    options={PERIODS}
                    selected={salesPeriod}
                    onChange={setSalesPeriod}
                  />
                }
              >
                <div className={salesPeriod === "month" ? "overflow-x-auto pb-1" : ""}>
                  <div className={salesPeriod === "month" ? "min-w-[40rem]" : ""}>
                    <Bars
                      items={salesBars}
                      formatValue={formatPeso}
                      showValues={salesPeriod !== "month"}
                      emptyMessage={
                        salesPeriod === "week"
                          ? "No sales this week."
                          : "No sales this month."
                      }
                    />
                  </div>
                </div>
              </Box>
              <Box
                title="Best sellers"
                className="lg:col-span-5"
                action={
                  <SegmentedControl
                    ariaLabel="Best sellers period"
                    options={PERIODS}
                    selected={bestSellerPeriod}
                    onChange={setBestSellerPeriod}
                  />
                }
              >
                <Bars
                  items={bestSellers}
                  orientation="horizontal"
                  formatValue={(qty) => `${qty} sold`}
                  emptyMessage={
                    bestSellerPeriod === "week"
                      ? "No sales this week."
                      : "No sales this month."
                  }
                />
              </Box>
            </StaggerSection>
          </StaggerGroup>
        )}
      </PageFrame>
    </main>
  );
}
