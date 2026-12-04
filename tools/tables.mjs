// FK-safe order. sale_days is derived/restored separately.
export const TABLES = [
  { name: "categories", columns: ["id", "name", "sort", "has_variants"] },
  { name: "menu_items", columns: ["id", "category_id", "name", "price_cents", "cost_cents", "active", "variants"] },
  { name: "sales", columns: ["id", "total_cents", "payment", "voided", "paid", "daily_seq", "received_cents", "change_cents", "created_at", "client_key", "paid_at"] },
  { name: "sale_items", columns: ["id", "sale_id", "menu_item_id", "qty", "unit_price_cents", "variant"] },
  { name: "stock_items", columns: ["id", "name", "unit", "qty", "low_threshold", "price_cents"] },
  { name: "stock_movements", columns: ["id", "stock_item_id", "delta", "reason", "note", "created_at"] },
  { name: "recipes", columns: ["id", "menu_item_id", "steps"] },
  { name: "recipe_lines", columns: ["id", "recipe_id", "ingredient", "qty", "unit"] },
  { name: "expenses", columns: ["id", "date", "category", "amount_cents", "note"] },
  { name: "bills", columns: ["id", "name", "amount_cents", "due_date", "due_day", "frequency", "end_date", "alert_days", "paid", "paid_at", "series_id", "source_bill_id"] },
  { name: "payables", columns: ["id", "label", "amount_cents", "due_date", "paid", "paid_at"] },
  { name: "loans", columns: ["id", "lender", "principal_cents", "balance_cents", "installment_cents", "due_date", "due_day", "frequency", "end_date", "alert_days", "cycle_paid_cents"] },
  { name: "loan_payments", columns: ["id", "loan_id", "amount_cents", "paid_at", "cycle_paid_before_cents"] },
  { name: "salaries", columns: ["id", "name", "amount_cents", "note", "paid_at"] },
  { name: "owner_entries", columns: ["id", "kind", "amount_cents", "date", "note"] },
];

// Tables added after the first snapshots were taken. A snapshot may omit
// them (normalizeSnapshot() fills them empty), and a database that predates
// their migration exports them as empty.
export const OPTIONAL_TABLES = ["owner_entries"];

// Columns added after the first snapshots were taken. A snapshot may omit
// these; normalizeSnapshot() fills them. Any OTHER missing column is an error.
export const OPTIONAL_COLUMNS = {
  categories: ["has_variants"],
  sales: ["client_key", "paid_at"],
  loans: ["cycle_paid_cents"],
  loan_payments: ["cycle_paid_before_cents"],
};

// Server-written stamps. Their basis (UTC before migration 0003, Manila wall
// time after) is recorded as snapshot.time_basis.
export const STAMP_COLUMNS = {
  sales: ["created_at", "paid_at"],
  stock_movements: ["created_at"],
  bills: ["paid_at"],
  payables: ["paid_at"],
  loan_payments: ["paid_at"],
  salaries: ["paid_at"],
};
