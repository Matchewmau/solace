/**
 * Shared HTTP error types for the /api helpers.
 *
 * Every API helper throws one of two errors so callers (and React Query's
 * retry policy) can tell a server answer from a dropped connection:
 *
 * - ApiError: the server answered with a non-2xx status. `status` carries the
 *   HTTP status and `message` the server's `{ error }` text when it sent one.
 * - NetworkError: no answer at all — fetch rejected (offline, DNS, CORS,
 *   connection reset; browsers surface these as "Failed to fetch" / "Load
 *   failed") or the request timed out. `status` is 0. The request may or may
 *   not have reached the server.
 */

/** Default per-request timeout for /api calls (cold starts included). */
export const DEFAULT_TIMEOUT_MS = 20_000;

export const NETWORK_ERROR_MESSAGE = "Couldn't reach the server.";
export const TIMEOUT_ERROR_MESSAGE = "The server took too long to answer.";

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export class NetworkError extends Error {
  readonly status = 0;
  readonly timedOut: boolean;

  constructor(timedOut = false) {
    super(timedOut ? TIMEOUT_ERROR_MESSAGE : NETWORK_ERROR_MESSAGE);
    this.name = "NetworkError";
    this.timedOut = timedOut;
  }
}

export function isNetworkError(error: unknown): error is NetworkError {
  return error instanceof NetworkError;
}

/** HTTP status carried by an error (0 for network failures), else null. */
export function errorStatus(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" && Number.isFinite(status) ? status : null;
}

/** Build the ApiError for a non-2xx response, preferring the server text. */
export async function apiErrorFrom(res: Response, url: string): Promise<ApiError> {
  let message = `Request failed: ${res.status} ${url}`;
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === "string" && body.error !== "") {
      message = body.error;
    }
  } catch {
    // Keep the default status message when the body is not JSON.
  }
  return new ApiError(message, res.status);
}

/**
 * fetch with a timeout. Rejections from the network layer and timeouts become
 * NetworkError; a caller-supplied signal that aborts (React Query cancelling a
 * query, a component unmounting) still rejects with the original AbortError.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const outer = init.signal ?? null;
  let timedOut = false;
  const onOuterAbort = () => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", onOuterAbort);
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (outer?.aborted && !timedOut) throw error;
    throw new NetworkError(timedOut);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
  }
}

/**
 * React Query retry policy: a 4xx (bad input, 401 logged out, 404 gone, 429)
 * will not change on retry, so fail fast; network errors and 5xx (cold
 * starts, gateway timeouts) get at most two more tries.
 */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  const status = errorStatus(error);
  if (status !== null && status >= 400 && status < 500) return false;
  return failureCount < 2;
}
