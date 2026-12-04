import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchLoans,
  fetchLoanPayments,
  reverseLoanPayment,
  type LoanPayment,
} from "../api/finance";
import { formatPeso } from "../lib/formatPeso";
import { reversalMessage } from "../lib/loanReversal";
import { ConfirmDialog } from "../components/ConfirmDialog";
import {
  BODY_CELL,
  BODY_ROW,
  HEAD_CELL,
  HEAD_ROW,
  SORT_HEADER,
  TABLE_PANEL,
} from "../components/tableStyles";
import { Box, Button, PageFrame, PageHeader } from "../components/ui";

/*
 * Payments table. From `md` up a plain two-column table in a white panel;
 * below `md` each row is one compact line: paid date on the left, amount
 * right-aligned. Every cell keeps its `data-label`.
 */
const TABLE = "w-full border-collapse text-left text-sm max-md:block";
const ROW = `${BODY_ROW} max-md:flex max-md:items-center max-md:justify-between max-md:gap-3 max-md:py-3`;
const CELL = `${BODY_CELL} max-md:p-0`;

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
const ICON_SORT = {
  none: "M5 6.5 8 3.5l3 3M5 9.5l3 3 3-3",
  asc: "M4.5 10 8 6.5l3.5 3.5",
  desc: "M4.5 6.5 8 10l3.5-3.5",
} as const;

type SortKey = "amount" | "paid_at";
type SortState = { key: SortKey; dir: "asc" | "desc" };

/** Sort accessors for the two sortable columns. */
const SORT_VALUE: Record<SortKey, (payment: LoanPayment) => string | number> = {
  amount: (payment) => payment.amount_cents,
  paid_at: (payment) => payment.paid_at,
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
 * Dedicated payment history for one loan (?loan=<id>).
 * Owns the payments read so the loans ledger keeps only the inline pay
 * form. Motion-free ledger (one compact line per payment on phones); lazy
 * route chunk with the finance fallback (see routes.tsx).
 */
export default function FinanceHistoryPage() {
  const [params] = useSearchParams();
  const raw = params.get("loan");
  const loanId = raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
  const [sort, setSort] = useState<SortState | null>(null);
  const [reversing, setReversing] = useState<LoanPayment | null>(null);
  const [reverseError, setReverseError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const paymentsQuery = useQuery({
    queryKey: ["loan-payments", loanId],
    queryFn: () => fetchLoanPayments(loanId as number),
    enabled: loanId !== null,
  });
  // Current balance for the confirm copy ("goes back to ..."); optional.
  const loansQuery = useQuery({ queryKey: ["loans"], queryFn: () => fetchLoans() });
  const loan = loansQuery.data?.find((row) => row.id === loanId) ?? null;

  const reverseMutation = useMutation({
    mutationFn: (paymentId: number) => reverseLoanPayment(loanId as number, paymentId),
    onSuccess: () => {
      setReverseError(null);
      setReversing(null);
      for (const key of ["loan-payments", "loans", "dashboard", "due-alerts", "finance-month"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (error) => {
      setReverseError(
        error instanceof Error && error.message !== ""
          ? error.message
          : "Could not reverse that payment.",
      );
    },
  });

  function toggleSort(key: SortKey) {
    setSort((current) => {
      if (current === null || current.key !== key) return { key, dir: "desc" };
      return { key, dir: current.dir === "asc" ? "desc" : "asc" };
    });
  }

  const payments = useMemo(() => paymentsQuery.data ?? [], [paymentsQuery.data]);
  const sortedPayments = useMemo(() => {
    if (sort === null) return payments;
    const value = SORT_VALUE[sort.key];
    const sign = sort.dir === "asc" ? 1 : -1;
    return [...payments].sort((a, b) => {
      const av = value(a);
      const bv = value(b);
      const diff =
        typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av).localeCompare(String(bv));
      return sign * diff;
    });
  }, [payments, sort]);

  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <PageHeader
          eyebrow={
            <Link
              to="/finance/loans"
              aria-label="Back to loans"
              className="-my-2 -ml-2 inline-flex min-h-11 items-center gap-1 rounded-box px-2 hover:text-ink"
            >
              <Icon d={ICON_BACK} />
              Loans
            </Link>
          }
          title="Loan history"
          description={
            loanId === null
              ? "Loan payments ledger."
              : `Payments for loan #${loanId}.`
          }
        />
        {loanId === null ? (
          <Box>
            <p role="alert" className="text-base font-semibold">
              Unknown loan.
            </p>
          </Box>
        ) : paymentsQuery.isLoading ? (
          <p className="text-sm text-muted" aria-busy="true">
            Loading history…
          </p>
        ) : paymentsQuery.isError ? (
          <Box>
            <div className="flex flex-col items-start gap-3">
              <p role="alert" className="text-base font-semibold">
                Could not load history.
              </p>
              <Button
                variant="outline"
                onClick={() => {
                  void paymentsQuery.refetch();
                }}
              >
                Retry
              </Button>
            </div>
          </Box>
        ) : (
          <div className={TABLE_PANEL}>
            <table aria-label="Payment history" className={TABLE}>
              <thead className="max-md:hidden">
                <tr className={HEAD_ROW}>
                  <SortHeader
                    label="Amount"
                    sortKey="amount"
                    sort={sort}
                    onSort={toggleSort}
                    alignRight
                  />
                  <SortHeader
                    label="Paid at"
                    sortKey="paid_at"
                    sort={sort}
                    onSort={toggleSort}
                  />
                  <th scope="col" className={HEAD_CELL}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="max-md:block">
                {sortedPayments.length === 0 ? (
                  <tr className="max-md:block">
                    <td
                      colSpan={3}
                      className="py-8 text-center text-sm text-muted max-md:block"
                    >
                      No payments yet.
                    </td>
                  </tr>
                ) : (
                  sortedPayments.map((payment) => (
                    <tr key={payment.id} className={ROW}>
                      <td
                        data-label="Amount"
                        className={`${CELL} figure text-right text-base max-md:order-2`}
                      >
                        {formatPeso(payment.amount_cents)}
                      </td>
                      <td
                        data-label="Paid at"
                        className={`${CELL} max-md:order-1 max-md:text-muted`}
                      >
                        {payment.paid_at}
                      </td>
                      <td data-label="Actions" className={`${CELL} text-right max-md:order-3`}>
                        <Button
                          variant="ghost"
                          className="px-3"
                          ariaLabel={`Reverse ${formatPeso(payment.amount_cents)} payment from ${payment.paid_at.slice(0, 10)}`}
                          onClick={() => {
                            setReverseError(null);
                            setReversing(payment);
                          }}
                        >
                          Reverse
                        </Button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </PageFrame>
      {reversing !== null ? (
        <ConfirmDialog
          open
          title="Reverse this payment?"
          message={reversalMessage(loan, reversing)}
          confirmLabel="Reverse payment"
          pending={reverseMutation.isPending}
          error={reverseError}
          onCancel={() => {
            if (!reverseMutation.isPending) setReversing(null);
          }}
          onConfirm={() => reverseMutation.mutate(reversing.id)}
        />
      ) : null}
    </main>
  );
}
