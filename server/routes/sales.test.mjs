import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext } from "../test-harness.mjs";

const ctx = await createTestContext();
afterAll(() => ctx.close());

const { api } = ctx;

describe("sales round-trip", () => {
  it("POST /api/sales computes total from DB prices, GET /:id returns items", async () => {
    const cat = await api
      .post("/api/categories")
      .send({ name: "Tea" })
      .expect(201);
    const item = await api
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name: "Chai", price_cents: 8000 })
      .expect(201);

    // Attempt to smuggle a client-side total; server must ignore it.
    const sale = await api
      .post("/api/sales")
      .send({
        payment: "cash",
        total_cents: 1,
        items: [{ menu_item_id: item.body.id, qty: 2 }],
      })
      .expect(201);
    expect(sale.body.total_cents).toBe(16000);
    expect(sale.body.payment).toBe("cash");

    const fetched = await api
      .get(`/api/sales/${sale.body.id}`)
      .expect(200);
    expect(fetched.body.total_cents).toBe(16000);
    expect(fetched.body.items).toHaveLength(1);
    expect(fetched.body.items[0]).toMatchObject({
      menu_item_id: item.body.id,
      qty: 2,
      unit_price_cents: 8000,
    });
  });
});

describe("sales validation", () => {
  it("bad payment -> 400 {error}", async () => {
    const cat = await api
      .post("/api/categories")
      .send({ name: "Validation" })
      .expect(201);
    const item = await api
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name: "Mocha", price_cents: 9000 })
      .expect(201);

    const res = await api
      .post("/api/sales")
      .send({
        payment: "card",
        items: [{ menu_item_id: item.body.id, qty: 1 }],
      })
      .expect(400);
    expect(res.body.error).toEqual(expect.any(String));
  });

  it("unknown item -> 400 {error}", async () => {
    const res = await api
      .post("/api/sales")
      .send({ payment: "gcash", items: [{ menu_item_id: 999999, qty: 1 }] })
      .expect(400);
    expect(res.body.error).toEqual(expect.any(String));
  });

  it("empty items / bad qty -> 400 {error}", async () => {
    await api
      .post("/api/sales")
      .send({ payment: "cash", items: [] })
      .expect(400);
    await api
      .post("/api/sales")
      .send({ payment: "cash", items: [{ menu_item_id: 1, qty: 0 }] })
      .expect(400);
  });

  it("inactive item -> 400 {error}", async () => {
    const cat = await api
      .post("/api/categories")
      .send({ name: "Off-menu" })
      .expect(201);
    const item = await api
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name: "Retired", price_cents: 5000 })
      .expect(201);
    await api
      .patch(`/api/menu_items/${item.body.id}`)
      .send({ active: 0 })
      .expect(200);
    const res = await api
      .post("/api/sales")
      .send({ payment: "cash", items: [{ menu_item_id: item.body.id, qty: 1 }] })
      .expect(400);
    expect(res.body.error).toEqual(expect.any(String));
  });
});

