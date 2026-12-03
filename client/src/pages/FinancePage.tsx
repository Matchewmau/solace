import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { fetchDashboard, type UpcomingDue } from "../api/dashboard";
import { fetchExpenses } from "../api/finance";
import { formatPeso } from "../lib/formatPeso";
import { Donut } from "../components/charts";
import { Dialog } from "../components/Dialog";
import { MiniPager } from "../components/MiniPager";
import { Badge, Box, Button, PageFrame, PageHeader } from "../components/ui";
import {
  Reveal,
  StaggerGroup,
  StaggerItem,
  StaggerList,
  StaggerSection,
} from "../components/motion";
import { useState, type ReactNode } from "react";

/**
 * Finance money dashboard (/finance). The long per-ledger lists live on the
 * drill-in routes; this page is the month money view: a money-in /
 * money-out / net strip, one link card per ledger, upcoming dues and recent
 * expenses, then a Donut of where the money went beside a few insights.
 * Lazy route chunk — motion imports are allowed.
 */

/** Fixed money-out kind colors (one per donut segment), from the palette. */
const MONEY_OUT_COLOR = {
  bills: "#9a5a26",
  expenses: "#1e1915",
  payables: "#c8925f",
  loans: "#b8b2aa",
  salaries: "#4c7a3d",
} as const;

/** Where each kind of due lives, so a due row can open its ledger. */
const LEDGER_BY_KIND: Record<UpcomingDue["kind"], string> = {
  bill: "/finance/bills",
  payable: "/finance/payables",
  loan: "/finance/loans",
};

/** Human name of each due kind, shown as a badge in the all-dues modal. */
const DUE_KIND_LABEL: Record<UpcomingDue["kind"], string> = {
  bill: "Bill",
  payable: "Payable",
  loan: "Loan",
};

/** Both dashboard lists page three rows at a time. */
const PAGE_SIZE = 3;

/** Text-link twin of the ghost Button, for "View all" panel actions. */
const PANEL_LINK =
  "inline-flex min-h-11 items-center px-2 text-sm font-semibold text-muted underline underline-offset-2 hover:text-ink";

/** Clamp the page into range and slice out its rows. */
function pageSlice<T>(rows: T[], page: number, size: number) {
  const pageCount = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(page, pageCount);
  const start = (current - 1) * size;
  return {
    pageCount,
    current,
    rows: rows.slice(start, start + size),
    start,
    end: Math.min(start + size, rows.length),
  };
}

const MONTH_NAMES = [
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

/** `2026-10` → `October 2026` for the summary header. */
function monthLabel(month: string): string {
  const index = Number(month.slice(5, 7)) - 1;
  const name = MONTH_NAMES[index];
  return name && month.length >= 7 ? `${name} ${month.slice(0, 4)}` : month;
}

/**
 * Days represented by the month: elapsed days for the current month, the
 * whole month for a past/future month. Keeps the daily average honest on
 * the 3rd of the month instead of dividing by 30.
 */
function elapsedDays(month: string, date: string): number {
  if (date.slice(0, 7) === month) {
    const day = Number(date.slice(8, 10));
    return Number.isFinite(day) && day > 0 ? day : 1;
  }
  const year = Number(month.slice(0, 4));
  const monthIndex = Number(month.slice(5, 7));
  if (!year || !monthIndex) return 1;
  return new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();
}

const TONE_TEXT = {
  default: "text-ink",
  ok: "text-ok",
  danger: "text-danger",
} as const;

/** Overdue is danger; today and the next three days are warn. */
function DueBadge({ due }: { due: UpcomingDue }) {
  if (due.overdue) return <Badge tone="danger">Overdue</Badge>;
  if (due.days_until === 0) return <Badge tone="warn">Due today</Badge>;
  if (due.days_until === 1) return <Badge tone="warn">Due tomorrow</Badge>;
  if (due.days_until <= 3) {
    return <Badge tone="warn">Due in {due.days_until} days</Badge>;
  }
  return null;
}

/**
 * Shared due row content: ledger link, kind and status badges, due date,
 * amount. Callers wrap it in the page list item or the all-dues modal item.
 */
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
            <span>{due.due}</span>
          </span>
          {!due.overdue && due.days_until > 3 ? (
            <span>Due in {due.days_until} days</span>
          ) : null}
        </div>
      </div>
      <p className="figure shrink-0 text-base">{formatPeso(due.amount_cents)}</p>
    </>
  );
}

