import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "./config.mjs";
import { startDevServer } from "./dev.mjs";

const dir = mkdtempSync(join(tmpdir(), "solace-dev-test-"));
const dev = await startDevServer({
  port: 0,
  dataDir: join(dir, "pglite"),
  config: loadConfig({ NODE_ENV: "development" }),
});

afterAll(async () => {
  await dev.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("PGlite dev server", () => {
  it("serves health and a seeded menu", async () => {
    const health = await fetch(`http://127.0.0.1:${dev.port}/api/health`);
    expect(await health.json()).toEqual({ ok: true, db: "ok" });

    const login = await fetch(`http://127.0.0.1:${dev.port}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "solace", password: "solace123" }),
    });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const menu = await fetch(`http://127.0.0.1:${dev.port}/api/menu_items?active=1`, {
      headers: { Cookie: cookie },
    });
    expect(menu.status).toBe(200);
    expect(await menu.json()).toHaveLength(22);
  });
});
