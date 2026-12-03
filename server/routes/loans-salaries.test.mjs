import { nowStamp } from "../dates.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext } from "../test-harness.mjs";

const STAMP_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

describe("loans and salaries API", () => {
  // Each source describe gets its own context so mutations and exact
  // collection assertions cannot leak between suites.
  describe("loans CRUD (Task 12)", () => {
    let ctx;

    beforeAll(async () => {
      ctx = await createTestContext({ seed: false });
    });
    afterAll(async () => {
      await ctx.close();
    });

    function loanInput(overrides = {}) {
      return {
        lender: "BDO",
        principal_cents: 100000,
        balance_cents: 100000,
        installment_cents: 10000,
        due_day: 15,
        ...overrides,
      };
    }

    async function createLoan(overrides = {}) {
      return (
        await ctx.api
          .post("/api/loans")
          .send(loanInput(overrides))
          .expect(201)
      ).body;
    }

    it("POST creates a loan -> 201 with round-trip fields", async () => {
      const res = await ctx.api
        .post("/api/loans")
        .send(loanInput({ lender: "Metrobank" }))
        .expect(201);
      expect(res.body).toMatchObject({
        lender: "Metrobank",
        principal_cents: 100000,
        balance_cents: 100000,
        installment_cents: 10000,
        due_day: 15,
      });
      expect(res.body.id).toEqual(expect.any(Number));
    });

    it("POST validates: lender, principal/balance/installment, due_day -> 400 {error}", async () => {
      const bad = [
        {},
        { principal_cents: 100, balance_cents: 100, installment_cents: 10, due_day: 5 },
        { lender: "  ", principal_cents: 100, balance_cents: 100, installment_cents: 10, due_day: 5 },
        { lender: "X", principal_cents: -1, balance_cents: 100, installment_cents: 10, due_day: 5 },
        { lender: "X", principal_cents: 10.5, balance_cents: 100, installment_cents: 10, due_day: 5 },
        { lender: "X", principal_cents: "100", balance_cents: 100, installment_cents: 10, due_day: 5 },
        { lender: "X", principal_cents: 100, balance_cents: -1, installment_cents: 10, due_day: 5 },
        { lender: "X", principal_cents: 100, balance_cents: 100, installment_cents: 0, due_day: 5 },
        { lender: "X", principal_cents: 100, balance_cents: 100, installment_cents: -5, due_day: 5 },
        { lender: "X", principal_cents: 100, balance_cents: 100, installment_cents: 2.5, due_day: 5 },
        { lender: "X", principal_cents: 100, balance_cents: 100, installment_cents: 10 },
        { lender: "X", principal_cents: 100, balance_cents: 100, installment_cents: 10, due_day: 0 },
        { lender: "X", principal_cents: 100, balance_cents: 100, installment_cents: 10, due_day: 32 },
        { lender: "X", principal_cents: 100, balance_cents: 100, installment_cents: 10, due_day: "15" },
      ];
      for (const body of bad) {
        const res = await ctx.api.post("/api/loans").send(body).expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }
    });

    it("POST defaults omitted balance_cents to principal_cents", async () => {
      const res = await ctx.api
        .post("/api/loans")
        .send({ lender: "Default Balance", principal_cents: 60000, installment_cents: 6000, due_day: 10 })
        .expect(201);
      expect(res.body).toMatchObject({
        lender: "Default Balance",
        principal_cents: 60000,
        balance_cents: 60000,
      });
    });

    it("installment_cents of 0 is rejected -> 400", async () => {
      const res = await ctx.api
        .post("/api/loans")
        .send(loanInput({ lender: "Zero Installment", installment_cents: 0 }))
        .expect(400);
      expect(res.body.error).toEqual(expect.any(String));
    });

    it("GET list contains created rows; GET :id round-trips; unknown -> 404", async () => {
      const created = await createLoan({ lender: "Roundtrip Lender" });
      const list = await ctx.api.get("/api/loans").expect(200);
      expect(list.body.find((row) => row.id === created.id)).toMatchObject({
        lender: "Roundtrip Lender",
      });
      const fetched = await ctx.api
        .get(`/api/loans/${created.id}`)
        .expect(200);
      expect(fetched.body).toMatchObject({ lender: "Roundtrip Lender" });
      await ctx.api.get("/api/loans/999999").expect(404);
      await ctx.api.get("/api/loans/abc").expect(404);
    });

    it("PATCH applies any subset with the same rules; bad values -> 400; unknown -> 404", async () => {
      const created = await createLoan({ lender: "Patch Lender" });
      const patched = await ctx.api
        .patch(`/api/loans/${created.id}`)
        .send({ due_day: 1, installment_cents: 5000 })
        .expect(200);
      expect(patched.body).toMatchObject({
        lender: "Patch Lender",
        principal_cents: 100000,
        balance_cents: 100000,
        installment_cents: 5000,
        due_day: 1,
      });
      for (const body of [
        { lender: "  " },
        { principal_cents: -1 },
        { balance_cents: -1 },
        { installment_cents: 0 },
        { due_day: 99 },
      ]) {
        const res = await ctx.api
          .patch(`/api/loans/${created.id}`)
          .send(body)
          .expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }
      await ctx.api
        .patch("/api/loans/999999")
        .send({ due_day: 5 })
        .expect(404);
    });

    it("?outstanding=1 returns only loans with balance_cents > 0", async () => {
      const outstanding = await createLoan({ lender: "Outstanding Lender" });
      const settled = await createLoan({
        lender: "Settled Lender",
        balance_cents: 0,
      });
      const res = await ctx.api.get("/api/loans?outstanding=1").expect(200);
      const ids = res.body.map((row) => row.id);
      expect(ids).toContain(outstanding.id);
      expect(ids).not.toContain(settled.id);
      for (const row of res.body) {
        expect(row.balance_cents).toBeGreaterThan(0);
      }
      const bad = await ctx.api.get("/api/loans?outstanding=2").expect(400);
      expect(bad.body.error).toEqual(expect.any(String));
    });

    it("includes payment_count and blocks deletes with payment history", async () => {
      const fresh = await createLoan({ lender: "Fresh Lender" });
      expect(fresh.payment_count).toBe(0);

      await ctx.api
        .post(`/api/loans/${fresh.id}/payments`)
        .send({ amount_cents: 10000 })
        .expect(201);

      const row = (await ctx.api.get(`/api/loans/${fresh.id}`).expect(200)).body;
      expect(row.payment_count).toBe(1);
      const blocked = await ctx.api.delete(`/api/loans/${fresh.id}`).expect(400);
      expect(blocked.body.error).toBe("loan has payment history");
      await ctx.api.get(`/api/loans/${fresh.id}`).expect(200);
    });

    it("deletes an untouched loan and rejects a settled one", async () => {
      const untouched = await createLoan({ lender: "Untouched Lender" });
      await ctx.api.delete(`/api/loans/${untouched.id}`).expect(204);
      await ctx.api.get(`/api/loans/${untouched.id}`).expect(404);

      const settled = await createLoan({ lender: "Settled Lender", balance_cents: 0 });
      const blocked = await ctx.api.delete(`/api/loans/${settled.id}`).expect(400);
      expect(blocked.body.error).toBe("settled loan cannot be deleted");
      await ctx.api.delete("/api/loans/999999").expect(404);
    });
  });

  describe("loan payments (Task 12)", () => {
    let ctx;

    beforeAll(async () => {
      ctx = await createTestContext({ seed: false });
    });
    afterAll(async () => {
      await ctx.close();
    });

    function loanInput(overrides = {}) {
      return {
        lender: "BDO",
        principal_cents: 100000,
        balance_cents: 100000,
        installment_cents: 10000,
        due_day: 15,
        ...overrides,
      };
    }

    async function createLoan(overrides = {}) {
      return (
        await ctx.api
          .post("/api/loans")
          .send(loanInput(overrides))
          .expect(201)
      ).body;
    }

    it("pay drops balance and history grows in one call -> 201 {payment, balance_cents}", async () => {
      const loan = await createLoan({ lender: "Paydown Lender" });
      const res = await ctx.api
        .post(`/api/loans/${loan.id}/payments`)
        .send({ amount_cents: 10000 })
        .expect(201);
      expect(res.body.balance_cents).toBe(90000);
      expect(res.body.payment).toMatchObject({
        loan_id: loan.id,
        amount_cents: 10000,
      });
      expect(res.body.payment.id).toEqual(expect.any(Number));
      expect(res.body.payment.paid_at).toMatch(STAMP_RE);
      const fetched = await ctx.api
        .get(`/api/loans/${loan.id}`)
        .expect(200);
      expect(fetched.body.balance_cents).toBe(90000);
      const history = await ctx.api
        .get(`/api/loans/${loan.id}/payments`)
        .expect(200);
      expect(history.body).toHaveLength(1);
      expect(history.body[0]).toMatchObject({
        loan_id: loan.id,
        amount_cents: 10000,
      });
    });

    it("overpay -> 400 with balance unchanged", async () => {
      const loan = await createLoan({
        lender: "Overpay Lender",
        principal_cents: 5000,
        balance_cents: 5000,
        installment_cents: 1000,
      });
      await ctx.api
        .post(`/api/loans/${loan.id}/payments`)
        .send({ amount_cents: 1000 })
        .expect(201);
      const res = await ctx.api
        .post(`/api/loans/${loan.id}/payments`)
        .send({ amount_cents: 5000 })
        .expect(400);
      expect(res.body.error).toEqual(expect.any(String));
      const fetched = await ctx.api
        .get(`/api/loans/${loan.id}`)
        .expect(200);
      expect(fetched.body.balance_cents).toBe(4000);
      const history = await ctx.api
        .get(`/api/loans/${loan.id}/payments`)
        .expect(200);
      expect(history.body).toHaveLength(1);
    });

    it("unknown loan -> 404 on POST payment and GET history", async () => {
      await ctx.api
        .post("/api/loans/999999/payments")
        .send({ amount_cents: 100 })
        .expect(404);
      await ctx.api.get("/api/loans/999999/payments").expect(404);
      await ctx.api
        .post("/api/loans/abc/payments")
        .send({ amount_cents: 100 })
        .expect(404);
    });

    it("payment amount must be a positive integer -> 400 {error}", async () => {
      const loan = await createLoan({ lender: "Amount Check Lender" });
      for (const body of [
        {},
        { amount_cents: 0 },
        { amount_cents: -100 },
        { amount_cents: 10.5 },
        { amount_cents: "100" },
      ]) {
        const res = await ctx.api
          .post(`/api/loans/${loan.id}/payments`)
          .send(body)
          .expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }
      const fetched = await ctx.api
        .get(`/api/loans/${loan.id}`)
        .expect(200);
      expect(fetched.body.balance_cents).toBe(100000);
    });

    it("history is latest-first (paid_at DESC, id DESC)", async () => {
      const loan = await createLoan({ lender: "History Lender" });
      const first = (
        await ctx.api
          .post(`/api/loans/${loan.id}/payments`)
          .send({ amount_cents: 1000 })
          .expect(201)
      ).body.payment;
      const second = (
        await ctx.api
          .post(`/api/loans/${loan.id}/payments`)
          .send({ amount_cents: 2000 })
          .expect(201)
      ).body.payment;
      const history = await ctx.api
        .get(`/api/loans/${loan.id}/payments`)
        .expect(200);
      expect(history.body.map((row) => row.id)).toEqual([second.id, first.id]);
    });
  });

  describe("recurring loans", () => {
    let ctx;

    beforeAll(async () => {
      ctx = await createTestContext({ seed: false });
    });
    afterAll(async () => {
      await ctx.close();
    });

    async function createLoan(overrides = {}) {
      return (
        await ctx.api
          .post("/api/loans")
          .send({
            lender: "Loan",
            principal_cents: 100000,
            installment_cents: 10000,
            due_date: "2026-11-05",
            ...overrides,
          })
          .expect(201)
      ).body;
    }

    async function pay(loanId, amount_cents) {
      return (
        await ctx.api
          .post(`/api/loans/${loanId}/payments`)
          .send({ amount_cents })
          .expect(201)
      ).body;
    }

    it("creates a loan with due date, frequency, end date, and alert days", async () => {
      const created = await createLoan({
        lender: "Recurring Lender",
        principal_cents: 120000,
        installment_cents: 12000,
        due_date: "2026-11-05",
        frequency: "weekly",
        end_date: "2027-01-31",
        alert_days: 7,
      });
      expect(created).toMatchObject({
        lender: "Recurring Lender",
        principal_cents: 120000,
        balance_cents: 120000,
        installment_cents: 12000,
        due_date: "2026-11-05",
        due_day: 5,
        frequency: "weekly",
        end_date: "2027-01-31",
        alert_days: 7,
      });
      expect(created.id).toEqual(expect.any(Number));
    });

    it("a payment advances a monthly due date", async () => {
      const loan = await createLoan({
        lender: "Monthly Lender",
        due_date: "2026-11-05",
        frequency: "monthly",
      });
      const result = await pay(loan.id, 10000);
      expect(result).toMatchObject({
        balance_cents: 90000,
        due_date: "2026-12-05",
      });
      expect(result.payment).toMatchObject({
        loan_id: loan.id,
        amount_cents: 10000,
      });
      expect(result.payment.paid_at).toMatch(STAMP_RE);

      const fetched = await ctx.api.get(`/api/loans/${loan.id}`).expect(200);
      expect(fetched.body).toMatchObject({
        due_date: "2026-12-05",
        due_day: 5,
      });
    });

    it("a payment advances a weekly due date", async () => {
      const loan = await createLoan({
        lender: "Weekly Lender",
        due_date: "2026-11-05",
        frequency: "weekly",
      });
      const result = await pay(loan.id, 10000);
      expect(result).toMatchObject({
        balance_cents: 90000,
        due_date: "2026-11-12",
      });
      const fetched = await ctx.api.get(`/api/loans/${loan.id}`).expect(200);
      expect(fetched.body).toMatchObject({
        due_date: "2026-11-12",
        due_day: 12,
      });
    });

    it("a payment does not advance past the inclusive end date", async () => {
      const inclusive = await createLoan({
        lender: "Inclusive End",
        due_date: "2026-11-05",
        end_date: "2026-12-05",
      });
      const atEnd = await pay(inclusive.id, 10000);
      expect(atEnd.due_date).toBe("2026-12-05");

      const past = await createLoan({
        lender: "Past End",
        due_date: "2026-11-05",
        end_date: "2026-12-04",
      });
      const stopped = await pay(past.id, 10000);
      expect(stopped.due_date).toBe("2026-11-05");

      const fetched = await ctx.api.get(`/api/loans/${past.id}`).expect(200);
      expect(fetched.body).toMatchObject({
        due_date: "2026-11-05",
        due_day: 5,
      });
    });

    it("a payment that zeroes the balance leaves the due date alone", async () => {
      const loan = await createLoan({
        lender: "Payoff Lender",
        principal_cents: 10000,
        balance_cents: 10000,
        installment_cents: 5000,
        due_date: "2026-11-05",
      });
      const result = await pay(loan.id, 10000);
      expect(result).toMatchObject({
        balance_cents: 0,
        due_date: "2026-11-05",
      });
      const fetched = await ctx.api.get(`/api/loans/${loan.id}`).expect(200);
      expect(fetched.body).toMatchObject({
        balance_cents: 0,
        due_date: "2026-11-05",
        due_day: 5,
      });
    });

    it("rejects a bad due date, frequency, alert days, or end date before due date", async () => {
      const bad = [
        { due_date: "2026-02-30" },
        { due_date: undefined },
        { frequency: "daily" },
        { frequency: "yearly" },
        { alert_days: 0 },
        { alert_days: 31 },
        { alert_days: "3" },
        { end_date: "2026-10-31" },
        { end_date: "not-a-date" },
      ];
      for (const overrides of bad) {
        const res = await ctx.api
          .post("/api/loans")
          .send({
            lender: "Bad Loan",
            principal_cents: 100,
            installment_cents: 10,
            due_date: "2026-11-01",
            ...overrides,
          })
          .expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }

      const created = await createLoan({ lender: "Patch Bad" });
      const badPatches = [
        { frequency: "daily" },
        { alert_days: 0 },
        { due_date: "nope" },
        { end_date: "2026-10-31" },
        { due_day: 99 },
      ];
      for (const overrides of badPatches) {
        const res = await ctx.api
          .patch(`/api/loans/${created.id}`)
          .send(overrides)
          .expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }
    });

    it("payment history still returns the recorded payments", async () => {
      const loan = await createLoan({ lender: "History Lender" });
      const first = (await pay(loan.id, 1000)).payment;
      const second = (await pay(loan.id, 2000)).payment;
      const history = await ctx.api
        .get(`/api/loans/${loan.id}/payments`)
        .expect(200);
      expect(history.body.map((row) => row.id)).toEqual([second.id, first.id]);
      expect(history.body.map((row) => row.amount_cents)).toEqual([2000, 1000]);
      for (const row of history.body) {
        expect(row.loan_id).toBe(loan.id);
        expect(row.paid_at).toMatch(STAMP_RE);
      }
    });
  });

  describe("salaries CRUD (Task 5)", () => {
    let ctx;

    beforeAll(async () => {
      ctx = await createTestContext({ seed: false });
    });
    afterAll(async () => {
      await ctx.close();
    });

    function stamp() {
      return nowStamp();
    }

    it("POST creates a salary with a Manila paid_at stamp", async () => {
      const before = stamp();
      const res = await ctx.api
        .post("/api/salaries")
        .send({
          name: "  Ana  ",
          amount_cents: 150000,
          note: "October payout",
          paid_at: "1999-01-01 00:00:00",
        })
        .expect(201);
      const after = stamp();
      expect(res.body).toMatchObject({
        name: "Ana",
        amount_cents: 150000,
        note: "October payout",
      });
      expect(res.body.id).toEqual(expect.any(Number));
      expect(res.body.paid_at).toMatch(STAMP_RE);
      // Server-stamped (Manila now), never the client-supplied value.
      expect(res.body.paid_at).not.toBe("1999-01-01 00:00:00");
      expect(res.body.paid_at >= before && res.body.paid_at <= after).toBe(true);
    });

    it("GET lists salaries newest first", async () => {
      const first = (
        await ctx.api
          .post("/api/salaries")
          .send({ name: "First", amount_cents: 1000 })
          .expect(201)
      ).body;
      const second = (
        await ctx.api
          .post("/api/salaries")
          .send({ name: "Second", amount_cents: 2000 })
          .expect(201)
      ).body;
      const list = await ctx.api.get("/api/salaries").expect(200);
      const ids = list.body.map((row) => row.id);
      expect(ids).toEqual([...ids].sort((a, b) => b - a));
      expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(first.id));
    });

    it("GET /:id returns one salary and 404s an unknown id", async () => {
      const created = (
        await ctx.api
          .post("/api/salaries")
          .send({ name: "Fetch Me", amount_cents: 7500, note: "one-off" })
          .expect(201)
      ).body;
      const fetched = await ctx.api.get(`/api/salaries/${created.id}`).expect(200);
      expect(fetched.body).toEqual(created);
      await ctx.api.get("/api/salaries/999999").expect(404);
      await ctx.api.get("/api/salaries/abc").expect(404);
    });

    it("PATCH updates name, amount, and note", async () => {
      const created = (
        await ctx.api
          .post("/api/salaries")
          .send({ name: "Old Name", amount_cents: 1000, note: "old" })
          .expect(201)
      ).body;
      const patched = await ctx.api
        .patch(`/api/salaries/${created.id}`)
        .send({ name: "New Name", amount_cents: 2500, note: "new" })
        .expect(200);
      expect(patched.body).toMatchObject({
        id: created.id,
        name: "New Name",
        amount_cents: 2500,
        note: "new",
        paid_at: created.paid_at,
      });
      await ctx.api
        .patch(`/api/salaries/${created.id}`)
        .send({ name: " " })
        .expect(400);
      await ctx.api.patch("/api/salaries/999999").send({ note: "x" }).expect(404);
    });

    it("DELETE removes the salary and 404s an unknown id", async () => {
      const doomed = (
        await ctx.api
          .post("/api/salaries")
          .send({ name: "Doomed", amount_cents: 100 })
          .expect(201)
      ).body;
      await ctx.api.delete(`/api/salaries/${doomed.id}`).expect(204);
      await ctx.api.get(`/api/salaries/${doomed.id}`).expect(404);
      await ctx.api.delete("/api/salaries/999999").expect(404);
    });

    it("rejects an empty name, bad amount, or non-string note", async () => {
      const bad = [
        {},
        { amount_cents: 100 },
        { name: "   ", amount_cents: 100 },
        { name: "X", amount_cents: -1 },
        { name: "X", amount_cents: 10.5 },
        { name: "X", amount_cents: "100" },
        { name: "X" },
        { name: "X", amount_cents: 100, note: 5 },
      ];
      for (const body of bad) {
        const res = await ctx.api.post("/api/salaries").send(body).expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }

      const created = (
        await ctx.api
          .post("/api/salaries")
          .send({ name: "Valid", amount_cents: 100 })
          .expect(201)
      ).body;
      for (const body of [
        { name: "" },
        { amount_cents: -5 },
        { amount_cents: 1.5 },
        { note: null },
      ]) {
        const res = await ctx.api
          .patch(`/api/salaries/${created.id}`)
          .send(body)
          .expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }
    });
  });
});
