import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPgDb } from "../server/db/pg.mjs";
import { computeTotals, validateSnapshot } from "./snapshot.mjs";
import { TABLES } from "./tables.mjs";

function insertion(table, row) {
  const columns = table.columns.filter((column) => row[column] !== undefined);
  return {
    columns,
    values: columns.map((column) => row[column]),
  };
}

export async function importSnapshot(db, snapshot) {
  validateSnapshot(snapshot);
  return db.tx(async (tx) => {
    await tx.exec(
      `truncate table ${TABLES.map((table) => table.name).join(", ")}, sale_days restart identity cascade`,
    );

    for (const table of TABLES) {
      for (const row of snapshot.tables[table.name].rows) {
        const { columns, values } = insertion(table, row);
        const placeholders = columns.map(() => "?").join(", ");
        await tx.run(
          `insert into ${table.name} (${columns.join(", ")}) values (${placeholders})`,
          values,
        );
      }
    }

    for (const row of snapshot.tables.sale_days?.rows ?? []) {
      await tx.run(
        `insert into sale_days (day, last_seq) values (?, ?)
         on conflict (day) do update
         set last_seq = greatest(sale_days.last_seq, excluded.last_seq)`,
        [row.day, row.last_seq],
      );
    }
    await tx.run(
      `insert into sale_days (day, last_seq)
       select substr(created_at, 1, 10), max(daily_seq) from sales group by 1
       on conflict (day) do update
       set last_seq = greatest(sale_days.last_seq, excluded.last_seq)`,
    );

    for (const table of TABLES) {
      await tx.exec(
        `select setval(
           pg_get_serial_sequence('${table.name}', 'id'),
           coalesce((select max(id) from ${table.name}), 1),
           (select count(*) > 0 from ${table.name})
         )`,
      );
    }

    const counts = {};
    for (const table of TABLES) {
      const row = await tx.get(`select count(*)::int as n from ${table.name}`);
      const expected = snapshot.tables[table.name].count;
      if (row.n !== expected) {
        throw new Error(`${table.name}: expected ${expected}, imported ${row.n}`);
      }
      counts[table.name] = row.n;
    }
    const totals = computeTotals(snapshot.tables);
    const sales = await tx.get(
      "select coalesce(sum(total_cents), 0)::int as total from sales",
    );
    if (sales.total !== totals.sales_total_cents) {
      throw new Error(
        `sales total mismatch: expected ${totals.sales_total_cents}, imported ${sales.total}`,
      );
    }
    return { counts, totals };
  });
}

const invokedAsCli =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (invokedAsCli) {
  const args = process.argv.slice(2);
  const file = args.find((arg) => !arg.startsWith("--"));
  if (!file) {
    console.error("usage: node tools/import-supabase.mjs <snapshot.json> --yes");
    process.exit(1);
  }
  const snapshot = JSON.parse(readFileSync(file, "utf8"));
  validateSnapshot(snapshot);
  if (!args.includes("--yes")) {
    console.error("refusing to write without --yes (this truncates Solace tables)");
    process.exit(1);
  }
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is required");
    process.exit(1);
  }
  const db = createPgDb(process.env.DATABASE_URL);
  try {
    const report = await importSnapshot(db, snapshot);
    console.log("import ok");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await db.close();
  }
}
