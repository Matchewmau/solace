import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { addDays, manilaToday } from "../dates.mjs";
import { createPgliteAdapter } from "../db/pglite.mjs";
import { listMigrations, migrationBody } from "../db/migrations.mjs";
import { cyclesDue } from "../overdue.mjs";
import { createTestContext } from "../test-harness.mjs";

const DATE = "2026-12-04";

describe("cyclesDue (missed recurring cycles)", () => {
  const monthly = { frequency: "monthly", dueDay: 5, endDate: null, today: DATE };

  it("counts every monthly due date up to today", () => {
    expect(cyclesDue({ ...monthly, dueDate: "2026-09-05" })).toBe(3);
    expect(cyclesDue({ ...monthly, dueDate: "2026-11-05" })).toBe(1);
  });

  it("counts a cycle due today, and a future cycle as one installment", () => {
    expect(cyclesDue({ ...monthly, dueDate: "2026-12-04", dueDay: 4 })).toBe(1);
    expect(cyclesDue({ ...monthly, dueDate: "2026-12-20", dueDay: 20 })).toBe(1);
    expect(cyclesDue({ ...monthly, dueDate: "2026-11-04", dueDay: 4 })).toBe(2);
  });

  it("stops at the inclusive end date", () => {
    expect(cyclesDue({ ...monthly, dueDate: "2026-08-05", endDate: "2026-09-05" })).toBe(2);
  });

  it("steps weekly series 7 days and keeps the monthly anchor day", () => {
    expect(
      cyclesDue({ frequency: "weekly", dueDay: 13, dueDate: "2026-11-13", endDate: null, today: DATE }),
    ).toBe(4);
    // Jan 31 -> Feb 28 -> Mar 31: three cycles by Mar 31.
    expect(
      cyclesDue({ frequency: "monthly", dueDay: 31, dueDate: "2026-01-31", endDate: null, today: "2026-03-31" }),
    ).toBe(3);
  });
});

describe("missed cycles in dues", () => {
  let ctx;

  beforeAll(async () => {
    ctx = await createTestContext({ seed: false });
  });
  afterAll(async () => {
    await ctx.close();
  });

  it("shows a bill unpaid for three cycles as three amounts owed", async () => {
    await ctx.api
      .post("/api/bills")
      .send({ name: "Rent", amount_cents: 500000, due_date: "2026-09-05", frequency: "monthly" })
      .expect(201);

    const dash = (await ctx.api.get(`/api/dashboard?date=${DATE}&month=2026-12`).expect(200)).body;
    const rent = dash.upcoming_dues.find((due) => due.label === "Rent");
    expect(rent).toMatchObject({
      kind: "bill",
      amount_cents: 1500000,
      cycles: 3,
      installment_cents: 500000,
      overdue: true,
    });
    expect(dash.unpaid_bills_cents).toBe(1500000);

    const alerts = (await ctx.api.get(`/api/due-alerts?date=${DATE}`).expect(200)).body.alerts;
    expect(alerts.find((a) => a.label === "Rent")).toMatchObject({
      amount_cents: 1500000,
      cycles: 3,
      installment_cents: 500000,
    });
  });

  it("drops one cycle each time the oldest occurrence is paid", async () => {
    const [rent] = (await ctx.api.get("/api/bills?paid=0").expect(200)).body.filter(
      (b) => b.name === "Rent",
    );
    await ctx.api.patch(`/api/bills/${rent.id}`).send({ paid: 1 }).expect(200);
    const dash = (await ctx.api.get(`/api/dashboard?date=${DATE}&month=2026-12`).expect(200)).body;
    expect(dash.upcoming_dues.find((due) => due.label === "Rent")).toMatchObject({
      amount_cents: 1000000,
      cycles: 2,
    });
  });

  it("annotates the bills ledger with cycles_due and total_due_cents", async () => {
    // Weekly, so the count does not depend on what today's date is.
    const today = manilaToday();
    await ctx.api
      .post("/api/bills")
      .send({ name: "Ice", amount_cents: 1000, due_date: addDays(today, -15), frequency: "weekly" })
      .expect(201);
    const list = (await ctx.api.get("/api/bills").expect(200)).body;
    const ice = list.find((b) => b.name === "Ice");
    expect(ice).toMatchObject({ cycles_due: 3, total_due_cents: 3000 });
    const paid = list.find((b) => b.name === "Rent" && b.paid === 1);
    expect(paid).toMatchObject({ cycles_due: 0, total_due_cents: 0 });
  });

  it("adds missed loan installments to what is left of the current cycle", async () => {
    const loan = (
      await ctx.api
        .post("/api/loans")
        .send({
          lender: "Bank",
          principal_cents: 100000,
          installment_cents: 10000,
          due_date: "2026-09-05",
          frequency: "monthly",
        })
        .expect(201)
    ).body;
    // A partial payment toward the September cycle.
    await ctx.api
      .post(`/api/loans/${loan.id}/payments`)
      .send({ amount_cents: 4000, paid_on: "2026-09-05" })
      .expect(201);
    const alerts = (await ctx.api.get(`/api/due-alerts?date=${DATE}`).expect(200)).body.alerts;
    expect(alerts.find((a) => a.label === "Bank")).toMatchObject({
      amount_cents: 6000 + 2 * 10000,
      cycles: 3,
      installment_cents: 10000,
    });
    const dash = (await ctx.api.get(`/api/dashboard?date=${DATE}&month=2026-12`).expect(200)).body;
    expect(dash.upcoming_dues.find((due) => due.label === "Bank")).toMatchObject({
      amount_cents: 26000,
      cycles: 3,
    });
  });

  it("never asks for more than the loan balance", async () => {
    await ctx.api
      .post("/api/loans")
      .send({
        lender: "Cousin",
        principal_cents: 15000,
        installment_cents: 10000,
        due_date: "2026-09-05",
        frequency: "monthly",
      })
      .expect(201);
    const alerts = (await ctx.api.get(`/api/due-alerts?date=${DATE}`).expect(200)).body.alerts;
    expect(alerts.find((a) => a.label === "Cousin")).toMatchObject({ amount_cents: 15000, cycles: 3 });
    const list = (await ctx.api.get("/api/loans").expect(200)).body;
    expect(list.find((l) => l.lender === "Cousin").total_due_cents).toBe(15000);
  });
});

