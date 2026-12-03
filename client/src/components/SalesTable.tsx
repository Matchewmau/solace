import { useMemo, useState, type ReactNode } from "react";
import { formatPeso } from "../lib/formatPeso";
import { Badge } from "./ui";
import {
  BODY_CELL,
  BODY_ROW,
  HEAD_CELL,
  HEAD_ROW,
  ROW_GRID,
  ROW_HOVER,
  ROW_HOVER_STRONG,
  SORT_HEADER,
  TABLE_BASE,
  TABLE_PANEL,
} from "./tableStyles";
import type { SaleRow } from "../api/sales";

export type SalesSortKey = "id" | "date" | "total" | "payment";

function compareRows(key: SalesSortKey, a: SaleRow, b: SaleRow): number {
  switch (key) {
    case "id":
      return a.id - b.id;
    case "date":
      return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
    case "total":
      return a.total_cents - b.total_cents;
    case "payment":
      return a.payment.localeCompare(b.payment);
  }
}

/**
 * Compare two sales for a sort column/direction. Equal primaries fall back to
 * the newest id first so a stable, newest-first order always wins ties.
 */
export function compareSaleRows(
  key: SalesSortKey,
  dir: 1 | -1,
  a: SaleRow,
  b: SaleRow,
): number {
  const primary = dir * compareRows(key, a, b);
  return primary !== 0 ? primary : b.id - a.id;
}

/** Non-mutating sort over a copy of the rows. */
export function sortSaleRows(
  rows: SaleRow[],
  key: SalesSortKey,
  dir: 1 | -1,
): SaleRow[] {
  return [...rows].sort((a, b) => compareSaleRows(key, dir, a, b));
}

/** Voided wins over paid; a settled row is green, an open row is red. */
function statusBadge(row: SaleRow) {
  if (row.voided === 1) return <Badge tone="neutral">Voided</Badge>;
  if (row.paid === 1) return <Badge tone="ok">Paid</Badge>;
  return <Badge tone="danger">Unpaid</Badge>;
}

function paymentLabel(row: SaleRow): string {
  return row.payment === "cash" ? "Cash" : "GCash";
}

