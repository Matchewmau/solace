import pg from "pg";
import { createPoolAdapter } from "./adapter.mjs";
import { SUPABASE_CA } from "./supabase-ca.mjs";

const { Pool } = pg;

// Connection-string ssl* parameters are merged by pg OVER the ssl option
// below, so `?sslmode=no-verify` would silently disable verification.
const SSL_URL_PARAMS = ["ssl", "sslmode", "sslcert", "sslkey", "sslrootcert", "uselibpqcompat"];

export function sslFor(connectionString) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    // Let pg report a clear connection-string error.
    return { rejectUnauthorized: true };
  }
  const overrides = SSL_URL_PARAMS.filter((name) => url.searchParams.has(name));
  if (overrides.length > 0) {
    throw new Error(
      `DATABASE_URL must not set ${overrides.join(", ")}; TLS is configured in server/db/pg.mjs`,
    );
  }
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return false;
  // Supabase's pooler uses its own Root 2021 CA, which is not in Node's
  // default trust store. Trust the bundled public CA while still verifying
  // the chain and hostname. Other remote hosts use the system CA store.
  if (
    url.hostname.endsWith(".supabase.com") ||
    url.hostname.endsWith(".supabase.co")
  ) {
    return { ca: SUPABASE_CA, rejectUnauthorized: true };
  }
  return { rejectUnauthorized: true };
}

export function createPgDb(connectionString, { onError = defaultPoolError } = {}) {
  const pool = new Pool({
    connectionString,
    max: 1,
    ssl: sslFor(connectionString),
    idleTimeoutMillis: 10_000,
    // Well under the 10s Vercel maxDuration so an outage is logged as a
    // connection error instead of surfacing only as a platform 504.
    connectionTimeoutMillis: 4_000,
    statement_timeout: 5_000,
    query_timeout: 6_000,
  });
  // An idle client dropped by the pooler emits 'error' on the pool; without
  // a listener Node treats it as unhandled and kills the function instance.
  pool.on("error", onError);
  return createPoolAdapter(pool);
}

function defaultPoolError(err) {
  console.error("pg pool error", { code: err?.code, message: err?.message });
}
