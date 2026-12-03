/**
 * POS multi-order state (Zustand).
 *
 * Open rail tabs carry temporary local labels (`Order #<tempNo>`) that are
 * never posted to /api/sales. Pressing Done POSTs once and binds the tab to
 * its database daily number (`Order #<daily_seq>`, allocated per Manila business date
 * inside the sale transaction) plus the returned sale.
 *
 * Tabs persist to localStorage with the Manila business date. A stored date older than
 * today starts a fresh day (single empty temp); empty temps (no lines, no
 * sale) are reaped on load and whenever a new order is added, so mistaken
 * empties never POST and never accumulate.
 *
 * The open rail carries its Manila business day in `day`. If the day turns while a tab is
 * open, the first write resets the rail to one fresh temp and raises
 * `rolloverCue` (cleared by `dismissRolloverCue`), so the POS can explain the
 * reset. Tabs holding an unpaid, unvoided server sale survive the rollover
 * (on load and on the guarded write) with `fromDay` set to their original
 * business day, so a tab left open overnight can still be settled; their
 * server-owned daily numbers are never touched. Brand-new carts that never
 * posted still reset.
 *
 * Every order carries a stable `clientKey` (idempotency key, sent as
 * `client_key` on POST /api/sales) so a Retry after a dropped connection can
 * never create a duplicate sale. It persists with the order and rotates once
 * a sale binds (completeOrder) or a posted tab is cleared, so a key that
 * already produced a sale is never reused for a different order. A `storage` event from another same-device tab replaces the rail
 * (orders + active tab); snapshots carry `day` and an identical write is
 * skipped, so tabs reconcile without echoing each other.
 *
 * Checkout payload stays exactly {payment, items, paid} — order lines hold
 * menu_item_id + variant + qty (variant null when the tap chose none). Line
 * identity is item plus variant, so Fried and Steamed are separate lines.
 * completeOrder is the single open→done
 * transition (binds dailySeq + label); it never overwrites a done order.
 * updateSale refreshes the locked receipt after unpaid edits (PUT items)
 * or Mark unpaid (PATCH paid) — paid-off never reopens the tab.
 * reopenForEdit flips a done-but-unpaid tab back to open (sale kept for
 * the re-Done PUT); discardEmpty drops a never-posted empty tab locally.
 * openSaleTab binds an existing server sale (fetched by id, e.g. from the
 * Today page) onto a done holding tab so its Details Mark paid button stays
 * reachable — the only settlement path for orphaned unpaid sales with no
 * open tab. Reopening an already-held sale just selects its tab.
 */
import { create, type StateCreator } from "zustand";
import type { MenuItem } from "../api/menu";
import { manilaToday, type PaymentMethod, type Sale } from "../api/sales";

export interface OrderLine {
  menu_item_id: number;
  /** Chosen variant; null when the item has no choices. */
  variant: string | null;
  qty: number;
}

export type OrderStatus = "open" | "done";

export interface Order {
  key: string;
  label: string;
  lines: OrderLine[];
  payment: PaymentMethod;
  status: OrderStatus;
  sale: Sale | null;
  /** Daily number bound at Done from sale.daily_seq; null while temporary. */
  dailySeq: number | null;
  /** Local temp number used for the open label only. */
  tempNo: number;
  /** Idempotency key for POST /api/sales; stable until a sale binds. */
  clientKey: string;
  /** Business day (YYYY-MM-DD) of a held sale carried over a day change. */
  fromDay?: string;
}

interface OrdersState {
  orders: Order[];
  activeKey: string;
  /** Manila business date (YYYY-MM-DD) the open rail belongs to. */
  day: string;
  /** Set when a stale day reset the rail; cleared by dismissRolloverCue. */
  rolloverCue: boolean;
  addOrder: () => void;
  closeOrder: (key: string) => void;
  setActive: (key: string) => void;
  addItem: (key: string, menuItemId: number, variant?: string | null) => void;
  setQty: (
    key: string,
    menuItemId: number,
    variant: string | null,
    qty: number,
  ) => void;
  removeLine: (key: string, menuItemId: number, variant: string | null) => void;
  setPayment: (key: string, payment: PaymentMethod) => void;
  clearOrder: (key: string) => void;
  completeOrder: (key: string, sale: Sale) => void;
  updateSale: (key: string, sale: Sale) => void;
  reopenForEdit: (key: string) => void;
  discardEmpty: (key: string) => void;
  openSaleTab: (sale: Sale) => void;
  dismissRolloverCue: () => void;
}