/** Small chevron beside the active sort header (decorative). */
function SortGlyph({ dir }: { dir: 1 | -1 }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={`h-3.5 w-3.5 ${dir === 1 ? "rotate-180" : ""}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

/*
 * Phone layout (below `md`): each row is a two-column grid —
 *   Sale # (+ time · payment)      Total
 *                                  Status
 *   [actions…]
 * Date / Time / Payment cells stay in the DOM (and on desktop) but hide on
 * phones, where the same facts ride along under the sale number.
 */
const PHONE_ROW = `${ROW_GRID} max-md:grid-cols-[minmax(0,1fr)_auto]`;
const PHONE_ID = "max-md:col-start-1 max-md:row-start-1 max-md:row-span-2 max-md:p-0";
const PHONE_HIDE = "max-md:hidden";
const PHONE_TOTAL = "max-md:col-start-2 max-md:row-start-1 max-md:p-0";
const PHONE_STATUS =
  "max-md:col-start-2 max-md:row-start-2 max-md:p-0 max-md:text-right";
const PHONE_ACTIONS =
  "max-md:col-span-2 max-md:row-start-3 max-md:p-0 max-md:pt-2";

/**
 * Sortable sales table (semantic <table>, sort buttons with aria-sort).
 * First click on a column sorts descending (newest/largest first — the
 * useful direction for a sales ledger); a second click flips to ascending.
 * History renders it bare (read-only); Today passes row actions
 * (Void/Unvoid + Reopen) via `renderActions`. Renders inside its own white
 * hairline panel; below `md` each row becomes a compact two-line grid.
 */
export default function SalesTable({
  rows,
  renderActions,
  rowNote,
  onRowClick,
  label = "Sales",
  sortKey: sortKeyProp,
  sortDir: sortDirProp,
  onSort,
  emptyMessage = "No sales.",
  phoneDate = true,
}: {
  rows: SaleRow[];
  renderActions?: (row: SaleRow) => ReactNode;
  /** Extra note appended to the Sale # cell (e.g. the holding order label). */
  rowNote?: (row: SaleRow) => string | null;
  /** Opens the row's receipt. The Sale # cell also becomes a real button. */
  onRowClick?: (row: SaleRow) => void;
  label?: string;
  /**
   * Controlled sort state. When `onSort` is supplied the parent owns the
   * ordering (History); otherwise the table keeps today's internal default.
   */
  sortKey?: SalesSortKey | null;
  sortDir?: 1 | -1;
  onSort?: (key: SalesSortKey) => void;
  /** Shown in an empty body row instead of nothing (e.g. per-method note). */
  emptyMessage?: string;
  /** Include the date in the phone summary line (off for single-day lists). */
  phoneDate?: boolean;
}) {
  const [internalKey, setInternalKey] = useState<SalesSortKey | null>(null);
  const [internalDir, setInternalDir] = useState<1 | -1>(1);
  const controlled = onSort !== undefined;
  const activeKey = controlled ? sortKeyProp ?? null : internalKey;
  const activeDir = controlled ? sortDirProp ?? 1 : internalDir;

  function toggle(key: SalesSortKey) {
    if (controlled) {
      onSort(key);
      return;
    }
    if (internalKey !== key) {
      setInternalKey(key);
      setInternalDir(-1);
    } else {
      setInternalDir((dir) => (dir === -1 ? 1 : -1));
    }
  }

  const sorted = useMemo(() => {
    if (activeKey === null) return rows;
    return sortSaleRows(rows, activeKey, activeDir);
  }, [rows, activeKey, activeDir]);

  function ariaSort(key: SalesSortKey): "ascending" | "descending" | "none" {
    if (activeKey !== key) return "none";
    return activeDir === 1 ? "ascending" : "descending";
  }

  function sortButton(key: SalesSortKey, text: string) {
    const active = activeKey === key;
    return (
      <button
        type="button"
        onClick={() => toggle(key)}
        className={`${SORT_HEADER} ${active ? "text-ink" : ""}`}
      >
        {text}
        {active ? <SortGlyph dir={activeDir} /> : null}
      </button>
    );
  }

  return (
    <div className={TABLE_PANEL}>
      <table aria-label={label} className={TABLE_BASE}>
        <thead className="max-md:hidden">
          <tr className={HEAD_ROW}>
            <th scope="col" aria-sort={ariaSort("id")} className={HEAD_CELL}>
              {sortButton("id", "Sale #")}
            </th>
            <th scope="col" aria-sort={ariaSort("date")} className={HEAD_CELL}>
              {sortButton("date", "Date")}
            </th>
            <th scope="col" className={HEAD_CELL}>
              Time
            </th>
            <th
              scope="col"
              aria-sort={ariaSort("payment")}
              className={HEAD_CELL}
            >
              {sortButton("payment", "Payment")}
            </th>
            <th
              scope="col"
              aria-sort={ariaSort("total")}
              className={`${HEAD_CELL} text-right`}
            >
              {sortButton("total", "Total")}
            </th>
            <th scope="col" className={HEAD_CELL}>
              Status
            </th>
            {renderActions ? (
              <th scope="col" className={`${HEAD_CELL} text-right`}>
                Actions
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody className="max-md:block">
          {rows.length === 0 ? (
            <tr className="max-md:block">
              <td
                colSpan={renderActions ? 7 : 6}
                className="py-8 text-center text-muted max-md:block"
              >
                {emptyMessage}
              </td>
            </tr>
          ) : (
            sorted.map((row) => {
              const note = rowNote?.(row) ?? null;
              const date = row.created_at.slice(0, 10);
              const time = row.created_at.slice(11, 16);
              const voided = row.voided === 1;
              return (
                <tr
                  key={row.id}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  className={`${BODY_ROW} ${PHONE_ROW} ${
                    onRowClick ? ROW_HOVER_STRONG : ROW_HOVER
                  }${voided ? " text-muted" : ""}${
                    onRowClick ? " cursor-pointer" : ""
                  }`}
                >
                  <td
                    data-label="Sale #"
                    className={`${BODY_CELL} font-semibold ${PHONE_ID}`}
                  >
                    {onRowClick ? (
                      <button
                        type="button"
                        onClick={(event) => {
                          // The row itself is clickable; keep this click to one open.
                          event.stopPropagation();
                          onRowClick(row);
                        }}
                        className="text-left font-semibold underline-offset-4 hover:text-accent hover:underline"
                      >
                        Sale #{row.id}
                        {note ? ` (${note})` : ""}
                      </button>
                    ) : (
                      <>
                        Sale #{row.id}
                        {note ? ` (${note})` : ""}
                      </>
                    )}
                    <span className="mt-0.5 block text-sm font-normal text-muted md:hidden">
                      {phoneDate ? `${date} · ` : ""}
                      {time} · {paymentLabel(row)}
                    </span>
                  </td>
                  <td
                    data-label="Date"
                    className={`${BODY_CELL} text-muted ${PHONE_HIDE}`}
                  >
                    {date}
                  </td>
                  <td
                    data-label="Time"
                    className={`${BODY_CELL} text-muted ${PHONE_HIDE}`}
                  >
                    {time}
                  </td>
                  <td
                    data-label="Payment"
                    className={`${BODY_CELL} ${PHONE_HIDE}`}
                  >
                    {paymentLabel(row)}
                  </td>
                  <td
                    data-label="Total"
                    className={`${BODY_CELL} text-right font-semibold whitespace-nowrap ${
                      voided ? "line-through" : ""
                    } ${PHONE_TOTAL}`}
                  >
                    {formatPeso(row.total_cents)}
                  </td>
                  <td
                    data-label="Status"
                    className={`${BODY_CELL} ${PHONE_STATUS}`}
                  >
                    {statusBadge(row)}
                  </td>
                  {renderActions ? (
                    <td
                      data-label="Actions"
                      className={`${BODY_CELL} ${PHONE_ACTIONS}`}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <span className="flex flex-wrap items-center gap-2 md:justify-end">
                        {renderActions(row)}
                      </span>
                    </td>
                  ) : null}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
