# Solace server — cloud deploy branch

This branch (`deploy`) runs Solace on Vercel + Supabase Postgres. `main` remains
the original LAN/SQLite version and is not changed by this branch.

The Express API runs as one Node serverless function behind the Vite SPA. The
browser talks only to this app; it never receives the Supabase service key and
never connects to Supabase directly.

## Local development

Vercel builds and runs Node 24.x (declared in the root `package.json`); CI
(`.github/workflows/ci.yml`) tests and builds on Node 24 too. Use Node 24
locally.

```powershell
Copy-Item .env.example .env.local
npm install
npm run dev
```

`npm run dev` starts the PGlite-backed API on `http://127.0.0.1:3001` and Vite
on `http://localhost:5173`; Vite proxies `/api` to the API. The local database
lives in `.pglite/` and is disposable; every migration in
`supabase/migrations/` is applied to it on start. The default login is
`solace` / `solace123`. Those defaults exist only for local development:
anywhere `VERCEL` or `DATABASE_URL` is set (unless `NODE_ENV=development`),
missing credentials stop the server from starting, and production refuses the
default password.

Keep `.env.local` for local development only. Production credentials for the
data tools go in `.env.production.local` (see `tools/README.md`).

## Tests

```powershell
npm test                 # client + server workspaces
npm run test -w server   # PGlite-backed API and unit tests
npm run test -w client   # Vitest + Testing Library
npm run test:tools       # snapshot export/import round trip
```

## Build

```powershell
npm run build
```

Output goes to `client/dist`.

## Business day

The cafe runs on **Asia/Manila** time (UTC+8, no DST). Server stamps
(`created_at`, `paid_at`) are Manila wall time `YYYY-MM-DD HH:MM:SS`, and
"today" on both server and client is the Manila date. Migration
`0003_manila_time.sql` converts stamps written before this change from UTC.

## Supabase

1. Create a Supabase project.
2. Apply the schema with the migration runner (`npm run db:migrate`, see
   `tools/README.md`):
   - `0001_init.sql`: tables, RLS with no policies, and the `sale_days`
     order-number counter
   - `0002_integrity.sql`: CHECK constraints, bill foreign keys, indexes,
     idempotent sale keys, `categories.has_variants`, loan cycle tracking, and
     the `login_attempts` throttle table
   - `0003_manila_time.sql`: UTC to Manila stamp conversion

   A project created by hand from 0001 is detected and baselined.
3. Copy the **transaction pooler** connection string (port `6543`) into
   `DATABASE_URL`. The API connects as the database owner, so RLS is bypassed
   for server requests; there are no anon policies and the anon key is not used
   by the server.
4. TLS verification stays on for remote hosts. Supabase hosts use the bundled
   `server/db/supabase-ca.mjs` (Supabase Root 2021 CA, public certificate);
   other hosts use the system CA store. Only `localhost` / `127.0.0.1`
   connections disable TLS.

## Deploying a change that needs a migration

Code and schema must change together. Pushing `deploy` deploys immediately,
so:

1. Do it while the cafe is **closed**: no sales during the switch.
2. `npm run backup:cloud`
3. `npm run db:migrate` (dry run), then `npm run db:migrate -- --yes`
4. Push `deploy` right away, and wait for Vercel to finish the deployment.
5. `node --env-file=.env.production.local tools/smoke-test.mjs https://<your-app>`

Why the order matters for 0002/0003:

- Code deployed **before** 0002 fails on login, because `login_attempts` does
  not exist yet.
- Old code still running **after** 0003 keeps stamping sales in UTC, and
  those stamps are never converted.

Always apply migrations with the runner, not by pasting into the SQL editor.
If a file was pasted by hand, the runner detects 0001/0002 from the schema,
and 0003 records itself.

## Vercel

- Production branch: `deploy`
- Framework: Vite
- Build command: `npm run build`
- Install command: `npm install --include=dev` because `NODE_ENV=production`
  makes npm skip devDependencies that the build needs
- Output directory: `client/dist`
- Function: `api/[...path].mjs` (all `/api/*` requests). `vercel.json` rewrites
  `/api/:path*` to this file explicitly because a plain Vercel Functions
  catch-all only matches one path segment.
- Region: `bom1` in `vercel.json`, matching the Supabase project in Mumbai
  (`ap-south-1`). Change it to the nearest Vercel region if Supabase moves.
- Environment variables (Production scope):
  - `DATABASE_URL` — Supabase transaction pooler URL
  - `SOLACE_USER` — login username
  - `SOLACE_PASS` — login password
  - `SOLACE_SESSION_SECRET` — at least 32 random characters
  - `NODE_ENV=production`
  - `CRON_SECRET` — random string; Vercel Cron sends it as a bearer token
  - `SUPABASE_URL` — `https://<project-ref>.supabase.co`
  - `SUPABASE_SECRET_KEY` — a Supabase secret (or legacy service_role) key,
    used **only** by the backup job to write to Storage
  - `SOLACE_BACKUP_BUCKET` — optional, default `solace-backups`

Changing `SOLACE_USER`, `SOLACE_PASS` or `SOLACE_SESSION_SECRET` signs out
every existing session. Sessions last 14 days.

### Security

- Response headers are set in `vercel.json` for every path: CSP,
  HSTS, nosniff, frame denial, Referrer-Policy and Permissions-Policy.
- API responses are `Cache-Control: no-store`.
- State-changing API requests must be `application/json`. Bodies are capped
  at 100 kB and compressed bodies are refused.
- Login is throttled per IP: more than 5 attempts in 15 minutes answers 429
  for the rest of the window (a successful login resets the count). There is
  no global cap, so failures elsewhere can never lock the owner out.
- `/api/health` checks the database with a 2-second timeout. Point an uptime
  monitor at it.

Vercel Hobby functions have a 10-second `maxDuration`; the config sets that
limit. The API rewrite runs first, then the SPA rewrite excludes `/api/*` so
API requests reach the function.

## Snapshots and backups

### Nightly backup

Vercel Cron calls `GET /api/cron/backup` daily at 19:00 UTC (03:00 Manila).
The cron is set in `vercel.json`. The job:

1. Checks `Authorization: Bearer $CRON_SECRET`. Without `CRON_SECRET` the
   route is a 404.
2. Exports every table as a snapshot and checks its shape.
3. Uploads it to the **private** Supabase Storage bucket `solace-backups` as
   `solace-backup-<UTC time>.json`. The bucket is created on the first run if
   missing, and the job refuses to write to a public bucket.
4. Deletes its own backups older than 14 days.

If you'd rather create the bucket yourself, use the Supabase dashboard:
Storage, New bucket, `solace-backups`, Public **off**. To restore, download a
backup from the bucket and follow "Import / restore" in `tools/README.md`.

See `tools/README.md` for the import, restore, migration and manual cloud
backup commands.

Manual cloud backup from this checkout:

```powershell
npm run backup:cloud
```

The import tool truncates and replaces the Solace tables. Always take a cloud
backup before a restore or a production import.
