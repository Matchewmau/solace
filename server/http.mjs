import { createHash, timingSafeEqual } from "node:crypto";

// Postgres `integer` max. Every id, cents, qty and count column is int4, so
// anything larger must be a 400, not a 500 from the database.
export const INT_MAX = 2_147_483_647;

export function isInt(value) {
  return Number.isInteger(value) && value >= -INT_MAX && value <= INT_MAX;
}

export function parseId(raw) {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  if (typeof raw === "string" && !/^\d{1,10}$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 && id <= INT_MAX ? id : null;
}

// Same rule for ids that arrive in a JSON body (numbers, not strings).
export function isId(value) {
  return Number.isInteger(value) && value > 0 && value <= INT_MAX;
}

export function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}

// Hash first so timingSafeEqual always receives equal-length buffers.
export function safeEqual(candidate, expected) {
  const a = createHash("sha256").update(String(candidate ?? "")).digest();
  const b = createHash("sha256").update(String(expected ?? "")).digest();
  return timingSafeEqual(a, b);
}

export function validateMoney(amount_cents) {
  return isInt(amount_cents) && amount_cents >= 0;
}

// Free-text limits shared by every route. Returns the trimmed string, or
// null when the value is not a string, is empty (unless allowEmpty), or is
// longer than max characters.
export const TEXT_MAX = {
  name: 80,
  label: 80,
  note: 280,
  category: 60,
  unit: 20,
  steps: 4000,
};

export function cleanText(value, max, { allowEmpty = false } = {}) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!allowEmpty && trimmed === "") return null;
  if (trimmed.length > max) return null;
  return trimmed;
}

// Shared ?paid=0|1 filter used by the bills and payables collections.
// Returns null when unset, undefined after sending its own 400, or a clause.
export function paidFilter(query, res) {
  if (query.paid === undefined) return null;
  if (query.paid !== "0" && query.paid !== "1") {
    sendError(res, 400, "paid must be 0 or 1");
    return undefined;
  }
  return { clause: "paid = ?", param: Number(query.paid) };
}
