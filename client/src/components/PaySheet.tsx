import { useState } from "react";
import { BottomSheet } from "./BottomSheet";
import { Button } from "./ui";

/**
 * Cash change calculator shown at the pay moment.
 *
 * Composes {@link BottomSheet} for the entrance, focus trap, Escape, and
 * backdrop-close contract, so this stays on the eager/POS chunk (pure-CSS
 * `.sheet-up`, no animation library). The owner hands over cash, taps a
 * denomination or types an amount, and reads the live change — a big green
 * figure when covered, a red "Short" figure when not. Confirm stays disabled
 * until the received amount covers the total, and never submits `0`-short.
 */

/** Peso money with cents, e.g. 14000 -> "₱140.00". Used across the pay UI. */
export function formatMoney(cents: number): string {
  return `₱${(cents / 100).toFixed(2)}`;
}

/** Quick denomination chips, in cents (₱100/₱200/₱500/₱1000). */
const CHIPS = [10000, 20000, 50000, 100000];

/** Denomination chip; the amount currently entered reads solid ink. */
const chipClass = (selected: boolean) =>
  `press min-h-11 min-w-[4.5rem] flex-1 rounded-box border px-3 text-base font-semibold ${
    selected
      ? "border-ink bg-ink text-paper"
      : "border-ink/15 bg-surface hover:border-ink/45"
  }`;

export function PaySheet({
  totalCents,
  pending,
  error,
  onCancel,
  onConfirm,
}: {
  totalCents: number;
  pending: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: (receivedCents: number) => void;
}) {
  const [received, setReceived] = useState<number | null>(null);
  const [amount, setAmount] = useState("");

  const change = (received ?? 0) - totalCents;
  const canConfirm = received !== null && received >= totalCents && !pending;

  function pick(cents: number) {
    setReceived(cents);
    setAmount(String(cents / 100));
  }

  function onAmountInput(value: string) {
    setAmount(value);
    const pesos = Number(value);
    setReceived(
      value.trim() !== "" && Number.isFinite(pesos) && pesos >= 0
        ? Math.round(pesos * 100)
        : null,
    );
  }

  return (
    <BottomSheet
      open
      onClose={onCancel}
      title={`Pay ${formatMoney(totalCents)}`}
    >
      <div className="flex flex-col gap-5">
        <div className="flex items-baseline justify-between gap-3 rounded-box border border-line bg-surface px-4 py-3">
          <p className="label text-sm text-muted">Total</p>
          <p className="figure text-2xl">{formatMoney(totalCents)}</p>
        </div>

        <div role="group" aria-label="Quick amounts" className="flex flex-wrap gap-2">
          {CHIPS.map((cents) => (
            <button
              key={cents}
              type="button"
              aria-pressed={received === cents}
              onClick={() => pick(cents)}
              className={chipClass(received === cents)}
            >
              ₱{cents / 100}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={received === totalCents}
            onClick={() => pick(totalCents)}
            className={chipClass(received === totalCents)}
          >
            Exact {formatMoney(totalCents)}
          </button>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="label text-sm text-muted">Amount received</span>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            value={amount}
            onChange={(event) => onAmountInput(event.target.value)}
            className="field w-full text-lg"
          />
        </label>

        <div
          className={`flex flex-col gap-0.5 rounded-box px-4 py-3 ${
            change >= 0 ? "bg-ok-tint" : "bg-danger-tint"
          }`}
        >
          <p className="label text-sm text-muted">Change</p>
          <p
            className={`figure text-4xl ${
              change >= 0 ? "text-ok" : "text-danger"
            }`}
          >
            {change >= 0 ? formatMoney(change) : `Short ${formatMoney(-change)}`}
          </p>
        </div>

        {error !== "" ? (
          <p
            role="alert"
            className="rounded-box bg-danger-tint px-3 py-2 text-sm text-danger"
          >
            {error}
          </p>
        ) : null}

        <div className="flex gap-3">
          <Button variant="outline" size="lg" onClick={onCancel} className="shrink-0">
            Cancel
          </Button>
          <Button
            variant="primary"
            size="lg"
            disabled={!canConfirm}
            loading={pending}
            onClick={() => onConfirm(received ?? 0)}
            className="flex-1"
          >
            {pending ? "Saving…" : `Confirm — paid ${formatMoney(totalCents)}`}
          </Button>
        </div>
      </div>
    </BottomSheet>
  );
}
