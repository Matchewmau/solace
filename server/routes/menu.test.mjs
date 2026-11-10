import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext } from "../test-harness.mjs";

const ctx = await createTestContext();
afterAll(() => ctx.close());

describe("menu round-trip", () => {
  it("POST category -> POST item -> GET menu_items contains it with correct price_cents", async () => {
    const cat = await ctx.api
      .post("/api/categories")
      .send({ name: "Coffee RT", sort: 1 })
      .expect(201)
      .expect("Content-Type", /application\/json/);
    expect(cat.body.id).toEqual(expect.any(Number));
    expect(cat.body.name).toBe("Coffee RT");

    const item = await ctx.api
      .post("/api/menu_items")
      .send({
        category_id: cat.body.id,
        name: "Latte",
        price_cents: 12000,
        cost_cents: 4000,
      })
      .expect(201);
    expect(item.body.price_cents).toBe(12000);

    const list = await ctx.api.get("/api/menu_items").expect(200);
    const found = list.body.find((row) => row.id === item.body.id);
    expect(found).toMatchObject({ name: "Latte", price_cents: 12000 });
  });
});

describe("menu item constraint mapping", () => {
  it("duplicate POST / PATCH -> 400 {error}, never 500", async () => {
    // App-level pre-check (no schema UNIQUE): works on prod DBs as-is.
    const cat = await ctx.api
      .post("/api/categories")
      .send({ name: "Dupes" })
      .expect(201);
    await ctx.api
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name: "Dupe Drink", price_cents: 5000 })
      .expect(201);

    const dup = await ctx.api
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name: "Dupe Drink", price_cents: 6000 })
      .expect(400);
    expect(dup.body.error).toEqual(expect.any(String));

    const other = await ctx.api
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name: "Other Drink", price_cents: 5000 })
      .expect(201);
    const clash = await ctx.api
      .patch(`/api/menu_items/${other.body.id}`)
      .send({ name: "Dupe Drink" })
      .expect(400);
    expect(clash.body.error).toEqual(expect.any(String));
  });
});

// Isolated DB so variant history setup never leaks into other suites.
describe("menu item variants (Task 2)", () => {
  let ctxV;
  beforeAll(async () => {
    ctxV = await createTestContext();
  });
  afterAll(() => ctxV.close());

  async function categoryId(client, name) {
    const cats = await client.get("/api/categories").expect(200);
    const match = cats.body.find((row) => row.name === name);
    expect(match).toBeDefined();
    return match.id;
  }

  it("POST menu item with variants round-trips normalized options", async () => {
    const foodId = await categoryId(ctxV.api, "Food");
    const res = await ctxV.api
      .post("/api/menu_items")
      .send({
        category_id: foodId,
        name: "Ube Siomai",
        price_cents: 7000,
        variants: ["Fried", " Steamed ", "Fried"],
      });
    expect(res.status).toBe(201);
    expect(res.body.variants).toEqual(["Fried", "Steamed"]);
  });

  it("POST drops variants for a non-Food item (drinks are always iced)", async () => {
    const coffeeId = await categoryId(ctxV.api, "Coffee");
    const res = await ctxV.api
      .post("/api/menu_items")
      .send({
        category_id: coffeeId,
        name: "Iced-Only Drink",
        price_cents: 7000,
        variants: ["Iced"],
      })
      .expect(201);
    expect(res.body.variants).toEqual([]);
  });

  it("PATCH moving a Food item to a drink category clears variants, history intact", async () => {
    const foodId = await categoryId(ctxV.api, "Food");
    const coffeeId = await categoryId(ctxV.api, "Coffee");
    const item = (
      await ctxV.api
        .post("/api/menu_items")
        .send({
          category_id: foodId,
          name: "Move To Drink",
          price_cents: 5000,
          variants: ["Fried", "Steamed"],
        })
        .expect(201)
    ).body;
    const sale = await ctxV.db.run(
      "INSERT INTO sales (total_cents, payment, created_at) VALUES (?, ?, ?) returning id",
      [5000, "cash", "2026-10-15 10:00:00"],
    );
    await ctxV.db.run(
      "INSERT INTO sale_items (sale_id, menu_item_id, qty, unit_price_cents, variant) VALUES (?, ?, ?, ?, ?)",
      [sale.lastInsertRowid, item.id, 1, 5000, "Fried"],
    );

    const moved = await ctxV.api
      .patch(`/api/menu_items/${item.id}`)
      .send({ category_id: coffeeId })
      .expect(200);
    expect(moved.body.variants).toEqual([]);
    const history = await ctxV.db.all(
      "SELECT variant FROM sale_items WHERE menu_item_id = ?",
      [item.id],
    );
    expect(history.map((row) => row.variant)).toEqual(["Fried"]);
  });

  it("POST with empty options saves []", async () => {
    const foodId = await categoryId(ctxV.api, "Food");
    const res = await ctxV.api
      .post("/api/menu_items")
      .send({
        category_id: foodId,
        name: "Plain Food",
        price_cents: 5000,
        variants: ", , ",
      })
      .expect(201);
    expect(res.body.variants).toEqual([]);
  });

  it('POST with comma string "Fried, Steamed" saves ["Fried","Steamed"]', async () => {
    const foodId = await categoryId(ctxV.api, "Food");
    const res = await ctxV.api
      .post("/api/menu_items")
      .send({
        category_id: foodId,
        name: "Comma Food",
        price_cents: 5000,
        variants: "Fried, Steamed",
      })
      .expect(201);
    expect(res.body.variants).toEqual(["Fried", "Steamed"]);
  });

  it("PATCH removing a variant present in sale_items history returns 400 with history unchanged", async () => {
    const foodId = await categoryId(ctxV.api, "Food");
    const item = (
      await ctxV.api
        .post("/api/menu_items")
        .send({
          category_id: foodId,
          name: "History Siomai",
          price_cents: 5000,
          variants: ["Fried", "Steamed"],
        })
        .expect(201)
    ).body;
    const sale = await ctxV.db.run(
      "INSERT INTO sales (total_cents, payment, created_at) VALUES (?, ?, ?) returning id",
      [5000, "cash", "2026-10-15 10:00:00"],
    );
    await ctxV.db.run(
      "INSERT INTO sale_items (sale_id, menu_item_id, qty, unit_price_cents, variant) VALUES (?, ?, ?, ?, ?)",
      [sale.lastInsertRowid, item.id, 1, 5000, "Fried"],
    );
    const res = await ctxV.api
      .patch(`/api/menu_items/${item.id}`)
      .send({ variants: ["Steamed"] })
      .expect(400);
    expect(res.body.error).toEqual(expect.any(String));
    const history = await ctxV.db.all(
      "SELECT variant FROM sale_items WHERE menu_item_id = ?",
      [item.id],
    );
    expect(history.map((row) => row.variant)).toEqual(["Fried"]);
    const fetched = await ctxV.api
      .get(`/api/menu_items/${item.id}`)
      .expect(200);
    expect(fetched.body.variants).toEqual(["Fried", "Steamed"]);
  });

  it("GET list and GET by id return variants arrays (Siomai Fried/Steamed)", async () => {
    const list = await ctxV.api.get("/api/menu_items").expect(200);
    const siomai = list.body.find((row) => row.name === "Siomai");
    expect(siomai).toBeDefined();
    expect(siomai.variants).toEqual(["Fried", "Steamed"]);
    const fetched = await ctxV.api
      .get(`/api/menu_items/${siomai.id}`)
      .expect(200);
    expect(fetched.body.variants).toEqual(["Fried", "Steamed"]);
  });
});

