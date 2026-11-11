import { TABLES, TABLE_NAMES } from "./tables.mjs";

export const SNAPSHOT_FORMAT = "solace-snapshot";
export const SNAPSHOT_VERSION = 1;

export function computeTotals(tables) {
  const rows = (name) => tables[name]?.rows ?? [];
  const sum = (name, column) =>
    rows(name).reduce((total, row) => total + (Number(row[column]) || 0), 0);
  return {
    sales_count: rows("sales").length,
    sales_total_cents: sum("sales", "total_cents"),
    sale_items_qty: sum("sale_items", "qty"),
    menu_items_count: rows("menu_items").length,
    recipes_count: rows("recipes").length,
    stock_movements_count: rows("stock_movements").length,
    expenses_total_cents: sum("expenses", "amount_cents"),
  };
}

export function buildSnapshot({ tables, source, now = new Date() }) {
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    exported_at: now.toISOString(),
    source,
    tables,
    totals: computeTotals(tables),
  };
}

export function validateSnapshot(snapshot) {
  if (!snapshot || snapshot.format !== SNAPSHOT_FORMAT) {
    throw new Error("not a solace snapshot");
  }
  if (snapshot.version !== SNAPSHOT_VERSION) {
    throw new Error(`unsupported snapshot version: ${snapshot.version}`);
  }
  for (const table of TABLES) {
    const entry = snapshot.tables?.[table.name];
    if (!entry || !Array.isArray(entry.rows)) {
      throw new Error(`snapshot is missing table: ${table.name}`);
    }
  }
}

export function derivedSaleDays(salesRows) {
  const byDay = new Map();
  for (const sale of salesRows) {
    const day = String(sale.created_at).slice(0, 10);
    byDay.set(day, Math.max(byDay.get(day) ?? 0, Number(sale.daily_seq) || 0));
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([day, last_seq]) => ({ day, last_seq }));
}
