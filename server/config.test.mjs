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
});
