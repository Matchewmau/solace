import { nowStamp } from "../dates.mjs";
import { isInt, parseId, sendError } from "../http.mjs";
import { parseVariants } from "../variants.mjs";

export function registerSalesRoutes(app, { db }) {
  // --- sales ---
  const SALE_COLS =
    "id, total_cents, payment, voided, paid, daily_seq, received_cents, change_cents, created_at";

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

  // Shared by POST /api/sales and PUT /api/sales/:id/items: look up ACTIVE
  // prices and compute the total server-side. Client-supplied totals are
  // ignored (never read). Returns {lines} or {error}.
  async function resolveItemLines(items) {
    if (!Array.isArray(items) || items.length === 0) {
      return { error: "items must be a non-empty array" };
    }
    const lines = [];
    for (const line of items) {
      const menuItemId = line?.menu_item_id;
      const qty = line?.qty;
      if (!isInt(menuItemId)) {
        return { error: "menu_item_id must be an integer" };
      }
      if (!isInt(qty) || qty < 1) {
        return { error: "qty must be an integer of at least 1" };
      }
      const menuItem = await db.get(
        "SELECT id, price_cents, variants FROM menu_items WHERE id = ? AND active = 1",
        [menuItemId],
      );
      if (!menuItem) {
        return { error: `unknown or inactive menu_item_id: ${menuItemId}` };
      }
      const allowed = parseVariants(menuItem.variants);
      const variant = line?.variant ?? null;
      if (variant === null) {
        lines.push({
          menu_item_id: menuItem.id,
          qty,
          unit_price_cents: menuItem.price_cents,
          variant: null,
        });
        continue;
      }
      if (typeof variant !== "string" || !allowed.includes(variant)) {
        return { error: `unknown variant: ${variant}` };
      }
      lines.push({
        menu_item_id: menuItem.id,
        qty,
        unit_price_cents: menuItem.price_cents,
        variant,
      });
    }
    return { lines };
  }

  app.post("/api/sales", async (req, res) => {
    const { payment, items, paid = 0 } = req.body ?? {};
    if (payment !== "cash" && payment !== "gcash") {
      return sendError(res, 400, "payment must be 'cash' or 'gcash'");
    }
    if (paid !== 0 && paid !== 1) {
      return sendError(res, 400, "paid must be 0 or 1");
    }
    // Look up ACTIVE prices; the total is always computed server-side.
    const resolved = await resolveItemLines(items);
    if (resolved.error) {
      return sendError(res, 400, resolved.error);
    }
    const lines = resolved.lines;
    const total = lines.reduce(
      (sum, line) => sum + line.unit_price_cents * line.qty,
      0,
    );
    // The server owns the daily Order # sequence. The sale_days upsert
    // allocates the next number atomically inside the same transaction as
    // the sale and its items, so concurrent Done taps can never duplicate
    // numbers and hard deletes leave an intentional gap.
    const stamp = nowStamp();
    const day = stamp.slice(0, 10);
    const result = await db.tx(async (tx) => {
      const dayRow = await tx.get(
        `insert into sale_days (day, last_seq) values (?, 1)
         on conflict (day) do update set last_seq = sale_days.last_seq + 1
         returning last_seq`,
        [day],
      );
      const sale = await tx.run(
        `insert into sales
           (total_cents, payment, paid, daily_seq, created_at)
         values (?, ?, ?, ?, ?) returning id`,
        [total, payment, paid, dayRow.last_seq, stamp],
      );
      for (const line of lines) {
        await tx.run(
          `insert into sale_items
             (sale_id, menu_item_id, qty, unit_price_cents, variant)
           values (?, ?, ?, ?, ?)`,
          [
            sale.lastInsertRowid,
            line.menu_item_id,
            line.qty,
            line.unit_price_cents,
            line.variant,
          ],
        );
      }
      return sale.lastInsertRowid;
    });
    res.status(201).json(await saleWithItems(db, result));
  });

  app.get("/api/sales", async (req, res) => {
    const where = [];
    const params = [];
    if (req.query.voided !== undefined) {
      if (req.query.voided !== "0" && req.query.voided !== "1") {
        return sendError(res, 400, "voided must be 0 or 1");
      }
      where.push("voided = ?");
      params.push(Number(req.query.voided));
    }
    // ISO date prefix filters on the sortable YYYY-MM-DD HH:MM:SS stamps.
    if (req.query.since !== undefined) {
      where.push("created_at >= ?");
      params.push(String(req.query.since));
    }
    if (req.query.until !== undefined) {
      const until = String(req.query.until);
      where.push("created_at <= ?");
      params.push(
        /^\d{4}-\d{2}-\d{2}$/.test(until) ? `${until} 23:59:59` : until,
      );
    }
    const rows = await db.all(
      `SELECT ${SALE_COLS} FROM sales${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id`,
      params,
    );
    res.json(rows);
  });

  // --- daily summary (registered BEFORE /:id so /summary is never swallowed) ---
  // DAY-BOUNDARY RULING (binds Task 8 + Task 13): the day is the UTC calendar
  // date, i.e. the created_at TEXT prefix YYYY-MM-DD. created_at stamps are
  // written in UTC ("YYYY-MM-DD HH:MM:SS" via Date.toISOString), so filtering
  // `created_at LIKE 'date%'` selects exactly one UTC date. Valid because shop
  // hours 2pm-10pm PHT = 06:00-14:00 UTC, always inside one UTC date; no
  // overnight sales exist.
  app.get("/api/sales/summary", async (req, res) => {
    const raw = req.query.date;
    const date =
      raw === undefined ? new Date().toISOString().slice(0, 10) : String(raw);
    const dayStart = new Date(`${date}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      Number.isNaN(dayStart.getTime()) ||
      dayStart.toISOString().slice(0, 10) !== date
    ) {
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
       WHERE created_at LIKE ?`,
      [date, `${date}%`],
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
  // in the ledger; deleting one is refused. Items go first inside the same
  // transaction so a failure can never leave orphaned lines. The sale_days
  // counter is intentionally left alone: order numbers never recycle.
  app.delete("/api/sales/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const sale = id
      ? await db.get("SELECT id, paid FROM sales WHERE id = ?", [id])
      : undefined;
    if (!sale) return sendError(res, 404, "sale not found");
    if (sale.paid === 1) {
      return sendError(res, 400, "cannot delete a paid sale");
    }
    await db.tx(async (tx) => {
      await tx.run("DELETE FROM sale_items WHERE sale_id = ?", [id]);
      await tx.run("DELETE FROM sales WHERE id = ?", [id]);
    });
    res.status(204).end();
  });

  // Reversible void/paid flags: {voided?: 0|1, paid?: 0|1}, at least one
  // present. Unvoid (0) restores the sale to totals. paid 1 may also carry
  // received_cents (cash tender): stored with change_cents = received − total.
  // paid 0 clears both tender columns; paid 1 without received_cents (GCash)
  // leaves them as-is.
  app.patch("/api/sales/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id
      ? await db.get(`SELECT ${SALE_COLS} FROM sales WHERE id = ?`, [id])
      : undefined;
    if (!current) return sendError(res, 404, "sale not found");
    const body = req.body ?? {};
    const { voided = current.voided, paid = current.paid } = body;
    const receivedGiven = body.received_cents !== undefined;
    if (body.voided === undefined && body.paid === undefined && !receivedGiven) {
      return sendError(res, 400, "voided must be 0 or 1");
    }
    if (voided !== 0 && voided !== 1) {
      return sendError(res, 400, "voided must be 0 or 1");
    }
    if (paid !== 0 && paid !== 1) {
      return sendError(res, 400, "paid must be 0 or 1");
    }
    if (receivedGiven && paid !== 1) {
      return sendError(res, 400, "received_cents requires paid");
    }
    if (receivedGiven && (!isInt(body.received_cents) || body.received_cents < 0)) {
      return sendError(res, 400, "received_cents must be a non-negative integer");
    }
    if (receivedGiven && body.received_cents < current.total_cents) {
      return sendError(res, 400, "received_cents must cover the total");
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
    await db.run(
      "UPDATE sales SET voided = ?, paid = ?, received_cents = ?, change_cents = ? WHERE id = ?",
      [voided, paid, received, change, id],
    );
    res.json(await saleWithItems(db, id));
  });

  // Replace a sale's items, recomputing total_cents from ACTIVE prices with
  // the same rules as POST (client totals ignored). Refused on voided sales:
  // unvoid first. Shop practice is void + re-ring; this endpoint exists so
  // corrections stay server-priced without deleting history.
  app.put("/api/sales/:id/items", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id
      ? await db.get(`SELECT ${SALE_COLS} FROM sales WHERE id = ?`, [id])
      : undefined;
    if (!current) return sendError(res, 404, "sale not found");
    if (current.voided === 1) {
      return sendError(res, 400, "unvoid sale before editing items");
    }
    const { items, payment } = req.body ?? {};
    // Payment may ride along on an unpaid edit (Done sends the current
    // method). Paid sales are locked: switching method after settlement
    // would desync received/change accounting, so only the same method
    // passes. Omitting payment keeps the sale's stored method.
    if (payment !== undefined) {
      if (payment !== "cash" && payment !== "gcash") {
        return sendError(res, 400, "payment must be 'cash' or 'gcash'");
      }
      if (current.paid === 1 && payment !== current.payment) {
        return sendError(res, 400, "cannot change payment on a paid sale");
      }
    }
    const nextPayment = payment === undefined ? current.payment : payment;
    const resolved = await resolveItemLines(items);
    if (resolved.error) {
      return sendError(res, 400, resolved.error);
    }
    const lines = resolved.lines;
    const total = lines.reduce(
      (sum, line) => sum + line.unit_price_cents * line.qty,
      0,
    );
    await db.tx(async (tx) => {
      await tx.run("DELETE FROM sale_items WHERE sale_id = ?", [id]);
      for (const line of lines) {
        await tx.run(
          `INSERT INTO sale_items
             (sale_id, menu_item_id, qty, unit_price_cents, variant)
           VALUES (?, ?, ?, ?, ?)`,
          [id, line.menu_item_id, line.qty, line.unit_price_cents, line.variant],
        );
      }
      await tx.run(
        "UPDATE sales SET total_cents = ?, payment = ? WHERE id = ?",
        [total, nextPayment, id],
      );
    });
    res.json(await saleWithItems(db, id));
  });
}