describe("loan payment reversal", () => {
  let ctx;

  beforeAll(async () => {
    ctx = await createTestContext({ seed: false });
  });
  afterAll(async () => {
    await ctx.close();
  });

  async function newLoan(overrides = {}) {
    return (
      await ctx.api
        .post("/api/loans")
        .send({
          lender: "Lender",
          principal_cents: 50000,
          installment_cents: 10000,
          due_date: "2026-01-31",
          frequency: "monthly",
          ...overrides,
        })
        .expect(201)
    ).body;
  }
  const pay = async (id, amount, paidOn = "2026-01-20") =>
    (await ctx.api.post(`/api/loans/${id}/payments`).send({ amount_cents: amount, paid_on: paidOn }).expect(201))
      .body.payment;
  const reverse = (loanId, paymentId) => ctx.api.delete(`/api/loans/${loanId}/payments/${paymentId}`);
  const state = (loan) => ({
    balance_cents: loan.balance_cents,
    cycle_paid_cents: loan.cycle_paid_cents,
    due_date: loan.due_date,
    due_day: loan.due_day,
  });

  it("undoes a partial payment", async () => {
    const loan = await newLoan();
    const payment = await pay(loan.id, 3000);
    const res = await reverse(loan.id, payment.id).expect(200);
    expect(state(res.body)).toEqual(state(loan));
    expect(res.body.payment_count).toBe(0);
    expect((await ctx.api.get(`/api/loans/${loan.id}/payments`).expect(200)).body).toEqual([]);
  });

  it("steps the due date back over every cycle the payment finished", async () => {
    const loan = await newLoan();
    await pay(loan.id, 4000);
    const big = await pay(loan.id, 21000); // 25000 paid: Jan and Feb covered, 5000 into March
    const after = (await ctx.api.get(`/api/loans/${loan.id}`).expect(200)).body;
    expect(state(after)).toMatchObject({ due_date: "2026-03-31", cycle_paid_cents: 5000, due_day: 31 });
    const res = await reverse(loan.id, big.id).expect(200);
    expect(state(res.body)).toEqual({ ...state(loan), balance_cents: 46000, cycle_paid_cents: 4000 });
  });

  it("reverses an older payment, leaving later ones in place", async () => {
    const loan = await newLoan();
    const first = await pay(loan.id, 10000); // finishes January
    await pay(loan.id, 3000);
    const res = await reverse(loan.id, first.id).expect(200);
    expect(state(res.body)).toEqual({
      balance_cents: 47000,
      cycle_paid_cents: 3000,
      due_date: "2026-01-31",
      due_day: 31,
    });
    expect(res.body.payment_count).toBe(1);
  });

  it("restores the cycle progress a payoff reset", async () => {
    const loan = await newLoan({ principal_cents: 20000 });
    await pay(loan.id, 4000);
    const payoff = await pay(loan.id, 16000);
    const settled = (await ctx.api.get(`/api/loans/${loan.id}`).expect(200)).body;
    expect(settled).toMatchObject({ balance_cents: 0, cycle_paid_cents: 0 });
    const res = await reverse(loan.id, payoff.id).expect(200);
    expect(state(res.body)).toEqual({ ...state(loan), balance_cents: 16000, cycle_paid_cents: 4000 });
  });

  it("takes the reversed payment out of the month it was paid in", async () => {
    const loan = await newLoan({ lender: "Month check" });
    const payment = await pay(loan.id, 7000, "2025-06-10");
    const before = (await ctx.api.get("/api/finance/month?month=2025-06").expect(200)).body;
    expect(before.money_out.by_kind.loans_cents).toBe(7000);
    await reverse(loan.id, payment.id).expect(200);
    const after = (await ctx.api.get("/api/finance/month?month=2025-06").expect(200)).body;
    expect(after.money_out.by_kind.loans_cents).toBe(0);
  });

  it("404s for an unknown payment or one from another loan", async () => {
    const a = await newLoan();
    const b = await newLoan();
    const payment = await pay(a.id, 1000);
    await reverse(b.id, payment.id).expect(404);
    await reverse(a.id, 999999).expect(404);
    await reverse(999999, payment.id).expect(404);
    await reverse(a.id, "abc").expect(404);
    // Nothing changed on either loan.
    expect((await ctx.api.get(`/api/loans/${a.id}`).expect(200)).body.balance_cents).toBe(49000);
    expect((await ctx.api.get(`/api/loans/${b.id}`).expect(200)).body.balance_cents).toBe(50000);
  });
});

