import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  deletePayable,
  fetchPayables,
  isOverdue,
  patchPayable,
  patchPayablePaid,
  postPayable,
  type Payable,
  type PayableInput,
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
import { Dialog } from "../components/Dialog";
import { Field } from "../components/Field";
import { Badge, Box, Button, PageFrame, PageHeader } from "../components/ui";

function LoadingSkeleton() {
  return (
    <div
      className="flex flex-col gap-2"
      aria-busy="true"
      aria-label="Loading payables"
    >
      {[0, 1, 2].map((row) => (
        <div key={row} className="h-16 rounded-box bg-ink/[0.05]" />
      ))}
    </div>
  );
}

/*
 * Ledger table. From `md` up it is a plain table in a white panel; below
 * `md` each row becomes a compact card: label and amount on the first line,
 * due date and status under it, actions last. The row's ::after is the
 * zero-height line break between the first line and the details.
 */
const TABLE = "w-full border-collapse text-left text-sm max-md:block";
const ROW = `${BODY_ROW} max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-1 max-md:py-3 max-md:after:order-2 max-md:after:basis-full max-md:after:content-['']`;
const CELL = `${BODY_CELL} max-md:p-0`;
const CELL_TITLE = `${CELL} font-semibold max-md:order-1 max-md:min-w-0 max-md:flex-1`;
const CELL_AMOUNT = `${CELL} figure text-right text-base max-md:order-1`;
const CELL_META = `${CELL} max-md:order-3 max-md:text-xs max-md:text-muted`;
const CELL_STATUS = `${CELL} max-md:order-3 max-md:ml-auto`;
const CELL_ACTIONS = `${CELL} max-md:order-4 max-md:basis-full max-md:pt-1`;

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

/** Overdue wins over paid-unpaid: danger, then ok, then neutral. */
function payableBadge(payable: Payable) {
  if (isOverdue(payable)) return <Badge tone="danger">Overdue</Badge>;
  if (payable.paid === 1) return <Badge tone="ok">Paid</Badge>;
  return <Badge tone="neutral">Unpaid</Badge>;
}

/**
 * One dialog for both add and edit. Fields prefill from `payable` when
 * editing; `null` means a new payable. Server errors stay in the dialog.
 */
function PayableDialog({
  payable,
  pending,
  error,
  onClose,
  onSubmit,
}: {
  payable: Payable | null;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (input: PayableInput) => void;
}) {
  const [label, setLabel] = useState(payable?.label ?? "");
  const [amount, setAmount] = useState(
    payable === null ? "" : String(payable.amount_cents / 100),
  );
  const [dueDate, setDueDate] = useState(payable?.due_date ?? "");

  return (
    <Dialog
      open
      onClose={onClose}
      title={payable === null ? "Add payable" : `Edit ${payable.label}`}
    >
      <form
        aria-label={payable === null ? "Add payable form" : "Edit payable form"}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmedLabel = label.trim();
          const amount_cents = Math.round(Number(amount) * 100);
          if (trimmedLabel === "" || dueDate === "") return;
          if (!Number.isInteger(amount_cents) || amount_cents < 0) return;
          onSubmit({
            label: trimmedLabel,
            amount_cents,
            due_date: dueDate,
          });
        }}
      >
        <Field label="Payable label">
          <input
            name="label"
            type="text"
            required
            value={label}
            onChange={(event) => setLabel(event.target.value)}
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
            aria-label="Payable amount in pesos"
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
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={pending}>
            {payable === null ? "Add payable" : "Save changes"}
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
 * Focused payables route (/finance/payables). The supplier ledger moves out
 * of the long FinancePage into a drill-in page. The Overdue badge uses the
 * shared isOverdue ruling (unpaid + past due) and takes precedence over
 * Paid/Unpaid. Lazy route chunk — motion allowed.
 */
