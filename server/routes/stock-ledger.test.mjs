import { afterAll, describe, expect, it } from "vitest";
import { createTestContext } from "../test-harness.mjs";

const ctx = await createTestContext({ seed: false });
afterAll(() => ctx.close());
const { api, db } = ctx;

async function ledgerSum(id) {
  const row = await db.get(
    "select coalesce(sum(delta), 0)::float8 as s from stock_movements where stock_item_id = ?",
    [id],
  );
  return row.s;
}

describe("stock ledger always sums to the cached qty", () => {
  it("across create, movements, and a direct qty edit", async () => {
    const item = (await api.post("/api/stock_items").send({ name: "Milk", unit: "ml", qty: 500 }).expect(201)).body;
    expect(await ledgerSum(item.id)).toBe(500);
    await api.post("/api/stock_movements").send({ stock_item_id: item.id, delta: -120, reason: "used" }).expect(201);
    await api.patch(`/api/stock_items/${item.id}`).send({ qty: 300 }).expect(200);
    const after = (await api.get(`/api/stock_items/${item.id}`).expect(200)).body;
    expect(after.qty).toBe(300);
    expect(await ledgerSum(item.id)).toBe(300);
  });

  it("concurrent movements never lose an update", async () => {
    const item = (await api.post("/api/stock_items").send({ name: "Cups", unit: "pcs", qty: 0 }).expect(201)).body;
    await Promise.all(
      Array.from({ length: 10 }, () =>
        api.post("/api/stock_movements").send({ stock_item_id: item.id, delta: 5, reason: "delivery" }).expect(201),
      ),
    );
    const after = (await api.get(`/api/stock_items/${item.id}`).expect(200)).body;
    expect(after.qty).toBe(50);
    expect(await ledgerSum(item.id)).toBe(50);
  });

  it("an item whose only movement is its opening count can still be deleted", async () => {
    const item = (await api.post("/api/stock_items").send({ name: "Temp", unit: "", qty: 3 }).expect(201)).body;
    await api.delete(`/api/stock_items/${item.id}`).expect(204);
    const used = (await api.post("/api/stock_items").send({ name: "Used", unit: "g", qty: 3 }).expect(201)).body;
    await api.post("/api/stock_movements").send({ stock_item_id: used.id, delta: -1, reason: "used" }).expect(201);
    await api.delete(`/api/stock_items/${used.id}`).expect(400);
  });

  it("rejects oversized ids, quantities and names", async () => {
    await api.post("/api/stock_movements").send({ stock_item_id: 99_999_999_999, delta: 1, reason: "delivery" }).expect(400);
    await api.post("/api/stock_items").send({ name: "Huge", unit: "g", qty: 1e300 }).expect(400);
    await api.post("/api/stock_items").send({ name: "x".repeat(81), unit: "g" }).expect(400);
  });
});
