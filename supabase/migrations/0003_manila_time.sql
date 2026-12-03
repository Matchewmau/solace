-- Business day = Asia/Manila (UTC+8, no DST). Until now every server stamp
-- was written as UTC wall time. Convert stored stamps to Manila wall time so
-- the YYYY-MM-DD prefix of each stamp is the Manila business day. User-entered
-- dates (expenses.date, *.due_date, end_date) were already local and are left
-- alone. sale_days is re-derived from the converted sales so the daily Order #
-- counter is keyed by Manila day too (shop hours 2pm-10pm PHT fall on the same
-- calendar date in both zones, so existing keys normally do not move).
begin;

update sales
   set created_at = to_char(created_at::timestamp + interval '8 hours', 'YYYY-MM-DD HH24:MI:SS');
update stock_movements
   set created_at = to_char(created_at::timestamp + interval '8 hours', 'YYYY-MM-DD HH24:MI:SS');
update bills
   set paid_at = to_char(paid_at::timestamp + interval '8 hours', 'YYYY-MM-DD HH24:MI:SS')
 where paid_at is not null;
update payables
   set paid_at = to_char(paid_at::timestamp + interval '8 hours', 'YYYY-MM-DD HH24:MI:SS')
 where paid_at is not null;
update loan_payments
   set paid_at = to_char(paid_at::timestamp + interval '8 hours', 'YYYY-MM-DD HH24:MI:SS');
update salaries
   set paid_at = to_char(paid_at::timestamp + interval '8 hours', 'YYYY-MM-DD HH24:MI:SS');

insert into sale_days (day, last_seq)
select substr(created_at, 1, 10), max(daily_seq) from sales group by 1
on conflict (day) do update set last_seq = greatest(sale_days.last_seq, excluded.last_seq);

-- Record this migration even when it is pasted into the SQL editor by hand:
-- backups read the ledger to tell Manila-time data from UTC data, and a
-- missing row would make a restore shift every stamp by 8 hours again.
create table if not exists schema_migrations (
  name text primary key,
  applied_at text not null
);
alter table schema_migrations enable row level security;
insert into schema_migrations (name, applied_at)
values ('0003_manila_time.sql', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
on conflict (name) do nothing;
commit;
