/**
 * Same-origin month summary for the /finance page. Sends the session
 * cookie; a 401 clears the session so the route guard lands on /login.
 */
import { authFetch } from "../lib/auth";
import { ApiError } from "../lib/http";

async function requestJson<T>(url: string): Promise<T> {
  const res = await authFetch(url);
  if (!res.ok) {
    let message = `Request failed: ${res.status} ${url}`;
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body?.error === "string" && body.error !== "") message = body.error;
    } catch {
      // Keep the default status message when the body is not JSON.
    }
    throw new ApiError(message, res.status);
  }
  return (await res.json()) as T;
}

/** Money in for a month: collected (paid) sales only, plus what is still owed. */
export interface FinanceMoneyIn {
  cash_cents: number;
  gcash_cents: number;
  total_cents: number;
  count: number;
  uncollected_cents: number;
  uncollected_count: number;
}

export interface FinanceMoneyOutByKind {
  expenses_cents: number;
  bills_cents: number;
  payables_cents: number;
  loans_cents: number;
  salaries_cents: number;
}

export interface UncollectedSale {
  id: number;
  created_at: string;
  total_cents: number;
  payment: "cash" | "gcash";
  daily_seq: number;
}

export interface MissingPaidDate {
  kind: "bill" | "payable";
  id: number;
  label: string;
  amount_cents: number;
  due_date: string;
}

import type { OwnerEntry } from "./finance";

/** Owner top-ups and withdrawals: never money in, money out or net. */
export interface FinanceOwnerMoney {
  top_ups_cents: number;
  withdrawals_cents: number;
  /** top_ups_cents - withdrawals_cents. */
  net_cents: number;
  count: number;
  entries: OwnerEntry[];
}

export interface FinanceMonth {
  month: string;
  date: string;
  /** True while `month` contains today. */
  running: boolean;
  /** Days of the month that have happened (0 for a future month). */
  elapsed_days: number;
  /** Earliest month with any counted money, for the month picker. */
  first_month: string | null;
  money_in: FinanceMoneyIn;
  money_out: { total_cents: number; by_kind: FinanceMoneyOutByKind };
  net_cents: number;
  /** Owner money for the month; optional for older servers. */
  owner?: FinanceOwnerMoney;
  /** Previous month; cut at the same day while `month` is running. */
  compare: {
    month: string;
    through: string;
    money_in_cents: number;
    money_out_cents: number;
    net_cents: number;
  };
  expenses_by_category: { category: string; count: number; total_cents: number }[];
  by_day: { date: string; in_cents: number; out_cents: number }[];
  uncollected: UncollectedSale[];
  missing_paid_date: MissingPaidDate[];
  ytd_sales_cents: number;
}

export function fetchFinanceMonth(month?: string): Promise<FinanceMonth> {
  const qs = month ? `?month=${encodeURIComponent(month)}` : "";
  return requestJson<FinanceMonth>(`/api/finance/month${qs}`);
}
