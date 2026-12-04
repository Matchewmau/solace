import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  deleteLoan,
  fetchLoanPayments,
  fetchLoans,
  formatMonth,
  patchLoan,
  postLoan,
  postLoanPayment,
  reverseLoanPayment,
  manilaToday,
  type Loan,
  type LoanInput,
  type LoanPayment,
} from "../api/finance";
import { formatPeso } from "../lib/formatPeso";
import { reversalMessage } from "../lib/loanReversal";
import { Reveal } from "../components/motion";
import {
  BODY_CELL,
  BODY_ROW,
  HEAD_CELL,
  HEAD_ROW,
  TABLE_PANEL,
} from "../components/tableStyles";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Dialog } from "../components/Dialog";
import { Field } from "../components/Field";
import { Badge, Box, Button, PageFrame, PageHeader } from "../components/ui";

function LoadingSkeleton() {
  return (
    <div
      className="flex flex-col gap-2"
      aria-busy="true"
      aria-label="Loading loans"
    >
      {[0, 1, 2].map((row) => (
        <div key={row} className="h-16 rounded-box bg-ink/[0.05]" />
      ))}
    </div>
  );
}

/*
 * Ledger table. From `lg` up it is a plain table in a white panel (nine
 * columns need the room); below `lg` each row becomes a compact card:
 * lender and balance on the first line, terms and status under it, actions
 * last. The row's ::after is the zero-height line break after line one.
 */
const TABLE = "w-full border-collapse text-left text-sm max-lg:block";
const ROW = `${BODY_ROW} max-lg:flex max-lg:flex-wrap max-lg:items-center max-lg:gap-x-3 max-lg:gap-y-1 max-lg:py-3 max-lg:after:order-2 max-lg:after:basis-full max-lg:after:content-['']`;
const CELL = `${BODY_CELL} max-lg:p-0`;
const CELL_TITLE = `${CELL} font-semibold max-lg:order-1 max-lg:min-w-0 max-lg:flex-1`;
const CELL_MONEY = `${CELL} text-right max-lg:order-3 max-lg:text-xs max-lg:text-muted`;
const CELL_AMOUNT = `${CELL} figure text-right text-base max-lg:order-1`;
const CELL_META = `${CELL} max-lg:order-3 max-lg:text-xs max-lg:text-muted`;
const CELL_STATUS = `${CELL} max-lg:order-3 max-lg:ml-auto`;
const CELL_ACTIONS = `${CELL} max-lg:order-4 max-lg:basis-full max-lg:pt-1`;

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

/**
 * One dialog for both add and edit. Fields prefill from `loan` when editing;
 * `null` means a new loan with the usual defaults. While a loan has payment
 * history its principal and balance are read-only and omitted from the PATCH.
 */
