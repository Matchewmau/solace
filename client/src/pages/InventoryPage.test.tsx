import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import InventoryPage from "./InventoryPage";
import { adjustmentDelta, isLowStock } from "../api/stock";
import { setSessionState } from "../lib/auth";
import type { StockItem, StockMovement } from "../api/stock";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setSessionState("unknown");
});

const items: StockItem[] = [
  {
    id: 1,
    name: "Milk",
    unit: "ml",
    qty: 45,
    low_threshold: 10,
    price_cents: 250,
  },
  { id: 2, name: "Ice", unit: "", qty: 0, low_threshold: 0, price_cents: 0 },
];

const posted: Array<{ url: string; body: unknown }> = [];

function ok(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as Response;
}

function stubFetch() {
  posted.length = 0;
  globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u === "/api/stock_items" && (!init || init.method === undefined)) {
      return ok(items);
    }
    if (u.startsWith("/api/stock_movements?stock_item_id=")) {
      const id = Number(u.split("=").at(-1));
      const rows: StockMovement[] = [
        { id: 9, stock_item_id: id, delta: -5, reason: "waste", created_at: "2026-10-13 10:00:00" },
      ];
      return ok(rows);
    }
    if (u === "/api/stock_movements" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as {
        stock_item_id: number;
        delta: number;
        reason: string;
      };
      posted.push({ url: u, body });
      return ok(
        { id: 10, ...body, created_at: "2026-10-13 11:00:00" },
        201,
      );
    }
    throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
  }) as typeof fetch;
}

function renderInventory() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <InventoryPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

/** The StatChip container whose label text is `label`. */
function chip(label: string): HTMLElement {
  return screen.getByText(label).closest("div") as HTMLElement;
}

/** The stock table row whose Item cell reads `name`. */
function row(name: string): HTMLElement {
  return screen.getByText(name).closest("tr") as HTMLElement;
}

/** Opens a row's "More" menu (Count / History / Edit / Delete live there). */
function openMore(name: string): HTMLElement {
  fireEvent.click(
    screen.getByRole("button", { name: `More actions for ${name}` }),
  );
  return screen.getByRole("menu", { name: `More actions for ${name}` });
}

/** Clicks one explicit row movement action and returns the opened dialog. */
function openMovementDialog(
  name: string,
  action: "Add" | "Use" | "Count" = "Add",
): Promise<HTMLElement> {
  if (action === "Count") {
    fireEvent.click(
      within(openMore(name)).getByRole("menuitem", { name: `Count ${name}` }),
    );
  } else {
    fireEvent.click(screen.getByRole("button", { name: `${action} ${name}` }));
  }
  return screen.findByRole("dialog", { name: `Record movement — ${name}` });
}

function submitMovement(dialog: HTMLElement, name: string) {
  fireEvent.submit(
    within(dialog).getByLabelText(`Record movement for ${name}`).closest(
      "form",
    ) as HTMLFormElement,
  );
}

describe("stock helpers (pure)", () => {
  it("isLowStock flags qty == threshold (boundary) and below, not above", () => {
    expect(isLowStock({ qty: 5, low_threshold: 5 })).toBe(true);
    expect(isLowStock({ qty: 2, low_threshold: 5 })).toBe(true);
    expect(isLowStock({ qty: 6, low_threshold: 5 })).toBe(false);
  });

  it("adjustmentDelta computes newCount - currentQty", () => {
    expect(adjustmentDelta(45, 100)).toBe(55);
    expect(adjustmentDelta(100, 30)).toBe(-70);
  });
});

