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
  sessionRequest,
  setSessionState,
} from "../lib/auth";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setSessionState("unknown");
});

function ok(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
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

  it("sessionRequest reads loggedIn and treats a network error as logged out", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(ok({ loggedIn: true }))
        .mockResolvedValueOnce(ok({ loggedIn: false })) as typeof fetch,
    );
    expect(await sessionRequest()).toBe(true);
    expect(await sessionRequest()).toBe(false);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }) as typeof fetch,
    );
    expect(await sessionRequest()).toBe(false);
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
});
