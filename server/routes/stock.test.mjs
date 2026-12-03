import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedDevDb } from "../db/seed-cloud.mjs";
import { RECIPES } from "../db/recipe-data.mjs";
import { createTestContext } from "../test-harness.mjs";

// The stock API/CRUD, price, and seed-helper suites each get their own context
// so mutations and exact collection assertions cannot leak between them.
describe("stock API", () => {
  let ctx;

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => {
    await ctx.close();
  });

  describe("stock_items CRUD (Task 10)", () => {
    it("POST creates with defaults (qty 0, low_threshold 0) -> 201", async () => {
      const res = await ctx.api
        .post("/api/stock_items")
        .send({ name: "Milk", unit: "ml" })
        .expect(201);
      expect(res.body).toMatchObject({
        name: "Milk",
        unit: "ml",
        qty: 0,
        low_threshold: 0,
      });
      expect(res.body.id).toEqual(expect.any(Number));
    });

    it("POST validates: missing name, non-string unit, negative qty/threshold -> 400", async () => {
      await ctx.api
        .post("/api/stock_items")
        .send({ unit: "ml" })
        .expect(400);
      await ctx.api
        .post("/api/stock_items")
        .send({ name: "  ", unit: "ml" })
        .expect(400);
      await ctx.api
        .post("/api/stock_items")
        .send({ name: "Sugar", unit: 5 })
        .expect(400);
      await ctx.api
        .post("/api/stock_items")
        .send({ name: "Sugar", unit: "g", qty: -1 })
        .expect(400);
      await ctx.api
        .post("/api/stock_items")
        .send({ name: "Sugar", unit: "g", low_threshold: -2 })
        .expect(400);
      for (const res of [
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Sugar", unit: "g", qty: "10" }),
      ]) {
        expect(res.body.error).toEqual(expect.any(String));
      }
    });

    it("GET list contains created rows; GET :id round-trips; unknown -> 404", async () => {
      const created = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Coffee", unit: "ml", qty: 120, low_threshold: 50 })
          .expect(201)
      ).body;
      const list = await ctx.api.get("/api/stock_items").expect(200);
      expect(list.body.find((row) => row.id === created.id)).toMatchObject({
        name: "Coffee",
        qty: 120,
        low_threshold: 50,
      });
      const fetched = await ctx.api
        .get(`/api/stock_items/${created.id}`)
        .expect(200);
      expect(fetched.body).toMatchObject({ name: "Coffee", unit: "ml" });
      await ctx.api.get("/api/stock_items/999999").expect(404);
      await ctx.api.get("/api/stock_items/abc").expect(404);
    });

    it("PATCH sets any subset and preserves the rest; bad values -> 400", async () => {
      const created = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Sprite", unit: "btl", qty: 10, low_threshold: 4 })
          .expect(201)
      ).body;
      const patched = await ctx.api
        .patch(`/api/stock_items/${created.id}`)
        .send({ low_threshold: 6 })
        .expect(200);
      expect(patched.body).toMatchObject({
        name: "Sprite",
        unit: "btl",
        qty: 10,
        low_threshold: 6,
      });
      await ctx.api
        .patch(`/api/stock_items/${created.id}`)
        .send({ qty: -1 })
        .expect(400);
      await ctx.api
        .patch(`/api/stock_items/${created.id}`)
        .send({ name: "" })
        .expect(400);
      await ctx.api
        .patch("/api/stock_items/999999")
        .send({ qty: 1 })
        .expect(404);
    });

    it("DELETE -> 204, then GET -> 404; unknown -> 404; item with movements -> 400", async () => {
      const doomed = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Doomed Beans", unit: "g", qty: 5 })
          .expect(201)
      ).body;
      await ctx.api.delete(`/api/stock_items/${doomed.id}`).expect(204);
      await ctx.api.get(`/api/stock_items/${doomed.id}`).expect(404);
      await ctx.api.delete("/api/stock_items/999999").expect(404);

      const ledgered = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Ledgered Beans", unit: "g", qty: 5 })
          .expect(201)
      ).body;
      await ctx.api
        .post("/api/stock_movements")
        .send({ stock_item_id: ledgered.id, delta: 5, reason: "delivery" })
        .expect(201);
      const blocked = await ctx.api
        .delete(`/api/stock_items/${ledgered.id}`)
        .expect(400);
      expect(blocked.body.error).toEqual(expect.any(String));
    });
  });

  describe("stock_movements ledger (Task 10)", () => {
    it("delivery applies its delta to qty in the same call", async () => {
      const item = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Ledger Milk", unit: "ml" })
          .expect(201)
      ).body;
      const movement = await ctx.api
        .post("/api/stock_movements")
        .send({ stock_item_id: item.id, delta: 50, reason: "delivery" })
        .expect(201);
      expect(movement.body).toMatchObject({
        stock_item_id: item.id,
        delta: 50,
        reason: "delivery",
      });
      const after = await ctx.api
        .get(`/api/stock_items/${item.id}`)
        .expect(200);
      expect(after.body.qty).toBe(50);
    });

    it("waste subtracts; set-count posts adjustment delta = newCount - currentQty", async () => {
      const item = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Count Milk", unit: "ml" })
          .expect(201)
      ).body;
      await ctx.api
        .post("/api/stock_movements")
        .send({ stock_item_id: item.id, delta: 50, reason: "delivery" })
        .expect(201);
      await ctx.api
        .post("/api/stock_movements")
        .send({ stock_item_id: item.id, delta: -5, reason: "waste" })
        .expect(201);
      const mid = await ctx.api
        .get(`/api/stock_items/${item.id}`)
        .expect(200);
      expect(mid.body.qty).toBe(45);

      // Set-count rule: the client computes delta = newCount - currentQty.
      const currentQty = mid.body.qty;
      const newCount = 100;
      const setCount = await ctx.api
        .post("/api/stock_movements")
        .send({
          stock_item_id: item.id,
          delta: newCount - currentQty,
          reason: "adjustment",
        })
        .expect(201);
      expect(setCount.body.delta).toBe(55);
      const after = await ctx.api
        .get(`/api/stock_items/${item.id}`)
        .expect(200);
      expect(after.body.qty).toBe(100);
    });

    it("movement that would make qty negative -> 400 and qty unchanged", async () => {
      const item = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Thin Stock", unit: "ml", qty: 3 })
          .expect(201)
      ).body;
      const res = await ctx.api
        .post("/api/stock_movements")
        .send({ stock_item_id: item.id, delta: -5, reason: "waste" })
        .expect(400);
      expect(res.body.error).toEqual(expect.any(String));
      const after = await ctx.api
        .get(`/api/stock_items/${item.id}`)
        .expect(200);
      expect(after.body.qty).toBe(3);
    });

    it("bad reason -> 400; zero/non-numeric delta -> 400; bad id -> 400; unknown item -> 404", async () => {
      const item = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Strict Stock", unit: "ml", qty: 10 })
          .expect(201)
      ).body;
      for (const body of [
        { stock_item_id: item.id, delta: 5, reason: "sale" },
        { stock_item_id: item.id, delta: 5, reason: "" },
        { stock_item_id: item.id, delta: 5 },
        { stock_item_id: item.id, delta: 0, reason: "adjustment" },
        { stock_item_id: item.id, delta: "5", reason: "delivery" },
        { stock_item_id: item.id, delta: Number.NaN, reason: "delivery" },
        { delta: 5, reason: "delivery" },
        { stock_item_id: "abc", delta: 5, reason: "delivery" },
      ]) {
        const res = await ctx.api
          .post("/api/stock_movements")
          .send(body)
          .expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }
      const missing = await ctx.api
        .post("/api/stock_movements")
        .send({ stock_item_id: 999999, delta: 5, reason: "delivery" })
        .expect(404);
      expect(missing.body.error).toEqual(expect.any(String));
    });

    it("GET filters by stock_item_id and returns latest-first; all when absent", async () => {
      const itemA = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Filter A", unit: "ml", qty: 100 })
          .expect(201)
      ).body;
      const itemB = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Filter B", unit: "ml", qty: 100 })
          .expect(201)
      ).body;
      await ctx.api
        .post("/api/stock_movements")
        .send({ stock_item_id: itemA.id, delta: 10, reason: "delivery" })
        .expect(201);
      await ctx.api
        .post("/api/stock_movements")
        .send({ stock_item_id: itemA.id, delta: -2, reason: "waste" })
        .expect(201);
      await ctx.api
        .post("/api/stock_movements")
        .send({ stock_item_id: itemB.id, delta: 7, reason: "delivery" })
        .expect(201);

      const filtered = await ctx.api
        .get(`/api/stock_movements?stock_item_id=${itemA.id}`)
        .expect(200);
      // The starting qty is journaled as an opening adjustment.
      expect(filtered.body).toHaveLength(3);
      expect(filtered.body.map((m) => m.delta)).toEqual([-2, 10, 100]);
      expect(filtered.body[2]).toMatchObject({ reason: "adjustment", note: "Opening count" });
      for (const m of filtered.body) {
        expect(m.stock_item_id).toBe(itemA.id);
      }
      const all = await ctx.api.get("/api/stock_movements").expect(200);
      expect(all.body.length).toBeGreaterThanOrEqual(3);
      const bad = await ctx.api
        .get("/api/stock_movements?stock_item_id=abc")
        .expect(400);
      expect(bad.body.error).toEqual(expect.any(String));
    });

    it("?low=1 flags qty == threshold (boundary) and below, not above", async () => {
      const boundary = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Low Boundary", unit: "ml", qty: 5, low_threshold: 5 })
          .expect(201)
      ).body;
      const below = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Low Below", unit: "ml", qty: 2, low_threshold: 5 })
          .expect(201)
      ).body;
      const above = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Low Above", unit: "ml", qty: 6, low_threshold: 5 })
          .expect(201)
      ).body;
      const low = await ctx.api.get("/api/stock_items?low=1").expect(200);
      const ids = low.body.map((row) => row.id);
      expect(ids).toContain(boundary.id);
      expect(ids).toContain(below.id);
      expect(ids).not.toContain(above.id);
    });
  });

  describe("stock usage ledger (Task 5)", () => {
    it("used movements subtract and carry the note into the ledger", async () => {
      const item = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Usage Milk", unit: "ml", qty: 10 })
          .expect(201)
      ).body;
      const movement = await ctx.api
        .post("/api/stock_movements")
        .send({
          stock_item_id: item.id,
          delta: -3,
          reason: "used",
          note: "  2 Spanish Lattes  ",
        })
        .expect(201);
      expect(movement.body).toMatchObject({
        stock_item_id: item.id,
        delta: -3,
        reason: "used",
        note: "2 Spanish Lattes",
      });

      const after = await ctx.api
        .get(`/api/stock_items/${item.id}`)
        .expect(200);
      expect(after.body.qty).toBe(7);

      // History rows carry the note plus the item's name and unit.
      const ledger = await ctx.api
        .get(`/api/stock_movements?stock_item_id=${item.id}`)
        .expect(200);
      expect(ledger.body[0]).toMatchObject({
        reason: "used",
        note: "2 Spanish Lattes",
        item_name: "Usage Milk",
        item_unit: "ml",
      });
    });

    it("rejects a non-string note and notes longer than 120 chars", async () => {
      const item = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Strict Note Milk", unit: "ml", qty: 10 })
          .expect(201)
      ).body;
      for (const note of [5, "x".repeat(121)]) {
        const res = await ctx.api
          .post("/api/stock_movements")
          .send({ stock_item_id: item.id, delta: -1, reason: "used", note })
          .expect(400);
        expect(res.body.error).toEqual(expect.any(String));
      }
    });

    it("GET stock items does not expose recipe-derived used_in links", async () => {
      const category = await ctx.db.run(
        "INSERT INTO categories (name) VALUES ('Usage Test') returning id",
      );
      const menu = await ctx.db.run(
        "INSERT INTO menu_items (category_id, name, price_cents) VALUES (?, ?, ?) returning id",
        [category.lastInsertRowid, "Usage Latte", 15000],
      );
      const recipe = await ctx.db.run(
        "INSERT INTO recipes (menu_item_id, steps) VALUES (?, '') returning id",
        [menu.lastInsertRowid],
      );
      await ctx.db.run(
        "INSERT INTO recipe_lines (recipe_id, ingredient, qty, unit) VALUES (?, ?, ?, ?)",
        [recipe.lastInsertRowid, "usage sugar", 20, "g"],
      );

      const item = (
        await ctx.api
          .post("/api/stock_items")
          .send({ name: "Usage Sugar", unit: "g" })
          .expect(201)
      ).body;
      const list = await ctx.api.get("/api/stock_items").expect(200);
      expect(list.body.find((row) => row.id === item.id)).not.toHaveProperty(
        "used_in",
      );
      const single = await ctx.api
        .get(`/api/stock_items/${item.id}`)
        .expect(200);
      expect(single.body).not.toHaveProperty("used_in");
    });

    it("no longer exposes a recipe sync endpoint", async () => {
      await ctx.api.post("/api/stock_items/sync-recipes").expect(404);
    });
  });
});

