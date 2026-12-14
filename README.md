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
