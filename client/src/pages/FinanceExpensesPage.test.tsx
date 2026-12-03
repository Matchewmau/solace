import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import FinanceExpensesPage from "./FinanceExpensesPage";
import { setSessionState } from "../lib/auth";
import type { Expense } from "../api/finance";

// Only Date is faked: "today" is 20 October 2026 in Manila (noon), so the
// default month is October and September is the earliest month on file.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-20T04:00:00Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setSessionState("unknown");
});

const expenses: Expense[] = [
  {
    id: 1,
    date: "2026-10-12",
    category: "Beans",
    amount_cents: 120000,
    note: "Arla 6L",
  },
  { id: 2, date: "2026-10-01", category: "Milk", amount_cents: 25000, note: "" },
  {
    id: 3,
    date: "2026-09-05",
    category: "gas money",
    amount_cents: 5000,
    note: "",
  },
  {
    id: 4,
    date: "2026-09-28",
    category: "loan payment",
    amount_cents: 300000,
    note: "",
  },
  {
    id: 5,
    date: "2026-09-29",
    category: "Gas Money ",
    amount_cents: 2500,
    note: "",
  },
];

const posted: Array<{ url: string; body: unknown }> = [];
const edited: Array<{ url: string; body: unknown }> = [];
const deleted: string[] = [];

function ok(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response;
}

function stubFetch() {
  posted.length = 0;
  edited.length = 0;
  deleted.length = 0;
  setSessionState("in");
  globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u === "/api/expenses" && (!init || init.method === undefined)) {
      return ok(expenses.map((expense) => ({ ...expense })));
    }
    if (u === "/api/expenses" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posted.push({ url: u, body });
      return ok({ id: 99, ...body }, 201);
    }
    if (u.startsWith("/api/expenses/") && init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      edited.push({ url: u, body });
      return ok({ id: 1, ...body });
    }
    if (u.startsWith("/api/expenses/") && init?.method === "DELETE") {
      deleted.push(u);
      return ok({ ok: true });
    }
    throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
  }) as typeof fetch;
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <FinanceExpensesPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

async function renderLoaded() {
  stubFetch();
  renderPage();
  return screen.findByRole("table", { name: "Expenses" });
}

/** Body rows (header row excluded), in DOM order, as their visible text. */
function bodyRowText(): string[] {
  return screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent ?? "");
}

/** Category breakdown rows, largest first, as their visible text. */
function breakdownText(): string[] {
  const list = screen.getByRole("list", { name: "Spending by category" });
  return within(list)
    .getAllByRole("listitem")
    .map((item) => item.textContent ?? "");
}

function openAdd() {
  fireEvent.click(screen.getAllByRole("button", { name: "Add expense" })[0]);
  const dialog = screen.getByRole("dialog", { name: "Add expense" });
  const form = within(dialog).getByLabelText(
    "Add expense form",
  ) as HTMLFormElement;
  const input = (name: string) =>
    form.querySelector(`input[name="${name}"]`) as HTMLInputElement;
  return { dialog, form, input };
}

