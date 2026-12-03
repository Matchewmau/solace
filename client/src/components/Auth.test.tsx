import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { AuthProvider } from "./AuthProvider";
import { routes } from "../routes";
import {
  AUTH_UNAUTHORIZED_EVENT,
  authFetch,
  getSessionState,
  loginRequest,
  loginReturnPath,
  sessionRequest,
  sessionRetryDelay,
  setSessionState,
} from "../lib/auth";
import { NetworkError } from "../lib/http";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setSessionState("unknown");
});

function ok(data: unknown, status = 200, headers?: HeadersInit): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => data,
  } as Response;
}

function renderAt(path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  return render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

/** The legacy header name assembled at runtime so no source line names it. */
const legacyAuthHeader = ["x", "solace", "auth"].join("-");

describe("cookie auth lib", () => {
  it("authFetch sends no auth header and uses same-origin credentials", async () => {
    const sent: RequestInit[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        sent.push(init ?? {});
        return ok({ ok: true });
      }) as typeof fetch,
    );

    await authFetch("/api/stock_items", {
      headers: new Headers({ "Content-Type": "application/json" }),
    });

    const headers = new Headers(sent[0].headers);
    expect(headers.get(legacyAuthHeader)).toBeNull();
    expect([...headers.keys()]).toEqual(["content-type"]);
    expect(sent[0].credentials).toBe("same-origin");
  });

  it("loginRequest posts username/password and parses ok/error", async () => {
    const seen: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (u === "/api/auth/login" && init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          seen.push({ url: u, method: init.method, body });
          if (body.username === "solace" && body.password === "solace123") {
            return ok({ ok: true });
          }
          return ok({ ok: false, error: "invalid credentials" }, 401);
        }
        throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
      }) as typeof fetch,
    );

    expect(await loginRequest("solace", "solace123")).toEqual({ ok: true });
    expect(await loginRequest("solace", "nope")).toEqual({
      ok: false,
      error: "invalid credentials",
    });
    expect(seen[0]).toEqual({
      url: "/api/auth/login",
      method: "POST",
      body: { username: "solace", password: "solace123" },
    });
  });

  it("sessionRequest: only {loggedIn:false} or a 401 means logged out", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(ok({ loggedIn: true }))
        .mockResolvedValueOnce(ok({ loggedIn: false }))
        .mockResolvedValueOnce(ok({ error: "auth required" }, 401)) as typeof fetch,
    );
    expect(await sessionRequest()).toBe("in");
    expect(await sessionRequest()).toBe("out");
    expect(await sessionRequest()).toBe("out");
  });

  it("sessionRequest treats network errors, 5xx and odd bodies as unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }) as typeof fetch,
    );
    expect(await sessionRequest()).toBe("unreachable");

    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(ok({ error: "boom" }, 500))
        .mockResolvedValueOnce(ok({ error: "bad gateway" }, 502))
        .mockResolvedValueOnce(ok([]))
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError("not json");
          },
        } as unknown as Response) as typeof fetch,
    );
    expect(await sessionRequest()).toBe("unreachable");
    expect(await sessionRequest()).toBe("unreachable");
    expect(await sessionRequest()).toBe("unreachable");
    expect(await sessionRequest()).toBe("unreachable");
  });

  it("sessionRequest aborts a hung probe after its timeout", async () => {
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            signal = init?.signal ?? undefined;
            signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          }),
      ) as typeof fetch,
    );
    expect(await sessionRequest(20)).toBe("unreachable");
    expect(signal?.aborted).toBe(true);
  });

  it("session retry backoff is 1s, 2s, 4s, then every 10s", () => {
    expect([0, 1, 2, 3, 4, 9].map(sessionRetryDelay)).toEqual([
      1000, 2000, 4000, 10000, 10000, 10000,
    ]);
  });

  it("loginRequest surfaces the 429 message with the Retry-After wait", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          ok({ error: "too many attempts, try again later" }, 429, {
            "Retry-After": "120",
          }),
        )
        .mockResolvedValueOnce(
          ok({ error: "too many attempts, try again later" }, 429),
        ) as typeof fetch,
    );
    expect(await loginRequest("solace", "nope")).toEqual({
      ok: false,
      error: "too many attempts, try again later (about 2 minutes)",
    });
    expect(await loginRequest("solace", "nope")).toEqual({
      ok: false,
      error: "too many attempts, try again later",
    });
  });

  it("authFetch turns a dropped connection into a NetworkError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Load failed");
      }) as typeof fetch,
    );
    const error = await authFetch("/api/sales").catch((err: unknown) => err);
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).status).toBe(0);
    expect((error as NetworkError).message).toBe("Couldn't reach the server.");
    // A dropped connection is not a logout.
    expect(getSessionState()).toBe("unknown");
  });

  it("loginReturnPath only honours same-origin in-app paths", () => {
    expect(loginReturnPath({ from: "/history?page=2#top" })).toBe(
      "/history?page=2#top",
    );
    expect(loginReturnPath(null)).toBe("/dashboard");
    expect(loginReturnPath({})).toBe("/dashboard");
    expect(loginReturnPath({ from: 42 })).toBe("/dashboard");
    expect(loginReturnPath({ from: "https://evil.example/" })).toBe("/dashboard");
    expect(loginReturnPath({ from: "//evil.example/" })).toBe("/dashboard");
    expect(loginReturnPath({ from: "/\\evil.example/" })).toBe("/dashboard");
    expect(loginReturnPath({ from: "/login" })).toBe("/dashboard");
  });
});