/** localStorage key for the persisted {orders, activeKey, utcDate} snapshot.
 * `utcDate` keeps its original name for stored-data compatibility; it now
 * holds the Manila business day (see lib/dates.ts). */
export const ORDERS_STORAGE_KEY = "solace:orders:v1";

/** Idempotency key shape accepted by the server (`client_key`). */
const CLIENT_KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** A fresh idempotency key: a UUID, or a random fallback without crypto. */
export function newClientKey(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // Insecure context or blocked crypto — fall through.
  }
  let key = `k${Date.now().toString(36)}`;
  while (key.length < 32) key += Math.random().toString(36).slice(2);
  return key.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
}

function createTempOrder(tempNo: number): Order {
  return {
    key: `order-${tempNo}`,
    label: `Order #${tempNo}`,
    lines: [],
    payment: "cash",
    status: "open",
    sale: null,
    dailySeq: null,
    tempNo,
    clientKey: newClientKey(),
  };
}

/**
 * Next temp number skips temp and bound numbers already in use, so a new
 * open tab never duplicates a visible bound label (Done daily 2, then New
 * order must not mint temp 2). No monotonic counter to persist.
 */
function nextTempNo(orders: Order[]): number {
  return (
    orders.reduce(
      (max, order) => Math.max(max, order.tempNo, order.dailySeq ?? 0),
      0,
    ) + 1
  );
}

/**
 * A tab bound to an unpaid, unvoided server sale — the receipt the cashier
 * still has to settle. These survive the business-day rollover.
 */
function isHeldSale(order: Order): boolean {
  return (
    order.sale !== null &&
    typeof order.sale.id === "number" &&
    order.sale.paid !== 1 &&
    order.sale.voided !== 1
  );
}

/** Business day of a sale from its Manila wall-time stamp, if readable. */
function saleDay(sale: Sale | null): string | null {
  const day = typeof sale?.created_at === "string" ? sale.created_at.slice(0, 10) : "";
  return DAY_PATTERN.test(day) ? day : null;
}

/** Held tabs carried into a new day, each flagged with its original day. */
function carryHeldOrders(orders: Order[], railDay: string): Order[] {
  return orders.filter(isHeldSale).map((order) => ({
    ...order,
    fromDay: order.fromDay ?? saleDay(order.sale) ?? railDay,
  }));
}

/** Never-posted empty tab: no lines and no sale. Never POSTed, safe to reap. */
function isEmptyTemp(order: Order): boolean {
  return order.lines.length === 0 && order.sale === null;
}

function updateLines(
  lines: OrderLine[],
  menuItemId: number,
  variant: string | null,
  apply: (qty: number | undefined) => number | undefined,
): OrderLine[] {
  const isTarget = (line: OrderLine) =>
    line.menu_item_id === menuItemId && line.variant === variant;
  const existing = lines.find(isTarget);
  const nextQty = apply(existing?.qty);
  if (nextQty === undefined) {
    return lines.filter((line) => !isTarget(line));
  }
  if (!existing) {
    return [...lines, { menu_item_id: menuItemId, variant, qty: nextQty }];
  }
  return lines.map((line) => (isTarget(line) ? { ...line, qty: nextQty } : line));
}

function editOrder(
  orders: Order[],
  key: string,
  edit: (order: Order) => Order,
): Order[] {
  return orders.map((order) => (order.key === key ? edit(order) : order));
}

