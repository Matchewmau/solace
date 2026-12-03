// Apply pending supabase/migrations/*.sql to DATABASE_URL.
//   node --env-file=.env.production.local tools/migrate.mjs          (dry run)
//   node --env-file=.env.production.local tools/migrate.mjs --yes    (apply)
// Take a backup first (npm run backup:cloud). Each migration runs in its own
// transaction together with its schema_migrations ledger row.
import { createPgDb } from "../server/db/pg.mjs";
import { applyMigrations, pendingMigrations } from "../server/db/migrations.mjs";

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const target = new URL(process.env.DATABASE_URL);
const db = createPgDb(process.env.DATABASE_URL);
try {
  console.log(`target: ${target.hostname}:${target.port || 5432} user=${target.username}`);
  const pending = await pendingMigrations(db);
  if (pending.length === 0) {
    console.log("up to date");
  } else {
    console.log(`pending: ${pending.map((m) => m.name).join(", ")}`);
    if (!process.argv.includes("--yes")) {
      console.log("dry run; re-run with --yes to apply");
    } else {
      const ran = await applyMigrations(db, { log: (line) => console.log(line) });
      console.log(`applied ${ran.length} migration(s)`);
    }
  }
} finally {
  await db.close();
}
