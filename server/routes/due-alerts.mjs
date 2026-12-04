import { LOAN_AMOUNT_DUE_SQL } from "../loan-math.mjs";
import { billDue, loanDue } from "../overdue.mjs";
import { isValidDateString, manilaToday } from "../dates.mjs";
import { sendError } from "../http.mjs";

export function registerDueAlertsRoutes(app, { db }) {
  // --- due alerts (read-only collector for the global bar) ---
  // Windows are per-item for bills and loans; payables use a fixed 3-day
  // window. Overdue items are included regardless of lead time, and the key
  // carries due_date so each recurring cycle re-alerts after dismissal.
  async function collectDueAlerts(db, date) {
    const todayMs = Date.parse(`${date}T00:00:00Z`);
    const daysUntil = (dueDate) =>
      Math.round((Date.parse(`${dueDate}T00:00:00Z`) - todayMs) / 86400000);
    const alerts = [];

    for (const bill of await db.all(
      "SELECT id, name, amount_cents, due_date, due_day, frequency, end_date, alert_days FROM bills WHERE paid = 0",
    )) {
      const days_until = daysUntil(bill.due_date);
      if (days_until <= bill.alert_days || days_until < 0) {
        const due = billDue(bill, date);
        alerts.push({
          key: `bill:${bill.id}:${bill.due_date}`,
          kind: "bill",
          id: bill.id,
          label: bill.name,
          // Every cycle that has come due (missed cycles, overdue.mjs).
          amount_cents: due.total_due_cents,
          cycles: due.cycles_due,
          installment_cents: bill.amount_cents,
          due_date: bill.due_date,
          days_until,
          overdue: days_until < 0,
          alert_days: bill.alert_days,
        });
      }
    }

    for (const loan of await db.all(
      `SELECT id, lender, ${LOAN_AMOUNT_DUE_SQL} AS amount_due_cents, balance_cents, installment_cents, due_date, due_day, frequency, end_date, alert_days FROM loans WHERE balance_cents > 0`,
    )) {
      const days_until = daysUntil(loan.due_date);
      if (days_until <= loan.alert_days || days_until < 0) {
        const due = loanDue(loan, date);
        alerts.push({
          key: `loan:${loan.id}:${loan.due_date}`,
          kind: "loan",
          id: loan.id,
          label: loan.lender,
          // Rest of this cycle plus each later missed installment (net of
          // partial payments, capped at balance).
          amount_cents: due.total_due_cents,
          cycles: due.cycles_due,
          installment_cents: loan.installment_cents,
          due_date: loan.due_date,
          days_until,
          overdue: days_until < 0,
          alert_days: loan.alert_days,
        });
      }
    }

    for (const payable of await db.all(
      "SELECT id, label, amount_cents, due_date FROM payables WHERE paid = 0",
    )) {
      const days_until = daysUntil(payable.due_date);
      if (days_until <= 3 || days_until < 0) {
        alerts.push({
          key: `payable:${payable.id}:${payable.due_date}`,
          kind: "payable",
          id: payable.id,
          label: payable.label,
          amount_cents: payable.amount_cents,
          cycles: 1,
          installment_cents: payable.amount_cents,
          due_date: payable.due_date,
          days_until,
          overdue: days_until < 0,
          alert_days: 3,
        });
      }
    }

    alerts.sort((a, b) => {
      if (a.due_date !== b.due_date) return a.due_date < b.due_date ? -1 : 1;
      if (a.label !== b.label) return a.label < b.label ? -1 : 1;
      return 0;
    });
    return alerts;
  }

  app.get("/api/due-alerts", async (req, res) => {
    const date =
      req.query.date === undefined ? manilaToday() : String(req.query.date);
    if (!isValidDateString(date)) {
      return sendError(res, 400, "date must be YYYY-MM-DD");
    }
    res.json({ date, alerts: await collectDueAlerts(db, date) });
  });
}
