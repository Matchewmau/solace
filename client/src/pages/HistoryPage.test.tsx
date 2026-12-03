import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { AuthProvider } from "../components/AuthProvider";
import { routes } from "../routes";
import { setSessionState } from "../lib/auth";
import type { Sale, SaleRow } from "../api/sales";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setSessionState("unknown");
});

function ok(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as Response;
}

function row(id: number, totalCents: number): SaleRow {
  return {
    id,
    daily_seq: id,
    total_cents: totalCents,
    payment: "cash",
    voided: 0,
    paid: 1,
    created_at: `2026-10-12 0${id % 10}:00:00`,
  };
}

function renderHistory(rows: SaleRow[], detail?: Sale) {
  globalThis.fetch = vi.fn(async (url: unknown) => {
    const u = String(url);
    if (detail && u === `/api/sales/${detail.id}`) return ok(detail);
    if (u.startsWith("/api/sales?")) return ok(rows);
    throw new Error(`unexpected fetch ${u}`);
  }) as typeof fetch;
  setSessionState("in");
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(routes, { initialEntries: ["/history"] });
  return render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
}

function firstRow(): string {
  const first = document.querySelector("tbody tr");
  return first?.textContent ?? "";
}

function bodyRowCount(): number {
  return document.querySelectorAll("tbody tr").length;
}

function datedRow(id: number, date: string): SaleRow {
  return {
    id,
    daily_seq: id,
    total_cents: id * 100,
    payment: "cash",
    voided: 0,
    paid: 1,
    created_at: `${date} 12:00:00`,
  };
}

/** 25 sales on consecutive days: 2026-10-01 … 2026-10-25. */
function datedFixture(): SaleRow[] {
  return Array.from({ length: 25 }, (_, i) =>
    datedRow(i + 1, `2026-10-${String(i + 1).padStart(2, "0")}`),
  );
}