describe("InventoryPage with mocked data", () => {
  it("renders total value, low stock, and items chips from the fixtures", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    // 45 × ₱2.50 = ₱112.50; Ice is free.
    expect(within(chip("Total value")).getByText("₱112.50")).toBeDefined();
    // Ice (0 <= 0) is the only low row.
    const low = within(chip("Running low")).getByText("1");
    expect(low.className).toContain("text-danger");
    expect(within(chip("Items")).getByText("2")).toBeDefined();
  });

  it("search narrows the stock rows by name", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    fireEvent.change(screen.getByLabelText("Search stock"), {
      target: { value: "mil" },
    });
    expect(screen.getByText("Milk")).toBeDefined();
    expect(screen.queryByText("Ice")).toBeNull();

    fireEvent.change(screen.getByLabelText("Search stock"), {
      target: { value: "zzz" },
    });
    expect(screen.queryByText("Milk")).toBeNull();
    expect(screen.getByText("No items match your search.")).toBeDefined();
  });

  it("shows a danger Low stock badge and tint on low rows and an ok In stock badge otherwise", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    const milkRow = row("Milk");
    const okBadge = within(milkRow).getByText("In stock");
    expect(okBadge.className).toContain("text-ok");
    expect(within(milkRow).queryByText("Low stock")).toBeNull();
    expect(milkRow.className).not.toContain("bg-danger-tint");

    const iceRow = row("Ice");
    const lowBadge = within(iceRow).getByText("Low stock");
    expect(lowBadge.className).toContain("text-danger");
    expect(iceRow.className).toContain("bg-danger-tint");
  });

  it("lists low items first and can filter to low stock only", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    // Ice (low) sorts above Milk even though the server sent Milk first.
    const names = Array.from(document.querySelectorAll("tbody tr")).map(
      (tr) => tr.querySelector("td")?.textContent,
    );
    expect(names).toEqual(["Ice", "Milk"]);

    fireEvent.click(screen.getByRole("button", { name: "Low stock (1)" }));
    expect(screen.queryByText("Milk")).toBeNull();
    expect(screen.getByText("Ice")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "All items" }));
    expect(screen.getByText("Milk")).toBeDefined();
  });

  it("keeps only Add and Use visible and moves the rest into an accessible More menu", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    const milk = row("Milk");
    expect(within(milk).getByRole("button", { name: "Add Milk" })).toBeDefined();
    expect(within(milk).getByRole("button", { name: "Use Milk" })).toBeDefined();
    expect(screen.queryByLabelText("Count Milk")).toBeNull();
    expect(screen.queryByLabelText("Edit Milk")).toBeNull();
    expect(screen.queryByLabelText("Delete Milk")).toBeNull();

    const trigger = screen.getByRole("button", { name: "More actions for Milk" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    const menu = openMore("Milk");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(
      within(menu).getAllByRole("menuitem").map((item) => item.getAttribute("aria-label")),
    ).toEqual(["Count Milk", "Show history for Milk", "Edit Milk", "Delete Milk"]);
    // Focus moves into the menu; arrow keys walk the items.
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Count Milk");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Show history for Milk",
    );

    // Escape closes and returns focus to the trigger.
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // An outside press closes it too.
    openMore("Milk");
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("drops the quick −1/+1 buttons and inline movement forms", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    expect(screen.queryByLabelText("Waste one Milk")).toBeNull();
    expect(screen.queryByLabelText("Restock one Milk")).toBeNull();
    expect(screen.queryByLabelText("Deliver Milk")).toBeNull();
    expect(screen.queryByLabelText("Waste Milk")).toBeNull();
    expect(screen.queryByLabelText("Set count Milk")).toBeNull();
  });

  it("records a Delivery through the movement dialog as +qty", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    const dialog = await openMovementDialog("Milk", "Add");
    // Movement fields expose unit-aware, reason-aware hints.
    expect(
      within(dialog).getByText("Add stock, use, waste, or correct the count."),
    ).toBeDefined();
    expect(within(dialog).getByText("Amount added, in ml")).toBeDefined();
    expect(
      within(dialog).getByText("Optional detail for the history entry."),
    ).toBeDefined();
    // Delivery is the default movement type.
    fireEvent.change(within(dialog).getByLabelText("Quantity"), {
      target: { value: "2" },
    });
    submitMovement(dialog, "Milk");

    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });
    expect(posted[0].body).toEqual({
      stock_item_id: 1,
      delta: 2,
      reason: "delivery",
    });
  });

  it("shows unit-aware quantity hints without a dangling unit clause when the item has no unit", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Ice");

    const dialog = await openMovementDialog("Ice", "Add");
    expect(within(dialog).getByText("Amount added")).toBeDefined();
    expect(within(dialog).queryByText(/, in /)).toBeNull();
  });

  it("records a Waste through the movement dialog as −qty", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    const dialog = await openMovementDialog("Milk");
    fireEvent.change(within(dialog).getByLabelText("Movement type"), {
      target: { value: "waste" },
    });
    expect(within(dialog).getByText("Amount wasted, in ml")).toBeDefined();
    fireEvent.change(within(dialog).getByLabelText("Quantity"), {
      target: { value: "3" },
    });
    submitMovement(dialog, "Milk");

    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });
    expect(posted[0].body).toEqual({
      stock_item_id: 1,
      delta: -3,
      reason: "waste",
    });
  });

  it("records Set count as the computed adjustment delta", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    const dialog = await openMovementDialog("Milk");
    fireEvent.change(within(dialog).getByLabelText("Movement type"), {
      target: { value: "adjustment" },
    });
    expect(within(dialog).getByText("New counted total, in ml")).toBeDefined();
    fireEvent.change(within(dialog).getByLabelText("Quantity"), {
      target: { value: "100" },
    });
    submitMovement(dialog, "Milk");

    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });
    // Milk starts at 45, so a target of 100 records +55.
    expect(posted[0].body).toEqual({
      stock_item_id: 1,
      delta: 55,
      reason: "adjustment",
    });
  });

  it("row History link points at the dedicated history route", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    // The inline history section moved to /inventory/history (own page);
    // the row keeps a plain link there.
    const link = within(openMore("Milk")).getByRole("menuitem", {
      name: "Show history for Milk",
    });
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/inventory/history?item=1");
    expect(screen.queryByLabelText("History for Milk")).toBeNull();
  });

  it("gives every More menu item a 44px touch target", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    for (const item of within(openMore("Milk")).getAllByRole("menuitem")) {
      expect(item.className).toContain("min-h-11");
    }
    expect(
      screen.getByRole("button", { name: "More actions for Milk" }).className,
    ).toContain("min-h-11");
  });

  it("labels the stock action Add and the movement option Add stock", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    expect(screen.getByRole("button", { name: "Add Milk" })).toBeDefined();
    const dialog = await openMovementDialog("Milk");
    expect(
      (within(dialog).getByLabelText("Movement type") as HTMLSelectElement).selectedOptions[0].textContent,
    ).toBe("Add stock");
  });

  it("previews the resulting stock and refuses to go negative", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    const dialog = await openMovementDialog("Milk");
    fireEvent.change(within(dialog).getByLabelText("Quantity"), { target: { value: "2" } });
    expect(within(dialog).getByText("After saving: 47 ml")).toBeDefined();

    fireEvent.change(within(dialog).getByLabelText("Movement type"), { target: { value: "used" } });
    fireEvent.change(within(dialog).getByLabelText("Quantity"), { target: { value: "50" } });
    expect(within(dialog).getByText("Only 45 ml in stock.")).toBeDefined();
    submitMovement(dialog, "Milk");
    expect(posted).toHaveLength(0);
  });

  it("shows Unit price and Value columns matching the Total value chip", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    expect(screen.getByRole("columnheader", { name: "Unit price" })).toBeDefined();
    expect(screen.getByRole("columnheader", { name: "Value" })).toBeDefined();
    const milk = row("Milk");
    expect(within(milk).getByText("₱2.50")).toBeDefined();
    expect(within(milk).getByText("₱112.50")).toBeDefined();
  });

  it("shows the current quantity read-only in the edit dialog", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    openMore("Milk");
    fireEvent.click(screen.getByLabelText("Edit Milk"));
    const dialog = await screen.findByRole("dialog", { name: "Edit Milk" });
    // Prefix query keeps the qty/unit read-out; the appended sentence
    // explains that quantity changes only through Add, Use, or Count.
    expect(
      within(dialog).getByText(/^Current quantity: 45 ml\. Quantity changes/),
    ).toBeDefined();
    expect(
      within(dialog).getByText(
        "Current quantity: 45 ml. Quantity changes through Add, Use, or Count.",
      ),
    ).toBeDefined();
    expect(dialog.querySelector('input[name="qty"]')).toBeNull();
  });
});