function LoanDialog({
  loan,
  pending,
  error,
  onClose,
  onSubmit,
}: {
  loan: Loan | null;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (input: Partial<LoanInput>) => void;
}) {
  const [lender, setLender] = useState(loan?.lender ?? "");
  const [principal, setPrincipal] = useState(
    loan === null ? "" : String(loan.principal_cents / 100),
  );
  const [balance, setBalance] = useState(
    loan === null ? "" : String(loan.balance_cents / 100),
  );
  const [balanceEdited, setBalanceEdited] = useState(false);
  const [installment, setInstallment] = useState(
    loan === null ? "" : String(loan.installment_cents / 100),
  );
  const [dueDate, setDueDate] = useState(loan?.due_date ?? manilaToday());
  const [frequency, setFrequency] = useState<"weekly" | "monthly">(
    loan?.frequency ?? "monthly",
  );
  const [endDate, setEndDate] = useState(loan?.end_date ?? "");
  const [alertDays, setAlertDays] = useState(
    loan === null ? "3" : String(loan.alert_days),
  );
  const [localError, setLocalError] = useState<string | null>(null);

  const locked = loan !== null && loan.payment_count > 0;
  const message = localError ?? error;

  return (
    <Dialog
      open
      onClose={onClose}
      title={loan === null ? "Add loan" : `Edit ${loan.lender}`}
    >
      <form
        aria-label={loan === null ? "Add loan form" : "Edit loan form"}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmedLender = lender.trim();
          const principal_cents = Math.round(Number(principal) * 100);
          const installment_cents = Math.round(Number(installment) * 100);
          const alert_days = Number(alertDays);
          const balanceSource = balance.trim() === "" ? principal : balance;
          const balance_cents = Math.round(Number(balanceSource) * 100);
          if (trimmedLender === "" || dueDate === "") return;
          if (!Number.isInteger(principal_cents) || principal_cents < 0) return;
          if (!Number.isInteger(balance_cents) || balance_cents < 0) return;
          if (!Number.isInteger(installment_cents) || installment_cents <= 0)
            return;
          if (frequency !== "weekly" && frequency !== "monthly") return;
          if (
            !Number.isInteger(alert_days) ||
            alert_days < 1 ||
            alert_days > 30
          ) {
            return;
          }
          if (endDate !== "" && endDate < dueDate) {
            setLocalError("End date must be on or after the due date.");
            return;
          }
          setLocalError(null);
          const common: Partial<LoanInput> = {
            lender: trimmedLender,
            installment_cents,
            due_date: dueDate,
            frequency,
            end_date: endDate === "" ? null : endDate,
            alert_days,
          };
          onSubmit(
            locked
              ? common
              : { ...common, principal_cents, balance_cents },
          );
        }}
      >
        <Field label="Lender">
          <input
            name="lender"
            type="text"
            required
            placeholder="Lender"
            aria-label="Loan lender"
            value={lender}
            onChange={(event) => setLender(event.target.value)}
            className="field"
          />
        </Field>
        <Field
          label="Principal (₱)"
          hint={locked ? "Payments lock the principal and balance." : undefined}
        >
          <input
            name="principal"
            type="number"
            min="0"
            step="0.01"
            required
            placeholder="₱ principal"
            aria-label="Loan principal in pesos"
            readOnly={locked}
            value={principal}
            onChange={(event) => {
              setPrincipal(event.target.value);
              if (loan === null && !balanceEdited) {
                setBalance(event.target.value);
              }
            }}
            className="field"
          />
        </Field>
        <Field
          label="Current balance (₱)"
          hint="What you still owe today; defaults to the principal."
        >
          <input
            name="balance"
            type="number"
            min="0"
            step="0.01"
            placeholder="₱ balance"
            aria-label="Current balance in pesos"
            readOnly={locked}
            value={balance}
            onChange={(event) => {
              setBalanceEdited(true);
              setBalance(event.target.value);
            }}
            className="field"
          />
        </Field>
        <Field label="Installment (₱)">
          <input
            name="installment"
            type="number"
            min="0"
            step="0.01"
            required
            placeholder="₱ installment"
            aria-label="Loan installment in pesos"
            value={installment}
            onChange={(event) => setInstallment(event.target.value)}
            className="field"
          />
        </Field>
        <Field label="Due date">
          <input
            name="due_date"
            type="date"
            required
            value={dueDate}
            onChange={(event) => setDueDate(event.target.value)}
            className="field"
          />
        </Field>
        <Field label="Repeats">
          <select
            name="frequency"
            value={frequency}
            onChange={(event) =>
              setFrequency(event.target.value as "weekly" | "monthly")
            }
            className="field"
          >
            <option value="monthly">Monthly</option>
            <option value="weekly">Weekly</option>
          </select>
        </Field>
        <Field label="Ends on (optional)">
          <input
            name="end_date"
            type="date"
            value={endDate}
            onChange={(event) => setEndDate(event.target.value)}
            className="field"
          />
        </Field>
        <Field label="Alert days">
          <input
            name="alert_days"
            type="number"
            min="1"
            max="30"
            step="1"
            required
            value={alertDays}
            onChange={(event) => setAlertDays(event.target.value)}
            className="field"
          />
        </Field>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setAlertDays("3")}>
            3 days
          </Button>
          <Button variant="outline" onClick={() => setAlertDays("5")}>
            5 days
          </Button>
        </div>
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={pending}>
            {loan === null ? "Add loan" : "Save changes"}
          </Button>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
      {message ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {message}
        </p>
      ) : null}
    </Dialog>
  );
}

