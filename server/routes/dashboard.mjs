import {
  addDays,
  datesBetween,
  isValidDateString,
  lastDayOfMonth,
  startOfWeek,
  utcToday,
} from "../dates.mjs";
import { sendError } from "../http.mjs";

export function registerDashboardRoutes(app, { db }) {
  // --- dashboard (Task 13: closing-time reconciliation; Task 8 money-out) ---
  // NET RULES (recurring-dues Task 10, spec §2): net_month =
  // income_month.total - money_out_month, where money-out is PAYMENTS-BASED:
  // expenses (date prefix) + paid bills (paid_at prefix) + paid payables
  // (paid_at prefix) + loan payments (paid_at prefix) + salaries (paid_at
  // prefix, counted exactly once and never as an expense). There is no
  // day-net field: the month total is the only net.
  // STOCKS — unpaid_bills_cents, unpaid_payables_cents,
  // outstanding_loans_cents — are separate memo lines and are NEVER
  // subtracted into net. An unpaid bill is not money out yet; legacy paid
  // rows with NULL paid_at never count.
  // PERIOD RULING: "week" is the Monday-Sunday calendar week containing the
  // resolved ?date= value. "month" is the full calendar month YYYY-MM
  // (28/29/30/31 days), not a rolling 31-day window. Sales match on the
  // created_at TEXT prefix; expenses match on the date TEXT prefix.
  // DUES RULING: "today" is the resolved ?date= value (defaults to UTC
  // today). upcoming_dues holds ALL unpaid bills plus unpaid payables and
  // outstanding loans (balance_cents > 0) with due_date <= date+7 days
  // (overdues have no lower bound). Bills show the zero-padded day-of-month
  // from due_date ("05"); payables and loans show the full due_date.
  // days_until is the UTC calendar difference from the resolved date (0 =
  // today, negative = overdue); overdue is true exactly when due_date <
  // date, for every kind. Sorted by due_date, then label.
  app.get("/api/dashboard", async (req, res) => {
    const todayUTC = utcToday();
    const date = req.query.date === undefined ? todayUTC : String(req.query.date);
    const month =
      req.query.month === undefined
        ? todayUTC.slice(0, 7)
        : String(req.query.month);
    if (!isValidDateString(date)) {
      return sendError(res, 400, "date must be YYYY-MM-DD");
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      return sendError(res, 400, "month must be YYYY-MM");
    }

    async function income(where, params) {
      const row = await db.get(
        `SELECT
           COALESCE(SUM(CASE WHEN payment = 'cash' AND voided = 0 THEN total_cents ELSE 0 END), 0)::int AS cash_cents,
           COALESCE(SUM(CASE WHEN payment = 'gcash' AND voided = 0 THEN total_cents ELSE 0 END), 0)::int AS gcash_cents,
           COALESCE(SUM(CASE WHEN voided = 0 THEN 1 ELSE 0 END), 0)::int AS count
         FROM sales WHERE ${where}`,
        params,
      );
      return {
        cash_cents: row.cash_cents,
        gcash_cents: row.gcash_cents,
        total_cents: row.cash_cents + row.gcash_cents,
        count: row.count,
      };
    }

    async function incomeBetween(start, end) {
      return await income("substr(created_at, 1, 10) BETWEEN ? AND ?", [
        start,
        end,
      ]);
    }

    async function expenses(prefix) {
      const row = await db.get(
        "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM expenses WHERE date LIKE ?",
        [`${prefix}%`],
      );
      return row.v;
    }

    // Paid rows only: bills/payables are money out on their paid_at date,
    // NOT on the (due-based) dates above. Legacy paid=1/NULL paid_at rows
    // never match a LIKE prefix, so they stay out of every bucket.
    async function paidOut(table, prefix) {
      const row = await db.get(
        `SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM ${table} WHERE paid = 1 AND paid_at LIKE ?`,
        [`${prefix}%`],
      );
      return row.v;
    }

    async function loanPayments(prefix) {
      const row = await db.get(
        "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM loan_payments WHERE paid_at LIKE ?",
        [`${prefix}%`],
      );
      return row.v;
    }

    // Salaries are server-stamped paid_at rows (no user date field), so the
    // same paid_at prefix rule applies.
    async function salaries(prefix) {
      const row = await db.get(
        "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM salaries WHERE paid_at LIKE ?",
        [`${prefix}%`],
      );
      return row.v;
    }

    const weekStart = startOfWeek(date);
    const weekEnd = addDays(weekStart, 6);
    const monthEnd = lastDayOfMonth(month);

    const incomeDay = await income("created_at LIKE ?", [`${date}%`]);
    const incomeWeek = await incomeBetween(weekStart, weekEnd);
    const incomeMonth = await income("created_at LIKE ?", [`${month}%`]);
    const expensesMonth = await expenses(month);

    const moneyOutMonthByKind = {
      bills_cents: await paidOut("bills", month),
      expenses_cents: expensesMonth,
      payables_cents: await paidOut("payables", month),
      loans_cents: await loanPayments(month),
      salaries_cents: await salaries(month),
    };
    const moneyOutMonth = Object.values(moneyOutMonthByKind).reduce(
      (sum, cents) => sum + cents,
      0,
    );

    const unpaidBills = (
      await db.get(
        "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM bills WHERE paid = 0",
      )
    ).v;
    const unpaidPayables = (
      await db.get(
        "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM payables WHERE paid = 0",
      )
    ).v;

    const unpaidBillsCount = (
      await db.get("SELECT COUNT(*)::int AS v FROM bills WHERE paid = 0")
    ).v;
    const unpaidPayablesCount = (
      await db.get("SELECT COUNT(*)::int AS v FROM payables WHERE paid = 0")
    ).v;
    const overduePayablesCount = (
      await db.get(
        "SELECT COUNT(*)::int AS v FROM payables WHERE paid = 0 AND due_date < ?",
        [date],
      )
    ).v;
    const expensesMonthCount = (
      await db.get(
        "SELECT COUNT(*)::int AS v FROM expenses WHERE date LIKE ?",
        [`${month}%`],
      )
    ).v;
    const salariesMonthCount = (
      await db.get(
        "SELECT COUNT(*)::int AS v FROM salaries WHERE paid_at LIKE ?",
        [`${month}%`],
      )
    ).v;

    const cutoff = addDays(date, 7);
    const dateMs = Date.parse(`${date}T00:00:00Z`);
    const daysUntil = (dueDate) =>
      Math.round((Date.parse(`${dueDate}T00:00:00Z`) - dateMs) / 86400000);
    const upcomingDues = [
      ...(
        await db.all("SELECT name, amount_cents, due_date FROM bills WHERE paid = 0")
      ).map((bill) => ({
        kind: "bill",
        label: bill.name,
        amount_cents: bill.amount_cents,
        due: bill.due_date,
        overdue: bill.due_date < date,
        days_until: daysUntil(bill.due_date),
        due_date: bill.due_date,
      })),
      ...(
        await db.all(
          "SELECT label, amount_cents, due_date FROM payables WHERE paid = 0 AND due_date <= ?",
          [cutoff],
        )
      ).map((payable) => ({
        kind: "payable",
        label: payable.label,
        amount_cents: payable.amount_cents,
        due: payable.due_date,
        overdue: payable.due_date < date,
        days_until: daysUntil(payable.due_date),
        due_date: payable.due_date,
      })),
      ...(
        await db.all(
          "SELECT lender, installment_cents, due_date FROM loans WHERE balance_cents > 0 AND due_date <= ?",
          [cutoff],
        )
      ).map((loan) => ({
        kind: "loan",
        label: loan.lender,
        amount_cents: loan.installment_cents,
        due: loan.due_date,
        overdue: loan.due_date < date,
        days_until: daysUntil(loan.due_date),
        due_date: loan.due_date,
      })),
    ]
      .sort((a, b) => {
        if (a.due_date !== b.due_date) return a.due_date < b.due_date ? -1 : 1;
        if (a.label !== b.label) return a.label < b.label ? -1 : 1;
        return 0;
      })
      .map((due) => ({
        kind: due.kind,
        label: due.label,
        amount_cents: due.amount_cents,
        due: due.due,
        overdue: due.overdue,
        days_until: due.days_until,
      }));

    const loanRows = await db.all(
      "SELECT id, lender, balance_cents FROM loans WHERE balance_cents > 0 ORDER BY id",
    );
    const outstandingLoans = loanRows.reduce(
      (sum, row) => sum + row.balance_cents,
      0,
    );

    async function bestSellers(where, params) {
      return await db.all(
        `SELECT si.menu_item_id AS menu_item_id, m.name AS name,
           SUM(si.qty)::int AS qty,
           SUM(si.qty * si.unit_price_cents)::int AS revenue_cents
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         JOIN menu_items m ON m.id = si.menu_item_id
         WHERE ${where} AND s.voided = 0
         GROUP BY si.menu_item_id, m.name
         ORDER BY qty DESC, revenue_cents DESC
         LIMIT 5`,
        params,
      );
    }

    const bestSellersWeek = await bestSellers(
      "substr(s.created_at, 1, 10) BETWEEN ? AND ?",
      [weekStart, weekEnd],
    );
    const bestSellersMonth = await bestSellers("s.created_at LIKE ?", [
      `${month}%`,
    ]);

    // Zero-filled day buckets for an explicit calendar range. One GROUP BY
    // query; substr keeps the created_at TEXT-prefix day rule, and voided = 0
    // keeps voided sales out of every bucket.
    async function salesByDay(start, end) {
      const totals = new Map(
        (
          await db.all(
            `SELECT substr(created_at, 1, 10) AS day,
               COALESCE(SUM(total_cents), 0)::int AS total_cents
             FROM sales
             WHERE voided = 0 AND substr(created_at, 1, 10) BETWEEN ? AND ?
             GROUP BY day`,
            [start, end],
          )
        ).map((row) => [row.day, row.total_cents]),
      );
      return datesBetween(start, end).map((day) => ({
        date: day,
        total_cents: totals.get(day) ?? 0,
      }));
    }

    const salesByDayWeek = await salesByDay(weekStart, weekEnd);
    const salesByDayMonth = await salesByDay(`${month}-01`, monthEnd);

    res.json({
      date,
      month,
      income_day: incomeDay,
      income_week: incomeWeek,
      income_month: incomeMonth,
      expenses_month_cents: expensesMonth,
      expenses_month_count: expensesMonthCount,
      salaries_month_cents: moneyOutMonthByKind.salaries_cents,
      salaries_month_count: salariesMonthCount,
      money_out_month_cents: moneyOutMonth,
      money_out_month_by_kind: moneyOutMonthByKind,
      net_month_cents: incomeMonth.total_cents - moneyOutMonth,
      unpaid_bills_cents: unpaidBills,
      unpaid_bills_count: unpaidBillsCount,
      unpaid_payables_cents: unpaidPayables,
      unpaid_payables_count: unpaidPayablesCount,
      overdue_payables_count: overduePayablesCount,
      upcoming_dues: upcomingDues,
      sales_by_day_week: salesByDayWeek,
      sales_by_day_month: salesByDayMonth,
      outstanding_loans_cents: outstandingLoans,
      outstanding_loans_count: loanRows.length,
      loans: loanRows,
      best_sellers_week: bestSellersWeek,
      best_sellers_month: bestSellersMonth,
    });
  });
}
