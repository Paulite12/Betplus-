# BetPulse GitHub verification

This repository includes `.github/workflows/verify.yml`.

## What it checks

1. Installs Bun and dependencies from the committed `bun.lock` (`bun install --frozen-lockfile`).
2. Runs `bun run lint` (TypeScript check).
3. Runs `bun run test` (the project's Node test-runner suite through `tsx`).
4. Runs `bun run build` (Vite production build).
5. Saves the generated `dist/` directory as a downloadable GitHub Actions artifact when all checks pass.

## How to run it

1. Upload/extract the project into the existing GitHub repository, preserving its existing files.
2. Commit and push the `.github/workflows/verify.yml` file (and this guide) to `main` or `master`.
3. Open the repository on GitHub and select **Actions**.
4. Choose **BetPulse verification**.
5. Select **Run workflow**, choose the branch, and confirm.
6. Open the run. Each step must show a green check. If one fails, open that step and copy its error log for diagnosis.
7. When the run succeeds, open its **Artifacts** section and download `betpulse-dist-...`.

A successful workflow verifies dependency installation, static typing, automated tests and frontend compilation. It does not prove the deployed Render service or external API integrations work. Those require a separate controlled smoke test after the build succeeds.

The workflow does not deploy the app, access secrets, change database files, or run betting actions.
