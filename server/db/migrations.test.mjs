import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { applyMigrations, listMigrations, migrationBody, MIGRATIONS_DIR, pendingMigrations } from "./migrations.mjs";
import { exportPostgres } from "./snapshot-export.mjs";
import { createPgliteAdapter } from "./pglite.mjs";

function fresh() {
  return createPgliteAdapter(new PGlite());
}

function migrationsUpTo(prefix) {
  const dir = mkdtempSync(join(tmpdir(), "solace-mig-"));
  for (const m of listMigrations()) {
    if (m.name.slice(0, 4) <= prefix) writeFileSync(join(dir, m.name), m.sql);
  }
  return dir;
}

describe("migration runner", { timeout: 30_000 }, () => {
  it("applies every file once and records it", async () => {
    const db = fresh();
    const ran = await applyMigrations(db);
    expect(ran).toEqual(listMigrations().map((m) => m.name));
    expect(await applyMigrations(db)).toEqual([]);
    expect(await pendingMigrations(db)).toEqual([]);
    await db.close();
  });

  it("baselines a database created by pasting 0001 by hand", async () => {
    const db = fresh();
    await db.exec(readFileSync(join(MIGRATIONS_DIR, "0001_init.sql"), "utf8"));
    const pending = (await pendingMigrations(db)).map((m) => m.name);
    expect(pending).not.toContain("0001_init.sql");
    const ran = await applyMigrations(db);
    expect(ran).not.toContain("0001_init.sql");
    expect(ran.length).toBe(listMigrations().length - 1);
    await db.close();
  });

  it("0002 rejects rows the API would reject", async () => {
    const db = fresh();
    await applyMigrations(db);
    await db.run("insert into categories (name, sort) values ('X', 1)");
    await expect(
      db.run("insert into menu_items (category_id, name, price_cents, active) values (1, 'A', -1, 1)"),
    ).rejects.toThrow();
    await expect(
      db.run("insert into menu_items (category_id, name, price_cents, active) values (1, 'A', 100, 2)"),
    ).rejects.toThrow();
    await expect(
      db.run(
        "insert into loans (lender, principal_cents, balance_cents, installment_cents, due_date, due_day) values ('L', 100, 500, 10, '2027-01-01', 1)",
      ),
    ).rejects.toThrow();
    await db.close();
  });

  it("0002 aborts atomically when existing data violates a check", async () => {
    const db = fresh();
    await applyMigrations(db, { dir: migrationsUpTo("0001") });
    await db.run("insert into categories (name, sort) values ('X', 1)");
    await db.run(
      "insert into menu_items (category_id, name, price_cents, active) values (1, 'Bad', -5, 1)",
    );
    await expect(applyMigrations(db)).rejects.toThrow();
    const cols = await db.all(
      "select column_name from information_schema.columns where table_name = 'sales' and column_name = 'client_key'",
    );
    expect(cols).toHaveLength(0);
    const recorded = await db.all("select name from schema_migrations");
    expect(recorded.map((r) => r.name)).toEqual(["0001_init.sql"]);
    await db.close();
  });

  it("0003 shifts stored UTC stamps to Manila wall time and rekeys sale_days", async () => {
    const db = fresh();
    await applyMigrations(db, { dir: migrationsUpTo("0002") });
    await db.run(
      "insert into sales (total_cents, payment, daily_seq, created_at) values (100, 'cash', 3, '2026-11-08 06:15:00')",
    );
    // 17:30 UTC = 01:30 next day in Manila.
    await db.run(
      "insert into sales (total_cents, payment, daily_seq, created_at) values (100, 'cash', 1, '2026-11-08 17:30:00')",
    );
    await db.run(
      "insert into salaries (name, amount_cents, paid_at) values ('A', 100, '2026-11-30 20:00:00')",
    );
    await db.run(
      "insert into bills (name, amount_cents, due_date, due_day, paid, paid_at) values ('B', 1, '2026-11-01', 1, 0, null)",
    );
    await applyMigrations(db);
    const sales = await db.all("select created_at from sales order by id");
    expect(sales.map((s) => s.created_at)).toEqual([
      "2026-11-08 14:15:00",
      "2026-11-09 01:30:00",
    ]);
    const salary = await db.get("select paid_at from salaries");
    expect(salary.paid_at).toBe("2026-12-01 04:00:00");
    const bill = await db.get("select paid_at from bills");
    expect(bill.paid_at).toBeNull();
    const days = await db.all("select day, last_seq from sale_days order by day");
    expect(days).toEqual([
      { day: "2026-11-08", last_seq: 3 },
      { day: "2026-11-09", last_seq: 1 },
    ]);
    await db.close();
  });

  it("backfills has_variants for the Food category", async () => {
    const db = fresh();
    await applyMigrations(db, { dir: migrationsUpTo("0001") });
    await db.run("insert into categories (name, sort) values ('Food', 1), ('Coffee', 2)");
    await applyMigrations(db);
    const rows = await db.all("select name, has_variants from categories order by sort");
    expect(rows).toEqual([
      { name: "Food", has_variants: 1 },
      { name: "Coffee", has_variants: 0 },
    ]);
    await db.close();
  });
  it("strips indented or spelled-out begin/commit lines", () => {
    const body = migrationBody("  BEGIN;\nselect 1;\nbegin transaction; -- start\n  commit ;\nCOMMIT WORK;\n");
    expect(body).not.toMatch(/begin|commit/i);
    expect(body).toContain("select 1;");
  });

  it("copes with every migration pasted by hand into the SQL editor", async () => {
    const db = fresh();
    for (const m of listMigrations()) await db.exec(m.sql);
    // 0003 recorded itself; 0001/0002 are inferred from the schema.
    expect(await pendingMigrations(db)).toEqual([]);
    expect(await applyMigrations(db)).toEqual([]);
    const snapshot = await exportPostgres(db);
    expect(snapshot.time_basis).toBe("manila");
    await db.close();
  });
});

