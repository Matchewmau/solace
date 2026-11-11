// FK-safe order. sale_days is derived/restored separately.
export const TABLES = [
  { name: "categories", columns: ["id", "name", "sort"] },
  { name: "menu_items", columns: ["id", "category_id", "name", "price_cents", "cost_cents", "active", "variants"] },
  { name: "sales", columns: ["id", "total_cents", "payment", "voided", "paid", "daily_seq", "received_cents", "change_cents", "created_at"] },
  { name: "sale_items", columns: ["id", "sale_id", "menu_item_id", "qty", "unit_price_cents", "variant"] },
  { name: "stock_items", columns: ["id", "name", "unit", "qty", "low_threshold", "price_cents"] },
  { name: "stock_movements", columns: ["id", "stock_item_id", "delta", "reason", "note", "created_at"] },
  { name: "recipes", columns: ["id", "menu_item_id", "steps"] },
  { name: "recipe_lines", columns: ["id", "recipe_id", "ingredient", "qty", "unit"] },
  { name: "expenses", columns: ["id", "date", "category", "amount_cents", "note"] },
  { name: "bills", columns: ["id", "name", "amount_cents", "due_date", "due_day", "frequency", "end_date", "alert_days", "paid", "paid_at", "series_id", "source_bill_id"] },
  { name: "payables", columns: ["id", "label", "amount_cents", "due_date", "paid", "paid_at"] },
  { name: "loans", columns: ["id", "lender", "principal_cents", "balance_cents", "installment_cents", "due_date", "due_day", "frequency", "end_date", "alert_days"] },
  { name: "loan_payments", columns: ["id", "loan_id", "amount_cents", "paid_at"] },
  { name: "salaries", columns: ["id", "name", "amount_cents", "note", "paid_at"] },
];

export const TABLE_NAMES = TABLES.map((table) => table.name);
