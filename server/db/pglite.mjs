import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { createSingleConnectionAdapter } from "./adapter.mjs";

const here = dirname(fileURLToPath(import.meta.url));

export function createPgliteAdapter(pglite) {
  return createSingleConnectionAdapter({
    query: (text, params) => pglite.query(text, params),
    exec: (sql) => pglite.exec(sql),
    close: () => pglite.close(),
  });
}

export async function createPgliteDb({ schemaPath, dataDir } = {}) {
  const pg = dataDir ? new PGlite(dataDir) : new PGlite();
  const db = createPgliteAdapter(pg);
  if (schemaPath !== null) {
    const path = schemaPath ?? join(here, "..", "..", "supabase", "migrations", "0001_init.sql");
    await db.exec(readFileSync(path, "utf8"));
  }
  return { db, close: () => db.close() };
}
