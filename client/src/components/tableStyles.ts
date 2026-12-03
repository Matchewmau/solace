/**
 * Shared table class strings (DataTable, SalesTable, and every page that
 * renders through them).
 *
 * Default phone layout ("row card"): below `md` the row becomes a block so
 * its cells stack, and each cell becomes a flex line with its label on the
 * left (from `data-label`, muted) and its value on the right (ink). Keep
 * `ROW_CARD` and `CELL_CARD` on separate elements — `block` + `flex` on the
 * same element loses to stylesheet order.
 *
 * Tables that want a denser phone layout place their cells on a grid
 * instead (see DataTable's `card` prop and SalesTable).
 */
export const ROW_CARD = "max-md:block max-md:py-2";
export const CELL_CARD =
  "max-md:flex max-md:items-baseline max-md:justify-between max-md:gap-4 max-md:py-1 max-md:pr-0 max-md:text-right max-md:before:shrink-0 max-md:before:text-left max-md:before:text-sm max-md:before:font-medium max-md:before:text-muted max-md:before:content-[attr(data-label)]";
export const ROW_HOVER = "row-hover focus-within:bg-ink/[0.04]";
export const ROW_HOVER_STRONG =
  "row-hover-strong focus-within:bg-ink/[0.04]";
export const SORT_HEADER =
  "inline-flex min-h-11 items-center gap-1 font-medium hover:text-accent";

/** `<table>` base: full width, sentence-case header, stacks below `md`. */
export const TABLE_BASE =
  "w-full border-collapse text-left text-sm max-md:block";
/** Header row: hairline under the column labels; hidden on phones. */
export const HEAD_ROW = "border-b border-line";
/** Header cell: small muted label, never uppercase. */
export const HEAD_CELL = "py-2 pr-4 text-sm font-medium text-muted last:pr-0";
/** Body row: hairline divider between rows, none under the last one. */
export const BODY_ROW = "border-b border-line last:border-b-0";
/** Body cell (desktop rhythm). */
export const BODY_CELL = "py-3 pr-4 align-middle last:pr-0";
/** Grid row used by the compact phone card layouts. */
export const ROW_GRID =
  "max-md:grid max-md:items-center max-md:gap-x-3 max-md:gap-y-1 max-md:py-3";

/** White hairline panel around a table at every size. */
export const TABLE_PANEL =
  "rounded-[var(--radius-panel)] border border-line bg-surface px-4 py-1 sm:px-5";
/**
 * Panel from `md` up only: on phones the rows render as their own cards
 * (pair with a card-style row that carries its own border and radius).
 */
export const TABLE_PANEL_MD =
  "md:rounded-[var(--radius-panel)] md:border md:border-line md:bg-surface md:px-5 md:py-1";