describe("stock_items price_cents (Task 7)", () => {
  let ctx;

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => {
    await ctx.close();
  });

  it("POST defaults price to 0 and round-trips an explicit price", async () => {
    const plain = (
      await ctx.api
        .post("/api/stock_items")
        .send({ name: "Priceless Salt", unit: "g" })
        .expect(201)
    ).body;
    expect(plain.price_cents).toBe(0);

    const priced = (
      await ctx.api
        .post("/api/stock_items")
        .send({ name: "Priced Beans", unit: "g", qty: 4, price_cents: 250 })
        .expect(201)
    ).body;
    expect(priced.price_cents).toBe(250);

    const fetched = await ctx.api
      .get(`/api/stock_items/${priced.id}`)
      .expect(200);
    expect(fetched.body).toMatchObject({
      name: "Priced Beans",
      price_cents: 250,
    });

    const list = await ctx.api.get("/api/stock_items").expect(200);
    expect(
      list.body.find((row) => row.id === priced.id),
    ).toMatchObject({ price_cents: 250 });
  });

  it("PATCH round-trips price and preserves it when omitted", async () => {
    const created = (
      await ctx.api
        .post("/api/stock_items")
        .send({ name: "Patch Beans", unit: "g", price_cents: 100 })
        .expect(201)
    ).body;
    const patched = await ctx.api
      .patch(`/api/stock_items/${created.id}`)
      .send({ price_cents: 375 })
      .expect(200);
    expect(patched.body.price_cents).toBe(375);

    const kept = await ctx.api
      .patch(`/api/stock_items/${created.id}`)
      .send({ qty: 9 })
      .expect(200);
    expect(kept.body).toMatchObject({ qty: 9, price_cents: 375 });
  });

  it("POST/PATCH reject negative and non-integer price with {error}", async () => {
    for (const body of [
      { name: "Neg Beans", unit: "g", price_cents: -1 },
      { name: "Float Beans", unit: "g", price_cents: 1.5 },
      { name: "String Beans", unit: "g", price_cents: "100" },
    ]) {
      const res = await ctx.api.post("/api/stock_items").send(body).expect(400);
      expect(res.body.error).toEqual(expect.any(String));
    }
    const created = (
      await ctx.api
        .post("/api/stock_items")
        .send({ name: "Strict Price Beans", unit: "g" })
        .expect(201)
    ).body;
    for (const body of [{ price_cents: -5 }, { price_cents: 2.5 }]) {
      const res = await ctx.api
        .patch(`/api/stock_items/${created.id}`)
        .send(body)
        .expect(400);
      expect(res.body.error).toEqual(expect.any(String));
    }
  });

  it("seed-style INSERT without price still works (defaults to 0)", async () => {
    const info = await ctx.db.run(
      "INSERT INTO stock_items (name, unit, qty, low_threshold) VALUES (?, ?, 0, 0) returning id",
      ["Seed Beans", "g"],
    );
    const fetched = await ctx.api
      .get(`/api/stock_items/${info.lastInsertRowid}`)
      .expect(200);
    expect(fetched.body.price_cents).toBe(0);
  });
});

