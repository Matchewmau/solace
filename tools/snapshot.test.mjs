import { afterAll, describe, expect, it } from "vitest";
import { createPgliteDb } from "../server/db/pglite.mjs";
import { importSnapshot, projectRefFor } from "./import-supabase.mjs";
import { isInside, lanExportToSnapshot } from "./convert-lan-export.mjs";
import { exportPostgres } from "./export-supabase.mjs";
import { normalizeSnapshot, utcStampToManila, validateSnapshot } from "./snapshot.mjs";
import { TABLES } from "./tables.mjs";

const source = await createPgliteDb();
const target = await createPgliteDb();
afterAll(async () => {
  await source.close();
  await target.close();
});

// One row (or more) in EVERY table, with NULLs, JSON variants and float qty,
// so the round trip covers the real export's shape.
await source.db.tx(async (tx) => {
  await tx.run("insert into categories (name, sort, has_variants) values ('Coffee', 1, 0), ('Food', 2, 1)");
  await tx.run(
    "insert into menu_items (category_id, name, price_cents, cost_cents, active, variants) values (1, 'Latte', 7000, 2000, 1, '[]'), (2, 'Toast', 5000, 0, 0, '[\"Egg\",\"Ham\"]')",
  );
  await tx.run(
    "insert into sales (total_cents, payment, paid, daily_seq, received_cents, change_cents, created_at, client_key) values (14000, 'cash', 1, 2, 20000, 6000, '2026-11-10 14:00:00', 'k-1'), (5000, 'gcash', 0, 3, null, null, '2026-11-10 15:00:00', null)",
  );
  await tx.run(
    "insert into sale_items (sale_id, menu_item_id, qty, unit_price_cents, variant) values (1, 1, 2, 7000, null), (2, 2, 1, 5000, 'Egg')",
  );
  await tx.run("insert into sale_days (day, last_seq) values ('2026-11-10', 3)");
  await tx.run("insert into stock_items (name, unit, qty, low_threshold, price_cents) values ('Beans', 'g', 100.5, 10, 0)");
  await tx.run(
    "insert into stock_movements (stock_item_id, delta, reason, note, created_at) values (1, 100.5, 'delivery', null, '2026-11-10 09:00:00')",
  );
  await tx.run("insert into recipes (menu_item_id, steps) values (1, 'Pull a shot')");
  await tx.run("insert into recipe_lines (recipe_id, ingredient, qty, unit) values (1, 'Espresso', 18.5, 'g'), (1, 'Love', null, null)");
  await tx.run("insert into expenses (date, category, amount_cents, note) values ('2026-11-10', 'Rent', 50000, '')");
  await tx.run(
    "insert into bills (name, amount_cents, due_date, due_day, frequency, end_date, alert_days, paid, paid_at) values ('Power', 3000, '2026-11-15', 15, 'monthly', null, 3, 1, '2026-11-14 10:00:00')",
  );
  await tx.run(
    "insert into bills (name, amount_cents, due_date, due_day, frequency, alert_days, paid, series_id, source_bill_id) values ('Power', 3000, '2026-12-15', 15, 'monthly', 3, 0, 1, 1)",
  );
  await tx.run("insert into payables (label, amount_cents, due_date, paid, paid_at) values ('Milk', 900, '2026-11-12', 0, null)");
  await tx.run(
    "insert into loans (lender, principal_cents, balance_cents, installment_cents, due_date, due_day, frequency, end_date, alert_days) values ('Bank', 100000, 90000, 10000, '2026-12-01', 1, 'monthly', '2027-10-01', 3)",
  );
  await tx.run("insert into loan_payments (loan_id, amount_cents, paid_at) values (1, 10000, '2026-11-01 11:00:00')");
  await tx.run("insert into salaries (name, amount_cents, note, paid_at) values ('Ana', 40000, '', '2026-11-30 18:00:00')");
});

