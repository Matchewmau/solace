import { loadConfig } from "./config.mjs";
import { createApp } from "./app.mjs";
import { createPgDb } from "./db/pg.mjs";

let appPromise;

export function getApp() {
  if (!appPromise) {
    appPromise = Promise.resolve().then(() => {
      if (!process.env.DATABASE_URL) {
        throw new Error("DATABASE_URL is required");
      }
      const db = createPgDb(process.env.DATABASE_URL);
      return createApp({ db, config: loadConfig() });
    });
  }
  return appPromise;
}

export async function closeApp() {
  if (!appPromise) return;
  const app = await appPromise;
  await app.locals.db.close();
  appPromise = null;
}

export default async function handler(req, res) {
  const app = await getApp();
  return app(req, res);
}
