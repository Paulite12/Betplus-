# BetPulse consolidated candidate — merge report

Base: latest Supabase PostgreSQL migration branch (`feature/supabase-postgres-migration`).

Claude Stage 4 ZIP was compared file-by-file against the PostgreSQL branch. The PostgreSQL branch was retained as the only application base; Claude's SQLite database, SQLite adapter, server entrypoint, package configuration and other duplicate runtime files were not copied over. The shared team identity module and regression tests were ported, then integrated into fixture keys, results matching, external research and SportyBet event matching. Claude Stage 4’s conservative settlement logic was also ported: period markets, overtime-inclusive scores, set/game score units, ambiguous handicaps and unclear team selections are no longer assigned guessed outcomes. Provider score-scope metadata is now carried into settlement and cross-provider reconciliation. Recommended-pick win-rate/ROI summaries were also narrowed to `PUBLISHED` picks so high-risk candidates do not distort the headline performance figures.

The current PostgreSQL code already contains its own bounded source crawl/coverage reporting, quantitative model and performance calculations, and result verification implementation. These newer PostgreSQL implementations were retained rather than replacing them with older Stage 4 files.

No secrets, environment files, SQLite database, WAL/SHM files, or nested source ZIPs are included.

Verification still required after import into Google AI Studio: install dependencies, TypeScript check, unit tests, production build, and live Supabase/source/SportyBet integration checks.

Obsolete SQLite export/import and Stage 7 extraction workflows were removed from the handoff package. The Supabase import is already complete; these workflows expected a SQLite database snapshot that is intentionally not included. A single verification workflow remains.
