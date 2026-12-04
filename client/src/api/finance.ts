/**
 * Same-origin finance API fetchers for the /finance page.
 * Relative URLs only — no CDN, no runtime fetches outside /api.
 * Every call sends the session cookie and a 401 clears the session so the
 * route guard lands on /login.
 */
import { authFetch } from "../lib/auth";
import { ApiError } from "../lib/http";

export interface Bill {
  id: number;
  name: string;
  amount_cents: number;
  /** Due date (YYYY-MM-DD); the schedule source of truth. */
  due_date: string;
  /** @deprecated Compatibility mirror of the day-of-month in due_date. */
  due_day: number;
  frequency: "weekly" | "monthly";
  /** Inclusive last date the series may recur on; null means no end. */
  end_date: string | null;
  /** Days before the due date to surface the bill in due alerts. */
  alert_days: number;
  series_id: number;
  /** Bill that spawned this occurrence; null for the series head. */
  source_bill_id: number | null;
  paid: number;
  /**
   * Manila wall-time stamp of the payment day; null while unpaid. A paid
   * bill with a null stamp counts in no month ("Paid, date missing").
   */
  paid_at?: string | null;
  /**
   * Cycles that have come due on this unpaid occurrence (1 when not yet
   * overdue, more when cycles were missed; 0 once paid). List endpoint only.
   */
  cycles_due?: number;
  /** amount_cents x cycles_due: what is really owed now (0 once paid). */
  total_due_cents?: number;
}

export interface Expense {
  id: number;
  date: string;
  category: string;
  amount_cents: number;
  note: string;
}

export interface Salary {
  id: number;
  name: string;
  amount_cents: number;
  note: string;
  /**
   * Manila wall-time stamp of the payout day. Stamped now by the server, or
   * noon of an earlier `paid_on` day for catch-up entries.
   */
  paid_at: string;
}

export interface Payable {
  id: number;
  label: string;
  amount_cents: number;
  due_date: string;
  paid: number;
  /**
   * Manila wall-time stamp of the payment day; null while unpaid. A paid
   * payable with a null stamp counts in no month ("Paid, date missing").
   */
  paid_at?: string | null;
}

export interface Loan {
  id: number;
  lender: string;
  principal_cents: number;
  balance_cents: number;
  installment_cents: number;
  /** Due date (YYYY-MM-DD); the schedule source of truth. */
  due_date: string;
  /** @deprecated Compatibility mirror of the day-of-month in due_date. */
  due_day: number;
  frequency: "weekly" | "monthly";
  /** Inclusive last date the series may recur on; null means no end. */
  end_date: string | null;
  /** Days before the due date to surface the loan in due alerts. */
  alert_days: number;
  /** Number of payment rows recorded against the loan. */
  payment_count: number;
  /** Paid so far toward the current cycle's installment. */
  cycle_paid_cents?: number;
  /**
   * Still owed this cycle (server LOAN_AMOUNT_DUE_SQL): the rest of the
   * installment, never more than the balance.
   */
  amount_due_cents?: number;
  /** Cycles that have come due (more than 1 when installments were missed). */
  cycles_due?: number;
  /**
   * amount_due_cents plus one installment per later missed cycle, capped at
   * the balance (0 once settled). List endpoint only.
   */
  total_due_cents?: number;
}

export interface BillInput {
  name: string;
  amount_cents: number;
  due_date: string;
  frequency: "weekly" | "monthly";
  /** Inclusive last date; null means no end (clears an existing end). */
  end_date?: string | null;
  alert_days: number;
}

export interface ExpenseInput {
  date: string;
  category: string;
  amount_cents: number;
  note?: string;
}

export interface PayableInput {
  label: string;
  amount_cents: number;
  due_date: string;
}

export interface LoanInput {
  lender: string;
  principal_cents: number;
  /** Optional on create: the server starts a fresh loan at its principal. */
  balance_cents?: number;
  installment_cents: number;
  due_date: string;
  frequency: "weekly" | "monthly";
  /** Inclusive last date; null means no end (clears an existing end). */
  end_date?: string | null;
  alert_days: number;
}

export interface LoanPayment {
  id: number;
  loan_id: number;
  amount_cents: number;
  paid_at: string;
}

