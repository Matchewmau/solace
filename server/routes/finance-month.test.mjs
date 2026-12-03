import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext } from "../test-harness.mjs";

// Running month: DATE is the 4th of December, so November is compared
// through the 4th. Sales on Dec 1-4 and Nov 1-30; money out across kinds.
const DATE = "2026-12-04";

describe("GET /api/finance/month", () => {
  let ctx;

  beforeAll(async () => {
    ctx = await createTestContext({ seed: false });
    await ctx.db.tx(async (tx) => {
      const sale = (total, payment, paid, voided, at) =>
        tx.run(
          "INSERT INTO sales (total_cents, payment, paid, voided, created_at) VALUES (?, ?, ?, ?, ?)",
          [total, payment, paid, voided, at],
        );
      // December (running): collected 300 cash + 200 gcash, 150 uncollected, 999 voided.
      await sale(30000, "cash", 1, 0, "2026-12-01 15:00:00");
      await sale(20000, "gcash", 1, 0, "2026-12-04 16:00:00");
      await sale(15000, "cash", 0, 0, "2026-12-02 17:00:00");
      await sale(99900, "cash", 1, 1, "2026-12-03 18:00:00");
      // After the 4th: still counted for December's month total.
      await sale(5000, "cash", 1, 0, "2026-12-20 18:00:00");
      // November: 100 on the 2nd (inside the compare window), 700 on the 20th (outside).
      await sale(10000, "cash", 1, 0, "2026-11-02 15:00:00");
      await sale(70000, "cash", 1, 0, "2026-11-20 15:00:00");
      // Forgotten November tab (listed as uncollected) and today's open tab (not listed).
      await sale(4000, "gcash", 0, 0, "2026-11-08 22:00:00");
      await sale(2500, "cash", 0, 0, "2026-12-04 19:00:00");

      const expense = (date, category, amount) =>
        tx.run("INSERT INTO expenses (date, category, amount_cents) VALUES (?, ?, ?)", [
          date,
          category,
          amount,
        ]);
      await expense("2026-12-02", "Gas", 4000);
      await expense("2026-12-03", "gas ", 1000);
      await expense("2026-12-03", "Ingredients", 6000);
      await expense("2026-11-03", "Ingredients", 2500);

      await tx.run(
        `INSERT INTO bills (name, amount_cents, due_date, due_day, frequency, alert_days, paid, paid_at)
         VALUES ('Power', 8000, '2026-11-30', 30, 'monthly', 3, 1, '2026-12-01 09:00:00')`,
      );
      await tx.run(
        `INSERT INTO payables (label, amount_cents, due_date, paid, paid_at)
         VALUES ('Old board', 3500, '2026-10-15', 1, NULL)`,
      );
      await tx.run(
        "INSERT INTO salaries (name, amount_cents, note, paid_at) VALUES ('ra', 5000, '', '2026-12-04 12:00:00')",
      );
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  it("counts collected sales as money in and reports uncollected apart", async () => {
    const body = (await ctx.api.get(`/api/finance/month?month=2026-12&date=${DATE}`).expect(200)).body;
    expect(body.running).toBe(true);
    expect(body.elapsed_days).toBe(4);
    expect(body.money_in).toEqual({
      cash_cents: 35000,
      gcash_cents: 20000,
      total_cents: 55000,
      count: 3,
      uncollected_cents: 17500,
      uncollected_count: 2,
    });
    // Every unpaid order before today, any month, oldest first; today's tab is left to the POS.
    expect(body.uncollected.map((s) => s.total_cents)).toEqual([4000, 15000]);
  });

  it("sums money out by kind and nets it against collected money in", async () => {
    const body = (await ctx.api.get(`/api/finance/month?month=2026-12&date=${DATE}`).expect(200)).body;
    expect(body.money_out.by_kind).toEqual({
      expenses_cents: 11000,
      bills_cents: 8000,
      payables_cents: 0,
      loans_cents: 0,
      salaries_cents: 5000,
    });
    expect(body.money_out.total_cents).toBe(24000);
    expect(body.net_cents).toBe(55000 - 24000);
  });

  it("merges expense categories that differ only in case or spaces", async () => {
    const body = (await ctx.api.get(`/api/finance/month?month=2026-12&date=${DATE}`).expect(200)).body;
    expect(body.expenses_by_category).toEqual([
      { category: "Ingredients", count: 1, total_cents: 6000 },
      { category: expect.stringMatching(/^gas$/i), count: 2, total_cents: 5000 },
    ]);
  });

  it("compares a running month with the same days of last month", async () => {
    const body = (await ctx.api.get(`/api/finance/month?month=2026-12&date=${DATE}`).expect(200)).body;
    expect(body.compare).toEqual({
      month: "2026-11",
      through: "2026-11-04",
      money_in_cents: 10000,
      money_out_cents: 2500,
      net_cents: 7500,
    });
  });

  it("compares a finished month with the whole previous month", async () => {
    const body = (await ctx.api.get(`/api/finance/month?month=2026-11&date=${DATE}`).expect(200)).body;
    expect(body.running).toBe(false);
    expect(body.elapsed_days).toBe(30);
    expect(body.money_in.total_cents).toBe(80000);
    expect(body.compare.through).toBe("2026-10-31");
  });

  it("zero-fills the day series with money in and out", async () => {
    const body = (await ctx.api.get(`/api/finance/month?month=2026-12&date=${DATE}`).expect(200)).body;
    expect(body.by_day).toHaveLength(31);
    expect(body.by_day[0]).toEqual({ date: "2026-12-01", in_cents: 30000, out_cents: 8000 });
    expect(body.by_day[2]).toEqual({ date: "2026-12-03", in_cents: 0, out_cents: 7000 });
  });

  it("lists paid items with no payment date and the year-to-date sales", async () => {
    const body = (await ctx.api.get(`/api/finance/month?month=2026-12&date=${DATE}`).expect(200)).body;
    expect(body.missing_paid_date).toEqual([
      { kind: "payable", id: expect.any(Number), label: "Old board", amount_cents: 3500, due_date: "2026-10-15" },
    ]);
    // Year to date through the 4th: November 800 + December 500 collected.
    expect(body.ytd_sales_cents).toBe(130000);
    // The October payable has no paid date, so October has nothing counted.
    expect(body.first_month).toBe("2026-11");
  });

  it("rejects a malformed month", async () => {
    await ctx.api.get("/api/finance/month?month=2026-13").expect(400);
  });
});

describe("dashboard upcoming dues window", () => {
  let ctx;

  beforeAll(async () => {
    ctx = await createTestContext({ seed: false });
    const bill = (name, due) =>
      ctx.db.run(
        "INSERT INTO bills (name, amount_cents, due_date, due_day, frequency, alert_days, paid) VALUES (?, 1000, ?, ?, 'monthly', 3, 0)",
        [name, due, Number(due.slice(8, 10))],
      );
    await bill("Overdue rent", "2026-11-30");
    await bill("Power soon", "2026-12-10");
    await bill("Next month", "2027-01-05");
  });

  afterAll(async () => {
    await ctx.close();
  });

  it("lists unpaid bills only when overdue or due within 7 days", async () => {
    const body = (await ctx.api.get("/api/dashboard?date=2026-12-04&month=2026-12").expect(200)).body;
    const bills = body.upcoming_dues.filter((due) => due.kind === "bill").map((due) => due.label);
    expect(bills).toEqual(["Overdue rent", "Power soon"]);
    // The memo total still covers every unpaid bill.
    expect(body.unpaid_bills_cents).toBe(3000);
  });
});
