# Paste this into Google AI Studio Build mode after importing this project

Continue the existing BetPulse application from this complete source code. Do not rebuild it from scratch and do not replace its backend or database.

**Database is fixed:** keep the existing Supabase PostgreSQL project and imported records. Preserve `server/postgresDb.ts`, the async PostgreSQL data layer, existing schema and RLS. Connect using the server-side `SUPABASE_DB_URL` secret. Do not create Firebase, Firestore, SQLite, or any second database. Never expose secrets to browser code. If Build mode offers to enable Firebase, do not enable it.

First inspect the entire repository and read `docs/GOOGLE-AI-STUDIO-HANDOFF.md` and `MERGE-REPORT.md`. Then verify the current application and implement only safe improvements that preserve the existing features and data.

The product requirements are:

1. Multi-sport and all supported markets, not football-only. Do not invent predictions or silently replace source markets/selections.
2. Scan Everyday Winning Tips, VictorsPredict and Bet360 Prediction section-by-section. Show what was reached, scanned, empty, blocked, failed or left unscanned. Never call a partial scan complete.
3. Preserve each source's fixture, date, kickoff, sport, competition, market, selection, quoted odds, published probability and source URL/section.
4. Validate fixture date, kickoff, duplicates, stale/postponed fixtures, team identity and market mapping.
5. Only publish model-qualified selections. Never treat bookmaker odds as a model probability. Unsupported sport/market combinations must remain clearly labelled source-only, not model-qualified.
6. Require the user's approval before adding a selection to a SportyBet slip. Never place bets.
7. Keep source odds separate from current SportyBet odds. Re-check value and market mapping at the SportyBet price before a slip is ready.
8. Only Very Strong, Strong and Moderate picks can enter approved slip generation. Do not force accumulators or add weak picks to reach an odds target.
9. Verify results conservatively using independent structured providers. Disagreements or missing results stay unconfirmed.
10. Daily scan target is 07:00 Africa/Lagos; results review target is 23:00 Africa/Lagos.
11. Keep the web/API service responsive during long scans. Implement durable PostgreSQL-backed background jobs, atomic job claiming/locking, idempotent retries, checkpoints and visible progress. Do not rely on an in-memory `pipelineRunning` flag or a long HTTP request. Use one production scheduling authority, not duplicate cron triggers.
12. Keep the app free to use. Do not add paid APIs, paid subscriptions, billing resources or paid hosting without approval.

The merged `server/logic/teamIdentity.ts` is the shared team-matching implementation. Use it consistently across source research, fixture deduplication, result matching and SportyBet matching. Preserve its protection against mixing senior men's, women's, youth and reserve teams.

Before editing, state the concrete defects found in the existing source. Fix them directly and add regression tests. After each meaningful change run the TypeScript check, all unit tests and production build. Do not claim a feature is complete unless its behaviour was actually tested. Do not delete or migrate Supabase data. Do not change existing credentials or deployment resources.

When finished, report exact changed files, test commands and results, and list any live integrations that still need manual verification. Keep the current application intact if a proposed change cannot be safely verified.
