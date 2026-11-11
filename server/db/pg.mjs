import pg from "pg";
import { createPoolAdapter } from "./adapter.mjs";
import { SUPABASE_CA } from "./supabase-ca.mjs";

const { Pool } = pg;

export function sslFor(connectionString) {
  try {
    const url = new URL(connectionString);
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
  } catch {
    // Let pg report a clear connection-string error.
  }
  // Remote hosts outside Supabase still verify against the system CA store.
  return { rejectUnauthorized: true };
}

export function createPgDb(connectionString) {
  const pool = new Pool({
    connectionString,
    max: 1,
    ssl: sslFor(connectionString),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });
  return createPoolAdapter(pool);
}