describe("owner money in and out", () => {
  let ctx;

  beforeAll(async () => {
    ctx = await createTestContext({ seed: false });
    await ctx.db.run(
      "INSERT INTO sales (total_cents, payment, paid, created_at, paid_at) VALUES (20000, 'cash', 1, '2026-11-10 15:00:00', '2026-11-10 15:00:00')",
    );
    await ctx.db.run(
      "INSERT INTO expenses (date, category, amount_cents) VALUES ('2026-11-11', 'Gas', 5000)",
    );
  });
  afterAll(async () => {
    await ctx.close();
  });

  it("records top-ups and withdrawals and validates them", async () => {
    const top = await ctx.api
      .post("/api/owner-entries")
      .send({ kind: "top_up", amount_cents: 100000, date: "2026-11-01", note: " float " })
      .expect(201);
    expect(top.body).toMatchObject({ kind: "top_up", amount_cents: 100000, date: "2026-11-01", note: "float" });
    await ctx.api
      .post("/api/owner-entries")
      .send({ kind: "withdrawal", amount_cents: 30000, date: "2026-11-20" })
      .expect(201);

    const bad = [
      { kind: "loan", amount_cents: 1, date: "2026-11-01" },
      { kind: "top_up", amount_cents: 0, date: "2026-11-01" },
      { kind: "top_up", amount_cents: 1.5, date: "2026-11-01" },
      { kind: "top_up", amount_cents: 100, date: "2026-02-30" },
      { kind: "top_up", amount_cents: 100, date: addDays(manilaToday(), 1) },
      { kind: "top_up", amount_cents: 100, date: "2026-11-01", note: 5 },
    ];
    for (const body of bad) {
      await ctx.api.post("/api/owner-entries").send(body).expect(400);
    }
    const list = (await ctx.api.get("/api/owner-entries?month=2026-11").expect(200)).body;
    expect(list.map((e) => e.kind)).toEqual(["withdrawal", "top_up"]);
    await ctx.api.get("/api/owner-entries?month=2026-13").expect(400);
  });

  it("shows owner money on its own line, never in money in, money out or net", async () => {
    const month = (await ctx.api.get("/api/finance/month?month=2026-11&date=2026-12-04").expect(200)).body;
    expect(month.money_in.total_cents).toBe(20000);
    expect(month.money_out.total_cents).toBe(5000);
    expect(month.net_cents).toBe(15000);
    expect(month.owner).toMatchObject({
      top_ups_cents: 100000,
      withdrawals_cents: 30000,
      net_cents: 70000,
      count: 2,
    });
    expect(month.owner.entries.map((e) => e.date)).toEqual(["2026-11-01", "2026-11-20"]);
    expect(month.by_day.find((d) => d.date === "2026-11-01")).toEqual({
      date: "2026-11-01",
      in_cents: 0,
      out_cents: 0,
    });

    const dash = (await ctx.api.get("/api/dashboard?date=2026-11-20&month=2026-11").expect(200)).body;
    expect(dash.income_month.total_cents).toBe(20000);
    expect(dash.money_out_month_cents).toBe(5000);
    expect(dash.net_month_cents).toBe(15000);

    const other = (await ctx.api.get("/api/finance/month?month=2026-10&date=2026-12-04").expect(200)).body;
    expect(other.owner).toMatchObject({ top_ups_cents: 0, withdrawals_cents: 0, count: 0, entries: [] });
  });

  it("deletes an entry", async () => {
    const [entry] = (await ctx.api.get("/api/owner-entries?month=2026-11").expect(200)).body;
    await ctx.api.delete(`/api/owner-entries/${entry.id}`).expect(204);
    await ctx.api.delete(`/api/owner-entries/${entry.id}`).expect(404);
    const month = (await ctx.api.get("/api/finance/month?month=2026-11&date=2026-12-04").expect(200)).body;
    expect(month.owner.count).toBe(1);
  });

  it("requires a session", async () => {
    await ctx.anon.get("/api/owner-entries").expect(401);
    await ctx.anon.post("/api/owner-entries").send({ kind: "top_up", amount_cents: 1 }).expect(401);
  });
});

