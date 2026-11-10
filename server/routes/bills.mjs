import { addFrequency, isValidDateString, nowStamp } from "../dates.mjs";
import {
  isInt,
  paidFilter,
  parseId,
  sendError,
  validateMoney,
} from "../http.mjs";

export function registerBillsRoutes(app, { db }) {
  // --- bills (recurring to-pay items) ---
  const BILL_COLS =
    "id, name, amount_cents, due_date, due_day, frequency, end_date, alert_days, paid, paid_at, series_id, source_bill_id";

  async function billRow(db, id) {
    return db.get(`SELECT ${BILL_COLS} FROM bills WHERE id = ?`, [id]);
  }

  function validateBillFields({
    name,
    amount_cents,
    due_date,
    frequency,
    end_date,
    alert_days,
    paid,
  }) {
    if (typeof name !== "string" || name.trim() === "") {
      return "name is required";
    }
    if (!validateMoney(amount_cents)) {
      return "amount_cents must be a non-negative integer";
    }
    if (!isValidDateString(due_date)) {
      return "due_date must be YYYY-MM-DD";
    }
    if (frequency !== "weekly" && frequency !== "monthly") {
      return "frequency must be weekly or monthly";
    }
    if (end_date !== null && end_date !== undefined) {
      if (!isValidDateString(end_date)) {
        return "end_date must be YYYY-MM-DD";
      }
      if (end_date < due_date) {
        return "end_date must be on or after due_date";
      }
    }
    if (!isInt(alert_days) || alert_days < 1 || alert_days > 30) {
      return "alert_days must be an integer from 1 to 30";
    }
    if (paid !== 0 && paid !== 1) {
      return "paid must be 0 or 1";
    }
    return null;
  }

  app.get("/api/bills", async (req, res) => {
    const where = [];
    const params = [];
    const paid = paidFilter(req.query, res);
    if (paid === undefined) return;
    if (paid) {
      where.push(paid.clause);
      params.push(paid.param);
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
      `SELECT ${BILL_COLS} FROM bills${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY paid ASC, due_date ASC, id ASC`,
      params,
    );
    res.json(rows);
  });

  app.post("/api/bills", async (req, res) => {
    const {
      name,
      amount_cents,
      due_date,
      frequency = "monthly",
      end_date = null,
      alert_days = 3,
      paid = 0,
    } = req.body ?? {};
    const error = validateBillFields({
      name,
      amount_cents,
      due_date,
      frequency,
      end_date,
      alert_days,
      paid,
    });
    if (error) return sendError(res, 400, error);
    const paidAt = paid === 1 ? nowStamp() : null;
    const dueDay = Number(due_date.slice(8, 10));
    const insertedId = await db.tx(async (tx) => {
      const info = await tx.run(
        "INSERT INTO bills (name, amount_cents, due_date, due_day, frequency, end_date, alert_days, paid, paid_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) returning id",
        [
          name.trim(),
          amount_cents,
          due_date,
          dueDay,
          frequency,
          end_date,
          alert_days,
          paid,
          paidAt,
        ],
      );
      await tx.run("UPDATE bills SET series_id = ? WHERE id = ?", [
        info.lastInsertRowid,
        info.lastInsertRowid,
      ]);
      return info.lastInsertRowid;
    });
    res.status(201).json(await billRow(db, insertedId));
  });

  app.get("/api/bills/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const row = id ? await billRow(db, id) : undefined;
    if (!row) return sendError(res, 404, "bill not found");
    res.json(row);
  });

  app.patch("/api/bills/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id ? await billRow(db, id) : undefined;
    if (!current) return sendError(res, 404, "bill not found");
    const {
      name = current.name,
      amount_cents = current.amount_cents,
      due_date = current.due_date,
      frequency = current.frequency,
      end_date = current.end_date,
      alert_days = current.alert_days,
      paid = current.paid,
    } = req.body ?? {};
    const error = validateBillFields({
      name,
      amount_cents,
      due_date,
      frequency,
      end_date,
      alert_days,
      paid,
    });
    if (error) return sendError(res, 400, error);
    const dueDay = Number(due_date.slice(8, 10));
    const paidAt =
      paid === 1 ? (current.paid === 1 ? current.paid_at : nowStamp()) : null;
    const applyUpdate = (runner, nextPaid) =>
      runner.run(
        "UPDATE bills SET name = ?, amount_cents = ?, due_date = ?, due_day = ?, frequency = ?, end_date = ?, alert_days = ?, paid = ?, paid_at = ? WHERE id = ?",
        [
          name.trim(),
          amount_cents,
          due_date,
          dueDay,
          frequency,
          end_date,
          alert_days,
          nextPaid,
          paidAt,
          id,
        ],
      );

    if (current.paid === 0 && paid === 1) {
      // Paying a cycle finishes it and spawns the next occurrence unless the
      // inclusive end date has passed or a child already exists.
      await db.tx(async (tx) => {
        await applyUpdate(tx, 1);
        const nextDue = addFrequency(due_date, frequency);
        const child = await tx.get(
          "SELECT id FROM bills WHERE source_bill_id = ? LIMIT 1",
          [id],
        );
        if (!child && (end_date === null || nextDue <= end_date)) {
          await tx.run(
            "INSERT INTO bills (name, amount_cents, due_date, due_day, frequency, end_date, alert_days, paid, paid_at, series_id, source_bill_id) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)",
            [
              name.trim(),
              amount_cents,
              nextDue,
              Number(nextDue.slice(8, 10)),
              frequency,
              end_date,
              alert_days,
              current.series_id ?? current.id,
              id,
            ],
          );
        }
      });
    } else if (current.paid === 1 && paid === 0) {
      const child = await db.get(
        "SELECT id, paid FROM bills WHERE source_bill_id = ? ORDER BY id LIMIT 1",
        [id],
      );
      if (child && child.paid === 1) {
        return sendError(res, 400, "cannot unpay after the next cycle is paid");
      }
      await db.tx(async (tx) => {
        if (child) {
          await tx.run("DELETE FROM bills WHERE id = ?", [child.id]);
        }
        await applyUpdate(tx, 0);
      });
    } else {
      // No paid transition: schedule edits only; paid_at is kept as-is.
      await applyUpdate(db, paid);
    }
    res.json(await billRow(db, id));
  });

  app.delete("/api/bills/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "bill not found");
    const info = await db.run("DELETE FROM bills WHERE id = ?", [id]);
    if (info.changes === 0) return sendError(res, 404, "bill not found");
    res.status(204).end();
  });
}