describe("HistoryPage table", () => {
  it("history table sorts by total and has no action buttons", async () => {
    renderHistory([row(31, 5000), row(32, 9000)]);
    await screen.findByRole("table");
    fireEvent.click(screen.getByRole("button", { name: /Total/ }));
    expect(firstRow()).toContain("Sale #32");
    expect(screen.queryByRole("button", { name: /Mark sale/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Void sale/ })).toBeNull();
  });

  it("table is sortable by date and has no back link", async () => {
    renderHistory([row(31, 5000), row(32, 9000)]);
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Sale #31")).toBeDefined();
    // First click sorts descending (newest first): Sale #32 (02:00) leads.
    fireEvent.click(screen.getByRole("button", { name: /Date/ }));
    expect(firstRow()).toContain("Sale #32");
    // Second click flips to ascending: Sale #31 (01:00) leads.
    fireEvent.click(screen.getByRole("button", { name: /Date/ }));
    expect(firstRow()).toContain("Sale #31");
    // No back link: the global rail owns the way back to POS.
    expect(screen.queryByRole("link", { name: "Back to POS" })).toBeNull();
  });

  it("shows a readable summary of the filtered ledger", async () => {
    renderHistory([
      row(31, 5000),
      { ...row(32, 7000), paid: 0 },
    ]);
    await screen.findByRole("table");

    expect(screen.getByText("Sales")).toBeDefined();
    expect(screen.getByText("₱120")).toBeDefined();
    expect(screen.getByText("Paid / unpaid")).toBeDefined();
    expect(screen.getByText("1 / 1")).toBeDefined();
    expect(screen.getByText("Average sale")).toBeDefined();
    expect(screen.getByText("₱60")).toBeDefined();
  });

  it("opens the full receipt for a past sale", async () => {
    const detail: Sale = {
      id: 31,
      daily_seq: 31,
      total_cents: 5000,
      payment: "gcash",
      voided: 0,
      paid: 1,
      created_at: "2026-10-12 01:00:00",
      items: [
        {
          id: 1,
          menu_item_id: 5,
          menu_item_name: "Latte",
          qty: 1,
          unit_price_cents: 5000,
          variant: null,
        },
      ],
    };
    renderHistory([row(31, 5000)], detail);
    await screen.findByRole("table");

    fireEvent.click(screen.getByRole("button", { name: "Sale #31" }));
    const dialog = await screen.findByRole("dialog", { name: "Sale #31" });
    expect(await within(dialog).findByText("Latte × 1")).toBeDefined();
    expect(within(dialog).getByText("GCash")).toBeDefined();
    expect(within(dialog).getByText("Paid")).toBeDefined();
    // Single-line receipt: line total and receipt total are both ₱50.
    expect(within(dialog).getAllByText("₱50")).toHaveLength(2);
  });

  it("logged-out visits bounce to /login", async () => {
    setSessionState("unknown");
    // Only an explicit {loggedIn:false} (or a 401) means logged out.
    globalThis.fetch = vi.fn(async (url: unknown) =>
      String(url) === "/api/auth/session" ? ok({ loggedIn: false }) : ok([]),
    ) as typeof fetch;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const router = createMemoryRouter(routes, { initialEntries: ["/history"] });
    render(
      <QueryClientProvider client={client}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("heading", { name: "Login" });
  });
});

describe("HistoryPage filters and pagination", () => {
  it("shows 20 rows on page 1 and the last 5 on page 2", async () => {
    renderHistory(datedFixture());
    await screen.findByRole("table");
    expect(bodyRowCount()).toBe(20);
    expect(screen.getByText("Showing 1–20 of 25")).toBeDefined();
    expect(
      (screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(bodyRowCount()).toBe(5);
    expect(screen.getByText("Showing 21–25 of 25")).toBeDefined();
    expect(
      (screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(bodyRowCount()).toBe(20);
    expect(screen.getByText("Showing 1–20 of 25")).toBeDefined();
  });

  it("narrows rows inclusively on the From date", async () => {
    renderHistory(datedFixture());
    await screen.findByRole("table");
    fireEvent.change(screen.getByLabelText("From date"), {
      target: { value: "2026-10-21" },
    });
    expect(bodyRowCount()).toBe(5);
    expect(screen.getByText("Showing 1–5 of 5")).toBeDefined();
    // Newest first: the latest matching sale (Oct 25) leads.
    expect(firstRow()).toContain("Sale #25");
  });

  it("resets to page 1 when the filter changes", async () => {
    renderHistory(datedFixture());
    await screen.findByRole("table");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(bodyRowCount()).toBe(5);

    fireEvent.change(screen.getByLabelText("From date"), {
      target: { value: "2026-10-02" },
    });
    // 24 rows remain, so page 2 would still exist — resetting to page 1 is what
    // makes the first 20 rows show.
    expect(bodyRowCount()).toBe(20);
    expect(screen.getByText("Showing 1–20 of 24")).toBeDefined();
  });

  it("Clear dates restores the unfiltered ledger", async () => {
    renderHistory(datedFixture());
    await screen.findByRole("table");
    fireEvent.change(screen.getByLabelText("From date"), {
      target: { value: "2026-10-21" },
    });
    fireEvent.change(screen.getByLabelText("To date"), {
      target: { value: "2026-10-22" },
    });
    expect(bodyRowCount()).toBe(2);
    expect(screen.getByText("Showing 1–2 of 2")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Clear dates" }));
    expect(bodyRowCount()).toBe(20);
    expect(screen.getByText("Showing 1–20 of 25")).toBeDefined();
    expect((screen.getByLabelText("From date") as HTMLInputElement).value).toBe(
      "",
    );
    expect((screen.getByLabelText("To date") as HTMLInputElement).value).toBe("");
  });
});

describe("HistoryPage ordering and payment method", () => {
  it("defaults to newest first and pages the newest sales", async () => {
    renderHistory(datedFixture());
    await screen.findByRole("table");
    expect(firstRow()).toContain("Sale #25");
    expect(screen.getByText("Showing 1–20 of 25")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(firstRow()).toContain("Sale #5");
  });

  it("sorts the whole filtered ledger before slicing", async () => {
    // The ₱999999 outlier sits on Sale #21 — page 2 under the old
    // id-ascending order — so only sorting the whole ledger can lead page 1;
    // sorting just the visible page (or not at all) shows Sale #1/#20/#25.
    const rows = Array.from({ length: 25 }, (_, i) => ({
      ...datedRow(i + 1, `2026-10-${String(i + 1).padStart(2, "0")}`),
      total_cents: i === 20 ? 999999 : 100,
    }));
    renderHistory(rows);
    await screen.findByRole("table");
    fireEvent.click(screen.getByRole("button", { name: "Total" }));
    expect(firstRow()).toContain("Sale #21");
    expect(screen.getByText("Showing 1–20 of 25")).toBeDefined();
  });

  it("switches payment methods and excludes voided rows from counts and totals", async () => {
    const rows = [
      row(1, 5000),
      { ...row(2, 7000), payment: "gcash" as const },
      { ...row(3, 9000), voided: 1 },
    ];
    renderHistory(rows);
    await screen.findByRole("table");

    expect(screen.getByRole("button", { name: /^All/ }).textContent).toContain("2 sales");
    fireEvent.click(screen.getByRole("button", { name: /^Cash/ }));
    expect(screen.getByRole("button", { name: /^Cash/ }).getAttribute("aria-pressed")).toBe("true");
    expect(bodyRowCount()).toBe(2);
    expect(screen.getByText("1 sale")).toBeDefined();
    // Totals exclude the voided ₱90 row: Revenue stays ₱50 (₱140 would mean
    // the voided row was counted). Scope to the Revenue chip, since the table
    // shows the ₱50 cash row too (Ruling R3).
    expect(
      within(screen.getByText("Revenue").closest("div")!).getByText("₱50"),
    ).toBeDefined();
    expect(screen.queryByText("₱140")).toBeNull();
    expect(screen.getByRole("button", { name: /^Cash/ }).textContent).toContain(
      "₱50",
    );
    expect(screen.getByRole("button", { name: /^All/ }).textContent).toContain(
      "₱120",
    );
    expect(screen.getByText("Voided")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /^GCash/ }));
    expect(bodyRowCount()).toBe(1);
    expect(firstRow()).toContain("Sale #2");
  });

  it("shows an in-table empty message when the selected method has no rows", async () => {
    renderHistory([row(1, 5000)]);
    await screen.findByRole("table");
    fireEvent.click(screen.getByRole("button", { name: /^GCash/ }));
    expect(screen.getByText("No gcash sales in this date range.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  });

  it("does not make Status sortable", async () => {
    renderHistory([row(1, 5000)]);
    await screen.findByRole("table");
    expect(screen.queryByRole("button", { name: "Status" })).toBeNull();
  });
});

describe("HistoryPage server paging", () => {
  /** `count` rows with descending ids starting at `topId`, newest first. */
  function page(topId: number, count: number): SaleRow[] {
    return Array.from({ length: count }, (_, i) => {
      const id = topId - i;
      return datedRow(id, `2026-0${1 + (id % 9)}-1${id % 10}`);
    });
  }

  function renderPaged(pages: Map<string, SaleRow[]>, requested: URL[]) {
    globalThis.fetch = vi.fn(async (url: unknown) => {
      const u = String(url);
      if (u.startsWith("/api/sales?")) {
        const parsed = new URL(u, "http://localhost");
        requested.push(parsed);
        return ok(pages.get(parsed.searchParams.get("before_id") ?? "first") ?? []);
      }
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;
    setSessionState("in");
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const router = createMemoryRouter(routes, { initialEntries: ["/history"] });
    return render(
      <QueryClientProvider client={client}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
  }

  it("requests one bounded page and hides Load older when it was not full", async () => {
    const requested: URL[] = [];
    renderPaged(new Map([["first", page(30, 25)]]), requested);
    await screen.findByRole("table");
    expect(requested).toHaveLength(1);
    expect(requested[0].searchParams.get("limit")).toBe("200");
    expect(requested[0].searchParams.has("before_id")).toBe(false);
    expect(requested[0].searchParams.get("until")).toMatch(/ 00:00:00$/);
    expect(screen.queryByRole("button", { name: "Load older sales" })).toBeNull();
  });

  it("a full page offers Load older sales, which continues below the oldest id", async () => {
    const requested: URL[] = [];
    // Page 1: ids 1000..801 (200 rows, full). Page 2: ids 800..791.
    renderPaged(
      new Map([
        ["first", page(1000, 200)],
        ["801", page(800, 10)],
      ]),
      requested,
    );
    await screen.findByRole("table");
    expect(screen.getByText("Showing 1–20 of 200")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Load older sales" }));

    await screen.findByText("Showing 1–20 of 210");
    expect(requested).toHaveLength(2);
    expect(requested[1].searchParams.get("before_id")).toBe("801");
    expect(requested[1].searchParams.get("limit")).toBe("200");
    // The second page came back short: nothing older to load.
    expect(screen.queryByRole("button", { name: "Load older sales" })).toBeNull();
  });
});