describe("FinanceExpensesPage", () => {
  it("renders sortable Date and Amount columns and the ledger rows", async () => {
    await renderLoaded();
    expect(
      screen.getByRole("columnheader", { name: "Date" }).getAttribute("aria-sort"),
    ).toBe("none");
    expect(
      screen
        .getByRole("columnheader", { name: "Amount" })
        .getAttribute("aria-sort"),
    ).toBe("none");
    // Non-sortable columns carry no sort control.
    expect(
      screen.getByRole("columnheader", { name: "Category" }).getAttribute("aria-sort"),
    ).toBeNull();
    expect(
      screen.getByRole("columnheader", { name: "Note" }).getAttribute("aria-sort"),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Amount" }));
    expect(bodyRowText()[0]).toContain("Beans");
    expect(bodyRowText()[1]).toContain("Milk");
  });

  it("Add expense opens the dialog and submits postExpense", async () => {
    await renderLoaded();
    const { dialog, form, input } = openAdd();

    expect(within(dialog).getByText("Date")).toBeDefined();
    expect(within(dialog).getByText("Category")).toBeDefined();
    expect(within(dialog).getByText("Amount (₱)")).toBeDefined();
    expect(within(dialog).getByText("Note (optional)")).toBeDefined();

    fireEvent.change(input("date"), { target: { value: "2026-10-13" } });
    fireEvent.change(input("category"), { target: { value: "Milk" } });
    fireEvent.change(input("amount"), { target: { value: "250" } });
    fireEvent.change(input("note"), { target: { value: "Arla 6L" } });
    fireEvent.submit(form);

    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });
    expect(posted[0]).toEqual({
      url: "/api/expenses",
      body: {
        date: "2026-10-13",
        category: "Milk",
        amount_cents: 25000,
        note: "Arla 6L",
      },
    });
  });

  it("edits an expense and PATCHes every field", async () => {
    await renderLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Edit Beans" }));
    const dialog = screen.getByRole("dialog", { name: "Edit Beans" });
    expect(
      (within(dialog).getByLabelText("Expense category") as HTMLInputElement)
        .value,
    ).toBe("Beans");
    fireEvent.change(within(dialog).getByLabelText("Expense amount in pesos"), {
      target: { value: "1350" },
    });
    fireEvent.change(within(dialog).getByLabelText("Expense note"), {
      target: { value: "New beans" },
    });
    fireEvent.submit(within(dialog).getByLabelText("Edit expense form"));

    await vi.waitFor(() => expect(edited).toHaveLength(1));
    expect(edited[0]).toEqual({
      url: "/api/expenses/1",
      body: {
        date: "2026-10-12",
        category: "Beans",
        amount_cents: 135000,
        note: "New beans",
      },
    });
  });

  it("deletes an expense after confirmation", async () => {
    await renderLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Delete Beans" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Beans" });
    expect(within(dialog).getByText(/₱1200/)).toBeDefined();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete expense" }),
    );
    await vi.waitFor(() => expect(deleted).toEqual(["/api/expenses/1"]));
  });

  it("uses the shared field style in the add form", async () => {
    await renderLoaded();
    openAdd();
    const amount = screen.getByLabelText("Expense amount in pesos");
    expect(amount.className).toContain("field");
  });
});

