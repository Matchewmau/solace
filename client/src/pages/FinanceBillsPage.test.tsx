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
import FinanceBillsPage from "./FinanceBillsPage";
import { setSessionState } from "../lib/auth";
import { manilaToday, type Bill } from "../api/finance";
import { formatPeso } from "../lib/formatPeso";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setSessionState("unknown");
});

const bills: Bill[] = [
  {
    id: 1,
    name: "Meralco",
    amount_cents: 250000,
    due_date: "2026-10-21",
    due_day: 21,
    frequency: "weekly",
    end_date: "2026-11-25",
    alert_days: 5,
    series_id: 1,
    source_bill_id: null,
    paid: 0,
  },
  {
    id: 2,
    name: "Rent",
    amount_cents: 600000,
    due_date: "2026-10-01",
    due_day: 1,
    frequency: "monthly",
    end_date: null,
    alert_days: 3,
    series_id: 2,
    source_bill_id: null,
    paid: 1,
    paid_at: "2026-10-01 12:00:00",
  },
  {
    // Settled before payment dates were recorded: counts in no month.
    id: 3,
    name: "PLDT",
    amount_cents: 110000,
    due_date: "2026-11-30",
    due_day: 30,
    frequency: "monthly",
    end_date: null,
    alert_days: 3,
    series_id: 3,
    source_bill_id: null,
    paid: 1,
    paid_at: null,
  },
];

