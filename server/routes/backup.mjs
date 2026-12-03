import { createStorageClient } from "../backup/storage.mjs";
import { exportPostgres } from "../db/snapshot-export.mjs";
import { safeEqual, sendError } from "../http.mjs";
import { validateSnapshot } from "../../tools/snapshot.mjs";

export const BACKUP_RETENTION_DAYS = 14;
const NAME_RE = /^solace-backup-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z\.json$/;

export function backupObjectName(now = new Date()) {
  return `solace-backup-${now.toISOString().slice(0, 19).replace(/:/g, "-")}Z.json`;
}

// Only objects this job wrote (matching NAME_RE) are ever deleted.
export function expiredBackups(names, now = new Date(), days = BACKUP_RETENTION_DAYS) {
  const cutoff = now.getTime() - days * 24 * 60 * 60 * 1000;
  return names.filter((name) => {
    const match = NAME_RE.exec(name);
    if (!match) return false;
    const taken = Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}Z`);
    return Number.isFinite(taken) && taken < cutoff;
  });
}

// Nightly backup, called by Vercel Cron (vercel.json "crons") with
// Authorization: Bearer $CRON_SECRET. Registered before the session gate:
// the bearer secret is its only credential.
export function registerBackupRoutes(app, { db, config, fetch: fetchImpl }) {
  app.get("/api/cron/backup", async (req, res) => {
    const backup = config.backup;
    if (!backup?.cronSecret) return sendError(res, 404, "not found");
    const header = req.headers.authorization ?? "";
    const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!safeEqual(presented, backup.cronSecret)) {
      return sendError(res, 401, "auth required");
    }
    if (!backup.supabaseUrl || !backup.supabaseKey) {
      return sendError(res, 503, "backup storage is not configured");
    }

    const now = new Date();
    const snapshot = await exportPostgres(db, { source: "supabase-cron" });
    validateSnapshot(snapshot);
    const storage = createStorageClient({
      url: backup.supabaseUrl,
      key: backup.supabaseKey,
      bucket: backup.bucket,
      fetch: fetchImpl,
    });
    await storage.ensureBucket();
    const name = backupObjectName(now);
    await storage.upload(name, JSON.stringify(snapshot));
    const expired = expiredBackups(await storage.list(), now);
    await storage.remove(expired);

    console.log("backup ok", { object: name, sales: snapshot.totals.sales_count, deleted: expired.length });
    res.json({
      ok: true,
      object: name,
      bucket: backup.bucket,
      deleted: expired.length,
      totals: { sales_count: snapshot.totals.sales_count },
    });
  });
}
