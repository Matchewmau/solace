import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  deleteBill,
  fetchBills,
  formatMonth,
  formatShortDate,
  isPaidDateMissing,
  patchBill,
  patchBillPaid,
  patchBillPaidOn,
  postBill,
  manilaToday,
  type Bill,
  type BillInput,
} from "../api/finance";
import { formatPeso } from "../lib/formatPeso";
import { Reveal } from "../components/motion";
import {
  BODY_CELL,
  BODY_ROW,
  HEAD_CELL,
  HEAD_ROW,
  TABLE_PANEL,
} from "../components/tableStyles";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Dialog, DialogActions } from "../components/Dialog";
import { Field } from "../components/Field";
import { Badge, Box, Button, PageFrame, PageHeader } from "../components/ui";

function LoadingSkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading bills">
      {[0, 1, 2].map((row) => (
        <div key={row} className="h-16 rounded-box bg-ink/[0.05]" />
      ))}
    </div>
  );
}

/*
 * Ledger table. From `lg` up it is a plain table in a white panel; below
 * `lg` each row becomes a compact card: name and amount on the first line,
 * schedule and status under it, actions last. The row's ::after is the
 * zero-height line break between the first line and the details.
 */
const TABLE = "w-full border-collapse text-left text-sm max-lg:block";
const ROW = `${BODY_ROW} max-lg:flex max-lg:flex-wrap max-lg:items-center max-lg:gap-x-3 max-lg:gap-y-1 max-lg:py-3 max-lg:after:order-2 max-lg:after:basis-full max-lg:after:content-['']`;
const CELL = `${BODY_CELL} max-lg:p-0`;
const CELL_TITLE = `${CELL} font-semibold max-lg:order-1 max-lg:min-w-0 max-lg:flex-1`;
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
 * One dialog for both add and edit. Fields prefill from `bill` when editing;
 * `null` means a new bill with the usual defaults. Local validation errors
 * stay in the dialog alongside server errors reported by the page.
 */
function BillDialog({
  bill,
  pending,
  error,
  onClose,
  onSubmit,
}: {
  bill: Bill | null;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (input: BillInput) => void;
}) {
  const [name, setName] = useState(bill?.name ?? "");
  const [amount, setAmount] = useState(
    bill === null ? "" : String(bill.amount_cents / 100),
  );
  const [dueDate, setDueDate] = useState(bill?.due_date ?? manilaToday());
  const [frequency, setFrequency] = useState<"weekly" | "monthly">(
    bill?.frequency ?? "monthly",
  );
  const [endDate, setEndDate] = useState(bill?.end_date ?? "");
  const [alertDays, setAlertDays] = useState(
    bill === null ? "3" : String(bill.alert_days),
  );
  const [localError, setLocalError] = useState<string | null>(null);

  const message = localError ?? error;

  return (
    <Dialog
      open
      onClose={onClose}
      title={bill === null ? "Add bill" : `Edit ${bill.name}`}
    >
      <form
        aria-label={bill === null ? "Add bill form" : "Edit bill form"}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmedName = name.trim();
          const amount_cents = Math.round(Number(amount) * 100);
          const alert_days = Number(alertDays);
          if (trimmedName === "" || dueDate === "") return;
          if (!Number.isInteger(amount_cents) || amount_cents < 0) return;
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
          onSubmit({
            name: trimmedName,
            amount_cents,
            due_date: dueDate,
            frequency,
            end_date: endDate === "" ? null : endDate,
            alert_days,
          });
        }}
      >
        <Field label="Bill name">
          <input
            name="name"
            type="text"
            required
            aria-label="Bill name"
            value={name}
            onChange={(event) => setName(event.target.value)}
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
            aria-label="Bill amount in pesos"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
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
        <Field label="Repeats" hint="How often this bill repeats.">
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
        <Field
          label="Ends on (optional)"
          hint="Stop generating occurrences after this date."
        >
          <input
            name="end_date"
            type="date"
            value={endDate}
            onChange={(event) => setEndDate(event.target.value)}
            className="field"
          />
        </Field>
        <Field label="Alert days" hint="Days before the due date to alert.">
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
            {bill === null ? "Add bill" : "Save changes"}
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
 * The pay-date step, used by "Mark paid" and by "Set paid date" on a paid
 * row whose date was never recorded. One "Paid on" field (today by default,
 * never after today) and, for a bill past its due date, a one-tap "Use due
 * date". Money out counts in the month of this date.
 */