function LoadingSkeleton() {
  return (
    <div
      className="flex flex-col gap-4"
      aria-busy="true"
      aria-label="Loading finance"
    >
      <div className="h-28 rounded-[var(--radius-panel)] bg-ink/[0.06]" />
      {[0, 1].map((row) => (
        <div key={row} className="h-16 rounded-box bg-ink/[0.05]" />
      ))}
    </div>
  );
}

/**
 * One cash-flow figure. Three sit side by side at every size, so on phones
 * they stay one compact row instead of three tall cards.
 */
function FlowStat({
  label,
  value,
  hint,
  tone = "default",
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: keyof typeof TONE_TEXT;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 px-3 first:pl-0 last:pr-0 sm:px-5">
      <p className="text-xs font-medium text-muted sm:text-sm">{label}</p>
      <p
        className={`figure text-lg [overflow-wrap:anywhere] sm:text-3xl ${TONE_TEXT[tone]}`}
      >
        {value}
      </p>
      {hint ? <p className="text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

/** One insight line: label and hint on the left, the figure on the right. */
function InsightRow({
  label,
  value,
  hint,
  tone = "default",
}: {
  label: string;
  value: string;
  hint: string;
  tone?: keyof typeof TONE_TEXT;
}) {
  return (
    <li className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted">{hint}</p>
      </div>
      <p className={`figure shrink-0 text-lg ${TONE_TEXT[tone]}`}>{value}</p>
    </li>
  );
}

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

/** Whole-card link into one ledger: name, count hint, headline total. */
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

export default function FinancePage() {
  const [duesPage, setDuesPage] = useState(1);
  const [expensesPage, setExpensesPage] = useState(1);
  const [duesModalOpen, setDuesModalOpen] = useState(false);

  const dashboardQuery = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => fetchDashboard(),
  });
  const expensesQuery = useQuery({
    queryKey: ["expenses"],
    queryFn: fetchExpenses,
  });

  const data = dashboardQuery.data;
  const month = data?.month ?? "";
  const moneyOut = data?.money_out_month_cents ?? 0;
  const byKind = data?.money_out_month_by_kind;
  const days = elapsedDays(month, data?.date ?? "");
  const income = data?.income_month.total_cents ?? 0;
  const salesCount = data?.income_month.count ?? 0;
  const net = data?.net_month_cents ?? 0;
  const netMargin = income > 0 ? Math.round((net / income) * 100) : null;
  const averageDailySales = income > 0 ? Math.round(income / days) : 0;
  const averageSale = salesCount > 0 ? Math.round(income / salesCount) : null;
  const outstandingObligations =
    (data?.unpaid_bills_cents ?? 0) +
    (data?.unpaid_payables_cents ?? 0) +
    (data?.outstanding_loans_cents ?? 0);
  const dues = data?.upcoming_dues ?? [];
  const duesSlice = pageSlice(dues, duesPage, PAGE_SIZE);
  const duesTotal = dues.reduce((sum, due) => sum + due.amount_cents, 0);
  const sortedExpenses = [...(expensesQuery.data ?? [])].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return b.id - a.id;
  });
  const expensesSlice = pageSlice(sortedExpenses, expensesPage, PAGE_SIZE);
  const segments = [
    { label: "Bills", value: byKind?.bills_cents ?? 0, color: MONEY_OUT_COLOR.bills },
    {
      label: "Expenses",
      value: byKind?.expenses_cents ?? 0,
      color: MONEY_OUT_COLOR.expenses,
    },
    {
      label: "Payables",
      value: byKind?.payables_cents ?? 0,
      color: MONEY_OUT_COLOR.payables,
    },
    { label: "Loans", value: byKind?.loans_cents ?? 0, color: MONEY_OUT_COLOR.loans },
    {
      label: "Salaries",
      value: byKind?.salaries_cents ?? 0,
      color: MONEY_OUT_COLOR.salaries,
    },
  ];

  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <Reveal>
          <PageHeader
            title="Finance"
            description="Money in and out this month, what is coming due, and every ledger."
          />
        </Reveal>
        {dashboardQuery.isLoading ? (
          <LoadingSkeleton />
        ) : dashboardQuery.isError || !data ? (
          <Box>
            <div className="flex flex-col items-start gap-3">
              <p role="alert" className="text-base font-semibold">
                Could not load finance.
              </p>
              <Button
                variant="outline"
                onClick={() => {
                  void dashboardQuery.refetch();
                }}
              >
                Retry
              </Button>
            </div>
          </Box>
        ) : (
          <StaggerGroup className="flex flex-col gap-6 sm:gap-8">
            <StaggerSection>
              <Box title="Cash flow" description={monthLabel(month)}>
                <div className="grid grid-cols-3 divide-x divide-line">
                  <FlowStat
                    label="Money in"
                    value={formatPeso(data.income_month.total_cents)}
                    hint={`${data.income_month.count} sales`}
                  />
                  <FlowStat label="Money out" value={formatPeso(moneyOut)} />
                  <FlowStat
                    label="Net"
                    value={formatPeso(data.net_month_cents)}
                    tone={data.net_month_cents >= 0 ? "ok" : "danger"}
                  />
                </div>
              </Box>
            </StaggerSection>
            <StaggerSection ariaLabel="Ledgers">
              <div className="mb-3 flex flex-col gap-0.5">
                <h2 className="text-lg font-semibold">Ledgers</h2>
                <p className="text-xs text-muted">
                  Open a ledger to add, edit, or mark items paid.
                </p>
              </div>
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 xl:grid-cols-3">
                <LedgerLink
                  title="Bills"
                  value={formatPeso(data.unpaid_bills_cents)}
                  hint={`${data.unpaid_bills_count ?? 0} unpaid`}
                  to="/finance/bills"
                />
                <LedgerLink
                  title="Expenses"
                  value={formatPeso(data.expenses_month_cents)}
                  hint={`${data.expenses_month_count ?? 0} this month`}
                  to="/finance/expenses"
                />
                <LedgerLink
                  title="Payables"
                  value={formatPeso(data.unpaid_payables_cents)}
                  hint={`${data.unpaid_payables_count ?? 0} open`}
                  to="/finance/payables"
                  extra={
                    (data.overdue_payables_count ?? 0) > 0 ? (
                      <Badge tone="danger">
                        {data.overdue_payables_count} overdue
                      </Badge>
                    ) : undefined
                  }
                />
                <LedgerLink
                  title="Loans"
                  value={formatPeso(data.outstanding_loans_cents)}
                  hint={`${data.outstanding_loans_count ?? 0} outstanding`}
                  to="/finance/loans"
                />
                <LedgerLink
                  title="Salaries"
                  value={formatPeso(data.salaries_month_cents ?? 0)}
                  hint={`${data.salaries_month_count ?? 0} paid this month`}
                  to="/finance/salaries"
                />
              </ul>
            </StaggerSection>
            <StaggerSection>
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                <Box
                  title="Upcoming dues"
                  description="Overdue and due in the next 7 days"
                  action={
                    dues.length > 0 ? (
                      <Button
                        variant="ghost"
                        className="px-2"
                        onClick={() => setDuesModalOpen(true)}
                      >
                        View all
                      </Button>
                    ) : undefined
                  }
                >
                  {dues.length === 0 ? (
                    <p className="text-sm text-muted">
                      Nothing due in the next 7 days.
                    </p>
                  ) : (
                    <>
                      <StaggerList className="divide-y divide-line">
                        {duesSlice.rows.map((due, index) => (
                          <StaggerItem
                            key={`${due.kind}-${due.label}-${due.due}-${index}`}
                            className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0"
                          >
                            <DueRow due={due} />
                          </StaggerItem>
                        ))}
                      </StaggerList>
                      <MiniPager
                        page={duesSlice.current}
                        pageCount={duesSlice.pageCount}
                        summary={`Showing ${duesSlice.start + 1}–${duesSlice.end} of ${dues.length}`}
                        previousLabel="Previous upcoming dues"
                        nextLabel="Next upcoming dues"
                        onPrevious={() => setDuesPage(duesSlice.current - 1)}
                        onNext={() => setDuesPage(duesSlice.current + 1)}
                      />
                    </>
                  )}
                </Box>
                <Box
                  title="Recent expenses"
                  action={
                    <Link to="/finance/expenses" className={PANEL_LINK}>
                      View all
                    </Link>
                  }
                >
                  {expensesQuery.isLoading ? (
                    <p aria-busy="true" className="text-sm text-muted">
                      Loading expenses…
                    </p>
                  ) : expensesQuery.isError ? (
                    <div className="flex flex-col items-start gap-2">
                      <p role="alert" className="text-sm">
                        Could not load recent expenses.
                      </p>
                      <Button
                        variant="outline"
                        onClick={() => void expensesQuery.refetch()}
                      >
                        Retry
                      </Button>
                    </div>
                  ) : sortedExpenses.length === 0 ? (
                    <p className="text-sm text-muted">
                      No expenses logged yet.
                    </p>
                  ) : (
                    <>
                      <StaggerList className="divide-y divide-line">
                        {expensesSlice.rows.map((expense) => (
                          <StaggerItem
                            key={expense.id}
                            className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0"
                          >
                            <div className="min-w-0">
                              <p className="font-semibold">{expense.category}</p>
                              {expense.note ? (
                                <p className="text-sm text-muted">{expense.note}</p>
                              ) : null}
                              <p className="text-xs text-muted">{expense.date}</p>
                            </div>
                            <p className="figure shrink-0 text-base">
                              {formatPeso(expense.amount_cents)}
                            </p>
                          </StaggerItem>
                        ))}
                      </StaggerList>
                      <MiniPager
                        page={expensesSlice.current}
                        pageCount={expensesSlice.pageCount}
                        summary={`Showing ${expensesSlice.start + 1}–${expensesSlice.end} of ${sortedExpenses.length}`}
                        previousLabel="Previous recent expenses"
                        nextLabel="Next recent expenses"
                        onPrevious={() =>
                          setExpensesPage(expensesSlice.current - 1)
                        }
                        onNext={() =>
                          setExpensesPage(expensesSlice.current + 1)
                        }
                      />
                    </>
                  )}
                </Box>
              </div>
            </StaggerSection>
            <StaggerSection>
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                <Box title="Money out by kind" description={monthLabel(month)}>
                  <Donut
                    segments={segments}
                    formatValue={formatPeso}
                    centerLabel={
                      <div className="flex flex-col items-center">
                        <span className="text-xs text-muted">Money out</span>
                        <span className="figure text-lg text-ink">
                          {formatPeso(moneyOut)}
                        </span>
                      </div>
                    }
                  />
                </Box>
                <Box title="Finance insights">
                  <ul className="divide-y divide-line">
                    <InsightRow
                      label="Net margin"
                      value={netMargin === null ? "—" : `${netMargin}%`}
                      tone={
                        netMargin === null
                          ? "default"
                          : netMargin < 0
                            ? "danger"
                            : "ok"
                      }
                      hint={
                        income > 0
                          ? `of ${formatPeso(income)} money in`
                          : "no money in yet"
                      }
                    />
                    <InsightRow
                      label="Average daily sales"
                      value={formatPeso(averageDailySales)}
                      hint={`over ${days} ${days === 1 ? "day" : "days"}`}
                    />
                    <InsightRow
                      label="Average sale"
                      value={averageSale === null ? "—" : formatPeso(averageSale)}
                      hint={
                        salesCount === 0
                          ? "no sales yet"
                          : `across ${salesCount} ${
                              salesCount === 1 ? "sale" : "sales"
                            }`
                      }
                    />
                    <InsightRow
                      label="Outstanding obligations"
                      value={formatPeso(outstandingObligations)}
                      hint={
                        outstandingObligations > 0
                          ? "bills, payables, loans"
                          : "nothing outstanding"
                      }
                    />
                  </ul>
                </Box>
              </div>
            </StaggerSection>
          </StaggerGroup>
        )}
      </PageFrame>
      <Dialog
        open={duesModalOpen}
        onClose={() => setDuesModalOpen(false)}
        title="All upcoming dues"
      >
        <p className="text-sm text-muted">
          {`${dues.length} ${dues.length === 1 ? "due" : "dues"} · ${formatPeso(duesTotal)}`}
        </p>
        <p className="text-sm text-muted">
          Overdue and due in the next 7 days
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
    </main>
  );
}
