# Stage 3 — critical market, settlement, and SportyBet safety fixes

Date: 2026-12-06

## Changed

- Period-specific first-half and second-half goal markets are now kept separate from full-match totals during normalization.
- Football Poisson lookup refuses period-specific markets rather than reusing full-match probabilities.
- Football markets without an exact supported probability calculation are held at a neutral estimate and flagged as speculative; bookmaker odds alone cannot make them publishable.
- Removed Bet360 prediction-card scraping as a fallback results provider. If the configured independent result providers cannot confirm a result, it remains unconfirmed.
- SportyBet candidates whose odds have changed by the existing threshold are no longer eligible for generated slips until they can be re-evaluated at the current price.
- Disabled SportyBet handicap mapping pending exact sport-specific line and outcome matching. It now returns MARKET_UNAVAILABLE rather than guessing the side.
- Added regression assertions for first-/second-half totals, unsupported football markets, handicap mapping, and changed SportyBet odds.

## Preserved

- Existing application UI and architecture.
- Existing SQLite database and WAL/SHM files (copied unchanged from the supplied archive).
- Password/admin security code.
- No new paid provider, API, model, subscription, or hosting dependency.
- No GitHub push or live deployment.

## Verification

- 21/21 project unit tests passed using a local TypeScript transpilation test harness.
- All 33 TypeScript/TSX files passed syntax transpilation with zero syntax diagnostics.
- A full dependency-backed TypeScript check and production build remain unverified because the archive does not include installed dependencies; `tsc --noEmit` stops at the missing `vite/client` type package.
- The normal `npm test` command was not run because the `tsx` package is not installed in this environment.
