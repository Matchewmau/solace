import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import FinancePage, { monthLabel, shiftMonth } from "./FinancePage";
import { setSessionState } from "../lib/auth";
import type { Dashboard } from "../api/dashboard";
import type { FinanceMonth } from "../api/financeMonth";

// Manila business day under test: Friday 4 December 2026.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-04T06:00:00Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setSessionState("unknown");
});

/** December so far: 550 collected, 240 out, net 310; Nov 1-4 for compare. */
function monthFixture(overrides: Partial<FinanceMonth> = {}): FinanceMonth {
  const days = Array.from({ length: 31 }, (_, i) => ({
    date: `2026-12-${String(i + 1).padStart(2, "0")}`,
    in_cents: 0,
    out_cents: 0,
  }));
  days[0] = { date: "2026-12-01", in_cents: 30000, out_cents: 8000 };
  days[3] = { date: "2026-12-04", in_cents: 25000, out_cents: 16000 };
  return {
    month: "2026-12",
    date: "2026-12-04",
    running: true,
    elapsed_days: 4,
    first_month: "2026-10",
    money_in: {
      cash_cents: 35000,
      gcash_cents: 20000,
      total_cents: 55000,
      count: 5,
      uncollected_cents: 15000,
      uncollected_count: 1,
    },
    money_out: {
      total_cents: 24000,
      by_kind: {
        expenses_cents: 11000,
        bills_cents: 8000,
        payables_cents: 0,
        loans_cents: 0,
        salaries_cents: 5000,
      },
    },
    net_cents: 31000,
    compare: {
      month: "2026-11",
      through: "2026-11-04",
      money_in_cents: 50000,
      money_out_cents: 30000,
      net_cents: 20000,
    },
    expenses_by_category: [
      { category: "Ingredients", count: 1, total_cents: 6000 },
      { category: "Gas", count: 2, total_cents: 5000 },
    ],
    by_day: days,
    uncollected: [
      { id: 20, created_at: "2026-10-16 20:46:00", total_cents: 36000, payment: "cash", daily_seq: 4 },
    ],
    missing_paid_date: [
      { kind: "payable", id: 1, label: "White board", amount_cents: 35000, due_date: "2026-10-15" },
    ],
    ytd_sales_cents: 130000,
    ...overrides,
  };
}

const dashboard = {
  date: "2026-12-04",
  month: "2026-12",
  unpaid_bills_cents: 9000,
  unpaid_bills_count: 2,
  expenses_month_cents: 11000,
  expenses_month_count: 3,
  unpaid_payables_cents: 4200,
  unpaid_payables_count: 1,
  overdue_payables_count: 1,
  outstanding_loans_cents: 0,
  outstanding_loans_count: 0,
  salaries_month_cents: 5000,
  salaries_month_count: 1,
  upcoming_dues: [
    { kind: "payable", label: "Bean roaster", amount_cents: 4200, due: "2026-12-03", overdue: true, days_until: -1 },
    { kind: "bill", label: "Meralco", amount_cents: 6800, due: "2026-12-07", overdue: false, days_until: 3 },
  ],
} as unknown as Dashboard;

type Call = { url: string; method: string; body?: unknown };

function stub(month: FinanceMonth | ((url: string) => FinanceMonth) = monthFixture()) {
  const calls: Call[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    let body: unknown;
    if (url.startsWith("/api/finance/month")) body = typeof month === "function" ? month(url) : month;
    else if (url.startsWith("/api/dashboard")) body = dashboard;
    else body = { id: 20 };
    return { ok: true, status: 200, json: async () => body };
  }) as unknown as typeof fetch;
  return calls;
}

function renderFinance(path = "/finance") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={client}>
        <FinancePage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("month helpers", () => {
  it("labels and steps months across year ends", () => {
    expect(monthLabel("2026-12")).toBe("December 2026");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });
});

describe("FinancePage month statement", () => {
  it("reads collected money in, money out by kind, and net", async () => {
    stub();
    renderFinance();
    const statement = await screen.findByRole("region", { name: "Month statement" });
    expect(within(statement).getByText("1–4 December so far")).toBeTruthy();
    expect(within(statement).getByText("₱550")).toBeTruthy();
    expect(within(statement).getByText("₱350")).toBeTruthy();
    expect(within(statement).getByText("₱200")).toBeTruthy();
    expect(within(statement).getByText("−₱240")).toBeTruthy();
    // Only kinds with money show; payables and loans are zero.
    expect(within(statement).getByRole("link", { name: "Expenses" })).toBeTruthy();
    expect(within(statement).queryByRole("link", { name: "Payables" })).toBeNull();
    expect(within(statement).getByTestId("statement-net").textContent).toBe("₱310");
    expect(within(statement).getByTestId("statement-net").className).toContain("text-ok");
  });

  it("shows uncollected orders apart from money in", async () => {
    stub();
    renderFinance();
    const statement = await screen.findByRole("region", { name: "Month statement" });
    expect(within(statement).getByText("Not collected (1)")).toBeTruthy();
    expect(within(statement).getByText("₱150")).toBeTruthy();
  });

  it("paints a negative net red with a real minus sign", async () => {
    stub(monthFixture({ net_cents: -11420 * 100 }));
    renderFinance();
    const net = await screen.findByTestId("statement-net");
    expect(net.textContent).toBe("−₱11420");
    expect(net.className).toContain("text-danger");
  });
});

