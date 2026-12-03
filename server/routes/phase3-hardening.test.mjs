import { afterAll, describe, expect, it } from "vitest";
import { createTestContext } from "../test-harness.mjs";

const ctx = await createTestContext({ seed: false });
afterAll(() => ctx.close());
const { api } = ctx;

async function createLoan(overrides = {}) {
  return (
    await api
      .post("/api/loans")
      .send({
        lender: "Bank",
        principal_cents: 100_000,
        installment_cents: 10_000,
        due_date: "2027-01-31",
        ...overrides,
      })
      .expect(201)
  ).body;
}

const pay = async (id, amount) =>
  (await api.post(`/api/loans/${id}/payments`).send({ amount_cents: amount }).expect(201)).body;

describe("loan cycles", () => {
  it("a partial payment keeps the installment due; completing it advances one cycle", async () => {
    const loan = await createLoan();
    const partial = await pay(loan.id, 4_000);
    expect(partial).toMatchObject({ due_date: "2027-01-31", cycle_paid_cents: 4_000, balance_cents: 96_000 });
    const after = (await api.get(`/api/loans/${loan.id}`).expect(200)).body;
    expect(after.amount_due_cents).toBe(6_000);

    const rest = await pay(loan.id, 6_000);
    // Monthly anchor on the 31st: Jan 31 -> Feb 28.
    expect(rest).toMatchObject({ due_date: "2027-02-28", cycle_paid_cents: 0 });
    const next = await pay(loan.id, 10_000);
    expect(next.due_date).toBe("2027-03-31");
  });

  it("an overpayment covering two installments advances two cycles and carries the rest", async () => {
    const loan = await createLoan({ due_date: "2027-01-10" });
    const result = await pay(loan.id, 25_000);
    expect(result).toMatchObject({ due_date: "2027-03-10", cycle_paid_cents: 5_000 });
  });

  it("concurrent payments never lose a balance update", async () => {
    const loan = await createLoan({ due_date: "2027-01-10" });
    await Promise.all(Array.from({ length: 5 }, () => pay(loan.id, 1_000)));
    const after = (await api.get(`/api/loans/${loan.id}`).expect(200)).body;
    expect(after.balance_cents).toBe(95_000);
    expect(after.payment_count).toBe(5);
    expect(after.cycle_paid_cents).toBe(5_000);
  });

  it("alerts ask for at most the remaining balance", async () => {
    const loan = await createLoan({ principal_cents: 3_000, installment_cents: 10_000, due_date: "2027-01-05" });
    const alerts = (await api.get("/api/due-alerts?date=2027-01-04").expect(200)).body;
    const mine = alerts.alerts.find((a) => a.kind === "loan" && a.label === "Bank" && a.amount_cents === 3_000);
    expect(mine).toBeTruthy();
    await pay(loan.id, 3_000); // payable in full
  });

  it("locks balance/principal once payments exist and rejects balance > principal", async () => {
    await api
      .post("/api/loans")
      .send({ lender: "X", principal_cents: 100, balance_cents: 5_000, installment_cents: 10, due_date: "2027-01-01" })
      .expect(400);
    const loan = await createLoan();
    await pay(loan.id, 1_000);
    await api.patch(`/api/loans/${loan.id}`).send({ balance_cents: 0 }).expect(400);
    await api.patch(`/api/loans/${loan.id}`).send({ lender: "Renamed Bank" }).expect(200);
  });
});

describe("loan amount due never goes negative", () => {
  it("lowering the installment below this cycle's payments advances the due date", async () => {
    const loan = await createLoan({ due_date: "2027-01-10" });
    await pay(loan.id, 6_000);
    const edited = (await api.patch(`/api/loans/${loan.id}`).send({ installment_cents: 5_000 }).expect(200)).body;
    expect(edited).toMatchObject({ due_date: "2027-02-10", cycle_paid_cents: 1_000, amount_due_cents: 4_000 });
  });

  it("once the end date stops the due date, the whole remaining balance is due", async () => {
    const loan = await createLoan({ principal_cents: 25_000, due_date: "2027-01-10", end_date: "2027-02-10" });
    await pay(loan.id, 10_000); // -> Feb 10, the last cycle
    const last = await pay(loan.id, 10_000); // covers Feb 10; no cycle left
    expect(last.due_date).toBe("2027-02-10");
    const after = (await api.get(`/api/loans/${loan.id}`).expect(200)).body;
    expect(after.balance_cents).toBe(5_000);
    expect(after.amount_due_cents).toBe(5_000);
  });

  it("an edit never writes back a stale balance", async () => {
    const loan = await createLoan();
    await pay(loan.id, 10_000);
    const edited = (await api.patch(`/api/loans/${loan.id}`).send({ lender: "Renamed" }).expect(200)).body;
    expect(edited.balance_cents).toBe(90_000);
  });
});

describe("menu categories", () => {
  it("renaming Food keeps its items' variants", async () => {
    const food = (await api.post("/api/categories").send({ name: "Food" }).expect(201)).body;
    expect(food.has_variants).toBe(1);
    const toast = (
      await api
        .post("/api/menu_items")
        .send({ category_id: food.id, name: "Toast", price_cents: 100, variants: ["Egg", "Ham"] })
        .expect(201)
    ).body;
    await api.patch(`/api/categories/${food.id}`).send({ name: "Foods" }).expect(200);
    const edited = (await api.patch(`/api/menu_items/${toast.id}`).send({ price_cents: 150 }).expect(200)).body;
    expect(edited.variants).toEqual(["Egg", "Ham"]);
  });

  it("deleting an item with a recipe guide says so", async () => {
    const drinks = (await api.post("/api/categories").send({ name: "Drinks" }).expect(201)).body;
    expect(drinks.has_variants).toBe(0);
    const latte = (
      await api.post("/api/menu_items").send({ category_id: drinks.id, name: "Latte", price_cents: 100 }).expect(201)
    ).body;
    await api
      .post("/api/recipes")
      .send({ menu_item_id: latte.id, steps: "Pull a shot", lines: [] })
      .expect(201);
    const res = await api.delete(`/api/menu_items/${latte.id}`).expect(400);
    expect(res.body.error).toMatch(/recipe guide/);
  });

  it("caps free-text lengths", async () => {
    await api.post("/api/categories").send({ name: "c".repeat(61) }).expect(400);
    await api
      .post("/api/expenses")
      .send({ date: "2027-01-01", category: "Rent", amount_cents: 1, note: "n".repeat(281) })
      .expect(400);
    await api
      .post("/api/salaries")
      .send({ name: "n".repeat(81), amount_cents: 1 })
      .expect(400);
  });
});
