import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchSalaries,
  formatMonth,
  manilaToday,
  postSalary,
  type Salary,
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
import { Dialog } from "../components/Dialog";
import { Field } from "../components/Field";
import { Box, Button, PageFrame, PageHeader } from "../components/ui";

function LoadingSkeleton() {
  return (
    <div
      className="flex flex-col gap-2"
      aria-busy="true"
      aria-label="Loading salaries"
    >
      {[0, 1, 2].map((row) => (
        <div key={row} className="h-16 rounded-box bg-ink/[0.05]" />
      ))}
    </div>
  );
}

/*
 * Ledger table. From `md` up it is a plain table in a white panel; below
 * `md` each row becomes a compact card: name and amount on the first line,
 * date and note under it. The row's ::after is the zero-height line break
 * between the two lines.
 */
const TABLE = "w-full border-collapse text-left text-sm max-md:block";
const ROW = `${BODY_ROW} max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-1 max-md:py-3 max-md:after:order-2 max-md:after:basis-full max-md:after:content-['']`;
const CELL = `${BODY_CELL} max-md:p-0`;
const CELL_TITLE = `${CELL} font-semibold max-md:order-1 max-md:min-w-0 max-md:flex-1`;
const CELL_AMOUNT = `${CELL} figure text-right text-base max-md:order-1`;
const CELL_META = `${CELL} max-md:order-3 max-md:text-xs max-md:text-muted`;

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
const ICON_SORT = {
  none: "M5 6.5 8 3.5l3 3M5 9.5l3 3 3-3",
  asc: "M4.5 10 8 6.5l3.5 3.5",
  desc: "M4.5 6.5 8 10l3.5-3.5",
} as const;

type SortKey = "date" | "amount";
type SortState = { key: SortKey; dir: "asc" | "desc" };

/** Sort accessors for the two sortable columns. */
const SORT_VALUE: Record<SortKey, (salary: Salary) => string | number> = {
  date: (salary) => salary.paid_at.slice(0, 10),
  amount: (salary) => salary.amount_cents,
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
 * Focused salaries route (/finance/salaries). A Date/Amount sortable
 * responsive ledger table of server-stamped payouts and a dialog add form.
 * The form's "Paid on" day defaults to today; a catch-up entry can pick an
 * earlier day so the payout counts in the month it was actually paid.
 * Lazy route chunk — motion allowed.
 */
export default function FinanceSalariesPage() {
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const today = manilaToday();
  const [paidOn, setPaidOn] = useState(today);

  const salariesQuery = useQuery({
    queryKey: ["salaries"],
    queryFn: fetchSalaries,
  });

  const addMutation = useMutation({
    mutationFn: (input: {
      name: string;
      amount_cents: number;
      note: string;
      paid_on: string;
    }) => postSalary(input),
    onSuccess: () => {
      setAddError(null);
      setAddOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["salaries"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (error) => {
      setAddError(
        error instanceof Error && error.message !== ""
          ? error.message
          : "Could not add that salary.",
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

  const salaries = useMemo(() => salariesQuery.data ?? [], [salariesQuery.data]);
  const sortedSalaries = useMemo(() => {
    if (sort === null) return salaries;
    const value = SORT_VALUE[sort.key];
    const sign = sort.dir === "asc" ? 1 : -1;
    return [...salaries].sort((a, b) => {
      const av = value(a);
      const bv = value(b);
      const diff =
        typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av).localeCompare(String(bv));
      return sign * diff;
    });
  }, [salaries, sort]);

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
            title="Salaries"
            description={
              <>
                <span className="block">Ledger of salaries paid, newest first.</span>
                <span className="block">
                  Salary entries are permanent payout records and cannot be
                  edited or deleted.
                </span>
              </>
            }
            actions={
              <Button
                variant="primary"
                onClick={() => {
                  setAddError(null);
                  setPaidOn(manilaToday());
                  setAddOpen(true);
                }}
              >
                <Icon d={ICON_PLUS} />
                Add salary
              </Button>
            }
          />
        </Reveal>
        {salariesQuery.isLoading ? (
          <LoadingSkeleton />
        ) : salariesQuery.isError ? (
          <Box>
            <div className="flex flex-col items-start gap-3">
              <p role="alert" className="text-base font-semibold">
                Could not load salaries.
              </p>
              <Button
                variant="outline"
                onClick={() => void salariesQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          </Box>
        ) : (
          <div className={TABLE_PANEL}>
            <table aria-label="Salaries" className={TABLE}>
              <thead className="max-md:hidden">
                <tr className={HEAD_ROW}>
                  <SortHeader
                    label="Date"
                    sortKey="date"
                    sort={sort}
                    onSort={toggleSort}
                  />
                  <th scope="col" className={HEAD_CELL}>Name</th>
                  <SortHeader
                    label="Amount"
                    sortKey="amount"
                    sort={sort}
                    onSort={toggleSort}
                    alignRight
                  />
                  <th scope="col" className={HEAD_CELL}>Note</th>
                </tr>
              </thead>
              <tbody className="max-md:block">
                {sortedSalaries.length === 0 ? (
                  <tr className="max-md:block">
                    <td
                      colSpan={4}
                      className="py-8 text-center text-sm text-muted max-md:block"
                    >
                      No salaries recorded.
                    </td>
                  </tr>
                ) : (
                  sortedSalaries.map((salary) => (
                    <tr key={salary.id} className={ROW}>
                      <td data-label="Date" className={CELL_META}>
                        {salary.paid_at.slice(0, 10)}
                      </td>
                      <td data-label="Name" className={CELL_TITLE}>
                        {salary.name}
                      </td>
                      <td data-label="Amount" className={CELL_AMOUNT}>
                        {formatPeso(salary.amount_cents)}
                      </td>
                      <td
                        data-label="Note"
                        className={`${CELL_META} text-muted max-md:min-w-0 max-md:flex-1`}
                      >
                        {salary.note}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </PageFrame>
      <Dialog
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="Add salary"
      >
        <form
          aria-label="Add salary form"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const name = String(data.get("name") ?? "").trim();
            const note = String(data.get("note") ?? "");
            const amount_cents = Math.round(
              Number(String(data.get("amount") ?? "")) * 100,
            );
            if (name === "") return;
            if (!Number.isInteger(amount_cents) || amount_cents < 0) return;
            if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || paidOn > manilaToday()) {
              setAddError("Paid on must be today or an earlier day.");
              return;
            }
            addMutation.mutate({ name, amount_cents, note, paid_on: paidOn });
          }}
        >
          <Field label="Name">
            <input
              name="name"
              type="text"
              required
              aria-label="Salary name"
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
              aria-label="Salary amount in pesos"
              className="field"
            />
          </Field>
          <Field
            label="Paid on"
            hint={`Counts in ${formatMonth(paidOn || today, today)} spending.`}
          >
            <input
              name="paid_on"
              type="date"
              required
              max={today}
              value={paidOn}
              onChange={(event) => setPaidOn(event.target.value)}
              className="field"
            />
          </Field>
          <Field label="Note (optional)">
            <input
              name="note"
              type="text"
              aria-label="Salary note"
              className="field"
            />
          </Field>
          <div className="flex gap-2">
            <Button
              type="submit"
              variant="primary"
              disabled={addMutation.isPending}
            >
              Add salary
            </Button>
            <Button variant="outline" onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
        {addError ? (
          <p role="alert" className="mt-2 text-sm text-danger">
            {addError}
          </p>
        ) : null}
      </Dialog>
    </main>
  );
}
