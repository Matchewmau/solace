import { isValidDateString, nowStamp, manilaToday } from "../dates.mjs";
import { resolvePaidOn, restampPaidAt } from "../paid-on.mjs";
import { cleanText, paidFilter, parseId, sendError, TEXT_MAX, validateMoney } from "../http.mjs";

export function registerPayablesRoutes(app, { db }) {
  // --- payables (to-pay list with due dates) ---
  // OVERDUE RULING: "today" is the Manila business day. A payable is overdue
  // when paid = 0 AND due_date < today (Manila). Plain string comparison is valid
  // because due_date is stored zero-padded as YYYY-MM-DD.
  const PAYABLE_COLS = "id, label, amount_cents, due_date, paid, paid_at";

  async function payableRow(db, id) {
    return db.get(`SELECT ${PAYABLE_COLS} FROM payables WHERE id = ?`, [id]);
  }

  function validatePayableFields({ label, amount_cents, due_date, paid }) {
    if (cleanText(label, TEXT_MAX.label) === null) {
      return "label is required";
    }
    if (!validateMoney(amount_cents)) {
      return "amount_cents must be a non-negative integer";
    }
    if (!isValidDateString(due_date)) {
      return "due_date must be YYYY-MM-DD";
    }
    if (paid !== 0 && paid !== 1) {
      return "paid must be 0 or 1";
    }
    return null;
  }

  app.get("/api/payables", async (req, res) => {
    const where = [];
    const params = [];
    const paid = paidFilter(req.query, res);
    if (paid === undefined) return;
    if (paid) {
      where.push(paid.clause);
      params.push(paid.param);
    }
    if (req.query.overdue !== undefined) {
      if (req.query.overdue !== "1") {
        return sendError(res, 400, "overdue must be 1");
      }
      where.push("paid = 0 AND due_date < ?");
      params.push(manilaToday());
    }
    if (req.query.due_before !== undefined) {
      const cutoff = String(req.query.due_before);
      if (!isValidDateString(cutoff)) {
        return sendError(res, 400, "due_before must be YYYY-MM-DD");
      }
      where.push("due_date <= ?");
      params.push(cutoff);
    }
    const rows = await db.all(
      `SELECT ${PAYABLE_COLS} FROM payables${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id`,
      params,
    );
    res.json(rows);
  });

  app.post("/api/payables", async (req, res) => {
    const { label, amount_cents, due_date, paid = 0, paid_on } = req.body ?? {};
    const error = validatePayableFields({ label, amount_cents, due_date, paid });
    if (error) return sendError(res, 400, error);
    if (paid_on !== undefined && paid_on !== null && paid !== 1) {
      return sendError(res, 400, "paid_on needs paid = 1");
    }
    let paidAt = null;
    if (paid === 1) {
      const resolved = resolvePaidOn(paid_on);
      if (resolved.error) return sendError(res, 400, resolved.error);
      paidAt = resolved.stamp;
    }
    const info = await db.run(
      "INSERT INTO payables (label, amount_cents, due_date, paid, paid_at) VALUES (?, ?, ?, ?, ?) returning id",
      [label.trim(), amount_cents, due_date, paid, paidAt],
    );
    res.status(201).json(await payableRow(db, info.lastInsertRowid));
  });

  app.get("/api/payables/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const row = id ? await payableRow(db, id) : undefined;
    if (!row) return sendError(res, 404, "payable not found");
    res.json(row);
  });

  app.patch("/api/payables/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id ? await payableRow(db, id) : undefined;
    if (!current) return sendError(res, 404, "payable not found");
    const body = req.body ?? {};
    const {
      label = current.label,
      amount_cents = current.amount_cents,
      due_date = current.due_date,
      paid = current.paid,
    } = body;
    const error = validatePayableFields({
      label,
      amount_cents,
      due_date,
      paid,
    });
    if (error) return sendError(res, 400, error);
    // paid_at is history: an edit never touches it unless paid_on is sent.
    // paid_on on an unpaid payable pays it on that day; on a paid one it
    // re-dates the payment (e.g. fixing a paid row with no date).
    const paidOnGiven = body.paid_on !== undefined && body.paid_on !== null;
    if (paidOnGiven && paid !== 1) {
      return sendError(res, 400, "paid_on needs paid = 1");
    }
    let paidAt = null;
    if (paid === 1) {
      if (paidOnGiven) {
        const resolved =
          current.paid === 1
            ? restampPaidAt(current.paid_at, body.paid_on)
            : resolvePaidOn(body.paid_on);
        if (resolved.error) return sendError(res, 400, resolved.error);
        paidAt = resolved.stamp;
      } else {
        paidAt = current.paid === 1 ? current.paid_at : nowStamp();
      }
    }
    await db.run(
      "UPDATE payables SET label = ?, amount_cents = ?, due_date = ?, paid = ?, paid_at = ? WHERE id = ?",
      [label.trim(), amount_cents, due_date, paid, paidAt, id],
    );
    res.json(await payableRow(db, id));
  });

  app.delete("/api/payables/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "payable not found");
    const info = await db.run("DELETE FROM payables WHERE id = ?", [id]);
    if (info.changes === 0) return sendError(res, 404, "payable not found");
    res.status(204).end();
  });
}
