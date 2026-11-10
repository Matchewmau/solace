import { describe, expect, it } from "vitest";
import {
  createSessionToken,
  verifySessionToken,
  SESSION_TTL_SECONDS,
} from "./session.mjs";

const config = {
  user: "solace",
  pass: "solace123",
  sessionSecret: "test-secret-that-is-long-enough-for-hs256",
};

describe("session tokens", () => {
  it("round-trips a valid token", async () => {
    const token = await createSessionToken(config);
    expect(await verifySessionToken(token, config)).toBe(true);
    expect(SESSION_TTL_SECONDS).toBe(30 * 24 * 60 * 60);
  });

  it("rejects a tampered token", async () => {
    const token = await createSessionToken(config);
    const tampered = `${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}`;
    expect(await verifySessionToken(tampered, config)).toBe(false);
  });

  it("rejects a token signed with another secret", async () => {
    const token = await createSessionToken(config);
    expect(
      await verifySessionToken(token, { ...config, sessionSecret: "x".repeat(40) }),
    ).toBe(false);
  });

  it("rejects a token issued for another user", async () => {
    const token = await createSessionToken({ ...config, user: "intruder" });
    expect(await verifySessionToken(token, config)).toBe(false);
  });

  it("rejects an expired token", async () => {
    const token = await createSessionToken(config, {
      now: new Date("2026-01-01T00:00:00Z"),
    });
    expect(
      await verifySessionToken(token, config, { now: new Date("2026-02-15T00:00:00Z") }),
    ).toBe(false);
  });
});
