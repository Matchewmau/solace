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

// Fresh DB for the void/edit cases: the exact-total void/unvoid assertions
// below must not see today's sales from any other suite. Setup runs first and
// the void/unvoid case runs before any other case that creates today's sales.
describe("sales void/edit (Task 9)", () => {
  let ctxEdit;
  let itemA;
  let itemB;

  beforeAll(async () => {
    ctxEdit = await createTestContext();
  });
  afterAll(() => ctxEdit.close());

  const today = () => new Date().toISOString().slice(0, 10);

  it("setup: category + two active items", async () => {
    const cat = await ctxEdit.api
      .post("/api/categories")
      .send({ name: "Task9Edit" })
      .expect(201);
    itemA = (
      await ctxEdit.api
        .post("/api/menu_items")
        .send({ category_id: cat.body.id, name: "Edit Drink A", price_cents: 8000 })
        .expect(201)
    ).body;
    itemB = (
      await ctxEdit.api
        .post("/api/menu_items")
        .send({ category_id: cat.body.id, name: "Edit Drink B", price_cents: 5000 })
        .expect(201)
    ).body;
  });

  it("void excludes a sale from totals+count but keeps it in voided_count; unvoid restores", async () => {
    const cashSale = (
      await ctxEdit.api
        .post("/api/sales")
        .send({ payment: "cash", items: [{ menu_item_id: itemA.id, qty: 2 }] })
        .expect(201)
    ).body;
    expect(cashSale.total_cents).toBe(16000);
    await ctxEdit.api
      .post("/api/sales")
      .send({ payment: "gcash", items: [{ menu_item_id: itemB.id, qty: 1 }] })
      .expect(201);

    const before = await ctxEdit.api
      .get(`/api/sales/summary?date=${today()}`)
      .expect(200);
    expect(before.body).toMatchObject({
      date: today(),
      cash_total_cents: 16000,
      gcash_total_cents: 5000,
      sale_count: 2,
      voided_count: 0,
    });

    const voided = await ctxEdit.api
      .patch(`/api/sales/${cashSale.id}`)
      .send({ voided: 1 })
      .expect(200);
    expect(voided.body.voided).toBe(1);
    expect(voided.body.items).toHaveLength(1);

    const during = await ctxEdit.api
      .get(`/api/sales/summary?date=${today()}`)
      .expect(200);
    expect(during.body).toMatchObject({
      cash_total_cents: 0,
      gcash_total_cents: 5000,
      sale_count: 1,
      voided_count: 1,
    });

    const unvoided = await ctxEdit.api
      .patch(`/api/sales/${cashSale.id}`)
      .send({ voided: 0 })
      .expect(200);
    expect(unvoided.body.voided).toBe(0);

    const after = await ctxEdit.api
      .get(`/api/sales/summary?date=${today()}`)
      .expect(200);
    expect(after.body).toMatchObject({
      cash_total_cents: 16000,
      gcash_total_cents: 5000,
      sale_count: 2,
      voided_count: 0,
    });
  });

  it("PUT items replaces lines and recomputes the total (client total ignored)", async () => {
    const sale = (
      await ctxEdit.api
        .post("/api/sales")
        .send({ payment: "cash", items: [{ menu_item_id: itemA.id, qty: 1 }] })
        .expect(201)
    ).body;
    expect(sale.total_cents).toBe(8000);

    const updated = await ctxEdit.api
      .put(`/api/sales/${sale.id}/items`)
      .send({
        items: [{ menu_item_id: itemB.id, qty: 3 }],
        total_cents: 1,
      })
      .expect(200);
    expect(updated.body.total_cents).toBe(15000);
    expect(updated.body.items).toHaveLength(1);
    expect(updated.body.items[0]).toMatchObject({
      menu_item_id: itemB.id,
      qty: 3,
      unit_price_cents: 5000,
    });

    const fetched = await ctxEdit.api
      .get(`/api/sales/${sale.id}`)
      .expect(200);
    expect(fetched.body.total_cents).toBe(15000);
  });

  it("PUT on a voided sale -> 400 (unvoid first)", async () => {
    const sale = (
      await ctxEdit.api
        .post("/api/sales")
        .send({ payment: "gcash", items: [{ menu_item_id: itemA.id, qty: 1 }] })
        .expect(201)
    ).body;
    await ctxEdit.api
      .patch(`/api/sales/${sale.id}`)
      .send({ voided: 1 })
      .expect(200);
    const res = await ctxEdit.api
      .put(`/api/sales/${sale.id}/items`)
      .send({ items: [{ menu_item_id: itemB.id, qty: 1 }] })
      .expect(400);
    expect(res.body.error).toEqual(expect.any(String));
    await ctxEdit.api
      .patch(`/api/sales/${sale.id}`)
      .send({ voided: 0 })
      .expect(200);
  });

  it("PUT rejects bad items: empty, bad qty, unknown/inactive item", async () => {
    const sale = (
      await ctxEdit.api
        .post("/api/sales")
        .send({ payment: "cash", items: [{ menu_item_id: itemA.id, qty: 1 }] })
        .expect(201)
    ).body;
    await ctxEdit.api
      .put(`/api/sales/${sale.id}/items`)
      .send({ items: [] })
      .expect(400);
    await ctxEdit.api
      .put(`/api/sales/${sale.id}/items`)
      .send({ items: [{ menu_item_id: itemA.id, qty: 0 }] })
      .expect(400);
    await ctxEdit.api
      .put(`/api/sales/${sale.id}/items`)
      .send({ items: [{ menu_item_id: 999999, qty: 1 }] })
      .expect(400);

    const retired = (
      await ctxEdit.api
        .post("/api/menu_items")
        .send({
          category_id: itemA.category_id,
          name: "Retired 9",
          price_cents: 5000,
        })
        .expect(201)
    ).body;
    await ctxEdit.api
      .patch(`/api/menu_items/${retired.id}`)
      .send({ active: 0 })
      .expect(200);
    await ctxEdit.api
      .put(`/api/sales/${sale.id}/items`)
      .send({ items: [{ menu_item_id: retired.id, qty: 1 }] })
      .expect(400);
  });

  it("PATCH validates voided flag and ids", async () => {
    const sale = (
      await ctxEdit.api
        .post("/api/sales")
        .send({ payment: "cash", items: [{ menu_item_id: itemA.id, qty: 1 }] })
        .expect(201)
    ).body;
    await ctxEdit.api
      .patch(`/api/sales/${sale.id}`)
      .send({ voided: 5 })
      .expect(400);
    await ctxEdit.api.patch(`/api/sales/${sale.id}`).send({}).expect(400);
    await ctxEdit.api.patch("/api/sales/999999").send({ voided: 1 }).expect(404);
    await ctxEdit.api.patch("/api/sales/abc").send({ voided: 1 }).expect(404);
    await ctxEdit.api
      .put("/api/sales/999999/items")
      .send({ items: [{ menu_item_id: itemA.id, qty: 1 }] })
      .expect(404);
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

  it("voided sales still consume numbers: summary and next POST agree", async () => {
    // Own fresh DB so the sequence is literally 1, 2, void, next = 3.
    await withFreshContext(async ({ api: freshApi }) => {
      const cat = await freshApi
        .post("/api/categories")
        .send({ name: "DailySeqVoid" })
        .expect(201);
      const item = (
        await freshApi
          .post("/api/menu_items")
          .send({
            category_id: cat.body.id,
            name: "Void Drink",
            price_cents: 5000,
          })
          .expect(201)
      ).body;
      const s1 = (
        await freshApi
          .post("/api/sales")
          .send({ payment: "cash", items: [{ menu_item_id: item.id, qty: 1 }] })
          .expect(201)
      ).body;
      const s2 = (
        await freshApi
          .post("/api/sales")
          .send({ payment: "cash", items: [{ menu_item_id: item.id, qty: 1 }] })
          .expect(201)
      ).body;
      expect(s1.daily_seq).toBe(1);
      expect(s2.daily_seq).toBe(2);
      await freshApi.patch(`/api/sales/${s1.id}`).send({ voided: 1 }).expect(200);
      const during = await freshApi.get("/api/sales/summary").expect(200);
      expect(during.body.next_order_number).toBe(3);
      const s3 = (
        await freshApi
          .post("/api/sales")
          .send({ payment: "cash", items: [{ menu_item_id: item.id, qty: 1 }] })
          .expect(201)
      ).body;
      expect(s3.daily_seq).toBe(3);
    });
  });

  it("keeps next_order_number monotonic after a hard delete", async () => {
    // Fresh DB so the second sale's daily_seq is deterministic.
    await withFreshContext(async ({ api: freshApi }) => {
      const cat = await freshApi
        .post("/api/categories")
        .send({ name: "Gap" })
        .expect(201);
      const item = await freshApi
        .post("/api/menu_items")
        .send({ category_id: cat.body.id, name: "Gap Latte", price_cents: 100 })
        .expect(201);
      const first = await freshApi.post("/api/sales").send({
        payment: "cash",
        items: [{ menu_item_id: item.body.id, qty: 1 }],
      }).expect(201);
      const second = await freshApi.post("/api/sales").send({
        payment: "cash",
        items: [{ menu_item_id: item.body.id, qty: 1 }],
      }).expect(201);
      await freshApi.delete(`/api/sales/${first.body.id}`).expect(204);
      const summary = await freshApi.get("/api/sales/summary").expect(200);
      expect(summary.body.next_order_number).toBe(second.body.daily_seq + 1);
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

  it("PUT /api/sales/:id/items preserves the same rules", async () => {
    const siomaiId = await foodSiomaiId();
    const plainId = await plainItemId("Plain Tea");
    const sale = await api
      .post("/api/sales")
      .send({ payment: "cash", items: [{ menu_item_id: siomaiId, qty: 1 }] })
      .expect(201);

    const valid = await api
      .put(`/api/sales/${sale.body.id}/items`)
      .send({ items: [{ menu_item_id: siomaiId, qty: 1, variant: "Steamed" }] })
      .expect(200);
    expect(valid.body.items[0].variant).toBe("Steamed");

    const unknown = await api
      .put(`/api/sales/${sale.body.id}/items`)
      .send({ items: [{ menu_item_id: siomaiId, qty: 1, variant: "Boiled" }] })
      .expect(400);
    expect(unknown.body.error).toEqual(expect.any(String));

    const noVariants = await api
      .put(`/api/sales/${sale.body.id}/items`)
      .send({ items: [{ menu_item_id: plainId, qty: 1, variant: "Hot" }] })
      .expect(400);
    expect(noVariants.body.error).toEqual(expect.any(String));

    const omitted = await api
      .put(`/api/sales/${sale.body.id}/items`)
      .send({ items: [{ menu_item_id: siomaiId, qty: 2 }] })
      .expect(200);
    expect(omitted.body.items[0].variant).toBeNull();
  });
});

describe("DELETE /api/sales/:id", () => {
  let ctxDelete;
  let apiDelete;

  beforeAll(async () => {
    ctxDelete = await createTestContext();
    apiDelete = ctxDelete.api;
  });
  afterAll(() => ctxDelete.close());

  async function newItem(name, priceCents) {
    const cat = await apiDelete
      .post("/api/categories")
      .send({ name: `${name} Category` })
      .expect(201);
    const item = await apiDelete
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name, price_cents: priceCents })
      .expect(201);
    return item.body;
  }

  async function newSale(itemId, paid = 0) {
    const sale = await apiDelete
      .post("/api/sales")
      .send({
        payment: "cash",
        paid,
        items: [{ menu_item_id: itemId, qty: 2 }],
      })
      .expect(201);
    return sale.body;
  }

  it("removes an unpaid sale and its items", async () => {
    const item = await newItem("Delete Cortado", 7000);
    const sale = await newSale(item.id);
    expect(
      (
        await ctxDelete.db.get(
          "SELECT COUNT(*)::int AS n FROM sale_items WHERE sale_id = ?",
          [sale.id],
        )
      ).n,
    ).toBe(1);

    await apiDelete.delete(`/api/sales/${sale.id}`).expect(204);

    await apiDelete.get(`/api/sales/${sale.id}`).expect(404);
    const list = await apiDelete.get("/api/sales").expect(200);
    expect(list.body.find((row) => row.id === sale.id)).toBeUndefined();
    expect(
      (
        await ctxDelete.db.get(
          "SELECT COUNT(*)::int AS n FROM sale_items WHERE sale_id = ?",
          [sale.id],
        )
      ).n,
    ).toBe(0);
  });

  it("refuses to delete a paid sale and leaves it intact", async () => {
    const item = await newItem("Paid Latte", 8000);
    const sale = await newSale(item.id, 1);

    const rejected = await apiDelete
      .delete(`/api/sales/${sale.id}`)
      .expect(400);
    expect(rejected.body.error).toBe("cannot delete a paid sale");

    const fetched = await apiDelete.get(`/api/sales/${sale.id}`).expect(200);
    expect(fetched.body.paid).toBe(1);
    expect(fetched.body.items).toHaveLength(1);
  });

  it("returns 404 for an unknown sale", async () => {
    const missing = await apiDelete.delete("/api/sales/999999").expect(404);
    expect(missing.body.error).toBe("sale not found");
  });
});

describe("sales cash received and change", () => {
  let ctxChange;
  let apiChange;

  beforeAll(async () => {
    ctxChange = await createTestContext();
    apiChange = ctxChange.api;
  });
  afterAll(() => ctxChange.close());

  async function newItem(name, priceCents) {
    const cat = await apiChange
      .post("/api/categories")
      .send({ name: `${name} Category` })
      .expect(201);
    const item = await apiChange
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name, price_cents: priceCents })
      .expect(201);
    return item.body;
  }

  it("PATCH {paid:1, received_cents} stores received and computes change", async () => {
    const item = await newItem("Change Drink", 8000);
    const sale = (
      await apiChange
        .post("/api/sales")
        .send({
          payment: "cash",
          items: [{ menu_item_id: item.id, qty: 1 }],
        })
        .expect(201)
    ).body;
    expect(sale.received_cents).toBeNull();
    expect(sale.change_cents).toBeNull();

    const settled = await apiChange
      .patch(`/api/sales/${sale.id}`)
      .send({ paid: 1, received_cents: sale.total_cents + 500 })
      .expect(200);
    expect(settled.body.paid).toBe(1);
    expect(settled.body.received_cents).toBe(sale.total_cents + 500);
    expect(settled.body.change_cents).toBe(500);

    const fetched = await apiChange.get(`/api/sales/${sale.id}`).expect(200);
    expect(fetched.body.received_cents).toBe(sale.total_cents + 500);
    expect(fetched.body.change_cents).toBe(500);

    const list = await apiChange.get("/api/sales").expect(200);
    expect(list.body.find((row) => row.id === sale.id)).toMatchObject({
      received_cents: sale.total_cents + 500,
      change_cents: 500,
    });
  });

  it("exact payment stores change 0", async () => {
    const item = await newItem("Exact Drink", 5000);
    const sale = (
      await apiChange
        .post("/api/sales")
        .send({
          payment: "cash",
          items: [{ menu_item_id: item.id, qty: 1 }],
        })
        .expect(201)
    ).body;

    const settled = await apiChange
      .patch(`/api/sales/${sale.id}`)
      .send({ paid: 1, received_cents: sale.total_cents })
      .expect(200);
    expect(settled.body.received_cents).toBe(sale.total_cents);
    expect(settled.body.change_cents).toBe(0);
  });

  it("PATCH received_cents below the total is rejected", async () => {
    const item = await newItem("Short Drink", 9000);
    const sale = (
      await apiChange
        .post("/api/sales")
        .send({
          payment: "cash",
          items: [{ menu_item_id: item.id, qty: 1 }],
        })
        .expect(201)
    ).body;

    const bad = await apiChange
      .patch(`/api/sales/${sale.id}`)
      .send({ paid: 1, received_cents: sale.total_cents - 100 })
      .expect(400);
    expect(bad.body.error).toBe("received_cents must cover the total");
  });

  it("PATCH non-integer received_cents is rejected", async () => {
    const item = await newItem("String Drink", 5000);
    const sale = (
      await apiChange
        .post("/api/sales")
        .send({
          payment: "cash",
          items: [{ menu_item_id: item.id, qty: 1 }],
        })
        .expect(201)
    ).body;

    const bad = await apiChange
      .patch(`/api/sales/${sale.id}`)
      .send({ paid: 1, received_cents: "500" })
      .expect(400);
    expect(bad.body.error).toBe("received_cents must be a non-negative integer");
  });

  it("PATCH received_cents without paid is rejected before the missing-flag guard", async () => {
    const item = await newItem("Requires Paid Drink", 5000);
    const sale = (
      await apiChange
        .post("/api/sales")
        .send({
          payment: "cash",
          items: [{ menu_item_id: item.id, qty: 1 }],
        })
        .expect(201)
    ).body;

    const bad = await apiChange
      .patch(`/api/sales/${sale.id}`)
      .send({ received_cents: 500 })
      .expect(400);
    expect(bad.body.error).toBe("received_cents requires paid");
  });

  it("PATCH {paid:0} clears received and change on a settled sale", async () => {
    const item = await newItem("Clear Drink", 7000);
    const sale = (
      await apiChange
        .post("/api/sales")
        .send({
          payment: "cash",
          items: [{ menu_item_id: item.id, qty: 1 }],
        })
        .expect(201)
    ).body;
    const settled = await apiChange
      .patch(`/api/sales/${sale.id}`)
      .send({ paid: 1, received_cents: sale.total_cents + 300 })
      .expect(200);
    expect(settled.body.change_cents).toBe(300);

    const cleared = await apiChange
      .patch(`/api/sales/${sale.id}`)
      .send({ paid: 0 })
      .expect(200);
    expect(cleared.body.paid).toBe(0);
    expect(cleared.body.received_cents).toBeNull();
    expect(cleared.body.change_cents).toBeNull();
  });

  it("PATCH {paid:1} without received_cents leaves both as-is (GCash path)", async () => {
    const item = await newItem("Gcash Drink", 6000);
    const sale = (
      await apiChange
        .post("/api/sales")
        .send({
          payment: "gcash",
          items: [{ menu_item_id: item.id, qty: 1 }],
        })
        .expect(201)
    ).body;

    const settled = await apiChange
      .patch(`/api/sales/${sale.id}`)
      .send({ paid: 1 })
      .expect(200);
    expect(settled.body.paid).toBe(1);
    expect(settled.body.received_cents).toBeNull();
    expect(settled.body.change_cents).toBeNull();
  });

  it("GET /api/sales/:id joins each line's menu item name", async () => {
    const item = await newItem("Named Cortado", 7000);
    const sale = (
      await apiChange
        .post("/api/sales")
        .send({
          payment: "cash",
          items: [{ menu_item_id: item.id, qty: 2 }],
        })
        .expect(201)
    ).body;

    const fetched = await apiChange.get(`/api/sales/${sale.id}`).expect(200);
    expect(fetched.body.items).toEqual([
      expect.objectContaining({
        menu_item_id: item.id,
        menu_item_name: "Named Cortado",
        qty: 2,
        unit_price_cents: 7000,
      }),
    ]);
  });
});

describe("sales paid flag", () => {
  let ctxPaid;
  let apiPaid;

  beforeAll(async () => {
    ctxPaid = await createTestContext();
    apiPaid = ctxPaid.api;
  });
  afterAll(() => ctxPaid.close());

  it("POST /api/sales defaults paid 0 and round-trips paid 1", async () => {
    const cat = await apiPaid
      .post("/api/categories")
      .send({ name: "Paid POST" })
      .expect(201);
    const item = await apiPaid
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name: "Paid Drink", price_cents: 8000 })
      .expect(201);

    const plain = (
      await apiPaid
        .post("/api/sales")
        .send({
          payment: "cash",
          items: [{ menu_item_id: item.body.id, qty: 1 }],
        })
        .expect(201)
    ).body;
    expect(plain.paid).toBe(0);

    const paidSale = (
      await apiPaid
        .post("/api/sales")
        .send({
          payment: "gcash",
          paid: 1,
          items: [{ menu_item_id: item.body.id, qty: 2 }],
        })
        .expect(201)
    ).body;
    expect(paidSale.paid).toBe(1);
    expect(paidSale.total_cents).toBe(16000);

    const fetched = await apiPaid.get(`/api/sales/${paidSale.id}`).expect(200);
    expect(fetched.body.paid).toBe(1);

    const list = await apiPaid.get("/api/sales").expect(200);
    expect(list.body.find((row) => row.id === paidSale.id)).toMatchObject({
      paid: 1,
    });
  });

  it("PATCH /api/sales/:id toggles paid 0/1 (and still toggles voided as before)", async () => {
    const cat = await apiPaid
      .post("/api/categories")
      .send({ name: "Paid PATCH" })
      .expect(201);
    const item = await apiPaid
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name: "Patch Drink", price_cents: 5000 })
      .expect(201);
    const sale = (
      await apiPaid
        .post("/api/sales")
        .send({
          payment: "cash",
          items: [{ menu_item_id: item.body.id, qty: 1 }],
        })
        .expect(201)
    ).body;
    expect(sale.paid).toBe(0);

    const marked = await apiPaid
      .patch(`/api/sales/${sale.id}`)
      .send({ paid: 1 })
      .expect(200);
    expect(marked.body.paid).toBe(1);
    expect(marked.body.voided).toBe(0);

    const unmarked = await apiPaid
      .patch(`/api/sales/${sale.id}`)
      .send({ paid: 0 })
      .expect(200);
    expect(unmarked.body.paid).toBe(0);

    const voided = await apiPaid
      .patch(`/api/sales/${sale.id}`)
      .send({ voided: 1 })
      .expect(200);
    expect(voided.body.voided).toBe(1);
    expect(voided.body.paid).toBe(0);

    const restored = await apiPaid
      .patch(`/api/sales/${sale.id}`)
      .send({ voided: 0 })
      .expect(200);
    expect(restored.body.voided).toBe(0);
  });

  it("POST/PATCH reject paid 2 with 400 {error}", async () => {
    const cat = await apiPaid
      .post("/api/categories")
      .send({ name: "Paid Reject" })
      .expect(201);
    const item = await apiPaid
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name: "Reject Drink", price_cents: 5000 })
      .expect(201);

    const badPost = await apiPaid
      .post("/api/sales")
      .send({
        payment: "cash",
        paid: 2,
        items: [{ menu_item_id: item.body.id, qty: 1 }],
      })
      .expect(400);
    expect(badPost.body.error).toEqual(expect.any(String));

    const sale = (
      await apiPaid
        .post("/api/sales")
        .send({
          payment: "cash",
          items: [{ menu_item_id: item.body.id, qty: 1 }],
        })
        .expect(201)
    ).body;
    const badPatch = await apiPaid
      .patch(`/api/sales/${sale.id}`)
      .send({ paid: 2 })
      .expect(400);
    expect(badPatch.body.error).toEqual(expect.any(String));
  });
});

