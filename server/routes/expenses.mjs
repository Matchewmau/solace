import { isValidDateString, manilaToday } from "../dates.mjs";
import { cleanText, isInt, parseId, sendError, TEXT_MAX } from "../http.mjs";

// Case/whitespace-insensitive key for a category: "  gas   Money " and
// "Gas money" are the same bucket.
export function categoryKey(value) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function registerExpensesRoutes(app, { db }) {
  // --- expenses ---
  // No paid flag on this table (money-out records, not to-pay items), so no
  // ?paid filter here; unknown query params are ignored per convention.
  const EXPENSE_COLS = "id, date, category, amount_cents, note";

  async function expenseRow(db, id) {
    return db.get(`SELECT ${EXPENSE_COLS} FROM expenses WHERE id = ?`, [id]);
  }

  // `checkFuture` is false when an edit keeps the row's stored date, so an
  // old row with a bad date can still have its note or amount fixed.
  function validateExpenseFields(
    { date, category, amount_cents, note },
    { checkFuture = true } = {},
  ) {
    if (!isValidDateString(date)) {
      return "date must be YYYY-MM-DD";
    }
    if (checkFuture && date > manilaToday()) {
      return "date can't be after today (Manila time)";
    }
    if (cleanText(category, TEXT_MAX.category) === null) {
      return "category is required";
    }
    if (!isInt(amount_cents) || amount_cents <= 0) {
      return "amount_cents must be a positive whole number of centavos";
    }
    if (typeof note !== "string" || note.length > TEXT_MAX.note) {
      return "note must be a string";
    }
    return null;
  }

  // Free-text categories split totals ("gas" vs "Gas"). Collapse spacing,
  // then reuse the most used existing spelling that matches ignoring case
  // (ties go to the most recent row). `excludeId` leaves the row being
  // edited out, so fixing the only "gas money" row to "Gas money" sticks.
  async function canonicalCategory(raw, excludeId = null) {
    const tidy = raw.trim().replace(/\s+/g, " ");
    const key = tidy.toLowerCase();
    const rows = await db.all(
      `SELECT category, COUNT(*)::int AS uses, MAX(id)::int AS last_id
         FROM expenses
        WHERE id <> ?
        GROUP BY category`,
      [excludeId ?? 0],
    );
    const best = rows
      .filter((row) => categoryKey(row.category) === key)
      .sort((a, b) => b.uses - a.uses || b.last_id - a.last_id)[0];
    return best ? best.category : tidy;
  }

  app.get("/api/expenses", async (req, res) => {
    res.json(
      await db.all(`SELECT ${EXPENSE_COLS} FROM expenses ORDER BY id`),
    );
  });

  app.post("/api/expenses", async (req, res) => {
    const { date, category, amount_cents, note = "" } = req.body ?? {};
    const error = validateExpenseFields({ date, category, amount_cents, note });
    if (error) return sendError(res, 400, error);
    const info = await db.run(
      "INSERT INTO expenses (date, category, amount_cents, note) VALUES (?, ?, ?, ?) returning id",
      [date, await canonicalCategory(category), amount_cents, note],
    );
    res.status(201).json(await expenseRow(db, info.lastInsertRowid));
  });

  app.get("/api/expenses/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const row = id ? await expenseRow(db, id) : undefined;
    if (!row) return sendError(res, 404, "expense not found");
    res.json(row);
  });

  app.patch("/api/expenses/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id ? await expenseRow(db, id) : undefined;
    if (!current) return sendError(res, 404, "expense not found");
    const {
      date = current.date,
      category = current.category,
      amount_cents = current.amount_cents,
      note = current.note,
    } = req.body ?? {};
    const error = validateExpenseFields(
      { date, category, amount_cents, note },
      { checkFuture: date !== current.date },
    );
    if (error) return sendError(res, 400, error);
    // Only re-spell a category the edit actually changes.
    const nextCategory =
      category.trim() === current.category.trim()
        ? current.category
        : await canonicalCategory(category, id);
    await db.run(
      "UPDATE expenses SET date = ?, category = ?, amount_cents = ?, note = ? WHERE id = ?",
      [date, nextCategory, amount_cents, note, id],
    );
    res.json(await expenseRow(db, id));
  });

  app.delete("/api/expenses/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "expense not found");
    const info = await db.run("DELETE FROM expenses WHERE id = ?", [id]);
    if (info.changes === 0) return sendError(res, 404, "expense not found");
    res.status(204).end();
  });
}
