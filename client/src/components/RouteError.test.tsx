import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { NotFoundPage, RouteError } from "./RouteError";
import { AppErrorBoundary } from "./AppErrorBoundary";
import { isChunkLoadError, reloadOnceForChunkError } from "../lib/chunkReload";

const reload = vi.fn();

beforeEach(() => {
  window.sessionStorage.clear();
  reload.mockReset();
  vi.stubGlobal("location", { ...window.location, reload });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Thrower({ error }: { error: unknown }): never {
  throw error;
}

function renderError(error: unknown, variant?: "page" | "screen") {
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: <Thrower error={error} />,
        errorElement: <RouteError variant={variant} />,
      },
    ],
    { initialEntries: ["/"] },
  );
  return render(<RouterProvider router={router} />);
}

const STALE_CHUNK = new TypeError(
  "Failed to fetch dynamically imported module: https://x/assets/DashboardPage-COZXrmhK.js",
);

describe("isChunkLoadError", () => {
  it.each([
    STALE_CHUNK,
    new TypeError("error loading dynamically imported module: /assets/a.js"),
    new TypeError("Importing a module script failed."),
    new Error("Unable to preload CSS for /assets/a.css"),
    Object.assign(new Error("x"), { name: "ChunkLoadError" }),
  ])("recognises %s", (error) => {
    expect(isChunkLoadError(error)).toBe(true);
  });

  it("ignores ordinary errors", () => {
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe("reloadOnceForChunkError", () => {
  it("reloads once, then refuses inside the guard window", () => {
    expect(reloadOnceForChunkError(1_000_000)).toBe(true);
    expect(reloadOnceForChunkError(1_005_000)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    // After the window passes a later deploy can reload again.
    expect(reloadOnceForChunkError(1_100_000)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});

describe("RouteError", () => {
  it("reloads automatically on a stale chunk", async () => {
    renderError(STALE_CHUNK);
    expect(await screen.findByRole("heading", { name: "Updating Solace" })).toBeDefined();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("offers a manual reload when the automatic one already happened", async () => {
    window.sessionStorage.setItem("solace:chunk-reload-at", String(Date.now()));
    renderError(STALE_CHUNK);
    expect(await screen.findByRole("heading", { name: "Solace was updated" })).toBeDefined();
    expect(reload).not.toHaveBeenCalled();
    screen.getByRole("button", { name: "Reload" }).click();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Go to dashboard" })).toBeDefined();
  });

  it("NotFoundPage says the page is missing and links home", () => {
    const router = createMemoryRouter(
      [{ path: "*", element: <NotFoundPage /> }],
      { initialEntries: ["/finanse"] },
    );
    render(<RouterProvider router={router} />);
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeDefined();
    expect(
      screen.getByRole("link", { name: "Go to dashboard" }).getAttribute("href"),
    ).toBe("/dashboard");
  });

  it("shows a branded page for other errors without reloading", async () => {
    renderError(new Error("boom"), "screen");
    expect(await screen.findByRole("heading", { name: "Something went wrong" })).toBeDefined();
    expect(screen.getByText("boom")).toBeDefined();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("AppErrorBoundary", () => {
  it("shows the logo card instead of a blank page when something above the router crashes", () => {
    render(
      <AppErrorBoundary>
        <Thrower error={new Error("provider blew up")} />
      </AppErrorBoundary>,
    );
    expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeDefined();
    expect(screen.getByText("provider blew up")).toBeDefined();
    expect(
      screen.getByRole("link", { name: "Go to dashboard" }).getAttribute("href"),
    ).toBe("/dashboard");
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads once on a stale chunk above the router", () => {
    render(
      <AppErrorBoundary>
        <Thrower error={STALE_CHUNK} />
      </AppErrorBoundary>,
    );
    expect(screen.getByRole("heading", { name: "Updating Solace" })).toBeDefined();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("renders children untouched when nothing fails", () => {
    render(
      <AppErrorBoundary>
        <p>all good</p>
      </AppErrorBoundary>,
    );
    expect(screen.getByText("all good")).toBeDefined();
  });
});
