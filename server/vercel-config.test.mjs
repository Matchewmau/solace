import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const config = JSON.parse(
  readFileSync(new URL("../vercel.json", import.meta.url), "utf8"),
);

describe("vercel routing config", () => {
  it("installs dev dependencies even when NODE_ENV is production", () => {
    expect(config.installCommand).toBe("npm install --include=dev");
  });

  it("routes every /api path to the catch-all function before the SPA fallback", () => {
    const rewrites = config.rewrites ?? [];
    expect(rewrites[0]).toEqual({
      source: "/api/:path*",
      destination: "/api/[...path]",
    });
    // /assets/ is excluded so a stale hashed chunk 404s instead of getting
    // index.html back (the client then reloads to pick up the new deploy).
    expect(rewrites.at(-1)).toEqual({
      source: "/((?!api/|assets/).*)",
      destination: "/index.html",
    });
  });

  it("sends security headers on every response, including the static SPA", () => {
    const all = config.headers.find((entry) => entry.source === "/(.*)");
    const keys = Object.fromEntries(all.headers.map((h) => [h.key, h.value]));
    expect(keys["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(keys["Content-Security-Policy"]).toContain("script-src 'self'");
    expect(keys["Strict-Transport-Security"]).toMatch(/max-age=[0-9]+/);
    expect(keys["X-Content-Type-Options"]).toBe("nosniff");
  });

  it("runs the nightly backup cron at 03:00 Manila", () => {
    expect(config.crons).toEqual([{ path: "/api/cron/backup", schedule: "0 19 * * *" }]);
  });
});
