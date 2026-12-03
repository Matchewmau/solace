import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchActiveMenuItems,
  fetchCategories,
  type MenuItem,
} from "../api/menu";
import {
  deleteSale,
  patchSalePaid,
  postSaleWithStatus,
  putSaleItems,
  type Sale,
  type SaleItemPayload,
} from "../api/sales";
import { errorStatus, isNetworkError } from "../lib/http";
import { useBusinessDay } from "../lib/dates";
import { formatPeso } from "../lib/formatPeso";
import { formatVariantLabel } from "../lib/variants";
import { cartTotalCents, useOrders, type Order } from "../store/orders";
import { sortCategories } from "../lib/sortCategories";
import { PaySheet, formatMoney } from "../components/PaySheet";
import { Dialog, useDialogFocus } from "../components/Dialog";
import { useMediaQuery } from "../lib/useMediaQuery";
import { Badge, Button, EmptyState } from "../components/ui";

/** Segmented payment toggle: the chosen method reads solid ink. */
const methodButton = (pressed: boolean) =>
  `press min-h-12 rounded-[8px] px-4 text-base font-semibold ${
    pressed
      ? "bg-ink text-paper"
      : "text-muted hover:bg-surface hover:text-ink"
  }`;

/** Category filter pill (one scrollable row below lg). */
const categoryButton = (pressed: boolean) =>
  `press shrink-0 snap-start min-h-11 rounded-full border px-4 text-sm font-semibold ${
    pressed
      ? "border-ink bg-ink text-paper"
      : "border-line bg-surface text-ink hover:border-ink/60"
  }`;

/** Tiny local glyphs (kept here so POS stays off the shared icon set). */
function PlusIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <path d="M3 8h10" />
    </svg>
  );
}

/** Shown when Done may or may not have reached the server. */
export const CHECKOUT_UNCERTAIN_MESSAGE =
  "Couldn't reach the server. The sale may already be saved — tapping Retry is safe.";

/**
 * Checkout error copy. A dropped connection or timeout (and a 5xx, e.g. a
 * gateway timeout on a cold start) leaves the outcome unknown; the order's
 * idempotency key makes Retry safe, so say so instead of "Failed to fetch".
 */
function checkoutErrorMessage(err: unknown): string {
  if (isNetworkError(err)) return CHECKOUT_UNCERTAIN_MESSAGE;
  const status = errorStatus(err);
  if (status !== null && status >= 500) {
    return `Server error (${status}). The sale may already be saved — tapping Retry is safe.`;
  }
  return err instanceof Error && err.message !== "" ? err.message : "Checkout failed.";
}

/** Same lines (item + variant + qty), ignoring order. */
function sameLines(sale: Sale, lines: SaleItemPayload[]): boolean {
  const key = (line: { menu_item_id: number; variant?: string | null; qty: number }) =>
    `${line.menu_item_id}:${line.variant ?? ""}:${line.qty}`;
  const a = (sale.items ?? []).map(key).sort();
  const b = lines.map(key).sort();
  return a.length === b.length && a.every((entry, index) => entry === b[index]);
}

/**
 * One order tab, shared by the desktop rail (lg+) and the phone chips row.
 *
 * The loud-vs-quiet decision (status classes + Paid/Unpaid label) lives here
 * and nowhere else, so both presentations stay in lockstep.
 */