/**
 * What the Pay dialog suggests: what is still owed this cycle (the server's
 * amount_due_cents), falling back to the installment for older payloads.
 * Never more than the balance.
 */
function suggestedPaymentCents(loan: Loan): number {
  // Missed cycles: suggest everything that has come due, not just one cycle.
  const due =
    (loan.cycles_due ?? 1) > 1 && typeof loan.total_due_cents === "number"
      ? loan.total_due_cents
      : typeof loan.amount_due_cents === "number" && loan.amount_due_cents > 0
        ? loan.amount_due_cents
        : loan.installment_cents;
  return Math.max(0, Math.min(due, loan.balance_cents));
}

/** Pay dialog hint: what the suggestion is, and progress this cycle. */
function paymentHint(loan: Loan): string {
  const cyclePaid = loan.cycle_paid_cents ?? 0;
  const progress =
    cyclePaid > 0
      ? ` ${formatPeso(cyclePaid)} of ${formatPeso(loan.installment_cents)} paid so far.`
      : "";
  const owed =
    (loan.cycles_due ?? 1) > 1
      ? `Owed for ${loan.cycles_due} cycles that have come due.`
      : "Still owed this cycle.";
  return `${owed}${progress} Balance ${formatPeso(loan.balance_cents)}.`;
}

/**
 * Focused loans route (/finance/loans). Loans move out of the long
 * FinancePage into a drill-in page: a responsive table of balances, a per-row Pay
 * dialog (amount defaults to what is still owed this cycle, capped at the
 * balance; "Paid on" defaults to today) and a History link to the
 * dedicated /finance/history route, plus a shared add/edit dialog. Row
 * actions follow the loan's state: settled loans only link to history, and
 * loans with payment history cannot be deleted.
 */
