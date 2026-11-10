import pg from "pg";
import { createPoolAdapter } from "./adapter.mjs";

const { Pool } = pg;

function sslFor(connectionString) {
  try {
    const url = new URL(connectionString);
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return false;
  } catch {
    // Let pg report a clear connection-string error.
  }
  return { rejectUnauthorized: false };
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
