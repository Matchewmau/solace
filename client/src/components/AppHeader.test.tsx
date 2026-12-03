import { manilaToday } from "../lib/dates";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./AuthProvider";
import { AuthedLayout } from "./AppHeader";
import { getSessionState, setSessionState } from "../lib/auth";

beforeEach(() => {
  setSessionState("in");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown) => {
      if (String(url) === "/api/due-alerts") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            date: manilaToday(),
            alerts: [],
          }),
        } as Response;
      }
      if (String(url) === "/api/auth/logout") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true }),
        } as Response;
      }
      throw new Error(`unexpected fetch ${String(url)}`);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setSessionState("unknown");
});

function renderAt(path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<p>Login</p>} />
            <Route element={<AuthedLayout />}>
              <Route path="*" element={<p>Page</p>} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Desktop rail scope — the phone nav repeats some link names. */
function rail() {
  return within(screen.getByRole("navigation", { name: "Pages" }));
}

/** Phone bottom nav scope. */
function phoneNav() {
  return within(screen.getByRole("navigation", { name: "Primary" }));
}

const tabs = [
  "Dashboard",
  "POS",
  "Guide",
  "Menu",
  "Finance",
  "Today",
  "History",
  "Inventory",
] as const;

const routes: Record<(typeof tabs)[number], string> = {
  Dashboard: "/dashboard",
  POS: "/pos",
  Guide: "/guide",
  Menu: "/menu",
  Finance: "/finance",
  Today: "/today",
  History: "/history",
  Inventory: "/inventory",
};