export default function FinanceLoansPage() {
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [editingLoan, setEditingLoan] = useState<Loan | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [deletingLoan, setDeletingLoan] = useState<Loan | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [payingLoan, setPayingLoan] = useState<Loan | null>(null);
  const [payError, setPayError] = useState<string | null>(null);
  const [payPaidOn, setPayPaidOn] = useState(() => manilaToday());
  const [reversing, setReversing] = useState<{ loan: Loan; payment: LoanPayment } | null>(null);
  const [reverseError, setReverseError] = useState<string | null>(null);
  const [undoLoadingId, setUndoLoadingId] = useState<number | null>(null);

  const loansQuery = useQuery({
    queryKey: ["loans"],
    queryFn: () => fetchLoans(),
  });

  function invalidateFinanceQueries() {
    for (const key of ["loans", "dashboard", "due-alerts"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }

  const addMutation = useMutation({
    mutationFn: (input: LoanInput) => postLoan(input),
    onSuccess: () => {
      setAddError(null);
      setAddOpen(false);
      invalidateFinanceQueries();
    },
    onError: (error) => {
      setAddError(
        error instanceof Error ? error.message : "Could not add that loan.",
      );
    },
  });

  const editMutation = useMutation({
    mutationFn: ({ id, input }: { id: number; input: Partial<LoanInput> }) =>
      patchLoan(id, input),
    onSuccess: (_data, variables) => {
      setEditError(null);
      setEditingLoan(null);
      invalidateFinanceQueries();
      void queryClient.invalidateQueries({
        queryKey: ["loan-payments", variables.id],
      });
    },
    onError: (error) => {
      setEditError(
        error instanceof Error ? error.message : "Could not update that loan.",
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteLoan(id),
    onSuccess: (_data, id) => {
      setDeleteError(null);
      setDeletingLoan(null);
      invalidateFinanceQueries();
      void queryClient.invalidateQueries({
        queryKey: ["loan-payments", id],
      });
    },
    onError: (error) => {
      setDeleteError(
        error instanceof Error ? error.message : "Could not delete that loan.",
      );
    },
  });

  const payMutation = useMutation({
    mutationFn: ({
      loanId,
      amount_cents,
      paidOn,
    }: {
      loanId: number;
      amount_cents: number;
      paidOn: string;
    }) => postLoanPayment(loanId, amount_cents, paidOn),
    onSuccess: (_data, variables) => {
      setPayError(null);
      setPayingLoan(null);
      invalidateFinanceQueries();
      void queryClient.invalidateQueries({
        queryKey: ["loan-payments", variables.loanId],
      });
    },
    onError: (error) => {
      setPayError(
        error instanceof Error && error.message !== ""
          ? error.message
          : "Could not record that payment.",
      );
    },
  });

  const reverseMutation = useMutation({
    mutationFn: ({ loanId, paymentId }: { loanId: number; paymentId: number }) =>
      reverseLoanPayment(loanId, paymentId),
    onSuccess: (_data, variables) => {
      setReverseError(null);
      setReversing(null);
      invalidateFinanceQueries();
      void queryClient.invalidateQueries({ queryKey: ["finance-month"] });
      void queryClient.invalidateQueries({
        queryKey: ["loan-payments", variables.loanId],
      });
    },
    onError: (error) => {
      setReverseError(
        error instanceof Error && error.message !== ""
          ? error.message
          : "Could not reverse that payment.",
      );
    },
  });

  // "Undo last payment": load the loan's payments and confirm the most
  // recently recorded one (highest id; paid_on may backdate it).
  async function startUndo(loan: Loan) {
    setReverseError(null);
    setUndoLoadingId(loan.id);
    try {
      const payments = await queryClient.fetchQuery({
        queryKey: ["loan-payments", loan.id],
        queryFn: () => fetchLoanPayments(loan.id),
      });
      const last = payments.reduce<LoanPayment | null>(
        (latest, payment) => (latest === null || payment.id > latest.id ? payment : latest),
        null,
      );
      if (last !== null) setReversing({ loan, payment: last });
    } catch {
      // The loans list stays usable; the History page can retry.
    } finally {
      setUndoLoadingId(null);
    }
  }

  const loans = loansQuery.data ?? [];
  const today = manilaToday();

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
            title="Loans"
            description="Lenders, balances, and weekly or monthly installments."
            actions={
              <Button
                variant="primary"
                onClick={() => {
                  setAddError(null);
                  setAddOpen(true);
                }}
              >
                <Icon d={ICON_PLUS} />
                Add loan
              </Button>
            }
          />
        </Reveal>
        {loansQuery.isLoading ? (
          <LoadingSkeleton />
        ) : loansQuery.isError ? (
          <Box>
            <div className="flex flex-col items-start gap-3">
              <p role="alert" className="text-base font-semibold">
                Could not load loans.
              </p>
              <Button variant="outline" onClick={() => void loansQuery.refetch()}>
                Retry
              </Button>
            </div>
          </Box>
        ) : (
          <div className={TABLE_PANEL}>
            <table aria-label="Loans" className={TABLE}>
              <thead className="max-lg:hidden">
                <tr className={HEAD_ROW}>
                  <th scope="col" className={HEAD_CELL}>Lender</th>
                  <th scope="col" className={`${HEAD_CELL} text-right`}>
                    Principal
                  </th>
                  <th scope="col" className={`${HEAD_CELL} text-right`}>
                    Balance
                  </th>
                  <th scope="col" className={`${HEAD_CELL} text-right`}>
                    Installment
                  </th>
                  <th scope="col" className={HEAD_CELL}>Next due</th>
                  <th scope="col" className={HEAD_CELL}>Repeats</th>
                  <th scope="col" className={HEAD_CELL}>Alert</th>
                  <th scope="col" className={HEAD_CELL}>Status</th>
                  <th scope="col" className={HEAD_CELL}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="max-lg:block">
                {loans.length === 0 ? (
                  <tr className="max-lg:block">
                    <td
                      colSpan={9}
                      className="py-8 text-center text-sm text-muted max-lg:block"
                    >
                      No loans recorded.
                    </td>
                  </tr>
                ) : (
                  loans.map((loan) => (
                    <tr key={loan.id} className={ROW}>
                      <td data-label="Lender" className={CELL_TITLE}>
                        {loan.lender}
                      </td>
                      <td data-label="Principal" className={CELL_MONEY}>
                        <span className="lg:hidden">Principal </span>
                        <span>{formatPeso(loan.principal_cents)}</span>
                      </td>
                      <td data-label="Balance" className={CELL_AMOUNT}>
                        {formatPeso(loan.balance_cents)}
                      </td>
                      <td data-label="Installment" className={CELL_MONEY}>
                        <span className="lg:hidden">Installment </span>
                        <span>{formatPeso(loan.installment_cents)}</span>
                      </td>
                      <td data-label="Next due" className={CELL_META}>
                        <span className="lg:hidden">Next due </span>
                        <span>{loan.due_date}</span>
                        {loan.balance_cents > 0 && (loan.cycles_due ?? 1) > 1 ? (
                          <span className="block text-xs font-semibold text-danger">
                            {`${loan.cycles_due} cycles owed, ${formatPeso(loan.total_due_cents ?? 0)}`}
                          </span>
                        ) : null}
                      </td>
                      <td data-label="Repeats" className={CELL_META}>
                        <span className="flex flex-col max-lg:flex-row max-lg:gap-1">
                          <span>
                            {loan.frequency === "weekly" ? "Weekly" : "Monthly"}
                          </span>
                          <span className="text-xs text-muted">
                            {loan.end_date
                              ? `until ${loan.end_date}`
                              : "Until fully paid"}
                          </span>
                        </span>
                      </td>
                      <td data-label="Alert" className={CELL_META}>
                        <span className="lg:hidden">Alert </span>
                        <span>
                          {`${loan.alert_days} ${loan.alert_days === 1 ? "day" : "days"}`}
                        </span>
                      </td>
                      <td data-label="Status" className={CELL_STATUS}>
                        {loan.balance_cents > 0 ? (
                          <Badge tone="neutral">Outstanding</Badge>
                        ) : (
                          <Badge tone="ok">Paid</Badge>
                        )}
                      </td>
                      <td data-label="Actions" className={CELL_ACTIONS}>
                        <div className="flex items-center justify-end gap-1 max-lg:justify-start">
                          {loan.balance_cents > 0 ? (
                            <Button
                              variant="outline"
                              ariaLabel={`Pay ${loan.lender}`}
                              ariaPressed={payingLoan?.id === loan.id}
                              onClick={() => {
                                setPayError(null);
                                setPayPaidOn(manilaToday());
                                setPayingLoan(loan);
                              }}
                            >
                              Pay
                            </Button>
                          ) : null}
                          {loan.payment_count > 0 ? (
                            <Button
                              variant="ghost"
                              className="px-3"
                              ariaLabel={`Undo last payment to ${loan.lender}`}
                              disabled={undoLoadingId === loan.id}
                              onClick={() => void startUndo(loan)}
                            >
                              Undo
                            </Button>
                          ) : null}
                          <Link
                            to={`/finance/history?loan=${loan.id}`}
                            aria-label={`View history for ${loan.lender}`}
                            className="inline-flex min-h-11 items-center rounded-box px-3 text-sm font-semibold text-muted underline underline-offset-2 hover:text-ink"
                          >
                            History
                          </Link>
                          <span className="flex items-center max-lg:ml-auto">
                            {loan.balance_cents > 0 ? (
                              <Button
                                variant="ghost"
                                className="w-11 px-0"
                                ariaLabel={`Edit ${loan.lender}`}
                                onClick={() => {
                                  setEditError(null);
                                  setEditingLoan(loan);
                                }}
                              >
                                <Icon d={ICON_EDIT} />
                              </Button>
                            ) : null}
                            {loan.balance_cents > 0 && loan.payment_count === 0 ? (
                              <Button
                                variant="ghost"
                                className="w-11 px-0"
                                ariaLabel={`Delete ${loan.lender}`}
                                onClick={() => {
                                  setDeleteError(null);
                                  setDeletingLoan(loan);
                                }}
                              >
                                <Icon d={ICON_DELETE} />
                              </Button>
                            ) : null}
                          </span>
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
      <Dialog
        open={payingLoan !== null}
        onClose={() => setPayingLoan(null)}
        title={payingLoan ? `Pay ${payingLoan.lender}` : "Pay loan"}
      >
        {payingLoan ? (
          <form
            key={payingLoan.id}
            aria-label="Pay loan form"
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const amount_cents = Math.round(
                Number(String(data.get("amount") ?? "")) * 100,
              );
              if (!Number.isInteger(amount_cents) || amount_cents <= 0) return;
              if (amount_cents > payingLoan.balance_cents) {
                setPayError(
                  `That is more than the ${formatPeso(payingLoan.balance_cents)} balance.`,
                );
                return;
              }
              if (!/^\d{4}-\d{2}-\d{2}$/.test(payPaidOn) || payPaidOn > manilaToday()) {
                setPayError("Paid on must be today or an earlier day.");
                return;
              }
              payMutation.mutate({
                loanId: payingLoan.id,
                amount_cents,
                paidOn: payPaidOn,
              });
            }}
          >
            <Field label="Amount (₱)" hint={paymentHint(payingLoan)}>
              <input
                name="amount"
                type="number"
                min="0"
                step="0.01"
                max={payingLoan.balance_cents / 100}
                required
                defaultValue={suggestedPaymentCents(payingLoan) / 100}
                aria-label="Payment amount in pesos"
                className="field"
              />
            </Field>
            <Field
              label="Paid on"
              hint={`Counts in ${formatMonth(payPaidOn || today, today)} spending.`}
            >
              <input
                name="paid_on"
                type="date"
                required
                max={today}
                value={payPaidOn}
                onChange={(event) => setPayPaidOn(event.target.value)}
                className="field"
              />
            </Field>
            <div className="flex gap-2">
              <Button
                type="submit"
                variant="primary"
                disabled={payMutation.isPending}
              >
                Pay {payingLoan.lender}
              </Button>
              <Button variant="outline" onClick={() => setPayingLoan(null)}>
                Cancel
              </Button>
            </div>
            {payError ? (
              <p role="alert" className="text-sm text-danger">
                {payError}
              </p>
            ) : null}
          </form>
        ) : null}
      </Dialog>
      {addOpen || editingLoan !== null ? (
        <LoanDialog
          key={editingLoan === null ? "add" : `edit-${editingLoan.id}`}
          loan={editingLoan}
          pending={
            editingLoan === null
              ? addMutation.isPending
              : editMutation.isPending
          }
          error={editingLoan === null ? addError : editError}
          onClose={() => {
            if (editingLoan === null) setAddOpen(false);
            else setEditingLoan(null);
          }}
          onSubmit={(input) => {
            if (editingLoan === null) addMutation.mutate(input as LoanInput);
            else editMutation.mutate({ id: editingLoan.id, input });
          }}
        />
      ) : null}
      {reversing !== null ? (
        <ConfirmDialog
          open
          title={`Reverse payment to ${reversing.loan.lender}?`}
          message={reversalMessage(reversing.loan, reversing.payment)}
          confirmLabel="Reverse payment"
          pending={reverseMutation.isPending}
          error={reverseError}
          onCancel={() => {
            if (!reverseMutation.isPending) setReversing(null);
          }}
          onConfirm={() =>
            reverseMutation.mutate({
              loanId: reversing.loan.id,
              paymentId: reversing.payment.id,
            })
          }
        />
      ) : null}
      {deletingLoan !== null ? (
        <ConfirmDialog
          open
          title={`Delete ${deletingLoan.lender}`}
          message={`Delete the ${deletingLoan.lender} loan? It has no payment history.`}
          confirmLabel="Delete loan"
          pending={deleteMutation.isPending}
          error={deleteError}
          onCancel={() => {
            if (!deleteMutation.isPending) setDeletingLoan(null);
          }}
          onConfirm={() => deleteMutation.mutate(deletingLoan.id)}
        />
      ) : null}
    </main>
  );
}
