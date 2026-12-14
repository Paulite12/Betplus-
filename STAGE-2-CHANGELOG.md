# Stage 2 — data coverage and quota changes

Date: 2026-12-05

## Changed

- Added `DATA-COVERAGE-MATRIX.md` to distinguish collected fixtures, independent research coverage, provider limits, and unsupported sports.
- The Odds API no longer queries unrelated default leagues simply because a sport category exists in the candidate pool.
- Odds requests are now matched to the actual candidate competition names.
- The Odds API request budget is reduced to one region (`eu`), two markets (`h2h`, `totals`) and a maximum of five matched leagues per analysis run (maximum planned cost: 10 credits).
- Unmapped competitions are skipped rather than falling back to unrelated leagues.
- ESPN integration labels now identify its endpoints as public but unofficial/undocumented rather than calling them official stats.
- Prediction-site form is no longer counted as independent statistical evidence or used as the primary team-form input.
- When no independent match-specific stats/form exist, supported sport models now remain neutral instead of treating market prices as the model's own probability.
- Sports without a validated model (for example volleyball, baseball, rugby and esports) receive a neutral estimate and stay below the evidence floor.
- Bumped the model version to `v2.3.1-zero-cost-evidence` so future analysis records identify the revised methodology.
- Switched supplemental Gemini analysis to Gemini 3.8 Flash (listed on Google's free API tier).
- Removed Gemini Google Search grounding from result settlement; the checker now relies on the configured free data providers and source result feed, otherwise records the outcome as unconfirmed.
- Added unit tests for exact competition matching, unmapped competition skipping, inactive leagues, the five-league cap, source-form provenance and unsupported sports.

## Not changed

- Password/admin security settings, per user's instruction.
- Existing database and its contents.
- The three source collectors' extraction logic.
- Live application deployment or GitHub repository.

## Verification status

The project ZIP does not include `node_modules`, and this environment has no package installation network access. The new tests and full TypeScript/build commands therefore still need to be run in an environment with the project's declared dependencies installed. No successful production build is claimed.
