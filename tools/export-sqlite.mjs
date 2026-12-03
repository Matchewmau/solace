import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildSnapshot,
  derivedSaleDays,
  validateSnapshot,
} from "./snapshot.mjs";
import { TABLES } from "./tables.mjs";

export function exportSqliteDb(db) {
  const tables = {};
  for (const table of TABLES) {
    const rows = db
      .prepare(`select ${table.columns.join(", ")} from ${table.name} order by id`)
      .all();
    tables[table.name] = { count: rows.length, rows };
  }
  tables.sale_days = {
    count: 0,
    rows: derivedSaleDays(tables.sales.rows),
  };
  tables.sale_days.count = tables.sale_days.rows.length;
  return buildSnapshot({ tables, source: "sqlite", timeBasis: "utc" });
}

const invokedAsCli =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (invokedAsCli) {
  const dbPath =
    process.argv[2] ?? process.env.SOLACE_DB ?? "server/data/solace.db";
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const snapshot = exportSqliteDb(db);
    validateSnapshot(snapshot);
    const stamp = snapshot.exported_at.replace(/[-:]/g, "").slice(0, 15);
    const out = `solace-export-${stamp}.json`;
    writeFileSync(out, JSON.stringify(snapshot, null, 2));
    console.log(`wrote ${out}`);
    for (const [name, entry] of Object.entries(snapshot.tables)) {
      console.log(`${name}: ${entry.count}`);
    }
    console.log(JSON.stringify(snapshot.totals, null, 2));
  } finally {
    db.close();
  }
}
