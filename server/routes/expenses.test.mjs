import { afterAll, describe, expect, it } from "vitest";
import { createTestContext } from "../test-harness.mjs";
import { addDays, manilaToday } from "../dates.mjs";

const ctx = await createTestContext({ seed: false });
afterAll(() => ctx.close());
const { api } = ctx;

const today = manilaToday();

const post = (body) =>
  api.post("/api/expenses").send({ date: today, amount_cents: 1000, note: "", ...body });

describe("expense dates", () => {
  it("rejects a date after today in Manila with a clear message", async () => {
    const res = await post({ date: addDays(today, 1), category: "Rent" }).expect(400);
    expect(res.body.error).toMatch(/can't be after today/);
  });

  it("accepts today and backdated expenses", async () => {
    await post({ date: today, category: "Rent" }).expect(201);
    const old = await post({ date: "2025-01-15", category: "Rent" }).expect(201);
    expect(old.body.date).toBe("2025-01-15");
  });

  it("rejects moving an expense into the future but lets an edit keep its stored date", async () => {
    const created = (await post({ category: "Utilities" }).expect(201)).body;
    const res = await api
      .patch(`/api/expenses/${created.id}`)
      .send({ date: addDays(today, 2) })
      .expect(400);
    expect(res.body.error).toMatch(/can't be after today/);

    // A legacy row already dated in the future can still have its note fixed.
    const future = addDays(today, 3);
    const { lastInsertRowid } = await ctx.db.run(
      "INSERT INTO expenses (date, category, amount_cents, note) VALUES (?, ?, ?, '') returning id",
      [future, "Utilities", 500],
    );
    const fixed = await api
      .patch(`/api/expenses/${lastInsertRowid}`)
      .send({ note: "typo" })
      .expect(200);
    expect(fixed.body).toMatchObject({ date: future, note: "typo" });
  });
});

describe("expense amounts", () => {
  it("requires a positive whole number of centavos", async () => {
    for (const amount_cents of [0, -100, 12.5, "100"]) {
      const res = await post({ category: "Other", amount_cents }).expect(400);
      expect(res.body.error).toMatch(/amount_cents must be a positive/);
    }
  });
});

describe("expense category spelling", () => {
  it("reuses the most used existing spelling, ignoring case and extra spaces", async () => {
    await post({ category: "Gas and transport" }).expect(201);
    await post({ category: "Gas and transport" }).expect(201);
    // A one-off odd spelling of the same bucket.
    await ctx.db.run(
      "INSERT INTO expenses (date, category, amount_cents, note) VALUES (?, ?, ?, '')",
      [today, "gas AND transport", 100],
    );

    const res = await post({ category: "  GAS   and transport " }).expect(201);
    expect(res.body.category).toBe("Gas and transport");
  });

  it("keeps a brand new category as typed, with spacing tidied", async () => {
    const res = await post({ category: "  Shop   supplies " }).expect(201);
    expect(res.body.category).toBe("Shop supplies");
  });

  it("normalises a changed category on edit, but leaves an untouched one alone", async () => {
    await post({ category: "Packaging" }).expect(201);
    const row = (await post({ category: "Marketing" }).expect(201)).body;

    const renamed = await api
      .patch(`/api/expenses/${row.id}`)
      .send({ category: "packaging" })
      .expect(200);
    expect(renamed.body.category).toBe("Packaging");

    // The only row of a spelling can be re-cased (it is not matched to itself).
    const solo = (await post({ category: "loan PAYMENT" }).expect(201)).body;
    const recased = await api
      .patch(`/api/expenses/${solo.id}`)
      .send({ category: "Loan payment" })
      .expect(200);
    expect(recased.body.category).toBe("Loan payment");

    // Editing only the amount never re-spells the category.
    const amountOnly = await api
      .patch(`/api/expenses/${solo.id}`)
      .send({ amount_cents: 2000 })
      .expect(200);
    expect(amountOnly.body.category).toBe("Loan payment");
  });
});