/** Today's Manila business date, matching the server's overdue ruling. */
export { manilaToday } from "../lib/dates";
import { manilaToday } from "../lib/dates";

/**
 * OVERDUE badge rule, mirrors GET /api/payables?overdue=1:
 * unpaid AND due_date < today (Manila).
 */
export function isOverdue(
  payable: Pick<Payable, "due_date" | "paid">,
  today: string = manilaToday(),
): boolean {
  return payable.paid === 0 && payable.due_date < today;
}

const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * Short day label from a YYYY-MM-DD date or a "YYYY-MM-DD HH:MM:SS" stamp:
 * "Dec 4", or "Dec 4, 2025" outside the current year. Pure string math, so
 * no time zone can shift the day.
 */
export function formatShortDate(
  dateOrStamp: string,
  today: string = manilaToday(),
): string {
  const year = dateOrStamp.slice(0, 4);
  const month = MONTHS_SHORT[Number(dateOrStamp.slice(5, 7)) - 1] ?? "";
  const day = Number(dateOrStamp.slice(8, 10));
  const label = `${month} ${day}`;
  return year === today.slice(0, 4) ? label : `${label}, ${year}`;
}

/** Month a payment counts in: "November", or "November 2025" outside this year. */
export function formatMonth(
  dateOrStamp: string,
  today: string = manilaToday(),
): string {
  const year = dateOrStamp.slice(0, 4);
  const month = MONTHS_LONG[Number(dateOrStamp.slice(5, 7)) - 1] ?? "";
  return year === today.slice(0, 4) ? month : `${month} ${year}`;
}

/** A settled row whose payment day was never recorded counts in no month. */
export function isPaidDateMissing(
  row: Pick<Payable, "paid" | "paid_at">,
): boolean {
  return row.paid === 1 && (row.paid_at === null || row.paid_at === undefined);
}

async function errorMessage(res: Response, url: string): Promise<string> {
  let message = `Request failed: ${res.status} ${url}`;
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === "string" && body.error !== "") {
      message = body.error;
    }
  } catch {
    // Keep the default status message when the body is not JSON.
  }
  return message;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await authFetch(url, init);
  if (!res.ok) {
    throw new ApiError(await errorMessage(res, url), res.status);
  }
  return (await res.json()) as T;
}

async function deleteJson(url: string): Promise<void> {
  const res = await authFetch(url, { method: "DELETE" });
  if (!res.ok) {
    throw new ApiError(await errorMessage(res, url), res.status);
  }
}

