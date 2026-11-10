// Production must fail closed. LAN defaults exist only for local dev/tests.
export function loadConfig(env = process.env) {
  const isProduction = env.NODE_ENV === "production";
  const user = env.SOLACE_USER ?? (isProduction ? null : "solace");
  const pass = env.SOLACE_PASS ?? (isProduction ? null : "solace123");
  const sessionSecret =
    env.SOLACE_SESSION_SECRET ??
    (isProduction ? null : "dev-only-solace-session-secret-change-me");

  if (!user) throw new Error("SOLACE_USER is required in production");
  if (!pass) throw new Error("SOLACE_PASS is required in production");
  if (!sessionSecret) {
    throw new Error("SOLACE_SESSION_SECRET is required in production");
  }
  if (isProduction && sessionSecret.length < 32) {
    throw new Error("SOLACE_SESSION_SECRET must be at least 32 characters");
  }

  return {
    user,
    pass,
    sessionSecret,
    isProduction,
    secureCookies: isProduction,
    sessionCookieName: "solace_session",
    sessionTtlSeconds: 30 * 24 * 60 * 60,
  };
}