function sanitizeOrder(raw: unknown): Order | null {
  if (typeof raw !== "object" || raw === null) return null;
  const source = raw as Record<string, unknown>;
  if (typeof source.key !== "string" || source.key === "") return null;
  if (typeof source.tempNo !== "number" || !Number.isInteger(source.tempNo)) {
    return null;
  }
  const lines = Array.isArray(source.lines)
    ? source.lines.flatMap((line) => {
        if (typeof line !== "object" || line === null) return [];
        const entry = line as Record<string, unknown>;
        if (
          typeof entry.menu_item_id !== "number" ||
          typeof entry.qty !== "number" ||
          !Number.isInteger(entry.qty) ||
          entry.qty < 1
        ) {
          return [];
        }
        return [
          {
            menu_item_id: entry.menu_item_id,
            variant:
              typeof entry.variant === "string" && entry.variant !== ""
                ? entry.variant
                : null,
            qty: entry.qty,
          },
        ];
      })
    : [];
  const sale =
    typeof source.sale === "object" && source.sale !== null
      ? (source.sale as Sale)
      : null;
  const status: OrderStatus =
    source.status === "done" && sale !== null ? "done" : "open";
  const dailySeq =
    typeof source.dailySeq === "number" && Number.isInteger(source.dailySeq)
      ? source.dailySeq
      : null;
  // Labels are fully derived (Order #<dailySeq|tempNo>); recompute so a
  // stale or tampered stored label can never disagree with the numbers.
  const label = `Order #${dailySeq ?? source.tempNo}`;
  const order: Order = {
    key: source.key,
    label,
    lines,
    payment: source.payment === "gcash" ? "gcash" : "cash",
    status,
    sale,
    dailySeq,
    tempNo: source.tempNo,
    // Pre-idempotency snapshots carry no key: mint one on load.
    clientKey:
      typeof source.clientKey === "string" &&
      CLIENT_KEY_PATTERN.test(source.clientKey)
        ? source.clientKey
        : newClientKey(),
  };
  if (typeof source.fromDay === "string" && DAY_PATTERN.test(source.fromDay)) {
    order.fromDay = source.fromDay;
  }
  return order;
}

/**
 * Parse a stored snapshot. Returns null when there is nothing usable:
 * missing/corrupt JSON, wrong version, or no surviving tabs after reaping
 * empty temps. A snapshot from an older business day keeps only tabs holding
 * an unpaid server sale (flagged `fromDay`) plus one fresh temp, with
 * `rolledOver: true`; with no held sales it is null (fresh day starts over).
 */
export function loadOrdersSnapshot(
  raw: string | null,
  today: string,
): { orders: Order[]; activeKey: string; rolledOver: boolean } | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const snapshot = parsed as Record<string, unknown>;
  if (snapshot.version !== 1 || typeof snapshot.utcDate !== "string") {
    return null;
  }
  if (!Array.isArray(snapshot.orders) || typeof snapshot.activeKey !== "string") {
    return null;
  }
  const sanitized = snapshot.orders
    .map(sanitizeOrder)
    .filter((order): order is Order => order !== null);
  if (snapshot.utcDate !== today) {
    const held = carryHeldOrders(sanitized, snapshot.utcDate);
    if (held.length === 0) return null;
    const fresh = createTempOrder(nextTempNo(held));
    return { orders: [...held, fresh], activeKey: fresh.key, rolledOver: true };
  }
  const kept = sanitized.filter((order) => !isEmptyTemp(order));
  if (kept.length === 0) return null;
  return {
    orders: kept,
    activeKey: kept.some((order) => order.key === snapshot.activeKey)
      ? (snapshot.activeKey as string)
      : kept[kept.length - 1].key,
    rolledOver: false,
  };
}

function readStoredSnapshot(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem(ORDERS_STORAGE_KEY);
  } catch {
    return null;
  }
}

function persistSnapshot(state: {
  orders: Order[];
  activeKey: string;
  day: string;
}): void {
  try {
    if (typeof localStorage === "undefined") return;
    const next = JSON.stringify({
      version: 1,
      utcDate: state.day,
      orders: state.orders,
      activeKey: state.activeKey,
    });
    // Skip identical writes so a cross-tab echo settles instead of bouncing.
    if (readStoredSnapshot() === next) return;
    localStorage.setItem(ORDERS_STORAGE_KEY, next);
  } catch {
    // Storage full or blocked — the POS keeps running in memory.
  }
}

function defaultOrdersState(): {
  orders: Order[];
  activeKey: string;
  rolledOver: boolean;
} {
  const fresh = createTempOrder(1);
  return { orders: [fresh], activeKey: fresh.key, rolledOver: false };
}

/**
 * The rail for a new business day, with the reset cue raised: held unpaid
 * sales carry over (flagged `fromDay`, numbers untouched) and one fresh temp
 * takes the next cart. The active held tab stays selected.
 */