describe("month view", () => {
  it("defaults to the current Manila month and steps back to the earliest month", async () => {
    await renderLoaded();
    const month = screen.getByRole("group", { name: "Month" });
    expect(within(month).getByRole("heading").textContent).toBe("October 2026");
    expect(bodyRowText()).toHaveLength(2);
    // Newest date first by default.
    expect(bodyRowText()[0]).toContain("Beans");

    const prev = within(month).getByRole("button", { name: "Previous month" });
    const next = within(month).getByRole("button", { name: "Next month" });
    expect((next as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(prev);
    expect(within(month).getByRole("heading").textContent).toBe("September 2026");
    const rows = bodyRowText();
    expect(rows).toHaveLength(3);
    expect(rows.join(" ")).not.toContain("Beans");
    expect(rows[0]).toContain("Gas Money");
    // September is the earliest month on file.
    expect((prev as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(next);
    expect(within(month).getByRole("heading").textContent).toBe("October 2026");
    expect((next as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the month total, count and category breakdown, largest first", async () => {
    await renderLoaded();
    expect(screen.getByTestId("month-total").textContent).toBe("₱1450");
    expect(screen.getByTestId("month-count").textContent).toBe("2 expenses");
    const october = breakdownText();
    expect(october).toHaveLength(2);
    expect(october[0]).toMatch(/^Beans₱120083%$/);
    expect(october[1]).toMatch(/^Milk₱25017%$/);

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(screen.getByTestId("month-total").textContent).toBe("₱3075");
    expect(screen.getByTestId("month-count").textContent).toBe("3 expenses");
    // "gas money" and "Gas Money " share one bar.
    const september = breakdownText();
    expect(september).toHaveLength(2);
    expect(september[0]).toMatch(/^loan payment₱300098%$/);
    expect(september[1]).toMatch(/^gas money₱752%$/i);
  });

  it("jumps to the month a backdated expense was added to", async () => {
    await renderLoaded();
    const { form, input } = openAdd();
    fireEvent.change(input("date"), { target: { value: "2026-09-10" } });
    fireEvent.change(input("category"), { target: { value: "Rent" } });
    fireEvent.change(input("amount"), { target: { value: "100" } });
    fireEvent.submit(form);
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    await vi.waitFor(() =>
      expect(
        within(screen.getByRole("group", { name: "Month" })).getByRole("heading")
          .textContent,
      ).toBe("September 2026"),
    );
  });
});

describe("expense form", () => {
  it("offers standard and used categories as quick picks, de-duped ignoring case", async () => {
    await renderLoaded();
    const { dialog, form, input } = openAdd();
    const picks = within(dialog).getByRole("group", {
      name: "Suggested categories",
    });
    const names = within(picks)
      .getAllByRole("button")
      .map((button) => button.textContent);
    for (const standard of [
      "Ingredients",
      "Packaging",
      "Rent",
      "Utilities",
      "Gas and transport",
      "Equipment and repairs",
      "Permits and fees",
      "Marketing",
      "E-wallet fees",
      "Other",
    ]) {
      expect(names).toContain(standard);
    }
    // Used categories join the list; the used spelling of "Loan payment"
    // replaces the standard one, and the two gas spellings are one chip.
    expect(names).toContain("Beans");
    expect(names.filter((n) => n?.toLowerCase() === "loan payment")).toEqual([
      "loan payment",
    ]);
    expect(names.filter((n) => n?.toLowerCase() === "gas money")).toHaveLength(1);
    // The datalist offers the same names for typing.
    const options = Array.from(dialog.querySelectorAll("datalist option")).map(
      (option) => option.getAttribute("value"),
    );
    expect(options).toEqual(names);

    const rent = within(picks).getByRole("button", { name: "Rent" });
    fireEvent.click(rent);
    expect(input("category").value).toBe("Rent");
    expect(rent.getAttribute("aria-pressed")).toBe("true");

    fireEvent.change(input("amount"), { target: { value: "8000" } });
    fireEvent.submit(form);
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0].body).toMatchObject({
      date: "2026-10-20",
      category: "Rent",
      amount_cents: 800000,
    });
  });

  it("saves a typed category with the existing spelling", async () => {
    await renderLoaded();
    const { form, input } = openAdd();
    fireEvent.change(input("category"), { target: { value: "  LOAN   Payment " } });
    fireEvent.change(input("amount"), { target: { value: "50" } });
    fireEvent.submit(form);
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0].body).toMatchObject({ category: "loan payment" });
  });

  it("defaults the date to today and blocks a future date", async () => {
    await renderLoaded();
    const { dialog, form, input } = openAdd();
    expect(input("date").value).toBe("2026-10-20");
    expect(input("date").getAttribute("max")).toBe("2026-10-20");

    fireEvent.change(input("date"), { target: { value: "2026-10-21" } });
    expect(within(dialog).getByText("Date can't be after today.")).toBeDefined();
    fireEvent.change(input("category"), { target: { value: "Rent" } });
    fireEvent.change(input("amount"), { target: { value: "100" } });
    fireEvent.submit(form);
    // Give any request a chance to fire, then check none did.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posted).toHaveLength(0);
  });

  it("hints when the date is in an earlier month", async () => {
    await renderLoaded();
    const { dialog, input } = openAdd();
    expect(within(dialog).queryByText("Added for a past month")).toBeNull();
    fireEvent.change(input("date"), { target: { value: "2026-10-01" } });
    expect(within(dialog).queryByText("Added for a past month")).toBeNull();
    fireEvent.change(input("date"), { target: { value: "2026-09-30" } });
    expect(within(dialog).getByText("Added for a past month")).toBeDefined();
  });

  it("requires an amount above zero", async () => {
    await renderLoaded();
    const { dialog, form, input } = openAdd();
    expect(input("amount").getAttribute("min")).toBe("0.01");
    fireEvent.change(input("category"), { target: { value: "Rent" } });
    fireEvent.change(input("amount"), { target: { value: "0" } });
    fireEvent.submit(form);
    expect(within(dialog).getByText("Enter an amount above ₱0.")).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posted).toHaveLength(0);
  });
});
