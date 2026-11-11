# Solace Snapshot Tools

## Cutover export (laptop, main checkout)

Copy `tools/export-sqlite.mjs`, `tools/snapshot.mjs`, and `tools/tables.mjs`
from the deploy branch into the laptop's main checkout, then run from the repo
root:

    node tools/export-sqlite.mjs

The default database is `server/data/solace.db`; pass a path or set `SOLACE_DB`.
The script is read-only and writes `solace-export-YYYYMMDD-HHMMSS.json`.

## Cutover import (PC, deploy checkout)

Create `.env.local` with the Supabase transaction-pooler `DATABASE_URL`, then:

    node --env-file=.env.local tools/import-supabase.mjs solace-export-YYYYMMDD-HHMMSS.json --yes

The import truncates only the Solace tables, preserves ids, resets identity
sequences, rebuilds `sale_days`, and verifies counts and key totals. Without
`--yes` it refuses to write.

## Manual cloud backup

    node --env-file=.env.local tools/export-supabase.mjs

Writes `solace-backup-YYYYMMDD-HHMMSS.json`.

## Restore

Run the import command with a cloud backup file. It truncates and replaces the
current Solace data. Test the restore path against a scratch project before
trusting it.
