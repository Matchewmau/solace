import request from "supertest";
import { createApp } from "./app.mjs";
import { createPgliteDb } from "./db/pglite.mjs";
import { seedMenu, seedRecipes } from "./db/seed-cloud.mjs";

export const TEST_USER = "solace";
export const TEST_PASSWORD = "solace123";
export const TEST_SESSION_SECRET = "test-only-session-secret-with-32-chars";

export async function createTestContext({ seed = true } = {}) {
  const { db, close: closeDb } = await createPgliteDb();
  if (seed) {
    await seedMenu(db);
    await seedRecipes(db);
  }
  const config = {
    user: TEST_USER,
    pass: TEST_PASSWORD,
    sessionSecret: TEST_SESSION_SECRET,
    isProduction: false,
    secureCookies: false,
    sessionCookieName: "solace_session",
    sessionTtlSeconds: 30 * 24 * 60 * 60,
  };
  const app = createApp({ db, config });
  const anon = request(app);
  const api = request.agent(app);
  await api
    .post("/api/auth/login")
    .send({ username: TEST_USER, password: TEST_PASSWORD })
    .expect(200);

  return {
    app,
    db,
    api,
    anon,
    async close() {
      await closeDb();
    },
  };
}
