import {
  addDays,
  clampedDate,
  isValidDateString,
  manilaToday,
  nextDateForDay,
} from "../dates.mjs";
import { TEXT_MAX, cleanText, isInt, parseId, sendError } from "../http.mjs";
import { LOAN_AMOUNT_DUE_SQL, advanceCycles } from "../loan-math.mjs";
import { loanDue } from "../overdue.mjs";
import { resolvePaidOn } from "../paid-on.mjs";

export function registerLoansRoutes(app, { db }) {
  // --- loans (money YOU owe; no interest or amortization) ---
  const LOAN_COLS =
    `id, lender, principal_cents, balance_cents, installment_cents, due_date, due_day, frequency, end_date, alert_days, cycle_paid_cents, ${LOAN_AMOUNT_DUE_SQL} AS amount_due_cents, (SELECT COUNT(*)::int FROM loan_payments WHERE loan_id = loans.id) AS payment_count`;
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
    if (cleanText(lender, TEXT_MAX.name) === null) {
      return `lender is required (at most ${TEXT_MAX.name} characters)`;
    }
    if (!isInt(principal_cents) || principal_cents < 0) {
      return "principal_cents must be a non-negative integer";
    }
    if (!isInt(balance_cents) || balance_cents < 0) {
      return "balance_cents must be a non-negative integer";
    }
    if (balance_cents > principal_cents) {
      return "balance_cents cannot exceed principal_cents";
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

  // Outstanding loans carry their missed cycles (see overdue.mjs):
  // cycles_due and total_due_cents (rest of this cycle plus one installment
  // per later missed cycle, capped at the balance). Settled loans owe nothing.
  function withDue(rows) {
    const today = manilaToday();
    return rows.map((row) =>
      row.balance_cents > 0
        ? { ...row, ...loanDue(row, today) }
        : { ...row, cycles_due: 0, total_due_cents: 0 },
    );
  }

  app.get("/api/loans", async (req, res) => {
    if (req.query.outstanding !== undefined) {
      if (req.query.outstanding !== "1") {
        return sendError(res, 400, "outstanding must be 1");
      }
      return res.json(
        withDue(
          await db.all(
            `SELECT ${LOAN_COLS} FROM loans WHERE balance_cents > 0 ORDER BY id`,
          ),
        ),
      );
    }
    res.json(withDue(await db.all(`SELECT ${LOAN_COLS} FROM loans ORDER BY id`)));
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

  // Read-modify-write under a row lock, so an edit can never write back a
  // balance that a concurrent payment has already changed.
  app.patch("/api/loans/:id", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "loan not found");
    const body = req.body ?? {};
    const outcome = await db.tx(async (tx) => {
      const current = await tx.get(`SELECT ${LOAN_COLS} FROM loans WHERE id = ? FOR UPDATE`, [id]);
      if (!current) return { status: 404, error: "loan not found" };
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
      const requestedDue =
        body.due_date !== undefined && body.due_date !== null
          ? body.due_date
          : body.due_day !== undefined && body.due_day !== null
            ? resolveLoanDueDate(undefined, body.due_day)
            : current.due_date;
      // LEDGER RULING: once payments exist, balance_cents is owned by the
      // payments ledger (principal - payments). Editing it or the principal
      // directly would make the cached balance disagree with the history.
      if (
        current.payment_count > 0 &&
        (principal_cents !== current.principal_cents || balance_cents !== current.balance_cents)
      ) {
        return { status: 400, error: "loan has payment history; balance and principal are locked" };
      }
      const error = validateLoanFields({
        lender,
        principal_cents,
        balance_cents,
        installment_cents,
        due_date: requestedDue,
        frequency,
        end_date,
        alert_days,
      });
      if (error) return { status: 400, error };
      // A lowered installment may already be covered by this cycle's
      // payments: advance the due date so amount due never goes negative.
      // Only a due date that actually changes re-anchors the day of month;
      // re-sending the current date keeps the anchor (Feb 28 of a 31st loan
      // stays anchored on 31).
      const dueDay =
        requestedDue !== current.due_date
          ? Number(requestedDue.slice(8, 10))
          : current.due_day;
      const advanced = advanceCycles({
        dueDate: requestedDue,
        cyclePaid: current.cycle_paid_cents,
        installment: installment_cents,
        frequency,
        dueDay,
        endDate: end_date,
      });
      await tx.run(
        "UPDATE loans SET lender = ?, principal_cents = ?, balance_cents = ?, installment_cents = ?, due_date = ?, due_day = ?, frequency = ?, end_date = ?, alert_days = ?, cycle_paid_cents = ? WHERE id = ?",
        [
          lender.trim(),
          principal_cents,
          balance_cents,
          installment_cents,
          advanced.dueDate,
          frequency === "weekly" ? Number(advanced.dueDate.slice(8, 10)) : dueDay,
          frequency,
          end_date,
          alert_days,
          advanced.cyclePaid,
          id,
        ],
      );
      return { status: 200 };
    });
    if (outcome.error) return sendError(res, outcome.status, outcome.error);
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
  // in ONE transaction, under a row lock, so the ledger and the cached
  // balance never diverge and concurrent payments can't lose an update.
  // CYCLE RULING: cycle_paid_cents accumulates payments toward the current
  // installment. The due date advances one cycle each time the installment
  // is covered (overpayments carry into the next cycle and can advance more
  // than one). A partial payment keeps the installment due. Payoff (balance
  // 0) leaves the due date where it was. The end date is inclusive: the next
  // date may land exactly on it, never past it.
  app.post("/api/loans/:id/payments", async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return sendError(res, 404, "loan not found");
    const { amount_cents, paid_on } = req.body ?? {};
    if (!isInt(amount_cents) || amount_cents <= 0) {
      return sendError(res, 400, "amount_cents must be a positive integer");
    }
    // Catch-up payments may carry the day they were actually paid.
    const paidOn = resolvePaidOn(paid_on);
    if (paidOn.error) return sendError(res, 400, paidOn.error);
    const outcome = await db.tx(async (tx) => {
      const loan = await tx.get(
        "SELECT id, balance_cents, installment_cents, cycle_paid_cents, due_date, due_day, frequency, end_date FROM loans WHERE id = ? FOR UPDATE",
        [id],
      );
      if (!loan) return { status: 404, error: "loan not found" };
      if (amount_cents > loan.balance_cents) {
        return { status: 400, error: "payment exceeds outstanding balance" };
      }
      const newBalance = loan.balance_cents - amount_cents;
      let cyclePaid = loan.cycle_paid_cents + amount_cents;
      let dueDate = loan.due_date;
      if (newBalance === 0) {
        cyclePaid = 0;
      } else {
        ({ dueDate, cyclePaid } = advanceCycles({
          dueDate,
          cyclePaid,
          installment: loan.installment_cents,
          frequency: loan.frequency,
          dueDay: loan.due_day,
          endDate: loan.end_date,
        }));
      }
      const info = await tx.run(
        // cycle_paid_before_cents lets a reversal of a payoff restore the
        // cycle progress the payoff reset to 0.
        "INSERT INTO loan_payments (loan_id, amount_cents, paid_at, cycle_paid_before_cents) VALUES (?, ?, ?, ?) returning id",
        [id, amount_cents, paidOn.stamp, loan.cycle_paid_cents],
      );
      await tx.run(
        // Monthly series keep due_day as their anchor day of month; weekly
        // series just mirror the current due date's day.
        "UPDATE loans SET balance_cents = ?, cycle_paid_cents = ?, due_date = ?, due_day = ? WHERE id = ?",
        [
          newBalance,
          cyclePaid,
          dueDate,
          loan.frequency === "weekly" ? Number(dueDate.slice(8, 10)) : loan.due_day,
          id,
        ],
      );
      return { status: 201, paymentId: info.lastInsertRowid, newBalance, dueDate, cyclePaid };
    });
    if (outcome.error) return sendError(res, outcome.status, outcome.error);
    res.status(201).json({
      payment: await db.get(
        `SELECT ${LOAN_PAYMENT_COLS} FROM loan_payments WHERE id = ?`,
        [outcome.paymentId],
      ),
      balance_cents: outcome.newBalance,
      due_date: outcome.dueDate,
      cycle_paid_cents: outcome.cyclePaid,
    });
  });

  // One cycle back from `date`: the inverse of nextDueDate. Monthly series
  // re-anchor on dueDay (Mar 31 -> Feb 28 -> Jan 31); weekly step 7 days.
  function previousDueDate(date, frequency, dueDay) {
    if (frequency === "weekly") return addDays(date, -7);
    const anchor = Number.isInteger(dueDay) ? dueDay : Number(date.slice(8, 10));
    return clampedDate(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, anchor);
  }

  // REVERSAL RULING: reversing a payment deletes the mistyped loan_payments
  // row and puts the loan back as if it had never been paid, all in ONE
  // transaction under the loan's row lock (so it cannot interleave with a
  // payment or an edit). The money comes off the month it was paid in.
  // - balance_cents goes back up by the payment.
  // - cycle_paid_cents goes back down by it. Each time that would go below
  //   zero the payment had finished a cycle, so the due date steps back one
  //   cycle and a full installment is added back (the exact inverse of the
  //   forward advance, for the latest payment or any older one).
  // - A settled loan (balance 0) had its cycle progress reset to 0 by the
  //   payoff, without moving the due date. Its pre-payoff progress comes
  //   from the payoff row's cycle_paid_before_cents (0 on older rows); the
  //   payoff then counts like any payment, the reversed one comes off, and
  //   the cycle state is normalized forward or back.
  app.delete("/api/loans/:id/payments/:paymentId", async (req, res) => {
    const id = parseId(req.params.id);
    const paymentId = parseId(req.params.paymentId);
    if (!id) return sendError(res, 404, "loan not found");
    if (!paymentId) return sendError(res, 404, "payment not found");
    const outcome = await db.tx(async (tx) => {
      const loan = await tx.get(
        "SELECT id, principal_cents, balance_cents, installment_cents, cycle_paid_cents, due_date, due_day, frequency, end_date FROM loans WHERE id = ? FOR UPDATE",
        [id],
      );
      if (!loan) return { status: 404, error: "loan not found" };
      const payment = await tx.get(
        "SELECT id, amount_cents FROM loan_payments WHERE id = ? AND loan_id = ?",
        [paymentId, id],
      );
      if (!payment) return { status: 404, error: "payment not found" };
      const newBalance = loan.balance_cents + payment.amount_cents;
      if (newBalance > loan.principal_cents) {
        return { status: 400, error: "reversal would push the balance above the principal" };
      }
      let cyclePaid = loan.cycle_paid_cents;
      if (loan.balance_cents === 0) {
        const payoff = await tx.get(
          "SELECT amount_cents, cycle_paid_before_cents FROM loan_payments WHERE loan_id = ? ORDER BY id DESC LIMIT 1",
          [id],
        );
        cyclePaid = (payoff.cycle_paid_before_cents ?? 0) + payoff.amount_cents;
      }
      cyclePaid -= payment.amount_cents;
      let dueDate = loan.due_date;
      let guard = 0;
      while (cyclePaid < 0 && guard < 1000) {
        dueDate = previousDueDate(dueDate, loan.frequency, loan.due_day);
        cyclePaid += loan.installment_cents;
        guard += 1;
      }
      ({ dueDate, cyclePaid } = advanceCycles({
        dueDate,
        cyclePaid,
        installment: loan.installment_cents,
        frequency: loan.frequency,
        dueDay: loan.due_day,
        endDate: loan.end_date,
      }));
      await tx.run("DELETE FROM loan_payments WHERE id = ?", [paymentId]);
      await tx.run(
        "UPDATE loans SET balance_cents = ?, cycle_paid_cents = ?, due_date = ?, due_day = ? WHERE id = ?",
        [
          newBalance,
          cyclePaid,
          dueDate,
          loan.frequency === "weekly" ? Number(dueDate.slice(8, 10)) : loan.due_day,
          id,
        ],
      );
      return { status: 200 };
    });
    if (outcome.error) return sendError(res, outcome.status, outcome.error);
    res.json(await loanRow(db, id));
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