describe("SideNav shell", () => {
  it("renders all eight tabs in the rail with POS active and no top bar", () => {
    renderAt("/pos");
    for (const name of tabs) {
      expect(rail().getByRole("link", { name }).getAttribute("href")).toBe(
        routes[name],
      );
    }
    const logo = rail().getByRole("img", { name: "Solace Cafe" });
    expect(logo.getAttribute("src")).toBe("/solace-logo.png");
    expect(
      rail().getByRole("link", { name: "POS" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.queryByLabelText("Back to dashboard")).toBeNull();
    expect(screen.queryByText("Solace · Staff")).toBeNull();
  });

  it("keeps the rail pinned to the viewport with an icon on every item", () => {
    renderAt("/pos");
    const pages = screen.getByRole("navigation", { name: "Pages" });
    // The rail is fixed, not sticky: it must never scroll with the page
    // content at tablet or desktop widths.
    expect(pages.className).toContain("fixed");
    expect(pages.className).not.toContain("sticky");
    expect(pages.className).toContain("top-0");
    expect(pages.className).toContain("left-0");
    expect(pages.className).toContain("h-screen");
    // Compact 80px icon rail on tablets, full 240px rail on desktops;
    // nothing scrolls inside: every tab shows at once.
    expect(pages.className).toContain("w-20");
    expect(pages.className).toContain("lg:w-60");
    // Fixed removes the rail from flow, so the page column must reserve
    // the same width beside it.
    const content = pages.nextElementSibling as HTMLElement;
    expect(content.className).toContain("md:pl-20");
    expect(content.className).toContain("lg:pl-60");
    const dashboard = rail().getByRole("link", { name: "Dashboard" });
    expect(dashboard.className).toContain("min-h-11");
    expect(dashboard.className).toContain("lg:text-[15px]");
    expect(dashboard.className).toContain("focus-paper");
    const list = dashboard.parentElement;
    expect(list?.className).not.toContain("overflow");
    for (const name of tabs) {
      const link = rail().getByRole("link", { name });
      // Icon over label on tablets, icon beside label on desktops.
      expect(link.className).toContain("lg:flex-row");
      expect(link.className).toContain("max-lg:flex-col");
      const icon = link.querySelector("svg");
      expect(icon).not.toBeNull();
      expect(icon?.getAttribute("aria-hidden")).toBe("true");
    }
    expect(
      rail().getByRole("button", { name: "Log out" }).querySelector("svg"),
    ).not.toBeNull();
  });

  it("ships the rail logo asset", () => {
    const assets = import.meta.glob("../../public/solace-logo.png");
    expect(Object.keys(assets)).toHaveLength(1);
  });

  it("hides the phone nav below md and shows the rail from md up", () => {
    renderAt("/pos");
    expect(
      screen.getByRole("navigation", { name: "Primary" }).className,
    ).toContain("md:hidden");
    const pages = screen.getByRole("navigation", { name: "Pages" }).className;
    expect(pages).toContain("hidden");
    expect(pages).toContain("md:flex");
  });

  it.each([
    ["/dashboard", "Dashboard"],
    ["/pos", "POS"],
    ["/guide", "Guide"],
    ["/menu", "Menu"],
    ["/finance", "Finance"],
    ["/today", "Today"],
    ["/history", "History"],
    ["/inventory", "Inventory"],
  ] as const)("%s marks only %s current in the rail", (path, name) => {
    renderAt(path);
    const active = rail().getByRole("link", { name });
    expect(active.getAttribute("aria-current")).toBe("page");
    expect(active.className).toContain("bg-accent");
    expect(active.className).toContain("rounded-box");
    for (const other of tabs) {
      if (other === name) continue;
      expect(
        rail().getByRole("link", { name: other }).getAttribute("aria-current"),
      ).toBeNull();
      expect(
        rail().getByRole("link", { name: other }).className,
      ).not.toContain("bg-accent");
    }
  });

  it("marks Finance current on /finance/history deep links", () => {
    renderAt("/finance/history?loan=1");
    expect(
      rail().getByRole("link", { name: "Finance" }).getAttribute("aria-current"),
    ).toBe("page");
  });

  it("marks Inventory current on /inventory/history deep links", () => {
    renderAt("/inventory/history");
    expect(
      rail()
        .getByRole("link", { name: "Inventory" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("marks no rail tab current off the tabbed routes", () => {
    renderAt("/showcase");
    for (const name of tabs)
      expect(
        rail().getByRole("link", { name }).getAttribute("aria-current"),
      ).toBeNull();
  });

  it("renders no nav on /login", () => {
    renderAt("/login");
    expect(screen.getByText("Login")).toBeDefined();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("link", { name: "POS" })).toBeNull();
  });

  it("logout in the rail clears the session and lands on login", async () => {
    renderAt("/pos");
    fireEvent.click(rail().getByRole("button", { name: "Log out" }));
    expect(await screen.findByText("Login")).toBeDefined();
    expect(getSessionState()).toBe("out");
  });
});

describe("BottomNav", () => {
  it("shows the five phone targets with POS active and a More trigger", () => {
    renderAt("/pos");
    expect(
      phoneNav().getByRole("link", { name: "POS" }).getAttribute("href"),
    ).toBe("/pos");
    expect(
      phoneNav().getByRole("link", { name: "Today" }).getAttribute("href"),
    ).toBe("/today");
    expect(
      phoneNav().getByRole("link", { name: "Money" }).getAttribute("href"),
    ).toBe("/finance");
    expect(
      phoneNav().getByRole("link", { name: "Dashboard" }).getAttribute("href"),
    ).toBe("/dashboard");
    expect(phoneNav().getByRole("button", { name: "More" })).toBeDefined();
    expect(
      screen.getByRole("navigation", { name: "Primary" }).className,
    ).toContain("h-[var(--bottom-nav-height)]");
    expect(
      phoneNav().getByRole("link", { name: "POS" }).className,
    ).toContain("after:bg-accent");
    expect(
      phoneNav().getByRole("link", { name: "POS" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(
      phoneNav()
        .getByRole("link", { name: "Today" })
        .getAttribute("aria-current"),
    ).toBeNull();
  });

  it("marks Dashboard current on the dashboard route", () => {
    renderAt("/dashboard");
    expect(
      phoneNav()
        .getByRole("link", { name: "Dashboard" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it.each(["/guide", "/menu", "/history", "/inventory"])(
    "marks More current on %s",
    (path) => {
      renderAt(path);
      expect(
        phoneNav().getByRole("button", { name: "More" }).className,
      ).toContain("text-accent");
    },
  );

  it("marks Money current on finance drill-in routes", () => {
    renderAt("/finance/loans");
    expect(
      phoneNav()
        .getByRole("link", { name: "Money" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("renders no duplicate Log out while the More sheet is closed", () => {
    renderAt("/pos");
    expect(screen.queryByRole("dialog", { name: "More pages" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Log out" })).toHaveLength(1);
  });

  it("opens the More sheet listing the overflow pages and Log out", () => {
    renderAt("/pos");
    fireEvent.click(phoneNav().getByRole("button", { name: "More" }));
    const sheet = screen.getByRole("dialog", { name: "More pages" });
    for (const name of [
      "Guide",
      "Menu",
      "History",
      "Inventory",
    ] as const) {
      expect(within(sheet).getByRole("link", { name }).getAttribute("href")).toBe(
        routes[name],
      );
    }
    expect(within(sheet).queryByRole("link", { name: "Dashboard" })).toBeNull();
    expect(within(sheet).getByRole("button", { name: "Log out" })).toBeDefined();
  });

  it("marks the active row inside the More sheet", () => {
    renderAt("/guide");
    fireEvent.click(phoneNav().getByRole("button", { name: "More" }));
    const sheet = screen.getByRole("dialog", { name: "More pages" });
    const guide = within(sheet).getByRole("link", { name: "Guide" });
    expect(guide.getAttribute("aria-current")).toBe("page");
    expect(guide.className).toContain("text-accent");
  });

  it("logs out from the More sheet and lands on login", async () => {
    renderAt("/pos");
    fireEvent.click(phoneNav().getByRole("button", { name: "More" }));
    const sheet = screen.getByRole("dialog", { name: "More pages" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Log out" }));
    expect(await screen.findByText("Login")).toBeDefined();
    expect(getSessionState()).toBe("out");
  });
});