describe("sales.paid_at", () => {
  let ctx;
  let itemId;

  beforeAll(async () => {
    ctx = await createTestContext();
    itemId = (
      await ctx.db.get(
        "SELECT m.id FROM menu_items m JOIN categories c ON c.id = m.category_id WHERE m.active = 1 AND c.has_variants = 0 ORDER BY m.id LIMIT 1",
      )
    ).id;
  });
  afterAll(async () => {
    await ctx.close();
  });

  const ring = async (paid) =>
    (
      await ctx.api
        .post("/api/sales")
        .send({ payment: "cash", paid, items: [{ menu_item_id: itemId, qty: 1 }] })
        .expect(201)
    ).body;

  it("is stamped when a sale is rung up paid, and null while unpaid", async () => {
    const paid = await ring(1);
    expect(paid.paid_at).toBe(paid.created_at);
    const open = await ring(0);
    expect(open.paid_at).toBeNull();
  });

  it("is set when an order becomes paid and cleared when unpaid", async () => {
    const open = await ring(0);
    const paid = (await ctx.api.patch(`/api/sales/${open.id}`).send({ paid: 1 }).expect(200)).body;
    expect(paid.paid_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(paid.paid_at >= paid.created_at).toBe(true);
    // Staying paid (e.g. tender recorded later) keeps the stamp.
    const again = (
      await ctx.api.patch(`/api/sales/${open.id}`).send({ received_cents: paid.total_cents }).expect(200)
    ).body;
    expect(again.paid_at).toBe(paid.paid_at);
    const unpaid = (await ctx.api.patch(`/api/sales/${open.id}`).send({ paid: 0 }).expect(200)).body;
    expect(unpaid.paid_at).toBeNull();
  });

  it("accepts paid_on for an order collected late, within limits", async () => {
    const { id } = await ctx.db.get(
      "INSERT INTO sales (total_cents, payment, paid, created_at) VALUES (9000, 'cash', 0, '2025-11-30 20:00:00') returning id",
    );
    await ctx.api.patch(`/api/sales/${id}`).send({ paid: 1, paid_on: "2025-11-29" }).expect(400);
    await ctx.api.patch(`/api/sales/${id}`).send({ paid: 0, paid_on: "2025-12-02" }).expect(400);
    await ctx.api.patch(`/api/sales/${id}`).send({ paid: 1, paid_on: addDays(manilaToday(), 1) }).expect(400);
    // Collected on the day it was rung up: never stamped before the sale.
    const sameDay = (
      await ctx.api.patch(`/api/sales/${id}`).send({ paid: 1, paid_on: "2025-11-30" }).expect(200)
    ).body;
    expect(sameDay.paid_at).toBe("2025-11-30 20:00:00");
    const redated = (
      await ctx.api.patch(`/api/sales/${id}`).send({ paid: 1, paid_on: "2025-12-02" }).expect(200)
    ).body;
    expect(redated.paid_at).toBe("2025-12-02 12:00:00");
  });

  it("counts money in on the month a tab was paid, not rung up", async () => {
    // The sale above: rung up 2025-11-30, paid 2025-12-02.
    const nov = (await ctx.api.get("/api/finance/month?month=2025-11&date=2026-12-04").expect(200)).body;
    const dec = (await ctx.api.get("/api/finance/month?month=2025-12&date=2026-12-04").expect(200)).body;
    expect(nov.money_in.total_cents).toBe(0);
    expect(nov.money_in.uncollected_cents).toBe(0);
    expect(dec.money_in).toMatchObject({ total_cents: 9000, cash_cents: 9000, count: 1 });
    expect(dec.by_day.find((d) => d.date === "2025-12-02").in_cents).toBe(9000);
    expect(dec.ytd_sales_cents).toBe(9000);
  });

  it("falls back to created_at for paid rows without a paid_at", async () => {
    await ctx.db.run(
      "INSERT INTO sales (total_cents, payment, paid, created_at) VALUES (1200, 'gcash', 1, '2025-10-15 15:00:00')",
    );
    const oct = (await ctx.api.get("/api/finance/month?month=2025-10&date=2026-12-04").expect(200)).body;
    expect(oct.money_in).toMatchObject({ total_cents: 1200, gcash_cents: 1200, count: 1 });
  });
});

describe("migration 0004", () => {
  it("backfills paid_at from created_at for paid sales and is idempotent", async () => {
    const pg = new PGlite();
    const db = createPgliteAdapter(pg);
    try {
      const migrations = listMigrations();
      const index = migrations.findIndex((m) => m.name === "0004_finance_accuracy.sql");
      expect(index).toBeGreaterThan(0);
      for (const migration of migrations.slice(0, index)) {
        await db.exec(migrationBody(migration.sql));
      }
      await db.run(
        "INSERT INTO sales (total_cents, payment, paid, daily_seq, created_at) VALUES (100, 'cash', 1, 1, '2026-11-10 15:00:00'), (200, 'cash', 0, 2, '2026-11-10 16:00:00')",
      );
      const sql = migrations[index].sql;
      await db.exec(sql);
      await db.exec(sql); // a second run (e.g. pasted twice) changes nothing
      const rows = await db.all("SELECT paid, paid_at FROM sales ORDER BY id");
      expect(rows).toEqual([
        { paid: 1, paid_at: "2026-11-10 15:00:00" },
        { paid: 0, paid_at: null },
      ]);
      const ledger = await db.all("SELECT name FROM schema_migrations WHERE name = '0004_finance_accuracy.sql'");
      expect(ledger).toHaveLength(1);
      await expect(
        db.run("INSERT INTO owner_entries (kind, amount_cents, date) VALUES ('gift', 1, '2026-11-01')"),
      ).rejects.toThrow();
      await expect(
        db.run("UPDATE sales SET paid_at = 'yesterday' WHERE paid = 1"),
      ).rejects.toThrow();
    } finally {
      await db.close();
    }
  });
});
