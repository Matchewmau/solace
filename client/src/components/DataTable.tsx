import { useMemo, useState, type ReactNode } from "react";
import {
  BODY_CELL,
  BODY_ROW,
  CELL_CARD,
  HEAD_CELL,
  HEAD_ROW,
  ROW_CARD,
  ROW_GRID,
  ROW_HOVER,
  SORT_HEADER,
  TABLE_BASE,
} from "./tableStyles";

export type Column<T> = {
  key: string;
  label: string;
  sortable?: boolean;
  align?: "left" | "right";
  /** Sort accessor. A sortable column without one keeps the incoming order. */
  value?: (row: T) => string | number;
  render: (row: T) => ReactNode;
  /** Extra classes on every body cell of this column (all sizes). */
  className?: string;
  /**
   * Phone grid placement used when the table opts into the `card` layout
   * (e.g. `max-md:col-start-2 max-md:row-start-1`). In that layout a column
   * without one is hidden on phones.
   */
  cardClassName?: string;
};

type SortState = { key: string; dir: "asc" | "desc" };

function compareRows<T>(column: Column<T>, a: T, b: T): number {
  if (column.value === undefined) return 0;
  const av = column.value(a);
  const bv = column.value(b);
  if (typeof av === "number" && typeof bv === "number") return av - bv;
  return String(av).localeCompare(String(bv));
}

/** Small up/down chevron beside the active sort header (decorative). */
function SortGlyph({ dir }: { dir: "asc" | "desc" }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={`h-3.5 w-3.5 ${dir === "asc" ? "rotate-180" : ""}`}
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

/**
 * Sortable, responsive table. Desktop renders a semantic `<table>` with a
 * hairline header and dividers. Below `md` each row becomes a card: by
 * default a label/value stack (each cell prefixed with its `data-label`);
 * with `card`, a compact grid where each column is placed by its
 * `cardClassName` and the actions sit in a row underneath.
 *
 * Clicking a sortable header sorts it descending first (largest/newest
 * first), then flips to ascending on the next click; `defaultSort` sets the
 * initial state. `aria-sort` mirrors the active column and direction.
 */
export default function DataTable<T>({
  label,
  columns,
  rows,
  rowKey,
  renderActions,
  defaultSort,
  emptyMessage = "Nothing here yet.",
  rowClassName,
  card,
}: {
  label: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
  renderActions?: (row: T) => ReactNode;
  defaultSort?: SortState;
  emptyMessage?: string;
  /** Extra classes per body row (e.g. a status tint). */
  rowClassName?: (row: T) => string;
  /**
   * Opt-in compact phone layout. `row` adds grid template / card classes to
   * each `<tr>` below `md`; `actions` places the actions cell (defaults to a
   * full-width row underneath).
   */
  card?: { row: string; actions?: string };
}) {
  const [sort, setSort] = useState<SortState | null>(defaultSort ?? null);

  function toggle(key: string) {
    setSort((current) => {
      if (current === null || current.key !== key) return { key, dir: "desc" };
      return { key, dir: current.dir === "asc" ? "desc" : "asc" };
    });
  }

  const sorted = useMemo(() => {
    if (sort === null) return rows;
    const column = columns.find((c) => c.key === sort.key);
    if (column === undefined || column.value === undefined) return rows;
    const sign = sort.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => sign * compareRows(column, a, b));
  }, [rows, columns, sort]);

  function ariaSort(key: string): "ascending" | "descending" | "none" {
    if (sort === null || sort.key !== key) return "none";
    return sort.dir === "asc" ? "ascending" : "descending";
  }

  const columnCount = columns.length + (renderActions ? 1 : 0);
  const rowLayout = card ? `${ROW_GRID} ${card.row}` : ROW_CARD;

  function cellLayout(column: Column<T>): string {
    if (!card) return CELL_CARD;
    return `max-md:p-0 ${column.cardClassName ?? "max-md:hidden"}`;
  }

  return (
    <table aria-label={label} className={TABLE_BASE}>
      <thead className="max-md:hidden">
        <tr className={HEAD_ROW}>
          {columns.map((column) => {
            const active = sort !== null && sort.key === column.key;
            return (
              <th
                key={column.key}
                scope="col"
                aria-sort={column.sortable ? ariaSort(column.key) : undefined}
                className={`${HEAD_CELL} ${
                  column.align === "right" ? "text-right" : ""
                }`}
              >
                {column.sortable ? (
                  <button
                    type="button"
                    onClick={() => toggle(column.key)}
                    className={`${SORT_HEADER} ${active ? "text-ink" : ""}`}
                  >
                    {column.label}
                    {active && sort ? <SortGlyph dir={sort.dir} /> : null}
                  </button>
                ) : (
                  column.label
                )}
              </th>
            );
          })}
          {renderActions ? (
            <th scope="col" className={`${HEAD_CELL} text-right`}>
              Actions
            </th>
          ) : null}
        </tr>
      </thead>
      <tbody className="max-md:block">
        {sorted.length === 0 ? (
          <tr className={ROW_CARD}>
            <td
              colSpan={columnCount}
              className={`py-8 text-center text-muted ${ROW_CARD}`}
            >
              {emptyMessage}
            </td>
          </tr>
        ) : (
          sorted.map((row) => (
            <tr
              key={rowKey(row)}
              className={`${BODY_ROW} ${rowLayout} ${ROW_HOVER} ${
                rowClassName?.(row) ?? ""
              }`.trim()}
            >
              {columns.map((column) => (
                <td
                  key={column.key}
                  data-label={column.label}
                  className={`${BODY_CELL} ${
                    column.align === "right" ? "text-right" : ""
                  } ${column.className ?? ""} ${cellLayout(column)}`}
                >
                  {column.render(row)}
                </td>
              ))}
              {renderActions ? (
                <td
                  data-label="Actions"
                  className={`${BODY_CELL} ${
                    card
                      ? `max-md:p-0 max-md:pt-2 ${card.actions ?? "max-md:col-span-full"}`
                      : `max-md:pt-2 ${ROW_CARD}`
                  }`}
                >
                  <span className="flex flex-wrap items-center gap-2 md:justify-end">
                    {renderActions(row)}
                  </span>
                </td>
              ) : null}
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
}
