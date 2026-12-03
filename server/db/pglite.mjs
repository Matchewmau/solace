import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { createSingleConnectionAdapter } from "./adapter.mjs";
import { applyMigrations } from "./migrations.mjs";

export function createPgliteAdapter(pglite) {
  return createSingleConnectionAdapter({
    query: (text, params) => pglite.query(text, params),
    exec: (sql) => pglite.exec(sql),
    close: () => pglite.close(),
  });
}

// schemaPath: undefined → apply every supabase/migrations file (default);
// null → empty database; a path → exec that one file only.
export async function createPgliteDb({ schemaPath, dataDir } = {}) {
  const pg = dataDir ? new PGlite(dataDir) : new PGlite();
  const db = createPgliteAdapter(pg);
  if (schemaPath === undefined) {
    await applyMigrations(db);
  } else if (schemaPath !== null) {
    await db.exec(readFileSync(schemaPath, "utf8"));
  }
  return { db, close: () => db.close() };
}
