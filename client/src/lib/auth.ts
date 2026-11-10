/**
 * Cookie session client. The server sets an HttpOnly cookie; the browser
 * sends it automatically on same-origin /api requests. No password is ever
 * stored in localStorage or attached as a header.
 */

export const AUTH_UNAUTHORIZED_EVENT = "solace:unauthorized";

export type SessionState = "unknown" | "in" | "out";

let sessionState: SessionState = "unknown";

export function getSessionState(): SessionState {
  return sessionState;
}

export function setSessionState(next: SessionState): void {
  sessionState = next;
}

export async function loginRequest(
  username: string,
  password: string,
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  let body: { ok?: unknown; error?: unknown } = {};
  try {
    body = (await res.json()) as { ok?: unknown; error?: unknown };
  } catch {
    // Fall through to the status-based result.
  }
  if (res.ok && body.ok === true) return { ok: true };
  return {
    ok: false,
    error:
      typeof body.error === "string" && body.error !== ""
        ? body.error
        : `Login failed: ${res.status}`,
  };
}

export async function sessionRequest(): Promise<boolean> {
  try {
    const res = await fetch("/api/auth/session", {
      credentials: "same-origin",
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { loggedIn?: unknown };
    return body.loggedIn === true;
  } catch {
    return false;
  }
}

export async function logoutRequest(): Promise<void> {
  try {
    await fetch("/api/auth/logout", {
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

export async function authFetch(
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const res = await fetch(url, { ...init, credentials: "same-origin" });
  if (res.status === 401 && url.startsWith("/api/")) notifyUnauthorized();
  return res;
}
