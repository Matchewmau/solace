import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { LOGIN_MAX_PER_CLIENT } from "./routes/auth.mjs";
import { createTestContext } from "./test-harness.mjs";

const ctx = await createTestContext({ seed: false });
afterAll(() => ctx.close());

describe("API hardening", () => {
  it("never caches API responses and hides the framework", async () => {
    const res = await ctx.api.get("/api/categories").expect(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("refuses non-JSON writes (CSRF form/text posts)", async () => {
    await ctx.api
      .post("/api/categories")
      .set("Content-Type", "text/plain")
      .send('{"name":"Sneaky"}')
      .expect(415);
    await ctx.api
      .post("/api/categories")
      .type("form")
      .send({ name: "Sneaky" })
      .expect(415);
  });

  it("maps an oversized body to 413, not 500", async () => {
    await ctx.api
      .post("/api/categories")
      .send({ name: "x".repeat(200_000) })
      .expect(413);
  });

  it("refuses compressed request bodies", async () => {
    await ctx.anon
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .set("Content-Encoding", "gzip")
      .send(Buffer.from([0x1f, 0x8b, 0x08, 0x00]))
      .expect(415);
  });
});

describe("login throttle", () => {
  it(`answers 429 after ${LOGIN_MAX_PER_CLIENT} failures from one client, per client`, async () => {
    const attacker = request(ctx.app);
    for (let i = 0; i < LOGIN_MAX_PER_CLIENT; i += 1) {
      await attacker
        .post("/api/auth/login")
        .set("X-Real-IP", "203.0.113.9")
        .send({ username: "solace", password: `wrong-${i}` })
        .expect(401);
    }
    const blocked = await attacker
      .post("/api/auth/login")
      .set("X-Real-IP", "203.0.113.9")
      .send({ username: "solace", password: "solace123" })
      .expect(429);
    expect(blocked.headers["retry-after"]).toBe("900");
    // Another client is unaffected.
    await request(ctx.app)
      .post("/api/auth/login")
      .set("X-Real-IP", "198.51.100.7")
      .send({ username: "solace", password: "solace123" })
      .expect(200);
  });
  it("parallel guesses from one client still stop at the limit", async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        request(ctx.app)
          .post("/api/auth/login")
          .set("X-Real-IP", "203.0.113.50")
          .send({ username: "solace", password: `parallel-${i}` }),
      ),
    );
    const checked = results.filter((r) => r.status === 401).length;
    expect(checked).toBeLessThanOrEqual(LOGIN_MAX_PER_CLIENT);
    expect(results.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(12 - LOGIN_MAX_PER_CLIENT);
  });

  it("failures from many other addresses never lock out the owner", async () => {
    for (let i = 0; i < 60; i += 1) {
      await request(ctx.app)
        .post("/api/auth/login")
        .set("X-Real-IP", `192.0.2.${i}`)
        .send({ username: "solace", password: "wrong" })
        .expect(401);
    }
    await request(ctx.app)
      .post("/api/auth/login")
      .set("X-Real-IP", "198.51.100.200")
      .send({ username: "solace", password: "solace123" })
      .expect(200);
  });
});

