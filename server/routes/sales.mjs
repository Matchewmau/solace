import { addDays, isValidDateString, manilaToday, nowStamp } from "../dates.mjs";
import { INT_MAX, isId, isInt, parseId, sendError } from "../http.mjs";
import { isConstraintViolation } from "../db/sql.mjs";
import { resolvePaidOn, restampPaidAt } from "../paid-on.mjs";
import { parseVariants } from "../variants.mjs";

const MAX_LINES = 50;
const MAX_QTY = 999;
const MAX_PAGE = 500;
const CLIENT_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const STAMP_RE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/;

export function registerSalesRoutes(app, { db }) {
  // --- sales ---
  const SALE_COLS =
    "id, total_cents, payment, voided, paid, daily_seq, received_cents, change_cents, created_at, paid_at";

  async function saleWithItems(db, saleId) {
    const sale = await db.get(`SELECT ${SALE_COLS} FROM sales WHERE id = ?`, [
      saleId,
    ]);
    if (!sale) return undefined;
    sale.items = await db.all(
      `SELECT si.id, si.menu_item_id, m.name AS menu_item_name,
              si.qty, si.unit_price_cents, si.variant
         FROM sale_items si
         LEFT JOIN menu_items m ON m.id = si.menu_item_id
        WHERE si.sale_id = ?
        ORDER BY si.id`,
      [saleId],
    );
    return sale;
  }

  const lineKey = (menuItemId, variant) => `${menuItemId}\u0000${variant ?? ""}`;

  // Shared by POST /api/sales and PUT /api/sales/:id/items. Client-supplied
  // prices and totals are never read. New lines are priced from ACTIVE menu
  // items. On an edit, a line already on the sale (same item + variant) keeps
  // its recorded unit price and stays allowed even if the item has since been
  // deactivated, so a correction never silently reprices history.
  // Returns {lines, total} or {error}.
  async function resolveItemLines(q, items, { existing = [] } = {}) {
    if (!Array.isArray(items) || items.length === 0) {
      return { error: "items must be a non-empty array" };
    }
    if (items.length > MAX_LINES) {
      return { error: `items must have at most ${MAX_LINES} lines` };
    }
    for (const line of items) {
      if (!isId(line?.menu_item_id)) {
        return { error: "menu_item_id must be an integer" };
      }
      if (!isInt(line?.qty) || line.qty < 1 || line.qty > MAX_QTY) {
        return { error: `qty must be an integer from 1 to ${MAX_QTY}` };
      }
    }
    const ids = [...new Set(items.map((line) => line.menu_item_id))];
    const menuRows = await q.all(
      "SELECT id, price_cents, variants, active FROM menu_items WHERE id = ANY(?::int[])",
      [ids],
    );
    const menuById = new Map(menuRows.map((row) => [row.id, row]));
    const recorded = new Map(
      existing.map((line) => [lineKey(line.menu_item_id, line.variant), line.unit_price_cents]),
    );

    const lines = [];
    let total = 0;
    for (const line of items) {
      const menuItem = menuById.get(line.menu_item_id);
      const variant = line.variant ?? null;
      const key = lineKey(line.menu_item_id, variant);
      const keptPrice = recorded.get(key);
      if (!menuItem || (menuItem.active !== 1 && keptPrice === undefined)) {
        return { error: `unknown or inactive menu_item_id: ${line.menu_item_id}` };
      }
      if (variant !== null) {
        const allowed = parseVariants(menuItem.variants);
        if (typeof variant !== "string" || (!allowed.includes(variant) && keptPrice === undefined)) {
          return { error: `unknown variant: ${variant}` };
        }
      }
      const unitPrice = keptPrice ?? menuItem.price_cents;
      total += unitPrice * line.qty;
      lines.push({
        menu_item_id: menuItem.id,
        qty: line.qty,
        unit_price_cents: unitPrice,
        variant,
      });
    }
    if (total > INT_MAX) {
      return { error: "sale total is too large" };
    }
    return { lines, total };
  }

  async function insertLines(tx, saleId, lines) {
    for (const line of lines) {
      await tx.run(
        `insert into sale_items
           (sale_id, menu_item_id, qty, unit_price_cents, variant)
         values (?, ?, ?, ?, ?)`,
        [saleId, line.menu_item_id, line.qty, line.unit_price_cents, line.variant],
      );
    }
  }

  app.post("/api/sales", async (req, res) => {
    const { payment, items, paid = 0 } = req.body ?? {};
    const clientKey = req.body?.client_key ?? null;
    if (payment !== "cash" && payment !== "gcash") {
      return sendError(res, 400, "payment must be 'cash' or 'gcash'");
    }
    if (paid !== 0 && paid !== 1) {
      return sendError(res, 400, "paid must be 0 or 1");
    }
    if (clientKey !== null && (typeof clientKey !== "string" || !CLIENT_KEY_RE.test(clientKey))) {
      return sendError(res, 400, "client_key must be 1-64 letters, digits, - or _");
    }
    // IDEMPOTENCY: the POS sends one client_key per order. A retry after a
    // lost response returns the sale that was already recorded (200), never
    // a duplicate with a new Order #.
    const replay = async () => {
      if (clientKey === null) return false;
      const prior = await db.get("SELECT id FROM sales WHERE client_key = ?", [clientKey]);
      if (!prior) return false;
      res.status(200).json(await saleWithItems(db, prior.id));
      return true;
    };
    if (await replay()) return;

    const resolved = await resolveItemLines(db, items);
    if (resolved.error) {
      return sendError(res, 400, resolved.error);
    }
    // The server owns the daily Order # sequence. The sale_days upsert
    // allocates the next number atomically inside the same transaction as
    // the sale and its items, so concurrent Done taps can never duplicate
    // numbers and hard deletes leave an intentional gap.
    const stamp = nowStamp();
    const day = stamp.slice(0, 10);
    let saleId;
    try {
      saleId = await db.tx(async (tx) => {
        const dayRow = await tx.get(
          `insert into sale_days (day, last_seq) values (?, 1)
           on conflict (day) do update set last_seq = sale_days.last_seq + 1
           returning last_seq`,
          [day],
        );
        const sale = await tx.run(
          `insert into sales
             (total_cents, payment, paid, daily_seq, created_at, client_key, paid_at)
           values (?, ?, ?, ?, ?, ?, ?) returning id`,
          [resolved.total, payment, paid, dayRow.last_seq, stamp, clientKey, paid === 1 ? stamp : null],
        );
        await insertLines(tx, sale.lastInsertRowid, resolved.lines);
        return sale.lastInsertRowid;
      });
    } catch (err) {
      // Two concurrent retries with the same key: the loser replays.
      if (isConstraintViolation(err) && (await replay())) return;
      throw err;
    }
    res.status(201).json(await saleWithItems(db, saleId));
  });

  // Filters: voided=0|1, since/until (YYYY-MM-DD or full stamp; a bare
  // until date includes that whole day). Without ?limit the full ascending
  // list is returned (legacy). With ?limit=N (1-500) rows come newest first,
  // optionally only ids below ?before_id, for paging.
  app.get("/api/sales", async (req, res) => {
    const where = [];
    const params = [];
    const { voided, since, until, limit, before_id: beforeId } = req.query;
    if (voided !== undefined) {
      if (voided !== "0" && voided !== "1") {
        return sendError(res, 400, "voided must be 0 or 1");
      }
      where.push("voided = ?");
      params.push(Number(voided));
    }
    for (const [name, value] of [["since", since], ["until", until]]) {
      if (value === undefined) continue;
      if (typeof value !== "string" || !STAMP_RE.test(value) || !isValidDateString(value.slice(0, 10))) {
        return sendError(res, 400, `${name} must be YYYY-MM-DD or YYYY-MM-DD HH:MM:SS`);
      }
    }
    if (since !== undefined) {
      where.push("created_at >= ?");
      params.push(since.length === 10 ? `${since} 00:00:00` : since);
    }
    if (until !== undefined) {
      if (until.length === 10) {
        where.push("created_at < ?");
        params.push(`${addDays(until, 1)} 00:00:00`);
      } else {
        where.push("created_at <= ?");
        params.push(until);
      }
    }
    let order = "ORDER BY id";
    let limitClause = "";
    if (limit !== undefined) {
      const n = Number(limit);
      if (!/^\d+$/.test(String(limit)) || n < 1 || n > MAX_PAGE) {
        return sendError(res, 400, `limit must be an integer from 1 to ${MAX_PAGE}`);
      }
      if (beforeId !== undefined) {
        const before = parseId(beforeId);
        if (!before) return sendError(res, 400, "before_id must be a positive integer");
        where.push("id < ?");
        params.push(before);
      }
      order = "ORDER BY id DESC";
      limitClause = ` LIMIT ${n}`;
    } else if (beforeId !== undefined) {
      return sendError(res, 400, "before_id requires limit");
    }
    const rows = await db.all(
      `SELECT ${SALE_COLS} FROM sales${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ${order}${limitClause}`,
      params,
    );
    res.json(rows);
  });

  // --- daily summary (registered BEFORE /:id so /summary is never swallowed) ---
  // DAY-BOUNDARY RULING: the day is the Manila business date, i.e. the
  // created_at TEXT prefix YYYY-MM-DD. created_at stamps are Manila wall time
  // (see server/dates.mjs), so [date 00:00:00, next date 00:00:00) selects
  // exactly one business day.
  app.get("/api/sales/summary", async (req, res) => {
    const raw = req.query.date;
    const date = raw === undefined ? manilaToday() : String(raw);
    if (!isValidDateString(date)) {
      return sendError(res, 400, "date must be YYYY-MM-DD");
    }
    const row = await db.get(
      `SELECT
         COALESCE(SUM(CASE WHEN payment = 'cash' AND voided = 0 THEN total_cents ELSE 0 END), 0)::int AS cash_total_cents,
         COALESCE(SUM(CASE WHEN payment = 'gcash' AND voided = 0 THEN total_cents ELSE 0 END), 0)::int AS gcash_total_cents,
         COALESCE(SUM(CASE WHEN voided = 0 THEN 1 ELSE 0 END), 0)::int AS sale_count,
         COALESCE(SUM(CASE WHEN voided = 1 THEN 1 ELSE 0 END), 0)::int AS voided_count,
         COALESCE((SELECT last_seq FROM sale_days WHERE day = ?), 0)::int + 1 AS next_order_number
       FROM sales
       WHERE created_at >= ? AND created_at < ?`,
      [date, `${date} 00:00:00`, `${addDays(date, 1)} 00:00:00`],
    );
    res.json({
      date,
      cash_total_cents: row.cash_total_cents,
      gcash_total_cents: row.gcash_total_cents,
      sale_count: row.sale_count,
      voided_count: row.voided_count,
      // The last allocated sequence + 1. Intentional gap behavior: a
      // hard-deleted sale never recycles its order number.
      next_order_number: row.next_order_number,
    });
  });

  app.get("/api/sales/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const sale = id ? await saleWithItems(db, id) : undefined;
    if (!sale) return sendError(res, 404, "sale not found");
    res.json(sale);
  });

  // Hard-delete an unpaid sale. Paid sales are financially settled and stay
  // in the ledger; deleting one is refused. The paid check and the delete
  // happen under one row lock, so a concurrent "mark paid" can never slip in
  // between them. The sale_days counter is intentionally left alone: order
  // numbers never recycle.
  app.delete("/api/sales/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "sale not found");
    const outcome = await db.tx(async (tx) => {
      const sale = await tx.get("SELECT id, paid FROM sales WHERE id = ? FOR UPDATE", [id]);
      if (!sale) return "missing";
      if (sale.paid === 1) return "paid";
      await tx.run("DELETE FROM sale_items WHERE sale_id = ?", [id]);
      await tx.run("DELETE FROM sales WHERE id = ?", [id]);
      return "deleted";
    });
    if (outcome === "missing") return sendError(res, 404, "sale not found");
    if (outcome === "paid") return sendError(res, 400, "cannot delete a paid sale");
    res.status(204).end();
  });

  // Reversible void/paid flags: {voided?: 0|1, paid?: 0|1}, at least one
  // present. Unvoid (0) restores the sale to totals. paid 1 may also carry
  // received_cents (cash tender): stored with change_cents = received − total.
  // paid 0 clears both tender columns; paid 1 without received_cents (GCash)
  // leaves them as-is. Read and write happen under one row lock.
  // PAID_AT RULING: paid_at is when the money came in. Becoming paid stamps
  // it now, or noon of `paid_on` (YYYY-MM-DD, not before the day the sale
  // was rung up, not after today) for a forgotten order collected late.
  // Becoming unpaid clears it. Staying paid keeps it unless paid_on re-dates
  // it. Finance money in counts a sale in the month of its paid_at.
  app.patch("/api/sales/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "sale not found");
    const body = req.body ?? {};
    const receivedGiven = body.received_cents !== undefined;
    if (body.voided === undefined && body.paid === undefined && !receivedGiven) {
      return sendError(res, 400, "voided must be 0 or 1");
    }
    if (body.voided !== undefined && body.voided !== 0 && body.voided !== 1) {
      return sendError(res, 400, "voided must be 0 or 1");
    }
    if (body.paid !== undefined && body.paid !== 0 && body.paid !== 1) {
      return sendError(res, 400, "paid must be 0 or 1");
    }
    if (receivedGiven && (!isInt(body.received_cents) || body.received_cents < 0)) {
      return sendError(res, 400, "received_cents must be a non-negative integer");
    }
    const outcome = await db.tx(async (tx) => {
      const current = await tx.get(`SELECT ${SALE_COLS} FROM sales WHERE id = ? FOR UPDATE`, [id]);
      if (!current) return { status: 404, error: "sale not found" };
      const voided = body.voided ?? current.voided;
      const paid = body.paid ?? current.paid;
      if (receivedGiven && paid !== 1) {
        return { status: 400, error: "received_cents requires paid" };
      }
      if (receivedGiven && body.received_cents < current.total_cents) {
        return { status: 400, error: "received_cents must cover the total" };
      }
      const paidOnGiven = body.paid_on !== undefined && body.paid_on !== null;
      if (paidOnGiven && paid !== 1) {
        return { status: 400, error: "paid_on needs paid = 1" };
      }
      if (
        paidOnGiven &&
        typeof body.paid_on === "string" &&
        body.paid_on < current.created_at.slice(0, 10)
      ) {
        return { status: 400, error: "paid_on cannot be before the sale was rung up" };
      }
      let paidAt = null;
      if (paid === 1) {
        if (paidOnGiven) {
          const resolved =
            current.paid === 1
              ? restampPaidAt(current.paid_at, body.paid_on)
              : resolvePaidOn(body.paid_on);
          if (resolved.error) return { status: 400, error: resolved.error };
          paidAt = resolved.stamp;
        } else if (current.paid === 1) {
          paidAt = current.paid_at ?? current.created_at;
        } else {
          paidAt = nowStamp();
        }
        // Collected on the day it was rung up: never stamp it before the sale.
        if (paidAt < current.created_at) paidAt = current.created_at;
      }
      const received =
        paid === 1 && receivedGiven
          ? body.received_cents
          : paid === 0
            ? null
            : current.received_cents;
      const change =
        paid === 1 && receivedGiven
          ? body.received_cents - current.total_cents
          : paid === 0
            ? null
            : current.change_cents;
      await tx.run(
        "UPDATE sales SET voided = ?, paid = ?, received_cents = ?, change_cents = ?, paid_at = ? WHERE id = ?",
        [voided, paid, received, change, paidAt, id],
      );
      return { status: 200 };
    });
    if (outcome.error) return sendError(res, outcome.status, outcome.error);
    res.json(await saleWithItems(db, id));
  });

  // Replace a sale's items, recomputing total_cents server-side (client
  // totals ignored; lines already on the sale keep their recorded price).
  // Refused on voided sales: unvoid first. On a PAID cash sale the stored
  // tender must still cover the new total, and change_cents is recomputed.
  app.put("/api/sales/:id/items", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "sale not found");
    const { items, payment } = req.body ?? {};
    if (payment !== undefined && payment !== "cash" && payment !== "gcash") {
      return sendError(res, 400, "payment must be 'cash' or 'gcash'");
    }
    const outcome = await db.tx(async (tx) => {
      const current = await tx.get(`SELECT ${SALE_COLS} FROM sales WHERE id = ? FOR UPDATE`, [id]);
      if (!current) return { status: 404, error: "sale not found" };
      if (current.voided === 1) {
        return { status: 400, error: "unvoid sale before editing items" };
      }
      // Payment may ride along on an unpaid edit (Done sends the current
      // method). Paid sales are locked to their settled method.
      if (payment !== undefined && current.paid === 1 && payment !== current.payment) {
        return { status: 400, error: "cannot change payment on a paid sale" };
      }
      const existing = await tx.all(
        "SELECT menu_item_id, variant, unit_price_cents FROM sale_items WHERE sale_id = ?",
        [id],
      );
      const resolved = await resolveItemLines(tx, items, { existing });
      if (resolved.error) return { status: 400, error: resolved.error };
      let change = current.change_cents;
      if (current.paid === 1 && current.received_cents !== null) {
        if (current.received_cents < resolved.total) {
          return {
            status: 400,
            error: "received_cents no longer covers the new total; mark unpaid and settle again",
          };
        }
        change = current.received_cents - resolved.total;
      }
      await tx.run("DELETE FROM sale_items WHERE sale_id = ?", [id]);
      await insertLines(tx, id, resolved.lines);
      await tx.run(
        "UPDATE sales SET total_cents = ?, payment = ?, change_cents = ? WHERE id = ?",
        [resolved.total, payment ?? current.payment, change, id],
      );
      return { status: 200 };
    });
    if (outcome.error) return sendError(res, outcome.status, outcome.error);
    res.json(await saleWithItems(db, id));
  });
}
