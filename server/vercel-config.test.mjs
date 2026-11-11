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
    expect(rewrites.at(-1)).toEqual({
      source: "/((?!api/).*)",
      destination: "/index.html",
    });
  });
});
