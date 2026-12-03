import { nowStamp } from "../dates.mjs";
import { cleanText, parseId, sendError, TEXT_MAX, validateMoney } from "../http.mjs";

export function registerSalariesRoutes(app, { db }) {
  // --- salaries (paid salary ledger; paid_at is server-stamped) ---
  const SALARY_COLS = "id, name, amount_cents, note, paid_at";

  async function salaryRow(db, id) {
    return db.get(`SELECT ${SALARY_COLS} FROM salaries WHERE id = ?`, [id]);
  }

  function validateSalaryFields({ name, amount_cents, note }) {
    if (cleanText(name, TEXT_MAX.name) === null) {
      return "name is required";
    }
    if (!validateMoney(amount_cents)) {
      return "amount_cents must be a non-negative integer";
    }
    if (typeof note !== "string" || note.length > TEXT_MAX.note) {
      return "note must be a string";
    }
    return null;
  }

  app.get("/api/salaries", async (req, res) => {
    res.json(
      await db.all(`SELECT ${SALARY_COLS} FROM salaries ORDER BY id DESC`),
    );
  });

  app.post("/api/salaries", async (req, res) => {
    // No date input: every logged salary is stamped at insert time (Manila wall time).
    const { name, amount_cents, note = "" } = req.body ?? {};
    const error = validateSalaryFields({ name, amount_cents, note });
    if (error) return sendError(res, 400, error);
    const info = await db.run(
      "INSERT INTO salaries (name, amount_cents, note, paid_at) VALUES (?, ?, ?, ?) returning id",
      [name.trim(), amount_cents, note, nowStamp()],
    );
    res.status(201).json(await salaryRow(db, info.lastInsertRowid));
  });

  app.get("/api/salaries/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const row = id ? await salaryRow(db, id) : undefined;
    if (!row) return sendError(res, 404, "salary not found");
    res.json(row);
  });

  app.patch("/api/salaries/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id ? await salaryRow(db, id) : undefined;
    if (!current) return sendError(res, 404, "salary not found");
    const {
      name = current.name,
      amount_cents = current.amount_cents,
      note = current.note,
    } = req.body ?? {};
    const error = validateSalaryFields({ name, amount_cents, note });
    if (error) return sendError(res, 400, error);
    await db.run(
      "UPDATE salaries SET name = ?, amount_cents = ?, note = ? WHERE id = ?",
      [name.trim(), amount_cents, note, id],
    );
    res.json(await salaryRow(db, id));
  });

  app.delete("/api/salaries/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "salary not found");
    const info = await db.run("DELETE FROM salaries WHERE id = ?", [id]);
    if (info.changes === 0) return sendError(res, 404, "salary not found");
    res.status(204).end();
  });
}
