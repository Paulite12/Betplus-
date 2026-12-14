# BetPulse — Google AI Studio handoff

## What this package is

This is one consolidated BetPulse codebase. The base is the latest `feature/supabase-postgres-migration` branch from `Paulite12/Updated-Betplus-Ai`, not the older SQLite Stage 7 ZIP. Claude Stage 4 improvements were reviewed and selectively merged into this PostgreSQL codebase.

## Database decision — do not replace

- Keep the existing Supabase PostgreSQL project and its imported records.
- Keep the server-side `pg` adapter (`server/postgresDb.ts`) and `SUPABASE_DB_URL` / `DATABASE_URL` environment configuration.
- Never create a second database in AI Studio, Firebase, or Firestore for this app.
- Never expose the Supabase connection string, admin passcode, or provider API keys to browser code.
- Use the Supabase session-pooler connection string for an IPv4-only hosted runtime.
- Do not copy the preserved SQLite snapshot into the app or migrate it again.

Google AI Studio Build mode creates a React frontend and Node.js server runtime for web apps. Its official documentation says network-accessible storage services can be connected by the app's server. Import this repository/package into Build mode and preserve the existing PostgreSQL server adapter.

## Claude Stage 4 improvements merged

- Added shared team identity matching with gender, age-group and reserve-team qualifiers. This prevents a senior men's team from being mistaken for a women's, youth or reserve fixture.
- Replaced duplicate permissive team matching in SportyBet matching and external research with the shared qualifier-safe matcher.
- Updated fixture identity and result reconciliation keys to use the same canonical team identity.
- Added Claude Stage 4 team identity regression tests.
- Ported conservative result settlement rules: full-time scores cannot settle half/period/quarter markets; overtime-inclusive scores cannot settle regulation-time football/hockey/handball markets; ambiguous whole/quarter handicaps and team selections stay unconfirmed; set scores are not misused as game totals.
- Result providers now carry score unit/scope/overtime metadata, and provider reconciliation rejects mismatched score semantics.
- Recommended-pick performance summaries now count only `PUBLISHED` selections; high-risk and rejected candidates do not contaminate the headline win-rate/ROI metrics.

## Existing PostgreSQL improvements retained

- Asynchronous PostgreSQL database layer and transaction/savepoint handling.
- Existing Supabase schema/data import and RLS setup.
- Fail-closed admin authentication.
- Existing multi-source collectors, bounded crawling, coverage reporting and regression alerts.
- Current quantitative model safeguards, market classification, source provenance, odds checks, result verification and SportyBet controls.
- Render Docker configuration and PostgreSQL smoke test.

## Required product behaviour

1. Research all sports and all supported markets; do not limit the app to football or baseball.
2. Scan each configured source site section-by-section: Everyday Winning Tips, VictorsPredict and Bet360 Prediction. Show the sections reached, missed, blocked, empty and failed. Never describe a partial scan as a full internet scan.
3. Collect only predictions actually published by the sources. Never invent a pick or silently replace the source's market/selection. Preserve source, source URL/section, fixture, kickoff, market, selection, odds and published probability where present.
4. Validate date, kickoff, duplicates, stale fixtures, postponed fixtures, team identity and market mapping before analysis.
5. Use quantitative evidence only where the sport/market has a supported model. Unsupported markets may be shown as source-only research, but must not be promoted as model-qualified picks. Never use bookmaker odds as a substitute for model probability.
6. User approval is required before a selection enters a SportyBet slip. BetPulse must never place bets.
7. Distinguish source odds from live SportyBet odds and re-check value at the actual SportyBet price before a slip is considered ready.
8. Publish only Very Strong, Strong and Moderate selections. Keep high-risk/rejected items out of approved slip generation. Do not force accumulators or target odds by adding weak selections.
9. Track results conservatively. If independent providers disagree or a result is unavailable, leave it unconfirmed rather than guessing.
10. Daily scan target: 07:00 Africa/Lagos. Results review target: 23:00 Africa/Lagos. Use one external scheduling authority in production.
11. Keep the web/API process responsive during scans. Long scans/results checks must run as durable background jobs with PostgreSQL-backed idempotency/locking and visible progress; do not rely on an in-memory flag or a long-running HTTP request.
12. Keep the application free to use. Do not add paid APIs, paid subscriptions, billing resources or paid hosting without explicit approval. Prefer free sources and bounded quotas.

## AI Studio instructions

Treat the existing source as the working application; do not rebuild from scratch. First inspect the entire codebase, then implement only changes that preserve the Supabase PostgreSQL architecture and imported data. Do not add Firebase/Firestore or a second database. Do not change the database connection strategy without a clear technical reason.

Before claiming completion, run the TypeScript check, all tests and production build. Add regression tests for every fix. Then report exact files changed, tests run and results. Do not claim live source-site coverage, SportyBet payload validity, a completed full scan, or production readiness unless each has been tested against live services.

## Known release gate

This is a consolidated handoff candidate, not a claim that the app is production-ready. Before production use, verify a real full scan writes to Supabase, background jobs survive process restart and duplicate triggers, the web service remains responsive, results reconciliation is correct, and the 07:00 WAT schedule runs once.
