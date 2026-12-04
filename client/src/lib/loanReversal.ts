import { formatMonth, type LoanPayment } from "../api/finance";
import { formatPeso } from "./formatPeso";

/**
 * Reversal confirm copy: which payment, the month it leaves, and the
 * balance the loan goes back to (when the current balance is known).
 */
export function reversalMessage(
  loan: { balance_cents: number } | null,
  payment: LoanPayment,
): string {
  const balance =
    loan === null
      ? ""
      : ` and the balance goes back to ${formatPeso(loan.balance_cents + payment.amount_cents)}`;
  return `Reverse the ${formatPeso(payment.amount_cents)} payment recorded for ${payment.paid_at.slice(0, 10)}? It comes out of ${formatMonth(payment.paid_at)} spending${balance}. Use this for a payment entered by mistake.`;
}