function postJson<T>(url: string, body: unknown): Promise<T> {
  return requestJson<T>(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function patchJson<T>(url: string, body: unknown): Promise<T> {
  return requestJson<T>(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function fetchBills(): Promise<Bill[]> {
  return requestJson<Bill[]>("/api/bills");
}

/**
 * Mark a bill paid (optionally on an earlier `paidOn` day, YYYY-MM-DD) or
 * unpaid. Paying a recurring bill creates its next occurrence once.
 */
export function patchBillPaid(
  id: number,
  paid: 0 | 1,
  paidOn?: string,
): Promise<Bill> {
  return patchJson<Bill>(
    `/api/bills/${id}`,
    paid === 1 && paidOn !== undefined ? { paid, paid_on: paidOn } : { paid },
  );
}

/** Set the payment day of an already-paid bill; never spawns a new cycle. */
export function patchBillPaidOn(id: number, paidOn: string): Promise<Bill> {
  return patchJson<Bill>(`/api/bills/${id}`, { paid_on: paidOn });
}

export function postBill(input: BillInput): Promise<Bill> {
  return postJson<Bill>("/api/bills", input);
}

export function patchBill(
  id: number,
  input: Partial<BillInput>,
): Promise<Bill> {
  return patchJson<Bill>(`/api/bills/${id}`, input);
}

export function deleteBill(id: number): Promise<void> {
  return deleteJson(`/api/bills/${id}`);
}

export function fetchExpenses(): Promise<Expense[]> {
  return requestJson<Expense[]>("/api/expenses");
}

export function postExpense(input: ExpenseInput): Promise<Expense> {
  return postJson<Expense>("/api/expenses", input);
}

export function patchExpense(
  id: number,
  input: Partial<ExpenseInput>,
): Promise<Expense> {
  return patchJson<Expense>(`/api/expenses/${id}`, input);
}

export function deleteExpense(id: number): Promise<void> {
  return deleteJson(`/api/expenses/${id}`);
}

export function fetchSalaries(): Promise<Salary[]> {
  return requestJson<Salary[]>("/api/salaries");
}

export function postSalary(input: {
  name: string;
  amount_cents: number;
  note?: string;
  /** Payout day (YYYY-MM-DD, not after today); omitted means now. */
  paid_on?: string;
}): Promise<Salary> {
  return postJson<Salary>("/api/salaries", input);
}

export function fetchPayables(): Promise<Payable[]> {
  return requestJson<Payable[]>("/api/payables");
}

/** Mark a payable paid (optionally on an earlier `paidOn` day) or unpaid. */
export function patchPayablePaid(
  id: number,
  paid: 0 | 1,
  paidOn?: string,
): Promise<Payable> {
  return patchJson<Payable>(
    `/api/payables/${id}`,
    paid === 1 && paidOn !== undefined ? { paid, paid_on: paidOn } : { paid },
  );
}

/** Set the payment day of an already-paid payable. */
export function patchPayablePaidOn(
  id: number,
  paidOn: string,
): Promise<Payable> {
  return patchJson<Payable>(`/api/payables/${id}`, { paid_on: paidOn });
}

export function postPayable(input: PayableInput): Promise<Payable> {
  return postJson<Payable>("/api/payables", input);
}

export function patchPayable(
  id: number,
  input: Partial<PayableInput>,
): Promise<Payable> {
  return patchJson<Payable>(`/api/payables/${id}`, input);
}

export function deletePayable(id: number): Promise<void> {
  return deleteJson(`/api/payables/${id}`);
}

export function fetchLoans(outstandingOnly = false): Promise<Loan[]> {
  return requestJson<Loan[]>(
    outstandingOnly ? "/api/loans?outstanding=1" : "/api/loans",
  );
}

export function fetchLoanPayments(loanId: number): Promise<LoanPayment[]> {
  return requestJson<LoanPayment[]>(`/api/loans/${loanId}/payments`);
}

export function postLoanPayment(
  loanId: number,
  amount_cents: number,
  paidOn?: string,
): Promise<{ payment: LoanPayment; balance_cents: number; due_date: string }> {
  return postJson<{
    payment: LoanPayment;
    balance_cents: number;
    due_date: string;
  }>(
    `/api/loans/${loanId}/payments`,
    paidOn === undefined ? { amount_cents } : { amount_cents, paid_on: paidOn },
  );
}

/**
 * Reverse (delete) a mistyped loan payment. The server restores the loan's
 * balance, cycle progress and due date in one transaction and returns it.
 */
export function reverseLoanPayment(loanId: number, paymentId: number): Promise<Loan> {
  return requestJson<Loan>(`/api/loans/${loanId}/payments/${paymentId}`, {
    method: "DELETE",
  });
}

export function postLoan(input: LoanInput): Promise<Loan> {
  return postJson<Loan>("/api/loans", input);
}

export function patchLoan(
  id: number,
  input: Partial<LoanInput>,
): Promise<Loan> {
  return patchJson<Loan>(`/api/loans/${id}`, input);
}

export function deleteLoan(id: number): Promise<void> {
  return deleteJson(`/api/loans/${id}`);
}

/** Owner money: cash put into (top_up) or taken out of (withdrawal) the business. */
export type OwnerEntryKind = "top_up" | "withdrawal";

export interface OwnerEntry {
  id: number;
  kind: OwnerEntryKind;
  amount_cents: number;
  /** Manila business day (YYYY-MM-DD). */
  date: string;
  note: string;
}

export interface OwnerEntryInput {
  kind: OwnerEntryKind;
  amount_cents: number;
  date: string;
  note?: string;
}

export function postOwnerEntry(input: OwnerEntryInput): Promise<OwnerEntry> {
  return postJson<OwnerEntry>("/api/owner-entries", input);
}

export function deleteOwnerEntry(id: number): Promise<void> {
  return deleteJson(`/api/owner-entries/${id}`);
}
