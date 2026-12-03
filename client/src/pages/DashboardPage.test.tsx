import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import DashboardPage from "./DashboardPage";
import type { Dashboard } from "../api/dashboard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Calendar week Mon 12 → Sun 18; totals climb 1000…7000. */
const WEEK_SALES = Array.from({ length: 7 }, (_, index) => ({
  date: `2026-10-${String(index + 12).padStart(2, "0")}`,
  total_cents: (index + 1) * 1000,
}));

/** Every day in October; only four selling days, summing to 40000. */
const MONTH_DAILY_TOTALS: Record<string, number> = {
  "2026-10-01": 8000,
  "2026-10-05": 6000,
  "2026-10-14": 10000,
  "2026-10-31": 16000,
};
const MONTH_SALES = Array.from({ length: 31 }, (_, index) => {
  const date = `2026-10-${String(index + 1).padStart(2, "0")}`;
  return { date, total_cents: MONTH_DAILY_TOTALS[date] ?? 0 };
});

// Month net math: 40000 − 11000 = 29000. Average/day = 40000 ÷ 4 selling days.
const dashboard: Dashboard = {
  date: "2026-10-14",
  month: "2026-10",
  income_day: { cash_cents: 10000, gcash_cents: 3800, total_cents: 13800, count: 2 },
  income_week: {
    cash_cents: 20000,
    gcash_cents: 5000,
    total_cents: 25000,
    count: 4,
  },
  income_month: {
    cash_cents: 30000,
    gcash_cents: 10000,
    total_cents: 40000,
    count: 5,
  },
  expenses_month_cents: 5000,
  money_out_month_cents: 11000,
  money_out_month_by_kind: {
    bills_cents: 4000,
    expenses_cents: 5000,
    payables_cents: 1000,
    loans_cents: 0,
    salaries_cents: 1000,
  },
  salaries_month_cents: 1000,
  salaries_month_count: 1,
  sales_by_day_week: WEEK_SALES,
  sales_by_day_month: MONTH_SALES,
  net_month_cents: 29000,
  unpaid_bills_cents: 300000,
  unpaid_bills_count: 2,
  unpaid_payables_cents: 100000,
  unpaid_payables_count: 3,
  overdue_payables_count: 1,
  expenses_month_count: 2,
  outstanding_loans_cents: 90000,
  outstanding_loans_count: 1,
  upcoming_dues: [
    {
      kind: "payable",
      label: "Rice supplier",
      amount_cents: 40000,
      due: "2026-10-10",
      overdue: true,
      days_until: -4,
    },
    {
      kind: "payable",
      label: "Milk supplier",
      amount_cents: 1000,
      due: "2026-10-14",
      overdue: false,
      days_until: 0,
    },
    {
      kind: "loan",
      label: "BDO",
      amount_cents: 10000,
      due: "2026-10-15",
      overdue: false,
      days_until: 1,
    },
    {
      kind: "bill",
      label: "Meralco",
      amount_cents: 250000,
      due: "2026-10-20",
      overdue: false,
      days_until: 6,
    },
  ],
  loans: [{ id: 1, lender: "BDO", balance_cents: 90000 }],
  // Deliberately unsorted: the page must rank best sellers by qty.
  best_sellers_week: [
    { menu_item_id: 2, name: "Halo-halo", qty: 4, revenue_cents: 8000 },
    { menu_item_id: 1, name: "Adobo", qty: 2, revenue_cents: 2000 },
  ],
  best_sellers_month: [
    { menu_item_id: 2, name: "Halo-halo", qty: 8, revenue_cents: 16000 },
    { menu_item_id: 1, name: "Adobo", qty: 10, revenue_cents: 10000 },
  ],
};

function stubDashboard(payload: Dashboard = dashboard) {
  globalThis.fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => payload,
  })) as unknown as typeof fetch;
}

function renderDashboard() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}


