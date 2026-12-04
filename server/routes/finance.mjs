import {
  addDays,
  datesBetween,
  isValidDateString,
  lastDayOfMonth,
  manilaToday,
} from "../dates.mjs";
import { sendError } from "../http.mjs";

/**
 * GET /api/finance/month?month=YYYY-MM[&date=YYYY-MM-DD]
 *
 * The Finance page's month view. Cash basis, like the dashboard, with one
 * deliberate difference: MONEY IN counts COLLECTED sales only (paid = 1,
 * not voided). Orders rung up but never marked paid are reported apart as
 * `uncollected` so they can be chased or voided, instead of silently
 * inflating income.
 *
 * MONEY OUT is payments-based and matches the dashboard: expenses by date,
 * bills / payables by paid_at, loan payments by paid_at, salaries by
 * paid_at. Paid bills / payables with no paid_at are counted nowhere, so
 * they are reported in `missing_paid_date` for the owner to fix.
 *
 * OWNER MONEY (top-ups and withdrawals, owner_entries) is reported apart in
 * `owner` and never counts in money in, money out or net.
 *
 * COMPARE: while `month` is still running (it contains `date`), the
 * previous month is cut at the same day-of-month (clamped), so the 4th of
 * December compares with 1-4 November, not all of November. A finished
 * month compares with the whole previous month.
 */
const PAID_DAY = "COALESCE(paid_at, created_at)";