function rolloverState(
  state: Pick<OrdersState, "orders" | "activeKey" | "day">,
): Pick<OrdersState, "orders" | "activeKey" | "day" | "rolloverCue"> {
  const held = carryHeldOrders(state.orders, state.day);
  const fresh = createTempOrder(nextTempNo(held));
  return {
    orders: [...held, fresh],
    activeKey: held.some((order) => order.key === state.activeKey)
      ? state.activeKey
      : fresh.key,
    day: manilaToday(),
    rolloverCue: true,
  };
}

const initial =
  loadOrdersSnapshot(readStoredSnapshot(), manilaToday()) ?? defaultOrdersState();

/**
 * Day-guard middleware: every write checks the rail's Manila business day first. When the
 * rail belongs to an older day, it first rolls over (held unpaid sales kept
 * with `fromDay`, one fresh empty temp, `day = manilaToday()`,
 * `rolloverCue: true`) and then applies the original write. A keyed edit
 * aimed at a dropped (never-posted) tab no-ops against the new rail —
 * intentional; the cue tells the owner why the cart reset.
 */
const withDayGuard =
  (config: StateCreator<OrdersState, [], []>): StateCreator<OrdersState, [], []> =>
  (set, get, api) => {
    const setWithDayGuard: typeof set = (
      partial:
        | OrdersState
        | Partial<OrdersState>
        | ((state: OrdersState) => OrdersState | Partial<OrdersState>),
      replace?: boolean,
    ) => {
      if (get().day !== manilaToday()) {
        set(rolloverState(get()));
      }
      if (replace === true) {
        set(partial as OrdersState, true);
      } else {
        set(partial);
      }
    };
    return config(setWithDayGuard, get, api);
  };

