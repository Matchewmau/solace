/**
 * Stale-chunk recovery.
 *
 * Route pages are lazy chunks with hashed names (DashboardPage-COZXrmhK.js).
 * After a redeploy, a tab opened on the previous build still asks for the
 * old hashes, which no longer exist, so the dynamic import fails. The fix is
 * a full reload to pick up the new index.html and its new chunk names.
 *
 * The reload is guarded by a sessionStorage timestamp so a chunk that is
 * genuinely broken (or a flaky network) cannot cause a reload loop: within
 * RELOAD_WINDOW_MS of the last automatic reload we give up and let the error
 * page show instead.
 */

const STORAGE_KEY = "solace:chunk-reload-at";
const RELOAD_WINDOW_MS = 30_000;

const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|ChunkLoadError|Loading chunk [\w-]+ failed|is not a valid JavaScript MIME type/i;

/** True when the error came from loading a code chunk, not from app code. */
export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "string") return CHUNK_ERROR.test(error);
  if (typeof error === "object") {
    const { name, message } = error as { name?: unknown; message?: unknown };
    if (name === "ChunkLoadError") return true;
    if (typeof message === "string") return CHUNK_ERROR.test(message);
  }
  return false;
}

function readLastReload(): number {
  try {
    return Number(window.sessionStorage.getItem(STORAGE_KEY)) || 0;
  } catch {
    return 0;
  }
}

function writeLastReload(at: number): boolean {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, String(at));
    return true;
  } catch {
    // No storage means no loop guard, so don't reload automatically.
    return false;
  }
}

/**
 * Reload the page once to pick up a new deploy. Returns true when a reload
 * was started, false when one already happened recently (show the error
 * page instead of looping).
 */
export function reloadOnceForChunkError(now: number = Date.now()): boolean {
  if (now - readLastReload() < RELOAD_WINDOW_MS) return false;
  if (!writeLastReload(now)) return false;
  window.location.reload();
  return true;
}

/**
 * Vite fires `vite:preloadError` when a dynamic import's preload fails.
 * Catch it at the window level so most stale-deploy cases reload before
 * React ever renders an error.
 */
export function installChunkErrorRecovery(): void {
  window.addEventListener("vite:preloadError", (event) => {
    if (reloadOnceForChunkError()) event.preventDefault();
  });
}