describe("InventoryPage add-item dialog (review fix wave)", () => {
  it("POSTs name/unit/qty/threshold without an auth header", async () => {
    const created: Array<{ url: string; body: unknown; headers: unknown }> = [];
    setSessionState("in");
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u === "/api/stock_items" && (!init || init.method === undefined)) {
        return ok(items);
      }
      if (u === "/api/stock_items" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        created.push({ url: u, body, headers: init.headers });
        return ok({ id: 99, ...body }, 201);
      }
      if (u.startsWith("/api/stock_movements?stock_item_id=")) {
        return ok([]);
      }
      throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
    }) as typeof fetch;
    renderInventory();
    await screen.findByText("Milk");

    fireEvent.click(screen.getByRole("button", { name: "Add item" }));
    const dialog = await screen.findByRole("dialog", { name: "Add stock item" });
    const form = within(dialog)
      .getByLabelText("Add stock item form")
      .closest("form") as HTMLFormElement;
    fireEvent.change(within(dialog).getByLabelText("Item name"), {
      target: { value: "Sugar" },
    });
    fireEvent.change(
      form.querySelector('select[name="unit"]') as HTMLSelectElement,
      { target: { value: "g" } },
    );
    fireEvent.change(within(dialog).getByLabelText("Starting quantity"), {
      target: { value: "500" },
    });
    fireEvent.change(within(dialog).getByLabelText("Price per unit in pesos"), {
      target: { value: "15" },
    });
    fireEvent.change(within(dialog).getByLabelText("Low-stock threshold"), {
      target: { value: "50" },
    });
    fireEvent.submit(form);

    await vi.waitFor(() => {
      expect(created).toHaveLength(1);
    });
    expect(created[0].url).toBe("/api/stock_items");
    expect(created[0].body).toEqual({
      name: "Sugar",
      unit: "g",
      qty: 500,
      low_threshold: 50,
      price_cents: 1500,
    });
    const sentHeaders = new Headers(created[0].headers as HeadersInit);
    expect(sentHeaders.get("content-type")).toBe("application/json");
    expect([...sentHeaders.keys()]).toEqual(["content-type"]);
  });

  it("opens from the empty list (fresh DB)", async () => {
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u === "/api/stock_items" && (!init || init.method === undefined)) {
        return ok([]);
      }
      throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
    }) as typeof fetch;
    renderInventory();
    await screen.findByText("No stock items yet");

    fireEvent.click(screen.getByRole("button", { name: "Add item" }));
    const dialog = await screen.findByRole("dialog", { name: "Add stock item" });
    expect(within(dialog).getByLabelText("Add stock item form")).toBeDefined();
  });

  it("succeeds with an empty unit", async () => {
    const created: Array<{ url: string; body: unknown }> = [];
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u === "/api/stock_items" && (!init || init.method === undefined)) {
        return ok(items);
      }
      if (u === "/api/stock_items" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        created.push({ url: u, body });
        return ok({ id: 99, ...body }, 201);
      }
      if (u.startsWith("/api/stock_movements?stock_item_id=")) {
        return ok([]);
      }
      throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
    }) as typeof fetch;
    renderInventory();
    await screen.findByText("Milk");

    fireEvent.click(screen.getByRole("button", { name: "Add item" }));
    const dialog = await screen.findByRole("dialog", { name: "Add stock item" });
    const form = within(dialog)
      .getByLabelText("Add stock item form")
      .closest("form") as HTMLFormElement;
    // Unit is optional on add, matching the edit dialog and server.
    expect(
      (form.querySelector('select[name="unit"]') as HTMLSelectElement).required,
    ).toBe(false);
    fireEvent.change(within(dialog).getByLabelText("Item name"), {
      target: { value: "Beans" },
    });
    fireEvent.submit(form);

    await vi.waitFor(() => {
      expect(created).toHaveLength(1);
    });
    expect(created[0].body).toEqual({
      name: "Beans",
      unit: "",
      qty: 0,
      low_threshold: 0,
      price_cents: 0,
    });
  });
});

