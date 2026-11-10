import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const schema = readFileSync(
  join(here, "..", "..", "supabase", "migrations", "0001_init.sql"),
  "utf8",
);

const pg = new PGlite();
await pg.exec(schema);
afterAll(() => pg.close());

describe("0001_init.sql", () => {
  it("creates every Solace table", async () => {
    const res = await pg.query(
      `select table_name from information_schema.tables
        where table_schema = 'public' order by table_name`,
    );
    expect(res.rows.map((r) => r.table_name)).toEqual([
      "bills", "categories", "expenses", "loan_payments", "loans",
      "menu_items", "payables", "recipe_lines", "recipes", "salaries",
      "sale_days", "sale_items", "sales", "stock_items", "stock_movements",
    ]);
  });

  it("enables RLS with no policies on every table", async () => {
    const res = await pg.query(
      `select relname, relrowsecurity from pg_class
        where relnamespace = 'public'::regnamespace and relkind = 'r'`,
    );
    expect(res.rows).toHaveLength(15);
    expect(res.rows.every((r) => r.relrowsecurity === true)).toBe(true);
    const policies = await pg.query(
      "select * from pg_policies where schemaname = 'public'",
    );
    expect(policies.rows).toHaveLength(0);
  });

  it("allows explicit ids and identity defaults", async () => {
    await pg.query("insert into categories (id, name, sort) values (100, 'Imported', 9)");
    const next = await pg.query(
      "insert into categories (name, sort) values ('New', 1) returning id",
    );
    expect(Number(next.rows[0].id)).toBe(1);
  });

  it("enforces the payment and movement checks", async () => {
    await expect(
      pg.query("insert into sales (total_cents, payment, created_at) values (1, 'card', '2026-01-01 00:00:00')"),
    ).rejects.toThrow();
    const item = await pg.query(
      "insert into stock_items (name, unit) values ('Beans', 'g') returning id",
    );
    await expect(
      pg.query(
        "insert into stock_movements (stock_item_id, delta, reason, created_at) values ($1, 1, 'sold', '2026-01-01 00:00:00')",
        [item.rows[0].id],
      ),
    ).rejects.toThrow();
  });

  it("allocates sale_days atomically", async () => {
    const first = await pg.query(
      `insert into sale_days (day, last_seq) values ('2026-11-10', 1)
       on conflict (day) do update set last_seq = sale_days.last_seq + 1
       returning last_seq`,
    );
    const second = await pg.query(
      `insert into sale_days (day, last_seq) values ('2026-11-10', 1)
       on conflict (day) do update set last_seq = sale_days.last_seq + 1
       returning last_seq`,
    );
    expect(Number(first.rows[0].last_seq)).toBe(1);
    expect(Number(second.rows[0].last_seq)).toBe(2);
  });
});