/** Fixture with the comparison, open-order, and low-stock fields. */
const full: Dashboard = {
  ...dashboard,
  // 13800 today vs 12000 last Wednesday = +15%.
  sales_compare: {
    yesterday_cents: 9000,
    same_day_last_week_cents: 12000,
    prev_month_to_date_cents: 50000,
  },
  open_orders_today: { count: 2, total_cents: 2800 },
  low_stock: {
    count: 4,
    items: [
      { id: 1, name: "Milk", unit: "L", qty: 1, low_threshold: 5 },
      { id: 2, name: "Beans", unit: "kg", qty: 0, low_threshold: 2 },
      { id: 3, name: "Cups", unit: "pc", qty: 10, low_threshold: 20 },
      { id: 4, name: "Lids", unit: "pc", qty: 5, low_threshold: 5 },
    ],
  },
};

/** The StatChip element whose label is `label`. */
function chip(label: string) {
  const strip = screen.getByRole("region", { name: "Money strip" });
  return within(strip).getByText(label).closest("div") as HTMLElement;
}

describe("DashboardPage", () => {
  it("shows today's takings as a receipt with like-for-like comparison", async () => {
    stubDashboard(full);
    renderDashboard();

    const receipt = await screen.findByRole("region", { name: "Today's sales" });
    expect(within(receipt).getByTestId("today-total").textContent).toBe("₱138");
    // 2026-10-14 is a Wednesday.
    expect(within(receipt).getByText("Up 15% on last Wednesday")).toBeDefined();
    const line = (label: string) =>
      within(receipt).getByText(label).closest("li") as HTMLElement;
    expect(line("Cash").textContent).toContain("₱100");
    expect(line("GCash").textContent).toContain("₱38");
    expect(line("Orders").textContent).toContain("2");
    // 13800 / 2 orders.
    expect(line("Average order").textContent).toContain("₱69");
    expect(line("Yesterday").textContent).toContain("₱90");
    const unpaid = within(receipt).getByRole("link", { name: /2 unpaid orders/ });
    expect(unpaid.getAttribute("href")).toBe("/pos");
    expect(unpaid.textContent).toContain("₱28");
  });

  it("skips the comparison when last week had no sales", async () => {
    stubDashboard({
      ...full,
      sales_compare: { ...full.sales_compare!, same_day_last_week_cents: 0 },
    });
    renderDashboard();
    const receipt = await screen.findByRole("region", { name: "Today's sales" });
    expect(within(receipt).queryByText(/on last/)).toBeNull();
  });

  it("puts quick actions in the header", async () => {
    stubDashboard();
    renderDashboard();
    expect(
      screen.getByRole("heading", { name: "Dashboard" }).className,
    ).toContain("page-title");
    expect(
      screen.getByRole("link", { name: "New sale" }).getAttribute("href"),
    ).toBe("/pos");
    expect(
      screen.getByRole("link", { name: "Add expense" }).getAttribute("href"),
    ).toBe("/finance/expenses");
    expect(
      screen.getByRole("link", { name: "Count stock" }).getAttribute("href"),
    ).toBe("/inventory");
    // Date context once loaded.
    expect((await screen.findAllByText("Wednesday, 14 October")).length).toBeGreaterThan(0);
  });

  it("renders the month strip with average day sale and the month-only net", async () => {
    stubDashboard(full);
    renderDashboard();

    expect(await screen.findByText("October so far")).toBeDefined();
    expect(screen.queryByText("Day net")).toBeNull();
    expect(within(chip("Money in")).getByText("₱400")).toBeDefined();
    // 40000 vs 50000 previous month-to-date.
    expect(within(chip("Money in")).getByText("Down 20% on September so far")).toBeDefined();
    expect(within(chip("Money out")).getByText("₱110")).toBeDefined();
    const net = within(chip("Net")).getByText("₱290");
    expect(net.className).toContain("text-ok");
    // (8000 + 6000 + 10000 + 16000) / 4 selling days = 10000 cents.
    expect(within(chip("Average day")).getByText("₱100")).toBeDefined();
    expect(within(chip("Average day")).getByText("Over 4 selling days")).toBeDefined();
    expect(
      screen.getByText(/salaries, bills, payables, loans, and expenses/i),
    ).toBeDefined();
  });

  it("averages the daily totals for days that had sales", async () => {
    const dailyTotals: Record<number, number> = {
      19: 152000,
      20: 139000,
      21: 107000,
    };
    stubDashboard({
      ...dashboard,
      date: "2026-10-21",
      sales_by_day_month: Array.from({ length: 31 }, (_, index) => ({
        date: `2026-10-${String(index + 1).padStart(2, "0")}`,
        total_cents: dailyTotals[index + 1] ?? 0,
      })),
    });
    renderDashboard();
    expect(await screen.findByText("Average day")).toBeDefined();
    // (1520 + 1390 + 1070) / 3 selling days = 1326.66…
    expect(within(chip("Average day")).getByText("₱1326.67")).toBeDefined();
    expect(within(chip("Average day")).getByText("Over 3 selling days")).toBeDefined();
  });

  it("tones a negative month net as danger", async () => {
    stubDashboard({ ...dashboard, net_month_cents: -2000 });
    renderDashboard();
    expect(await screen.findByText("Net")).toBeDefined();
    expect(within(chip("Net")).getByText("−₱20").className).toContain(
      "text-danger",
    );
  });

  it("breaks money out down by kind and lists what is still owed", async () => {
    stubDashboard();
    renderDashboard();
    await screen.findByText("Where the money went");
    const kind = (label: string) =>
      document.querySelector(`[data-out-kind="${label}"]`) as HTMLElement;
    expect(kind("Bills").textContent).toContain("₱40");
    expect(kind("Expenses").textContent).toContain("₱50");
    expect(kind("Payables").textContent).toContain("₱10");
    expect(kind("Salaries").textContent).toContain("₱10");
    expect(kind("Loans").textContent).toContain("₱0");

    const owed = screen.getByRole("region", { name: "Still owed" });
    // 300000 + 100000 + 90000.
    expect(within(owed).getByText("₱4900")).toBeDefined();
    expect(
      within(owed).getByRole("link", { name: "Loans (1)" }).getAttribute("href"),
    ).toBe("/finance/loans");
    expect(within(owed).getByText(/Not counted in net/)).toBeDefined();
  });

  it("ranks overdue dues first and links each to its ledger", async () => {
    stubDashboard(full);
    renderDashboard();

    const list = await screen.findByRole("list", { name: "Upcoming dues" });
    const rows = within(list).getAllByRole("link");
    // Overdue, then low stock, then due today, then by days.
    expect(rows.map((row) => row.textContent?.split("₱")[0])).toEqual([
      expect.stringContaining("Rice supplier"),
      expect.stringContaining("4 items running low"),
      expect.stringContaining("Milk supplier"),
      expect.stringContaining("BDO"),
      expect.stringContaining("Meralco"),
    ]);

    const overdue = rows[0]!;
    expect(overdue.getAttribute("href")).toBe("/finance/payables");
    expect(within(overdue).getByText("Overdue by 4 days").className).toContain(
      "text-danger",
    );
    expect(within(overdue).getByText("₱400").className).toContain("text-danger");

    expect(rows[1]!.getAttribute("href")).toBe("/inventory");
    expect(rows[1]!.textContent).toContain("Milk, Beans, Cups and 1 more");

    expect(within(rows[2]!).getByText("Due today").className).toContain("text-warn");
    expect(rows[3]!.getAttribute("href")).toBe("/finance/loans");
    expect(within(rows[3]!).getByText("Due in 1 day")).toBeDefined();
    expect(within(rows[4]!).getByText("Due in 6 days")).toBeDefined();
    expect(within(rows[4]!).getByText("₱2500").className).not.toContain(
      "text-danger",
    );
    expect(screen.getByText("1 payment overdue")).toBeDefined();
  });

  it("filters sales by the Monday-Sunday week and calendar month", async () => {
    stubDashboard();
    renderDashboard();

    const sales = await screen.findByRole("region", { name: "Sales" });
    const controls = within(sales).getByRole("group", { name: "Sales period" });
    const week = within(controls).getByRole("button", { name: "Week" });
    const month = within(controls).getByRole("button", { name: "Month" });
    expect(week.getAttribute("aria-pressed")).toBe("true");

    const labels = () =>
      [...sales.querySelectorAll("[data-label]")].map((node) => node.textContent);
    let bars = sales.querySelectorAll("[data-bar]");
    expect(bars.length).toBe(7);
    expect(labels()[0]).toBe("Mon 12");
    expect(labels()[6]).toBe("Sun 18");
    expect((bars[6] as HTMLElement).style.height).toBe("100%");

    fireEvent.click(month);
    expect(month.getAttribute("aria-pressed")).toBe("true");
    bars = sales.querySelectorAll("[data-bar]");
    expect(bars.length).toBe(31);
    expect(labels()[0]).toBe("Thu");
    expect(labels()[30]).toBe("Sat");
    expect(sales.querySelectorAll("[data-value]")).toHaveLength(0);
  });

  it("ranks best sellers by quantity and toggles Week/Month", async () => {
    stubDashboard();
    renderDashboard();

    const sellers = await screen.findByRole("region", { name: "Best sellers" });
    const controls = within(sellers).getByRole("group", {
      name: "Best sellers period",
    });
    const week = within(controls).getByRole("button", { name: "Week" });
    expect(
      within(controls).getByRole("button", { name: "Month" }).getAttribute("aria-pressed"),
    ).toBe("true");

    const labels = () =>
      [...sellers.querySelectorAll("[data-label]")].map((node) => node.textContent);
    const values = () =>
      [...sellers.querySelectorAll("[data-value]")].map((node) => node.textContent);

    expect(labels()).toEqual(["Adobo", "Halo-halo"]);
    expect(values()).toEqual(["10 sold", "8 sold"]);

    fireEvent.click(week);
    expect(labels()).toEqual(["Halo-halo", "Adobo"]);
    expect(values()).toEqual(["4 sold", "2 sold"]);
  });

  it("renders empty states for a fresh day instead of blanks or NaN", async () => {
    stubDashboard({
      ...dashboard,
      income_day: { cash_cents: 0, gcash_cents: 0, total_cents: 0, count: 0 },
      income_week: { cash_cents: 0, gcash_cents: 0, total_cents: 0, count: 0 },
      income_month: { cash_cents: 0, gcash_cents: 0, total_cents: 0, count: 0 },
      money_out_month_cents: 0,
      money_out_month_by_kind: {
        bills_cents: 0,
        expenses_cents: 0,
        payables_cents: 0,
        loans_cents: 0,
        salaries_cents: 0,
      },
      net_month_cents: 0,
      sales_by_day_week: WEEK_SALES.map((day) => ({ ...day, total_cents: 0 })),
      sales_by_day_month: MONTH_SALES.map((day) => ({ ...day, total_cents: 0 })),
      upcoming_dues: [],
      best_sellers_week: [],
      best_sellers_month: [],
    });
    renderDashboard();

    expect(await screen.findByText("All clear")).toBeDefined();
    expect(screen.getByText("No sales yet today.")).toBeDefined();
    expect(screen.getByText("No sales this week.")).toBeDefined();
    expect(screen.getByText("No payments this month.")).toBeDefined();
    expect(screen.getByText("No money out yet this month.")).toBeDefined();
    expect(screen.getByText("No sales this month.")).toBeDefined();
    expect(within(chip("Average day")).getByText("₱0")).toBeDefined();
    expect(within(chip("Average day")).getByText("Over 0 selling days")).toBeDefined();
  });

  it("shows an error with a way to try again", async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: "boom" }),
    })) as unknown as typeof fetch;

    renderDashboard();

    expect(
      await screen.findByText("Could not load the dashboard."),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
  });
});
