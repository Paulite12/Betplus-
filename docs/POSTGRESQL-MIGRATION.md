# BetPulse PostgreSQL migration

## Current implementation

The application database layer now uses PostgreSQL through the pg driver. The runtime no longer imports node:sqlite or opens data/predictions.db.

- Connection variable: SUPABASE_DB_URL (preferred) or DATABASE_URL.
- Use the Supabase **session pooler** connection string for Render. It is IPv4-compatible and supports the application's transaction handling.
- Do not use the direct database host on an IPv4-only Render runtime.
- Keep the connection string server-side. Never expose it through Vite/client variables.
- The driver uses TLS. Supabase's pooler currently requires certificate verification to be disabled by default; set PGSSL_REJECT_UNAUTHORIZED=true only when a trusted CA chain is configured.
- The pool is capped at five connections by default. Override with DB_POOL_MAX if the runtime is resized.

## Data preservation

The original SQLite database files remain in the repository as a preserved rollback/reference snapshot. The application no longer reads or writes them.

The Supabase import was verified against the original snapshot: 8,111 rows across the 11 application tables. RLS is enabled on all 11 tables with no public policies. The application connects server-side and does not expose database credentials to the browser.

The application seeds its active model version with an idempotent insert. The live integration test confirmed that the seed and existing model-version history coexist.

## Transactions

Database functions are asynchronous. Multi-statement writes use the PostgreSQL adapter's transaction() helper, which pins all queries in the callback to one pooled client and rolls back on failure. Nested transactions use savepoints.

SQLite-only startup schema creation and WAL checkpoint calls were removed; schema creation and migrations are managed in Supabase.

## Verification

The migration branch has passed:

- TypeScript check
- 52 unit tests
- Vite production build
- Live Supabase integration test using the repository's SUPABASE_DB_URL Actions secret

The live test exercises the real application read functions, PostgreSQL placeholder translation, conflict handling, and transaction rollback. It does not leave smoke-test rows in production tables.

## Deployment requirements still outstanding

1. Create the new Render web service from branch feature/supabase-postgres-migration; do not change the existing Maven services.
2. Add SUPABASE_DB_URL as a server-only Render secret using the same Supabase session-pooler URL stored in GitHub Actions.
3. Set a strong ADMIN_PASSCODE in Render. Do not commit it or expose it in chat.
4. The external GitHub Actions schedules are installed on the default branch: daily scan at 06:00 UTC (7:00 AM WAT) and results verification at 22:00 UTC (11:00 PM WAT). Add BETPULSE_BASE_URL and BETPULSE_ADMIN_PASSCODE as repository Actions secrets; until then, those workflows intentionally stop with a clear missing-secret error. Render free web services can sleep, so an in-process cron alone is not a reliable daily scheduler.
5. Verify health, manual scan, results settlement, SportyBet desk generation, and persistence on the new service before retiring or changing anything.

No Render deployment has been performed by this migration commit.