describe("FinancePage comparison and figures", () => {
  it("compares with the same days of last month", async () => {
    stub();
    renderFinance();
    const compare = await screen.findByRole("region", { name: "Against last month" });
    expect(within(compare).getByText("Same days of November, 1–4")).toBeTruthy();
    // In up 50 (10%), out down 60 (20%) is good, net up 110 (55%).
    expect(within(compare).getByText(/Up ₱50 \(10%\)/)).toBeTruthy();
    const out = within(compare).getByText(/Down ₱60 \(20%\)/);
    expect(out.className).toContain("text-ok");
    expect(within(compare).getByText(/Up ₱110 \(55%\)/)).toBeTruthy();
  });

  it("works out daily average, average sale, margin and the cash split", async () => {
    stub();
    renderFinance();
    const figures = await screen.findByRole("region", { name: "Key figures" });
    expect(within(figures).getByText("₱137.50")).toBeTruthy(); // 550 / 4 days
    expect(within(figures).getByText("₱110")).toBeTruthy(); // 550 / 5 sales
    expect(within(figures).getByText("56%")).toBeTruthy(); // 310 / 550
    expect(within(figures).getByText("64% cash, 36% GCash")).toBeTruthy();
    expect(within(figures).getByText("₱1300")).toBeTruthy();
  });
});

describe("FinancePage month picker", () => {
  it("loads the previous month and offers a way back", async () => {
    const calls = stub((url) =>
      url.includes("month=2026-11")
        ? monthFixture({ month: "2026-11", running: false, elapsed_days: 30 })
        : monthFixture(),
    );
    renderFinance();
    await screen.findByRole("region", { name: "Month statement" });
    expect((screen.getByRole("button", { name: /Next month/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Previous month, November 2026" }));
    expect(await screen.findByText("Whole of November")).toBeTruthy();
    expect(calls.some((c) => c.url === "/api/finance/month?month=2026-11")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "This month" }));
    expect(await screen.findByText("1–4 December so far")).toBeTruthy();
  });

  it("stops at the earliest month with data", async () => {
    stub(monthFixture({ month: "2026-10", running: false, elapsed_days: 31 }));
    renderFinance("/finance?month=2026-10");
    await screen.findByRole("region", { name: "Month statement" });
    expect((screen.getByRole("button", { name: /Previous month/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("FinancePage needs fixing", () => {
  it("marks a forgotten order collected after confirming", async () => {
    const calls = stub();
    renderFinance();
    const panel = await screen.findByRole("region", { name: "Needs fixing" });
    expect(within(panel).getByText(/1 order never marked paid, ₱360/)).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Mark order #4 from 16 Oct collected" }));
    expect(await screen.findByText(/Counts ₱360 as money in on 16 Oct/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mark collected" }));
    await vi.waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")).toEqual({
        url: "/api/sales/20",
        method: "PATCH",
        body: { paid: 1, paid_on: "2026-10-16" },
      }),
    );
  });

  it("voids a forgotten order after confirming", async () => {
    const calls = stub();
    renderFinance();
    const panel = await screen.findByRole("region", { name: "Needs fixing" });
    fireEvent.click(within(panel).getByRole("button", { name: "Void order #4 from 16 Oct" }));
    fireEvent.click(await screen.findByRole("button", { name: "Void order" }));
    await vi.waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ voided: 1 }),
    );
  });

  it("lists paid items with no payment date and links to the ledger", async () => {
    stub();
    renderFinance();
    const panel = await screen.findByRole("region", { name: "Needs fixing" });
    expect(within(panel).getByText("White board, ₱350")).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "Set date" }).getAttribute("href")).toBe(
      "/finance/payables",
    );
  });

  it("stays hidden when nothing needs fixing", async () => {
    stub(monthFixture({ uncollected: [], missing_paid_date: [] }));
    renderFinance();
    await screen.findByRole("region", { name: "Month statement" });
    expect(screen.queryByRole("region", { name: "Needs fixing" })).toBeNull();
  });
});

describe("FinancePage breakdowns, dues and ledgers", () => {
  it("ranks expense categories and lists what is coming due", async () => {
    stub();
    renderFinance();
    const categories = await screen.findByRole("region", { name: "Expenses by category" });
    const labels = within(categories)
      .getAllByText(/Ingredients|Gas/)
      .map((node) => node.textContent);
    expect(labels).toEqual(["Ingredients", "Gas"]);
    const dues = screen.getByRole("region", { name: "Coming due" });
    expect(await within(dues).findByText("Bean roaster")).toBeTruthy();
    expect(within(dues).getByText("Overdue")).toBeTruthy();
  });

  it("links every ledger with today's balances", async () => {
    stub();
    renderFinance();
    const ledgers = await screen.findByRole("region", { name: "Ledgers" });
    const bills = within(ledgers).getByRole("link", { name: /Bills/ });
    expect(bills.getAttribute("href")).toBe("/finance/bills");
    expect(within(bills).getByText("₱90")).toBeTruthy();
    expect(within(ledgers).getByText("1 overdue")).toBeTruthy();
  });

  it("shows a retry when the month fails to load", async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: "boom" }),
    })) as unknown as typeof fetch;
    renderFinance();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});