describe("InventoryPage price, edit, delete, restock (Task 8)", () => {
  const requests: Array<{ method: string; url: string; body: unknown }> = [];
  let store: StockItem[];
  let movements: StockMovement[];

  function stubInventoryApi() {
    requests.length = 0;
    store = [
      { id: 1, name: "Milk", unit: "ml", qty: 45, low_threshold: 10, price_cents: 250 },
      { id: 2, name: "Ice", unit: "", qty: 0, low_threshold: 0, price_cents: 7000 },
      { id: 3, name: "Sugar", unit: "g", qty: 100, low_threshold: 5, price_cents: 0 },
    ];
    movements = [
      { id: 9, stock_item_id: 1, delta: -5, reason: "waste", created_at: "2026-10-13 10:00:00" },
    ];
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (u === "/api/stock_items" && method === "GET") {
        return ok(store);
      }
      if (u.startsWith("/api/stock_movements?stock_item_id=")) {
        const id = Number(u.split("=").at(-1));
        return ok(movements.filter((m) => m.stock_item_id === id));
      }
      if (u === "/api/stock_movements" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as {
          stock_item_id: number;
          delta: number;
          reason: StockMovement["reason"];
        };
        requests.push({ method, url: u, body });
        const row: StockMovement = {
          id: 100 + movements.length,
          ...body,
          created_at: "2026-10-14 09:30:00",
        };
        movements.push(row);
        return ok(row, 201);
      }
      const patchMatch = u.match(/^\/api\/stock_items\/(\d+)$/);
      if (patchMatch && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        requests.push({ method, url: u, body });
        const id = Number(patchMatch[1]);
        store = store.map((item) => (item.id === id ? { ...item, ...body } : item));
        return ok(store.find((item) => item.id === id));
      }
      if (patchMatch && method === "DELETE") {
        const id = Number(patchMatch[1]);
        requests.push({ method, url: u, body: null });
        if (movements.some((m) => m.stock_item_id === id)) {
          return {
            ok: false,
            status: 400,
            json: async () => ({ error: "stock item has movements" }),
          } as Response;
        }
        store = store.filter((item) => item.id !== id);
        return { ok: true, status: 204, json: async () => ({}) } as Response;
      }
      throw new Error(`unexpected fetch ${u} ${method}`);
    }) as typeof fetch;
  }

  it("sums qty × price into the Total value chip (formatPeso)", async () => {
    stubInventoryApi();
    renderInventory();
    await screen.findByText("Milk");

    // 45 × ₱2.50 = ₱112.50 (Ice and Sugar carry no price).
    expect(within(chip("Total value")).getByText("₱112.50")).toBeDefined();
  });

  it("edit dialog saves name/price/unit/threshold and never edits qty", async () => {
    stubInventoryApi();
    renderInventory();
    await screen.findByText("Milk");

    openMore("Milk");
    fireEvent.click(screen.getByLabelText("Edit Milk"));
    const dialog = await screen.findByRole("dialog", { name: "Edit Milk" });
    // qty is not directly editable: no qty/count field inside the dialog.
    expect(dialog.querySelector('input[name="qty"]')).toBeNull();
    expect(dialog.querySelector('input[name="count"]')).toBeNull();

    fireEvent.change(within(dialog).getByLabelText("Item name"), {
      target: { value: "Oat Milk" },
    });
    fireEvent.change(within(dialog).getByLabelText("Price per unit in pesos"), {
      target: { value: "3.75" },
    });
    fireEvent.change(within(dialog).getByLabelText("Unit"), {
      target: { value: "L" },
    });
    fireEvent.change(within(dialog).getByLabelText("Low-stock threshold"), {
      target: { value: "5" },
    });
    fireEvent.submit(within(dialog).getByLabelText("Edit Milk form").closest("form") as HTMLFormElement);

    await vi.waitFor(() => {
      expect(requests).toHaveLength(1);
    });
    expect(requests[0]).toEqual({
      method: "PATCH",
      url: "/api/stock_items/1",
      body: { name: "Oat Milk", unit: "L", low_threshold: 5, price_cents: 375 },
    });
    expect("qty" in (requests[0].body as Record<string, unknown>)).toBe(false);

    // Saved values render back: the name on the row, the new price in Total value.
    expect(await screen.findByText("Oat Milk")).toBeDefined();
    await vi.waitFor(() => {
      expect(within(chip("Total value")).getByText("₱168.75")).toBeDefined();
    });
  });

  it("delete removes an item with no history", async () => {
    stubInventoryApi();
    renderInventory();
    await screen.findByText("Sugar");

    openMore("Sugar");
    fireEvent.click(screen.getByLabelText("Delete Sugar"));
    fireEvent.click(await screen.findByLabelText("Confirm delete Sugar"));

    await vi.waitFor(() => {
      expect(requests).toContainEqual({
        method: "DELETE",
        url: "/api/stock_items/3",
        body: null,
      });
    });
    await vi.waitFor(() => {
      expect(screen.queryByText("Sugar")).toBeNull();
    });
  });

  it("delete blocked by history shows the server message", async () => {
    stubInventoryApi();
    renderInventory();
    await screen.findByText("Milk");

    openMore("Milk");
    fireEvent.click(screen.getByLabelText("Delete Milk"));
    fireEvent.click(await screen.findByLabelText("Confirm delete Milk"));

    expect(await screen.findByText(/stock item has movements/)).toBeDefined();
    // The row stays: nothing was deleted.
    expect(screen.getByText("Milk")).toBeDefined();
  });

  it("edit saves a row with empty unit without requiring one", async () => {
    stubInventoryApi();
    renderInventory();
    await screen.findByText("Ice");

    openMore("Ice");
    fireEvent.click(screen.getByLabelText("Edit Ice"));
    const dialog = await screen.findByRole("dialog", { name: "Edit Ice" });
    // Unit is optional: empty value submits fine.
    expect((within(dialog).getByLabelText("Unit") as HTMLSelectElement).required).toBe(false);
    fireEvent.change(within(dialog).getByLabelText("Item name"), {
      target: { value: "Crushed Ice" },
    });
    fireEvent.submit(within(dialog).getByLabelText("Edit Ice form").closest("form") as HTMLFormElement);

    await vi.waitFor(() => {
      expect(requests).toHaveLength(1);
    });
    expect(requests[0]).toEqual({
      method: "PATCH",
      url: "/api/stock_items/2",
      body: { name: "Crushed Ice", unit: "", low_threshold: 0, price_cents: 7000 },
    });
    expect(await screen.findByText("Crushed Ice")).toBeDefined();
  });

  it("edit rejects a fractional threshold without PATCHing", async () => {
    stubInventoryApi();
    renderInventory();
    await screen.findByText("Milk");

    openMore("Milk");
    fireEvent.click(screen.getByLabelText("Edit Milk"));
    const dialog = await screen.findByRole("dialog", { name: "Edit Milk" });
    fireEvent.change(within(dialog).getByLabelText("Low-stock threshold"), {
      target: { value: "5.5" },
    });
    fireEvent.submit(within(dialog).getByLabelText("Edit Milk form").closest("form") as HTMLFormElement);

    // Give the mutation a tick to (not) fire.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests).toHaveLength(0);
    // Dialog stays open for correction.
    expect(screen.getByRole("dialog", { name: "Edit Milk" })).toBeDefined();
  });
});

