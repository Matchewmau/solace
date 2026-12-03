import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = join(here, "..", "..", "supabase", "migrations");

const LEDGER_DDL = `create table if not exists schema_migrations (
  name text primary key,
  applied_at text not null
);
alter table schema_migrations enable row level security;`;

// Sorted NNNN_name.sql files. Each file keeps its own begin/commit so it can
// still be pasted into the Supabase SQL editor; the runner strips them and
// runs the body plus the ledger insert in ONE transaction instead.
export function listMigrations(dir = MIGRATIONS_DIR) {
  return readdirSync(dir)
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(dir, name), "utf8") }));
}

async function tableExists(db, name) {
  const row = await db.get("select to_regclass(?) as t", [`public.${name}`]);
  return row?.t !== null && row?.t !== undefined;
}

// Migrations may have been pasted into the Supabase SQL editor by hand
// (0001 was), so the ledger can be missing or incomplete. Infer what the
// schema already has from objects each migration creates, and never re-run
// those. 0003 records itself, so it needs no marker here.
const SCHEMA_MARKERS = [
  { prefix: "0001_", table: "sales" },
  { prefix: "0002_", table: "login_attempts" },
];

async function inferredApplied(db, migrations) {
  const names = [];
  for (const marker of SCHEMA_MARKERS) {
    const migration = migrations.find((m) => m.name.startsWith(marker.prefix));
    if (migration && (await tableExists(db, marker.table))) names.push(migration.name);
  }
  return names;
}

async function baseline(db, migrations) {
  await db.exec(LEDGER_DDL);
  for (const name of await inferredApplied(db, migrations)) {
    await db.run(
      "insert into schema_migrations (name, applied_at) values (?, ?) on conflict do nothing",
      [name, new Date().toISOString()],
    );
  }
}

export function migrationBody(sql) {
  return sql
    .replace(/^\s*begin(\s+(transaction|work))?\s*;\s*(--.*)?$/gim, "")
    .replace(/^\s*commit(\s+(transaction|work))?\s*;\s*(--.*)?$/gim, "");
}

export async function pendingMigrations(db, { dir } = {}) {
  const migrations = listMigrations(dir);
  const applied = new Set(await inferredApplied(db, migrations));
  if (await tableExists(db, "schema_migrations")) {
    for (const row of await db.all("select name from schema_migrations")) applied.add(row.name);
  }
  return migrations.filter((m) => !applied.has(m.name));
}

export async function applyMigrations(db, { dir, log = () => {} } = {}) {
  const migrations = listMigrations(dir);
  await baseline(db, migrations);
  const applied = new Set(
    (await db.all("select name from schema_migrations")).map((r) => r.name),
  );
  const ran = [];
  for (const migration of migrations) {
    if (applied.has(migration.name)) continue;
    log(`applying ${migration.name}`);
    await db.tx(async (tx) => {
      await tx.exec(migrationBody(migration.sql));
      await tx.run(
        // A migration may record itself (0003 does, so a hand-applied run is
        // still in the ledger); never fail on that.
        "insert into schema_migrations (name, applied_at) values (?, ?) on conflict (name) do nothing",
        [migration.name, new Date().toISOString()],
      );
    });
    ran.push(migration.name);
  }
  return ran;
}
