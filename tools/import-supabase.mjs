import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPgDb } from "../server/db/pg.mjs";
import {
  TOTALS_SQL,
  computeTotals,
  normalizeSnapshot,
  validateSnapshot,
} from "./snapshot.mjs";
import { TABLES } from "./tables.mjs";

const BATCH_ROWS = 200;

async function insertRows(tx, table, rows) {
  for (let start = 0; start < rows.length; start += BATCH_ROWS) {
    const batch = rows.slice(start, start + BATCH_ROWS);
    const params = [];
    const tuples = batch.map((row) => {
      const marks = table.columns.map((column) => {
        params.push(row[column] ?? null);
        return "?";
      });
      return `(${marks.join(", ")})`;
    });
    await tx.run(
      `insert into ${table.name} (${table.columns.join(", ")}) values ${tuples.join(", ")}`,
      params,
    );
  }
}

// Truncate the Solace tables and load the snapshot, all in ONE transaction:
// any failure (bad row, count or total mismatch) rolls everything back.
export async function importSnapshot(db, rawSnapshot) {
  validateSnapshot(rawSnapshot);
  const snapshot = normalizeSnapshot(rawSnapshot);
  // The totals recorded at export time must match the rows we are about to
  // load: catches a truncated or hand-edited file before anything is touched.
  const rowTotals = computeTotals(snapshot.tables);
  for (const [key, recorded] of Object.entries(rawSnapshot.totals ?? {})) {
    if (key in rowTotals && rowTotals[key] !== recorded) {
      throw new Error(`${key} mismatch: snapshot records ${recorded}, rows sum to ${rowTotals[key]}`);
    }
  }
  return db.tx(async (tx) => {
    await tx.exec(
      `truncate table ${TABLES.map((table) => table.name).join(", ")}, sale_days restart identity cascade`,
    );

    for (const table of TABLES) {
      await insertRows(tx, table, snapshot.tables[table.name].rows);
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
    const actual = await tx.get(TOTALS_SQL);
    for (const [key, expected] of Object.entries(totals)) {
      if (Number(actual[key]) !== expected) {
        throw new Error(`${key} mismatch: expected ${expected}, imported ${actual[key]}`);
      }
    }
    return { counts, totals, converted_from_utc: snapshot.converted_from_utc };
  });
}

// "postgres.<ref>" pooler user, else the first host label (db.<ref>.supabase.co
// gives "db"; use the user form for Supabase), else the hostname.
export function projectRefFor(connectionString) {
  const url = new URL(connectionString);
  const user = decodeURIComponent(url.username);
  if (user.includes(".")) return user.split(".").slice(1).join(".");
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return "localhost";
  return url.hostname;
}

export function newestBackupAgeMinutes(dir, now = Date.now()) {
  let newest = null;
  for (const name of readdirSync(dir)) {
    if (!/^solace-backup-.*\.json$/.test(name)) continue;
    const mtime = statSync(join(dir, name)).mtimeMs;
    if (newest === null || mtime > newest) newest = mtime;
  }
  return newest === null ? null : (now - newest) / 60_000;
}

const invokedAsCli =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (invokedAsCli) {
  const args = process.argv.slice(2);
  const file = args.find((arg) => !arg.startsWith("--"));
  const confirm = args.find((arg) => arg.startsWith("--confirm="))?.slice(10);
  const backupDir = args.find((arg) => arg.startsWith("--backup-dir="))?.slice(13) ?? ".";
  if (!file) {
    console.error(
      "usage: node tools/import-supabase.mjs <snapshot.json> --confirm=<project-ref> [--backup-dir=.] [--skip-backup-check]",
    );
    process.exit(1);
  }
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is required");
    process.exit(1);
  }
  const snapshot = JSON.parse(readFileSync(file, "utf8"));
  validateSnapshot(snapshot);
  const ref = projectRefFor(process.env.DATABASE_URL);
  const host = new URL(process.env.DATABASE_URL).hostname;
  const db = createPgDb(process.env.DATABASE_URL);
  try {
    console.log(`target: ${host} (project ${ref})`);
    console.log(`snapshot: ${file} exported ${snapshot.exported_at} time_basis=${snapshot.time_basis ?? "utc (implicit)"}`);
    const current = {};
    for (const table of TABLES) {
      current[table.name] = (await db.get(`select count(*)::int as n from ${table.name}`)).n;
    }
    console.log("current rows (will be TRUNCATED):", JSON.stringify(current));
    console.log("snapshot rows:", JSON.stringify(Object.fromEntries(
      TABLES.map((table) => [table.name, snapshot.tables[table.name].count]),
    )));
    if (confirm !== ref) {
      console.error(`refusing to write: pass --confirm=${ref} to truncate and replace this database`);
      process.exitCode = 1;
    } else if (!args.includes("--skip-backup-check")) {
      const age = newestBackupAgeMinutes(backupDir);
      if (age === null || age > 30) {
        console.error(
          "refusing to write: no solace-backup-*.json newer than 30 minutes in " +
            `${resolve(backupDir)}. Run npm run backup:cloud first (or --skip-backup-check).`,
        );
        process.exitCode = 1;
      }
    }
    if (!process.exitCode) {
      const report = await importSnapshot(db, snapshot);
      console.log("import ok");
      console.log(JSON.stringify(report, null, 2));
    }
  } finally {
    await db.close();
  }
}
