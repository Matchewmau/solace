import { manilaToday } from "../dates.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext } from "../test-harness.mjs";

// Fixed dashboard window: date = day under test, month = its month.
// DATE is Tuesday 2026-10-13, so its calendar week is Mon 10-12..Sun 10-18.
// Cutoff for the dues window is date + 7 days = 2026-10-20 (UTC).
const DATE = "2026-10-13";
const MONTH = "2026-10";

describe("dashboard reconciliation (Task 13)", () => {
  let ctx;
  let ids;

  beforeAll(async () => {
    ctx = await createTestContext({ seed: false });
    ids = await ctx.db.tx(async (tx) => {
      const catId = (
        await tx.run(
          "INSERT INTO categories (name, sort) VALUES ('Dashboard Coffee', 1) returning id",
        )
      ).lastInsertRowid;
      const addItem = async (name, priceCents) =>
        (
          await tx.run(
            "INSERT INTO menu_items (category_id, name, price_cents, cost_cents, active) VALUES (?, ?, ?, 0, 1) returning id",
            [catId, name, priceCents],
          )
        ).lastInsertRowid;
      // Six items: top-5 cap test needs six sellers with distinct qty totals.
      const i1 = await addItem("Item One", 1000);
      const i2 = await addItem("Item Two", 2000);
      const i3 = await addItem("Item Three", 100);
      const i4 = await addItem("Item Four", 500);
      const i5 = await addItem("Item Five", 300);
      const i6 = await addItem("Item Six", 100);

      const addSale = async (totalCents, payment, voided, createdAt) =>
        (
          await tx.run(
            "INSERT INTO sales (total_cents, payment, voided, created_at) VALUES (?, ?, ?, ?) returning id",
            [totalCents, payment, voided, createdAt],
          )
        ).lastInsertRowid;
      const addLine = (saleId, menuItemId, qty, unitPriceCents) =>
        tx.run(
          "INSERT INTO sale_items (sale_id, menu_item_id, qty, unit_price_cents) VALUES (?, ?, ?, ?)",
          [saleId, menuItemId, qty, unitPriceCents],
        );
      // s1: in-day cash. s2: in-day gcash. s3: VOIDED in-day (excluded
      // everywhere). s4: in-month only. s5: September (outside month).
      const s1 = await addSale(10000, "cash", 0, "2026-10-13 08:00:00");
      await addLine(s1, i1, 4, 1000);
      await addLine(s1, i2, 3, 2000);
      const s2 = await addSale(3800, "gcash", 0, "2026-10-13 09:00:00");
      await addLine(s2, i1, 2, 1000);
      await addLine(s2, i3, 8, 100);
      await addLine(s2, i4, 2, 500);
      const s3 = await addSale(10000, "cash", 1, "2026-10-13 10:00:00");
      await addLine(s3, i6, 100, 100);
      const s4 = await addSale(16500, "cash", 0, "2026-10-05 08:00:00");
      await addLine(s4, i1, 4, 1000);
      await addLine(s4, i2, 5, 2000);
      await addLine(s4, i4, 3, 500);
      await addLine(s4, i5, 3, 300);
      await addLine(s4, i6, 1, 100);
      const s5 = await addSale(100000, "cash", 0, "2026-09-30 08:00:00");
      await addLine(s5, i1, 100, 1000);

      const addExpense = (date, category, amountCents) =>
        tx.run(
          "INSERT INTO expenses (date, category, amount_cents, note) VALUES (?, ?, ?, '')",
          [date, category, amountCents],
        );
      await addExpense("2026-10-13", "Beans", 4000);
      await addExpense("2026-10-05", "Milk", 1000);
      await addExpense("2026-09-01", "Old", 99999);

      const addBill = (name, amountCents, dueDate, dueDay, paid) =>
        tx.run(
          "INSERT INTO bills (name, amount_cents, due_date, due_day, paid) VALUES (?, ?, ?, ?, ?)",
          [name, amountCents, dueDate, dueDay, paid],
        );
      await addBill("Meralco", 250000, "2026-10-05", 5, 0);
      await addBill("Water", 50000, "2026-10-20", 20, 0);
      await addBill("Paid Bill", 99999, "2026-10-01", 1, 1);

      const addPayable = (label, amountCents, dueDate, paid) =>
        tx.run(
          "INSERT INTO payables (label, amount_cents, due_date, paid) VALUES (?, ?, ?, ?)",
          [label, amountCents, dueDate, paid],
        );
      await addPayable("Today Due", 10000, "2026-10-13", 0);
      await addPayable("Week Due", 20000, "2026-10-20", 0);
      await addPayable("Later Due", 30000, "2026-10-21", 0);
      await addPayable("Overdue", 40000, "2026-10-01", 0);
      await addPayable("Paid Due", 99999, "2026-10-14", 1);

      const addLoan = async (
        lender,
        principalCents,
        balanceCents,
        installmentCents,
        dueDate,
        dueDay,
      ) =>
        (
          await tx.run(
            "INSERT INTO loans (lender, principal_cents, balance_cents, installment_cents, due_date, due_day) VALUES (?, ?, ?, ?, ?, ?) returning id",
            [
              lender,
              principalCents,
              balanceCents,
              installmentCents,
              dueDate,
              dueDay,
            ],
          )
        ).lastInsertRowid;
      const bdoLoanId = await addLoan(
        "BDO",
        100000,
        90000,
        10000,
        "2026-10-15",
        15,
      );
      await addLoan("Settled Lender", 50000, 0, 5000, "2026-10-05", 5);

      // Task 8 money-out fixtures with explicit paid_at so the day/month buckets
      // are deterministic. The paid=1 rows with NULL paid_at above ("Paid Bill",
      // "Paid Due") are legacy and must never count as money-out.
      const addPaidBill = (name, amountCents, dueDate, dueDay, paidAt) =>
        tx.run(
          "INSERT INTO bills (name, amount_cents, due_date, due_day, paid, paid_at) VALUES (?, ?, ?, ?, 1, ?)",
          [name, amountCents, dueDate, dueDay, paidAt],
        );
      await addPaidBill(
        "Paid Oct Bill",
        15000,
        "2026-10-13",
        13,
        "2026-10-13 09:00:00",
      );
      await addPaidBill(
        "Paid Sep Bill",
        7000,
        "2026-09-20",
        20,
        "2026-09-20 09:00:00",
      );

      const addPaidPayable = (label, amountCents, dueDate, paidAt) =>
        tx.run(
          "INSERT INTO payables (label, amount_cents, due_date, paid, paid_at) VALUES (?, ?, ?, 1, ?)",
          [label, amountCents, dueDate, paidAt],
        );
      await addPaidPayable(
        "Paid Oct Payable",
        8000,
        "2026-10-05",
        "2026-10-05 12:00:00",
      );
      // Paid on the dashboard day: counts in month money-out, never a day bucket.
      await addPaidPayable(
        "Paid Day Payable",
        1234,
        "2026-10-13",
        "2026-10-13 12:00:00",
      );

      const addLoanPayment = (loanId, amountCents, paidAt) =>
        tx.run(
          "INSERT INTO loan_payments (loan_id, amount_cents, paid_at) VALUES (?, ?, ?)",
          [loanId, amountCents, paidAt],
        );
      await addLoanPayment(bdoLoanId, 5000, "2026-10-13 15:00:00");
      await addLoanPayment(bdoLoanId, 2000, "2026-10-02 15:00:00");
      await addLoanPayment(bdoLoanId, 1000, "2026-09-10 15:00:00");

      // Task 5 salaries: server-stamped paid_at, summed by month prefix. Two
      // October rows exercise both the sum and the count; September is outside.
      const addSalary = (name, amountCents, paidAt) =>
        tx.run(
          "INSERT INTO salaries (name, amount_cents, note, paid_at) VALUES (?, ?, '', ?)",
          [name, amountCents, paidAt],
        );
      await addSalary("Salary Ana", 12000, "2026-10-13 17:00:00");
      await addSalary("Salary Ben", 3000, "2026-10-01 09:00:00");
      await addSalary("Salary Sep", 5000, "2026-09-25 09:00:00");

      return { i1, i2, i3, i4, i5, i6 };
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function scalar(sql, ...params) {
    const row = await ctx.db.get(sql, params);
    return row.v;
  }

  it("GET /api/dashboard returns the verbatim shape with API == raw SQL on every line", async () => {
    const res = await ctx.api
      .get(`/api/dashboard?date=${DATE}&month=${MONTH}`)
      .expect(200);
    const body = res.body;
    expect(body.date).toBe(DATE);
    expect(body.month).toBe(MONTH);

    // Hand-written SQL over raw tables — independent of the endpoint code.
    const dayCash = await scalar(
      "SELECT COALESCE(SUM(total_cents), 0)::int AS v FROM sales WHERE created_at LIKE ? AND voided = 0 AND payment = 'cash'",
      `${DATE}%`,
    );
    const dayGcash = await scalar(
      "SELECT COALESCE(SUM(total_cents), 0)::int AS v FROM sales WHERE created_at LIKE ? AND voided = 0 AND payment = 'gcash'",
      `${DATE}%`,
    );
    const dayCount = await scalar(
      "SELECT COUNT(*)::int AS v FROM sales WHERE created_at LIKE ? AND voided = 0",
      `${DATE}%`,
    );
    const monthCash = await scalar(
      "SELECT COALESCE(SUM(total_cents), 0)::int AS v FROM sales WHERE created_at LIKE ? AND voided = 0 AND payment = 'cash'",
      `${MONTH}%`,
    );
    const monthGcash = await scalar(
      "SELECT COALESCE(SUM(total_cents), 0)::int AS v FROM sales WHERE created_at LIKE ? AND voided = 0 AND payment = 'gcash'",
      `${MONTH}%`,
    );
    const monthCount = await scalar(
      "SELECT COUNT(*)::int AS v FROM sales WHERE created_at LIKE ? AND voided = 0",
      `${MONTH}%`,
    );
    const weekStart = "2026-10-12";
    const weekEnd = "2026-10-18";
    const weekCash = await scalar(
      "SELECT COALESCE(SUM(CASE WHEN payment = 'cash' THEN total_cents ELSE 0 END), 0)::int AS v FROM sales WHERE substr(created_at, 1, 10) BETWEEN ? AND ? AND voided = 0",
      weekStart,
      weekEnd,
    );
    const weekGcash = await scalar(
      "SELECT COALESCE(SUM(CASE WHEN payment = 'gcash' THEN total_cents ELSE 0 END), 0)::int AS v FROM sales WHERE substr(created_at, 1, 10) BETWEEN ? AND ? AND voided = 0",
      weekStart,
      weekEnd,
    );
    const weekCount = await scalar(
      "SELECT COUNT(*)::int AS v FROM sales WHERE substr(created_at, 1, 10) BETWEEN ? AND ? AND voided = 0",
      weekStart,
      weekEnd,
    );
    const expMonth = await scalar(
      "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM expenses WHERE date LIKE ?",
      `${MONTH}%`,
    );
    const unpaidBills = await scalar(
      "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM bills WHERE paid = 0",
    );
    const unpaidPayables = await scalar(
      "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM payables WHERE paid = 0",
    );
    const outstanding = await scalar(
      "SELECT COALESCE(SUM(balance_cents), 0)::int AS v FROM loans WHERE balance_cents > 0",
    );
    const expMonthCount = await scalar(
      "SELECT COUNT(*)::int AS v FROM expenses WHERE date LIKE ?",
      `${MONTH}%`,
    );
    const paidBillsMonth = await scalar(
      "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM bills WHERE paid = 1 AND paid_at LIKE ?",
      `${MONTH}%`,
    );
    const paidBillsDay = await scalar(
      "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM bills WHERE paid = 1 AND paid_at LIKE ?",
      `${DATE}%`,
    );
    const paidPayablesMonth = await scalar(
      "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM payables WHERE paid = 1 AND paid_at LIKE ?",
      `${MONTH}%`,
    );
    const paidPayablesDay = await scalar(
      "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM payables WHERE paid = 1 AND paid_at LIKE ?",
      `${DATE}%`,
    );
    const loansMonth = await scalar(
      "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM loan_payments WHERE paid_at LIKE ?",
      `${MONTH}%`,
    );
    const loansDay = await scalar(
      "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM loan_payments WHERE paid_at LIKE ?",
      `${DATE}%`,
    );
    const salariesMonth = await scalar(
      "SELECT COALESCE(SUM(amount_cents), 0)::int AS v FROM salaries WHERE paid_at LIKE ?",
      `${MONTH}%`,
    );
    const salariesMonthCount = await scalar(
      "SELECT COUNT(*)::int AS v FROM salaries WHERE paid_at LIKE ?",
      `${MONTH}%`,
    );
    const unpaidBillsCount = await scalar(
      "SELECT COUNT(*)::int AS v FROM bills WHERE paid = 0",
    );
    const unpaidPayablesCount = await scalar(
      "SELECT COUNT(*)::int AS v FROM payables WHERE paid = 0",
    );
    const overduePayablesCount = await scalar(
      "SELECT COUNT(*)::int AS v FROM payables WHERE paid = 0 AND due_date < ?",
      DATE,
    );
    const outstandingCount = await scalar(
      "SELECT COUNT(*)::int AS v FROM loans WHERE balance_cents > 0",
    );

    // Known fixture values pin the voided/out-of-window exclusions.
    expect({
      paidBillsMonth,
      paidBillsDay,
      paidPayablesMonth,
      paidPayablesDay,
      loansMonth,
      loansDay,
      salariesMonth,
      salariesMonthCount,
    }).toEqual({
      paidBillsMonth: 15000,
      paidBillsDay: 15000,
      paidPayablesMonth: 9234,
      paidPayablesDay: 1234,
      loansMonth: 7000,
      loansDay: 5000,
      salariesMonth: 15000,
      salariesMonthCount: 2,
    });
    expect({ dayCash, dayGcash, dayCount }).toEqual({
      dayCash: 10000,
      dayGcash: 3800,
      dayCount: 2,
    });
    expect({ monthCash, monthGcash, monthCount }).toEqual({
      monthCash: 26500,
      monthGcash: 3800,
      monthCount: 3,
    });
    expect({ weekCash, weekGcash, weekCount }).toEqual({
      weekCash: 10000,
      weekGcash: 3800,
      weekCount: 2,
    });
    expect(expMonth).toBe(5000);
    expect(unpaidBills).toBe(300000);
    expect(unpaidPayables).toBe(100000);
    expect(outstanding).toBe(90000);

    expect(body.income_day).toEqual({
      cash_cents: dayCash,
      gcash_cents: dayGcash,
      total_cents: dayCash + dayGcash,
      count: dayCount,
    });
    expect(body.income_month).toEqual({
      cash_cents: monthCash,
      gcash_cents: monthGcash,
      total_cents: monthCash + monthGcash,
      count: monthCount,
    });
    expect(body.income_week).toEqual({
      cash_cents: weekCash,
      gcash_cents: weekGcash,
      total_cents: weekCash + weekGcash,
      count: weekCount,
    });
    expect(body).not.toHaveProperty("expenses_day_cents");
    expect(body).not.toHaveProperty("net_day_cents");
    expect(body).not.toHaveProperty("sales_by_day");
    expect(body).not.toHaveProperty("best_sellers");
    expect(body.expenses_month_cents).toBe(expMonth);
    expect(body.expenses_month_count).toBe(expMonthCount);
    expect(body.salaries_month_cents).toBe(salariesMonth);
    expect(body.salaries_month_count).toBe(salariesMonthCount);
    expect(body.money_out_month_by_kind).toEqual({
      bills_cents: paidBillsMonth,
      expenses_cents: expMonth,
      payables_cents: paidPayablesMonth,
      loans_cents: loansMonth,
      salaries_cents: salariesMonth,
    });
    expect(body.money_out_month_cents).toBe(
      paidBillsMonth +
        expMonth +
        paidPayablesMonth +
        loansMonth +
        salariesMonth,
    );
    // Net rules: the month total is the only net. Money-out is
    // payments-based (including salaries); stocks stay separate memo lines.
    expect(body.net_month_cents).toBe(
      monthCash + monthGcash - body.money_out_month_cents,
    );
    expect(body.money_out_month_cents).toBe(51234);
    expect(body.net_month_cents).toBe(-20934);
    expect(body.unpaid_bills_cents).toBe(unpaidBills);
    expect(body.unpaid_payables_cents).toBe(unpaidPayables);
    expect(body.outstanding_loans_cents).toBe(outstanding);
    expect(body.unpaid_bills_count).toBe(unpaidBillsCount);
    expect(body.unpaid_payables_count).toBe(unpaidPayablesCount);
    expect(body.overdue_payables_count).toBe(overduePayablesCount);
    expect(body.outstanding_loans_count).toBe(outstandingCount);
    expect({ unpaidBillsCount, unpaidPayablesCount, overduePayablesCount }).toEqual(
      { unpaidBillsCount: 2, unpaidPayablesCount: 4, overduePayablesCount: 1 },
    );
  });

  it("month money-out includes salaries and exposes the salary count", async () => {
    const res = await ctx.api
      .get(`/api/dashboard?date=${DATE}&month=${MONTH}`)
      .expect(200);
    const byKind = res.body.money_out_month_by_kind;
    expect(Object.keys(byKind)).toEqual([
      "bills_cents",
      "expenses_cents",
      "payables_cents",
      "loans_cents",
      "salaries_cents",
    ]);
    expect(byKind.salaries_cents).toBe(15000);
    expect(res.body.salaries_month_cents).toBe(15000);
    expect(res.body.salaries_month_count).toBe(2);
    expect(res.body.money_out_month_cents).toBe(
      15000 + 5000 + 9234 + 7000 + 15000,
    );
    expect(res.body).not.toHaveProperty("net_day_cents");
  });

  it("exposes month net only; day-only subtraction fields are gone", async () => {
    const res = await ctx.api
      .get(`/api/dashboard?date=${DATE}&month=${MONTH}`)
      .expect(200);
    expect(res.body).not.toHaveProperty("money_out_day_cents");
    expect(res.body).not.toHaveProperty("expenses_day_cents");
    expect(res.body).not.toHaveProperty("net_day_cents");
    expect(res.body.money_out_month_cents).toBe(51234);
    expect(res.body.net_month_cents).toBe(
      res.body.income_month.total_cents - res.body.money_out_month_cents,
    );
  });

  it("upcoming dues keeps a 7-day horizon and includes loans with days_until", async () => {
    const res = await ctx.api
      .get(`/api/dashboard?date=${DATE}&month=${MONTH}`)
      .expect(200);
    // Cutoff 2026-10-20. All unpaid bills are listed regardless of horizon;
    // unpaid payables and outstanding loans join when due on/before the
    // cutoff (overdue has no lower bound). Later Due 10-21 and Paid Due stay
    // out, as does the paid-off loan. Sorted by the real due_date then label.
    expect(res.body.upcoming_dues).toMatchObject([
      {
        kind: "payable",
        label: "Overdue",
        amount_cents: 40000,
        due: "2026-10-01",
        overdue: true,
        days_until: -12,
      },
      {
        kind: "bill",
        label: "Meralco",
        amount_cents: 250000,
        due: "2026-10-05",
        overdue: true,
        days_until: -8,
      },
      {
        kind: "payable",
        label: "Today Due",
        amount_cents: 10000,
        due: "2026-10-13",
        overdue: false,
        days_until: 0,
      },
      {
        kind: "loan",
        label: "BDO",
        amount_cents: 10000,
        due: "2026-10-15",
        overdue: false,
        days_until: 2,
      },
      {
        kind: "bill",
        label: "Water",
        amount_cents: 50000,
        due: "2026-10-20",
        overdue: false,
        days_until: 7,
      },
      {
        kind: "payable",
        label: "Week Due",
        amount_cents: 20000,
        due: "2026-10-20",
        overdue: false,
        days_until: 7,
      },
    ]);
    expect(res.body.overdue_payables_count).toBe(1);
  });

  it("income_week: Monday-Sunday calendar week, resetting on Monday", async () => {
    // Sunday 2026-10-11 closes the week Mon 10-05..Sun 10-11. It catches s4
    // (2026-10-05, cash 16500), not the following week.
    const sunday = await ctx.api
      .get("/api/dashboard?date=2026-10-11&month=2026-10")
      .expect(200);
    expect(sunday.body.income_day.total_cents).toBe(0);
    expect(sunday.body.income_week).toEqual({
      cash_cents: 16500,
      gcash_cents: 0,
      total_cents: 16500,
      count: 1,
    });

    // Monday 2026-10-12 starts a fresh week Mon 10-12..Sun 10-18. It catches
    // s1 + s2 on Tuesday and excludes s4 from the prior week.
    const monday = await ctx.api
      .get("/api/dashboard?date=2026-10-12&month=2026-10")
      .expect(200);
    expect(monday.body.income_week).toEqual({
      cash_cents: 10000,
      gcash_cents: 3800,
      total_cents: 13800,
      count: 2,
    });

    // The same week's Sunday resolves to the same bucket.
    const nextSunday = await ctx.api
      .get("/api/dashboard?date=2026-10-18&month=2026-10")
      .expect(200);
    expect(nextSunday.body.income_week).toEqual(monday.body.income_week);
  });

  it("sales_by_day_week: exactly Monday-Sunday containing date", async () => {
    const res = await ctx.api
      .get(`/api/dashboard?date=${DATE}&month=${MONTH}`)
      .expect(200);
    const days = res.body.sales_by_day_week;
    expect(days.map((day) => day.date)).toEqual([
      "2026-10-12",
      "2026-10-13",
      "2026-10-14",
      "2026-10-15",
      "2026-10-16",
      "2026-10-17",
      "2026-10-18",
    ]);
    const byDate = Object.fromEntries(days.map((d) => [d.date, d.total_cents]));
    expect(byDate["2026-10-12"]).toBe(0);
    // s1 (10000) + s2 (3800); voided s3 (10000) is excluded.
    expect(byDate[DATE]).toBe(13800);
    expect(byDate["2026-10-18"]).toBe(0);
  });

  it("sales_by_day_month: every calendar day in the month, zero-filled", async () => {
    const res = await ctx.api
      .get(`/api/dashboard?date=${DATE}&month=${MONTH}`)
      .expect(200);
    const days = res.body.sales_by_day_month;
    expect(days).toHaveLength(31);
    expect(days[0].date).toBe("2026-10-01");
    expect(days.at(-1).date).toBe("2026-10-31");
    const byDate = Object.fromEntries(days.map((d) => [d.date, d.total_cents]));
    expect(byDate["2026-09-30"]).toBeUndefined(); // prior month is out
    expect(byDate["2026-10-01"]).toBe(0); // zero-filled gap
    expect(byDate["2026-10-05"]).toBe(16500); // s4
    expect(byDate[DATE]).toBe(13800);
  });

  it("sales_by_day_month follows 28/29/30/31-day calendar months", async () => {
    for (const [month, length, last] of [
      ["2026-02", 28, "28"],
      ["2028-02", 29, "29"],
      ["2026-09", 30, "30"],
      ["2026-10", 31, "31"],
    ]) {
      const res = await ctx.api
        .get(`/api/dashboard?date=${DATE}&month=${month}`)
        .expect(200);
      const days = res.body.sales_by_day_month;
      expect(days).toHaveLength(length);
      expect(days[0].date).toBe(`${month}-01`);
      expect(days.at(-1).date).toBe(`${month}-${last}`);
    }
  });

  it("a bill marked paid via PATCH joins money-out in its paid month; unpaid bills do not", async () => {
    // Derive the month from the real clock so the delta assertion holds
    // regardless of when the suite runs.
    const currentMonth = manilaToday().slice(0, 7);
    const before = (
      await ctx.api.get(`/api/dashboard?month=${currentMonth}`).expect(200)
    ).body;
    const created = await ctx.api
      .post("/api/bills")
      .send({
        name: "Patched Bill",
        amount_cents: 12345,
        due_date: "2026-11-03",
      })
      .expect(201);
    expect(created.body.paid).toBe(0);
    expect(created.body.paid_at).toBeNull();
    const stamped = await ctx.api
      .patch(`/api/bills/${created.body.id}`)
      .send({ paid: 1 })
      .expect(200);
    expect(stamped.body.paid_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    const after = (
      await ctx.api.get(`/api/dashboard?month=${currentMonth}`).expect(200)
    ).body;
    expect(
      after.money_out_month_by_kind.bills_cents -
        before.money_out_month_by_kind.bills_cents,
    ).toBe(12345);
    expect(after.money_out_month_cents - before.money_out_month_cents).toBe(
      12345,
    );
    expect(after.net_month_cents).toBe(
      after.income_month.total_cents - after.money_out_month_cents,
    );
  });

  it("loans list holds balance>0 only; paid-off loan excluded from list and sum", async () => {
    const res = await ctx.api
      .get(`/api/dashboard?date=${DATE}&month=${MONTH}`)
      .expect(200);
    expect(res.body.outstanding_loans_cents).toBe(90000);
    expect(res.body.loans).toHaveLength(1);
    expect(res.body.loans[0]).toMatchObject({
      lender: "BDO",
      balance_cents: 90000,
    });
    expect(res.body.loans[0].id).toEqual(expect.any(Number));
    expect(Object.keys(res.body.loans[0]).sort()).toEqual([
      "balance_cents",
      "id",
      "lender",
    ]);
  });

  it("best sellers: month top 5 by qty; voided + out-of-month excluded", async () => {
    const res = await ctx.api
      .get(`/api/dashboard?date=${DATE}&month=${MONTH}`)
      .expect(200);
    // Item Six has 100 voided units (would rank #1 if counted) and only 1
    // real unit; Item One has 100 September units outside the month.
    expect(res.body.best_sellers_month).toEqual([
      { menu_item_id: ids.i1, name: "Item One", qty: 10, revenue_cents: 10000 },
      { menu_item_id: ids.i2, name: "Item Two", qty: 8, revenue_cents: 16000 },
      { menu_item_id: ids.i3, name: "Item Three", qty: 8, revenue_cents: 800 },
      { menu_item_id: ids.i4, name: "Item Four", qty: 5, revenue_cents: 2500 },
      { menu_item_id: ids.i5, name: "Item Five", qty: 3, revenue_cents: 900 },
    ]);
    expect(res.body).not.toHaveProperty("best_sellers");
  });

  it("best sellers: week uses only Monday-Sunday of the resolved date", async () => {
    const res = await ctx.api
      .get(`/api/dashboard?date=${DATE}&month=${MONTH}`)
      .expect(200);
    // DATE's week (10-12..10-18) contains only s1 + s2, so Item Six's voided
    // units, s4's 10-05 units, and September are all out.
    expect(res.body.best_sellers_week).toEqual([
      { menu_item_id: ids.i3, name: "Item Three", qty: 8, revenue_cents: 800 },
      { menu_item_id: ids.i1, name: "Item One", qty: 6, revenue_cents: 6000 },
      { menu_item_id: ids.i2, name: "Item Two", qty: 3, revenue_cents: 6000 },
      { menu_item_id: ids.i4, name: "Item Four", qty: 2, revenue_cents: 1000 },
    ]);
  });

  it("defaults date+month to the Manila business day; 400 on malformed date or month", async () => {
    const today = manilaToday();
    const def = await ctx.api.get("/api/dashboard").expect(200);
    expect(def.body.date).toBe(today);
    expect(def.body.month).toBe(today.slice(0, 7));
    for (const qs of [
      "date=not-a-date&month=2026-10",
      "date=2026-13-01&month=2026-10",
      "date=2026-02-30&month=2026-10",
      "date=2026-10-13&month=october",
      "date=2026-10-13&month=2026-13",
      "date=2026-10-13&month=2026-1",
    ]) {
      const bad = await ctx.api.get(`/api/dashboard?${qs}`).expect(400);
      expect(bad.body.error).toEqual(expect.any(String));
    }
  });
});