describe("seed-stock idempotent (Task 10)", () => {
  let ctx;

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => {
    await ctx.close();
  });

  it("creates one row per DISTINCT recipe pair (Ice with empty unit), then skips all on re-run", async () => {
    const pairKey = (name, unit) => JSON.stringify([name, unit]);
    const expected = new Set(
      RECIPES.flatMap((recipe) =>
        recipe.lines.map((line) =>
          pairKey(line.ingredient, line.unit ?? ""),
        ),
      ),
    );

    await seedDevDb(ctx.db);
    const first = await ctx.db.all(
      "SELECT name, unit, qty FROM stock_items ORDER BY name, unit",
    );
    expect(first).toHaveLength(expected.size);
    expect(new Set(first.map((row) => pairKey(row.name, row.unit)))).toEqual(
      expected,
    );
    for (const row of first) {
      expect(row.qty).toBe(0);
    }
    expect(first).toContainEqual({ name: "Ice", unit: "", qty: 0 });

    await seedDevDb(ctx.db);
    const second = await ctx.db.all(
      "SELECT name, unit FROM stock_items ORDER BY name, unit",
    );
    expect(second).toHaveLength(expected.size);
    expect(new Set(second.map((row) => pairKey(row.name, row.unit)))).toEqual(
      expected,
    );
  });
});
