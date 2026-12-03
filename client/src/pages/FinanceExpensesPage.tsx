import { useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  deleteExpense,
  fetchExpenses,
  patchExpense,
  postExpense,
  type Expense,
  type ExpenseInput,
} from "../api/finance";
import { formatPeso } from "../lib/formatPeso";
import { useBusinessDay } from "../lib/dates";
import { Reveal } from "../components/motion";
import {
  BODY_CELL,
  BODY_ROW,
  HEAD_CELL,
  HEAD_ROW,
  SORT_HEADER,
  TABLE_PANEL,
} from "../components/tableStyles";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Dialog } from "../components/Dialog";
import { Field } from "../components/Field";
import {
  Box,
  Button,
  EmptyState,
  PageFrame,
  PageHeader,
} from "../components/ui";

/*
 * Categories. Free text split totals ("gas" vs "Gas"), so the form offers
 * a short standard café list as quick picks, merged with the categories
 * already in use. Matching ignores case and extra spaces, and the most
 * used spelling wins, so a typed "RENT " saves as the existing "Rent".
 * The server applies the same rule against what is stored.
 */
const STANDARD_CATEGORIES = [
  "Ingredients",
  "Packaging",
  "Rent",
  "Utilities",
  "Gas and transport",
  "Equipment and repairs",
  "Permits and fees",
  "Marketing",
  "E-wallet fees",
  "Loan payment",
  "Other",
] as const;

const CATEGORY_MAX = 60;

function tidyCategory(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function categoryKey(value: string): string {
  return tidyCategory(value).toLowerCase();
}

interface CategoryOption {
  name: string;
  uses: number;
}

/**
 * Standard list + used categories, de-duped by key. Each bucket shows its
 * most used spelling (a used spelling always beats an unused standard
 * one). Ordered by use, then standard-list order, then name.
 */
function buildCategoryOptions(expenses: Expense[]): CategoryOption[] {
  const buckets = new Map<string, Map<string, number>>();
  for (const expense of expenses) {
    const key = categoryKey(expense.category);
    if (key === "") continue;
    const spellings = buckets.get(key) ?? new Map<string, number>();
    const spelling = tidyCategory(expense.category);
    spellings.set(spelling, (spellings.get(spelling) ?? 0) + 1);
    buckets.set(key, spellings);
  }
  const options: (CategoryOption & { rank: number })[] = [];
  for (const spellings of buckets.values()) {
    let name = "";
    let best = 0;
    let uses = 0;
    for (const [spelling, count] of spellings) {
      uses += count;
      if (count > best) {
        best = count;
        name = spelling;
      }
    }
    options.push({ name, uses, rank: standardRank(name) });
  }
  STANDARD_CATEGORIES.forEach((name, rank) => {
    if (!buckets.has(categoryKey(name))) options.push({ name, uses: 0, rank });
  });
  return options
    .sort(
      (a, b) =>
        b.uses - a.uses || a.rank - b.rank || a.name.localeCompare(b.name),
    )
    .map(({ name, uses }) => ({ name, uses }));
}

function standardRank(name: string): number {
  const key = categoryKey(name);
  const index = STANDARD_CATEGORIES.findIndex(
    (standard) => categoryKey(standard) === key,
  );
  return index === -1 ? Number.POSITIVE_INFINITY : index;
}

/** The option spelling for a typed category, or the tidied text if new. */
function resolveCategory(typed: string, options: CategoryOption[]): string {
  const key = categoryKey(typed);
  return options.find((option) => categoryKey(option.name) === key)?.name ??
    tidyCategory(typed);
}

/* Months are "YYYY-MM" strings, so string comparison is chronological. */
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
];

function monthOf(date: string): string {
  return date.slice(0, 7);
}

function shiftMonth(month: string, delta: number): string {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + delta;
  const year = Math.floor(index / 12);
  return `${year}-${String((index % 12) + 1).padStart(2, "0")}`;
}

