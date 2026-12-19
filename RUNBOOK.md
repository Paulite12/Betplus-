# BetPulse AI — Production Operations & Rollback Runbook

## 1. Free-Tier Architecture & Limits
- **Hosting**: Render Free Web Service (`plan: free`, `autoDeploy: false`, `healthCheckPath: /readyz`, 30s HTTP request cap, spin-down sleep after inactivity).
- **Database**: Existing Supabase PostgreSQL Free Project (`BetPulse-Production`, 500 MB storage cap). Keep `DB_POOL_MAX=5`.
- **Scheduling**: External bounded tick (`POST /api/internal/tick`) authenticated via `X-Scheduler-Token` (`SCHEDULER_TOKEN`), soft time budget `<= 22s`. `.github/workflows/betpulse-scheduler.yml` is disabled by default (`schedule` commented out) until explicitly approved.
- **SportyBet Integration**: Unofficial share-link verification only. BetPulse never logs in, submits stakes, or places bets automatically.

## 2. Required Environment Variables (Set in Render Dashboard — Never Commit)
- `SUPABASE_DB_URL` — Supabase session pooler PostgreSQL connection string.
- `PGSSL_CA` — Optional PEM CA certificate when `PGSSL_REJECT_UNAUTHORIZED=true`.
- `ADMIN_PASSCODE` — Required for mutating admin endpoints, safety controls, and protected logs.
- `SCHEDULER_TOKEN` — Secret used by `POST /api/internal/tick`.
- `CUSTOM_TICKET_SECRET` — HMAC-SHA256 secret signing anonymous `bp_custom_session` cookies.
- Optional free score API keys: `FOOTBALL_DATA_API_KEY`, `API_SPORTS_KEY`, `THE_ODDS_API_KEY`.

## 3. Emergency Kill Switch Procedure
1. Open **Admin Console → Safety & Stage 4 Controls**.
2. Enter an audit reason and click **Activate Kill Switch** (or call `POST /api/admin/safety/kill-switch` with `{ "active": true, "reason": "..." }` and `X-Admin-Passcode`).
3. This immediately halts automated desk builds, booking-code minting, adaptive refreshes, and public custom-ticket mutations while preserving all historical data.
4. When resolved, reset tripped circuit breakers (`sportybet_api`, `source_scraper`, `results_verifier`, `ticket_engine`) and click **Release Kill Switch**.

## 4. Storage Retention & Backups (500 MB Cap)
- Run a dry run first: `POST /api/admin/maintenance/retention` with `{ "dryRun": true }`.
- Execute cleanup: `POST /api/admin/maintenance/retention` with `{ "dryRun": false }`.
  - Prunes expired `odds_snapshots` (>7d), `raw_predictions` (>30d), `result_logs` (>45d), `sportybet_request_logs` (>30d), and expired `custom_tickets`.
  - Never deletes `analyzed_predictions`, `betpulse_tickets`, `betpulse_ticket_legs`, `daily_reports`, `daily_immutable_reports`, `safety_audit_logs`, or `settlement_corrections`.
- Export checksum-verified backup: `npx tsx scripts/backup-export.ts --out=.backups/manual.json`.

## 5. Migration Rollback & Deployment Rollback
1. **App Rollback**: In Render Dashboard → Deploys, select the previous healthy deploy and click **Rollback**.
2. **Database Rollback**: Restore from the latest checksum-verified backup export or Supabase point-in-time snapshot; never run destructive `DROP TABLE` commands on `analyzed_predictions`, `betpulse_tickets`, `daily_immutable_reports`, or `settlement_corrections`.
3. **Immutable Daily Reports**: Once finalized via `POST /api/admin/reports/immutable/:dateKey/finalize`, a daily report hash is frozen permanently. Corrections are recorded append-only in `settlement_corrections`.

## 6. Post-Deploy Verification Checklist
1. `GET /readyz` returns HTTP 200 with DB connectivity healthy.
2. `GET /api/sportybet/probe` shows latest SportyBet contract status and unofficial integration notice.
3. Run `npm test` and `npm run build` before promoting any feature branch.
4. Never push to `main` or enable automatic deploys without explicit approval.
