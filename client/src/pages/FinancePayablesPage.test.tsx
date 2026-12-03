import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import FinancePayablesPage from "./FinancePayablesPage";
import { formatMonth, formatShortDate, manilaToday } from "../api/finance";
import { setSessionState } from "../lib/auth";
import { formatPeso } from "../lib/formatPeso";
import type { Payable } from "../api/finance";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setSessionState("unknown");
});

/** UTC date `days` away from today, matching the server's overdue ruling. */
function shiftedDay(days: number): string {
  const date = new Date(`${manilaToday()}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const payables: Payable[] = [
  {
    id: 1,
    label: "Overdue Supplier",
    amount_cents: 80000,
    due_date: shiftedDay(-1),
    paid: 0,
  },
  {
    id: 2,
    label: "Future Supplier",
    amount_cents: 50000,
    due_date: shiftedDay(1),
    paid: 0,
  },
  {
    id: 3,
    label: "Settled Supplier",
    amount_cents: 30000,
    due_date: shiftedDay(-1),
    paid: 1,
    paid_at: `${shiftedDay(-1)} 09:30:00`,
  },
  {
    // Settled before payment dates were recorded: counts in no month.
    id: 4,
    label: "Legacy Supplier",
    amount_cents: 54000,
    due_date: shiftedDay(-5),
    paid: 1,
    paid_at: null,
  },
];

const patched: Array<{ url: string; body: unknown }> = [];
const edited: Array<{ url: string; body: unknown }> = [];
const deleted: string[] = [];
const created: Array<{ url: string; body: unknown }> = [];

function ok(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response;
}

function stubFetch() {
  patched.length = 0;
  edited.length = 0;
  deleted.length = 0;
  created.length = 0;
  setSessionState("in");
  globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u === "/api/payables" && (!init || init.method === undefined)) {
      return ok(payables.map((payable) => ({ ...payable })));
    }
    const payableMatch = u.match(/^\/api\/payables\/(\d+)$/);
    if (payableMatch && init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const payable = payables.find((p) => p.id === Number(payableMatch[1]));
      // Pay/unpay/re-date bodies carry only paid and paid_on.
      if (Object.keys(body).every((key) => key === "paid" || key === "paid_on")) {
        patched.push({ url: u, body });
      } else {
        edited.push({ url: u, body });
      }
      return ok({ ...payable, ...body });
    }
    if (payableMatch && init?.method === "DELETE") {
      deleted.push(u);
      return ok(null, 204);
    }
    if (u === "/api/payables" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      created.push({ url: u, body });
      return ok({ id: 99, ...body }, 201);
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
        <FinancePayablesPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("FinancePayablesPage", () => {
  it("shows the danger Overdue badge on the unpaid past-due payable only", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Overdue Supplier");

    const overdueRow = screen
      .getByText("Overdue Supplier")
      .closest("tr") as HTMLElement;
    const overdueBadge = within(overdueRow).getByText("Overdue");
    expect(overdueBadge.className).toContain("text-danger");

    const futureRow = screen
      .getByText("Future Supplier")
      .closest("tr") as HTMLElement;
    expect(within(futureRow).queryByText("Overdue")).toBeNull();
    expect(within(futureRow).getByText("Unpaid").className).toContain(
      "text-muted",
    );

    const settledRow = screen
      .getByText("Settled Supplier")
      .closest("tr") as HTMLElement;
    expect(within(settledRow).queryByText("Overdue")).toBeNull();
    // Paid rows show their payment day so the ledger can be checked.
    expect(
      within(settledRow).getByText(`Paid ${formatShortDate(shiftedDay(-1))}`, {
        selector: "span",
      }).className,
    ).toContain("text-ok");
  });

  it("Mark paid asks for the paid-on day (today by default) and sends it", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Overdue Supplier");

    fireEvent.click(
      screen.getByRole("button", { name: "Mark paid for Future Supplier" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Mark Future Supplier paid",
    });
    const paidOn = within(dialog).getByLabelText(/^Paid on/) as HTMLInputElement;
    expect(paidOn.value).toBe(manilaToday());
    // Not overdue yet: no due-date shortcut.
    expect(
      within(dialog).queryByRole("button", { name: /^Use due date/ }),
    ).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Mark paid" }));

    await vi.waitFor(() => {
      expect(patched).toHaveLength(1);
    });
    expect(patched[0]).toEqual({
      url: "/api/payables/2",
      body: { paid: 1, paid_on: manilaToday() },
    });
  });

  it("an overdue payable offers a one-tap Use due date", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Overdue Supplier");

    fireEvent.click(
      screen.getByRole("button", { name: "Mark paid for Overdue Supplier" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Mark Overdue Supplier paid",
    });
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: `Use due date (${formatShortDate(shiftedDay(-1))})`,
      }),
    );
    fireEvent.submit(within(dialog).getByLabelText("Payment date form"));

    await vi.waitFor(() => expect(patched).toHaveLength(1));
    expect(patched[0]).toEqual({
      url: "/api/payables/1",
      body: { paid: 1, paid_on: shiftedDay(-1) },
    });
  });

  it("refuses a paid-on day after today without patching", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Future Supplier");

    fireEvent.click(
      screen.getByRole("button", { name: "Mark paid for Future Supplier" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Mark Future Supplier paid",
    });
    fireEvent.change(within(dialog).getByLabelText(/^Paid on/), {
      target: { value: shiftedDay(1) },
    });
    fireEvent.submit(within(dialog).getByLabelText("Payment date form"));
    expect(
      await within(dialog).findByText("Paid on cannot be after today."),
    ).toBeDefined();
    expect(patched).toHaveLength(0);
  });

  it("flags a paid payable with no date and lets the user set it", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Legacy Supplier");

    const row = screen.getByText("Legacy Supplier").closest("tr") as HTMLElement;
    expect(within(row).getByText("Paid, date missing").className).toContain(
      "text-warn",
    );
    fireEvent.click(
      within(row).getByRole("button", { name: "Set paid date for Legacy Supplier" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Set paid date for Legacy Supplier",
    });
    fireEvent.change(within(dialog).getByLabelText(/^Paid on/), {
      target: { value: shiftedDay(-3) },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save date" }));

    await vi.waitFor(() => expect(patched).toHaveLength(1));
    expect(patched[0]).toEqual({
      url: "/api/payables/4",
      body: { paid_on: shiftedDay(-3) },
    });
  });

  it("Mark unpaid confirms first and names the month it leaves", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Settled Supplier");

    fireEvent.click(
      screen.getByRole("button", { name: "Mark unpaid for Settled Supplier" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Mark Settled Supplier unpaid",
    });
    expect(
      within(dialog).getByText(
        `Mark unpaid? This removes the ${formatPeso(30000)} payment from ${formatMonth(shiftedDay(-1))}.`,
      ),
    ).toBeDefined();
    expect(patched).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Mark unpaid" }));

    await vi.waitFor(() => expect(patched).toHaveLength(1));
    expect(patched[0]).toEqual({ url: "/api/payables/3", body: { paid: 0 } });
  });

  it("shows edit/delete only while unpaid and mark unpaid when settled", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Future Supplier");

    const open = screen
      .getByText("Future Supplier")
      .closest("tr") as HTMLElement;
    expect(
      within(open).getByRole("button", {
        name: "Mark paid for Future Supplier",
      }),
    ).toBeDefined();
    expect(
      within(open).getByRole("button", { name: "Edit Future Supplier" }),
    ).toBeDefined();
    expect(
      within(open).getByRole("button", { name: "Delete Future Supplier" }),
    ).toBeDefined();

    const settled = screen
      .getByText("Settled Supplier")
      .closest("tr") as HTMLElement;
    expect(
      within(settled).getByRole("button", {
        name: "Mark unpaid for Settled Supplier",
      }),
    ).toBeDefined();
    expect(
      within(settled).queryByRole("button", { name: "Edit Settled Supplier" }),
    ).toBeNull();
    expect(
      within(settled).queryByRole("button", { name: "Delete Settled Supplier" }),
    ).toBeNull();
  });

  it("edits a payable and deletes one after confirmation", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Future Supplier");

    fireEvent.click(screen.getByRole("button", { name: "Edit Future Supplier" }));
    const editDialog = screen.getByRole("dialog", { name: "Edit Future Supplier" });
    expect(
      (within(editDialog).getByLabelText("Payable label") as HTMLInputElement)
        .value,
    ).toBe("Future Supplier");
    expect(
      (
        within(editDialog).getByLabelText(
          "Payable amount in pesos",
        ) as HTMLInputElement
      ).value,
    ).toBe("500");
    expect(
      (within(editDialog).getByLabelText("Due date") as HTMLInputElement).value,
    ).toBe(payables[1].due_date);
    fireEvent.change(within(editDialog).getByLabelText("Payable amount in pesos"), {
      target: { value: "550" },
    });
    fireEvent.submit(within(editDialog).getByLabelText("Edit payable form"));
    await vi.waitFor(() =>
      expect(edited[0]).toEqual({
        url: "/api/payables/2",
        body: {
          label: "Future Supplier",
          amount_cents: 55000,
          due_date: payables[1].due_date,
        },
      }),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Delete Future Supplier" }),
    );
    const deleteDialog = screen.getByRole("dialog", {
      name: "Delete Future Supplier",
    });
    expect(
      within(deleteDialog).getByText(
        "Delete the Future Supplier payable of ₱500?",
      ),
    ).toBeDefined();
    fireEvent.click(
      within(deleteDialog).getByRole("button", { name: "Delete payable" }),
    );
    await vi.waitFor(() => expect(deleted).toEqual(["/api/payables/2"]));
  });

  it("Add payable opens the dialog and submits postPayable", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Overdue Supplier");

    fireEvent.click(screen.getByRole("button", { name: "Add payable" }));
    const dialog = screen.getByRole("dialog", { name: "Add payable" });
    const form = within(dialog).getByLabelText(
      "Add payable form",
    ) as HTMLFormElement;

    fireEvent.change(
      form.querySelector('input[name="label"]') as HTMLInputElement,
      { target: { value: "Supplier Ana" } },
    );
    fireEvent.change(
      form.querySelector('input[name="amount"]') as HTMLInputElement,
      { target: { value: "800" } },
    );
    fireEvent.change(
      form.querySelector('input[name="due_date"]') as HTMLInputElement,
      { target: { value: "2026-10-20" } },
    );
    fireEvent.submit(form);

    await vi.waitFor(() => {
      expect(created).toHaveLength(1);
    });
    expect(created[0]).toEqual({
      url: "/api/payables",
      body: {
        label: "Supplier Ana",
        amount_cents: 80000,
        due_date: "2026-10-20",
      },
    });
  });
});