function monthLabel(month: string): string {
  return `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

function LoadingSkeleton() {
  return (
    <div
      className="flex flex-col gap-2"
      aria-busy="true"
      aria-label="Loading expenses"
    >
      {[0, 1, 2].map((row) => (
        <div key={row} className="h-16 rounded-box bg-ink/[0.05]" />
      ))}
    </div>
  );
}

/*
 * Ledger table. From `md` up it is a plain table in a white panel; below
 * `md` each row becomes a compact card: category and amount on the first
 * line, date and note under it with the row actions at the end. The row's
 * ::after is the zero-height line break between the two lines.
 */
const TABLE = "w-full border-collapse text-left text-sm max-md:block";
const ROW = `${BODY_ROW} max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-1 max-md:py-3 max-md:after:order-2 max-md:after:basis-full max-md:after:content-['']`;
const CELL = `${BODY_CELL} max-md:p-0`;
const CELL_TITLE = `${CELL} font-semibold max-md:order-1 max-md:min-w-0 max-md:flex-1`;
const CELL_AMOUNT = `${CELL} figure text-right text-base max-md:order-1`;
const CELL_META = `${CELL} max-md:order-3 max-md:text-xs max-md:text-muted`;
const CELL_ACTIONS = `${CELL} max-md:order-3 max-md:ml-auto`;

function Icon({ d }: { d: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="h-4 w-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  );
}

const ICON_BACK = "M10 3.5 5.5 8 10 12.5";
const ICON_NEXT = "M6 3.5 10.5 8 6 12.5";
const ICON_PLUS = "M8 3v10M3 8h10";
const ICON_EDIT = "M10.5 2.5l3 3L6 13H3v-3z";
const ICON_DELETE = "M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5";
const ICON_SORT = {
  none: "M5 6.5 8 3.5l3 3M5 9.5l3 3 3-3",
  asc: "M4.5 10 8 6.5l3.5 3.5",
  desc: "M4.5 6.5 8 10l3.5-3.5",
} as const;

type SortKey = "date" | "amount";
type SortState = { key: SortKey; dir: "asc" | "desc" };

/** Sort accessors for the two sortable columns. */
const SORT_VALUE: Record<SortKey, (expense: Expense) => string | number> = {
  date: (expense) => expense.date,
  amount: (expense) => expense.amount_cents,
};

/**
 * Sortable column header. The first click sorts descending (newest or
 * largest first), the next flips to ascending; aria-sort mirrors it.
 */
function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
  alignRight = false,
}: {
  label: string;
  sortKey: SortKey;
  sort: SortState | null;
  onSort: (key: SortKey) => void;
  alignRight?: boolean;
}) {
  const dir = sort !== null && sort.key === sortKey ? sort.dir : null;
  return (
    <th
      scope="col"
      aria-sort={
        dir === null ? "none" : dir === "asc" ? "ascending" : "descending"
      }
      className={`${HEAD_CELL} ${alignRight ? "text-right" : ""}`}
    >
      <button type="button" onClick={() => onSort(sortKey)} className={SORT_HEADER}>
        {label}
        <Icon d={ICON_SORT[dir ?? "none"]} />
      </button>
    </th>
  );
}

/**
 * Month stepper: previous / next with the month name between. Bounded by
 * the earliest expense month and the current Manila month.
 */
function MonthStepper({
  month,
  canPrev,
  canNext,
  onChange,
}: {
  month: string;
  canPrev: boolean;
  canNext: boolean;
  onChange: (month: string) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Month"
      className="flex items-center gap-2"
    >
      <Button
        className="w-11 px-0"
        ariaLabel="Previous month"
        disabled={!canPrev}
        onClick={() => onChange(shiftMonth(month, -1))}
      >
        <Icon d={ICON_BACK} />
      </Button>
      <h2
        aria-live="polite"
        className="min-w-[9.5rem] text-center text-lg font-semibold"
      >
        {monthLabel(month)}
      </h2>
      <Button
        className="w-11 px-0"
        ariaLabel="Next month"
        disabled={!canNext}
        onClick={() => onChange(shiftMonth(month, 1))}
      >
        <Icon d={ICON_NEXT} />
      </Button>
    </div>
  );
}

interface CategoryTotal {
  name: string;
  cents: number;
  count: number;
}

function shareLabel(share: number): string {
  if (share > 0 && share < 0.01) return "<1%";
  return `${Math.round(share * 100)}%`;
}

/** Month total, count, and spend per category as horizontal bars. */
function MonthSummary({
  month,
  totalCents,
  count,
  byCategory,
}: {
  month: string;
  totalCents: number;
  count: number;
  byCategory: CategoryTotal[];
}) {
  return (
    <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:gap-8">
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium text-muted">
          Spent in {monthLabel(month)}
        </p>
        <p className="figure text-3xl" data-testid="month-total">
          {formatPeso(totalCents)}
        </p>
        <p className="text-sm text-muted" data-testid="month-count">
          {count === 1 ? "1 expense" : `${count} expenses`}
        </p>
      </div>
      {byCategory.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-2">
          <h3 className="text-sm font-medium text-muted">By category</h3>
          <ul aria-label="Spending by category" className="flex flex-col gap-3">
            {byCategory.map((row) => {
              const share = totalCents > 0 ? row.cents / totalCents : 0;
              return (
                <li key={row.name} className="flex flex-col gap-1">
                  <div className="flex items-baseline gap-3 text-sm">
                    <span className="min-w-0 flex-1 truncate font-semibold">
                      {row.name}
                    </span>
                    <span className="figure">{formatPeso(row.cents)}</span>
                    <span className="w-10 text-right text-xs text-muted">
                      {shareLabel(share)}
                    </span>
                  </div>
                  <div
                    aria-hidden="true"
                    className="h-2 overflow-hidden rounded-full bg-ink/[0.06]"
                  >
                    <div
                      className="h-full rounded-full bg-accent"
                      style={{ width: `${Math.max(share * 100, 1)}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/**
 * One dialog for both add and edit. Fields prefill from `expense` when
 * editing; `null` means a new expense dated today. Server errors reported
 * by the page stay in the open dialog.
 */
function ExpenseDialog({
  expense,
  today,
  categories,
  pending,
  error,
  onClose,
  onSubmit,
}: {
  expense: Expense | null;
  today: string;
  categories: CategoryOption[];
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (input: ExpenseInput) => void;
}) {
  const listId = useId();
  const [date, setDate] = useState(expense?.date ?? today);
  const [category, setCategory] = useState(expense?.category ?? "");
  const [amount, setAmount] = useState(
    expense === null ? "" : String(expense.amount_cents / 100),
  );
  const [note, setNote] = useState(expense?.note ?? "");
  const [submitted, setSubmitted] = useState(false);

  // An edit that keeps a legacy row's stored date is allowed (the server
  // only checks a changed date), so only a new future date is blocked.
  const isFuture = date !== "" && date > today && date !== expense?.date;
  const isPastMonth = date !== "" && monthOf(date) < monthOf(today);
  const amountCents = Math.round(Number(amount) * 100);
  const amountValid =
    amount.trim() !== "" && Number.isInteger(amountCents) && amountCents > 0;
  const selectedKey = categoryKey(category);

  return (
    <Dialog
      open
      onClose={onClose}
      title={expense === null ? "Add expense" : `Edit ${expense.category}`}
    >
      <form
        aria-label={
          expense === null ? "Add expense form" : "Edit expense form"
        }
        className="flex flex-col gap-3"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          setSubmitted(true);
          const trimmedCategory = tidyCategory(category);
          if (date === "" || isFuture || trimmedCategory === "") return;
          if (!amountValid) return;
          onSubmit({
            date,
            category: resolveCategory(trimmedCategory, categories),
            amount_cents: amountCents,
            note,
          });
        }}
      >
        <Field
          label="Date"
          error={
            isFuture
              ? "Date can't be after today."
              : submitted && date === ""
                ? "Pick the day the money was spent."
                : undefined
          }
          hint={isPastMonth ? "Added for a past month" : undefined}
        >
          <input
            name="date"
            type="date"
            required
            max={today}
            aria-label="Expense date"
            aria-invalid={isFuture || undefined}
            value={date}
            onChange={(event) => setDate(event.target.value)}
            className="field"
          />
        </Field>
        <div className="flex min-w-0 flex-col gap-2">
          <Field
            label="Category"
            error={
              submitted && tidyCategory(category) === ""
                ? "Pick or type a category."
                : undefined
            }
          >
            <input
              name="category"
              type="text"
              required
              maxLength={CATEGORY_MAX}
              autoComplete="off"
              list={listId}
              aria-label="Expense category"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              className="field"
            />
          </Field>
          <datalist id={listId}>
            {categories.map((option) => (
              <option key={option.name} value={option.name} />
            ))}
          </datalist>
          <div
            role="group"
            aria-label="Suggested categories"
            className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 sm:flex-wrap sm:overflow-visible"
          >
            {categories.map((option) => {
              const selected = categoryKey(option.name) === selectedKey;
              return (
                <button
                  key={option.name}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setCategory(option.name)}
                  className={`press inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-full border px-3.5 text-sm font-medium ${
                    selected
                      ? "border-accent bg-accent-tint text-accent"
                      : "border-line bg-surface text-ink hover:border-ink/45"
                  }`}
                >
                  {option.name}
                </button>
              );
            })}
          </div>
        </div>
        <Field
          label="Amount (₱)"
          error={
            submitted && !amountValid ? "Enter an amount above ₱0." : undefined
          }
        >
          <input
            name="amount"
            type="number"
            inputMode="decimal"
            min="0.01"
            step="0.01"
            required
            aria-label="Expense amount in pesos"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            className="field"
          />
        </Field>
        <Field label="Note (optional)">
          <input
            name="note"
            type="text"
            aria-label="Expense note"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            className="field"
          />
        </Field>
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={pending}>
            {expense === null ? "Add expense" : "Save changes"}
          </Button>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}