function PaidOnDialog({
  bill,
  mode,
  pending,
  error,
  onClose,
  onSubmit,
}: {
  bill: Bill;
  mode: "pay" | "date";
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (paidOn: string) => void;
}) {
  const today = manilaToday();
  const [paidOn, setPaidOn] = useState(today);
  const [localError, setLocalError] = useState<string | null>(null);
  const offerDueDate = bill.due_date < today;
  const dueLabel = formatShortDate(bill.due_date, today);

  return (
    <Dialog
      open
      onClose={onClose}
      title={mode === "pay" ? `Mark ${bill.name} paid` : `Set paid date for ${bill.name}`}
    >
      <form
        aria-label="Payment date form"
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) {
            setLocalError("Pick the day it was paid.");
            return;
          }
          if (paidOn > today) {
            setLocalError("Paid on cannot be after today.");
            return;
          }
          setLocalError(null);
          onSubmit(paidOn);
        }}
      >
        <p className="text-base text-ink/80">
          {formatPeso(bill.amount_cents)}, due {dueLabel}
        </p>
        <Field
          label="Paid on"
          hint={`Counts in ${formatMonth(paidOn || today, today)} spending.`}
          error={localError}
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
        {offerDueDate ? (
          <div className="flex">
            <Button
              variant="outline"
              ariaPressed={paidOn === bill.due_date}
              onClick={() => {
                setLocalError(null);
                setPaidOn(bill.due_date);
              }}
            >
              Use due date ({dueLabel})
            </Button>
          </div>
        ) : null}
        {error ? (
          <p
            role="alert"
            className="rounded-box bg-danger-tint px-3 py-2 text-sm text-danger"
          >
            {error}
          </p>
        ) : null}
        <DialogActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={pending} loading={pending}>
            {mode === "pay" ? "Mark paid" : "Save date"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** "Mark unpaid?" copy: names the amount and the month it leaves. */
function unpayMessage(bill: Bill, nextCycle: Bill | undefined): string {
  const amount = formatPeso(bill.amount_cents);
  const removes = bill.paid_at
    ? `This removes the ${amount} payment from ${formatMonth(bill.paid_at)}.`
    : `This removes the ${amount} payment.`;
  const next =
    nextCycle !== undefined && nextCycle.paid === 0
      ? ` The next occurrence (due ${formatShortDate(nextCycle.due_date)}) is removed too.`
      : "";
  return `Mark unpaid? ${removes}${next}`;
}

/**
 * Focused bills route (/finance/bills). Bills, their recurring schedule, and
 * paid status move out of the long FinancePage into a drill-in page with a
 * responsive ledger table (row cards on phones), row actions, and a shared
 * add/edit dialog.
 * Lazy route chunk — motion import is allowed here.
 */
export default function FinanceBillsPage() {
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [editingBill, setEditingBill] = useState<Bill | null>(null);
  const [deletingBill, setDeletingBill] = useState<Bill | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [paying, setPaying] = useState<{ bill: Bill; mode: "pay" | "date" } | null>(
    null,
  );
  const [payError, setPayError] = useState<string | null>(null);
  const [unpayingBill, setUnpayingBill] = useState<Bill | null>(null);
  const [unpayError, setUnpayError] = useState<string | null>(null);

  const billsQuery = useQuery({ queryKey: ["bills"], queryFn: fetchBills });

  function invalidateFinanceQueries() {
    for (const key of ["bills", "dashboard", "due-alerts"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }

  // Paying stamps the chosen day; "date" mode only re-dates a paid row.
  const payMutation = useMutation({
    mutationFn: ({
      id,
      paidOn,
      mode,
    }: {
      id: number;
      paidOn: string;
      mode: "pay" | "date";
    }) => (mode === "pay" ? patchBillPaid(id, 1, paidOn) : patchBillPaidOn(id, paidOn)),
    onSuccess: () => {
      setPayError(null);
      setPaying(null);
      invalidateFinanceQueries();
    },
    onError: (error) => {
      setPayError(
        error instanceof Error ? error.message : "Could not update that bill.",
      );
    },
  });

  const unpayMutation = useMutation({
    mutationFn: (id: number) => patchBillPaid(id, 0),
    onSuccess: () => {
      setUnpayError(null);
      setUnpayingBill(null);
      invalidateFinanceQueries();
    },
    onError: (error) => {
      setUnpayError(
        error instanceof Error ? error.message : "Could not update that bill.",
      );
    },
  });

  const addMutation = useMutation({
    mutationFn: (input: BillInput) => postBill(input),
    onSuccess: () => {
      setAddError(null);
      setAddOpen(false);
      invalidateFinanceQueries();
    },
    onError: (error) => {
      setAddError(
        error instanceof Error ? error.message : "Could not add that bill.",
      );
    },
  });

  const editMutation = useMutation({
    mutationFn: ({ id, input }: { id: number; input: BillInput }) =>
      patchBill(id, input),
    onSuccess: () => {
      setEditError(null);
      setEditingBill(null);
      invalidateFinanceQueries();
    },
    onError: (error) => {
      setEditError(
        error instanceof Error ? error.message : "Could not update that bill.",
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteBill(id),
    onSuccess: () => {
      setDeleteError(null);
      setDeletingBill(null);
      invalidateFinanceQueries();
    },
    onError: (error) => {
      setDeleteError(
        error instanceof Error ? error.message : "Could not delete that bill.",
      );
    },
  });

  const bills = billsQuery.data ?? [];
  const today = manilaToday();
  const billDialogOpen = addOpen || editingBill !== null;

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
            title="Bills"
            description="Recurring bills and their paid status."
            actions={
              <Button
                variant="primary"
                onClick={() => {
                  setAddError(null);
                  setAddOpen(true);
                }}
              >
                <Icon d={ICON_PLUS} />
                Add bill
              </Button>
            }
          />
        </Reveal>
        {billsQuery.isLoading ? (
          <LoadingSkeleton />
        ) : billsQuery.isError ? (
          <Box>
            <div className="flex flex-col items-start gap-3">
              <p role="alert" className="text-base font-semibold">
                Could not load bills.
              </p>
              <Button variant="outline" onClick={() => void billsQuery.refetch()}>
                Retry
              </Button>
            </div>
          </Box>
        ) : (
          <div className={TABLE_PANEL}>
            <table aria-label="Bills" className={TABLE}>
              <thead className="max-lg:hidden">
                <tr className={HEAD_ROW}>
                  <th scope="col" className={HEAD_CELL}>Name</th>
                  <th scope="col" className={`${HEAD_CELL} text-right`}>
                    Amount
                  </th>
                  <th scope="col" className={HEAD_CELL}>Due date</th>
                  <th scope="col" className={HEAD_CELL}>Repeats</th>
                  <th scope="col" className={HEAD_CELL}>Alert</th>
                  <th scope="col" className={HEAD_CELL}>Status</th>
                  <th scope="col" className={HEAD_CELL}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="max-lg:block">
                {bills.length === 0 ? (
                  <tr className="max-lg:block">
                    <td
                      colSpan={7}
                      className="py-8 text-center text-sm text-muted max-lg:block"
                    >
                      No bills recorded.
                    </td>
                  </tr>
                ) : (
                  bills.map((bill) => (
                    <tr key={bill.id} className={ROW}>
                      <td data-label="Name" className={CELL_TITLE}>
                        {bill.name}
                      </td>
                      <td data-label="Amount" className={CELL_AMOUNT}>
                        {formatPeso(bill.amount_cents)}
                        {bill.paid === 0 && (bill.cycles_due ?? 1) > 1 ? (
                          <span className="block text-xs font-semibold text-danger">
                            {`${bill.cycles_due} cycles owed, ${formatPeso(
                              bill.total_due_cents ?? bill.amount_cents * (bill.cycles_due ?? 1),
                            )}`}
                          </span>
                        ) : null}
                      </td>
                      <td data-label="Due date" className={CELL_META}>
                        <span className="lg:hidden">Due </span>
                        <span>{bill.due_date}</span>
                      </td>
                      <td data-label="Repeats" className={CELL_META}>
                        <span className="flex flex-col max-lg:flex-row max-lg:gap-1">
                          <span>
                            {bill.frequency === "weekly" ? "Weekly" : "Monthly"}
                          </span>
                          {bill.end_date ? (
                            <span className="text-xs text-muted">
                              until {bill.end_date}
                            </span>
                          ) : null}
                        </span>
                      </td>
                      <td data-label="Alert" className={CELL_META}>
                        <span className="lg:hidden">Alert </span>
                        <span>
                          {`${bill.alert_days} ${bill.alert_days === 1 ? "day" : "days"}`}
                        </span>
                      </td>
                      <td data-label="Status" className={CELL_STATUS}>
                        {bill.paid === 0 ? (
                          <Badge tone="neutral">Unpaid</Badge>
                        ) : isPaidDateMissing(bill) ? (
                          <Badge tone="warn">Paid, date missing</Badge>
                        ) : (
                          <Badge tone="ok">
                            Paid {formatShortDate(bill.paid_at ?? "", today)}
                          </Badge>
                        )}
                      </td>
                      <td data-label="Actions" className={CELL_ACTIONS}>
                        <div className="flex items-center justify-end gap-1 max-lg:justify-start">
                          {bill.paid === 0 ? (
                            <>
                              <Button
                                variant="outline"
                                ariaLabel={`Mark paid for ${bill.name}`}
                                ariaPressed={false}
                                onClick={() => {
                                  setPayError(null);
                                  setPaying({ bill, mode: "pay" });
                                }}
                              >
                                Mark paid
                              </Button>
                              <span className="flex items-center max-lg:ml-auto">
                                <Button
                                  variant="ghost"
                                  className="w-11 px-0"
                                  onClick={() => {
                                    setEditError(null);
                                    setEditingBill(bill);
                                  }}
                                  ariaLabel={`Edit ${bill.name}`}
                                >
                                  <Icon d={ICON_EDIT} />
                                </Button>
                                <Button
                                  variant="ghost"
                                  className="w-11 px-0"
                                  onClick={() => {
                                    setDeleteError(null);
                                    setDeletingBill(bill);
                                  }}
                                  ariaLabel={`Delete ${bill.name}`}
                                >
                                  <Icon d={ICON_DELETE} />
                                </Button>
                              </span>
                            </>
                          ) : (
                            <>
                              {isPaidDateMissing(bill) ? (
                                <Button
                                  variant="outline"
                                  ariaLabel={`Set paid date for ${bill.name}`}
                                  onClick={() => {
                                    setPayError(null);
                                    setPaying({ bill, mode: "date" });
                                  }}
                                >
                                  Set paid date
                                </Button>
                              ) : null}
                              <Button
                                variant="outline"
                                ariaLabel={`Mark unpaid for ${bill.name}`}
                                ariaPressed
                                onClick={() => {
                                  setUnpayError(null);
                                  setUnpayingBill(bill);
                                }}
                              >
                                Mark unpaid
                              </Button>
                            </>
                          )}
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
      {billDialogOpen ? (
        <BillDialog
          key={editingBill === null ? "add" : `edit-${editingBill.id}`}
          bill={editingBill}
          pending={
            editingBill === null
              ? addMutation.isPending
              : editMutation.isPending
          }
          error={editingBill === null ? addError : editError}
          onClose={() => {
            if (editingBill === null) setAddOpen(false);
            else setEditingBill(null);
          }}
          onSubmit={(input) => {
            if (editingBill === null) addMutation.mutate(input);
            else editMutation.mutate({ id: editingBill.id, input });
          }}
        />
      ) : null}
      {paying !== null ? (
        <PaidOnDialog
          key={`${paying.mode}-${paying.bill.id}`}
          bill={paying.bill}
          mode={paying.mode}
          pending={payMutation.isPending}
          error={payError}
          onClose={() => {
            if (!payMutation.isPending) setPaying(null);
          }}
          onSubmit={(paidOn) =>
            payMutation.mutate({ id: paying.bill.id, paidOn, mode: paying.mode })
          }
        />
      ) : null}
      {unpayingBill !== null ? (
        <ConfirmDialog
          open
          title={`Mark ${unpayingBill.name} unpaid`}
          message={unpayMessage(
            unpayingBill,
            bills.find((row) => row.source_bill_id === unpayingBill.id),
          )}
          confirmLabel="Mark unpaid"
          pending={unpayMutation.isPending}
          error={unpayError}
          onCancel={() => {
            if (!unpayMutation.isPending) setUnpayingBill(null);
          }}
          onConfirm={() => unpayMutation.mutate(unpayingBill.id)}
        />
      ) : null}
      {deletingBill !== null ? (
        <ConfirmDialog
          open
          title={`Delete ${deletingBill.name}`}
          message={`This ${formatPeso(deletingBill.amount_cents)} unpaid occurrence will be removed. A recurring bill will not create its next occurrence.`}
          confirmLabel="Delete bill"
          pending={deleteMutation.isPending}
          error={deleteError}
          onCancel={() => {
            if (!deleteMutation.isPending) setDeletingBill(null);
          }}
          onConfirm={() => deleteMutation.mutate(deletingBill.id)}
        />
      ) : null}
    </main>
  );
}
