import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext } from "../test-harness.mjs";

const STAMP_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function shiftUTC(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

describe("finance API", () => {
  // Each source describe gets its own context so mutations and exact
  // collection assertions cannot leak between suites.
  describe("recurring bills", () => {
    let ctx;

    beforeAll(async () => {
      ctx = await createTestContext({ seed: false });
    });
    afterAll(async () => {
      await ctx.close();
    });

    async function createBill(overrides = {}) {
      return (
        await ctx.api
          .post("/api/bills")
          .send({
            name: "Bill",
            amount_cents: 1000,
            due_date: "2026-11-01",
            ...overrides,
          })
          .expect(201)
      ).body;
    }

    async function listBills() {
      return (await ctx.api.get("/api/bills").expect(200)).body;
    }

    it("creates a weekly bill with due date, end date, and alert days", async () => {
      const created = await createBill({
        name: "Weekly Milk",
        amount_cents: 120000,
        due_date: "2026-11-02",
        frequency: "weekly",
        end_date: "2026-12-31",
        alert_days: 5,
      });
      expect(created).toMatchObject({
        name: "Weekly Milk",
        amount_cents: 120000,
        due_date: "2026-11-02",
        due_day: 2,
        frequency: "weekly",
        end_date: "2026-12-31",
        alert_days: 5,
        paid: 0,
        paid_at: null,
        source_bill_id: null,
      });
      expect(created.id).toEqual(expect.any(Number));
      expect(created.series_id).toBe(created.id);
    });

    it("marks a bill paid and creates the next weekly occurrence with source_bill_id", async () => {
      const parent = await createBill({
        name: "Weekly Rent",
        amount_cents: 90000,
        due_date: "2026-11-02",
        frequency: "weekly",
        alert_days: 2,
      });
      const paid = await ctx.api
        .patch(`/api/bills/${parent.id}`)
        .send({ paid: 1 })
        .expect(200);
      expect(paid.body.paid).toBe(1);
      expect(paid.body.paid_at).toMatch(STAMP_RE);

      const children = (await listBills()).filter(
        (row) => row.source_bill_id === parent.id,
      );
      expect(children).toHaveLength(1);
      expect(children[0]).toMatchObject({
        name: "Weekly Rent",
        amount_cents: 90000,
        due_date: "2026-11-09",
        due_day: 9,
        frequency: "weekly",
        end_date: null,
        alert_days: 2,
        paid: 0,
        paid_at: null,
        series_id: parent.series_id,
        source_bill_id: parent.id,
      });
    });

    it("advances a monthly bill and clamps a Jan 31 due date to Feb 28", async () => {
      const parent = await createBill({
        name: "Month End",
        amount_cents: 4200,
        due_date: "2027-01-31",
      });
      await ctx.api
        .patch(`/api/bills/${parent.id}`)
        .send({ paid: 1 })
        .expect(200);
      const child = (await listBills()).find(
        (row) => row.source_bill_id === parent.id,
      );
      // due_day keeps the series anchor (31), so the cycle after February
      // returns to the 31st instead of drifting to the 28th forever.
      expect(child).toMatchObject({
        due_date: "2027-02-28",
        due_day: 31,
        frequency: "monthly",
      });
      await ctx.api.patch(`/api/bills/${child.id}`).send({ paid: 1 }).expect(200);
      const march = (await listBills()).find((row) => row.source_bill_id === child.id);
      expect(march).toMatchObject({ due_date: "2027-03-31", due_day: 31 });
    });

    it("a bill created already paid still spawns its next cycle", async () => {
      const bill = await createBill({
        name: "Prepaid Rent",
        amount_cents: 900,
        due_date: "2027-01-31",
        paid: 1,
      });
      expect(bill.paid).toBe(1);
      const child = (await listBills()).find((row) => row.source_bill_id === bill.id);
      expect(child).toMatchObject({ due_date: "2027-02-28", paid: 0 });
    });

    it("unpay refuses when the spawned next cycle was edited", async () => {
      const bill = await createBill({ name: "Edited Next", amount_cents: 500, due_date: "2027-03-05" });
      await ctx.api.patch(`/api/bills/${bill.id}`).send({ paid: 1 }).expect(200);
      const child = (await listBills()).find((row) => row.source_bill_id === bill.id);
      await ctx.api.patch(`/api/bills/${child.id}`).send({ amount_cents: 777 }).expect(200);
      const res = await ctx.api.patch(`/api/bills/${bill.id}`).send({ paid: 0 }).expect(400);
      expect(res.body.error).toMatch(/edited/);
      expect((await listBills()).some((row) => row.id === child.id)).toBe(true);
    });

    it("deleting a paid occurrence keeps its next cycle", async () => {
      const bill = await createBill({ name: "Delete Parent", amount_cents: 500, due_date: "2027-04-05" });
      await ctx.api.patch(`/api/bills/${bill.id}`).send({ paid: 1 }).expect(200);
      const child = (await listBills()).find((row) => row.source_bill_id === bill.id);
      await ctx.api.delete(`/api/bills/${bill.id}`).expect(204);
      const kept = (await listBills()).find((row) => row.id === child.id);
      expect(kept).toMatchObject({ source_bill_id: null, paid: 0 });
    });

    it("huge ids and amounts are 400/404, never 500", async () => {
      await ctx.api.get("/api/bills/99999999999").expect(404);
      await ctx.api
        .post("/api/bills")
        .send({ name: "Big", amount_cents: 3_000_000_000, due_date: "2027-01-01" })
        .expect(400);
    });

    it("does not create an occurrence past the inclusive end date", async () => {
      const inclusive = await createBill({
        name: "Inclusive End",
        amount_cents: 100,
        due_date: "2026-11-30",
        end_date: "2026-12-30",
      });
      await ctx.api
        .patch(`/api/bills/${inclusive.id}`)
        .send({ paid: 1 })
        .expect(200);
      let rows = await listBills();
      expect(
        rows.find((row) => row.source_bill_id === inclusive.id),
      ).toMatchObject({ due_date: "2026-12-30" });

      const past = await createBill({
        name: "Past End",
        amount_cents: 100,
        due_date: "2026-11-30",
        end_date: "2026-12-29",
      });
      await ctx.api.patch(`/api/bills/${past.id}`).send({ paid: 1 }).expect(200);
      rows = await listBills();
      expect(rows.filter((row) => row.source_bill_id === past.id)).toHaveLength(
        0,
      );
    });

    it("unpaying removes the unpaid next occurrence", async () => {
      const parent = await createBill({
        name: "Unpay Me",
        due_date: "2026-11-04",
      });
      await ctx.api
        .patch(`/api/bills/${parent.id}`)
        .send({ paid: 1 })
        .expect(200);
      const child = (await listBills()).find(
        (row) => row.source_bill_id === parent.id,
      );
      expect(child).toBeDefined();

      const unpay = await ctx.api
        .patch(`/api/bills/${parent.id}`)
        .send({ paid: 0 })
        .expect(200);
      expect(unpay.body).toMatchObject({ paid: 0, paid_at: null });
      await ctx.api.get(`/api/bills/${child.id}`).expect(404);
    });

    it("refuses to unpay after the next occurrence is paid", async () => {
      const parent = await createBill({
        name: "Paid Ahead",
        due_date: "2026-11-05",
      });
      await ctx.api
        .patch(`/api/bills/${parent.id}`)
        .send({ paid: 1 })
        .expect(200);
      const child = (await listBills()).find(
        (row) => row.source_bill_id === parent.id,
      );
      await ctx.api
        .patch(`/api/bills/${child.id}`)
        .send({ paid: 1 })
        .expect(200);

      const res = await ctx.api
        .patch(`/api/bills/${parent.id}`)
        .send({ paid: 0 })
        .expect(400);
      expect(res.body.error).toBe("cannot unpay after the next cycle is paid");

      const parentAfter = await ctx.api
        .get(`/api/bills/${parent.id}`)
        .expect(200);
      expect(parentAfter.body.paid).toBe(1);
      const childAfter = await ctx.api.get(`/api/bills/${child.id}`).expect(200);
      expect(childAfter.body.paid).toBe(1);
    });

    it("marking paid twice does not duplicate the next occurrence", async () => {
      const parent = await createBill({
        name: "Double Tap",
        due_date: "2026-11-06",
      });
      const first = await ctx.api
        .patch(`/api/bills/${parent.id}`)
        .send({ paid: 1 })
        .expect(200);
      const second = await ctx.api
        .patch(`/api/bills/${parent.id}`)
        .send({ paid: 1 })
        .expect(200);
      expect(second.body.paid_at).toBe(first.body.paid_at);

      const children = (await listBills()).filter(
        (row) => row.source_bill_id === parent.id,
      );
      expect(children).toHaveLength(1);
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
        { paid: 2 },
      ];
      for (const overrides of bad) {
        const res = await ctx.api
          .post("/api/bills")
          .send({
            name: "Bad Bill",
            amount_cents: 100,
            due_date: "2026-11-01",
            ...overrides,
          })
          .expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }

      const created = await createBill({ name: "Patch Bad" });
      const badPatches = [
        { frequency: "daily" },
        { alert_days: 0 },
        { due_date: "nope" },
        { end_date: "2026-10-31" },
      ];
      for (const overrides of badPatches) {
        const res = await ctx.api
          .patch(`/api/bills/${created.id}`)
          .send(overrides)
          .expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }
    });

    it("filters by paid and due_before", async () => {
      const unpaid = await createBill({
        name: "Unpaid Due",
        amount_cents: 100,
        due_date: "2026-11-07",
      });
      const paid = await createBill({
        name: "Paid Due",
        amount_cents: 100,
        due_date: "2026-11-08",
        paid: 1,
      });

      const unpaidList = await ctx.api.get("/api/bills?paid=0").expect(200);
      const unpaidIds = unpaidList.body.map((row) => row.id);
      expect(unpaidIds).toContain(unpaid.id);
      expect(unpaidIds).not.toContain(paid.id);

      const paidList = await ctx.api.get("/api/bills?paid=1").expect(200);
      const paidIds = paidList.body.map((row) => row.id);
      expect(paidIds).toContain(paid.id);
      expect(paidIds).not.toContain(unpaid.id);

      const dueList = await ctx.api
        .get("/api/bills?due_before=2026-11-08")
        .expect(200);
      const dueIds = dueList.body.map((row) => row.id);
      expect(dueIds).toContain(unpaid.id);
      expect(dueIds).toContain(paid.id);
      for (const row of dueList.body) {
        expect(row.due_date <= "2026-11-08").toBe(true);
      }

      await ctx.api.get("/api/bills?paid=2").expect(400);
      await ctx.api.get("/api/bills?due_before=2026-02-30").expect(400);
    });
  });

  describe("bills CRUD (Task 11)", () => {
    let ctx;

    beforeAll(async () => {
      ctx = await createTestContext({ seed: false });
    });
    afterAll(async () => {
      await ctx.close();
    });

    it("POST creates a bill -> 201 with round-trip fields", async () => {
      const res = await ctx.api
        .post("/api/bills")
        .send({ name: "Meralco", amount_cents: 250000, due_date: "2026-11-15" })
        .expect(201);
      expect(res.body).toMatchObject({
        name: "Meralco",
        amount_cents: 250000,
        due_date: "2026-11-15",
        due_day: 15,
        frequency: "monthly",
        end_date: null,
        alert_days: 3,
        paid: 0,
        paid_at: null,
        source_bill_id: null,
      });
      expect(res.body.id).toEqual(expect.any(Number));
      expect(res.body.series_id).toBe(res.body.id);
    });

    it("POST validates: name, amount_cents, due_date, frequency, end_date, alert_days, paid -> 400 {error}", async () => {
      const bad = [
        {},
        { amount_cents: 100, due_date: "2026-11-05" },
        { name: "  ", amount_cents: 100, due_date: "2026-11-05" },
        { name: "Water", amount_cents: -1, due_date: "2026-11-05" },
        { name: "Water", amount_cents: 10.5, due_date: "2026-11-05" },
        { name: "Water", amount_cents: "100", due_date: "2026-11-05" },
        { name: "Water", amount_cents: 100 },
        { name: "Water", amount_cents: 100, due_date: "2026-02-30" },
        {
          name: "Water",
          amount_cents: 100,
          due_date: "2026-11-05",
          frequency: "daily",
        },
        {
          name: "Water",
          amount_cents: 100,
          due_date: "2026-11-05",
          end_date: "2026-11-04",
        },
        {
          name: "Water",
          amount_cents: 100,
          due_date: "2026-11-05",
          end_date: "tomorrow",
        },
        {
          name: "Water",
          amount_cents: 100,
          due_date: "2026-11-05",
          alert_days: 0,
        },
        {
          name: "Water",
          amount_cents: 100,
          due_date: "2026-11-05",
          alert_days: 31,
        },
        {
          name: "Water",
          amount_cents: 100,
          due_date: "2026-11-05",
          alert_days: "3",
        },
        {
          name: "Water",
          amount_cents: 100,
          due_date: "2026-11-05",
          paid: 2,
        },
      ];
      for (const body of bad) {
        const res = await ctx.api.post("/api/bills").send(body).expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }
    });

    it("GET list contains created rows; GET :id round-trips; unknown -> 404", async () => {
      const created = (
        await ctx.api
          .post("/api/bills")
          .send({ name: "Internet", amount_cents: 150000, due_date: "2026-11-10" })
          .expect(201)
      ).body;
      const list = await ctx.api.get("/api/bills").expect(200);
      expect(
        list.body.find((row) => row.id === created.id),
      ).toMatchObject({ name: "Internet", due_date: "2026-11-10", due_day: 10 });
      const fetched = await ctx.api
        .get(`/api/bills/${created.id}`)
        .expect(200);
      expect(fetched.body).toMatchObject({ name: "Internet" });
      await ctx.api.get("/api/bills/999999").expect(404);
      await ctx.api.get("/api/bills/abc").expect(404);
    });

    it("PATCH toggles paid and preserves the rest; bad values -> 400", async () => {
      const created = (
        await ctx.api
          .post("/api/bills")
          .send({ name: "Rent", amount_cents: 500000, due_date: "2026-11-01" })
          .expect(201)
      ).body;
      const patched = await ctx.api
        .patch(`/api/bills/${created.id}`)
        .send({ paid: 1 })
        .expect(200);
      expect(patched.body).toMatchObject({
        name: "Rent",
        amount_cents: 500000,
        due_date: "2026-11-01",
        due_day: 1,
        paid: 1,
      });
      await ctx.api
        .patch(`/api/bills/${created.id}`)
        .send({ due_date: "2026-99-01" })
        .expect(400);
      await ctx.api
        .patch(`/api/bills/${created.id}`)
        .send({ amount_cents: -5 })
        .expect(400);
      await ctx.api
        .patch("/api/bills/999999")
        .send({ paid: 1 })
        .expect(404);
    });

    it("DELETE -> 204, then GET -> 404; unknown -> 404", async () => {
      const doomed = (
        await ctx.api
          .post("/api/bills")
          .send({ name: "Doomed Bill", amount_cents: 100, due_date: "2026-11-20" })
          .expect(201)
      ).body;
      await ctx.api.delete(`/api/bills/${doomed.id}`).expect(204);
      await ctx.api.get(`/api/bills/${doomed.id}`).expect(404);
      await ctx.api.delete("/api/bills/999999").expect(404);
    });

    it("?paid filters; ?due_before filters; bad filter values -> 400", async () => {
      const unpaid = (
        await ctx.api
          .post("/api/bills")
          .send({ name: "Unpaid Filter", amount_cents: 100, due_date: "2026-11-07" })
          .expect(201)
      ).body;
      const paid = (
        await ctx.api
          .post("/api/bills")
          .send({
            name: "Paid Filter",
            amount_cents: 100,
            due_date: "2026-11-08",
            paid: 1,
          })
          .expect(201)
      ).body;
      const unpaidList = await ctx.api.get("/api/bills?paid=0").expect(200);
      expect(unpaidList.body.map((row) => row.id)).toContain(unpaid.id);
      expect(unpaidList.body.map((row) => row.id)).not.toContain(paid.id);
      const paidList = await ctx.api.get("/api/bills?paid=1").expect(200);
      expect(paidList.body.map((row) => row.id)).toContain(paid.id);
      expect(paidList.body.map((row) => row.id)).not.toContain(unpaid.id);
      const dueList = await ctx.api
        .get("/api/bills?due_before=2026-11-08")
        .expect(200);
      expect(dueList.body.map((row) => row.id)).toContain(unpaid.id);
      expect(dueList.body.map((row) => row.id)).toContain(paid.id);
      for (const row of dueList.body) {
        expect(row.due_date <= "2026-11-08").toBe(true);
      }
      const badPaid = await ctx.api.get("/api/bills?paid=2").expect(400);
      expect(badPaid.body.error).toEqual(expect.any(String));
      const badDate = await ctx.api
        .get("/api/bills?due_before=2026-02-30")
        .expect(400);
      expect(badDate.body.error).toEqual(expect.any(String));
    });
  });

  describe("expenses CRUD (Task 11)", () => {
    let ctx;

    beforeAll(async () => {
      ctx = await createTestContext({ seed: false });
    });
    afterAll(async () => {
      await ctx.close();
    });

    it("POST creates with note default '' -> 201; round-trips", async () => {
      const res = await ctx.api
        .post("/api/expenses")
        .send({ date: "2026-10-12", category: "Beans", amount_cents: 120000 })
        .expect(201);
      expect(res.body).toMatchObject({
        date: "2026-10-12",
        category: "Beans",
        amount_cents: 120000,
        note: "",
      });
      expect(res.body.id).toEqual(expect.any(Number));

      const noted = await ctx.api
        .post("/api/expenses")
        .send({
          date: "2026-10-12",
          category: "Milk",
          amount_cents: 50000,
          note: "Arla 6L",
        })
        .expect(201);
      expect(noted.body.note).toBe("Arla 6L");
    });

    it("POST validates: date, category, amount_cents -> 400 {error}", async () => {
      const bad = [
        {},
        { category: "Beans", amount_cents: 100 },
        { date: "not-a-date", category: "Beans", amount_cents: 100 },
        { date: "2026-13-01", category: "Beans", amount_cents: 100 },
        { date: "2026-02-30", category: "Beans", amount_cents: 100 },
        { date: "2026-10-12", amount_cents: 100 },
        { date: "2026-10-12", category: "  ", amount_cents: 100 },
        { date: "2026-10-12", category: "Beans", amount_cents: -1 },
        { date: "2026-10-12", category: "Beans", amount_cents: 1.5 },
      ];
      for (const body of bad) {
        const res = await ctx.api
          .post("/api/expenses")
          .send(body)
          .expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }
    });

    it("GET / PATCH / DELETE round-trip; unknown ids -> 404", async () => {
      const created = (
        await ctx.api
          .post("/api/expenses")
          .send({ date: "2026-10-11", category: "Sugar", amount_cents: 20000 })
          .expect(201)
      ).body;
      const fetched = await ctx.api
        .get(`/api/expenses/${created.id}`)
        .expect(200);
      expect(fetched.body).toMatchObject({ category: "Sugar" });
      await ctx.api.get("/api/expenses/999999").expect(404);

      const patched = await ctx.api
        .patch(`/api/expenses/${created.id}`)
        .send({ note: "updated", amount_cents: 21000 })
        .expect(200);
      expect(patched.body).toMatchObject({
        date: "2026-10-11",
        category: "Sugar",
        amount_cents: 21000,
        note: "updated",
      });
      await ctx.api
        .patch(`/api/expenses/${created.id}`)
        .send({ date: "bad-date" })
        .expect(400);
      await ctx.api
        .patch("/api/expenses/999999")
        .send({ note: "x" })
        .expect(404);

      await ctx.api.delete(`/api/expenses/${created.id}`).expect(204);
      await ctx.api.get(`/api/expenses/${created.id}`).expect(404);
      await ctx.api.delete("/api/expenses/999999").expect(404);
    });
  });

  describe("payables CRUD + due filters (Task 11)", () => {
    let ctx;

    beforeAll(async () => {
      ctx = await createTestContext({ seed: false });
    });
    afterAll(async () => {
      await ctx.close();
    });

    it("POST creates a payable -> 201; GET :id round-trips", async () => {
      const res = await ctx.api
        .post("/api/payables")
        .send({
          label: "Supplier Ana",
          amount_cents: 80000,
          due_date: shiftUTC(3),
        })
        .expect(201);
      expect(res.body).toMatchObject({
        label: "Supplier Ana",
        amount_cents: 80000,
        paid: 0,
      });
      expect(res.body.id).toEqual(expect.any(Number));
      const fetched = await ctx.api
        .get(`/api/payables/${res.body.id}`)
        .expect(200);
      expect(fetched.body).toMatchObject({ label: "Supplier Ana" });
    });

    it("POST validates: label, amount_cents, due_date, paid -> 400 {error}", async () => {
      const bad = [
        {},
        { amount_cents: 100, due_date: shiftUTC(1) },
        { label: "  ", amount_cents: 100, due_date: shiftUTC(1) },
        { label: "X", amount_cents: -1, due_date: shiftUTC(1) },
        { label: "X", amount_cents: 100 },
        { label: "X", amount_cents: 100, due_date: "tomorrow" },
        { label: "X", amount_cents: 100, due_date: "2026-02-30" },
        { label: "X", amount_cents: 100, due_date: shiftUTC(1), paid: 2 },
      ];
      for (const body of bad) {
        const res = await ctx.api
          .post("/api/payables")
          .send(body)
          .expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }
      await ctx.api.get("/api/payables/abc").expect(404);
    });

    it("PATCH toggles paid; DELETE -> 204 then 404", async () => {
      const created = (
        await ctx.api
          .post("/api/payables")
          .send({ label: "Toggle Me", amount_cents: 5000, due_date: shiftUTC(2) })
          .expect(201)
      ).body;
      const patched = await ctx.api
        .patch(`/api/payables/${created.id}`)
        .send({ paid: 1 })
        .expect(200);
      expect(patched.body.paid).toBe(1);
      expect(patched.body.label).toBe("Toggle Me");
      await ctx.api
        .patch(`/api/payables/${created.id}`)
        .send({ due_date: "bad" })
        .expect(400);
      await ctx.api.patch("/api/payables/999999").send({ paid: 1 }).expect(404);
      await ctx.api.delete(`/api/payables/${created.id}`).expect(204);
      await ctx.api.get(`/api/payables/${created.id}`).expect(404);
    });

    it("?paid=0|1 filters; bad paid -> 400", async () => {
      const unpaid = (
        await ctx.api
          .post("/api/payables")
          .send({ label: "Unpaid P", amount_cents: 100, due_date: shiftUTC(5) })
          .expect(201)
      ).body;
      const paid = (
        await ctx.api
          .post("/api/payables")
          .send({
            label: "Paid P",
            amount_cents: 100,
            due_date: shiftUTC(5),
            paid: 1,
          })
          .expect(201)
      ).body;
      const unpaidList = await ctx.api.get("/api/payables?paid=0").expect(200);
      expect(unpaidList.body.map((row) => row.id)).toContain(unpaid.id);
      expect(unpaidList.body.map((row) => row.id)).not.toContain(paid.id);
      const badPaid = await ctx.api.get("/api/payables?paid=no").expect(400);
      expect(badPaid.body.error).toEqual(expect.any(String));
    });

    it("?overdue=1 returns only unpaid rows with due_date < today-UTC", async () => {
      const overdue = (
        await ctx.api
          .post("/api/payables")
          .send({
            label: "Overdue Supplier",
            amount_cents: 1000,
            due_date: shiftUTC(-1),
          })
          .expect(201)
      ).body;
      const upcoming = (
        await ctx.api
          .post("/api/payables")
          .send({
            label: "Upcoming Supplier",
            amount_cents: 1000,
            due_date: shiftUTC(1),
          })
          .expect(201)
      ).body;
      const paidOverdue = (
        await ctx.api
          .post("/api/payables")
          .send({
            label: "Paid Late Supplier",
            amount_cents: 1000,
            due_date: shiftUTC(-1),
            paid: 1,
          })
          .expect(201)
      ).body;
      const res = await ctx.api.get("/api/payables?overdue=1").expect(200);
      const ids = res.body.map((row) => row.id);
      expect(ids).toContain(overdue.id);
      expect(ids).not.toContain(upcoming.id);
      expect(ids).not.toContain(paidOverdue.id);
      for (const row of res.body) {
        expect(row.paid).toBe(0);
      }
    });

    it("?due_before=YYYY-MM-DD returns due_date <= param; bad date -> 400", async () => {
      const early = (
        await ctx.api
          .post("/api/payables")
          .send({
            label: "Early Due",
            amount_cents: 100,
            due_date: shiftUTC(-2),
          })
          .expect(201)
      ).body;
      const late = (
        await ctx.api
          .post("/api/payables")
          .send({
            label: "Late Due",
            amount_cents: 100,
            due_date: shiftUTC(2),
          })
          .expect(201)
      ).body;
      const cutoff = shiftUTC(0);
      const res = await ctx.api
        .get(`/api/payables?due_before=${cutoff}`)
        .expect(200);
      const ids = res.body.map((row) => row.id);
      expect(ids).toContain(early.id);
      expect(ids).not.toContain(late.id);
      const bad = await ctx.api
        .get("/api/payables?due_before=not-a-date")
        .expect(400);
      expect(bad.body.error).toEqual(expect.any(String));
    });
  });

  describe("bill payment dates (Task 7)", () => {
    let ctx;

    beforeAll(async () => {
      ctx = await createTestContext({ seed: false });
    });
    afterAll(async () => {
      await ctx.close();
    });

    it("POST unpaid -> paid_at null; PATCH paid:1 stamps YYYY-MM-DD HH:MM:SS", async () => {
      const created = (
        await ctx.api
          .post("/api/bills")
          .send({ name: "Stamp Bill", amount_cents: 1000, due_date: "2026-11-03" })
          .expect(201)
      ).body;
      expect(created.paid_at).toBeNull();

      const stamped = await ctx.api
        .patch(`/api/bills/${created.id}`)
        .send({ paid: 1 })
        .expect(200);
      expect(stamped.body.paid_at).toMatch(STAMP_RE);
    });

    it("PATCH paid:1 again keeps the existing paid_at", async () => {
      const created = (
        await ctx.api
          .post("/api/bills")
          .send({ name: "Keep Bill", amount_cents: 1000, due_date: "2026-11-03" })
          .expect(201)
      ).body;
      const first = await ctx.api
        .patch(`/api/bills/${created.id}`)
        .send({ paid: 1 })
        .expect(200);
      expect(first.body.paid_at).toMatch(STAMP_RE);

      const second = await ctx.api
        .patch(`/api/bills/${created.id}`)
        .send({ paid: 1 })
        .expect(200);
      expect(second.body.paid_at).toBe(first.body.paid_at);

      // Pin a sentinel so a same-second re-stamp cannot mask a kept value.
      await ctx.db.run("UPDATE bills SET paid_at = ? WHERE id = ?", [
        "2000-01-01 00:00:00",
        created.id,
      ]);
      const third = await ctx.api
        .patch(`/api/bills/${created.id}`)
        .send({ paid: 1 })
        .expect(200);
      expect(third.body.paid_at).toBe("2000-01-01 00:00:00");

      // An unrelated patch (paid stays 1) must not restamp either.
      const renamed = await ctx.api
        .patch(`/api/bills/${created.id}`)
        .send({ name: "Keep Bill Renamed" })
        .expect(200);
      expect(renamed.body.paid_at).toBe("2000-01-01 00:00:00");
    });

    it("PATCH paid:0 clears paid_at back to null", async () => {
      const created = (
        await ctx.api
          .post("/api/bills")
          .send({
            name: "Clear Bill",
            amount_cents: 1000,
            due_date: "2026-11-03",
            paid: 1,
          })
          .expect(201)
      ).body;
      expect(created.paid_at).toMatch(STAMP_RE);

      const cleared = await ctx.api
        .patch(`/api/bills/${created.id}`)
        .send({ paid: 0 })
        .expect(200);
      expect(cleared.body.paid).toBe(0);
      expect(cleared.body.paid_at).toBeNull();
    });
  });

  describe("payable payment dates (Task 7)", () => {
    let ctx;

    beforeAll(async () => {
      ctx = await createTestContext({ seed: false });
    });
    afterAll(async () => {
      await ctx.close();
    });

    it("POST unpaid -> paid_at null; PATCH paid:1 stamps YYYY-MM-DD HH:MM:SS", async () => {
      const created = (
        await ctx.api
          .post("/api/payables")
          .send({
            label: "Stamp Payable",
            amount_cents: 1000,
            due_date: shiftUTC(4),
          })
          .expect(201)
      ).body;
      expect(created.paid_at).toBeNull();

      const stamped = await ctx.api
        .patch(`/api/payables/${created.id}`)
        .send({ paid: 1 })
        .expect(200);
      expect(stamped.body.paid_at).toMatch(STAMP_RE);
    });

    it("PATCH paid:1 again keeps the existing paid_at", async () => {
      const created = (
        await ctx.api
          .post("/api/payables")
          .send({
            label: "Keep Payable",
            amount_cents: 1000,
            due_date: shiftUTC(4),
          })
          .expect(201)
      ).body;
      const first = await ctx.api
        .patch(`/api/payables/${created.id}`)
        .send({ paid: 1 })
        .expect(200);
      expect(first.body.paid_at).toMatch(STAMP_RE);

      const second = await ctx.api
        .patch(`/api/payables/${created.id}`)
        .send({ paid: 1 })
        .expect(200);
      expect(second.body.paid_at).toBe(first.body.paid_at);

      await ctx.db.run("UPDATE payables SET paid_at = ? WHERE id = ?", [
        "2000-01-01 00:00:00",
        created.id,
      ]);
      const third = await ctx.api
        .patch(`/api/payables/${created.id}`)
        .send({ paid: 1 })
        .expect(200);
      expect(third.body.paid_at).toBe("2000-01-01 00:00:00");

      const relabeled = await ctx.api
        .patch(`/api/payables/${created.id}`)
        .send({ label: "Keep Payable Renamed" })
        .expect(200);
      expect(relabeled.body.paid_at).toBe("2000-01-01 00:00:00");
    });

    it("PATCH paid:0 clears paid_at back to null", async () => {
      const created = (
        await ctx.api
          .post("/api/payables")
          .send({
            label: "Clear Payable",
            amount_cents: 1000,
            due_date: shiftUTC(4),
            paid: 1,
          })
          .expect(201)
      ).body;
      expect(created.paid_at).toMatch(STAMP_RE);

      const cleared = await ctx.api
        .patch(`/api/payables/${created.id}`)
        .send({ paid: 0 })
        .expect(200);
      expect(cleared.body.paid).toBe(0);
      expect(cleared.body.paid_at).toBeNull();
    });
  });
});
