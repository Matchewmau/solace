/**
 * Same-origin sales API for POS checkout.
 * POST payload: {payment, items, paid, client_key?}. paid rides along as
 * 0|1 (settlement, not method); client_key makes a retried Done idempotent.
 * Relative URLs only — no CDN, no runtime fetches outside /api.
 * Every call sends the session cookie and a 401 clears the session so the
 * route guard lands on /login. Non-2xx answers reject with ApiError (HTTP
 * status attached); dropped connections and timeouts reject with
 * NetworkError (lib/http.ts).
 */
import { authFetch } from "../lib/auth";
import { apiErrorFrom } from "../lib/http";

export type PaymentMethod = "cash" | "gcash";

export interface SaleItemPayload {
  menu_item_id: number;
  qty: number;
  /** Chosen variant text, null/omitted when the item has no choices. */
  variant?: string | null;
}

export interface SaleItem {
  id: number;
  menu_item_id: number;
  /** Menu item name joined by GET /api/sales/:id; null if the item vanished. */
  menu_item_name?: string | null;
  qty: number;
  unit_price_cents: number;
  variant: string | null;
}

export interface Sale {
  id: number;
  daily_seq: number;
  total_cents: number;
  payment: PaymentMethod;
  voided: number;
  paid: number;
  /** Cash handed over and change given; null for GCash and pre-change rows. */
  received_cents?: number | null;
  change_cents?: number | null;
  created_at: string;
  /** When the money came in (Manila wall time); null while unpaid. */
  paid_at?: string | null;
  items: SaleItem[];
}

/**
 * Row shape from GET /api/sales (no items — the list endpoint returns
 * sale headers only; GET /api/sales/:id returns the full Sale with items).
 */
export interface SaleRow {
  id: number;
  daily_seq: number;
  total_cents: number;
  payment: PaymentMethod;
  voided: number;
  paid: number;
  /** Cash handed over and change given; null for GCash and pre-change rows. */
  received_cents?: number | null;
  change_cents?: number | null;
  created_at: string;
  /** When the money came in (Manila wall time); null while unpaid. */
  paid_at?: string | null;
}

export interface SaleSummary {
  date: string;
  cash_total_cents: number;
  gcash_total_cents: number;
  sale_count: number;
  voided_count: number;
  /** Next Order # for the Manila business date (last allocated + 1). */
  next_order_number: number;
}

/** Today's Manila business date, matching the server's day-boundary rule. */
export { manilaToday } from "../lib/dates";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await authFetch(url, init);
  if (!res.ok) throw await apiErrorFrom(res, url);
  return (await res.json()) as T;
}

/** Today's sales via the server's since/until stamp filters. */
export function fetchSalesForDate(date: string): Promise<SaleRow[]> {
  const query = `since=${encodeURIComponent(date)}&until=${encodeURIComponent(date)}`;
  return requestJson<SaleRow[]>(`/api/sales?${query}`);
}

/** Rows per History page (server caps `limit` at 500). */
export const HISTORY_PAGE_LIMIT = 200;

/** Sales strictly before `date` (History panel) via the server's `until`
 * stamp filter. The midnight stamp excludes the whole business date (shop
 * hours never touch midnight, so `<= date 00:00:00` is exactly "before
 * date"). Paged: with `limit` the server returns the newest rows first (id
 * DESC), at most `limit` of them, and only ids below `beforeId` when given —
 * pass the smallest id of the previous page to load older sales. */
export function fetchPastSales(
  date: string,
  options: { limit?: number; beforeId?: number } = {},
): Promise<SaleRow[]> {
  const params = new URLSearchParams();
  params.set("until", `${date} 00:00:00`);
  params.set("limit", String(options.limit ?? HISTORY_PAGE_LIMIT));
  if (options.beforeId !== undefined) {
    params.set("before_id", String(options.beforeId));
  }
  return requestJson<SaleRow[]>(`/api/sales?${params.toString()}`);
}

export function fetchSummary(date: string): Promise<SaleSummary> {
  return requestJson<SaleSummary>(
    `/api/sales/summary?date=${encodeURIComponent(date)}`,
  );
}

/** Full sale with lines (for reopening an orphaned sale onto a tab). */
export function fetchSale(id: number): Promise<Sale> {
  return requestJson<Sale>(`/api/sales/${id}`);
}

export function patchSaleVoid(id: number, voided: 0 | 1): Promise<Sale> {
  return requestJson<Sale>(`/api/sales/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ voided }),
  });
}

/**
 * Hard-delete an unpaid sale (and its lines). The server refuses paid sales,
 * which are financially settled, with 400. Resolves on 204 No Content.
 */
export async function deleteSale(id: number): Promise<void> {
  const res = await authFetch(`/api/sales/${id}`, { method: "DELETE" });
  if (res.ok) return;
  throw await apiErrorFrom(res, `/api/sales/${id}`);
}

/**
 * Settle or un-settle a sale. `receivedCents` (cash handed over) is only
 * sent when provided — the server rejects it unless the effective paid is 1.
 */
export function patchSalePaid(
  id: number,
  paid: 0 | 1,
  receivedCents?: number,
  paidOn?: string,
): Promise<Sale> {
  const body: { paid: 0 | 1; received_cents?: number; paid_on?: string } = { paid };
  if (receivedCents !== undefined) body.received_cents = receivedCents;
  // Day the money came in (YYYY-MM-DD); omitted means now.
  if (paidOn !== undefined) body.paid_on = paidOn;
  return requestJson<Sale>(`/api/sales/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Replace a sale's lines (finalized-but-unpaid edits). The server
 * re-prices from active menu items and returns the updated Sale. `payment`
 * rides along on Done so an unpaid edit can switch methods; paid sales
 * reject a change server-side. */
export function putSaleItems(
  id: number,
  items: SaleItemPayload[],
  payment?: PaymentMethod,
): Promise<Sale> {
  const body: { items: SaleItemPayload[]; payment?: PaymentMethod } = { items };
  if (payment !== undefined) body.payment = payment;
  return requestJson<Sale>(`/api/sales/${id}/items`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Idempotency key shape accepted by POST /api/sales (`client_key`). */
const CLIENT_KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidClientKey(value: unknown): value is string {
  return typeof value === "string" && CLIENT_KEY_PATTERN.test(value);
}

/**
 * POST a new sale. `clientKey` (the order's stable idempotency key) rides
 * along as `client_key`: a repeat POST with the same key — a Retry after a
 * dropped connection whose first attempt actually landed — returns the
 * ORIGINAL sale (HTTP 200) instead of creating a duplicate (201).
 * `replayed` reports which one happened.
 */
export async function postSaleWithStatus(
  payment: PaymentMethod,
  items: SaleItemPayload[],
  paid: 0 | 1 = 0,
  clientKey?: string,
): Promise<{ sale: Sale; replayed: boolean }> {
  const body: {
    payment: PaymentMethod;
    items: SaleItemPayload[];
    paid: 0 | 1;
    client_key?: string;
  } = { payment, items, paid };
  if (isValidClientKey(clientKey)) body.client_key = clientKey;
  const res = await authFetch("/api/sales", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await apiErrorFrom(res, "/api/sales");
  const sale = (await res.json()) as Sale;
  return { sale, replayed: res.status === 200 && body.client_key !== undefined };
}

export async function postSale(
  payment: PaymentMethod,
  items: SaleItemPayload[],
  paid: 0 | 1 = 0,
  clientKey?: string,
): Promise<Sale> {
  return (await postSaleWithStatus(payment, items, paid, clientKey)).sale;
}
