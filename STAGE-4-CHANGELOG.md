# Stage 4 — probability integrity, model boundaries, and collector resilience

Date: 2026-12-09

## Changes

- Removed prediction-site 1X2 percentages from BetPulse's own football probability construction. Source percentages remain source metadata only.
- Removed candidate-site odds as a probability-estimation weight. Candidate odds remain available for expected-value and market-reference checks.
- Gemini can no longer change the quantitative model probability. It remains an explanation, risk-review, and rejection layer; the requested probability adjustment is now fixed at zero.
- Stopped applying historical calibration offsets to new estimates. Existing stored probabilities may already contain previous adjustments, so reapplying offsets risked compounding them. Historical performance reporting remains intact.
- Unsupported football Result & Total Goals combinations and handicap markets no longer receive approximate probabilities. Team-total markets require an explicit home/away team selection.
- Corrected basketball home advantage so it affects projected margin, not total points; recent form no longer contaminates basketball totals. Quantitative basketball publication is restricted to supported NBA moneyline/points markets with verified team scoring/defence rates and fixture confirmation.
- Disabled the tennis/table-tennis best-of-three proxy until a format-aware player model and independent player data are available.
- Restricted hockey model coverage to supported NHL markets with verified team goal rates and fixture confirmation; non-NHL/unsupported cases remain neutral.
- Unknown/ambiguous sports now remain `Unknown` rather than silently becoming Football. Added league-name recognition for common football competitions and explicit NCAA handling.
- Removed all Bet360 prediction-card fallback settlement references. Only independent configured score providers can settle results. API-Sports football settlement now requires `FT` and uses its full-time score, leaving extra-time/penalty matches unconfirmed rather than using an aggregate score for regulation-time markets.
- Changed daily source collection to `Promise.allSettled`: one collector failure no longer discards successful results from the other two websites, and failed sources are recorded in coverage.
- Confidence classification now holds estimates below 56% at HIGH RISK unless they have a genuine positive expected-value edge of at least 3%.
- Added regression tests for source-probability isolation, unknown sports, unsupported markets, and the revised confidence boundary.

## Preserved

- Existing UI and application architecture.
- Existing SQLite database and WAL/SHM files; no database files were modified.
- Password/admin security code unchanged.
- No paid APIs, paid models, paid subscriptions, or new hosting dependencies.
- No GitHub push or live deployment.

## Verification

- 23/23 project unit tests passed using a local TypeScript transpilation test harness and Node's test runner.
- All 31 TypeScript/TSX files passed syntax transpilation with zero syntax diagnostics.
- Full dependency-backed TypeScript check and Vite production build remain unverified because the archive does not include `node_modules`; `tsc --noEmit` stops at the missing `vite/client` type package. The standard `npm test` command also requires the missing `tsx` dependency.
