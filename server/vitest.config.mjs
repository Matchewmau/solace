import { defineConfig } from "vitest/config";

// Each test file boots its own PGlite and applies every migration, which is
// slow under load (e.g. client and server suites running at once).
export default defineConfig({
  test: {
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
