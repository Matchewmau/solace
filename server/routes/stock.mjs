import { nowStamp } from "../dates.mjs";
import { isConstraintViolation } from "../db/sql.mjs";
import { isInt, parseId, sendError } from "../http.mjs";

export function registerStockRoutes(app, { db }) {
  // --- stock_items + stock_movements (Task 10: inventory ledger) ---
  // LEDGER RULING (binds Task 10): stock_movements is the ledger and
  // stock_items.qty is the cached balance. POST /api/stock_movements inserts
  // the movement row AND applies its delta to the item qty in the SAME
  // database transaction, so the two can never diverge. The client
  // never writes qty directly for corrections: "set count" POSTs an
  // adjustment movement with delta = newCount - currentQty (direct PATCH of
  // qty stays allowed by the API, but the client uses movements for every
  // qty change so the audit trail is complete). Recipe auto-deduction on
  // sale is explicitly NOT built (spec non-goal).
  const STOCK_COLS = "id, name, unit, qty, low_threshold, price_cents";
  const MOVEMENT_COLS = "id, stock_item_id, delta, reason, note, created_at";
  const MOVEMENT_SELECT = `sm.id, sm.stock_item_id, sm.delta, sm.reason, sm.note,
    sm.created_at, si.name AS item_name, si.unit AS item_unit`;
  const MOVEMENT_REASONS = new Set([
    "delivery",
    "used",
    "adjustment",
    "waste",
  ]);

  function isNonNegNumber(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
  }

  async function stockRow(db, id) {
    return db.get(`SELECT ${STOCK_COLS} FROM stock_items WHERE id = ?`, [id]);
  }

  app.get("/api/stock_items", async (req, res) => {
    if (req.query.low === "1") {
      return res.json(
        await db.all(
          `SELECT ${STOCK_COLS} FROM stock_items WHERE qty <= low_threshold ORDER BY id`,
        ),
      );
    }
    res.json(
      await db.all(`SELECT ${STOCK_COLS} FROM stock_items ORDER BY id`),
    );
  });

  app.post("/api/stock_items", async (req, res) => {
    const { name, unit, qty = 0, low_threshold = 0, price_cents = 0 } =
      req.body ?? {};
    if (typeof name !== "string" || name.trim() === "") {
      return sendError(res, 400, "name is required");
    }
    if (typeof unit !== "string") {
      return sendError(res, 400, "unit is required");
    }
    if (!isNonNegNumber(qty)) {
      return sendError(res, 400, "qty must be a non-negative number");
    }
    if (!isNonNegNumber(low_threshold)) {
      return sendError(res, 400, "low_threshold must be a non-negative number");
    }
    if (!isInt(price_cents) || price_cents < 0) {
      return sendError(res, 400, "price_cents must be a non-negative integer");
    }
    const info = await db.run(
      "INSERT INTO stock_items (name, unit, qty, low_threshold, price_cents) VALUES (?, ?, ?, ?, ?) returning id",
      [name.trim(), unit, qty, low_threshold, price_cents],
    );
    res.status(201).json(await stockRow(db, info.lastInsertRowid));
  });

  app.get("/api/stock_items/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const row = id ? await stockRow(db, id) : undefined;
    if (!row) return sendError(res, 404, "stock item not found");
    res.json(row);
  });

  app.patch("/api/stock_items/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id ? await stockRow(db, id) : undefined;
    if (!current) return sendError(res, 404, "stock item not found");
    const {
      name = current.name,
      unit = current.unit,
      qty = current.qty,
      low_threshold = current.low_threshold,
      price_cents = current.price_cents,
    } = req.body ?? {};
    if (typeof name !== "string" || name.trim() === "") {
      return sendError(res, 400, "name is required");
    }
    if (typeof unit !== "string") {
      return sendError(res, 400, "unit is required");
    }
    if (!isNonNegNumber(qty)) {
      return sendError(res, 400, "qty must be a non-negative number");
    }
    if (!isNonNegNumber(low_threshold)) {
      return sendError(res, 400, "low_threshold must be a non-negative number");
    }
    if (!isInt(price_cents) || price_cents < 0) {
      return sendError(res, 400, "price_cents must be a non-negative integer");
    }
    await db.run(
      "UPDATE stock_items SET name = ?, unit = ?, qty = ?, low_threshold = ?, price_cents = ? WHERE id = ?",
      [name.trim(), unit, qty, low_threshold, price_cents, id],
    );
    res.json(await stockRow(db, id));
  });

  app.delete("/api/stock_items/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "stock item not found");
    try {
      const info = await db.run("DELETE FROM stock_items WHERE id = ?", [id]);
      if (info.changes === 0)
        return sendError(res, 404, "stock item not found");
    } catch (err) {
      if (isConstraintViolation(err)) {
        return sendError(res, 400, "stock item has movements");
      }
      throw err;
    }
    res.status(204).end();
  });

  app.post("/api/stock_movements", async (req, res) => {
    const { stock_item_id, delta, reason, note = null } = req.body ?? {};
    if (!MOVEMENT_REASONS.has(reason)) {
      return sendError(
        res,
        400,
        "reason must be delivery, used, adjustment, or waste",
      );
    }
    if (typeof delta !== "number" || !Number.isFinite(delta) || delta === 0) {
      return sendError(res, 400, "delta must be a non-zero number");
    }
    if (!isInt(stock_item_id)) {
      return sendError(res, 400, "stock_item_id must be an integer");
    }
    if (note !== null && typeof note !== "string") {
      return sendError(res, 400, "note must be a string");
    }
    const trimmedNote = typeof note === "string" ? note.trim() : null;
    if (trimmedNote !== null && trimmedNote.length > 120) {
      return sendError(res, 400, "note must be 120 characters or fewer");
    }
    const storedNote = trimmedNote === "" ? null : trimmedNote;
    const item = await stockRow(db, stock_item_id);
    if (!item) return sendError(res, 404, "stock item not found");
    const nextQty = item.qty + delta;
    if (nextQty < 0) {
      return sendError(res, 400, "movement would make qty negative");
    }
    const movementId = await db.tx(async (tx) => {
      const info = await tx.run(
        "INSERT INTO stock_movements (stock_item_id, delta, reason, note, created_at) VALUES (?, ?, ?, ?, ?) returning id",
        [stock_item_id, delta, reason, storedNote, nowStamp()],
      );
      await tx.run("UPDATE stock_items SET qty = ? WHERE id = ?", [
        nextQty,
        stock_item_id,
      ]);
      return info.lastInsertRowid;
    });
    res
      .status(201)
      .json(
        await db.get(
          `SELECT ${MOVEMENT_COLS} FROM stock_movements WHERE id = ?`,
          [movementId],
        ),
      );
  });

  app.get("/api/stock_movements", async (req, res) => {
    if (req.query.stock_item_id !== undefined) {
      const stockItemId = Number(req.query.stock_item_id);
      if (!isInt(stockItemId)) {
        return sendError(res, 400, "stock_item_id must be an integer");
      }
      return res.json(
        await db.all(
          `SELECT ${MOVEMENT_SELECT}
             FROM stock_movements sm
             LEFT JOIN stock_items si ON si.id = sm.stock_item_id
             WHERE sm.stock_item_id = ?
             ORDER BY sm.id DESC`,
          [stockItemId],
        ),
      );
    }
    res.json(
      await db.all(
        `SELECT ${MOVEMENT_SELECT}
           FROM stock_movements sm
           LEFT JOIN stock_items si ON si.id = sm.stock_item_id
           ORDER BY sm.id DESC`,
      ),
    );
  });
}
