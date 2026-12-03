import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, manilaToday } from "../dates.mjs";
import { createTestContext } from "../test-harness.mjs";

// PAYMENT DATE RULING (paid-on.mjs): money out is cash-basis by paid_at.
// An optional paid_on backdates a catch-up payment to noon of that Manila
// day; omitted or today stamps now; a future day or a bad date is refused.

const STAMP_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const BAD_DATES = ["2026-02-30", "12/01/2026", "2026-1-5", 20261201, ""];

describe("payment dates", () => {
  let ctx;
  let today;
  let past;
  let future;

  beforeAll(async () => {
    ctx = await createTestContext({ seed: false });
    today = manilaToday();
    past = addDays(today, -24);
    future = addDays(today, 1);
  });
  afterAll(async () => {
    await ctx.close();
  });

  describe("bills", () => {
    async function createBill(overrides = {}) {
      return (
        await ctx.api
          .post("/api/bills")
          .send({
            name: "Bill",
            amount_cents: 110000,
            due_date: addDays(today, -30),
            frequency: "weekly",
            ...overrides,
          })
          .expect(201)
      ).body;
    }

    async function children(id) {
      return (await ctx.api.get("/api/bills").expect(200)).body.filter(
        (row) => row.source_bill_id === id,
      );
    }

    it("mark paid with a past paid_on stamps noon that day and spawns one next cycle", async () => {
      const bill = await createBill({ name: "Weekly catch-up" });
      const res = await ctx.api
        .patch(`/api/bills/${bill.id}`)
        .send({ paid: 1, paid_on: past })
        .expect(200);
      expect(res.body.paid).toBe(1);
      expect(res.body.paid_at).toBe(`${past} 12:00:00`);
      expect(await children(bill.id)).toHaveLength(1);
    });

    it("paid_on of today (or omitted) stamps now", async () => {
      const a = await createBill({ name: "Today explicit" });
      const b = await createBill({ name: "Today omitted" });
      const explicit = await ctx.api
        .patch(`/api/bills/${a.id}`)
        .send({ paid: 1, paid_on: today })
        .expect(200);
      const omitted = await ctx.api
        .patch(`/api/bills/${b.id}`)
        .send({ paid: 1 })
        .expect(200);
      for (const row of [explicit.body, omitted.body]) {
        expect(row.paid_at).toMatch(STAMP_RE);
        expect(row.paid_at.slice(0, 10)).toBe(today);
      }
    });

    it("refuses a future or invalid paid_on and leaves the bill unpaid", async () => {
      const bill = await createBill({ name: "Refused" });
      const res = await ctx.api
        .patch(`/api/bills/${bill.id}`)
        .send({ paid: 1, paid_on: future })
        .expect(400);
      expect(res.body.error).toMatch(/after today/);
      for (const bad of BAD_DATES) {
        await ctx.api
          .patch(`/api/bills/${bill.id}`)
          .send({ paid: 1, paid_on: bad })
          .expect(400);
      }
      const after = (await ctx.api.get(`/api/bills/${bill.id}`).expect(200)).body;
      expect(after).toMatchObject({ paid: 0, paid_at: null });
      expect(await children(bill.id)).toHaveLength(0);
    });

    it("paid_on on an unpaid bill without paid: 1 is a 400", async () => {
      const bill = await createBill({ name: "No paid flag" });
      await ctx.api.patch(`/api/bills/${bill.id}`).send({ paid_on: past }).expect(400);
      await ctx.api
        .patch(`/api/bills/${bill.id}`)
        .send({ paid: 0, paid_on: past })
        .expect(400);
    });

    it("POST paid: 1 accepts paid_on", async () => {
      const bill = await createBill({ name: "Created paid", paid: 1, paid_on: past });
      expect(bill.paid_at).toBe(`${past} 12:00:00`);
      await ctx.api
        .post("/api/bills")
        .send({ name: "X", amount_cents: 1, due_date: today, paid: 1, paid_on: future })
        .expect(400);
      await ctx.api
        .post("/api/bills")
        .send({ name: "X", amount_cents: 1, due_date: today, paid_on: past })
        .expect(400);
    });

    it("editing a paid bill keeps paid_at unless paid_on is sent", async () => {
      const bill = await createBill({ name: "Keep history" });
      const paid = (
        await ctx.api
          .patch(`/api/bills/${bill.id}`)
          .send({ paid: 1, paid_on: past })
          .expect(200)
      ).body;
      const edited = await ctx.api
        .patch(`/api/bills/${bill.id}`)
        .send({
          name: "Keep history renamed",
          amount_cents: 120000,
          due_date: paid.due_date,
          frequency: paid.frequency,
          end_date: null,
          alert_days: 4,
          paid: 1,
        })
        .expect(200);
      expect(edited.body.paid_at).toBe(`${past} 12:00:00`);
      expect(edited.body.name).toBe("Keep history renamed");
    });

    it("re-dating a paid bill moves paid_at; the same day keeps the stamp", async () => {
      const bill = await createBill({ name: "Re-date" });
      await ctx.api.patch(`/api/bills/${bill.id}`).send({ paid: 1 }).expect(200);
      const stamped = (await ctx.api.get(`/api/bills/${bill.id}`)).body.paid_at;
      const same = await ctx.api
        .patch(`/api/bills/${bill.id}`)
        .send({ paid_on: today })
        .expect(200);
      expect(same.body.paid_at).toBe(stamped);
      const moved = await ctx.api
        .patch(`/api/bills/${bill.id}`)
        .send({ paid_on: past })
        .expect(200);
      expect(moved.body.paid_at).toBe(`${past} 12:00:00`);
      expect(await children(bill.id)).toHaveLength(1);
    });

    it("sets the date on a paid bill with no paid_at without spawning a new cycle", async () => {
      const info = await ctx.db.run(
        "INSERT INTO bills (name, amount_cents, due_date, due_day, frequency, alert_days, paid, paid_at) VALUES (?, ?, ?, ?, ?, ?, 1, NULL) returning id",
        ["Legacy paid", 50000, "2026-11-30", 30, "monthly", 3],
      );
      const id = info.lastInsertRowid;
      await ctx.db.run("UPDATE bills SET series_id = ? WHERE id = ?", [id, id]);

      const res = await ctx.api
        .patch(`/api/bills/${id}`)
        .send({ paid_on: "2026-11-30" })
        .expect(200);
      expect(res.body).toMatchObject({ paid: 1, paid_at: "2026-11-30 12:00:00" });
      expect(await children(id)).toHaveLength(0);
    });

    it("re-dating a paid recurring bill never duplicates its next cycle", async () => {
      const bill = await createBill({ name: "One child" });
      await ctx.api
        .patch(`/api/bills/${bill.id}`)
        .send({ paid: 1, paid_on: past })
        .expect(200);
      await ctx.api
        .patch(`/api/bills/${bill.id}`)
        .send({ paid: 1, paid_on: addDays(past, 1) })
        .expect(200);
      await ctx.api.patch(`/api/bills/${bill.id}`).send({ paid_on: past }).expect(200);
      expect(await children(bill.id)).toHaveLength(1);
    });

    it("unpaying a backdated payment clears paid_at and removes the untouched next cycle", async () => {
      const bill = await createBill({ name: "Undo backdate" });
      await ctx.api
        .patch(`/api/bills/${bill.id}`)
        .send({ paid: 1, paid_on: past })
        .expect(200);
      const res = await ctx.api.patch(`/api/bills/${bill.id}`).send({ paid: 0 }).expect(200);
      expect(res.body).toMatchObject({ paid: 0, paid_at: null });
      expect(await children(bill.id)).toHaveLength(0);
    });

    it("keeps the due_day anchor when an edit re-sends the same due_date", async () => {
      const head = await createBill({
        name: "Month end",
        due_date: "2027-01-31",
        frequency: "monthly",
      });
      await ctx.api.patch(`/api/bills/${head.id}`).send({ paid: 1 }).expect(200);
      const [feb] = await children(head.id);
      expect(feb).toMatchObject({ due_date: "2027-02-28", due_day: 31 });

      const renamed = await ctx.api
        .patch(`/api/bills/${feb.id}`)
        .send({
          name: "Month end (renamed)",
          amount_cents: feb.amount_cents,
          due_date: "2027-02-28",
          frequency: "monthly",
          end_date: null,
          alert_days: feb.alert_days,
        })
        .expect(200);
      expect(renamed.body.due_day).toBe(31);

      await ctx.api.patch(`/api/bills/${feb.id}`).send({ paid: 1 }).expect(200);
      const [march] = await children(feb.id);
      expect(march).toMatchObject({ due_date: "2027-03-31", due_day: 31 });

      // A real date change still re-anchors.
      const moved = await ctx.api
        .patch(`/api/bills/${march.id}`)
        .send({ due_date: "2027-03-15" })
        .expect(200);
      expect(moved.body.due_day).toBe(15);
    });
  });

  describe("payables", () => {
    async function createPayable(overrides = {}) {
      return (
        await ctx.api
          .post("/api/payables")
          .send({
            label: "Supplier",
            amount_cents: 54000,
            due_date: addDays(today, -10),
            ...overrides,
          })
          .expect(201)
      ).body;
    }

    it("mark paid with a past paid_on stamps noon that day; today stamps now", async () => {
      const a = await createPayable();
      const b = await createPayable();
      const backdated = await ctx.api
        .patch(`/api/payables/${a.id}`)
        .send({ paid: 1, paid_on: past })
        .expect(200);
      expect(backdated.body.paid_at).toBe(`${past} 12:00:00`);
      const now = await ctx.api
        .patch(`/api/payables/${b.id}`)
        .send({ paid: 1, paid_on: today })
        .expect(200);
      expect(now.body.paid_at).toMatch(STAMP_RE);
      expect(now.body.paid_at.slice(0, 10)).toBe(today);
    });

    it("refuses a future or invalid paid_on", async () => {
      const payable = await createPayable();
      await ctx.api
        .patch(`/api/payables/${payable.id}`)
        .send({ paid: 1, paid_on: future })
        .expect(400);
      for (const bad of BAD_DATES) {
        await ctx.api
          .patch(`/api/payables/${payable.id}`)
          .send({ paid: 1, paid_on: bad })
          .expect(400);
      }
      await ctx.api
        .patch(`/api/payables/${payable.id}`)
        .send({ paid_on: past })
        .expect(400);
      const after = (await ctx.api.get(`/api/payables/${payable.id}`)).body;
      expect(after).toMatchObject({ paid: 0, paid_at: null });
    });

    it("editing a paid payable keeps paid_at", async () => {
      const payable = await createPayable({ paid: 1, paid_on: past });
      expect(payable.paid_at).toBe(`${past} 12:00:00`);
      const edited = await ctx.api
        .patch(`/api/payables/${payable.id}`)
        .send({ label: "Renamed", amount_cents: 1, due_date: payable.due_date })
        .expect(200);
      expect(edited.body.paid_at).toBe(`${past} 12:00:00`);
    });

    it("sets the date on a paid payable with no paid_at", async () => {
      const info = await ctx.db.run(
        "INSERT INTO payables (label, amount_cents, due_date, paid, paid_at) VALUES (?, ?, ?, 1, NULL) returning id",
        ["Legacy", 1000, "2026-11-10"],
      );
      const res = await ctx.api
        .patch(`/api/payables/${info.lastInsertRowid}`)
        .send({ paid_on: "2026-11-10" })
        .expect(200);
      expect(res.body).toMatchObject({ paid: 1, paid_at: "2026-11-10 12:00:00" });
    });
  });

  describe("salaries", () => {
    it("POST accepts a past paid_on, stamps now without one, refuses future/invalid", async () => {
      const backdated = await ctx.api
        .post("/api/salaries")
        .send({ name: "Ana", amount_cents: 500000, paid_on: past })
        .expect(201);
      expect(backdated.body.paid_at).toBe(`${past} 12:00:00`);

      const now = await ctx.api
        .post("/api/salaries")
        .send({ name: "Ben", amount_cents: 500000 })
        .expect(201);
      expect(now.body.paid_at.slice(0, 10)).toBe(today);

      await ctx.api
        .post("/api/salaries")
        .send({ name: "Cy", amount_cents: 1, paid_on: future })
        .expect(400);
      for (const bad of BAD_DATES) {
        await ctx.api
          .post("/api/salaries")
          .send({ name: "Cy", amount_cents: 1, paid_on: bad })
          .expect(400);
      }
    });

    it("PATCH keeps paid_at unless paid_on is sent", async () => {
      const salary = (
        await ctx.api
          .post("/api/salaries")
          .send({ name: "Dee", amount_cents: 1000, paid_on: past })
          .expect(201)
      ).body;
      const renamed = await ctx.api
        .patch(`/api/salaries/${salary.id}`)
        .send({ note: "fixed note" })
        .expect(200);
      expect(renamed.body.paid_at).toBe(`${past} 12:00:00`);
      const moved = await ctx.api
        .patch(`/api/salaries/${salary.id}`)
        .send({ paid_on: addDays(past, 1) })
        .expect(200);
      expect(moved.body.paid_at).toBe(`${addDays(past, 1)} 12:00:00`);
      await ctx.api
        .patch(`/api/salaries/${salary.id}`)
        .send({ paid_on: future })
        .expect(400);
    });
  });

  describe("loans", () => {
    async function createLoan(overrides = {}) {
      return (
        await ctx.api
          .post("/api/loans")
          .send({
            lender: "Lender",
            principal_cents: 100000,
            installment_cents: 30000,
            due_date: "2027-01-31",
            ...overrides,
          })
          .expect(201)
      ).body;
    }

    it("payment paid_on backdates the payment row; future/invalid are refused without touching the balance", async () => {
      const loan = await createLoan();
      const res = await ctx.api
        .post(`/api/loans/${loan.id}/payments`)
        .send({ amount_cents: 10000, paid_on: past })
        .expect(201);
      expect(res.body.payment.paid_at).toBe(`${past} 12:00:00`);

      await ctx.api
        .post(`/api/loans/${loan.id}/payments`)
        .send({ amount_cents: 10000, paid_on: future })
        .expect(400);
      for (const bad of BAD_DATES) {
        await ctx.api
          .post(`/api/loans/${loan.id}/payments`)
          .send({ amount_cents: 10000, paid_on: bad })
          .expect(400);
      }
      const now = await ctx.api
        .post(`/api/loans/${loan.id}/payments`)
        .send({ amount_cents: 5000 })
        .expect(201);
      expect(now.body.payment.paid_at.slice(0, 10)).toBe(today);

      const after = (await ctx.api.get(`/api/loans/${loan.id}`)).body;
      expect(after.balance_cents).toBe(85000);
      expect(after.payment_count).toBe(2);
    });

    it("exposes cycle_paid_cents and amount_due_cents on loan rows, capped at the balance", async () => {
      const loan = await createLoan({ principal_cents: 50000, installment_cents: 30000 });
      expect(loan).toMatchObject({ cycle_paid_cents: 0, amount_due_cents: 30000 });

      await ctx.api
        .post(`/api/loans/${loan.id}/payments`)
        .send({ amount_cents: 10000 })
        .expect(201);
      const list = (await ctx.api.get("/api/loans").expect(200)).body;
      const row = list.find((entry) => entry.id === loan.id);
      expect(row).toMatchObject({
        balance_cents: 40000,
        cycle_paid_cents: 10000,
        amount_due_cents: 20000,
      });

      // Covering the cycle advances it; the next due is capped at the balance.
      await ctx.api
        .post(`/api/loans/${loan.id}/payments`)
        .send({ amount_cents: 20000 })
        .expect(201);
      const capped = (await ctx.api.get(`/api/loans/${loan.id}`)).body;
      expect(capped.balance_cents).toBe(20000);
      expect(capped.amount_due_cents).toBe(20000);
    });

    it("keeps the due_day anchor when an edit re-sends the same due_date", async () => {
      const loan = await createLoan({ lender: "Anchor", principal_cents: 300000 });
      await ctx.api
        .post(`/api/loans/${loan.id}/payments`)
        .send({ amount_cents: 30000 })
        .expect(201);
      const feb = (await ctx.api.get(`/api/loans/${loan.id}`)).body;
      expect(feb).toMatchObject({ due_date: "2027-02-28", due_day: 31 });

      const renamed = await ctx.api
        .patch(`/api/loans/${loan.id}`)
        .send({
          lender: "Anchor renamed",
          installment_cents: 30000,
          due_date: "2027-02-28",
          frequency: "monthly",
          end_date: null,
          alert_days: 3,
        })
        .expect(200);
      expect(renamed.body.due_day).toBe(31);

      await ctx.api
        .post(`/api/loans/${loan.id}/payments`)
        .send({ amount_cents: 30000 })
        .expect(201);
      const march = (await ctx.api.get(`/api/loans/${loan.id}`)).body;
      expect(march).toMatchObject({ due_date: "2027-03-31", due_day: 31 });

      const moved = await ctx.api
        .patch(`/api/loans/${loan.id}`)
        .send({ due_date: "2027-04-15" })
        .expect(200);
      expect(moved.body).toMatchObject({ due_date: "2027-04-15", due_day: 15 });
    });
  });
});