/**
 * Focused expenses route (/finance/expenses). A month view (stepper,
 * total, count, by-category bars) over that month's sortable responsive
 * ledger (row cards on phones), with a shared add/edit dialog that offers
 * suggested categories. Lazy route chunk — motion allowed.
 */
export default function FinanceExpensesPage() {
  const queryClient = useQueryClient();
  const today = useBusinessDay();
  const currentMonth = monthOf(today);
  const [month, setMonth] = useState(currentMonth);
  const [addOpen, setAddOpen] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [editingError, setEditingError] = useState<string | null>(null);
  const [deletingExpense, setDeletingExpense] = useState<Expense | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const expensesQuery = useQuery({
    queryKey: ["expenses"],
    queryFn: fetchExpenses,
  });

  function invalidateFinanceQueries() {
    for (const key of ["expenses", "dashboard"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }

  const addMutation = useMutation({
    mutationFn: (input: ExpenseInput) => postExpense(input),
    onSuccess: (created) => {
      setAddError(null);
      setAddOpen(false);
      // Show the month the new expense landed in (catch-up entries).
      setMonth(monthOf(created.date));
      invalidateFinanceQueries();
    },
    onError: (error) => {
      setAddError(
        error instanceof Error ? error.message : "Could not add that expense.",
      );
    },
  });

  const editMutation = useMutation({
    mutationFn: ({ id, input }: { id: number; input: ExpenseInput }) =>
      patchExpense(id, input),
    onSuccess: () => {
      setEditingError(null);
      setEditingExpense(null);
      invalidateFinanceQueries();
    },
    onError: (error) => {
      setEditingError(
        error instanceof Error
          ? error.message
          : "Could not update that expense.",
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteExpense(id),
    onSuccess: () => {
      setDeleteError(null);
      setDeletingExpense(null);
      invalidateFinanceQueries();
    },
    onError: (error) => {
      setDeleteError(
        error instanceof Error
          ? error.message
          : "Could not delete that expense.",
      );
    },
  });

  const [sort, setSort] = useState<SortState | null>(null);

  function toggleSort(key: SortKey) {
    setSort((current) => {
      if (current === null || current.key !== key) return { key, dir: "desc" };
      return { key, dir: current.dir === "asc" ? "desc" : "asc" };
    });
  }

  const expenses = useMemo(() => expensesQuery.data ?? [], [expensesQuery.data]);
  const categories = useMemo(() => buildCategoryOptions(expenses), [expenses]);

  const earliestMonth = useMemo(() => {
    let earliest = currentMonth;
    for (const expense of expenses) {
      const m = monthOf(expense.date);
      if (m < earliest) earliest = m;
    }
    return earliest;
  }, [expenses, currentMonth]);

  const monthExpenses = useMemo(
    () => expenses.filter((expense) => monthOf(expense.date) === month),
    [expenses, month],
  );

  const monthTotal = monthExpenses.reduce(
    (sum, expense) => sum + expense.amount_cents,
    0,
  );

  // Group by category key so "gas" and "Gas " land in one bar, labelled
  // with the shared (most used) spelling.
  const byCategory = useMemo(() => {
    const groups = new Map<string, CategoryTotal>();
    for (const expense of monthExpenses) {
      const key = categoryKey(expense.category);
      const group = groups.get(key) ?? {
        name: resolveCategory(expense.category, categories),
        cents: 0,
        count: 0,
      };
      group.cents += expense.amount_cents;
      group.count += 1;
      groups.set(key, group);
    }
    return [...groups.values()].sort(
      (a, b) => b.cents - a.cents || a.name.localeCompare(b.name),
    );
  }, [monthExpenses, categories]);

  // Default order is newest date first (then newest entry); a header click
  // switches to that column.
  const sortedExpenses = useMemo(() => {
    if (sort === null) {
      return [...monthExpenses].sort(
        (a, b) => b.date.localeCompare(a.date) || b.id - a.id,
      );
    }
    const value = SORT_VALUE[sort.key];
    const sign = sort.dir === "asc" ? 1 : -1;
    return [...monthExpenses].sort((a, b) => {
      const av = value(a);
      const bv = value(b);
      const diff =
        typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av).localeCompare(String(bv));
      return sign * diff;
    });
  }, [monthExpenses, sort]);
  const expenseDialogOpen = addOpen || editingExpense !== null;

  function openAdd() {
    setAddError(null);
    setAddOpen(true);
  }

  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <Reveal>
          <PageHeader
            eyebrow={
              <Link
                to="/finance"
                aria-label="Back to finance"
                className="-my-2 -ml-2 inline-flex min-h-11 items-center gap-1 rounded-box px-2 hover:text-ink"
              >
                <Icon d={ICON_BACK} />
                Finance
              </Link>
            }
            title="Expenses"
            description="Money spent, month by month and by category."
            actions={
              <Button variant="primary" onClick={openAdd}>
                <Icon d={ICON_PLUS} />
                Add expense
              </Button>
            }
          />
        </Reveal>
        {expensesQuery.isLoading ? (
          <LoadingSkeleton />
        ) : expensesQuery.isError ? (
          <Box>
            <div className="flex flex-col items-start gap-3">
              <p role="alert" className="text-base font-semibold">
                Could not load expenses.
              </p>
              <Button
                variant="outline"
                onClick={() => void expensesQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          </Box>
        ) : (
          <>
            <section
              aria-label="Month summary"
              className="flex flex-col gap-5 rounded-[var(--radius-panel)] border border-line bg-surface p-4 sm:p-5"
            >
              <MonthStepper
                month={month}
                canPrev={month > earliestMonth}
                canNext={month < currentMonth}
                onChange={setMonth}
              />
              <MonthSummary
                month={month}
                totalCents={monthTotal}
                count={monthExpenses.length}
                byCategory={byCategory}
              />
            </section>
            {monthExpenses.length === 0 ? (
              <EmptyState message={`No expenses in ${monthLabel(month)}.`}>
                <Button variant="outline" onClick={openAdd}>
                  <Icon d={ICON_PLUS} />
                  Add expense
                </Button>
              </EmptyState>
            ) : (
              <div className={TABLE_PANEL}>
                <table aria-label="Expenses" className={TABLE}>
                  <thead className="max-md:hidden">
                    <tr className={HEAD_ROW}>
                      <SortHeader
                        label="Date"
                        sortKey="date"
                        sort={sort}
                        onSort={toggleSort}
                      />
                      <th scope="col" className={HEAD_CELL}>Category</th>
                      <SortHeader
                        label="Amount"
                        sortKey="amount"
                        sort={sort}
                        onSort={toggleSort}
                        alignRight
                      />
                      <th scope="col" className={HEAD_CELL}>Note</th>
                      <th scope="col" className={HEAD_CELL}>
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="max-md:block">
                    {sortedExpenses.map((expense) => (
                      <tr key={expense.id} className={ROW}>
                        <td data-label="Date" className={CELL_META}>
                          {expense.date}
                        </td>
                        <td data-label="Category" className={CELL_TITLE}>
                          {expense.category}
                        </td>
                        <td data-label="Amount" className={CELL_AMOUNT}>
                          {formatPeso(expense.amount_cents)}
                        </td>
                        <td
                          data-label="Note"
                          className={`${CELL_META} text-muted max-md:min-w-0 max-md:flex-1`}
                        >
                          {expense.note}
                        </td>
                        <td data-label="Actions" className={CELL_ACTIONS}>
                          <div className="flex items-center justify-end">
                            <Button
                              variant="ghost"
                              className="w-11 px-0"
                              onClick={() => {
                                setEditingError(null);
                                setEditingExpense(expense);
                              }}
                              ariaLabel={`Edit ${expense.category}`}
                            >
                              <Icon d={ICON_EDIT} />
                            </Button>
                            <Button
                              variant="ghost"
                              className="w-11 px-0"
                              onClick={() => {
                                setDeleteError(null);
                                setDeletingExpense(expense);
                              }}
                              ariaLabel={`Delete ${expense.category}`}
                            >
                              <Icon d={ICON_DELETE} />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </PageFrame>
      {expenseDialogOpen ? (
        <ExpenseDialog
          key={editingExpense === null ? "add" : `edit-${editingExpense.id}`}
          expense={editingExpense}
          today={today}
          categories={categories}
          pending={
            editingExpense === null
              ? addMutation.isPending
              : editMutation.isPending
          }
          error={editingExpense === null ? addError : editingError}
          onClose={() => {
            if (editingExpense === null) setAddOpen(false);
            else setEditingExpense(null);
          }}
          onSubmit={(input) => {
            if (editingExpense === null) addMutation.mutate(input);
            else editMutation.mutate({ id: editingExpense.id, input });
          }}
        />
      ) : null}
      {deletingExpense !== null ? (
        <ConfirmDialog
          open
          title={`Delete ${deletingExpense.category}`}
          message={`Delete the ${deletingExpense.category} expense of ${formatPeso(deletingExpense.amount_cents)}?`}
          confirmLabel="Delete expense"
          pending={deleteMutation.isPending}
          error={deleteError}
          onCancel={() => {
            if (!deleteMutation.isPending) setDeletingExpense(null);
          }}
          onConfirm={() => deleteMutation.mutate(deletingExpense.id)}
        />
      ) : null}
    </main>
  );
}
