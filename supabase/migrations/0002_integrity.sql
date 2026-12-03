-- Enforce in the database what the API already validates, add the indexes
-- the date-range queries need, and add sale idempotency + login throttling.
-- Every statement runs in one transaction: if any existing row violates a
-- new check, the whole migration rolls back and nothing changes.
begin;

-- 0/1 flags
alter table menu_items add constraint menu_items_active_flag check (active in (0, 1));
alter table sales add constraint sales_voided_flag check (voided in (0, 1));
alter table sales add constraint sales_paid_flag check (paid in (0, 1));
alter table bills add constraint bills_paid_flag check (paid in (0, 1));
alter table payables add constraint payables_paid_flag check (paid in (0, 1));

-- Money and quantities
alter table menu_items add constraint menu_items_money check (price_cents >= 0 and cost_cents >= 0);
alter table sales add constraint sales_money check (
  total_cents >= 0
  and (received_cents is null or received_cents >= 0)
  and (change_cents is null or change_cents >= 0)
);
alter table sale_items add constraint sale_items_qty check (qty > 0 and unit_price_cents >= 0);
alter table sales add constraint sales_daily_seq check (daily_seq >= 1);
alter table stock_items add constraint stock_items_qty check (qty >= 0 and low_threshold >= 0 and price_cents >= 0);
alter table expenses add constraint expenses_money check (amount_cents >= 0);
alter table bills add constraint bills_money check (amount_cents >= 0);
alter table payables add constraint payables_money check (amount_cents >= 0);
alter table salaries add constraint salaries_money check (amount_cents >= 0);
alter table loan_payments add constraint loan_payments_money check (amount_cents > 0);
alter table loans add constraint loans_money check (
  principal_cents >= 0
  and installment_cents >= 0
  and balance_cents >= 0
  and balance_cents <= principal_cents
);

-- Recurring dues
alter table bills add constraint bills_frequency check (frequency in ('monthly', 'weekly'));
alter table loans add constraint loans_frequency check (frequency in ('monthly', 'weekly'));
alter table bills add constraint bills_due_day check (due_day between 1 and 31);
alter table loans add constraint loans_due_day check (due_day between 1 and 31);
alter table bills add constraint bills_alert_days check (alert_days between 1 and 30);
alter table loans add constraint loans_alert_days check (alert_days between 1 and 30);

-- Date / stamp formats (text columns compared lexicographically)
alter table sales add constraint sales_created_at_format
  check (created_at ~ '^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$');
alter table stock_movements add constraint stock_movements_created_at_format
  check (created_at ~ '^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$');
alter table expenses add constraint expenses_date_format check (date ~ '^\d{4}-\d{2}-\d{2}$');
alter table bills add constraint bills_due_date_format check (due_date ~ '^\d{4}-\d{2}-\d{2}$');
alter table payables add constraint payables_due_date_format check (due_date ~ '^\d{4}-\d{2}-\d{2}$');
alter table loans add constraint loans_due_date_format check (due_date ~ '^\d{4}-\d{2}-\d{2}$');

-- Recurring-bill series links
-- ON DELETE SET NULL: deleting one occurrence never cascades to, or is
-- blocked by, the rest of its series.
alter table bills add constraint bills_series_fk
  foreign key (series_id) references bills(id) on delete set null;
alter table bills add constraint bills_source_fk
  foreign key (source_bill_id) references bills(id) on delete set null;
create unique index if not exists idx_bills_source_bill_id on bills(source_bill_id) where source_bill_id is not null;

-- Loan cycles: payments made toward the CURRENT installment. The due date
-- advances only once this reaches the installment (partial payments keep
-- the installment due). due_day stays the series' original day of month.
alter table loans add column if not exists cycle_paid_cents integer not null default 0;
alter table loans add constraint loans_cycle_paid check (cycle_paid_cents >= 0);

-- One menu item name per category
alter table menu_items add constraint menu_items_category_name unique (category_id, name);

-- Variant support is a category flag, not a hard-coded "Food" name.
alter table categories add column if not exists has_variants integer not null default 0;
alter table categories add constraint categories_has_variants_flag check (has_variants in (0, 1));
update categories set has_variants = 1 where name = 'Food';

-- Sale idempotency: the POS sends one key per order so a retried POST after
-- a lost response returns the original sale instead of a duplicate.
alter table sales add column if not exists client_key text;
create unique index if not exists idx_sales_client_key on sales(client_key) where client_key is not null;

-- Range-query indexes (queries use >= / < on these text columns).
create index if not exists idx_sales_created_at on sales(created_at);
create index if not exists idx_expenses_date on expenses(date);
create index if not exists idx_payables_due_date on payables(due_date);
create index if not exists idx_payables_paid_at on payables(paid_at);
create index if not exists idx_bills_paid_at on bills(paid_at);
create index if not exists idx_loan_payments_paid_at on loan_payments(paid_at);
create index if not exists idx_sale_items_menu_item_id on sale_items(menu_item_id);
create index if not exists idx_stock_movements_created_at on stock_movements(created_at);

-- Failed-login throttling shared by every serverless instance.
create table if not exists login_attempts (
  id integer generated by default as identity primary key,
  key text not null,
  attempted_at text not null
);
create index if not exists idx_login_attempts_key_time on login_attempts(key, attempted_at);
alter table login_attempts enable row level security;

commit;
