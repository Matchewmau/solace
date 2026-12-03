# Solace data tools

Every tool that touches the cloud database reads `DATABASE_URL` from
`.env.production.local` (via the `npm run db:*` and `backup:cloud` scripts). Keep production
credentials there, never in `.env.local`, so local development can never point
at production by accident. Both files are git- and Vercel-ignored.

Snapshots and backups contain real sales, payroll and loan data. Keep them
outside the repository and never commit or share them.

## Snapshot format

A snapshot is JSON: `format`, `version`, `exported_at`, `source`,
`time_basis`, one `{count, rows}` entry per table, plus `totals`.

- `time_basis: "manila"`: server stamps are Asia/Manila wall time. Postgres
  exports write this once migration 0003 is applied.
- `time_basis: "utc"` (or missing): stamps are UTC. This covers the LAN SQLite
  database and cloud backups taken before 0003. The importer shifts them +8h
  and rebuilds `sale_days`.
- Columns added by later migrations (`categories.has_variants`,
  `sales.client_key`, `loans.cycle_paid_cents`) may be absent; the importer
  fills them in. Any other missing or unknown column is rejected.

## Migrations

```powershell
npm run db:migrate            # dry run: prints the target host and pending files
npm run db:migrate -- --yes   # applies them
```

Files in `supabase/migrations/` run once each, in order, and are recorded in
`schema_migrations`. A database created by hand from `0001_init.sql` is
recognised and baselined. Each file runs in one transaction, so a failure
changes nothing. **Take a backup first.**

## Manual cloud backup

```powershell
npm run backup:cloud
```

Writes `solace-backup-YYYYMMDD-HHMMSS.json` in the current folder. It works
before and after the migrations, and records the right `time_basis`.

The nightly automatic backup is separate (see `server/README.md`).

## Import / restore

```powershell
npm run db:import -- <snapshot.json> --confirm=<project-ref>
```

- Run it once without `--confirm` first. It prints the target host, project
  ref, current row counts (which will be truncated) and snapshot row counts,
  then refuses to write.
- It also refuses unless a `solace-backup-*.json` newer than 30 minutes is in
  the current folder (`--backup-dir=<dir>` to look elsewhere,
  `--skip-backup-check` to override).
- The import runs in **one transaction**:
  - truncates the Solace tables
  - inserts every row with its original id
  - rebuilds `sale_days` and resets the identity sequences
  - re-verifies row counts and every total (sales, items, expenses, bills,
    payables, loan balances and payments, salaries)

  Any mismatch rolls the whole import back.

## LAN cutover

Done. The cafe moved from the LAN/SQLite app to Vercel + Supabase in
November 2026. The original LAN export is archived outside the repository,
and the LAN-only export/convert tools were removed (they remain in git history
before this commit). Snapshots with `time_basis: "utc"` still import
correctly, so pre-migration backups stay restorable.

## Smoke test

```powershell
npm run smoke -- http://127.0.0.1:3001
```
