# BetPulse AI – Improvement Round 1

This update improves prediction evidence handling, source collection coverage, and SportyBet shortlist construction while preserving the existing application structure.

## Changes

- Football Poisson estimates based only on generic league priors are no longer treated as fixture probabilities when match-specific team data and usable market references are absent. The model returns a neutral 50% estimate, low evidence strength, and no unsupported alternative-market probability table in that case.
- Evidence strength now uses team scoring/conceding statistics, complete home/away splits, both teams' recent form, and event verification. Bookmaker consensus, displayed odds, and the presence of a calibration adjustment no longer inflate the statistical evidence score.
- All three prediction collectors scan every discovered prediction section rather than silently truncating at 60, 50, or 45 sections. Fetching remains batched in groups of five.
- SportyBet Desk eligibility still includes VERY STRONG, STRONG, and MODERATE classifications. Automatically generated accumulator lists now use VERY STRONG and STRONG only.
- Accumulator construction no longer adds Moderate legs to fill a ticket or selects legs to meet combined-odds targets. Combined odds remain visible as an informational calculation.
- Candidate ranking no longer rewards ambiguous odds movement.
- Added a project test script and regression tests for the changed behaviour.

## Deliberately unchanged

- Admin passcode/security behaviour was not changed, as requested.
- The SQLite database and its WAL/SHM files were not edited or removed.
- No external provider, API key, paid service, or hosting configuration was added.
- Existing UI structure and application architecture were preserved.

## Verification

- 16 unit tests passed using Node's test runner after transpiling the relevant TypeScript files with the globally available TypeScript compiler.
- All TypeScript/TSX source files passed TypeScript transpilation syntax checks.
- A full dependency-backed `tsc` check and Vite production build could not be run in this environment because the ZIP does not include `node_modules` and the `vite/client` type package is therefore unavailable. Run `npm install` followed by `npm test`, `npm run lint`, and `npm run build` in the deployment environment before publishing.

# Stage 2 – Free data coverage and evidence provenance

## Changes

- Added `DATA-COVERAGE-MATRIX.md`, documenting what is actually connected for each sport, the limits of the free tiers, and which sports still lack validated independent data.
- The Odds API now queries only active leagues matching candidate competition names. It no longer spends credits on unrelated default leagues.
- Odds requests use one region and two markets, with a maximum of five matched leagues per run (planned ceiling: 10 credits per run on the published quota formula).
- The Odds API response's remaining-credit header is surfaced as a provider warning when it drops below 100 credits.
- ESPN is now labelled as an unofficial public endpoint integration; it is not represented as an official developer API.
- Form scraped from the three prediction websites no longer counts as independent team-form evidence.
- A market price alone no longer becomes BetPulse's own probability when independent match-specific statistics are missing.
- Sports without a validated quantitative model remain neutral and below the publication evidence threshold.
- Model version is now `v2.3.1-zero-cost-evidence`.
- Supplemental AI review uses Gemini 3.8 Flash, listed on Google's free API tier.
- Removed Google Search grounding from automatic result settlement; if free data sources cannot verify a result, it stays unconfirmed rather than using potentially billable search grounding.

## Stage 2 verification

- 21 unit tests passed, including the new odds-budget selection and evidence-provenance tests.
- All 31 TypeScript/TSX files passed syntax transpilation with zero syntax diagnostics.
- A full dependency-backed type check and Vite production build remain unverified because the ZIP has no installed dependencies and the environment cannot install packages from the network.

## Still not changed

- Admin passcode/security behaviour and the existing SQLite database/WAL/SHM files.
- No new paid API, paid plan, paid model or hosting dependency was added.
- No GitHub push or live deployment was performed.


## Stage 4 — 2026-12-09

See `STAGE-4-CHANGELOG.md` for the complete list of probability-integrity, unsupported-market, results-verification, and collector-resilience fixes. Stage 4 passed 23/23 unit tests using the local transpilation harness. A dependency-backed build remains unverified because `node_modules` is not included in the archive.
