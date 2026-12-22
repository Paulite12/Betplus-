import { isPostgresConfigured, postgresDb as db } from '../postgresDb';

export const RATINGS_STORE_MIGRATION_VERSION = '20261221_entity_ratings_store_v1';

export const RATINGS_STORE_UP_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS entity_ratings (
    entity_key TEXT PRIMARY KEY,
    sport TEXT NOT NULL,
    league_key TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    canonical_name TEXT NOT NULL,
    strict_norm_name TEXT NOT NULL,
    aliases_json TEXT NOT NULL DEFAULT '[]',
    elo_rating DOUBLE PRECISION NOT NULL DEFAULT 1500,
    surface_ratings_json TEXT NOT NULL DEFAULT '{}',
    matches_played INTEGER NOT NULL DEFAULT 0,
    last_match_date TEXT,
    source_name TEXT NOT NULL,
    source_license TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_entity_ratings_lookup
     ON entity_ratings (sport, league_key, strict_norm_name)`,
  `CREATE INDEX IF NOT EXISTS idx_entity_ratings_freshness
     ON entity_ratings (league_key, last_match_date DESC)`,
  `CREATE TABLE IF NOT EXISTS rating_matches_applied (
    match_key TEXT PRIMARY KEY,
    league_key TEXT NOT NULL,
    match_date TEXT NOT NULL,
    source_name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_rating_matches_league_date
     ON rating_matches_applied (league_key, match_date DESC)`,
  `ALTER TABLE entity_ratings ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE rating_matches_applied ENABLE ROW LEVEL SECURITY`,
];

export const RATINGS_STORE_DOWN_STATEMENTS: string[] = [
  `DROP TABLE IF EXISTS rating_matches_applied`,
  `DROP TABLE IF EXISTS entity_ratings`,
  `DELETE FROM schema_migrations WHERE version = '${RATINGS_STORE_MIGRATION_VERSION}'`,
];

export async function ensureRatingsSchema(): Promise<void> {
  if (!isPostgresConfigured()) return;
  for (const stmt of RATINGS_STORE_UP_STATEMENTS) {
    await db.exec(stmt);
  }
  await db
    .prepare(
      `INSERT INTO schema_migrations (version, description, applied_at)
       VALUES (?, ?, ?)
       ON CONFLICT(version) DO NOTHING`
    )
    .run(
      RATINGS_STORE_MIGRATION_VERSION,
      'Create entity_ratings and rating_matches_applied tables with RLS for zero-odds Elo persistence and idempotent live updates.',
      new Date().toISOString()
    );
}