export function registerFinanceRoutes(app, { db }) {
  app.get("/api/finance/month", async (req, res) => {
    const today = manilaToday();
    const date = req.query.date === undefined ? today : String(req.query.date);
    const month = req.query.month === undefined ? date.slice(0, 7) : String(req.query.month);
    if (!isValidDateString(date)) return sendError(res, 400, "date must be YYYY-MM-DD");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      return sendError(res, 400, "month must be YYYY-MM");
    }

    const monthStart = `${month}-01`;
    const monthEnd = lastDayOfMonth(month);
    const running = date.slice(0, 7) === month;
    const future = monthStart > date;
    // Last day that has happened inside the month (for averages and compare).
    const throughDay = running ? date : monthEnd;
    const elapsedDays = future ? 0 : Number(throughDay.slice(8, 10));

    const prevMonth = addDays(monthStart, -1).slice(0, 7);
    const prevStart = `${prevMonth}-01`;
    const prevEnd = lastDayOfMonth(prevMonth);
    const prevThrough = running
      ? `${prevMonth}-${String(
          Math.min(Number(date.slice(8, 10)), Number(prevEnd.slice(8, 10))),
        ).padStart(2, "0")}`
      : prevEnd;

    /** Half-open text range over [start, endInclusive]. */
    const range = (start, endInclusive) => [start, addDays(endInclusive, 1)];

    // Collected sales count on the day they were PAID (paid_at), so a tab
    // rung up Nov 30 and paid Dec 2 is December money. Rows without a
    // paid_at (written before migration 0004) fall back to created_at.
    // Uncollected sales are still grouped by the day they were rung up.
    async function moneyIn(start, end) {
      const row = await db.get(
        `SELECT
           COALESCE(SUM(CASE WHEN payment = 'cash' THEN total_cents ELSE 0 END), 0)::int AS cash_cents,
           COALESCE(SUM(CASE WHEN payment = 'gcash' THEN total_cents ELSE 0 END), 0)::int AS gcash_cents,
           COUNT(*)::int AS count
         FROM sales
         WHERE voided = 0 AND paid = 1 AND ${PAID_DAY} >= ? AND ${PAID_DAY} < ?`,
        range(start, end),
      );
      const open = await db.get(
        `SELECT COALESCE(SUM(total_cents), 0)::int AS uncollected_cents,
                COUNT(*)::int AS uncollected_count
         FROM sales
         WHERE voided = 0 AND paid = 0 AND created_at >= ? AND created_at < ?`,
        range(start, end),
      );
      return {
        cash_cents: row.cash_cents,
        gcash_cents: row.gcash_cents,
        total_cents: row.cash_cents + row.gcash_cents,
        count: row.count,
        uncollected_cents: open.uncollected_cents,
        uncollected_count: open.uncollected_count,
      };
    }

    // Owner money moves cash but is neither income nor spending.
    async function ownerMoney(start, end) {
      const row = await db.get(
        `SELECT
           COALESCE(SUM(CASE WHEN kind = 'top_up' THEN amount_cents ELSE 0 END), 0)::int AS top_ups_cents,
           COALESCE(SUM(CASE WHEN kind = 'withdrawal' THEN amount_cents ELSE 0 END), 0)::int AS withdrawals_cents,
           COUNT(*)::int AS count
         FROM owner_entries WHERE date >= ? AND date < ?`,
        range(start, end),
      );
      return {
        top_ups_cents: row.top_ups_cents,
        withdrawals_cents: row.withdrawals_cents,
        net_cents: row.top_ups_cents - row.withdrawals_cents,
        count: row.count,
      };
    }

    async function sum(sql, start, end) {
      return (await db.get(sql, range(start, end))).v;
    }

    async function moneyOut(start, end) {
      const byKind = {
        expenses_cents: await sum(
          "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM expenses WHERE date >= ? AND date < ?",
          start,
          end,
        ),
        bills_cents: await sum(
          "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM bills WHERE paid = 1 AND paid_at >= ? AND paid_at < ?",
          start,
          end,
        ),
        payables_cents: await sum(
          "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM payables WHERE paid = 1 AND paid_at >= ? AND paid_at < ?",
          start,
          end,
        ),
        loans_cents: await sum(
          "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM loan_payments WHERE paid_at >= ? AND paid_at < ?",
          start,
          end,
        ),
        salaries_cents: await sum(
          "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM salaries WHERE paid_at >= ? AND paid_at < ?",
          start,
          end,
        ),
      };
      const total = Object.values(byKind).reduce((a, b) => a + b, 0);
      return { total_cents: total, by_kind: byKind };
    }

    const inMonth = await moneyIn(monthStart, monthEnd);
    const outMonth = await moneyOut(monthStart, monthEnd);
    const inPrev = await moneyIn(prevStart, prevThrough);
    const outPrev = await moneyOut(prevStart, prevThrough);
    const ownerMonth = await ownerMoney(monthStart, monthEnd);

    // Expense categories, case- and space-insensitive so "Gas", "gas " and
    // "GAS" are one line. The label shown is the most used spelling.
    const categoryRows = await db.all(
      `SELECT category, COUNT(*)::int AS count, COALESCE(SUM(amount_cents), 0)::int AS total_cents
         FROM expenses WHERE date >= ? AND date < ?
         GROUP BY category`,
      range(monthStart, monthEnd),
    );
    const categories = new Map();
    for (const row of categoryRows) {
      const key = row.category.trim().toLowerCase();
      const current = categories.get(key);
      if (!current) {
        categories.set(key, { ...row, category: row.category.trim(), top: row.count });
      } else {
        current.total_cents += row.total_cents;
        current.count += row.count;
        if (row.count > current.top) {
          current.category = row.category.trim();
          current.top = row.count;
        }
      }
    }
    const expensesByCategory = [...categories.values()]
      .map(({ category, count, total_cents }) => ({ category, count, total_cents }))
      .sort((a, b) => b.total_cents - a.total_cents || a.category.localeCompare(b.category));

    // Day-by-day money in (collected) and money out, zero-filled.
    const inByDay = new Map(
      (
        await db.all(
          `SELECT substr(${PAID_DAY}, 1, 10) AS day, COALESCE(SUM(total_cents), 0)::int AS v
             FROM sales WHERE voided = 0 AND paid = 1 AND ${PAID_DAY} >= ? AND ${PAID_DAY} < ?
             GROUP BY day`,
          range(monthStart, monthEnd),
        )
      ).map((r) => [r.day, r.v]),
    );
    const outByDay = new Map();
    const outDaily = [
      "SELECT date AS day, COALESCE(SUM(amount_cents), 0)::int AS v FROM expenses WHERE date >= ? AND date < ? GROUP BY day",
      "SELECT substr(paid_at, 1, 10) AS day, COALESCE(SUM(amount_cents), 0)::int AS v FROM bills WHERE paid = 1 AND paid_at >= ? AND paid_at < ? GROUP BY day",
      "SELECT substr(paid_at, 1, 10) AS day, COALESCE(SUM(amount_cents), 0)::int AS v FROM payables WHERE paid = 1 AND paid_at >= ? AND paid_at < ? GROUP BY day",
      "SELECT substr(paid_at, 1, 10) AS day, COALESCE(SUM(amount_cents), 0)::int AS v FROM loan_payments WHERE paid_at >= ? AND paid_at < ? GROUP BY day",
      "SELECT substr(paid_at, 1, 10) AS day, COALESCE(SUM(amount_cents), 0)::int AS v FROM salaries WHERE paid_at >= ? AND paid_at < ? GROUP BY day",
    ];
    for (const sql of outDaily) {
      for (const r of await db.all(sql, range(monthStart, monthEnd))) {
        outByDay.set(r.day, (outByDay.get(r.day) ?? 0) + r.v);
      }
    }
    const byDay = datesBetween(monthStart, monthEnd).map((day) => ({
      date: day,
      in_cents: inByDay.get(day) ?? 0,
      out_cents: outByDay.get(day) ?? 0,
    }));

    // Every uncollected order from before `date` (today), any month, oldest first.
    // Today's open tabs are live at the counter and settled from the POS;
    // anything older was forgotten and needs collecting or voiding.
    const uncollected = await db.all(
      `SELECT id, created_at, total_cents, payment, daily_seq
         FROM sales WHERE voided = 0 AND paid = 0 AND created_at < ?
         ORDER BY created_at, id`,
      [date],
    );

    // Paid items with no payment date: counted in no month at all.
    const missingPaidDate = [
      ...(
        await db.all(
          "SELECT id, name AS label, amount_cents, due_date FROM bills WHERE paid = 1 AND paid_at IS NULL ORDER BY due_date, id",
        )
      ).map((r) => ({ kind: "bill", ...r })),
      ...(
        await db.all(
          "SELECT id, label, amount_cents, due_date FROM payables WHERE paid = 1 AND paid_at IS NULL ORDER BY due_date, id",
        )
      ).map((r) => ({ kind: "payable", ...r })),
    ];

    const year = month.slice(0, 4);
    const ytdThrough = future ? addDays(monthStart, -1) : throughDay;
    const ytd =
      ytdThrough < `${year}-01-01`
        ? 0
        : (await moneyIn(`${year}-01-01`, ytdThrough)).total_cents;

    const first = await db.get(
      `SELECT MIN(m) AS m FROM (
         SELECT MIN(substr(created_at, 1, 7)) AS m FROM sales
         UNION ALL SELECT MIN(substr(date, 1, 7)) FROM expenses
         UNION ALL SELECT MIN(substr(paid_at, 1, 7)) FROM bills
         UNION ALL SELECT MIN(substr(paid_at, 1, 7)) FROM payables
         UNION ALL SELECT MIN(substr(paid_at, 1, 7)) FROM loan_payments
         UNION ALL SELECT MIN(substr(paid_at, 1, 7)) FROM salaries
         UNION ALL SELECT MIN(substr(date, 1, 7)) FROM owner_entries
       ) months`,
    );

    res.json({
      month,
      date,
      running,
      elapsed_days: elapsedDays,
      first_month: first?.m ?? null,
      money_in: inMonth,
      money_out: outMonth,
      net_cents: inMonth.total_cents - outMonth.total_cents,
      // Separate line: never part of money in, money out or net.
      owner: {
        ...ownerMonth,
        entries: await db.all(
          "SELECT id, kind, amount_cents, date, note FROM owner_entries WHERE date >= ? AND date < ? ORDER BY date, id",
          range(monthStart, monthEnd),
        ),
      },
      compare: {
        month: prevMonth,
        through: prevThrough,
        money_in_cents: inPrev.total_cents,
        money_out_cents: outPrev.total_cents,
        net_cents: inPrev.total_cents - outPrev.total_cents,
      },
      expenses_by_category: expensesByCategory,
      by_day: byDay,
      uncollected,
      missing_paid_date: missingPaidDate,
      ytd_sales_cents: ytd,
    });
  });
}
