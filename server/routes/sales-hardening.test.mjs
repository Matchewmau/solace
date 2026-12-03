import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext } from "../test-harness.mjs";

const ctx = await createTestContext();
afterAll(() => ctx.close());
const { api, db } = ctx;

let item; // price 5000
let other; // price 3000

beforeAll(async () => {
  const cat = (await api.post("/api/categories").send({ name: "Harden" }).expect(201)).body;
  item = (await api.post("/api/menu_items").send({ category_id: cat.id, name: "H1", price_cents: 5000 }).expect(201)).body;
  other = (await api.post("/api/menu_items").send({ category_id: cat.id, name: "H2", price_cents: 3000 }).expect(201)).body;
});

describe("sale idempotency (client_key)", () => {
  it("a retried POST with the same key returns the original sale, not a duplicate", async () => {
    const body = { payment: "cash", client_key: "order-abc_1", items: [{ menu_item_id: item.id, qty: 1 }] };
    const first = await api.post("/api/sales").send(body).expect(201);
    const retry = await api.post("/api/sales").send(body).expect(200);
    expect(retry.body.id).toBe(first.body.id);
    expect(retry.body.daily_seq).toBe(first.body.daily_seq);
    const rows = await db.all("select id from sales where client_key = 'order-abc_1'");
    expect(rows).toHaveLength(1);
  });

  it("concurrent retries with one key still record a single sale", async () => {
    const body = { payment: "gcash", client_key: "race-key", items: [{ menu_item_id: item.id, qty: 2 }] };
    const results = await Promise.all([1, 2, 3].map(() => api.post("/api/sales").send(body)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
  });

  it("rejects malformed keys", async () => {
    await api
      .post("/api/sales")
      .send({ payment: "cash", client_key: "bad key!", items: [{ menu_item_id: item.id, qty: 1 }] })
      .expect(400);
  });
});

describe("int bounds return 400, never 500", () => {
  it.each([
    ["huge menu_item_id", { menu_item_id: 99_999_999_999, qty: 1 }],
    ["huge qty", { menu_item_id: 1, qty: 100_000_000 }],
    ["qty over the line cap", { menu_item_id: 1, qty: 1000 }],
  ])("%s", async (_label, line) => {
    await api.post("/api/sales").send({ payment: "cash", items: [line] }).expect(400);
  });

  it("caps the number of lines", async () => {
    const items = Array.from({ length: 51 }, () => ({ menu_item_id: item.id, qty: 1 }));
    await api.post("/api/sales").send({ payment: "cash", items }).expect(400);
  });

  it("huge path ids are 404", async () => {
    await api.get("/api/sales/99999999999").expect(404);
    await api.get("/api/sales/1e3").expect(404);
  });
});

describe("GET /api/sales paging and validation", () => {
  it("pages newest-first with limit/before_id", async () => {
    const page1 = (await api.get("/api/sales?limit=2").expect(200)).body;
    expect(page1).toHaveLength(2);
    expect(page1[0].id).toBeGreaterThan(page1[1].id);
    const page2 = (await api.get(`/api/sales?limit=2&before_id=${page1[1].id}`).expect(200)).body;
    expect(page2.every((row) => row.id < page1[1].id)).toBe(true);
  });

  it("validates since/until/limit", async () => {
    await api.get("/api/sales?since=zzz").expect(400);
    await api.get("/api/sales?until=2026-13-01").expect(400);
    await api.get("/api/sales?limit=0").expect(400);
    await api.get("/api/sales?limit=501").expect(400);
    await api.get("/api/sales?before_id=5").expect(400);
  });

  it("a bare until date includes that whole business day", async () => {
    await db.run(
      "insert into sales (total_cents, payment, daily_seq, created_at) values (1, 'cash', 1, '2020-01-02 23:59:59')",
    );
    const rows = (await api.get("/api/sales?since=2020-01-02&until=2020-01-02").expect(200)).body;
    expect(rows.map((r) => r.created_at)).toEqual(["2020-01-02 23:59:59"]);
  });
});

describe("editing a paid sale", () => {
  it("recomputes change from the recorded tender", async () => {
    const sale = (await api.post("/api/sales").send({ payment: "cash", items: [{ menu_item_id: item.id, qty: 1 }] }).expect(201)).body;
    await api.patch(`/api/sales/${sale.id}`).send({ paid: 1, received_cents: 10000 }).expect(200);
    const edited = (
      await api.put(`/api/sales/${sale.id}/items`).send({
        items: [{ menu_item_id: item.id, qty: 1 }, { menu_item_id: other.id, qty: 1 }],
      }).expect(200)
    ).body;
    expect(edited.total_cents).toBe(8000);
    expect(edited.received_cents).toBe(10000);
    expect(edited.change_cents).toBe(2000);
  });

  it("refuses an edit the recorded tender no longer covers", async () => {
    const sale = (await api.post("/api/sales").send({ payment: "cash", items: [{ menu_item_id: item.id, qty: 1 }] }).expect(201)).body;
    await api.patch(`/api/sales/${sale.id}`).send({ paid: 1, received_cents: 5000 }).expect(200);
    const res = await api
      .put(`/api/sales/${sale.id}/items`)
      .send({ items: [{ menu_item_id: item.id, qty: 2 }] })
      .expect(400);
    expect(res.body.error).toMatch(/no longer covers/);
    const after = (await api.get(`/api/sales/${sale.id}`).expect(200)).body;
    expect(after.total_cents).toBe(5000);
  });

  it("keeps recorded prices for existing lines, even after a price change or deactivation", async () => {
    const cat = (await api.post("/api/categories").send({ name: "Price" }).expect(201)).body;
    const p = (await api.post("/api/menu_items").send({ category_id: cat.id, name: "P", price_cents: 4000 }).expect(201)).body;
    const sale = (await api.post("/api/sales").send({ payment: "cash", items: [{ menu_item_id: p.id, qty: 1 }] }).expect(201)).body;
    await api.patch(`/api/menu_items/${p.id}`).send({ price_cents: 9000, active: 0 }).expect(200);
    const edited = (
      await api.put(`/api/sales/${sale.id}/items`).send({ items: [{ menu_item_id: p.id, qty: 2 }] }).expect(200)
    ).body;
    expect(edited.items[0].unit_price_cents).toBe(4000);
    expect(edited.total_cents).toBe(8000);
  });

  it("cannot delete a sale once it is paid", async () => {
    const sale = (await api.post("/api/sales").send({ payment: "gcash", items: [{ menu_item_id: item.id, qty: 1 }] }).expect(201)).body;
    await api.patch(`/api/sales/${sale.id}`).send({ paid: 1 }).expect(200);
    await api.delete(`/api/sales/${sale.id}`).expect(400);
    await api.get(`/api/sales/${sale.id}`).expect(200);
  });
});
