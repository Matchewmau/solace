import {
  addFrequency,
  isValidDateString,
  nextDateForDay,
  nowStamp,
} from "../dates.mjs";
import { isInt, parseId, sendError } from "../http.mjs";

export function registerLoansRoutes(app, { db }) {
  // --- loans (money YOU owe; no interest or amortization) ---
  const LOAN_COLS =
    "id, lender, principal_cents, balance_cents, installment_cents, due_date, due_day, frequency, end_date, alert_days, (SELECT COUNT(*)::int FROM loan_payments WHERE loan_id = loans.id) AS payment_count";
  const LOAN_PAYMENT_COLS = "id, loan_id, amount_cents, paid_at";

  async function loanRow(db, id) {
    return db.get(`SELECT ${LOAN_COLS} FROM loans WHERE id = ?`, [id]);
  }

  // Legacy clients (pre-recurring) send due_day only; derive the canonical
  // due_date from it so they keep working. New clients send due_date, which
  // always wins and derives due_day.
  function resolveLoanDueDate(dueDate, dueDay) {
    if (dueDate !== undefined && dueDate !== null) return dueDate;
    if (isInt(dueDay) && dueDay >= 1 && dueDay <= 31) {
      return nextDateForDay(dueDay);
    }
    return undefined;
  }

  function validateLoanFields({
    lender,
    principal_cents,
    balance_cents,
    installment_cents,
    due_date,
    frequency,
    end_date,
    alert_days,
  }) {
    if (typeof lender !== "string" || lender.trim() === "") {
      return "lender is required";
    }
    if (!isInt(principal_cents) || principal_cents < 0) {
      return "principal_cents must be a non-negative integer";
    }
    if (!isInt(balance_cents) || balance_cents < 0) {
      return "balance_cents must be a non-negative integer";
    }
    if (!isInt(installment_cents) || installment_cents <= 0) {
      return "installment_cents must be a positive integer";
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
    return null;
  }

  app.get("/api/loans", async (req, res) => {
    if (req.query.outstanding !== undefined) {
      if (req.query.outstanding !== "1") {
        return sendError(res, 400, "outstanding must be 1");
      }
      return res.json(
        await db.all(
          `SELECT ${LOAN_COLS} FROM loans WHERE balance_cents > 0 ORDER BY id`,
        ),
      );
    }
    res.json(await db.all(`SELECT ${LOAN_COLS} FROM loans ORDER BY id`));
  });

  app.post("/api/loans", async (req, res) => {
    const {
      lender,
      principal_cents,
      installment_cents,
      due_date: rawDueDate,
      due_day: rawDueDay,
      frequency = "monthly",
      end_date = null,
      alert_days = 3,
    } = req.body ?? {};
    // Fresh-loan default: omitted balance starts at the full principal.
    let { balance_cents } = req.body ?? {};
    if (balance_cents === undefined) balance_cents = principal_cents;
    const due_date = resolveLoanDueDate(rawDueDate, rawDueDay);
    const error = validateLoanFields({
      lender,
      principal_cents,
      balance_cents,
      installment_cents,
      due_date,
      frequency,
      end_date,
      alert_days,
    });
    if (error) return sendError(res, 400, error);
    const dueDay = Number(due_date.slice(8, 10));
    const info = await db.run(
      "INSERT INTO loans (lender, principal_cents, balance_cents, installment_cents, due_date, due_day, frequency, end_date, alert_days) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) returning id",
      [
        lender.trim(),
        principal_cents,
        balance_cents,
        installment_cents,
        due_date,
        dueDay,
        frequency,
        end_date,
        alert_days,
      ],
    );
    res.status(201).json(await loanRow(db, info.lastInsertRowid));
  });

  app.get("/api/loans/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const row = id ? await loanRow(db, id) : undefined;
    if (!row) return sendError(res, 404, "loan not found");
    res.json(row);
  });

  app.patch("/api/loans/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id ? await loanRow(db, id) : undefined;
    if (!current) return sendError(res, 404, "loan not found");
    const body = req.body ?? {};
    const {
      lender = current.lender,
      principal_cents = current.principal_cents,
      balance_cents = current.balance_cents,
      installment_cents = current.installment_cents,
      frequency = current.frequency,
      end_date = current.end_date,
      alert_days = current.alert_days,
    } = body;
    // due_date wins; due_day is the legacy input; otherwise keep current.
    const due_date =
      body.due_date !== undefined && body.due_date !== null
        ? body.due_date
        : body.due_day !== undefined && body.due_day !== null
          ? resolveLoanDueDate(undefined, body.due_day)
          : current.due_date;
    const error = validateLoanFields({
      lender,
      principal_cents,
      balance_cents,
      installment_cents,
      due_date,
      frequency,
      end_date,
      alert_days,
    });
    if (error) return sendError(res, 400, error);
    const dueDay = Number(due_date.slice(8, 10));
    await db.run(
      "UPDATE loans SET lender = ?, principal_cents = ?, balance_cents = ?, installment_cents = ?, due_date = ?, due_day = ?, frequency = ?, end_date = ?, alert_days = ? WHERE id = ?",
      [
        lender.trim(),
        principal_cents,
        balance_cents,
        installment_cents,
        due_date,
        dueDay,
        frequency,
        end_date,
        alert_days,
        id,
      ],
    );
    res.json(await loanRow(db, id));
  });

  // DELETE RULE: a loan may be deleted ONLY when it is still untouched —
  // a settled loan (balance_cents == 0) is kept as history, and any loan with
  // payment rows (payment_count > 0) keeps them. Otherwise the delete removes
  // the loan row in a transaction.
  app.delete("/api/loans/:id", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id ? await loanRow(db, id) : undefined;
    if (!current) return sendError(res, 404, "loan not found");
    if (current.balance_cents === 0) {
      return sendError(res, 400, "settled loan cannot be deleted");
    }
    if (current.payment_count > 0) {
      return sendError(res, 400, "loan has payment history");
    }
    await db.tx(async (tx) => {
      await tx.run("DELETE FROM loan_payments WHERE loan_id = ?", [id]);
      await tx.run("DELETE FROM loans WHERE id = ?", [id]);
    });
    res.status(204).end();
  });

  // A payment inserts the loan_payments row AND decrements the loan balance
  // in ONE transaction so the ledger and the cached balance never diverge
  // (same ruling shape as the Task 10 stock ledger).
  app.post("/api/loans/:id/payments", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id ? await loanRow(db, id) : undefined;
    if (!current) return sendError(res, 404, "loan not found");
    const { amount_cents } = req.body ?? {};
    if (!isInt(amount_cents) || amount_cents <= 0) {
      return sendError(res, 400, "amount_cents must be a positive integer");
    }
    if (amount_cents > current.balance_cents) {
      return sendError(res, 400, "payment exceeds outstanding balance");
    }
    const newBalance = current.balance_cents - amount_cents;
    const { paymentId, dueDate } = await db.tx(async (tx) => {
      const info = await tx.run(
        "INSERT INTO loan_payments (loan_id, amount_cents, paid_at) VALUES (?, ?, ?) returning id",
        [id, amount_cents, nowStamp()],
      );
      // While the balance remains, roll the due date one cycle forward. The
      // end date is inclusive: the next date may land exactly on it, never
      // past it. A payoff (balance 0) leaves the due date where it was.
      let dueDate = current.due_date;
      if (newBalance > 0) {
        const nextDue = addFrequency(current.due_date, current.frequency);
        if (current.end_date === null || nextDue <= current.end_date) {
          dueDate = nextDue;
        }
      }
      await tx.run(
        "UPDATE loans SET balance_cents = ?, due_date = ?, due_day = ? WHERE id = ?",
        [newBalance, dueDate, Number(dueDate.slice(8, 10)), id],
      );
      return { paymentId: info.lastInsertRowid, dueDate };
    });
    res.status(201).json({
      payment: await db.get(
        `SELECT ${LOAN_PAYMENT_COLS} FROM loan_payments WHERE id = ?`,
        [paymentId],
      ),
      balance_cents: newBalance,
      due_date: dueDate,
    });
  });

  app.get("/api/loans/:id/payments", async (req, res) => {
    const id = parseId(req.params.id);
    const current = id ? await loanRow(db, id) : undefined;
    if (!current) return sendError(res, 404, "loan not found");
    res.json(
      await db.all(
        `SELECT ${LOAN_PAYMENT_COLS} FROM loan_payments WHERE loan_id = ? ORDER BY paid_at DESC, id DESC`,
        [id],
      ),
    );
  });
}
