import { useMemo, useState } from "react";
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
import { Box, Button, PageFrame, PageHeader } from "../components/ui";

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
 * One dialog for both add and edit. Fields prefill from `expense` when
 * editing; `null` means a new expense. Server errors reported by the page
 * stay in the open dialog.
 */
function ExpenseDialog({
  expense,
  pending,
  error,
  onClose,
  onSubmit,
}: {
  expense: Expense | null;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (input: ExpenseInput) => void;
}) {
  const [date, setDate] = useState(expense?.date ?? "");
  const [category, setCategory] = useState(expense?.category ?? "");
  const [amount, setAmount] = useState(
    expense === null ? "" : String(expense.amount_cents / 100),
  );
  const [note, setNote] = useState(expense?.note ?? "");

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
        onSubmit={(event) => {
          event.preventDefault();
          const trimmedCategory = category.trim();
          const amount_cents = Math.round(Number(amount) * 100);
          if (date === "" || trimmedCategory === "") return;
          if (!Number.isInteger(amount_cents) || amount_cents < 0) return;
          onSubmit({
            date,
            category: trimmedCategory,
            amount_cents,
            note,
          });
        }}
      >
        <Field label="Date">
          <input
            name="date"
            type="date"
            required
            aria-label="Expense date"
            value={date}
            onChange={(event) => setDate(event.target.value)}
            className="field"
          />
        </Field>
        <Field label="Category">
          <input
            name="category"
            type="text"
            required
            aria-label="Expense category"
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            className="field"
          />
        </Field>
        <Field label="Amount (₱)">
          <input
            name="amount"
            type="number"
            min="0"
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
 * Focused expenses route (/finance/expenses). The ledger moves out of the
 * long FinancePage into a drill-in page with a Date/Amount sortable
 * responsive ledger table (row cards on phones) and a shared add/edit dialog. Lazy route chunk — motion allowed.
 */
export default function FinanceExpensesPage() {
  const queryClient = useQueryClient();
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
    onSuccess: () => {
      setAddError(null);
      setAddOpen(false);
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
  const sortedExpenses = useMemo(() => {
    if (sort === null) return expenses;
    const value = SORT_VALUE[sort.key];
    const sign = sort.dir === "asc" ? 1 : -1;
    return [...expenses].sort((a, b) => {
      const av = value(a);
      const bv = value(b);
      const diff =
        typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av).localeCompare(String(bv));
      return sign * diff;
    });
  }, [expenses, sort]);
  const expenseDialogOpen = addOpen || editingExpense !== null;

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
            description="Ledger of spends, newest dates first."
            actions={
              <Button
                variant="primary"
                onClick={() => {
                  setAddError(null);
                  setAddOpen(true);
                }}
              >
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
                {sortedExpenses.length === 0 ? (
                  <tr className="max-md:block">
                    <td
                      colSpan={5}
                      className="py-8 text-center text-sm text-muted max-md:block"
                    >
                      No expenses recorded.
                    </td>
                  </tr>
                ) : (
                  sortedExpenses.map((expense) => (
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
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </PageFrame>
      {expenseDialogOpen ? (
        <ExpenseDialog
          key={editingExpense === null ? "add" : `edit-${editingExpense.id}`}
          expense={editingExpense}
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