describe("InventoryPage standard unit pickers", () => {
  it("add dialog offers the standard units with spelled-out labels", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    fireEvent.click(screen.getByRole("button", { name: "Add item" }));
    const dialog = await screen.findByRole("dialog", { name: "Add stock item" });
    const unit = within(dialog).getByLabelText("Unit") as HTMLSelectElement;
    expect(unit.tagName).toBe("SELECT");
    const labels = Array.from(unit.querySelectorAll("option")).map((option) =>
      option.textContent?.trim(),
    );
    expect(labels[0]).toBe("No unit");
    expect(labels).toContain("g (grams)");
    expect(labels).toContain("ml (milliliters)");
    expect(labels).toContain("L (liters)");
    expect(labels).toContain("pack");
    expect(labels).toContain("bottle");
    // Defaults to no unit; the operator must pick one.
    expect(unit.value).toBe("");
  });

  it("edit dialog keeps a legacy non-standard unit selectable (no silent rewrite)", async () => {
    const legacy: StockItem = {
      id: 7,
      name: "Sprite",
      unit: "3333",
      qty: 9,
      low_threshold: 0,
      price_cents: 0,
    };
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u === "/api/stock_items" && (!init || init.method === undefined)) {
        return ok([legacy]);
      }
      throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
    }) as typeof fetch;
    renderInventory();
    await screen.findByText("Sprite");

    openMore("Sprite");
    fireEvent.click(screen.getByLabelText("Edit Sprite"));
    const dialog = await screen.findByRole("dialog", { name: "Edit Sprite" });
    const unit = within(dialog).getByLabelText("Unit") as HTMLSelectElement;
    expect(unit.tagName).toBe("SELECT");
    expect(unit.value).toBe("3333");
  });

  it("shows stored units in their standard short form", async () => {
    const oreo: StockItem = {
      id: 8,
      name: "Oreo",
      unit: "Pack",
      qty: 3,
      low_threshold: 0,
      price_cents: 0,
    };
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u === "/api/stock_items" && (!init || init.method === undefined)) {
        return ok([oreo]);
      }
      throw new Error(`unexpected fetch ${u} ${init?.method ?? "GET"}`);
    }) as typeof fetch;
    renderInventory();
    await screen.findByText("Oreo");

    expect(await screen.findByText("pack")).toBeDefined();
    expect(screen.queryByText("Pack")).toBeNull();
  });
});

