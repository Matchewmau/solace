// Convert the LAN (SQLite) JSON export into a Solace snapshot and dry-run the
// import into a throwaway PGlite database.
//
//   node tools/convert-lan-export.mjs <solace-full.json> <out-snapshot.json>
//
// The output holds real sales/payroll data, so it must be written OUTSIDE the
// repository. Only table counts are printed, never row contents.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPgliteDb } from "../server/db/pglite.mjs";
import { importSnapshot } from "./import-supabase.mjs";
import { buildSnapshot, derivedSaleDays, validateSnapshot } from "./snapshot.mjs";
import { TABLES } from "./tables.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// LAN export -> snapshot. SQLite stamps are UTC: time_basis "utc" makes the
// importer shift them to Manila wall time (migration 0003's convention).
export function lanExportToSnapshot(raw) {
  const tables = {};
  for (const table of TABLES) {
    const rows = raw?.tables?.[table.name];
    if (!Array.isArray(rows)) throw new Error(`export is missing table: ${table.name}`);
    tables[table.name] = { count: rows.length, rows };
  }
  const saleDays = derivedSaleDays(tables.sales.rows);
  tables.sale_days = { count: saleDays.length, rows: saleDays };
  const snapshot = buildSnapshot({ tables, source: "sqlite", timeBasis: "utc" });
  if (raw.exported_at) snapshot.exported_at = raw.exported_at;
  validateSnapshot(snapshot);
  return snapshot;
}

async function main([input, output]) {
  if (!input || !output) {
    throw new Error("usage: node tools/convert-lan-export.mjs <solace-full.json> <out-snapshot.json>");
  }
  const outPath = path.resolve(output);
  let outDir = path.dirname(outPath);
  try {
    outDir = realpathSync(outDir);
  } catch {
    throw new Error(`output folder does not exist: ${outDir}`);
  }
  if (isInside(outDir, realpathSync(REPO_ROOT))) {
    throw new Error("refusing to write real cafe data inside the repository; choose a folder outside it");
  }

  const snapshot = lanExportToSnapshot(JSON.parse(readFileSync(path.resolve(input), "utf8")));
  writeFileSync(outPath, JSON.stringify(snapshot));
  console.log(`wrote ${outPath}`);
  for (const [name, entry] of Object.entries(snapshot.tables)) {
    console.log(`  ${name}: ${entry.count} rows`);
  }

  const { db, close } = await createPgliteDb();
  try {
    await importSnapshot(db, snapshot);
    const probe = await db.get(
      "insert into categories (name, sort) values ('Sequence check', 99) returning id",
    );
    await db.run("delete from categories where id = ?", [probe.id]);
    console.log("dry-run import ok: counts and totals verified, id sequences advanced");
  } finally {
    await close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
