import { addDays, isValidDateString, lastDayOfMonth, manilaToday } from "../dates.mjs";
import { TEXT_MAX, cleanText, isInt, parseId, sendError } from "../http.mjs";

export const OWNER_KINDS = ["top_up", "withdrawal"];

// OWNER MONEY RULING: cash the owner puts into the business (top_up) or
// takes out of it (withdrawal). It is its own entry type: never a sale,
// never an expense, so it never changes money in, money out or net on the
// dashboard or the Finance month. The Finance statement shows it on a
// separate line. Dated by the Manila business day it happened (like
// expenses); a future day is refused.
export function registerOwnerRoutes(app, { db }) {
  const OWNER_COLS = "id, kind, amount_cents, date, note";

  async function ownerRow(db, id) {
    return db.get(`SELECT ${OWNER_COLS} FROM owner_entries WHERE id = ?`, [id]);
  }

  app.get("/api/owner-entries", async (req, res) => {
    if (req.query.month !== undefined) {
      const month = String(req.query.month);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        return sendError(res, 400, "month must be YYYY-MM");
      }
      return res.json(
        await db.all(
          `SELECT ${OWNER_COLS} FROM owner_entries WHERE date >= ? AND date < ? ORDER BY date DESC, id DESC`,
          [`${month}-01`, addDays(lastDayOfMonth(month), 1)],
        ),
      );
    }
    res.json(await db.all(`SELECT ${OWNER_COLS} FROM owner_entries ORDER BY date DESC, id DESC`));
  });

  app.post("/api/owner-entries", async (req, res) => {
    const { kind, amount_cents, date = manilaToday(), note = "" } = req.body ?? {};
    if (!OWNER_KINDS.includes(kind)) {
      return sendError(res, 400, "kind must be top_up or withdrawal");
    }
    if (!isInt(amount_cents) || amount_cents <= 0) {
      return sendError(res, 400, "amount_cents must be a positive integer");
    }
    if (!isValidDateString(date)) return sendError(res, 400, "date must be YYYY-MM-DD");
    if (date > manilaToday()) {
      return sendError(res, 400, "date can't be after today (Manila time)");
    }
    const cleanNote = cleanText(note, TEXT_MAX.note, { allowEmpty: true });
    if (cleanNote === null) return sendError(res, 400, "note must be a string");
    const info = await db.run(
      "INSERT INTO owner_entries (kind, amount_cents, date, note) VALUES (?, ?, ?, ?) returning id",
      [kind, amount_cents, date, cleanNote],
    );
    res.status(201).json(await ownerRow(db, info.lastInsertRowid));
  });

  app.delete("/api/owner-entries/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "entry not found");
    const info = await db.run("DELETE FROM owner_entries WHERE id = ?", [id]);
    if (info.changes === 0) return sendError(res, 404, "entry not found");
    res.status(204).end();
  });
}