export default function FinancePayablesPage() {
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [editingPayable, setEditingPayable] = useState<Payable | null>(null);
  const [deletingPayable, setDeletingPayable] = useState<Payable | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const payablesQuery = useQuery({
    queryKey: ["payables"],
    queryFn: fetchPayables,
  });

  function invalidateFinanceQueries() {
    for (const key of ["payables", "dashboard", "due-alerts"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }

  const toggleMutation = useMutation({
    mutationFn: ({ id, next }: { id: number; next: 0 | 1 }) =>
      patchPayablePaid(id, next),
    onSuccess: () => {
      setActionError(null);
      invalidateFinanceQueries();
    },
    onError: (error) => {
      setActionError(
        error instanceof Error
          ? error.message
          : "Could not update that payable.",
      );
    },
  });

  const addMutation = useMutation({
    mutationFn: (input: PayableInput) => postPayable(input),
    onSuccess: () => {
      setAddError(null);
      setAddOpen(false);
      invalidateFinanceQueries();
    },
    onError: (error) => {
      setAddError(
        error instanceof Error ? error.message : "Could not add that payable.",
      );
    },
  });

  const editMutation = useMutation({
    mutationFn: ({ id, input }: { id: number; input: PayableInput }) =>
      patchPayable(id, input),
    onSuccess: () => {
      setEditError(null);
      setEditingPayable(null);
      invalidateFinanceQueries();
    },
    onError: (error) => {
      setEditError(
        error instanceof Error
          ? error.message
          : "Could not update that payable.",
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deletePayable(id),
    onSuccess: () => {
      setDeleteError(null);
      setDeletingPayable(null);
      invalidateFinanceQueries();
    },
    onError: (error) => {
      setDeleteError(
        error instanceof Error
          ? error.message
          : "Could not delete that payable.",
      );
    },
  });

  const payables = payablesQuery.data ?? [];
  const payableDialogOpen = addOpen || editingPayable !== null;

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
            title="Payables"
            description="Suppliers to settle, with overdue first."
            actions={
              <Button
                variant="primary"
                onClick={() => {
                  setAddError(null);
                  setAddOpen(true);
                }}
              >
                <Icon d={ICON_PLUS} />
                Add payable
              </Button>
            }
          />
        </Reveal>
        {actionError ? (
          <p
            role="alert"
            className="rounded-box bg-danger-tint px-4 py-3 text-sm text-danger"
          >
            {actionError}
          </p>
        ) : null}
        {payablesQuery.isLoading ? (
          <LoadingSkeleton />
        ) : payablesQuery.isError ? (
          <Box>
            <div className="flex flex-col items-start gap-3">
              <p role="alert" className="text-base font-semibold">
                Could not load payables.
              </p>
              <Button
                variant="outline"
                onClick={() => void payablesQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          </Box>
        ) : (
          <div className={TABLE_PANEL}>
            <table aria-label="Payables" className={TABLE}>
              <thead className="max-md:hidden">
                <tr className={HEAD_ROW}>
                  <th scope="col" className={HEAD_CELL}>Label</th>
                  <th scope="col" className={`${HEAD_CELL} text-right`}>
                    Amount
                  </th>
                  <th scope="col" className={HEAD_CELL}>Due date</th>
                  <th scope="col" className={HEAD_CELL}>Status</th>
                  <th scope="col" className={HEAD_CELL}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="max-md:block">
                {payables.length === 0 ? (
                  <tr className="max-md:block">
                    <td
                      colSpan={5}
                      className="py-8 text-center text-sm text-muted max-md:block"
                    >
                      Nothing to pay right now.
                    </td>
                  </tr>
                ) : (
                  payables.map((payable) => (
                    <tr key={payable.id} className={ROW}>
                      <td data-label="Label" className={CELL_TITLE}>
                        {payable.label}
                      </td>
                      <td data-label="Amount" className={CELL_AMOUNT}>
                        {formatPeso(payable.amount_cents)}
                      </td>
                      <td data-label="Due date" className={CELL_META}>
                        <span className="md:hidden">Due </span>
                        <span>{payable.due_date}</span>
                      </td>
                      <td data-label="Status" className={CELL_STATUS}>
                        {payableBadge(payable)}
                      </td>
                      <td data-label="Actions" className={CELL_ACTIONS}>
                        <div className="flex items-center justify-end gap-1 max-md:justify-start">
                          {payable.paid === 0 ? (
                            <>
                              <Button
                                variant="outline"
                                disabled={toggleMutation.isPending}
                                ariaLabel={`Mark paid for ${payable.label}`}
                                ariaPressed={false}
                                onClick={() =>
                                  toggleMutation.mutate({
                                    id: payable.id,
                                    next: 1,
                                  })
                                }
                              >
                                Mark paid
                              </Button>
                              <span className="flex items-center max-md:ml-auto">
                                <Button
                                  variant="ghost"
                                  className="w-11 px-0"
                                  ariaLabel={`Edit ${payable.label}`}
                                  onClick={() => {
                                    setEditError(null);
                                    setEditingPayable(payable);
                                  }}
                                >
                                  <Icon d={ICON_EDIT} />
                                </Button>
                                <Button
                                  variant="ghost"
                                  className="w-11 px-0"
                                  ariaLabel={`Delete ${payable.label}`}
                                  onClick={() => {
                                    setDeleteError(null);
                                    setDeletingPayable(payable);
                                  }}
                                >
                                  <Icon d={ICON_DELETE} />
                                </Button>
                              </span>
                            </>
                          ) : (
                            <Button
                              variant="outline"
                              disabled={toggleMutation.isPending}
                              ariaLabel={`Mark unpaid for ${payable.label}`}
                              ariaPressed
                              onClick={() =>
                                toggleMutation.mutate({ id: payable.id, next: 0 })
                              }
                            >
                              Mark unpaid
                            </Button>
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
      {payableDialogOpen ? (
        <PayableDialog
          key={editingPayable === null ? "add" : `edit-${editingPayable.id}`}
          payable={editingPayable}
          pending={
            editingPayable === null
              ? addMutation.isPending
              : editMutation.isPending
          }
          error={editingPayable === null ? addError : editError}
          onClose={() => {
            if (editingPayable === null) setAddOpen(false);
            else setEditingPayable(null);
          }}
          onSubmit={(input) => {
            if (editingPayable === null) addMutation.mutate(input);
            else editMutation.mutate({ id: editingPayable.id, input });
          }}
        />
      ) : null}
      {deletingPayable !== null ? (
        <ConfirmDialog
          open
          title={`Delete ${deletingPayable.label}`}
          message={`Delete the ${deletingPayable.label} payable of ${formatPeso(
            deletingPayable.amount_cents,
          )}?`}
          confirmLabel="Delete payable"
          pending={deleteMutation.isPending}
          error={deleteError}
          onCancel={() => {
            if (!deleteMutation.isPending) setDeletingPayable(null);
          }}
          onConfirm={() => deleteMutation.mutate(deletingPayable.id)}
        />
      ) : null}
    </main>
  );
}
