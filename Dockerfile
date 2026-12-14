FROM oven/bun:1.4.5

LABEL org.opencontainers.image.title="BetPulse PostgreSQL"
LABEL org.opencontainers.image.source="https://github.com/Paulite12/Updated-Betplus-Ai"

WORKDIR /app
# Production image is built from the PostgreSQL migration branch.

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

CMD ["bun", "run", "start"]
