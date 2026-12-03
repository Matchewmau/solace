/**
 * Format a peso price, e.g. 7000 -> "₱70", 8050 -> "₱80.50",
 * -1500 -> "−₱15".
 *
 * Whole-peso values render without decimals (byte-identical to before);
 * fractional values render with two decimals. A negative amount puts a
 * true minus sign (U+2212) before the peso sign, never "₱-15".
 */
export function formatPeso(price_cents: number): string {
  const sign = price_cents < 0 ? "−" : "";
  const abs = Math.abs(price_cents);
  if (!Number.isInteger(abs) || abs % 100 !== 0) {
    return `${sign}₱${(abs / 100).toFixed(2)}`;
  }
  return `${sign}₱${abs / 100}`;
}
