import { afterAll, describe, expect, it } from "vitest";
import { createPgliteDb } from "../server/db/pglite.mjs";
import { importSnapshot } from "./import-supabase.mjs";
import { exportPostgres } from "./export-supabase.mjs";
import { validateSnapshot } from "./snapshot.mjs";

const source = await createPgliteDb();
const target = await createPgliteDb();
afterAll(async () => {
  await source.close();
  await target.close();
});

await source.db.tx(async (tx) => {
  await tx.run("insert into categories (name, sort) values (?, ?) returning id", ["Coffee", 1]);
  await tx.run(
    "insert into menu_items (category_id, name, price_cents) values (1, 'Latte', 7000) returning id",
  );
  await tx.run(
    "insert into sales (total_cents, payment, daily_seq, created_at) values (?, 'cash', 2, '2026-11-10 10:00:00') returning id",
    [14000],
  );
  await tx.run(
    "insert into sale_items (sale_id, menu_item_id, qty, unit_price_cents) values (1, 1, 2, 7000)",
  );
  await tx.run(
    "insert into expenses (date, category, amount_cents, note) values ('2026-11-10', 'Rent', 50000, '')",
  );
  await tx.run(
    "insert into stock_items (name, unit, qty) values ('Beans', 'g', 100) returning id",
  );
  await tx.run(
    "insert into stock_movements (stock_item_id, delta, reason, created_at) values (1, 100, 'delivery', '2026-11-10 09:00:00')",
  );
});

describe("snapshot round trip", () => {
  it("exports, imports, verifies, and restores the same data", async () => {
    const snapshot = await exportPostgres(source.db);
    validateSnapshot(snapshot);
    expect(snapshot.totals).toMatchObject({
      sales_count: 1,
      sales_total_cents: 14000,
      sale_items_qty: 2,
      expenses_total_cents: 50000,
    });

    const first = await importSnapshot(target.db, snapshot);
    expect(first.counts.sales).toBe(1);

    const restored = await exportPostgres(target.db);
    expect(restored.totals).toEqual(snapshot.totals);
    expect(restored.tables.sales.rows).toEqual(snapshot.tables.sales.rows);

    const second = await importSnapshot(target.db, restored);
    expect(second.counts).toEqual(first.counts);
    const days = await target.db.get(
      "select last_seq::int from sale_days where day = '2026-11-10'",
    );
    expect(days.last_seq).toBe(2);
  });

  it("rejects a snapshot with a missing table", async () => {
    const snapshot = await exportPostgres(source.db);
    delete snapshot.tables.bills;
    expect(() => validateSnapshot(snapshot)).toThrow(/missing table: bills/);
  });
});
