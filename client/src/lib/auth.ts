/**
 * Cookie session client. The server sets an HttpOnly cookie; the browser
 * sends it automatically on same-origin /api requests. No password is ever
 * stored in localStorage or attached as a header.
 *
 * Only the server can say "logged out": a 200 `{loggedIn:false}` or a 401.
 * A dropped connection, a timeout, or a 5xx (cold start, gateway hiccup) is
 * "unreachable" — the session is unknown, not gone, and the caller retries.
 */
import { DEFAULT_TIMEOUT_MS, fetchWithTimeout } from "./http";

export const AUTH_UNAUTHORIZED_EVENT = "solace:unauthorized";

export type SessionState = "unknown" | "in" | "out";

/** Result of one GET /api/auth/session probe. */
export type SessionCheck = "in" | "out" | "unreachable";

/** Session probes give up after 8 s so a stuck cold start retries instead. */
export const SESSION_TIMEOUT_MS = 8_000;

/** Backoff between failed session probes: 1 s, 2 s, 4 s, then every 10 s. */
const SESSION_RETRY_DELAYS_MS = [1_000, 2_000, 4_000];
const SESSION_RETRY_STEADY_MS = 10_000;

/** Delay before retry number `attempt` (0-based) of the session probe. */
export function sessionRetryDelay(attempt: number): number {
  return SESSION_RETRY_DELAYS_MS[attempt] ?? SESSION_RETRY_STEADY_MS;
}

let sessionState: SessionState = "unknown";

export function getSessionState(): SessionState {
  return sessionState;
}

export function setSessionState(next: SessionState): void {
  sessionState = next;
}

/** Readable wait from a Retry-After header (seconds), or null. */
function retryAfterHint(res: Response): string | null {
  const raw = res.headers?.get?.("Retry-After");
  if (raw == null) return null;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds < 60) {
    const s = Math.ceil(seconds);
    return `${s} second${s === 1 ? "" : "s"}`;
  }
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

export async function loginRequest(
  username: string,
  password: string,
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetchWithTimeout(
    "/api/auth/login",
    {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    },
    DEFAULT_TIMEOUT_MS,
  );
  let body: { ok?: unknown; error?: unknown } = {};
  try {
    body = (await res.json()) as { ok?: unknown; error?: unknown };
  } catch {
    // Fall through to the status-based result.
  }
  if (res.ok && body.ok === true) return { ok: true };
  let error =
    typeof body.error === "string" && body.error !== ""
      ? body.error
      : res.status === 429
        ? "Too many attempts, try again later."
        : `Login failed: ${res.status}`;
  if (res.status === 429) {
    const wait = retryAfterHint(res);
    if (wait !== null) error = `${error} (about ${wait})`;
  }
  return { ok: false, error };
}

export async function sessionRequest(
  timeoutMs: number = SESSION_TIMEOUT_MS,
): Promise<SessionCheck> {
  try {
    const res = await fetchWithTimeout(
      "/api/auth/session",
      { credentials: "same-origin" },
      timeoutMs,
    );
    if (res.status === 401) return "out";
    if (!res.ok) return "unreachable";
    const body = (await res.json()) as { loggedIn?: unknown } | null;
    if (body?.loggedIn === true) return "in";
    if (body?.loggedIn === false) return "out";
    return "unreachable";
  } catch {
    return "unreachable";
  }
}

export async function logoutRequest(): Promise<void> {
  try {
    await fetchWithTimeout("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
  } catch {
    // The local session is cleared even if the network call fails.
  }
}

function notifyUnauthorized(): void {
  setSessionState("out");
  try {
    window.dispatchEvent(new Event(AUTH_UNAUTHORIZED_EVENT));
  } catch {
    // Non-browser environment: the module state is already cleared.
  }
}

/**
 * Same-origin /api fetch. Network failures and timeouts reject with
 * NetworkError (lib/http.ts); a 401 clears the session so the route guard
 * lands on /login (remembering where the user was).
 */
export async function authFetch(
  url: string,
  init?: RequestInit,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
  const res = await fetchWithTimeout(
    url,
    { ...init, credentials: "same-origin" },
    timeoutMs,
  );
  if (res.status === 401 && url.startsWith("/api/")) notifyUnauthorized();
  return res;
}

/** Default landing page after login. */
const DEFAULT_RETURN = "/dashboard";

/**
 * The in-app path to return to after login, from router state `from` (set by
 * RequireAuth when it bounced a logged-out visit or a mid-shift 401). Only a
 * same-origin absolute path is honoured; anything else lands /dashboard.
 */
export function loginReturnPath(state: unknown): string {
  if (typeof state !== "object" || state === null) return DEFAULT_RETURN;
  const from = (state as { from?: unknown }).from;
  if (typeof from !== "string") return DEFAULT_RETURN;
  if (!from.startsWith("/") || from.startsWith("//") || from.startsWith("/\\")) {
    return DEFAULT_RETURN;
  }
  if (from === "/login" || from.startsWith("/login?") || from.startsWith("/login#")) {
    return DEFAULT_RETURN;
  }
  return from;
}