const patched: Array<{ url: string; body: unknown }> = [];
const edited: Array<{ url: string; body: unknown }> = [];
const deleted: string[] = [];
const created: Array<{ url: string; body: unknown; headers: unknown }> = [];
let patchFailure: { status: number; error: string } | null = null;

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
  patchFailure = null;
  setSessionState("in");
  globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u === "/api/bills" && (!init || init.method === undefined)) {
      return ok(bills.map((bill) => ({ ...bill })));
    }
    const billMatch = u.match(/^\/api\/bills\/(\d+)$/);
    if (billMatch && init?.method === "PATCH") {
      if (patchFailure !== null) {
        return ok({ error: patchFailure.error }, patchFailure.status);
      }
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const bill = bills.find((b) => b.id === Number(billMatch[1]));
      // Pay/unpay/re-date bodies carry only paid and paid_on.
      if (Object.keys(body).every((key) => key === "paid" || key === "paid_on")) {
        patched.push({ url: u, body });
      } else {
        edited.push({ url: u, body });
      }
      return ok({ ...bill, ...body });
    }
    if (billMatch && init?.method === "DELETE") {
      deleted.push(u);
      return ok(null, 204);
    }
    if (u === "/api/bills" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      created.push({ url: u, body, headers: init.headers });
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
        <FinanceBillsPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("FinanceBillsPage", () => {
  it("renders the bills table with a back link and paid/unpaid status", async () => {
    stubFetch();
    renderPage();

    expect(await screen.findByRole("table", { name: "Bills" })).toBeDefined();
    expect(
      screen.getByRole("link", { name: "Back to finance" }).getAttribute("href"),
    ).toBe("/finance");

    const unpaidRow = screen.getByText("Meralco").closest("tr") as HTMLElement;
    expect(within(unpaidRow).getByText("Unpaid")).toBeDefined();

    // Paid rows show their payment day so the ledger can be checked.
    const paidRow = screen.getByText("Rent").closest("tr") as HTMLElement;
    expect(
      within(paidRow).getByText(/^Paid Oct 1(, 2026)?$/, { selector: "span" }),
    ).toBeDefined();
  });

  it("Mark paid asks for the paid-on day (today by default) and sends it", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Meralco");

    fireEvent.click(
      screen.getByRole("button", { name: "Mark paid for Meralco" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Mark Meralco paid" });
    const paidOn = within(dialog).getByLabelText(/^Paid on/) as HTMLInputElement;
    expect(paidOn.value).toBe(manilaToday());
    expect(paidOn.max).toBe(manilaToday());
    expect(patched).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole("button", { name: "Mark paid" }));

    await vi.waitFor(() => {
      expect(patched).toHaveLength(1);
    });
    expect(patched[0]).toEqual({
      url: "/api/bills/1",
      body: { paid: 1, paid_on: manilaToday() },
    });
    await vi.waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Mark Meralco paid" })).toBeNull(),
    );
  });

  it("an overdue bill offers a one-tap Use due date", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Meralco");

    fireEvent.click(
      screen.getByRole("button", { name: "Mark paid for Meralco" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Mark Meralco paid" });
    fireEvent.click(
      within(dialog).getByRole("button", { name: /^Use due date \(Oct 21/ }),
    );
    expect(
      (within(dialog).getByLabelText(/^Paid on/) as HTMLInputElement).value,
    ).toBe("2026-10-21");
    expect(within(dialog).getByText(/Counts in October/)).toBeDefined();
    fireEvent.submit(within(dialog).getByLabelText("Payment date form"));

    await vi.waitFor(() => expect(patched).toHaveLength(1));
    expect(patched[0].body).toEqual({ paid: 1, paid_on: "2026-10-21" });
  });

  it("does not offer Use due date before the bill is due", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-15T02:00:00Z"));
    stubFetch();
    renderPage();
    await screen.findByText("Meralco");

    fireEvent.click(
      screen.getByRole("button", { name: "Mark paid for Meralco" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Mark Meralco paid" });
    expect(
      (within(dialog).getByLabelText(/^Paid on/) as HTMLInputElement).value,
    ).toBe("2026-10-15");
    expect(
      within(dialog).queryByRole("button", { name: /^Use due date/ }),
    ).toBeNull();
  });

  it("refuses a paid-on day after today without patching", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Meralco");

    fireEvent.click(
      screen.getByRole("button", { name: "Mark paid for Meralco" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Mark Meralco paid" });
    fireEvent.change(within(dialog).getByLabelText(/^Paid on/), {
      target: { value: "2999-01-01" },
    });
    fireEvent.submit(within(dialog).getByLabelText("Payment date form"));

    expect(
      await within(dialog).findByText("Paid on cannot be after today."),
    ).toBeDefined();
    expect(patched).toHaveLength(0);
  });

  it("flags a paid bill with no date and lets the user set it", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("PLDT");

    const row = screen.getByText("PLDT").closest("tr") as HTMLElement;
    expect(within(row).getByText("Paid, date missing")).toBeDefined();
    fireEvent.click(
      within(row).getByRole("button", { name: "Set paid date for PLDT" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Set paid date for PLDT" });
    fireEvent.click(
      within(dialog).getByRole("button", { name: /^Use due date \(Nov 30/ }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Save date" }));

    await vi.waitFor(() => expect(patched).toHaveLength(1));
    // Only paid_on: re-dating never re-pays or spawns a new cycle.
    expect(patched[0]).toEqual({
      url: "/api/bills/3",
      body: { paid_on: "2026-11-30" },
    });
  });

  it("Mark unpaid confirms first and names the month it leaves", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Rent");

    fireEvent.click(screen.getByRole("button", { name: "Mark unpaid for Rent" }));
    const dialog = screen.getByRole("dialog", { name: "Mark Rent unpaid" });
    expect(
      within(dialog).getByText(
        `Mark unpaid? This removes the ${formatPeso(600000)} payment from October.`,
      ),
    ).toBeDefined();
    expect(patched).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Mark Rent unpaid" })).toBeNull();
    expect(patched).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Mark unpaid for Rent" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Mark Rent unpaid" })).getByRole(
        "button",
        { name: "Mark unpaid" },
      ),
    );
    await vi.waitFor(() => expect(patched).toHaveLength(1));
    expect(patched[0]).toEqual({ url: "/api/bills/2", body: { paid: 0 } });
  });

  it("shows edit and delete only on unpaid bills, and mark unpaid on paid bills", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Meralco");

    const open = screen.getByText("Meralco").closest("tr") as HTMLElement;
    expect(
      within(open).getByRole("button", { name: "Edit Meralco" }),
    ).toBeDefined();
    expect(
      within(open).getByRole("button", { name: "Delete Meralco" }),
    ).toBeDefined();
    expect(
      within(open).getByRole("button", { name: "Mark paid for Meralco" }),
    ).toBeDefined();

    const settled = screen.getByText("Rent").closest("tr") as HTMLElement;
    expect(
      within(settled).getByRole("button", { name: "Mark unpaid for Rent" }),
    ).toBeDefined();
    expect(
      within(settled).queryByRole("button", { name: "Edit Rent" }),
    ).toBeNull();
    expect(
      within(settled).queryByRole("button", { name: "Delete Rent" }),
    ).toBeNull();
  });

  it("edits a bill and sends a cleared end date as null", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Meralco");

    fireEvent.click(screen.getByRole("button", { name: "Edit Meralco" }));
    const dialog = screen.getByRole("dialog", { name: "Edit Meralco" });
    expect(
      (
        within(dialog).getByLabelText(
          "Bill amount in pesos",
        ) as HTMLInputElement
      ).value,
    ).toBe("2500");
    fireEvent.change(within(dialog).getByLabelText("Bill amount in pesos"), {
      target: { value: "275" },
    });
    fireEvent.change(within(dialog).getByLabelText(/^Ends on/), {
      target: { value: "" },
    });
    fireEvent.submit(within(dialog).getByLabelText("Edit bill form"));

    await vi.waitFor(() => expect(edited).toHaveLength(1));
    expect(edited[0]).toEqual({
      url: "/api/bills/1",
      body: {
        name: "Meralco",
        amount_cents: 27500,
        due_date: "2026-10-21",
        frequency: "weekly",
        end_date: null,
        alert_days: 5,
      },
    });
  });

  it("deletes an unpaid bill after confirmation", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Meralco");

    fireEvent.click(screen.getByRole("button", { name: "Delete Meralco" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Meralco" });
    // The record is named in the title and its amount appears in the message.
    expect(
      within(dialog).getByText(
        "This ₱2500 unpaid occurrence will be removed. A recurring bill will not create its next occurrence.",
      ),
    ).toBeDefined();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete bill" }));
    await vi.waitFor(() => expect(deleted).toEqual(["/api/bills/1"]));
  });

  it("renders the schedule and alert lead time in the table", async () => {
    stubFetch();
    renderPage();

    const row = (await screen.findByText("Meralco")).closest(
      "tr",
    ) as HTMLElement;
    expect(within(row).getByText("2026-10-21")).toBeDefined();
    expect(within(row).getByText("Weekly")).toBeDefined();
    expect(within(row).getByText("until 2026-11-25")).toBeDefined();
    expect(within(row).getByText("5 days")).toBeDefined();
  });

  it("adds a bill with due date, repeat, end date, and alert days", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Meralco");

    fireEvent.click(screen.getByRole("button", { name: "Add bill" }));
    const dialog = screen.getByRole("dialog", { name: "Add bill" });
    const form = within(dialog).getByLabelText(
      "Add bill form",
    ) as HTMLFormElement;

    for (const label of [
      "Bill name",
      "Amount (₱)",
      "Due date",
      "Repeats",
      "Ends on (optional)",
      "Alert days",
    ]) {
      expect(within(form).getByText(label)).toBeDefined();
    }
    // Recurring fields carry their binding-spec hints.
    expect(within(form).getByText("How often this bill repeats.")).toBeDefined();
    expect(
      within(form).getByText("Stop generating occurrences after this date."),
    ).toBeDefined();
    expect(
      within(form).getByText("Days before the due date to alert."),
    ).toBeDefined();

    fireEvent.change(form.querySelector('input[name="name"]') as HTMLInputElement, {
      target: { value: "Water" },
    });
    fireEvent.change(
      form.querySelector('input[name="amount"]') as HTMLInputElement,
      { target: { value: "150" } },
    );
    fireEvent.change(within(form).getByLabelText("Due date"), {
      target: { value: "2026-11-20" },
    });
    // Hints join the accessible names, so queries match the label prefixes.
    fireEvent.change(within(form).getByLabelText(/^Repeats/), {
      target: { value: "weekly" },
    });
    fireEvent.change(within(form).getByLabelText(/^Ends on/), {
      target: { value: "2026-12-31" },
    });
    fireEvent.change(within(form).getByLabelText(/^Alert days/), {
      target: { value: "6" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "5 days" }));
    expect(
      (within(form).getByLabelText(/^Alert days/) as HTMLInputElement).value,
    ).toBe("5");
    fireEvent.submit(form);

    await vi.waitFor(() => {
      expect(created).toHaveLength(1);
    });
    expect(created[0].url).toBe("/api/bills");
    expect(created[0].body).toEqual({
      name: "Water",
      amount_cents: 15000,
      due_date: "2026-11-20",
      frequency: "weekly",
      end_date: "2026-12-31",
      alert_days: 5,
    });
  });

  it("rejects an end date before the due date without posting", async () => {
    stubFetch();
    renderPage();
    await screen.findByText("Meralco");

    fireEvent.click(screen.getByRole("button", { name: "Add bill" }));
    const dialog = screen.getByRole("dialog", { name: "Add bill" });
    const form = within(dialog).getByLabelText(
      "Add bill form",
    ) as HTMLFormElement;

    fireEvent.change(form.querySelector('input[name="name"]') as HTMLInputElement, {
      target: { value: "Water" },
    });
    fireEvent.change(
      form.querySelector('input[name="amount"]') as HTMLInputElement,
      { target: { value: "150" } },
    );
    fireEvent.change(within(form).getByLabelText("Due date"), {
      target: { value: "2026-12-01" },
    });
    fireEvent.change(within(form).getByLabelText(/^Ends on/), {
      target: { value: "2026-11-30" },
    });
    fireEvent.submit(form);

    expect(
      await screen.findByText("End date must be on or after the due date."),
    ).toBeDefined();
    expect(created).toHaveLength(0);
  });

  it("shows an error when unpaying after the next cycle is paid", async () => {
    stubFetch();
    patchFailure = {
      status: 400,
      error: "cannot unpay after the next cycle is paid",
    };
    renderPage();
    await screen.findByText("Rent");

    fireEvent.click(screen.getByRole("button", { name: "Mark unpaid for Rent" }));
    const dialog = screen.getByRole("dialog", { name: "Mark Rent unpaid" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Mark unpaid" }));

    expect(
      await within(dialog).findByText("cannot unpay after the next cycle is paid"),
    ).toBeDefined();
  });
});
