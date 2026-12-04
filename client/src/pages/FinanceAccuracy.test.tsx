import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import FinanceLoansPage from "./FinanceLoansPage";
import FinanceBillsPage from "./FinanceBillsPage";
import FinancePage from "./FinancePage";
import { AuthProvider } from "../components/AuthProvider";
import { routes } from "../routes";
import { setSessionState } from "../lib/auth";
import { missedCyclesText } from "../lib/cycles";
import type { Bill, Loan, LoanPayment, OwnerEntry } from "../api/finance";
import type { FinanceMonth } from "../api/financeMonth";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setSessionState("unknown");
});

type Call = { url: string; method: string; body?: unknown };

function ok(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as Response;
}

/** fetch stub routed by "METHOD url"; records every call. */
function stub(routesByKey: (call: Call) => unknown) {
  const calls: Call[] = [];
  setSessionState("in");
  globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const result = routesByKey(call);
    if (result instanceof Response || (result && typeof result === "object" && "ok" in result)) {
      return result as Response;
    }
    if (result === undefined) throw new Error(`unexpected fetch ${call.method} ${call.url}`);
    return ok(result);
  }) as typeof fetch;
  return calls;
}

function withClient(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("missedCyclesText", () => {
  it("explains more than one cycle and stays quiet for one", () => {
    expect(missedCyclesText(3, 500000)).toBe("3 cycles × ₱5000");
    expect(missedCyclesText(2, undefined)).toBe("2 cycles");
    expect(missedCyclesText(1, 500000)).toBeNull();
    expect(missedCyclesText(undefined, 500000)).toBeNull();
  });
});

const overdueLoan: Loan = {
  id: 3,
  lender: "Bank",
  principal_cents: 100000,
  balance_cents: 96000,
  installment_cents: 10000,
  due_date: "2026-09-05",
  due_day: 5,
  frequency: "monthly",
  end_date: null,
  alert_days: 3,
  payment_count: 2,
  cycle_paid_cents: 4000,
  amount_due_cents: 6000,
  cycles_due: 3,
  total_due_cents: 26000,
};

const loanPayments: LoanPayment[] = [
  // Higher id = recorded last, even though it is backdated earlier.
  { id: 4, loan_id: 3, amount_cents: 2500, paid_at: "2026-09-04 12:00:00" },
  { id: 7, loan_id: 3, amount_cents: 1500, paid_at: "2026-09-01 12:00:00" },
];

describe("FinanceLoansPage: missed cycles and undo", () => {
  it("shows the cycles owed and suggests paying all of them", async () => {
    stub((c) => (c.method === "GET" && c.url === "/api/loans" ? [overdueLoan] : undefined));
    withClient(<FinanceLoansPage />);
    expect(await screen.findByText("3 cycles owed, ₱260")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pay Bank" }));
    const input = (await screen.findByLabelText("Payment amount in pesos")) as HTMLInputElement;
    expect(input.value).toBe("260");
    expect(screen.getByText(/Owed for 3 cycles that have come due/)).toBeTruthy();
  });

  it("confirms, then reverses the most recently recorded payment", async () => {
    const calls = stub((c) => {
      if (c.method === "GET" && c.url === "/api/loans") return [overdueLoan];
      if (c.method === "GET" && c.url === "/api/loans/3/payments") return loanPayments;
      if (c.method === "DELETE" && c.url === "/api/loans/3/payments/7") {
        return { ...overdueLoan, balance_cents: 97500, payment_count: 1 };
      }
      return undefined;
    });
    withClient(<FinanceLoansPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Undo last payment to Bank" }));
    const dialog = await screen.findByRole("dialog", { name: "Reverse payment to Bank?" });
    expect(within(dialog).getByText(/Reverse the ₱15 payment recorded for 2026-09-01\?/)).toBeTruthy();
    expect(within(dialog).getByText(/balance goes back to ₱975/)).toBeTruthy();
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Reverse payment" }));
    await vi.waitFor(() =>
      expect(calls.find((c) => c.method === "DELETE")?.url).toBe("/api/loans/3/payments/7"),
    );
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the dialog open with the server's error", async () => {
    stub((c) => {
      if (c.method === "GET" && c.url === "/api/loans") return [overdueLoan];
      if (c.method === "GET" && c.url === "/api/loans/3/payments") return loanPayments;
      if (c.method === "DELETE") return ok({ error: "payment not found" }, 404);
      return undefined;
    });
    withClient(<FinanceLoansPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Undo last payment to Bank" }));
    const dialog = await screen.findByRole("dialog", { name: "Reverse payment to Bank?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reverse payment" }));
    expect(await within(dialog).findByText("payment not found")).toBeTruthy();
  });

  it("offers no undo for a loan without payments", async () => {
    stub((c) =>
      c.method === "GET" && c.url === "/api/loans"
        ? [{ ...overdueLoan, payment_count: 0 }]
        : undefined,
    );
    withClient(<FinanceLoansPage />);
    await screen.findByText("Bank");
    expect(screen.queryByRole("button", { name: /Undo last payment/ })).toBeNull();
  });
});

describe("FinanceHistoryPage: reversing a payment", () => {
  it("confirms and reverses the chosen payment", async () => {
    const calls = stub((c) => {
      if (c.method === "GET" && c.url === "/api/loans") return [overdueLoan];
      if (c.method === "GET" && c.url === "/api/loans/3/payments") return loanPayments;
      if (c.method === "DELETE" && c.url === "/api/loans/3/payments/4") {
        return { ...overdueLoan, balance_cents: 98500 };
      }
      return undefined;
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(routes, { initialEntries: ["/finance/history?loan=3"] });
    render(
      <QueryClientProvider client={client}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Reverse ₱25 payment from 2026-09-04" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Reverse this payment?" });
    await vi.waitFor(() =>
      expect(within(dialog).getByText(/balance goes back to ₱985/)).toBeTruthy(),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Reverse payment" }));
    await vi.waitFor(() =>
      expect(calls.find((c) => c.method === "DELETE")?.url).toBe("/api/loans/3/payments/4"),
    );
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("FinanceBillsPage: missed cycles", () => {
  it("shows how many cycles an unpaid bill owes", async () => {
    const bill: Bill = {
      id: 1,
      name: "Rent",
      amount_cents: 500000,
      due_date: "2026-09-05",
      due_day: 5,
      frequency: "monthly",
      end_date: null,
      alert_days: 3,
      series_id: 1,
      source_bill_id: null,
      paid: 0,
      paid_at: null,
      cycles_due: 3,
      total_due_cents: 1500000,
    };
    stub((c) => (c.method === "GET" && c.url === "/api/bills" ? [bill] : undefined));
    withClient(<FinanceBillsPage />);
    expect(await screen.findByText("3 cycles owed, ₱15000")).toBeTruthy();
  });
});

function monthFixture(owner?: FinanceMonth["owner"]): FinanceMonth {
  return {
    month: "2026-12",
    date: "2026-12-04",
    running: true,
    elapsed_days: 4,
    first_month: "2026-01",
    money_in: {
      cash_cents: 20000,
      gcash_cents: 0,
      total_cents: 20000,
      count: 2,
      uncollected_cents: 0,
      uncollected_count: 0,
    },
    money_out: {
      total_cents: 5000,
      by_kind: { expenses_cents: 5000, bills_cents: 0, payables_cents: 0, loans_cents: 0, salaries_cents: 0 },
    },
    net_cents: 15000,
    owner,
    compare: { month: "2026-11", through: "2026-11-04", money_in_cents: 0, money_out_cents: 0, net_cents: 0 },
    expenses_by_category: [],
    by_day: [],
    uncollected: [],
    missing_paid_date: [],
    ytd_sales_cents: 20000,
  };
}

const ownerEntries: OwnerEntry[] = [
  { id: 1, kind: "top_up", amount_cents: 100000, date: "2026-12-01", note: "float" },
  { id: 2, kind: "withdrawal", amount_cents: 30000, date: "2026-12-03", note: "" },
];

const dashboard = {
  date: "2026-12-04",
  month: "2026-12",
  unpaid_bills_cents: 1500000,
  unpaid_bills_count: 1,
  expenses_month_cents: 5000,
  expenses_month_count: 1,
  unpaid_payables_cents: 0,
  unpaid_payables_count: 0,
  overdue_payables_count: 0,
  outstanding_loans_cents: 0,
  outstanding_loans_count: 0,
  salaries_month_cents: 0,
  salaries_month_count: 0,
  upcoming_dues: [
    {
      kind: "bill",
      label: "Rent",
      amount_cents: 1500000,
      due: "2026-09-05",
      overdue: true,
      days_until: -90,
      cycles: 3,
      installment_cents: 500000,
    },
  ],
};

describe("FinancePage: owner money and missed cycles", () => {
  function renderFinance(owner: FinanceMonth["owner"]) {
    const calls = stub((c) => {
      if (c.url.startsWith("/api/finance/month")) return monthFixture(owner);
      if (c.url.startsWith("/api/dashboard")) return dashboard;
      if (c.method === "POST" && c.url === "/api/owner-entries") return { id: 3, ...(c.body as object) };
      if (c.method === "DELETE" && c.url === "/api/owner-entries/2") return ok(null, 204);
      return undefined;
    });
    withClient(<FinancePage />);
    return calls;
  }

  it("shows owner money as its own line, apart from net", async () => {
    renderFinance({
      top_ups_cents: 100000,
      withdrawals_cents: 30000,
      net_cents: 70000,
      count: 2,
      entries: ownerEntries,
    });
    const owner = await screen.findByRole("region", { name: "Owner money" });
    expect(within(owner).getByText("₱700")).toBeTruthy();
    expect(within(owner).getByText("₱1000")).toBeTruthy();
    expect(within(owner).getByText("−₱300")).toBeTruthy();
    expect(within(owner).getByText(/not in net/)).toBeTruthy();
    // Net is still money in minus money out.
    expect(screen.getByTestId("statement-net").textContent).toBe("₱150");
  });

  it("records a withdrawal and deletes an entry", async () => {
    const calls = renderFinance({
      top_ups_cents: 100000,
      withdrawals_cents: 30000,
      net_cents: 70000,
      count: 2,
      entries: ownerEntries,
    });
    fireEvent.click(await screen.findByRole("button", { name: "View owner money" }));
    const dialog = await screen.findByRole("dialog", { name: "Owner money, December 2026" });
    expect(within(dialog).getByText("Top-up, ₱1000")).toBeTruthy();
    fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "withdrawal" } });
    fireEvent.change(within(dialog).getByLabelText("Owner money amount in pesos"), {
      target: { value: "250.5" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(calls.find((c) => c.method === "POST")).toEqual({
        url: "/api/owner-entries",
        method: "POST",
        body: expect.objectContaining({ kind: "withdrawal", amount_cents: 25050, note: "" }),
      }),
    );
    const del = within(dialog).getByRole("button", {
      name: "Delete withdrawal of ₱300 on 3 Dec",
    }) as HTMLButtonElement;
    // The form is busy until the save and the month refetch settle.
    await vi.waitFor(() => expect(del.disabled).toBe(false));
    fireEvent.click(del);
    await vi.waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/owner-entries/2")).toBe(true),
    );
  });

  it("works with an older server that sends no owner block", async () => {
    renderFinance(undefined);
    const owner = await screen.findByRole("region", { name: "Owner money" });
    expect(within(owner).getByText("₱0")).toBeTruthy();
    expect(within(owner).getByRole("button", { name: "Record owner money" })).toBeTruthy();
  });

  it("shows a missed-cycle bill as installment times cycles in Coming due", async () => {
    renderFinance(undefined);
    expect(await screen.findByText("3 cycles × ₱5000")).toBeTruthy();
    expect(screen.getAllByText("₱15000").length).toBeGreaterThan(0);
  });
});
