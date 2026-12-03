import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext } from "../test-harness.mjs";

// DATE is Wednesday 2026-12-09. Yesterday 12-08, same weekday last week
// 12-02, previous month-to-date is 2026-11-01 .. 2026-11-09.
const DATE = "2026-12-09";
const MONTH = "2026-12";

describe("dashboard comparisons, open orders, and low stock", () => {
  let ctx;

  beforeAll(async () => {
    ctx = await createTestContext({ seed: false });
    await ctx.db.tx(async (tx) => {
      const sale = (total, paid, voided, createdAt) =>
        tx.run(
          "INSERT INTO sales (total_cents, payment, paid, voided, created_at) VALUES (?, 'cash', ?, ?, ?)",
          [total, paid, voided, createdAt],
        );
      // Today: two paid, two open (one voided open is ignored).
      await sale(5000, 1, 0, "2026-12-09 08:00:00");
      await sale(3000, 1, 0, "2026-12-09 09:00:00");
      await sale(1400, 0, 0, "2026-12-09 10:00:00");
      await sale(600, 0, 0, "2026-12-09 11:00:00");
      await sale(9999, 0, 1, "2026-12-09 12:00:00");
      // Yesterday and same weekday last week; voided never counts.
      await sale(7000, 1, 0, "2026-12-08 08:00:00");
      await sale(1111, 1, 1, "2026-12-08 09:00:00");
      await sale(6500, 1, 0, "2026-12-02 08:00:00");
      // Previous month: inside 11-01..11-09, then outside it.
      await sale(2000, 1, 0, "2026-11-01 08:00:00");
      await sale(4000, 1, 0, "2026-11-09 20:00:00");
      await sale(8000, 1, 0, "2026-11-10 08:00:00");

      const stock = (name, qty, low) =>
        tx.run(
          "INSERT INTO stock_items (name, unit, qty, low_threshold, price_cents) VALUES (?, 'pc', ?, ?, 0)",
          [name, qty, low],
        );
      await stock("Cups", 50, 10); // fine
      await stock("Milk", 2, 6); // -4
      await stock("Beans", 0, 2); // -2
      await stock("Lids", 5, 5); // 0 (at threshold counts as low)
      await stock("Straws", 1, 3); // -2 (ties Beans; name breaks tie)
    });
  });

  afterAll(async () => {
    await ctx?.close?.();
  });

  it("returns like-for-like sales comparisons", async () => {
    const { body } = await ctx.api
      .get(`/api/dashboard?date=${DATE}&month=${MONTH}`)
      .expect(200);
    expect(body.sales_compare).toEqual({
      yesterday_cents: 7000,
      same_day_last_week_cents: 6500,
      prev_month_to_date_cents: 6000,
    });
  });

  it("uses the whole previous month when date is outside month", async () => {
    const { body } = await ctx.api
      .get(`/api/dashboard?date=2027-01-15&month=${MONTH}`)
      .expect(200);
    expect(body.sales_compare.prev_month_to_date_cents).toBe(14000);
  });

  it("counts today's unpaid, non-voided orders", async () => {
    const { body } = await ctx.api
      .get(`/api/dashboard?date=${DATE}&month=${MONTH}`)
      .expect(200);
    expect(body.open_orders_today).toEqual({ count: 2, total_cents: 2000 });
  });

  it("lists low stock, most depleted first", async () => {
    const { body } = await ctx.api
      .get(`/api/dashboard?date=${DATE}&month=${MONTH}`)
      .expect(200);
    expect(body.low_stock.count).toBe(4);
    expect(body.low_stock.items.map((item) => item.name)).toEqual([
      "Milk",
      "Beans",
      "Straws",
      "Lids",
    ]);
    expect(Object.keys(body.low_stock.items[0]).sort()).toEqual([
      "id",
      "low_threshold",
      "name",
      "qty",
      "unit",
    ]);
  });
});
