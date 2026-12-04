import { nextDueDate } from "./dates.mjs";

// MISSED CYCLES RULING: a recurring bill only spawns its next occurrence
// when the current one is paid, and a loan only moves to its next cycle on
// payment. So a bill left unpaid since September still has ONE unpaid row
// on December 4, though three cycles (Sep 5, Oct 5, Nov 5) have come due.
//
// We COUNT the missed cycles at read time instead of generating the missing
// rows: reads stay side-effect free (no cron, no writes on GET on a
// serverless deploy), loans get the same treatment though they have no
// occurrence rows, and paying works as it always has (paying the oldest
// cycle spawns the next, which is still overdue, so the count drops by one).
//
// cyclesDue counts the series' due dates from `dueDate` up to and including
// `today`, stepping like the series really does (monthly re-anchors on
// dueDay, weekly steps 7 days) and stopping at the inclusive end date. A
// cycle that is not yet due still counts as 1: one installment is owed.
const MAX_CYCLES = 1000;

export function cyclesDue({ dueDate, frequency, dueDay, endDate, today }) {
  if (dueDate >= today) return 1;
  let count = 0;
  let date = dueDate;
  while (date <= today && count < MAX_CYCLES) {
    count += 1;
    const next = nextDueDate(date, frequency, dueDay);
    if (endDate !== null && endDate !== undefined && next > endDate) break;
    date = next;
  }
  return Math.max(1, count);
}

// An unpaid bill row: every missed cycle costs the same amount.
export function billDue(bill, today) {
  const cycles = cyclesDue({
    dueDate: bill.due_date,
    frequency: bill.frequency,
    dueDay: bill.due_day,
    endDate: bill.end_date,
    today,
  });
  return { cycles_due: cycles, total_due_cents: bill.amount_cents * cycles };
}

// An outstanding loan: what is left of the current cycle plus one full
// installment per later missed cycle, never more than the balance.
export function loanDue(loan, today) {
  const cycles = cyclesDue({
    dueDate: loan.due_date,
    frequency: loan.frequency,
    dueDay: loan.due_day,
    endDate: loan.end_date,
    today,
  });
  const total = Math.min(
    loan.balance_cents,
    loan.amount_due_cents + (cycles - 1) * loan.installment_cents,
  );
  return { cycles_due: cycles, total_due_cents: total };
}
