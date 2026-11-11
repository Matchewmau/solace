# Solace server — cloud deploy branch

This branch (`deploy`) runs Solace on Vercel + Supabase Postgres. `main` remains
the original LAN/SQLite version and is not changed by this branch.

The Express API runs as one Node serverless function behind the Vite SPA. The
browser talks only to this app; it never receives the Supabase service key and
never connects to Supabase directly.

## Local development

Vercel builds and runs Node 24.x (declared in the root `package.json`). Local
development and the migration tools also work on the laptop's Node 20.

```powershell
Copy-Item .env.example .env.local
npm install
npm run dev
```

`npm run dev` starts the PGlite-backed API on `http://127.0.0.1:3001` and Vite
on `http://localhost:5173`; Vite proxies `/api` to the API. The local database
lives in `.pglite/` and is disposable. The default login is `solace` /
`solace123`.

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

## Supabase

1. Create a Supabase project.
2. Apply `supabase/migrations/0001_init.sql` in the SQL editor. It creates the
   `public` schema tables, enables RLS with no policies, and adds the
   `sale_days` order-number counter.
3. Copy the **transaction pooler** connection string (port `6543`) into
   `DATABASE_URL`. The API connects as the database owner, so RLS is bypassed
   for server requests; there are no anon policies and the anon key is not used
   by the server.
4. TLS verification stays on for remote hosts. Supabase hosts use the bundled
   `server/db/supabase-ca.mjs` (Supabase Root 2021 CA, public certificate);
   other hosts use the system CA store. Only `localhost` / `127.0.0.1`
   connections disable TLS.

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

Vercel Hobby functions have a 10-second `maxDuration`; the config sets that
limit. The API rewrite runs first, then the SPA rewrite excludes `/api/*` so
API requests reach the function.

## Snapshots and backups

See `tools/README.md` for the cutover export, import, restore, and manual cloud
backup commands.

Manual cloud backup from this checkout:

```powershell
npm run backup:cloud
```

The import tool truncates and replaces the Solace tables. Always take a cloud
backup before a restore or a production import.
