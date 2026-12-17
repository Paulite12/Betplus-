import { isPostgresConfigured, postgresDb as db } from '../postgresDb';

export const STAGE3_MIGRATION_VERSION = '20261216_stage3_collection_v1';

export const STAGE3_UP_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS prediction_sources (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    adapter_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'RETIRED')),
    allowed_hosts_json TEXT NOT NULL DEFAULT '[]',
    request_budget_json TEXT NOT NULL DEFAULT '{}',
    source_timezone TEXT NOT NULL DEFAULT 'Africa/Lagos',
    robots_policy TEXT NOT NULL DEFAULT 'RESPECT_ROBOTS_TXT',
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS scan_runs (
    id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    window_start_utc TEXT NOT NULL,
    window_end_utc TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    status TEXT NOT NULL,
    sources_requested_json TEXT NOT NULL DEFAULT '[]',
    checkpoint_json TEXT NOT NULL DEFAULT '{}',
    started_at TEXT NOT NULL,
    finished_at TEXT,
    error_message TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_scan_runs_date_status ON scan_runs (date_key, status, started_at)`,
  `CREATE TABLE IF NOT EXISTS scan_sections (
    id TEXT PRIMARY KEY,
    scan_run_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    section_url TEXT NOT NULL,
    section_label TEXT NOT NULL,
    raw_sport_label TEXT,
    classified_sport TEXT,
    kind TEXT NOT NULL,
    discovered_from TEXT NOT NULL,
    status TEXT NOT NULL,
    pages_attempted INTEGER NOT NULL DEFAULT 0,
    pages_succeeded INTEGER NOT NULL DEFAULT 0,
    pages_failed INTEGER NOT NULL DEFAULT 0,
    predictions_extracted INTEGER NOT NULL DEFAULT 0,
    unparsed_count INTEGER NOT NULL DEFAULT 0,
    invalid_count INTEGER NOT NULL DEFAULT 0,
    cap_truncated INTEGER NOT NULL DEFAULT 0,
    error_class TEXT,
    reason TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE (scan_run_id, source_id, section_url)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_scan_sections_run_source ON scan_sections (scan_run_id, source_id)`,
  `CREATE TABLE IF NOT EXISTS scan_pages (
    id TEXT PRIMARY KEY,
    scan_run_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    section_url TEXT NOT NULL,
    page_url TEXT NOT NULL,
    http_status INTEGER,
    bytes INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    predictions_found INTEGER NOT NULL DEFAULT 0,
    error_class TEXT,
    error_message TEXT,
    content_hash TEXT,
    fetched_at TEXT NOT NULL,
    UNIQUE (scan_run_id, source_id, page_url)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_scan_pages_run_source ON scan_pages (scan_run_id, source_id)`,
  `CREATE TABLE IF NOT EXISTS raw_source_predictions (
    id TEXT PRIMARY KEY,
    scan_run_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    page_url TEXT NOT NULL,
    section_label TEXT NOT NULL,
    raw_sport_label TEXT,
    competition_text TEXT,
    date_text TEXT,
    time_text TEXT,
    market_text TEXT,
    selection_text TEXT,
    odds_text TEXT,
    probability_text TEXT,
    prediction_text TEXT,
    extraction_timestamp TEXT NOT NULL,
    extractor_version TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    raw_payload_json TEXT NOT NULL DEFAULT '{}'
  )`,
  `CREATE INDEX IF NOT EXISTS idx_raw_source_pred_source_hash ON raw_source_predictions (source_id, content_hash)`,
  `CREATE TABLE IF NOT EXISTS normalized_predictions (
    id TEXT PRIMARY KEY,
    raw_source_id TEXT NOT NULL,
    scan_run_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    date_key TEXT NOT NULL,
    event_key TEXT,
    sport TEXT NOT NULL,
    sport_status TEXT NOT NULL,
    sport_confidence TEXT NOT NULL,
    sport_evidence_json TEXT NOT NULL DEFAULT '[]',
    competition_normalized TEXT NOT NULL,
    home_team_id TEXT,
    away_team_id TEXT,
    home_team_name TEXT NOT NULL,
    away_team_name TEXT NOT NULL,
    kickoff_utc TEXT,
    kickoff_lagos TEXT,
    kickoff_tz_unverified INTEGER NOT NULL DEFAULT 0,
    timing_status TEXT NOT NULL,
    market_canonical_json TEXT NOT NULL DEFAULT '{}',
    odds_value DOUBLE PRECISION,
    published_probability DOUBLE PRECISION,
    normalization_status TEXT NOT NULL,
    verification_statuses_json TEXT NOT NULL DEFAULT '[]',
    notes TEXT,
    evidence_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    UNIQUE (raw_source_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_norm_pred_date_source ON normalized_predictions (date_key, source_id)`,
  `CREATE INDEX IF NOT EXISTS idx_norm_pred_event_key ON normalized_predictions (event_key)`,
  `CREATE TABLE IF NOT EXISTS teams (
    id TEXT PRIMARY KEY,
    canonical_name TEXT NOT NULL,
    sport TEXT NOT NULL,
    country TEXT,
    qualifiers_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    UNIQUE (canonical_name, sport)
  )`,
  `CREATE TABLE IF NOT EXISTS team_aliases (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL,
    alias_normalized TEXT NOT NULL,
    sport TEXT NOT NULL,
    competition_hint TEXT,
    country_hint TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (alias_normalized, sport, team_id)
  )`,
  `CREATE TABLE IF NOT EXISTS verification_events (
    id TEXT PRIMARY KEY,
    normalized_prediction_id TEXT NOT NULL,
    event_key TEXT,
    status_code TEXT NOT NULL,
    severity TEXT NOT NULL,
    reason TEXT NOT NULL,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_verif_events_norm ON verification_events (normalized_prediction_id)`,
];

export const STAGE3_ROLLBACK_STATEMENTS: string[] = [
  `DROP TABLE IF EXISTS verification_events`,
  `DROP TABLE IF EXISTS team_aliases`,
  `DROP TABLE IF EXISTS teams`,
  `DROP TABLE IF EXISTS normalized_predictions`,
  `DROP TABLE IF EXISTS raw_source_predictions`,
  `DROP TABLE IF EXISTS scan_pages`,
  `DROP TABLE IF EXISTS scan_sections`,
  `DROP TABLE IF EXISTS scan_runs`,
  `DROP TABLE IF EXISTS prediction_sources`,
  `DELETE FROM schema_migrations WHERE version = '${STAGE3_MIGRATION_VERSION}'`,
];

let stage3MigrationPromise: Promise<void> | null = null;

export async function ensureStage3SchemaAndSeed(): Promise<void> {
  if (!isPostgresConfigured()) return;
  if (stage3MigrationPromise) return stage3MigrationPromise;

  stage3MigrationPromise = (async () => {
    for (const stmt of STAGE3_UP_STATEMENTS) {
      await db.exec(stmt);
    }
    const now = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO schema_migrations (version, description, applied_at)
         VALUES (?, ?, ?)
         ON CONFLICT (version) DO NOTHING`
      )
      .run(
        STAGE3_MIGRATION_VERSION,
        'Stage 3 collection registry, raw/normalized separation, scan transparency, and team identity tables.',
        now
      );

    // Seed the two ACTIVE approved sources and explicitly mark VictorsPredict RETIRED (preserving historical rows).
    const upsertSource = db.prepare(`
      INSERT INTO prediction_sources (
        id, name, base_url, adapter_id, status, allowed_hosts_json,
        request_budget_json, source_timezone, robots_policy, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET
        name = excluded.name,
        base_url = excluded.base_url,
        adapter_id = excluded.adapter_id,
        status = excluded.status,
        allowed_hosts_json = excluded.allowed_hosts_json,
        request_budget_json = excluded.request_budget_json,
        source_timezone = excluded.source_timezone,
        robots_policy = excluded.robots_policy,
        notes = excluded.notes,
        updated_at = excluded.updated_at
    `);

    await upsertSource.run(
      'everydaywinningtips',
      'Everyday Winning Tips',
      'https://www.everydaywinningtips.com.ng',
      'everydaywinningtips_v3',
      'ACTIVE',
      JSON.stringify(['www.everydaywinningtips.com.ng', 'everydaywinningtips.com.ng']),
      JSON.stringify({
        maxConcurrencyPerHost: 6,
        maxPagesPerSection: 6,
        maxTotalPagesPerScan: 200,
        politeDelayMs: 20,
        timeoutMs: 10000,
        maxResponseBytes: 1572864,
        maxArchiveDays: 7,
      }),
      'Africa/Lagos',
      'RESPECT_ROBOTS_TXT',
      'Active approved multi-sport WordPress source (+01:00 WAT confirmed via time[datetime]).',
      now,
      now
    );

    await upsertSource.run(
      'bet360prediction',
      'Bet360 Prediction',
      'https://bet360prediction.com',
      'bet360prediction_v3',
      'ACTIVE',
      JSON.stringify(['bet360prediction.com', 'www.bet360prediction.com']),
      JSON.stringify({
        maxConcurrencyPerHost: 6,
        maxPagesPerSection: 6,
        maxTotalPagesPerScan: 200,
        politeDelayMs: 20,
        timeoutMs: 10000,
        maxResponseBytes: 1572864,
        maxArchiveDays: 7,
      }),
      'Africa/Lagos',
      'RESPECT_ROBOTS_TXT',
      'Active approved multi-sport source with yesterday/today/tomorrow tabbed prediction cards.',
      now,
      now
    );

    await upsertSource.run(
      'victorspredict',
      'VictorsPredict',
      'https://www.victorspredict.com',
      'retired',
      'RETIRED',
      JSON.stringify([]),
      JSON.stringify({ maxConcurrencyPerHost: 0, maxPagesPerSection: 0, maxTotalPagesPerScan: 0 }),
      'Africa/Lagos',
      'RETIRED_NO_FETCH',
      'Permanently retired in Stage 3; never scanned or contacted. Historical rows remain readable.',
      now,
      now
    );
  })().catch((err) => {
    stage3MigrationPromise = null;
    throw err;
  });

  return stage3MigrationPromise;
}

export async function rollbackStage3Migration(): Promise<void> {
  if (!isPostgresConfigured()) return;
  for (const stmt of STAGE3_ROLLBACK_STATEMENTS) {
    await db.exec(stmt);
  }
  stage3MigrationPromise = null;
}
