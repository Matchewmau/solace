import { isValidDateString } from "../dates.mjs";
import { cleanText, parseId, sendError, TEXT_MAX, validateMoney } from "../http.mjs";

export function registerExpensesRoutes(app, { db }) {
  // --- expenses ---
  // No paid flag on this table (money-out records, not to-pay items), so no
  // ?paid filter here; unknown query params are ignored per convention.
  const EXPENSE_COLS = "id, date, category, amount_cents, note";

  async function expenseRow(db, id) {
    return db.get(`SELECT ${EXPENSE_COLS} FROM expenses WHERE id = ?`, [id]);
  }

  function validateExpenseFields({ date, category, amount_cents, note }) {
    if (!isValidDateString(date)) {
      return "date must be YYYY-MM-DD";
    }
    if (cleanText(category, TEXT_MAX.category) === null) {
      return "category is required";
    }
    if (!validateMoney(amount_cents)) {
      return "amount_cents must be a non-negative integer";
    }
    if (typeof note !== "string" || note.length > TEXT_MAX.note) {
      return "note must be a string";
    }
    return null;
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
      [date, category.trim(), amount_cents, note],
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
    const error = validateExpenseFields({ date, category, amount_cents, note });
    if (error) return sendError(res, 400, error);
    await db.run(
      "UPDATE expenses SET date = ?, category = ?, amount_cents = ?, note = ? WHERE id = ?",
      [date, category.trim(), amount_cents, note, id],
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