describe("sales void/edit + daily summary (Task 8)", () => {
  // Isolated DB so summary counts are exact (the shared DB above already
  // holds sales from earlier suites with server-generated timestamps).
  let ctxSummary;
  let itemA;
  let itemB;

  beforeAll(async () => {
    ctxSummary = await createTestContext();
  });
  afterAll(() => ctxSummary.close());

  const today = () => new Date().toISOString().slice(0, 10);

  it("setup: category + two active items", async () => {
    const cat = await ctxSummary.api
      .post("/api/categories")
      .send({ name: "Task8" })
      .expect(201);
    itemA = (
      await ctxSummary.api
        .post("/api/menu_items")
        .send({ category_id: cat.body.id, name: "Drink A", price_cents: 8000 })
        .expect(201)
    ).body;
    itemB = (
      await ctxSummary.api
        .post("/api/menu_items")
        .send({ category_id: cat.body.id, name: "Drink B", price_cents: 5000 })
        .expect(201)
    ).body;
  });

  it("summary filters by UTC date prefix; empty day is zeros; malformed date -> 400", async () => {
    await ctxSummary.db.run(
      "insert into sales (total_cents, payment, created_at) values (?, ?, ?)",
      [4200, "cash", "2000-01-05 10:00:00"],
    );
    await ctxSummary.db.run(
      "insert into sale_days (day, last_seq) values (?, 1)",
      ["2000-01-05"],
    );

    const scoped = await ctxSummary.api
      .get("/api/sales/summary?date=2000-01-05")
      .expect(200);
    expect(scoped.body).toMatchObject({
      date: "2000-01-05",
      cash_total_cents: 4200,
      gcash_total_cents: 0,
      sale_count: 1,
      voided_count: 0,
    });

    const empty = await ctxSummary.api
      .get("/api/sales/summary?date=2000-01-06")
      .expect(200);
    expect(empty.body).toMatchObject({
      date: "2000-01-06",
      cash_total_cents: 0,
      gcash_total_cents: 0,
      sale_count: 0,
      voided_count: 0,
    });

    // The backdated sale must not leak into today's UTC-date summary.
    const current = await ctxSummary.api
      .get(`/api/sales/summary?date=${today()}`)
      .expect(200);
    expect(current.body.date).toBe(today());
    expect(current.body.cash_total_cents).not.toBe(4200);

    for (const bad of ["not-a-date", "2026-13-99", "2026-10-13T10:00", "13-10-2026"]) {
      const res = await ctxSummary.api
        .get(`/api/sales/summary?date=${bad}`)
        .expect(400);
      expect(res.body.error).toEqual(expect.any(String));
    }
  });

  it("summary defaults to today's UTC date and is not captured by /:id", async () => {
    const fallback = await ctxSummary.api.get("/api/sales/summary").expect(200);
    expect(fallback.body.date).toBe(today());
    expect(fallback.body).toHaveProperty("cash_total_cents");
    expect(fallback.body).toHaveProperty("gcash_total_cents");
    expect(fallback.body).toHaveProperty("sale_count");
    expect(fallback.body).toHaveProperty("voided_count");

    // parseId("summary") is null -> 404; proves /summary has its own route.
    const notId = await ctxSummary.api.get("/api/sales/summaryx").expect(404);
    expect(notId.body.error).toEqual(expect.any(String));
    const nonNumeric = await ctxSummary.api.get("/api/sales/abc").expect(404);
    expect(nonNumeric.body.error).toEqual(expect.any(String));
  });

  it("summary returns aggregate numbers, not strings", async () => {
    await ctxSummary.api
      .post("/api/sales")
      .send({ payment: "cash", items: [{ menu_item_id: itemA.id, qty: 2 }] })
      .expect(201);
    await ctxSummary.api
      .post("/api/sales")
      .send({ payment: "gcash", items: [{ menu_item_id: itemB.id, qty: 1 }] })
      .expect(201);

    const summary = await ctxSummary.api
      .get(`/api/sales/summary?date=${today()}`)
      .expect(200);
    expect(summary.body).toEqual({
      date: today(),
      cash_total_cents: 16000,
      gcash_total_cents: 5000,
      sale_count: 2,
      voided_count: 0,
      next_order_number: 3,
    });
  });
});

