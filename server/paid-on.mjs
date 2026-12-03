import { isValidDateString, manilaToday, nowStamp } from "./dates.mjs";

// PAYMENT DATE RULING: money out is cash-basis by paid_at. Clients may send
// an optional paid_on (YYYY-MM-DD, Manila business day) for catch-up entries.
// Omitted or today -> stamped now. A past day -> stamped at noon that day,
// so it lands in the right month without pretending to know the exact time.
// Future days are refused: a payment cannot be recorded before it happens.
//
// Returns { stamp } or { error }.
export function resolvePaidOn(paidOn, now = new Date()) {
  if (paidOn === undefined || paidOn === null) return { stamp: nowStamp(now) };
  if (!isValidDateString(paidOn)) return { error: "paid_on must be YYYY-MM-DD" };
  const today = manilaToday(now);
  if (paidOn > today) return { error: "paid_on cannot be after today" };
  if (paidOn === today) return { stamp: nowStamp(now) };
  return { stamp: `${paidOn} 12:00:00` };
}

// Re-dating an existing payment: keep the stored stamp when paid_on names
// the same day it already has, so re-saving a row never reshuffles its time.
export function restampPaidAt(currentPaidAt, paidOn, now = new Date()) {
  if (
    typeof currentPaidAt === "string" &&
    typeof paidOn === "string" &&
    currentPaidAt.slice(0, 10) === paidOn
  ) {
    return { stamp: currentPaidAt };
  }
  return resolvePaidOn(paidOn, now);
}
