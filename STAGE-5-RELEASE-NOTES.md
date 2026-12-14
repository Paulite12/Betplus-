# BetPulse Stage 5 — deployment readiness fixes

Date: 2026-12-09

## Changes

- Moved `tsx` from `devDependencies` to `dependencies` because the production `start` script executes `tsx server.ts`. This prevents production-only installs from omitting the runtime needed to start the server.
- Removed the direct `esbuild` development dependency. The project does not import it directly, and the pinned Vite 8 dependency metadata declares an optional esbuild peer range that does not include the previous direct `^0.25.0` version. `tsx` already resolves its own compatible esbuild dependency.
- Updated the Bun lockfile workspace importer to match the package manifest changes.
- Changed the server port to use `process.env.PORT`, with 3000 as the local fallback.

## Verification performed

- 23/23 project unit tests passed using Node's test runner and TypeScript transpilation.
- 33 TypeScript/TSX source files passed syntax transpilation with zero syntax diagnostics.
- `package.json` parsed successfully.
- The three SQLite database files (`predictions.db`, `predictions.db-wal`, `predictions.db-shm`) were SHA-256 compared with the uploaded Stage 4 archive and are byte-identical.

## Not verified

- Full project type-check (`npm run lint`) and Vite production build (`npm run build`) remain unverified. Dependency installation was attempted but timed out in this environment; no `node_modules` directory was created.
- Live scraping, live SportyBet market verification, provider API responses, hosting startup, and production deployment were not tested.
- No GitHub push or deployment was performed.

## Preserved

- Existing UI and application architecture.
- SQLite database and WAL/SHM files.
- Existing password/admin security code.
- No paid APIs, paid models, paid subscriptions, or new paid services.
