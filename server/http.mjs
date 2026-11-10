import { createHash, timingSafeEqual } from "node:crypto";

export function isInt(value) {
  return Number.isInteger(value);
}

export function parseId(raw) {
  const id = Number(raw);
  return isInt(id) && id > 0 ? id : null;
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
