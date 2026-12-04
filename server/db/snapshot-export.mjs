import { buildSnapshot } from "../../tools/snapshot.mjs";
import { OPTIONAL_COLUMNS, OPTIONAL_TABLES, TABLES } from "../../tools/tables.mjs";

const MANILA_MIGRATION = "0003_manila_time.sql";

// Stamps are Manila wall time only once migration 0003 has run. A database
// that predates it (or the migration ledger) still holds UTC stamps.
async function timeBasisOf(db) {
  const ledger = await db.get("select to_regclass('public.schema_migrations') as t");
  if (!ledger?.t) return "utc";
  const row = await db.get("select 1 as ok from schema_migrations where name = ?", [MANILA_MIGRATION]);
  return row ? "manila" : "utc";
}

// Columns added by later migrations are skipped when the database does not
// have them yet, so a backup can be taken BEFORE migrating (the importer fills
// them in, see normalizeSnapshot).
async function presentOptionalColumns(db) {
  const rows = await db.all(
    "select table_name, column_name from information_schema.columns where table_schema = 'public'",
  );
  return new Set(rows.map((row) => `${row.table_name}.${row.column_name}`));
}

// Read every Solace table into a snapshot (shared by the backup CLI and the
// nightly cron backup).
export async function exportPostgres(db, { source = "supabase" } = {}) {
  const present = await presentOptionalColumns(db);
  const tables = {};
  for (const table of TABLES) {
    // A table added by a later migration is exported empty until it exists.
    if (OPTIONAL_TABLES.includes(table.name) && !present.has(`${table.name}.id`)) {
      tables[table.name] = { count: 0, rows: [] };
      continue;
    }
    const optional = new Set(OPTIONAL_COLUMNS[table.name] ?? []);
    const columns = table.columns.filter(
      (column) => !optional.has(column) || present.has(`${table.name}.${column}`),
    );
    const rows = await db.all(
      `select ${columns.join(", ")} from ${table.name} order by id`,
    );
    tables[table.name] = { count: rows.length, rows };
  }
  const saleDays = await db.all(
    "select day, last_seq from sale_days order by day",
  );
  tables.sale_days = { count: saleDays.length, rows: saleDays };
  return buildSnapshot({ tables, source, timeBasis: await timeBasisOf(db) });
}