// Isolated DB so the sales history seeded here never leaks into other suites.
describe("menu item sales totals", () => {
  let ctxT;
  beforeAll(async () => {
    ctxT = await createTestContext();
  });
  afterAll(() => ctxT.close());

  async function seedSale(
    itemId,
    qty,
    { voided = 0, unitPrice = 5000 } = {},
  ) {
    const sale = await ctxT.db.run(
      `insert into sales
         (total_cents, payment, voided, paid, daily_seq, created_at)
       values (?, 'cash', ?, ?, 1, ?) returning id`,
      [
        qty * unitPrice,
        voided,
        voided,
        new Date().toISOString().slice(0, 19).replace("T", " "),
      ],
    );
    await ctxT.db.run(
      `insert into sale_items
         (sale_id, menu_item_id, qty, unit_price_cents, variant)
       values (?, ?, ?, ?, null)`,
      [sale.lastInsertRowid, itemId, qty, unitPrice],
    );
  }

  it("GET sales-totals excludes voided sales", async () => {
    const cat = await ctxT.api
      .post("/api/categories")
      .send({ name: "Totals Cat" })
      .expect(201);
    const item = await ctxT.api
      .post("/api/menu_items")
      .send({
        category_id: cat.body.id,
        name: "Totals Item",
        price_cents: 5000,
      })
      .expect(201);
    const id = item.body.id;
    await seedSale(id, 2);
    await seedSale(id, 3, { voided: 1 });
    const res = await ctxT.api
      .get(`/api/menu_items/${id}/sales-totals`)
      .expect(200);
    expect(res.body).toEqual({
      menu_item_id: id,
      total_qty: 2,
      total_revenue_cents: 10000,
    });
  });

  it("GET sales-totals returns zeros when no sales", async () => {
    const cat = await ctxT.api
      .post("/api/categories")
      .send({ name: "Totals Empty Cat" })
      .expect(201);
    const item = await ctxT.api
      .post("/api/menu_items")
      .send({
        category_id: cat.body.id,
        name: "Totals Empty Item",
        price_cents: 5000,
      })
      .expect(201);
    const res = await ctxT.api
      .get(`/api/menu_items/${item.body.id}/sales-totals`)
      .expect(200);
    expect(res.body).toEqual({
      menu_item_id: item.body.id,
      total_qty: 0,
      total_revenue_cents: 0,
    });
  });

  it("GET sales-totals returns 404 for unknown item", async () => {
    const res = await ctxT.api
      .get("/api/menu_items/999999/sales-totals")
      .expect(404);
    expect(res.body.error).toEqual(expect.any(String));
  });

  it("returns aggregate numbers, not strings", async () => {
    const cat = await ctxT.api
      .post("/api/categories")
      .send({ name: "Agg" })
      .expect(201);
    const item = await ctxT.api
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name: "Agg Latte", price_cents: 7000 })
      .expect(201);
    await seedSale(item.body.id, 2, { unitPrice: 7000 });
    const totals = await ctxT.api
      .get(`/api/menu_items/${item.body.id}/sales-totals`)
      .expect(200);
    expect(totals.body).toEqual({
      menu_item_id: item.body.id,
      total_qty: 2,
      total_revenue_cents: 14000,
    });
  });
});
