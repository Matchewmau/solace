import { afterAll, describe, expect, it } from "vitest";
import { createTestContext } from "./test-harness.mjs";

const ctx = await createTestContext();
afterAll(() => ctx.close());

describe("health", () => {
  it("is public and reports database reachability", async () => {
    const res = await ctx.anon.get("/api/health").expect(200);
    expect(res.body).toEqual({ ok: true, db: "ok" });
  });
});

describe("cookie session", () => {
  it("reports logged out without a cookie", async () => {
    const res = await ctx.anon.get("/api/auth/session").expect(200);
    expect(res.body).toEqual({ loggedIn: false });
  });

  it("login sets an HttpOnly, SameSite=Lax cookie", async () => {
    const agent = (await import("supertest")).default.agent(ctx.app);
    const res = await agent
      .post("/api/auth/login")
      .send({ username: "solace", password: "solace123" })
      .expect(200);
    expect(res.body).toEqual({ ok: true });
    const cookie = res.headers["set-cookie"].join(";");
    expect(cookie).toContain("solace_session=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    const session = await agent.get("/api/auth/session").expect(200);
    expect(session.body).toEqual({ loggedIn: true });
  });

  it("rejects bad credentials with the LAN message", async () => {
    const res = await ctx.anon
      .post("/api/auth/login")
      .send({ username: "solace", password: "wrong" })
      .expect(401);
    expect(res.body).toEqual({ ok: false, error: "invalid credentials" });
  });
});

describe("auth gate", () => {
  it("returns 401 {error} for protected API routes without a cookie", async () => {
    const res = await ctx.anon.get("/api/does-not-exist").expect(401);
    expect(res.body).toEqual({ error: "auth required" });
  });

  it("returns JSON 404 for an unknown route with a cookie", async () => {
    const res = await ctx.api.get("/api/does-not-exist").expect(404);
    expect(res.body).toEqual({ error: "not found" });
  });
});

describe("security headers", () => {
  it("sets the three baseline headers on every response", async () => {
    const res = await ctx.anon.get("/api/health").expect(200);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
  });
});
