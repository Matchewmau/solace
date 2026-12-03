// Production must fail closed. Built-in dev credentials exist only for local
// development and tests, and are refused anywhere that looks like a real
// deployment (Vercel, or a configured DATABASE_URL) unless NODE_ENV is
// explicitly "development" (server/dev.mjs sets that for the PGlite server).
export function loadConfig(env = process.env) {
  const isProduction = env.NODE_ENV === "production";
  const deployed = Boolean(env.VERCEL) || Boolean(env.DATABASE_URL);
  const allowDevDefaults =
    !isProduction && (!deployed || env.NODE_ENV === "development");
  const user = env.SOLACE_USER ?? (allowDevDefaults ? "solace" : null);
  const pass = env.SOLACE_PASS ?? (allowDevDefaults ? "solace123" : null);
  const sessionSecret =
    env.SOLACE_SESSION_SECRET ??
    (allowDevDefaults ? "dev-only-solace-session-secret-change-me" : null);

  const where = isProduction ? "in production" : "outside local development";
  if (!user) throw new Error(`SOLACE_USER is required ${where}`);
  if (!pass) throw new Error(`SOLACE_PASS is required ${where}`);
  if (!sessionSecret) {
    throw new Error(`SOLACE_SESSION_SECRET is required ${where}`);
  }
  if (!allowDevDefaults && sessionSecret.length < 32) {
    throw new Error("SOLACE_SESSION_SECRET must be at least 32 characters");
  }
  if (isProduction && pass === "solace123") {
    throw new Error("SOLACE_PASS must not be the development default in production");
  }

  return {
    user,
    pass,
    sessionSecret,
    isProduction,
    secureCookies: isProduction || Boolean(env.VERCEL),
    sessionCookieName: "solace_session",
    // Nightly backup (routes/backup.mjs). Disabled (404) without CRON_SECRET.
    backup: {
      cronSecret: env.CRON_SECRET || null,
      supabaseUrl: env.SUPABASE_URL || null,
      supabaseKey: env.SUPABASE_SECRET_KEY || null,
      bucket: env.SOLACE_BACKUP_BUCKET || "solace-backups",
    },
  };
}
