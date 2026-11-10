import pg from "pg";
import { createPoolAdapter } from "./adapter.mjs";

const { Pool } = pg;

export function sslFor(connectionString) {
  try {
    const url = new URL(connectionString);
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return false;
  } catch {
    // Let pg report a clear connection-string error.
  }
  // Supabase presents a valid certificate chain; keep verification on so a
  // wrong host or intercepted connection fails loudly.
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
