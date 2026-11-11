import "./load-env.mjs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.mjs";
import { loadConfig } from "./config.mjs";
import { createPgliteDb } from "./db/pglite.mjs";
import { seedDevDb } from "./db/seed-cloud.mjs";

export async function startDevServer({
  port = Number(process.env.SOLACE_DEV_PORT) || 3001,
  dataDir = process.env.SOLACE_DEV_DB || ".pglite",
  config: configOverride,
} = {}) {
  const { db, close } = await createPgliteDb({ dataDir });
  await seedDevDb(db);
  const config =
    configOverride ??
    loadConfig({ ...process.env, NODE_ENV: "development" });
  const app = createApp({ db, config });
  return new Promise((resolveListen, reject) => {
    const server = app.listen(port, "127.0.0.1", () => {
      resolveListen({
        server,
        db,
        port: server.address().port,
        async close() {
          await new Promise((done) => server.close(done));
          await close();
        },
      });
    });
    server.on("error", reject);
  });
}

const invokedAsCli =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (invokedAsCli) {
  const dev = await startDevServer();
  console.log(`solace dev api on http://127.0.0.1:${dev.port} (PGlite ${process.env.SOLACE_DEV_DB || ".pglite"})`);
}