describe("snapshot round trip", () => {
  it("exports, imports, verifies, and restores every table", async () => {
    const snapshot = await exportPostgres(source.db);
    validateSnapshot(snapshot);
    expect(snapshot.time_basis).toBe("manila");
    for (const table of TABLES) {
      expect(snapshot.tables[table.name].count, table.name).toBeGreaterThan(0);
    }
    expect(snapshot.totals).toMatchObject({
      sales_count: 2,
      sales_total_cents: 19000,
      sale_items_qty: 3,
      expenses_total_cents: 50000,
      loans_balance_cents: 90000,
      salaries_total_cents: 40000,
    });

    const first = await importSnapshot(target.db, snapshot);
    expect(first.counts.sales).toBe(2);
    expect(first.converted_from_utc).toBe(false);

    const restored = await exportPostgres(target.db);
    expect(restored.totals).toEqual(snapshot.totals);
    for (const table of TABLES) {
      expect(restored.tables[table.name].rows, table.name).toEqual(
        snapshot.tables[table.name].rows,
      );
    }

    const second = await importSnapshot(target.db, restored);
    expect(second.counts).toEqual(first.counts);
    const days = await target.db.get(
      "select last_seq::int from sale_days where day = '2026-11-10'",
    );
    expect(days.last_seq).toBe(3);
    const next = await target.db.run(
      "insert into categories (name, sort) values ('New', 9) returning id",
    );
    expect(next.lastInsertRowid).toBe(3);
  });

  it("converts a UTC-basis snapshot (LAN export / pre-0003 backup) to Manila time", async () => {
    const snapshot = await exportPostgres(source.db);
    const legacy = structuredClone(snapshot);
    delete legacy.time_basis;
    for (const row of legacy.tables.categories.rows) delete row.has_variants;
    for (const row of legacy.tables.sales.rows) delete row.client_key;
    // 16:30 UTC is 00:30 the next Manila day.
    legacy.tables.sales.rows[1].created_at = "2026-11-10 16:30:00";

    const report = await importSnapshot(target.db, legacy);
    expect(report.converted_from_utc).toBe(true);
    const sales = await target.db.all("select created_at, client_key from sales order by id");
    expect(sales).toEqual([
      { created_at: "2026-11-10 22:00:00", client_key: null },
      { created_at: "2026-11-11 00:30:00", client_key: null },
    ]);
    const cats = await target.db.all("select name, has_variants from categories order by id");
    expect(cats).toEqual([
      { name: "Coffee", has_variants: 0 },
      { name: "Food", has_variants: 1 },
    ]);
    const salary = await target.db.get("select paid_at from salaries");
    expect(salary.paid_at).toBe("2026-12-01 02:00:00");
    const days = await target.db.all("select day, last_seq from sale_days order by day");
    expect(days).toEqual([
      { day: "2026-11-10", last_seq: 2 },
      { day: "2026-11-11", last_seq: 3 },
    ]);
  });

  it("rolls back entirely when a total does not verify", async () => {
    const before = await target.db.get("select count(*)::int as n from sales");
    const snapshot = await exportPostgres(source.db);
    snapshot.tables.sales.rows[0].total_cents += 1; // totals now disagree
    await expect(importSnapshot(target.db, snapshot)).rejects.toThrow(/sales_total_cents/);
    const after = await target.db.get("select count(*)::int as n from sales");
    expect(after.n).toBe(before.n);
  });

  it("rejects missing tables, wrong counts, and unknown or missing columns", async () => {
    const base = await exportPostgres(source.db);
    const missingTable = structuredClone(base);
    delete missingTable.tables.bills;
    expect(() => validateSnapshot(missingTable)).toThrow(/missing table: bills/);

    const badCount = structuredClone(base);
    badCount.tables.expenses.count = 7;
    expect(() => validateSnapshot(badCount)).toThrow(/expenses: count 7/);

    const extra = structuredClone(base);
    extra.tables.expenses.rows[0].surprise = 1;
    expect(() => validateSnapshot(extra)).toThrow(/unexpected column surprise/);

    const missing = structuredClone(base);
    delete missing.tables.expenses.rows[0].amount_cents;
    expect(() => validateSnapshot(missing)).toThrow(/missing column amount_cents/);
  });

  it("normalizeSnapshot leaves Manila snapshots alone and never mutates input", async () => {
    const snapshot = await exportPostgres(source.db);
    const copy = structuredClone(snapshot);
    const normalized = normalizeSnapshot(snapshot);
    expect(snapshot).toEqual(copy);
    expect(normalized.tables.sales.rows).toEqual(snapshot.tables.sales.rows);
    expect(utcStampToManila("2026-12-31 20:15:00")).toBe("2027-01-01 04:15:00");
  });

  it("derives the project ref the import must be confirmed with", () => {
    expect(
      projectRefFor("postgresql://postgres.abcd1234:pw@aws-0-ap-south-1.pooler.supabase.com:6543/postgres"),
    ).toBe("abcd1234");
    expect(projectRefFor("postgresql://u:p@localhost:5432/solace")).toBe("localhost");
  });
  it("converts a LAN export (SQLite columns, UTC stamps) into an importable snapshot", async () => {
    const snapshot = await exportPostgres(source.db);
    const raw = { exported_at: "2026-11-23T13:24:00.192Z", tables: {} };
    for (const table of TABLES) {
      raw.tables[table.name] = snapshot.tables[table.name].rows.map((row) => {
        const { has_variants, client_key, cycle_paid_cents, ...lan } = row;
        return lan;
      });
    }
    const converted = lanExportToSnapshot(raw);
    expect(converted).toMatchObject({ time_basis: "utc", source: "sqlite", exported_at: raw.exported_at });
    const report = await importSnapshot(target.db, converted);
    expect(report.converted_from_utc).toBe(true);
    const sale = await target.db.get("select created_at from sales order by id limit 1");
    expect(sale.created_at).toBe("2026-11-10 22:00:00");
    expect(() => lanExportToSnapshot({ tables: {} })).toThrow(/missing table: categories/);
  });

  it("refuses converter output paths inside the repository", () => {
    expect(isInside("/repo/export", "/repo")).toBe(true);
    expect(isInside("/repo", "/repo")).toBe(true);
    expect(isInside("/elsewhere/out", "/repo")).toBe(false);
    expect(isInside("/repo-two", "/repo")).toBe(false);
  });
  it("backs up a database that predates migrations 0002/0003 as UTC without the new columns", async () => {
    const legacy = await createPgliteDb({
      schemaPath: new URL("../supabase/migrations/0001_init.sql", import.meta.url),
    });
    try {
      await legacy.db.run("insert into categories (name, sort) values ('Food', 1)");
      await legacy.db.run(
        "insert into sales (total_cents, payment, paid, daily_seq, created_at) values (100, 'cash', 1, 1, '2026-11-10 16:30:00')",
      );
      await legacy.db.run("insert into sale_days (day, last_seq) values ('2026-11-10', 1)");
      const snapshot = await exportPostgres(legacy.db);
      expect(snapshot.time_basis).toBe("utc");
      expect(Object.keys(snapshot.tables.categories.rows[0])).not.toContain("has_variants");
      validateSnapshot(snapshot);
      await importSnapshot(target.db, snapshot);
      expect(await target.db.get("select created_at from sales")).toEqual({ created_at: "2026-11-11 00:30:00" });
      expect(await target.db.get("select has_variants from categories")).toEqual({ has_variants: 1 });
    } finally {
      await legacy.close();
    }
  });
});

