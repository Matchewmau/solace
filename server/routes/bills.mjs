import { isValidDateString, manilaToday, nextDueDate, nowStamp } from "../dates.mjs";
import { billDue } from "../overdue.mjs";
import { resolvePaidOn, restampPaidAt } from "../paid-on.mjs";
import {
  TEXT_MAX,
  cleanText,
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
    if (cleanText(name, TEXT_MAX.name) === null) {
      return `name is required (at most ${TEXT_MAX.name} characters)`;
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

  // The next occurrence of a recurring bill. Monthly series keep their
  // anchor day of month (due_day) so Jan 31 -> Feb 28 -> Mar 31; weekly
  // series step 7 days. Returns null once the inclusive end date is passed.
  function nextOccurrence(bill) {
    const nextDue = nextDueDate(bill.due_date, bill.frequency, bill.due_day);
    if (bill.end_date !== null && nextDue > bill.end_date) return null;
    return {
      name: bill.name,
      amount_cents: bill.amount_cents,
      due_date: nextDue,
      due_day: bill.frequency === "weekly" ? Number(nextDue.slice(8, 10)) : bill.due_day,
      frequency: bill.frequency,
      end_date: bill.end_date,
      alert_days: bill.alert_days,
    };
  }

  // Paying a cycle finishes it and spawns the next occurrence (once: the
  // unique index on source_bill_id plus this check under the parent's row
  // lock guarantee a single child).
  async function spawnNextCycle(tx, bill) {
    const next = nextOccurrence(bill);
    if (!next) return;
    const child = await tx.get(
      "SELECT id FROM bills WHERE source_bill_id = ? LIMIT 1",
      [bill.id],
    );
    if (child) return;
    await tx.run(
      "INSERT INTO bills (name, amount_cents, due_date, due_day, frequency, end_date, alert_days, paid, paid_at, series_id, source_bill_id) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)",
      [
        next.name,
        next.amount_cents,
        next.due_date,
        next.due_day,
        next.frequency,
        next.end_date,
        next.alert_days,
        bill.series_id ?? bill.id,
        bill.id,
      ],
    );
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
    // Unpaid rows carry their missed cycles (see overdue.mjs): cycles_due
    // and total_due_cents (amount x cycles). Paid rows owe nothing.
    const today = manilaToday();
    res.json(
      rows.map((row) =>
        row.paid === 1
          ? { ...row, cycles_due: 0, total_due_cents: 0 }
          : { ...row, ...billDue(row, today) },
      ),
    );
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
      paid_on,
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
    let paidAt = null;
    if (paid_on !== undefined && paid_on !== null && paid !== 1) {
      return sendError(res, 400, "paid_on needs paid = 1");
    }
    if (paid === 1) {
      const resolved = resolvePaidOn(paid_on);
      if (resolved.error) return sendError(res, 400, resolved.error);
      paidAt = resolved.stamp;
    }
    const dueDay = Number(due_date.slice(8, 10));
    const insertedId = await db.tx(async (tx) => {
      const info = await tx.run(
        "INSERT INTO bills (name, amount_cents, due_date, due_day, frequency, end_date, alert_days, paid, paid_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) returning id",
        [
          cleanText(name, TEXT_MAX.name),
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
      // A bill recorded as already paid still starts its series.
      if (paid === 1) {
        await spawnNextCycle(tx, await billRow(tx, info.lastInsertRowid));
      }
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
    if (!id) return sendError(res, 404, "bill not found");
    const body = req.body ?? {};
    const outcome = await db.tx(async (tx) => {
      // Lock this occurrence so concurrent pay/unpay taps serialize.
      const current = await tx.get(`SELECT ${BILL_COLS} FROM bills WHERE id = ? FOR UPDATE`, [id]);
      if (!current) return { status: 404, error: "bill not found" };
      const {
        name = current.name,
        amount_cents = current.amount_cents,
        due_date = current.due_date,
        frequency = current.frequency,
        end_date = current.end_date,
        alert_days = current.alert_days,
        paid = current.paid,
      } = body;
      const error = validateBillFields({
        name,
        amount_cents,
        due_date,
        frequency,
        end_date,
        alert_days,
        paid,
      });
      if (error) return { status: 400, error };
      // Only a due_date that actually changes re-anchors the series on its
      // day of month. Re-sending the same date (any edit form does) keeps the
      // anchor, so renaming the Feb 28 occurrence of a 31st bill keeps 31.
      const dueDay =
        body.due_date !== undefined && body.due_date !== current.due_date
          ? Number(due_date.slice(8, 10))
          : current.due_day;
      // paid_at is history: an edit never touches it unless paid_on is sent.
      // paid_on on an unpaid bill pays it on that day; on a paid bill it
      // re-dates the payment (e.g. fixing a paid row with no date).
      const paidOnGiven = body.paid_on !== undefined && body.paid_on !== null;
      if (paidOnGiven && paid !== 1) {
        return { status: 400, error: "paid_on needs paid = 1" };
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
        } else {
          paidAt = current.paid === 1 ? current.paid_at : nowStamp();
        }
      }

      if (current.paid === 1 && paid === 0) {
        // Unpay removes the auto-spawned next cycle, but only if it is still
        // exactly what the spawn produced and unpaid; otherwise refuse
        // rather than silently delete the user's edits or a paid bill.
        const child = await tx.get(
          `SELECT ${BILL_COLS} FROM bills WHERE source_bill_id = ? ORDER BY id LIMIT 1 FOR UPDATE`,
          [id],
        );
        if (child) {
          if (child.paid === 1) {
            return { status: 400, error: "cannot unpay after the next cycle is paid" };
          }
          const expected = nextOccurrence(current);
          const untouched =
            expected !== null &&
            child.name === expected.name &&
            child.amount_cents === expected.amount_cents &&
            child.due_date === expected.due_date &&
            child.frequency === expected.frequency &&
            child.end_date === expected.end_date &&
            child.alert_days === expected.alert_days;
          if (!untouched) {
            return {
              status: 400,
              // The child no longer matches what this bill would spawn: either it
              // or this paid bill was edited since. Never delete user edits.
              error: "this bill or its next cycle was edited after paying; delete the next cycle first, then unpay",
            };
          }
          await tx.run("DELETE FROM bills WHERE id = ?", [child.id]);
        }
      }

      await tx.run(
        "UPDATE bills SET name = ?, amount_cents = ?, due_date = ?, due_day = ?, frequency = ?, end_date = ?, alert_days = ?, paid = ?, paid_at = ? WHERE id = ?",
        [
          cleanText(name, TEXT_MAX.name),
          amount_cents,
          due_date,
          dueDay,
          frequency,
          end_date,
          alert_days,
          paid,
          paidAt,
          id,
        ],
      );
      if (current.paid === 0 && paid === 1) {
        await spawnNextCycle(tx, await billRow(tx, id));
      }
      return { status: 200 };
    });
    if (outcome.error) return sendError(res, outcome.status, outcome.error);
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