const createOrdersState: StateCreator<OrdersState, [], []> = (set) => ({
  orders: initial.orders,
  activeKey: initial.activeKey,
  day: manilaToday(),
  rolloverCue: initial.rolledOver,
  addOrder: () =>
    set((state) => {
      const kept = state.orders.filter((order) => !isEmptyTemp(order));
      const order = createTempOrder(nextTempNo(kept));
      return { orders: [...kept, order], activeKey: order.key };
    }),
  closeOrder: (key) =>
    set((state) => {
      const remaining = state.orders.filter((order) => order.key !== key);
      if (remaining.length === 0) {
        const fresh = createTempOrder(nextTempNo(remaining));
        return { orders: [fresh], activeKey: fresh.key };
      }
      return {
        orders: remaining,
        activeKey:
          state.activeKey === key
            ? remaining[remaining.length - 1].key
            : state.activeKey,
      };
    }),
  setActive: (key) =>
    set((state) =>
      state.orders.some((order) => order.key === key)
        ? { activeKey: key }
        : {},
    ),
  addItem: (key, menuItemId, variant = null) =>
    set((state) => ({
      orders: editOrder(state.orders, key, (order) => {
        if (order.status !== "open") return order;
        return {
          ...order,
          lines: updateLines(order.lines, menuItemId, variant, (qty) =>
            (qty ?? 0) + 1,
          ),
        };
      }),
    })),
  setQty: (key, menuItemId, variant, qty) =>
    set((state) => ({
      orders: editOrder(state.orders, key, (order) => {
        if (order.status !== "open") return order;
        return {
          ...order,
          lines: updateLines(order.lines, menuItemId, variant, () =>
            !Number.isInteger(qty) || qty < 1 ? undefined : qty,
          ),
        };
      }),
    })),
  removeLine: (key, menuItemId, variant) =>
    set((state) => ({
      orders: editOrder(state.orders, key, (order) => {
        if (order.status !== "open") return order;
        return {
          ...order,
          lines: order.lines.filter(
            (line) =>
              !(line.menu_item_id === menuItemId && line.variant === variant),
          ),
        };
      }),
    })),
  setPayment: (key, payment) =>
    set((state) => ({
      orders: editOrder(state.orders, key, (order) =>
        order.status !== "open" ? order : { ...order, payment },
      ),
    })),
  clearOrder: (key) =>
    set((state) => ({
      orders: editOrder(state.orders, key, (order) => {
        const { fromDay: _fromDay, ...rest } = order;
        void _fromDay;
        return {
          ...rest,
          lines: [],
          payment: "cash",
          status: "open",
          sale: null,
          dailySeq: null,
          label: `Order #${order.tempNo}`,
          // A key that already produced a sale is never reused; an unposted
          // cart keeps its key so a maybe-landed POST still dedupes.
          clientKey: order.sale !== null ? newClientKey() : order.clientKey,
        };
      }),
    })),
  completeOrder: (key, sale) =>
    set((state) => ({
      orders: editOrder(state.orders, key, (order) => {
        if (order.status !== "open") return order;
        const seq = sale.daily_seq;
        if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 1) {
          return order;
        }
        return {
          ...order,
          status: "done",
          sale,
          dailySeq: seq,
          label: `Order #${seq}`,
          // The key is spent on this sale; any later POST gets a new one.
          clientKey: newClientKey(),
        };
      }),
    })),
  updateSale: (key, sale) =>
    set((state) => ({
      orders: editOrder(state.orders, key, (order) =>
        order.status === "done" ? { ...order, sale } : order,
      ),
    })),
  reopenForEdit: (key) =>
    set((state) => ({
      orders: editOrder(state.orders, key, (order) =>
        order.status === "done" &&
        order.sale !== null &&
        order.sale.paid !== 1
          ? { ...order, status: "open" }
          : order,
      ),
    })),
  discardEmpty: (key) =>
    set((state) => {
      const target = state.orders.find((order) => order.key === key);
      if (!target || !isEmptyTemp(target)) return state;
      const remaining = state.orders.filter((order) => order.key !== key);
      if (remaining.length === 0) {
        const fresh = createTempOrder(nextTempNo(remaining));
        return { orders: [fresh], activeKey: fresh.key };
      }
      return {
        orders: remaining,
        activeKey:
          state.activeKey === key
            ? remaining[remaining.length - 1].key
            : state.activeKey,
      };
    }),
  openSaleTab: (sale) =>
    set((state) => {
      const holder = state.orders.find((order) => order.sale?.id === sale.id);
      if (holder) return { activeKey: holder.key };
      const seq =
        typeof sale.daily_seq === "number" &&
        Number.isInteger(sale.daily_seq) &&
        sale.daily_seq >= 1
          ? sale.daily_seq
          : null;
      const tempNo = nextTempNo(state.orders);
      const order: Order = {
        key: `order-sale-${sale.id}`,
        label: seq === null ? `Sale #${sale.id}` : `Order #${seq}`,
        lines: sale.items.map((line) => ({
          menu_item_id: line.menu_item_id,
          variant: line.variant ?? null,
          qty: line.qty,
        })),
        payment: sale.payment,
        status: "done",
        sale,
        dailySeq: seq,
        tempNo,
        clientKey: newClientKey(),
      };
      // Reap never-posted empty temps so the bound label never duplicates
      // a visible temp label; an existing key is refreshed in place.
      const kept = state.orders.filter((existing) => !isEmptyTemp(existing));
      return {
        orders: kept.some((existing) => existing.key === order.key)
          ? kept.map((existing) =>
              existing.key === order.key ? order : existing,
            )
          : [...kept, order],
        activeKey: order.key,
      };
    }),
  dismissRolloverCue: () => set({ rolloverCue: false }),
});

export const useOrders = create<OrdersState>()(withDayGuard(createOrdersState));

// Persist every change (orders + activeKey + business day) for refresh safety.
useOrders.subscribe((state) => {
  persistSnapshot(state);
});

// Cross-tab sync: another same-device tab wrote a snapshot; adopt its rail
// without re-broadcasting (the echo guard in persistSnapshot settles it).
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== ORDERS_STORAGE_KEY) return;
    const today = manilaToday();
    const snapshot = loadOrdersSnapshot(event.newValue, today);
    // Only adopt a same-day rail; a stale writer never wipes this tab.
    if (snapshot === null || snapshot.rolledOver) return;
    useOrders.setState({
      orders: snapshot.orders,
      activeKey: snapshot.activeKey,
      // Carry the validated day so the adopted rail survives the next
      // guarded write on a tab that was open overnight.
      day: today,
    });
  });
}

/**
 * Client-side order total from menu prices (display estimate only —
 * the binding total is computed server-side on POST /api/sales).
 */
export function cartTotalCents(
  lines: OrderLine[],
  items: MenuItem[],
): number {
  const prices = new Map(items.map((item) => [item.id, item.price_cents]));
  return lines.reduce(
    (sum, line) => sum + (prices.get(line.menu_item_id) ?? 0) * line.qty,
    0,
  );
}
