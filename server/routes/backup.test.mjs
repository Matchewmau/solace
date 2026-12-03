import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../app.mjs";
import { createPgliteDb } from "../db/pglite.mjs";
import { seedMenu } from "../db/seed-cloud.mjs";
import { backupObjectName, expiredBackups } from "./backup.mjs";

const SECRET = "cron-secret-for-tests-0123456789";
const { db, close } = await createPgliteDb();
await seedMenu(db);
afterAll(() => close());

// In-memory stand-in for the Supabase Storage REST API.
function fakeStorage({ existing = [], bucketExists = false, publicBucket = false } = {}) {
  const objects = new Map(existing.map((name) => [name, "{}"]));
  const calls = [];
  let bucket = bucketExists ? { id: "solace-backups", public: publicBucket } : null;
  const reply = (status, body) =>
    new Response(body === undefined ? "" : JSON.stringify(body), { status });
  const fetch = async (url, init) => {
    const path = new URL(url).pathname.replace("/storage/v1", "");
    calls.push({ method: init.method, path, headers: init.headers });
    if (init.method === "GET" && path === "/bucket/solace-backups") {
      return bucket ? reply(200, bucket) : reply(400, { statusCode: "404", message: "Bucket not found" });
    }
    if (init.method === "POST" && path === "/bucket") {
      bucket = { id: "solace-backups", public: JSON.parse(init.body).public };
      return reply(200, { name: "solace-backups" });
    }
    if (init.method === "POST" && path.startsWith("/object/list/")) {
      return reply(200, [...objects.keys()].map((name) => ({ name })));
    }
    if (init.method === "POST" && path.startsWith("/object/solace-backups/")) {
      objects.set(decodeURIComponent(path.slice("/object/solace-backups/".length)), init.body);
      return reply(200, { Key: path });
    }
    if (init.method === "DELETE" && path === "/object/solace-backups") {
      for (const name of JSON.parse(init.body).prefixes) objects.delete(name);
      return reply(200, []);
    }
    return reply(404, { message: "unexpected call" });
  };
  return { fetch, objects, calls, get bucket() { return bucket; } };
}

function appWith(storage, backup = {}) {
  const config = {
    user: "solace",
    pass: "pw-for-tests",
    sessionSecret: "test-only-session-secret-with-32-chars",
    isProduction: false,
    secureCookies: false,
    sessionCookieName: "solace_session",
    backup: {
      cronSecret: SECRET,
      supabaseUrl: "https://example.supabase.co",
      supabaseKey: "sb_secret_test",
      bucket: "solace-backups",
      ...backup,
    },
  };
  return request(createApp({ db, config, fetch: storage.fetch }));
}

describe("nightly backup cron", () => {
  it("rejects a missing or wrong bearer secret without touching storage", async () => {
    const storage = fakeStorage();
    const api = appWith(storage);
    await api.get("/api/cron/backup").expect(401);
    await api.get("/api/cron/backup").set("Authorization", "Bearer nope").expect(401);
    expect(storage.calls).toHaveLength(0);
  });

  it("is absent when CRON_SECRET is not configured", async () => {
    const storage = fakeStorage();
    await appWith(storage, { cronSecret: null })
      .get("/api/cron/backup")
      .set("Authorization", "Bearer ")
      .expect(404);
  });

  it("creates a private bucket, uploads a valid snapshot and prunes old backups", async () => {
    const old = "solace-backup-2020-01-01T19-00-00Z.json";
    const storage = fakeStorage({ existing: [old, "notes.txt"] });
    const res = await appWith(storage)
      .get("/api/cron/backup")
      .set("Authorization", `Bearer ${SECRET}`)
      .expect(200);
    expect(res.body).toMatchObject({ ok: true, bucket: "solace-backups", deleted: 1 });
    expect(storage.bucket.public).toBe(false);
    expect(storage.objects.has(old)).toBe(false);
    expect(storage.objects.has("notes.txt")).toBe(true);
    const uploaded = JSON.parse(storage.objects.get(res.body.object));
    expect(uploaded.format).toBe("solace-snapshot");
    expect(uploaded.time_basis).toBe("manila");
    expect(uploaded.tables.menu_items.count).toBeGreaterThan(0);
    // New-style secret keys go only in the apikey header.
    expect(storage.calls[0].headers.apikey).toBe("sb_secret_test");
    expect(storage.calls[0].headers.Authorization).toBeUndefined();
  });

  it("refuses to write into a public bucket", async () => {
    const storage = fakeStorage({ bucketExists: true, publicBucket: true });
    await appWith(storage)
      .get("/api/cron/backup")
      .set("Authorization", `Bearer ${SECRET}`)
      .expect(500);
    expect(storage.objects.size).toBe(0);
  });
});

describe("backup naming and retention", () => {
  it("names objects by UTC time and expires only our own files past 14 days", () => {
    const now = new Date("2027-02-20T19:00:00Z");
    expect(backupObjectName(now)).toBe("solace-backup-2027-02-20T19-00-00Z.json");
    const names = [
      "solace-backup-2027-02-06T18-59-59Z.json", // 14 days + 1s: expired
      "solace-backup-2027-02-06T19-00-01Z.json", // inside the window
      "solace-backup-2027-02-20T19-00-00Z.json",
      "solace-backup-manual.json",
    ];
    expect(expiredBackups(names, now)).toEqual(["solace-backup-2027-02-06T18-59-59Z.json"]);
  });
});
