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
    expect(SESSION_TTL_SECONDS).toBe(14 * 24 * 60 * 60);
  });

  it("rejects a tampered token", async () => {
    const token = await createSessionToken(config);
    // Flip a character in the MIDDLE of the signature. The last base64url
    // character of a 32-byte HMAC carries 2 unused padding bits, so editing
    // it can decode to the same bytes and the test would flake.
    const sig = token.lastIndexOf(".") + 5;
    const tampered = `${token.slice(0, sig)}${token[sig] === "A" ? "B" : "A"}${token.slice(sig + 1)}`;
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

  it("a password change revokes existing sessions", async () => {
    const token = await createSessionToken(config);
    expect(await verifySessionToken(token, { ...config, pass: "rotated-password" })).toBe(false);
  });
});
