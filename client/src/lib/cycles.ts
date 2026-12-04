import { formatPeso } from "./formatPeso";

/**
 * Missed recurring cycles: the server counts every cycle of an unpaid bill
 * or loan that has come due (a bill left unpaid since September owes three
 * amounts on December 4). Returns "3 cycles × ₱5,000.00" when more than one
 * cycle is owed, else null (nothing extra to explain).
 */
export function missedCyclesText(
  cycles: number | undefined,
  installmentCents: number | undefined,
): string | null {
  if (cycles === undefined || cycles <= 1) return null;
  return installmentCents === undefined
    ? `${cycles} cycles`
    : `${cycles} cycles × ${formatPeso(installmentCents)}`;
}
