import { afterAll, describe, expect, it } from "vitest";

process.env.DATABASE_URL = "postgresql://user:pass@127.0.0.1:5432/solace";
process.env.SOLACE_USER = "owner";
process.env.SOLACE_PASS = "long-password";
process.env.SOLACE_SESSION_SECRET = "x".repeat(40);
process.env.NODE_ENV = "production";

const { getApp, closeApp } = await import("./vercel.mjs");

afterAll(() => closeApp());

describe("vercel entry", () => {
  it("builds one cached Express handler without connecting", async () => {
    const first = await getApp();
    const second = await getApp();
    expect(typeof first).toBe("function");
    expect(second).toBe(first);
  });
});