describe("PUT /api/sales/:id/items payment", () => {
  let ctxEditPayment;
  let apiEditPayment;

  beforeAll(async () => {
    ctxEditPayment = await createTestContext();
    apiEditPayment = ctxEditPayment.api;
  });
  afterAll(() => ctxEditPayment.close());

  async function makeItem(name, priceCents) {
    const cat = await apiEditPayment
      .post("/api/categories")
      .send({ name: `${name} Cat` })
      .expect(201);
    const item = await apiEditPayment
      .post("/api/menu_items")
      .send({ category_id: cat.body.id, name, price_cents: priceCents })
      .expect(201);
    return item.body;
  }

  async function postSale(body) {
    return (await apiEditPayment.post("/api/sales").send(body).expect(201)).body;
  }

  it("changes payment on an unpaid sale while replacing items", async () => {
    const item = await makeItem("Edit Payment Drink", 8000);
    const sale = await postSale({
      payment: "cash",
      items: [{ menu_item_id: item.id, qty: 1 }],
    });
    expect(sale.payment).toBe("cash");
    expect(sale.total_cents).toBe(8000);

    const updated = await apiEditPayment
      .put(`/api/sales/${sale.id}/items`)
      .send({ items: [{ menu_item_id: item.id, qty: 2 }], payment: "gcash" })
      .expect(200);

    expect(updated.body.payment).toBe("gcash");
    expect(updated.body.total_cents).toBe(16000);
    expect(updated.body.received_cents).toBeNull();
    expect(updated.body.change_cents).toBeNull();

    const fetched = await apiEditPayment
      .get(`/api/sales/${sale.id}`)
      .expect(200);
    expect(fetched.body.payment).toBe("gcash");
    expect(fetched.body.total_cents).toBe(16000);
  });

  it("rejects an invalid payment on edit", async () => {
    const item = await makeItem("Edit Bad Payment", 5000);
    const sale = await postSale({
      payment: "cash",
      items: [{ menu_item_id: item.id, qty: 1 }],
    });

    const res = await apiEditPayment
      .put(`/api/sales/${sale.id}/items`)
      .send({ items: [{ menu_item_id: item.id, qty: 1 }], payment: "card" })
      .expect(400);
    expect(res.body.error).toBe("payment must be 'cash' or 'gcash'");

    const fetched = await apiEditPayment
      .get(`/api/sales/${sale.id}`)
      .expect(200);
    expect(fetched.body.payment).toBe("cash");
  });

  it("refuses a payment change on a paid sale", async () => {
    const item = await makeItem("Edit Paid Payment", 6000);
    const sale = await postSale({
      payment: "cash",
      paid: 1,
      items: [{ menu_item_id: item.id, qty: 1 }],
    });
    expect(sale.paid).toBe(1);

    const res = await apiEditPayment
      .put(`/api/sales/${sale.id}/items`)
      .send({ items: [{ menu_item_id: item.id, qty: 1 }], payment: "gcash" })
      .expect(400);
    expect(res.body.error).toBe("cannot change payment on a paid sale");

    const fetched = await apiEditPayment
      .get(`/api/sales/${sale.id}`)
      .expect(200);
    expect(fetched.body.payment).toBe("cash");
  });

  it("still allows an item-only edit on a paid sale", async () => {
    const item = await makeItem("Edit Paid Items Only", 7000);
    const sale = await postSale({
      payment: "gcash",
      paid: 1,
      items: [{ menu_item_id: item.id, qty: 1 }],
    });

    const updated = await apiEditPayment
      .put(`/api/sales/${sale.id}/items`)
      .send({ items: [{ menu_item_id: item.id, qty: 3 }] })
      .expect(200);
    expect(updated.body.payment).toBe("gcash");
    expect(updated.body.total_cents).toBe(21000);
  });
});