function OrderTab({
  order,
  items,
  selected,
  celebrating,
  today,
  onSelect,
}: {
  order: Order;
  items: MenuItem[];
  selected: boolean;
  celebrating: boolean;
  /** Current business day; a held tab from another day says so. */
  today: string;
  onSelect: () => void;
}) {
  const fromOtherDay =
    order.fromDay !== undefined && order.fromDay !== today ? order.fromDay : null;
  const count = order.lines.reduce((sum, line) => sum + line.qty, 0);
  const paid = order.sale?.paid === 1;
  // Unpaid is a danger tint (never a solid red block); paid settles into
  // the ok tint; an open order with lines carries the crema left edge.
  const status =
    order.status === "done"
      ? paid
        ? "bg-ok-tint border border-ok-border text-ink"
        : "bg-danger-tint border border-danger/25 text-ink"
      : order.lines.length === 0
        ? "border border-dashed border-ink/25 text-muted"
        : "border border-line border-l-4 border-l-accent bg-paper text-ink";
  const className = [
    "press shrink-0 min-h-11 flex flex-col items-start gap-0.5 rounded-box px-3 py-2 text-left text-sm",
    status,
    selected ? "ring-2 ring-ink" : "hover:ring-1 hover:ring-ink/20",
    celebrating ? "pop-glow" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onSelect}
      className={className}
    >
      {order.status === "done" ? (
        <>
          <span className="font-semibold">
            {order.label} ({count})
          </span>{" "}
          <span
            className={`text-xs font-semibold ${paid ? "text-ok" : "text-danger"}`}
          >
            {paid ? "Paid" : "Unpaid"} ·{" "}
            {formatPeso(order.sale?.total_cents ?? 0)}
          </span>
          {fromOtherDay !== null ? (
            <span className="text-xs text-muted">from {fromOtherDay}</span>
          ) : null}
        </>
      ) : (
        <>
          <span className="font-semibold">
            Open<span className="sr-only"> · </span>
          </span>
          <span className="text-xs text-muted">
            {count} items · {formatPeso(cartTotalCents(order.lines, items))}
          </span>
          {fromOtherDay !== null ? (
            <span className="text-xs text-muted">from {fromOtherDay}</span>
          ) : null}
        </>
      )}
    </button>
  );
}

/** Unique cart-line key; line identity is item plus chosen variant. */
const lineKey = (line: { menu_item_id: number; variant: string | null }) =>
  `${line.menu_item_id}:${line.variant ?? ""}`;

