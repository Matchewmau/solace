import { OPTIONAL_COLUMNS, OPTIONAL_TABLES, STAMP_COLUMNS, TABLES } from "./tables.mjs";

export const SNAPSHOT_FORMAT = "solace-snapshot";
export const SNAPSHOT_VERSION = 1;

// Every total here is re-verified against the database after an import.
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
    bills_total_cents: sum("bills", "amount_cents"),
    payables_total_cents: sum("payables", "amount_cents"),
    loans_balance_cents: sum("loans", "balance_cents"),
    loan_payments_total_cents: sum("loan_payments", "amount_cents"),
    salaries_total_cents: sum("salaries", "amount_cents"),
    owner_entries_total_cents: sum("owner_entries", "amount_cents"),
  };
}

// SQL that recomputes computeTotals() from the database, for verification.
export const TOTALS_SQL = `select
  (select count(*) from sales)::int as sales_count,
  (select coalesce(sum(total_cents), 0) from sales)::bigint as sales_total_cents,
  (select coalesce(sum(qty), 0) from sale_items)::bigint as sale_items_qty,
  (select count(*) from menu_items)::int as menu_items_count,
  (select count(*) from recipes)::int as recipes_count,
  (select count(*) from stock_movements)::int as stock_movements_count,
  (select coalesce(sum(amount_cents), 0) from expenses)::bigint as expenses_total_cents,
  (select coalesce(sum(amount_cents), 0) from bills)::bigint as bills_total_cents,
  (select coalesce(sum(amount_cents), 0) from payables)::bigint as payables_total_cents,
  (select coalesce(sum(balance_cents), 0) from loans)::bigint as loans_balance_cents,
  (select coalesce(sum(amount_cents), 0) from loan_payments)::bigint as loan_payments_total_cents,
  (select coalesce(sum(amount_cents), 0) from salaries)::bigint as salaries_total_cents,
  (select coalesce(sum(amount_cents), 0) from owner_entries)::bigint as owner_entries_total_cents`;

// timeBasis: "manila" for Postgres exports (post-0003); "utc" for the LAN
// SQLite database, whose stamps are UTC. Importers convert "utc" on the way in.
export function buildSnapshot({ tables, source, now = new Date(), timeBasis = "manila" }) {
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    exported_at: now.toISOString(),
    source,
    time_basis: timeBasis,
    tables,
    totals: computeTotals(tables),
  };
}

// Strict shape check: every table present with a matching count, and every
// row carries exactly the known columns (optional new columns may be absent).
export function validateSnapshot(snapshot) {
  if (!snapshot || snapshot.format !== SNAPSHOT_FORMAT) {
    throw new Error("not a solace snapshot");
  }
  if (snapshot.version !== SNAPSHOT_VERSION) {
    throw new Error(`unsupported snapshot version: ${snapshot.version}`);
  }
  if (
    snapshot.time_basis !== undefined &&
    snapshot.time_basis !== "utc" &&
    snapshot.time_basis !== "manila"
  ) {
    throw new Error(`unknown time_basis: ${snapshot.time_basis}`);
  }
  for (const table of TABLES) {
    const entry = snapshot.tables?.[table.name];
    if (entry === undefined && OPTIONAL_TABLES.includes(table.name)) continue;
    if (!entry || !Array.isArray(entry.rows)) {
      throw new Error(`snapshot is missing table: ${table.name}`);
    }
    if (!Number.isInteger(entry.count) || entry.count !== entry.rows.length) {
      throw new Error(
        `${table.name}: count ${entry.count} does not match ${entry.rows.length} rows`,
      );
    }
    const known = new Set(table.columns);
    const optional = new Set(OPTIONAL_COLUMNS[table.name] ?? []);
    entry.rows.forEach((row, index) => {
      for (const key of Object.keys(row)) {
        if (!known.has(key)) {
          throw new Error(`${table.name}[${index}]: unexpected column ${key}`);
        }
      }
      for (const column of table.columns) {
        if (!(column in row) && !optional.has(column)) {
          throw new Error(`${table.name}[${index}]: missing column ${column}`);
        }
      }
    });
  }
}

const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;

// "YYYY-MM-DD HH:MM:SS" UTC wall time -> Asia/Manila wall time.
export function utcStampToManila(stamp) {
  if (stamp === null || stamp === undefined) return stamp;
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(String(stamp));
  if (!match) throw new Error(`unrecognised timestamp: ${stamp}`);
  const ms = Date.parse(`${match[1]}T${match[2]}Z`) + MANILA_OFFSET_MS;
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

// Bring any snapshot to the current schema's conventions before import:
// - time_basis "utc", or no time_basis (the LAN export and backups taken
//   before migration 0003), has its server stamps shifted to Manila wall
//   time and sale_days re-derived from the shifted sales;
// - snapshots from before categories.has_variants get it from the old
//   "Food" naming rule; missing sales.client_key becomes null.
// Returns a new snapshot; the input is not modified.
export function normalizeSnapshot(snapshot) {
  const tables = {};
  for (const [name, entry] of Object.entries(snapshot.tables)) {
    tables[name] = { ...entry, rows: entry.rows.map((row) => ({ ...row })) };
  }
  const convertedFromUtc = snapshot.time_basis !== "manila";
  if (convertedFromUtc) {
    for (const [name, columns] of Object.entries(STAMP_COLUMNS)) {
      for (const row of tables[name]?.rows ?? []) {
        for (const column of columns) row[column] = utcStampToManila(row[column]);
      }
    }
    const saleDays = derivedSaleDays(tables.sales.rows);
    tables.sale_days = { count: saleDays.length, rows: saleDays };
  }
  for (const row of tables.categories.rows) {
    if (row.has_variants === undefined) row.has_variants = row.name === "Food" ? 1 : 0;
  }
  for (const row of tables.sales.rows) {
    if (row.client_key === undefined) row.client_key = null;
  }
  for (const row of tables.loans.rows) {
    if (row.cycle_paid_cents === undefined) row.cycle_paid_cents = 0;
  }
  // Before migration 0004: paid sales were paid when rung up (the same
  // backfill the migration does), and payments carried no cycle snapshot.
  for (const row of tables.sales.rows) {
    if (row.paid_at === undefined) row.paid_at = Number(row.paid) === 1 ? row.created_at : null;
  }
  for (const row of tables.loan_payments.rows) {
    if (row.cycle_paid_before_cents === undefined) row.cycle_paid_before_cents = null;
  }
  for (const name of OPTIONAL_TABLES) {
    if (tables[name] === undefined) tables[name] = { count: 0, rows: [] };
  }
  return { ...snapshot, tables, time_basis: "manila", converted_from_utc: convertedFromUtc };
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