// Each case needs a fresh PGlite context so today's sequence starts at 1.
describe("daily order numbers", () => {
  async function withFreshContext(run) {
    const fresh = await createTestContext();
    try {
      return await run(fresh);
    } finally {
      await fresh.close();
    }
  }

  it("POST assigns daily_seq 1,2 per UTC day", async () => {
    await withFreshContext(async ({ api: freshApi }) => {
      const cat = await freshApi
        .post("/api/categories")
        .send({ name: "DailySeq" })
        .expect(201);
      const item = (
        await freshApi
          .post("/api/menu_items")
          .send({
            category_id: cat.body.id,
            name: "Seq Drink",
            price_cents: 5000,
          })
          .expect(201)
      ).body;
      const a = await freshApi
        .post("/api/sales")
        .send({ payment: "cash", items: [{ menu_item_id: item.id, qty: 1 }] })
        .expect(201);
      const b = await freshApi
        .post("/api/sales")
        .send({ payment: "cash", items: [{ menu_item_id: item.id, qty: 1 }] })
        .expect(201);
      expect(a.body.daily_seq).toBe(1);
      expect(b.body.daily_seq).toBe(2);
      const summary = await freshApi.get("/api/sales/summary").expect(200);
      expect(summary.body.next_order_number).toBe(3);
    });
  });

  it("UTC day rollover resets daily_seq: prior-day rows never consume today's numbers", async () => {
    await withFreshContext(async ({ api: freshApi, db }) => {
      const cat = await freshApi
        .post("/api/categories")
        .send({ name: "DailySeqRollover" })
        .expect(201);
      const item = (
        await freshApi
          .post("/api/menu_items")
          .send({
            category_id: cat.body.id,
            name: "Rollover Drink",
            price_cents: 5000,
          })
          .expect(201)
      ).body;
      const oldDate = new Date(Date.now() - 86400000)
        .toISOString()
        .slice(0, 10);
      const today = new Date().toISOString().slice(0, 10);
      await db.run(
        "insert into sales (total_cents, payment, created_at) values (?, ?, ?)",
        [4200, "cash", `${oldDate} 10:00:00`],
      );
      await db.run(
        "insert into sale_days (day, last_seq) values (?, 1)",
        [oldDate],
      );
      const posted = (
        await freshApi
          .post("/api/sales")
          .send({ payment: "cash", items: [{ menu_item_id: item.id, qty: 1 }] })
          .expect(201)
      ).body;
      expect(posted.daily_seq).toBe(1);
      const current = await freshApi
        .get(`/api/sales/summary?date=${today}`)
        .expect(200);
      expect(current.body.sale_count).toBe(1);
      expect(current.body.next_order_number).toBe(2);
      // The prior-day summary is unaffected by today's POST.
      const scoped = await freshApi
        .get(`/api/sales/summary?date=${oldDate}`)
        .expect(200);
      expect(scoped.body).toMatchObject({
        date: oldDate,
        cash_total_cents: 4200,
        sale_count: 1,
        voided_count: 0,
        next_order_number: 2,
      });
    });
  });

  it("allocates unique daily sequences for concurrent sales", async () => {
    await withFreshContext(async ({ api: freshApi }) => {
      const cat = await freshApi
        .post("/api/categories")
        .send({ name: "Race" })
        .expect(201);
      const item = await freshApi
        .post("/api/menu_items")
        .send({ category_id: cat.body.id, name: "Race Latte", price_cents: 100 })
        .expect(201);
      const sales = await Promise.all(
        Array.from({ length: 8 }, () =>
          freshApi
            .post("/api/sales")
            .send({
              payment: "cash",
              items: [{ menu_item_id: item.body.id, qty: 1 }],
            })
            .expect(201),
        ),
      );
      expect(sales.map((r) => r.body.daily_seq).sort((a, b) => a - b)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8,
      ]);
    });
  });
});

describe("sale line variants (Task 3)", () => {
  async function foodSiomaiId() {
    const list = await api.get("/api/menu_items").expect(200);
    const siomai = list.body.find((row) => row.name === "Siomai");
    expect(siomai).toBeDefined();
    expect(siomai.price_cents).toBe(5000);
    expect(siomai.variants).toEqual(["Fried", "Steamed"]);
    return siomai.id;
  }

  async function plainItemId(name) {
    const cat = await api
      .post("/api/categories")
      .send({ name: `Task3 ${name}` })
      .expect(201);
    const item = await api
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name, price_cents: 5000 })
      .expect(201);
    expect(item.body.variants).toEqual([]);
    return item.body.id;
  }

  it("POST sale stores the chosen variant per line", async () => {
    const siomaiId = await foodSiomaiId();
    const res = await api
      .post("/api/sales")
      .send({
        payment: "cash",
        items: [{ menu_item_id: siomaiId, qty: 1, variant: "Fried" }],
      })
      .expect(201);
    expect(res.body.items[0].variant).toBe("Fried");
    const fetched = await api.get(`/api/sales/${res.body.id}`).expect(200);
    expect(fetched.body.items[0].variant).toBe("Fried");
  });

  it("POST sale with a variant for an item without variants returns 400", async () => {
    const plainId = await plainItemId("Plain Coffee");
    const res = await api
      .post("/api/sales")
      .send({
        payment: "cash",
        items: [{ menu_item_id: plainId, qty: 1, variant: "Hot" }],
      })
      .expect(400);
    expect(res.body.error).toEqual(expect.any(String));
  });

  it("POST sale with an unknown variant string returns 400", async () => {
    const siomaiId = await foodSiomaiId();
    const res = await api
      .post("/api/sales")
      .send({
        payment: "cash",
        items: [{ menu_item_id: siomaiId, qty: 1, variant: "Boiled" }],
      })
      .expect(400);
    expect(res.body.error).toEqual(expect.any(String));
  });

  it("POST sale with omitted variant stores NULL and returns null", async () => {
    const siomaiId = await foodSiomaiId();
    const res = await api
      .post("/api/sales")
      .send({ payment: "cash", items: [{ menu_item_id: siomaiId, qty: 1 }] })
      .expect(201);
    expect(res.body.items[0].variant).toBeNull();
    const fetched = await api.get(`/api/sales/${res.body.id}`).expect(200);
    expect(fetched.body.items[0].variant).toBeNull();
  });
});