export default function PosPage() {
  const orders = useOrders((s) => s.orders);
  const activeKey = useOrders((s) => s.activeKey);
  const addOrder = useOrders((s) => s.addOrder);
  const closeOrder = useOrders((s) => s.closeOrder);
  const setActive = useOrders((s) => s.setActive);
  const addItem = useOrders((s) => s.addItem);
  const setQty = useOrders((s) => s.setQty);
  const removeLine = useOrders((s) => s.removeLine);
  const setPayment = useOrders((s) => s.setPayment);
  const completeOrder = useOrders((s) => s.completeOrder);
  const updateSale = useOrders((s) => s.updateSale);
  const reopenForEdit = useOrders((s) => s.reopenForEdit);
  const rolloverCue = useOrders((s) => s.rolloverCue);
  const dismissRolloverCue = useOrders((s) => s.dismissRolloverCue);

  const active = orders.find((order) => order.key === activeKey) ?? orders[0];

  const [activeCategory, setActiveCategory] = useState<number | "all">("all");
  // Variant choice prompt: set from a tap on an item with variants; the
  // tab only grows a line when a choice is made (Cancel adds nothing).
  const [promptItem, setPromptItem] = useState<MenuItem | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  // Finalized-tab ops (PUT items, Mark paid/unpaid) share one busy flag +
  // one error line so overlapping detail writes cannot interleave.
  const [detailBusy, setDetailBusy] = useState(false);
  const [detailError, setDetailError] = useState("");
  // Cash change calculator: the sheet is open only for a done, unpaid, cash
  // tab. `celebrating` holds the tab key mid-payment so its rail tab pops the
  // green pop-glow before the delayed close removes it.
  const [payOpen, setPayOpen] = useState(false);
  const [celebrating, setCelebrating] = useState<string | null>(null);
  // Sync re-entry guard: two clicks before the pending re-render still
  // post only once. The done-status check below blocks any later click.
  const checkoutBusy = useRef(false);

  // Register shape. jsdom has no matchMedia, so both hooks fall back to true
  // and the default desktop layout renders. `isDesktopCart` splits the cart
  // between the inline column (≥ lg) and the overlay below it; `isTablet`
  // picks the overlay form (right drawer at md–lg, bottom sheet on phone).
  const isDesktopCart = useMediaQuery("(min-width: 1024px)");
  const isTablet = useMediaQuery("(min-width: 768px)");
  const [cartOpen, setCartOpen] = useState(false);
  // Shares BottomSheet's dialog contract: Escape close + focus trap/restore.
  // Escape closes the topmost layer only: while the cash PaySheet is open
  // above the cart, that sheet owns Escape first — collapsing the overlay
  // under it would unmount the pay button its focus restore targets.
  const cartPanelRef = useDialogFocus(cartOpen, () => {
    if (payOpen) return;
    setCartOpen(false);
  });

  // Order header date: the Manila business day, matching GET
  // /api/sales/summary. useBusinessDay re-checks it every minute and on
  // focus, so the header turns over at Manila midnight.
  const today = useBusinessDay();
  const queryClient = useQueryClient();

  // Finalized-tab settlement toggle. Marking paid (cash or GCash) settles the
  // sale, flashes the rail tab, then closes the tab after the 320 ms success
  // state; marking unpaid refreshes the tab sale in place so its lines stay
  // editable via Edit. `receivedCents` is sent only on the cash path.
  async function togglePaidTab(
    orderKey: string,
    saleId: number,
    paid: 0 | 1,
    receivedCents?: number,
  ) {
    if (detailBusy) return;
    setDetailBusy(true);
    setDetailError("");
    try {
      const updated = await patchSalePaid(saleId, paid, receivedCents);
      if (paid === 1) {
        setPayOpen(false);
        // Show the settled (green) tab, pop-glow it, then close it shortly
        // after so the success state is visible before the tab disappears.
        updateSale(orderKey, updated);
        setCelebrating(orderKey);
        setTimeout(() => {
          setCelebrating(null);
          closeOrder(orderKey);
        }, 320);
        setError("");
      } else {
        updateSale(orderKey, updated);
      }
      await queryClient.invalidateQueries({ queryKey: ["sales"] });
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "Mark paid failed.");
    } finally {
      setDetailBusy(false);
    }
  }

  const categoriesQuery = useQuery({
    queryKey: ["categories"],
    queryFn: fetchCategories,
  });
  const itemsQuery = useQuery({
    queryKey: ["menu-items", "active"],
    queryFn: fetchActiveMenuItems,
  });

  const items = useMemo(
    () => (itemsQuery.data ?? []).filter((item) => item.active === 1),
    [itemsQuery.data],
  );
  const categories = useMemo(
    () => sortCategories(categoriesQuery.data ?? []),
    [categoriesQuery.data],
  );
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const visible =
    activeCategory === "all"
      ? items
      : items.filter((item) => item.category_id === activeCategory);
  const totalCents = cartTotalCents(active.lines, items);
  const cartQty = active.lines.reduce((sum, line) => sum + line.qty, 0);
  // Per-item count in the open order (all variants), for the tile pill.
  const inOrderQty = new Map<number, number>();
  if (active.status === "open") {
    for (const line of active.lines) {
      inOrderQty.set(
        line.menu_item_id,
        (inOrderQty.get(line.menu_item_id) ?? 0) + line.qty,
      );
    }
  }
  // Locked receipt for a finalized tab (null while the order is open).
  const doneSale = active.status === "done" ? active.sale : null;

  function switchTab(key: string) {
    setActive(key);
    setPromptItem(null);
    setError("");
  }

  function newTab() {
    // Wire discardEmpty explicitly: an empty-and-unposted active tab is
    // replaced rather than stacked (addOrder's internal reap stays as
    // backstop for any other empty temps).
    const state = useOrders.getState();
    const current = state.orders.find((order) => order.key === state.activeKey);
    if (current && current.lines.length === 0 && current.sale === null) {
      state.discardEmpty(current.key);
    }
    addOrder();
    setPromptItem(null);
    setError("");
  }

  async function checkout() {
    // Read fresh state: only an open order Dones. A reopened order (sale
    // kept) re-locks via PUT lines; a fresh order posts once via POST.
    // A locked (done) tab never posts again.
    const order = useOrders.getState().orders.find((o) => o.key === active.key);
    if (!order || order.status !== "open" || order.lines.length === 0) return;
    if (checkoutBusy.current) return;
    checkoutBusy.current = true;
    // Done supersedes any pending variant prompt (its tap was abandoned).
    setPromptItem(null);
    setPending(true);
    setError("");
    try {
      if (order.sale?.id) {
        const updated = await putSaleItems(
          order.sale.id,
          order.lines.map((line) => ({
            menu_item_id: line.menu_item_id,
            qty: line.qty,
            variant: line.variant,
          })),
          order.payment,
        );
        completeOrder(order.key, updated);
      } else {
        const lines: SaleItemPayload[] = order.lines.map((line) => ({
          menu_item_id: line.menu_item_id,
          qty: line.qty,
          variant: line.variant,
        }));
        // The order's stable clientKey makes this POST idempotent: if an
        // earlier attempt landed but its answer was lost, the server hands
        // back that original sale instead of creating a duplicate.
        const { sale: posted, replayed } = await postSaleWithStatus(
          order.payment,
          lines,
          0,
          order.clientKey,
        );
        let completed = posted;
        // The cart changed after a lost attempt: bring the original (still
        // unpaid) sale in line with what is on screen now.
        if (
          replayed &&
          posted.paid !== 1 &&
          posted.voided !== 1 &&
          (posted.payment !== order.payment || !sameLines(posted, lines))
        ) {
          completed = await putSaleItems(posted.id, lines, order.payment);
        }
        completeOrder(order.key, completed);
      }
      // Open the next order immediately, but keep the finished receipt in
      // front for payment/void. addOrder selects the new tab, so restore the
      // completed tab; closing the receipt lands on the fresh order.
      addOrder();
      setActive(order.key);
      // A fresh sale belongs to today's panel — refresh summary + list.
      void queryClient.invalidateQueries({ queryKey: ["sales"] });
    } catch (err) {
      setError(checkoutErrorMessage(err));
    } finally {
      checkoutBusy.current = false;
      setPending(false);
    }
  }

  function editOrder() {
    reopenForEdit(active.key);
    setError("");
  }

  // Hard-delete the finalized unpaid sale before closing its tab, so Today
  // and History stop listing a receipt the owner removed. Paid sales never
  // reach this path — the receipt shows Close instead (ledger history stays).
  async function deleteOrder() {
    if (!doneSale || doneSale.paid === 1 || detailBusy) return;
    const key = active.key;
    const saleId = doneSale.id;
    setDetailBusy(true);
    setDetailError("");
    try {
      await deleteSale(saleId);
      await queryClient.invalidateQueries({ queryKey: ["sales"] });
      closeOrder(key);
      setPromptItem(null);
      setError("");
    } catch (err) {
      setDetailError(
        err instanceof Error ? err.message : "Delete sale failed.",
      );
    } finally {
      setDetailBusy(false);
    }
  }

  // Paid receipts are settled ledger rows: closing the tab is local only.
  function closeReceipt() {
    closeOrder(active.key);
    setPromptItem(null);
    setError("");
    setDetailError("");
  }

  const isLoading = categoriesQuery.isLoading || itemsQuery.isLoading;
  const isError = categoriesQuery.isError || itemsQuery.isError;

  // The cart is rendered exactly once: inline on desktop, in the overlay
  // below lg. Both wrappers reuse this body.
  const cartBody = (
    <>
      <header className="flex items-baseline justify-between gap-3">
        <h2 className="text-xl font-semibold">Order</h2>
        <p className="text-sm text-muted">{today}</p>
      </header>
      {doneSale ? (
        <div className="flex flex-col gap-4">
          {/* Receipt slip: a paper card inside the white order panel. */}
          <div className="flex flex-col gap-4 rounded-box bg-paper p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="text-base font-semibold">Sale complete</p>
                <p className="text-sm">{active.label} · Sale #{doneSale.id}</p>
                <p className="text-xs text-muted">{doneSale.created_at}</p>
              </div>
              {doneSale.paid === 1 ? (
                <Badge tone="ok">Paid</Badge>
              ) : (
                <Badge tone="danger">Unpaid</Badge>
              )}
            </div>
            <div className="flex items-end justify-between gap-3">
              <p className="figure text-3xl">
                {formatPeso(doneSale.total_cents)}
              </p>
              <p className="text-sm font-medium text-muted">
                {doneSale.payment === "cash" ? "Cash" : "GCash"}
              </p>
            </div>
            {doneSale.payment === "cash" &&
            doneSale.received_cents != null ? (
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                <p>Received {formatPeso(doneSale.received_cents)}</p>
                <p>Change {formatPeso(doneSale.change_cents ?? 0)}</p>
              </div>
            ) : null}
            <ul className="flex flex-col divide-y divide-line border-t border-line">
              {doneSale.items.map((line) => {
                const item = byId.get(line.menu_item_id);
                const name = formatVariantLabel(
                  item?.name ?? `Item #${line.menu_item_id}`,
                  line.variant,
                );
                return (
                  <li
                    key={lineKey(line)}
                    className="flex items-baseline justify-between gap-4 py-2"
                  >
                    <span className="min-w-0 text-sm font-semibold">
                      {name} × {line.qty}
                    </span>
                    <span className="shrink-0 text-sm text-accent">
                      {formatPeso(line.unit_price_cents * line.qty)}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
          {doneSale.paid === 1 ? (
            <Button
              variant="outline"
              size="lg"
              onClick={() => void togglePaidTab(active.key, doneSale.id, 0)}
              disabled={detailBusy}
            >
              Mark unpaid
            </Button>
          ) : (
            <Button
              variant="primary"
              size="lg"
              onClick={() => {
                // Cash opens the change calculator; GCash settles
                // directly with no received amount.
                if (doneSale.payment === "cash") {
                  setPayOpen(true);
                } else {
                  void togglePaidTab(active.key, doneSale.id, 1);
                }
              }}
              disabled={detailBusy}
            >
              Pay {formatMoney(doneSale.total_cents)}
            </Button>
          )}
          {payOpen && doneSale.payment === "cash" ? (
            <PaySheet
              totalCents={doneSale.total_cents}
              pending={detailBusy}
              error={detailError}
              onCancel={() => setPayOpen(false)}
              onConfirm={(receivedCents) =>
                void togglePaidTab(
                  active.key,
                  doneSale.id,
                  1,
                  receivedCents,
                )
              }
            />
          ) : null}
          {detailError !== "" && !payOpen ? (
            <p
              role="alert"
              className="rounded-box bg-danger-tint px-3 py-2 text-sm text-danger"
            >
              {detailError}
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-3">
            <Button
              variant="outline"
              onClick={editOrder}
              disabled={doneSale.paid === 1 || detailBusy}
            >
              Edit
            </Button>
            {doneSale.paid === 1 ? (
              <Button variant="outline" onClick={closeReceipt}>
                Close
              </Button>
            ) : (
              <Button
                variant="danger"
                onClick={() => void deleteOrder()}
                disabled={detailBusy}
              >
                {detailBusy ? "Deleting…" : "Delete"}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <>
          {active.lines.length === 0 ? (
            <EmptyState message="Order is empty. Tap an item to add it." />
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {active.lines.map((line) => {
                const item = byId.get(line.menu_item_id);
                const name = formatVariantLabel(
                  item?.name ?? `Item #${line.menu_item_id}`,
                  line.variant,
                );
                return (
                  <li key={lineKey(line)} className="flex flex-col gap-2 py-3 first:pt-0">
                    <div className="flex items-baseline justify-between gap-4">
                      <span className="min-w-0 text-base font-semibold">{name}</span>
                      <span className="shrink-0 text-base font-semibold text-accent">
                        {formatPeso((item?.price_cents ?? 0) * line.qty)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="inline-flex items-center rounded-full border border-line bg-surface">
                        <button
                          type="button"
                          aria-label={`Decrease ${name} quantity`}
                          onClick={() => setQty(active.key, line.menu_item_id, line.variant, line.qty - 1)}
                          className="press inline-flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-ink/[0.05]"
                        >
                          <MinusIcon />
                        </button>
                        <span
                          aria-label={`${name} quantity`}
                          className="min-w-8 text-center text-base font-semibold"
                        >
                          {line.qty}
                        </span>
                        <button
                          type="button"
                          aria-label={`Increase ${name} quantity`}
                          onClick={() => setQty(active.key, line.menu_item_id, line.variant, line.qty + 1)}
                          className="press inline-flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-ink/[0.05]"
                        >
                          <PlusIcon />
                        </button>
                      </div>
                      <button
                        type="button"
                        aria-label={`Remove ${name} from cart`}
                        onClick={() => removeLine(active.key, line.menu_item_id, line.variant)}
                        className="press ml-auto inline-flex min-h-11 items-center rounded-box px-2 text-sm text-muted underline hover:text-danger"
                      >
                        Remove
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="flex items-baseline justify-between gap-3 border-t border-line pt-4">
            <span className="text-sm font-medium text-muted">Total</span>
            <span className="figure text-3xl">{formatPeso(totalCents)}</span>
          </div>
          {active.sale ? (
            <p className="text-sm text-muted">
              Editing {active.label} — payment can be changed before Done. Tap items to stage changes, then Done to save.
            </p>
          ) : null}
          <div
            role="group"
            aria-label="Payment method"
            className="grid grid-cols-2 gap-1 rounded-box bg-ink/[0.05] p-1"
          >
            <button
              type="button"
              aria-pressed={active.payment === "cash"}
              onClick={() => setPayment(active.key, "cash")}
              className={methodButton(active.payment === "cash")}
            >
              Cash
            </button>
            <button
              type="button"
              aria-pressed={active.payment === "gcash"}
              onClick={() => setPayment(active.key, "gcash")}
              className={methodButton(active.payment === "gcash")}
            >
              GCash
            </button>
          </div>
          <Button
            variant="primary"
            size="lg"
            onClick={() => void checkout()}
            disabled={active.lines.length === 0 || pending}
            className="w-full"
          >
            {pending ? "Saving…" : "Done"}
          </Button>
          {error !== "" ? (
            <div className="flex flex-col items-start gap-2 rounded-box bg-danger-tint p-3">
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
              <Button variant="outline" onClick={() => void checkout()}>
                Retry
              </Button>
            </div>
          ) : null}
        </>
      )}
    </>
  );

  return (
    <main className="min-h-screen overflow-x-clip bg-paper text-ink">
      {/* Day cue: raised by the store's stale-day guard, never blocks the POS.
          Right padding on phones keeps Dismiss clear of the fixed dues bell. */}
      {rolloverCue ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 border-b border-line bg-accent-tint py-2 pr-16 pl-4 sm:pl-6 md:pr-6"
        >
          <p className="text-sm font-semibold">
            {orders.some((order) => order.fromDay !== undefined && order.fromDay !== today)
              ? "New day — unpaid tabs from earlier days are kept; new orders start fresh"
              : "New day — Order #1 starts fresh"}
          </p>
          <Button variant="outline" onClick={dismissRolloverCue} className="shrink-0">
            Dismiss
          </Button>
        </div>
      ) : null}
      <div className="flex min-h-screen">
        {/* Order rail (lg+): pinned to the viewport, with the tab list owning
            its scroll so a long day of orders never pushes the register away. */}
        <aside
          aria-label="Order rail"
          className="sticky top-0 hidden h-screen w-40 shrink-0 self-start flex-col gap-3 overflow-hidden border-r border-line bg-surface px-2 py-4 xl:flex"
        >
          <h2 className="shrink-0 px-2 text-base font-semibold">Orders</h2>
          <div className="shrink-0 px-1">
            <Button variant="outline" onClick={newTab} className="w-full">
              <PlusIcon />
              New order
            </Button>
          </div>
          <div
            role="tablist"
            aria-label="Orders"
            className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain p-1"
          >
            {orders.map((order) => (
              <OrderTab
                key={order.key}
                order={order}
                items={items}
                selected={order.key === active.key}
                celebrating={order.key === celebrating}
                today={today}
                onSelect={() => switchTab(order.key)}
              />
            ))}
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col gap-5 px-4 pt-6 pb-28 sm:gap-6 sm:px-6 sm:pt-8 lg:pb-10">
          {/* pr-14 keeps the phone title row clear of the fixed dues bell. */}
          <header className="flex flex-col gap-1.5 pr-14 md:pr-0">
            <h1 className="page-title">POS</h1>
            <p className="text-sm text-muted">
              Tap items to add them, then check out with cash or GCash.
            </p>
          </header>
          {/* Phone chips (below lg) stand in for the rail's order column. */}
          {!isDesktopCart ? (
            <div className="-mx-4 flex flex-nowrap items-stretch gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none] sm:-mx-6 sm:px-6 xl:hidden">
              <button
                type="button"
                onClick={newTab}
                className="press inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-box border border-ink/15 bg-surface px-3 text-sm font-semibold hover:border-ink/45"
              >
                <PlusIcon />
                New order
              </button>
              <div role="tablist" aria-label="Order chips" className="flex flex-nowrap gap-2">
                {orders.map((order) => (
                  <OrderTab
                    key={order.key}
                    order={order}
                    items={items}
                    selected={order.key === active.key}
                    celebrating={order.key === celebrating}
                    today={today}
                    onSelect={() => switchTab(order.key)}
                  />
                ))}
              </div>
            </div>
          ) : null}
          {isLoading ? (
            <p aria-busy="true" aria-label="Loading menu" className="py-16 text-center text-muted">
              Loading menu…
            </p>
          ) : isError ? (
            <div className="flex flex-col items-start gap-4 py-16">
              <p role="alert" className="text-lg">
                Could not load the menu.
              </p>
              <Button
                variant="outline"
                onClick={() => {
                  void categoriesQuery.refetch();
                  void itemsQuery.refetch();
                }}
              >
                Retry
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_300px] lg:items-start xl:grid-cols-[minmax(0,1fr)_340px]">
              <section aria-label="Menu items" className="flex min-w-0 flex-col gap-4">
                {/* One scrollable row of pills below lg (bleeds to the page
                    edge so nothing looks clipped); wraps at lg+. */}
                <div
                  className="-mx-4 flex snap-x flex-nowrap gap-2 overflow-x-auto scroll-px-4 px-4 py-1 [scrollbar-width:none] sm:-mx-6 sm:scroll-px-6 sm:px-6 lg:mx-0 lg:flex-wrap lg:overflow-visible lg:px-0"
                  role="group"
                  aria-label="Category filter"
                >
                  <button
                    type="button"
                    aria-pressed={activeCategory === "all"}
                    onClick={() => setActiveCategory("all")}
                    className={categoryButton(activeCategory === "all")}
                  >
                    All
                  </button>
                  {categories.map((category) => (
                    <button
                      key={category.id}
                      type="button"
                      aria-pressed={activeCategory === category.id}
                      onClick={() => setActiveCategory(category.id)}
                      className={categoryButton(activeCategory === category.id)}
                    >
                      {category.name}
                    </button>
                  ))}
                </div>
                {visible.length === 0 ? (
                  <EmptyState message="No items available" />
                ) : (
                  <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                    {visible.map((item) => {
                      const inOrder = inOrderQty.get(item.id) ?? 0;
                      return (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => {
                              if (active.status !== "open") return;
                              if (item.variants.length > 0) {
                                setPromptItem(item);
                              } else {
                                addItem(active.key, item.id);
                              }
                            }}
                            className={`press card-interactive relative flex h-full min-h-24 w-full flex-col items-start justify-between gap-3 rounded-box border bg-surface p-3.5 text-left ${
                              inOrder > 0 ? "border-accent/50" : "border-line"
                            }`}
                          >
                            <span className="pr-7 text-[15px] leading-snug font-semibold break-words">
                              {item.name}
                            </span>
                            <span className="text-sm font-semibold text-accent">
                              {formatPeso(item.price_cents)}
                            </span>
                            {inOrder > 0 ? (
                              <span className="absolute top-2.5 right-2.5 inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-ink px-1.5 text-xs font-semibold text-paper">
                                <span className="sr-only">In order: </span>
                                {inOrder}
                              </span>
                            ) : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
              {isDesktopCart ? (
                <section
                  aria-label="Cart"
                  className="hidden flex-col gap-5 rounded-[var(--radius-panel)] border border-line bg-surface p-5 lg:sticky lg:top-6 lg:flex lg:max-h-[calc(100vh-3rem)] lg:overflow-y-auto lg:overscroll-contain"
                >
                  {cartBody}
                </section>
              ) : null}
            </div>
          )}
        </div>
      </div>
      {/* Below lg the cart moves into an overlay; the fixed ink bar opens it
          and floats above the phone nav, clear of the tablet rail at md+. */}
      {!isDesktopCart ? (
        <>
          <button
            type="button"
            onClick={() => setCartOpen(true)}
            className="press fixed inset-x-3 bottom-[var(--bottom-nav-height)] z-30 mb-3 flex min-h-11 items-center justify-between gap-3 rounded-[var(--radius-panel)] bg-ink py-2.5 pr-2.5 pl-4 text-left text-paper shadow-float hover:bg-ink/90 md:bottom-0 md:left-[calc(5rem+0.75rem)] md:mb-4 lg:hidden"
          >
            <span className="flex flex-col leading-tight">
              <span className="text-xs text-paper/70">{cartQty} items</span>
              <span className="figure text-xl">{formatPeso(totalCents)}</span>
            </span>
            <span className="inline-flex min-h-10 items-center rounded-box bg-paper/10 px-3 text-sm font-semibold">
              View order
            </span>
          </button>
          {cartOpen ? (
            <div
              data-testid="cart-backdrop"
              onClick={() => setCartOpen(false)}
              className="fixed inset-0 z-50 bg-ink/40"
            >
              <div
                ref={cartPanelRef}
                role="dialog"
                aria-modal="true"
                aria-label="Your order"
                tabIndex={-1}
                onClick={(event) => event.stopPropagation()}
                className={
                  isTablet
                    ? "drawer-in fixed right-0 top-0 z-40 h-full w-96 max-w-full overflow-y-auto overscroll-contain rounded-l-box bg-surface px-6 pt-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] text-ink shadow-sheet"
                    : "sheet-up fixed inset-x-0 bottom-0 z-40 max-h-[85vh] overflow-y-auto overscroll-contain rounded-t-box bg-surface px-5 pt-3 pb-[calc(1.5rem+env(safe-area-inset-bottom))] text-ink shadow-sheet"
                }
              >
                {!isTablet ? (
                  <div aria-hidden="true" className="mx-auto mb-1 h-1 w-10 rounded-full bg-ink/15" />
                ) : null}
                <div className="mb-1 flex justify-end">
                  <Button variant="ghost" onClick={() => setCartOpen(false)} className="px-2">
                    Close
                  </Button>
                </div>
                <section aria-label="Cart" className="flex flex-col gap-5">
                  {cartBody}
                </section>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
      {/*
        Variant choice: a centered modal over the menu at every width, so
        the choice happens right where the item was tapped instead of
        inside the order panel (hidden behind "View order" on phones).
        Only items with variants open it; the tab grows a line only when a
        choice is made, and Cancel adds nothing.
      */}
      <Dialog
        open={promptItem !== null}
        onClose={() => setPromptItem(null)}
        title={promptItem ? `Choose ${promptItem.name} variant` : ""}
        closeLabel="Close"
        className="sm:max-w-md"
      >
        {promptItem !== null ? (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-muted">
              {promptItem.name}, {formatPeso(promptItem.price_cents)}. Pick one to
              add it to the order.
            </p>
            <div className="grid grid-cols-2 gap-2">
              {promptItem.variants.map((variant) => (
                <button
                  key={variant}
                  type="button"
                  onClick={() => {
                    if (active.status === "open") {
                      addItem(active.key, promptItem.id, variant);
                    }
                    setPromptItem(null);
                  }}
                  className="press min-h-14 rounded-box border border-ink/15 bg-surface px-3 py-3 text-base font-semibold text-ink hover:border-accent hover:bg-accent-tint"
                >
                  {variant}
                </button>
              ))}
            </div>
            <Button
              variant="outline"
              onClick={() => setPromptItem(null)}
              className="w-full"
            >
              Cancel
            </Button>
          </div>
        ) : null}
      </Dialog>
    </main>
  );
}
