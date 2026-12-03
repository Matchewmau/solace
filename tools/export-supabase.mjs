import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPgDb } from "../server/db/pg.mjs";
import { exportPostgres } from "../server/db/snapshot-export.mjs";

export { exportPostgres };

const invokedAsCli =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (invokedAsCli) {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is required");
    process.exit(1);
  }
  const db = createPgDb(process.env.DATABASE_URL);
  try {
    const snapshot = await exportPostgres(db);
    const stamp = snapshot.exported_at.replace(/[-:]/g, "").slice(0, 15);
    const out = `solace-backup-${stamp}.json`;
    writeFileSync(out, JSON.stringify(snapshot, null, 2));
    console.log(`wrote ${out}`);
    console.log(JSON.stringify(snapshot.totals, null, 2));
  } finally {
    await db.close();
  }
}
