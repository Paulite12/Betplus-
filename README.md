# BetPulse — consolidated Google AI Studio candidate

This is the single merged BetPulse application source. It uses the latest Supabase PostgreSQL migration as its foundation and selectively integrates Claude Stage 4's qualifier-safe team identity logic.

## Start here

Read `AI-STUDIO-PROMPT.md` and `docs/GOOGLE-AI-STUDIO-HANDOFF.md` before modifying the application.

## Stack

- React + Vite frontend
- Node.js + Express backend
- PostgreSQL through `pg`, connected to the existing Supabase project
- Bun lockfile and Docker deployment configuration

## Important

- Do not create Firebase/Firestore or another database for BetPulse.
- Do not include `.env` files or secrets in the repository.
- Set `SUPABASE_DB_URL` only as a server-side secret.
- Use the Supabase session pooler for IPv4-only hosting.
- Never expose database credentials or admin passcodes in frontend code.
- This is a handoff candidate, not a declaration of production readiness.

## Data Sources, Licensing & Attribution

BetPulse persists zero-odds Elo ratings (`entity_ratings` / `rating_matches_applied`) for read-only non-football research without affecting SportyBet Desk eligibility.

- **Tennis (ATP, ATP Challenger, ITF Men)** — [`Kadantte/tennis_atp`](https://github.com/Kadantte/tennis_atp) (active community fork of Jeff Sackmann's dataset). Licensed under **CC BY-NC-SA 4.0** (attribution required, non-commercial research use, share-alike).
- **Tennis (WTA & ITF Women, 2024–2026 Archive)** — [`Aneeshers/tennis-sackmann-archive`](https://github.com/Aneeshers/tennis-sackmann-archive) (`wta/wta_matches_2024..2026.csv`, `wta/wta_matches_qual_itf_2025..2026.csv`). Licensed under **CC BY-NC-SA 4.0**.
- **Ice Hockey (DEL & DEL2, Germany)** — [`OpenLigaDB`](https://www.openligadb.de). Licensed under **ODbL 1.0** (free personal and commercial use with attribution to `openligadb.de`).
- **Tennis Live Results (ATP & WTA)** — ESPN public scoreboard API (incremental live match updates only).
- **Basketball (EuroLeague, opt-in)** — `api-live.euroleague.net/v2` (disabled by default unless `EUROLEAGUE_LIVE_FEED_ENABLED=true`; commercial rights belong to Euroleague Ventures SA, research-only opt-in).

### Configuration
- `RATINGS_MAX_AGE_DAYS` (default `120`): freshness limit for persisted player/team ratings. Pairs with an older rating as-of date display `No independent data (stale)` with no live probability computed.
- `EUROLEAGUE_LIVE_FEED_ENABLED` (default unset/false): set to `true` only to opt into EuroLeague live/historical updates.