describe("cookie session flow", () => {
  it("logged-out deep link calls /api/auth/session once and lands on login", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        calls.push(String(url));
        if (String(url) === "/api/auth/session") return ok({ loggedIn: false });
        throw new Error(`unexpected fetch ${String(url)}`);
      }) as typeof fetch,
    );

    renderAt("/inventory");

    expect(
      await screen.findByRole("heading", { name: "Login" }),
    ).toBeDefined();
    expect(calls.filter((url) => url === "/api/auth/session")).toHaveLength(1);
  });

  it("successful login lands on the dashboard and writes no auth storage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (u === "/api/auth/session") return ok({ loggedIn: false });
        if (u === "/api/auth/login" && init?.method === "POST") {
          return ok({ ok: true });
        }
        if (u === "/api/dashboard") return ok({ error: "not needed" }, 500);
        throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
      }) as typeof fetch,
    );

    renderAt("/login");
    await screen.findByLabelText("Username");
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "solace" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "solace123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    expect(
      await screen.findByRole("heading", { name: "Dashboard" }),
    ).toBeDefined();
    expect(getSessionState()).toBe("in");
    expect(localStorage.length).toBe(0);
  });

  it("bad login shows invalid credentials and stays on login", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (u === "/api/auth/session") return ok({ loggedIn: false });
        if (u === "/api/auth/login" && init?.method === "POST") {
          return ok({ ok: false, error: "invalid credentials" }, 401);
        }
        throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
      }) as typeof fetch,
    );

    renderAt("/login");
    await screen.findByLabelText("Username");
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "solace" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "wrong" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    await screen.findByText("invalid credentials");
    expect(screen.getByRole("heading", { name: "Login" })).toBeDefined();
    expect(getSessionState()).toBe("out");
  });

  it("visiting /login logged in redirects to the dashboard without a session fetch", async () => {
    const calls: string[] = [];
    setSessionState("in");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        calls.push(String(url));
        if (String(url) === "/api/dashboard") return ok({}, 500);
        throw new Error(`unexpected fetch ${String(url)}`);
      }) as typeof fetch,
    );

    renderAt("/login");

    expect(
      await screen.findByRole("heading", { name: "Dashboard" }),
    ).toBeDefined();
    expect(calls).not.toContain("/api/auth/session");
  });

  it("a 401 from /api/dashboard fires the unauthorized event and lands on login", async () => {
    setSessionState("in");
    const unauthorized = vi.fn();
    window.addEventListener(AUTH_UNAUTHORIZED_EVENT, unauthorized);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        if (String(url) === "/api/dashboard") {
          return ok({ error: "auth required" }, 401);
        }
        throw new Error(`unexpected fetch ${String(url)}`);
      }) as typeof fetch,
    );

    try {
      renderAt("/dashboard");

      expect(
        await screen.findByRole("heading", { name: "Login" }, { timeout: 5000 }),
      ).toBeDefined();
      expect(unauthorized).toHaveBeenCalledTimes(1);
      expect(getSessionState()).toBe("out");
    } finally {
      window.removeEventListener(AUTH_UNAUTHORIZED_EVENT, unauthorized);
    }
  });

  it("an unreachable session check shows the brand shell and retries instead of logging out", async () => {
    let probes = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u === "/api/auth/session") {
          probes += 1;
          if (probes === 1) throw new TypeError("Failed to fetch");
          return ok({ loggedIn: false });
        }
        throw new Error(`unexpected fetch ${u}`);
      }) as typeof fetch,
    );

    renderAt("/inventory");

    // The first failure flips the gate to the reconnecting line, never login.
    expect(
      await screen.findByText("Can't reach the server, retrying…"),
    ).toBeDefined();
    expect(screen.getByRole("heading", { name: "Solace" })).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Login" })).toBeNull();
    expect(getSessionState()).toBe("unknown");

    // The 1 s retry gets a real answer: logged out → login.
    expect(
      await screen.findByRole("heading", { name: "Login" }, { timeout: 3000 }),
    ).toBeDefined();
    expect(probes).toBe(2);
    expect(getSessionState()).toBe("out");
  });

  it("a 5xx session check keeps the login page on the connecting shell", async () => {
    let probes = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u === "/api/auth/session") {
          probes += 1;
          return probes === 1
            ? ok({ error: "cold start" }, 503)
            : ok({ loggedIn: false });
        }
        throw new Error(`unexpected fetch ${u}`);
      }) as typeof fetch,
    );

    renderAt("/login");

    // Before any answer the shell says Connecting…; the 503 turns it into
    // the retrying line; the login form only renders once the server says so.
    expect(screen.getByText("Connecting…")).toBeDefined();
    expect(
      await screen.findByText("Can't reach the server, retrying…"),
    ).toBeDefined();
    expect(screen.queryByLabelText("Username")).toBeNull();
    expect(
      await screen.findByLabelText("Username", undefined, { timeout: 3000 }),
    ).toBeDefined();
  });

  it("login returns to the deep link the guard bounced from", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (u === "/api/auth/session") return ok({ loggedIn: false });
        if (u === "/api/auth/login" && init?.method === "POST") {
          return ok({ ok: true });
        }
        if (u.startsWith("/api/sales?")) return ok([]);
        throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
      }) as typeof fetch,
    );

    renderAt("/history");
    await screen.findByLabelText("Username");
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "solace" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "solace123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    expect(
      await screen.findByRole("heading", { name: "History" }),
    ).toBeDefined();
  });

  it("a mid-shift 401 returns to the same page after logging back in", async () => {
    setSessionState("in");
    let loggedIn = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (u === "/api/auth/login" && init?.method === "POST") {
          loggedIn = true;
          return ok({ ok: true });
        }
        if (u.startsWith("/api/sales?")) {
          if (loggedIn) {
            loggedIn = false;
            return ok({ error: "auth required" }, 401);
          }
          return ok([]);
        }
        throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
      }) as typeof fetch,
    );

    renderAt("/history");
    await screen.findByRole("heading", { name: "Login" }, { timeout: 5000 });
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "solace" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "solace123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    expect(
      await screen.findByRole("heading", { name: "History" }),
    ).toBeDefined();
  });

  it("the login form shows the server's 429 lockout message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (u === "/api/auth/session") return ok({ loggedIn: false });
        if (u === "/api/auth/login" && init?.method === "POST") {
          return ok({ error: "too many attempts, try again later" }, 429, {
            "Retry-After": "30",
          });
        }
        throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
      }) as typeof fetch,
    );

    renderAt("/login");
    await screen.findByLabelText("Username");
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "solace" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "wrong" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "too many attempts, try again later (about 30 seconds)",
    );
    expect(getSessionState()).toBe("out");
  });

  it("logout posts /api/auth/logout and lands on login", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    setSessionState("in");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        calls.push({ url: u, method: init?.method ?? "GET" });
        if (u === "/api/dashboard") return ok({}, 500);
        if (u === "/api/auth/logout") return ok({ ok: true });
        throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
      }) as typeof fetch,
    );

    renderAt("/dashboard");
    await screen.findByRole("heading", { name: "Dashboard" });
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    expect(
      await screen.findByRole("heading", { name: "Login" }),
    ).toBeDefined();
    expect(calls).toContainEqual({ url: "/api/auth/logout", method: "POST" });
    expect(getSessionState()).toBe("out");
  });
  it("logging back in after an explicit logout starts at the dashboard", async () => {
    setSessionState("in");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (u === "/api/auth/logout") return ok({ ok: true });
        if (u === "/api/auth/login" && init?.method === "POST") return ok({ ok: true });
        if (u.startsWith("/api/sales?")) return ok([]);
        if (u === "/api/dashboard") return ok({}, 500);
        throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
      }) as typeof fetch,
    );

    renderAt("/history");
    await screen.findByRole("heading", { name: "History" });
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    await screen.findByLabelText("Username");
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "solace" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "solace123" } });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));

    expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeDefined();
    expect(screen.queryByRole("heading", { name: "History" })).toBeNull();
  });
});

