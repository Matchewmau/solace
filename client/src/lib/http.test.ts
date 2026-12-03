import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  apiErrorFrom,
  errorStatus,
  fetchWithTimeout,
  NETWORK_ERROR_MESSAGE,
  NetworkError,
  shouldRetryQuery,
  TIMEOUT_ERROR_MESSAGE,
} from "./http";

afterEach(() => {
  vi.unstubAllGlobals();
});

function response(data: unknown, status: number): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response;
}

/** A fetch that never answers on its own, only rejects when aborted. */
function hangingFetch() {
  return vi.fn(
    (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      }),
  );
}

describe("fetchWithTimeout", () => {
  it("passes a successful response through", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ ok: true }, 200)));
    const res = await fetchWithTimeout("/api/x", {});
    expect(res.status).toBe(200);
  });

  it("turns fetch TypeErrors (Failed to fetch / Load failed) into NetworkError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const error = await fetchWithTimeout("/api/x").catch((err: unknown) => err);
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).message).toBe(NETWORK_ERROR_MESSAGE);
    expect((error as NetworkError).timedOut).toBe(false);
    expect(errorStatus(error)).toBe(0);
  });

  it("aborts after the timeout and rejects with a timed-out NetworkError", async () => {
    vi.stubGlobal("fetch", hangingFetch());
    const error = await fetchWithTimeout("/api/x", {}, 15).catch(
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).timedOut).toBe(true);
    expect((error as NetworkError).message).toBe(TIMEOUT_ERROR_MESSAGE);
  });

  it("a caller abort still rejects with the caller's AbortError", async () => {
    vi.stubGlobal("fetch", hangingFetch());
    const controller = new AbortController();
    const pending = fetchWithTimeout("/api/x", { signal: controller.signal });
    controller.abort();
    const error = await pending.catch((err: unknown) => err);
    expect(error).not.toBeInstanceOf(NetworkError);
    expect((error as DOMException).name).toBe("AbortError");
  });
});

describe("apiErrorFrom", () => {
  it("prefers the server's error text and keeps the status", async () => {
    const error = await apiErrorFrom(response({ error: "sale vanished" }, 404), "/api/sales/9");
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toBe("sale vanished");
    expect(error.status).toBe(404);
  });

  it("falls back to a status message for non-JSON bodies", async () => {
    const res = {
      ok: false,
      status: 504,
      json: async () => {
        throw new SyntaxError("html");
      },
    } as unknown as Response;
    const error = await apiErrorFrom(res, "/api/sales");
    expect(error.message).toBe("Request failed: 504 /api/sales");
    expect(error.status).toBe(504);
  });
});

describe("shouldRetryQuery", () => {
  it("never retries a 4xx, including 401 and 429", () => {
    for (const status of [400, 401, 403, 404, 409, 429]) {
      expect(shouldRetryQuery(0, new ApiError("nope", status))).toBe(false);
    }
  });

  it("retries 5xx, network errors and unknown errors at most twice", () => {
    for (const error of [
      new ApiError("boom", 500),
      new ApiError("gateway", 504),
      new NetworkError(),
      new NetworkError(true),
      new Error("weird"),
    ]) {
      expect(shouldRetryQuery(0, error)).toBe(true);
      expect(shouldRetryQuery(1, error)).toBe(true);
      expect(shouldRetryQuery(2, error)).toBe(false);
    }
  });
});