describe("InventoryPage kitchen stock actions (Task 5)", () => {
  it("offers explicit Add, Use, and Count actions without recipe links", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    expect(
      screen.getByRole("button", { name: "Add Milk" }),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Use Milk" })).toBeDefined();
    expect(
      within(openMore("Milk")).getByRole("menuitem", { name: "Count Milk" }),
    ).toBeDefined();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    // Inventory is independent from the menu: no recipe-derived column,
    // sync control, or used-in note anywhere on the page or in the dialog.
    expect(
      screen.queryByRole("columnheader", { name: "Used in" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Sync from recipes" }),
    ).toBeNull();
    const countDialog = await openMovementDialog("Milk", "Count");
    expect(within(countDialog).queryByText(/Used in:/)).toBeNull();
    expect(within(countDialog).queryByText("Spanish Latte")).toBeNull();
    expect(
      (within(countDialog).getByLabelText("Movement type") as HTMLSelectElement)
        .value,
    ).toBe("adjustment");
  });

  it("Use presets the used reason and sends the Cafe/Food note with -qty", async () => {
    stubFetch();
    renderInventory();
    await screen.findByText("Milk");

    const dialog = await openMovementDialog("Milk", "Use");
    expect(
      (within(dialog).getByLabelText("Movement type") as HTMLSelectElement)
        .value,
    ).toBe("used");
    fireEvent.change(within(dialog).getByLabelText("Quantity"), {
      target: { value: "2" },
    });
    fireEvent.change(within(dialog).getByLabelText("Used for"), {
      target: { value: "2 Spanish Lattes" },
    });
    submitMovement(dialog, "Milk");

    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });
    expect(posted[0].body).toEqual({
      stock_item_id: 1,
      delta: -2,
      reason: "used",
      note: "2 Spanish Lattes",
    });
  });

});
