import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.mjs";

describe("loadConfig", () => {
  it("uses LAN defaults outside production", () => {
    expect(loadConfig({ NODE_ENV: "development" })).toMatchObject({
      user: "solace",
      pass: "solace123",
      secureCookies: false,
    });
  });

  it("fails closed in production when credentials are missing", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/SOLACE_USER/);
    expect(() =>
      loadConfig({ NODE_ENV: "production", SOLACE_USER: "owner" }),
    ).toThrow(/SOLACE_PASS/);
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        SOLACE_USER: "owner",
        SOLACE_PASS: "long-password",
      }),
    ).toThrow(/SOLACE_SESSION_SECRET/);
  });

  it("returns production credentials and secure cookies", () => {
    const config = loadConfig({
      NODE_ENV: "production",
      SOLACE_USER: "owner",
      SOLACE_PASS: "long-password",
      SOLACE_SESSION_SECRET: "a".repeat(32),
    });
    expect(config).toMatchObject({
      user: "owner",
      pass: "long-password",
      sessionSecret: "a".repeat(32),
      secureCookies: true,
      sessionCookieName: "solace_session",
    });
  });

  it("refuses dev defaults on Vercel or with a DATABASE_URL unless NODE_ENV=development", () => {
    expect(() => loadConfig({ VERCEL: "1" })).toThrow(/SOLACE_USER/);
    expect(() => loadConfig({ DATABASE_URL: "postgresql://x" })).toThrow(/SOLACE_USER/);
    expect(() => loadConfig({ NODE_ENV: "preview", VERCEL: "1" })).toThrow(/SOLACE_USER/);
    // The local PGlite dev server forces development even if .env.local
    // happens to carry a DATABASE_URL.
    expect(
      loadConfig({ NODE_ENV: "development", DATABASE_URL: "postgresql://x" }).user,
    ).toBe("solace");
  });

  it("rejects the development password in production", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        SOLACE_USER: "owner",
        SOLACE_PASS: "solace123",
        SOLACE_SESSION_SECRET: "a".repeat(32),
      }),
    ).toThrow(/development default/);
  });
  it("reads the backup cron settings, disabled by default", () => {
    expect(loadConfig({}).backup).toEqual({
      cronSecret: null,
      supabaseUrl: null,
      supabaseKey: null,
      bucket: "solace-backups",
    });
    const config = loadConfig({
      CRON_SECRET: "s",
      SUPABASE_URL: "https://x.supabase.co",
      SUPABASE_SECRET_KEY: "k",
      SOLACE_BACKUP_BUCKET: "b",
    });
    expect(config.backup).toEqual({
      cronSecret: "s",
      supabaseUrl: "https://x.supabase.co",
      supabaseKey: "k",
      bucket: "b",
    });
  });
});

