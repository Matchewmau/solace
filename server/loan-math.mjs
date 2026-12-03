import { nextDueDate } from "./dates.mjs";

// What is owed for the current cycle. Normally the rest of the installment
// (never more than the balance). If the cycle is already covered but the due
// date could not advance (the next cycle would pass end_date), the loan is
// in its final stretch and the whole remaining balance is due. Never negative.
export const LOAN_AMOUNT_DUE_SQL =
  "CASE WHEN cycle_paid_cents >= installment_cents THEN balance_cents ELSE LEAST(installment_cents - cycle_paid_cents, balance_cents) END";

// Move the due date forward one cycle per full installment covered by
// cyclePaid, carrying any remainder. Stops at the inclusive end date.
export function advanceCycles({ dueDate, cyclePaid, installment, frequency, dueDay, endDate }) {
  let date = dueDate;
  let paid = cyclePaid;
  while (paid >= installment) {
    const next = nextDueDate(date, frequency, dueDay);
    if (endDate !== null && endDate !== undefined && next > endDate) break;
    date = next;
    paid -= installment;
  }
  return { dueDate: date, cyclePaid: paid };
}
