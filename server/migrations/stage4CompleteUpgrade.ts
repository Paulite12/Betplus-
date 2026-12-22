import { isPostgresConfigured, postgresDb as db } from '../postgresDb';
import { STAGE3_MIGRATION_VERSION, STAGE3_UP_STATEMENTS } from './stage3Collection';
import { STAGE4_MIGRATION_VERSION, STAGE4_UP_STATEMENTS } from './stage4BetBuilder';

export const BASELINE_MIGRATION_VERSION = '20261201_baseline_core_schema_v1';
export const STAGE4_COMPLETE_MIGRATION_VERSION = '20261218_stage4_complete_upgrade_v1';
export const AUTO_BOOKING_CODES_MIGRATION_VERSION = '20261220_enable_auto_booking_codes_existing_row_v1';
export const BACKFILL_AUDIT_MIGRATION_VERSION = '20261220_backfill_audit_and_tagging_v1';

export const ALL_PUBLIC_TABLES = [
  'schema_migrations',
  'system_settings',
  'source_fingerprints',
  'scan_logs',
  'daily_reports',
  'raw_predictions',
  'analyzed_predictions',
  'result_logs',
  'model_versions',
  'sportybet_request_logs',
  'sportybet_verifications',
  'sportybet_slips',
  'background_jobs',
  'sportybet_approvals',
  'scan_diagnostics',
  'prediction_sources',
  'scan_runs',
  'scan_sections',
  'scan_pages',
  'raw_source_predictions',
  'normalized_predictions',
  'teams',
  'team_aliases',
  'verification_events',
  'market_registry',
  'model_validation_registry',
  'policy_versions',
  'odds_snapshots',
  'candidate_evaluations',
  'bound_selection_approvals',
  'betpulse_tickets',
  'betpulse_ticket_legs',
  'betpulse_rejected_alternatives',
  'ticket_approvals',
  'safety_controls',
  'circuit_breakers',
  'safety_audit_logs',
  'sportybet_capability_probes',
  'custom_tickets',
  'settlement_corrections',
  'result_retry_queue',
  'daily_immutable_reports',
  'backfill_audit_log',
  'entity_ratings',
  'rating_matches_applied',
] as const;

export const BASELINE_UP_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS source_fingerprints (
    source_id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS scan_logs (
    id BIGSERIAL PRIMARY KEY,
    run_id TEXT NOT NULL,
    date_key TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    summary TEXT NOT NULL DEFAULT '',
    details_json TEXT NOT NULL DEFAULT '{}',
    error_message TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_scan_logs_date_started ON scan_logs (date_key, started_at DESC)`,
  `CREATE TABLE IF NOT EXISTS daily_reports (
    date_key TEXT PRIMARY KEY,
    display_date TEXT NOT NULL,
    published_at TEXT NOT NULL,
    status TEXT NOT NULL,
    model_version TEXT NOT NULL,
    total_websites_scanned INTEGER NOT NULL DEFAULT 0,
    total_sections_discovered INTEGER NOT NULL DEFAULT 0,
    total_sections_scanned INTEGER NOT NULL DEFAULT 0,
    total_raw_collected INTEGER NOT NULL DEFAULT 0,
    total_unique_fixtures INTEGER NOT NULL DEFAULT 0,
    total_published INTEGER NOT NULL DEFAULT 0,
    total_risky INTEGER NOT NULL DEFAULT 0,
    total_rejected INTEGER NOT NULL DEFAULT 0,
    sports_covered_json TEXT NOT NULL DEFAULT '[]',
    coverage_reports_json TEXT NOT NULL DEFAULT '[]',
    regression_alerts_json TEXT NOT NULL DEFAULT '[]'
  )`,
  `CREATE TABLE IF NOT EXISTS raw_predictions (
    id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_name TEXT NOT NULL,
    section_url TEXT NOT NULL DEFAULT '',
    section_name TEXT NOT NULL DEFAULT '',
    sport TEXT NOT NULL DEFAULT 'Unknown',
    competition TEXT NOT NULL DEFAULT '',
    fixture TEXT NOT NULL DEFAULT '',
    home_team TEXT NOT NULL DEFAULT '',
    away_team TEXT NOT NULL DEFAULT '',
    start_time TEXT NOT NULL DEFAULT '',
    market TEXT NOT NULL DEFAULT '',
    selection TEXT NOT NULL DEFAULT '',
    odds DOUBLE PRECISION,
    source_confidence TEXT,
    source_win_prob DOUBLE PRECISION,
    extra_context_json TEXT NOT NULL DEFAULT '{}',
    collected_at TEXT NOT NULL,
    is_duplicate INTEGER NOT NULL DEFAULT 0,
    duplicate_of_id TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_raw_predictions_date_source ON raw_predictions (date_key, source_id)`,
  `CREATE TABLE IF NOT EXISTS analyzed_predictions (
    id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    fixture_key TEXT NOT NULL,
    sport TEXT NOT NULL,
    competition TEXT NOT NULL,
    fixture TEXT NOT NULL,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    start_time TEXT NOT NULL DEFAULT '',
    market TEXT NOT NULL,
    our_selection TEXT NOT NULL,
    source_ids_json TEXT NOT NULL DEFAULT '[]',
    source_names_json TEXT NOT NULL DEFAULT '[]',
    source_attributions_json TEXT NOT NULL DEFAULT '[]',
    odds DOUBLE PRECISION,
    implied_probability DOUBLE PRECISION,
    estimated_probability DOUBLE PRECISION NOT NULL,
    expected_value DOUBLE PRECISION,
    value_classification TEXT NOT NULL,
    confidence TEXT NOT NULL,
    decision TEXT NOT NULL,
    decision_reason TEXT NOT NULL DEFAULT '',
    supporting_evidence_json TEXT NOT NULL DEFAULT '[]',
    risk_factors_json TEXT NOT NULL DEFAULT '[]',
    analytical_explanation TEXT NOT NULL DEFAULT '',
    main_risk_warning TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'PENDING',
    actual_score TEXT,
    settled_at TEXT,
    settlement_notes TEXT,
    model_version TEXT NOT NULL,
    created_at TEXT NOT NULL,
    source_agreement TEXT NOT NULL DEFAULT 'AGREE_ALL',
    methodology TEXT NOT NULL DEFAULT '',
    alternative_markets_json TEXT NOT NULL DEFAULT '[]',
    external_signals_json TEXT NOT NULL DEFAULT '[]',
    model_evaluation_json TEXT,
    revision INTEGER NOT NULL DEFAULT 1,
    is_latest_revision INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE INDEX IF NOT EXISTS idx_analyzed_date_latest ON analyzed_predictions (date_key, is_latest_revision, decision)`,
  `CREATE INDEX IF NOT EXISTS idx_analyzed_status_date ON analyzed_predictions (status, date_key)`,
  `CREATE TABLE IF NOT EXISTS result_logs (
    id BIGSERIAL PRIMARY KEY,
    prediction_id TEXT NOT NULL,
    date_key TEXT NOT NULL,
    fixture TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    provider TEXT NOT NULL,
    outcome_status TEXT NOT NULL,
    actual_score TEXT,
    notes TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS idx_result_logs_pred ON result_logs (prediction_id, checked_at DESC)`,
  `CREATE TABLE IF NOT EXISTS model_versions (
    version TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    calibration_notes TEXT NOT NULL DEFAULT '',
    parameters_json TEXT NOT NULL DEFAULT '{}'
  )`,
  `CREATE TABLE IF NOT EXISTS sportybet_request_logs (
    id BIGSERIAL PRIMARY KEY,
    date_key TEXT NOT NULL,
    operation TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    status TEXT NOT NULL,
    http_status INTEGER,
    biz_code INTEGER,
    message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sb_req_logs_created ON sportybet_request_logs (created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS sportybet_verifications (
    id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    prediction_id TEXT NOT NULL,
    fixture TEXT NOT NULL,
    sport TEXT NOT NULL,
    competition TEXT NOT NULL,
    start_time TEXT NOT NULL DEFAULT '',
    market TEXT NOT NULL,
    selection TEXT NOT NULL,
    source_odds DOUBLE PRECISION,
    sportybet_event_id TEXT,
    sportybet_home_team TEXT,
    sportybet_away_team TEXT,
    sportybet_start_time TEXT,
    sportybet_market_id TEXT,
    sportybet_market_desc TEXT,
    sportybet_specifier TEXT,
    sportybet_outcome_id TEXT,
    sportybet_outcome_desc TEXT,
    sportybet_odds DOUBLE PRECISION,
    odds_delta_percent DOUBLE PRECISION,
    match_confidence DOUBLE PRECISION,
    match_details TEXT,
    availability_status TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    verified_at TEXT NOT NULL,
    UNIQUE (date_key, prediction_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sb_verif_date_status ON sportybet_verifications (date_key, availability_status)`,
  `CREATE TABLE IF NOT EXISTS sportybet_slips (
    id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    display_date TEXT NOT NULL,
    category TEXT NOT NULL,
    category_label TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    is_active INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL,
    target_range_label TEXT NOT NULL DEFAULT '',
    combined_odds DOUBLE PRECISION NOT NULL DEFAULT 0,
    estimated_probability DOUBLE PRECISION NOT NULL DEFAULT 0,
    is_correlated INTEGER NOT NULL DEFAULT 0,
    correlation_notes TEXT NOT NULL DEFAULT '',
    risk_level TEXT NOT NULL DEFAULT 'MODERATE',
    risk_summary TEXT NOT NULL DEFAULT '',
    explanation TEXT NOT NULL DEFAULT '',
    closest_alternative INTEGER NOT NULL DEFAULT 0,
    selections_json TEXT NOT NULL DEFAULT '[]',
    booking_code TEXT,
    share_url TEXT,
    booking_code_status TEXT NOT NULL DEFAULT 'PENDING',
    booking_code_verified_at TEXT,
    booking_code_error TEXT,
    settlement_status TEXT NOT NULL DEFAULT 'PENDING',
    settled_at TEXT,
    last_verified_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    effective_settled_odds DOUBLE PRECISION,
    settled_leg_count INTEGER NOT NULL DEFAULT 0,
    pending_leg_count INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sb_slips_date_active ON sportybet_slips (date_key, is_active, category)`,
];

export const STAGE4_COMPLETE_UP_STATEMENTS: string[] = [
  // Idempotent column extensions on existing tables (preserving all rows)
  `ALTER TABLE analyzed_predictions ADD COLUMN IF NOT EXISTS model_evaluation_json TEXT`,
  `ALTER TABLE analyzed_predictions ADD COLUMN IF NOT EXISTS evidence_level TEXT`,
  `ALTER TABLE analyzed_predictions ADD COLUMN IF NOT EXISTS tier TEXT`,
  `ALTER TABLE analyzed_predictions ADD COLUMN IF NOT EXISTS claim_verification_json TEXT`,
  `ALTER TABLE analyzed_predictions ADD COLUMN IF NOT EXISTS p_cons DOUBLE PRECISION`,
  `ALTER TABLE analyzed_predictions ADD COLUMN IF NOT EXISTS ev_cons DOUBLE PRECISION`,
  `ALTER TABLE analyzed_predictions ADD COLUMN IF NOT EXISTS uncertainty_low DOUBLE PRECISION`,
  `ALTER TABLE analyzed_predictions ADD COLUMN IF NOT EXISTS uncertainty_high DOUBLE PRECISION`,
  `ALTER TABLE analyzed_predictions ADD COLUMN IF NOT EXISTS kickoff_utc TEXT`,
  `ALTER TABLE analyzed_predictions ADD COLUMN IF NOT EXISTS is_backfilled INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE analyzed_predictions ADD COLUMN IF NOT EXISTS backfill_batch_id TEXT`,
  `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS evidence_quality TEXT`,
  `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS p_cons DOUBLE PRECISION`,
  `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS ev_cons DOUBLE PRECISION`,
  `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS p_all_lose DOUBLE PRECISION`,
  `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS uncertainty_low DOUBLE PRECISION`,
  `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS uncertainty_high DOUBLE PRECISION`,
  `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS expires_at TEXT`,
  `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS last_refreshed_at TEXT`,
  `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS refresh_cadence_minutes INTEGER`,
  `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS drift_status TEXT`,
  `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS leg_set_hash TEXT`,
  `ALTER TABLE sportybet_slips ADD COLUMN IF NOT EXISTS effective_settled_odds DOUBLE PRECISION`,
  `ALTER TABLE sportybet_slips ADD COLUMN IF NOT EXISTS settled_leg_count INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE sportybet_slips ADD COLUMN IF NOT EXISTS pending_leg_count INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE model_validation_registry ADD COLUMN IF NOT EXISTS selection_side TEXT NOT NULL DEFAULT 'ALL'`,
  `ALTER TABLE model_validation_registry ADD COLUMN IF NOT EXISTS line_bucket TEXT NOT NULL DEFAULT 'ALL'`,
  `ALTER TABLE model_validation_registry ADD COLUMN IF NOT EXISTS de_vigged_baseline_brier DOUBLE PRECISION`,
  `ALTER TABLE model_validation_registry ADD COLUMN IF NOT EXISTS bootstrap_ci_low DOUBLE PRECISION`,
  `ALTER TABLE model_validation_registry ADD COLUMN IF NOT EXISTS bootstrap_ci_high DOUBLE PRECISION`,
  // Safety control plane tables
  `CREATE TABLE IF NOT EXISTS safety_controls (
    id TEXT PRIMARY KEY,
    kill_switch_active INTEGER NOT NULL DEFAULT 0,
    kill_switch_reason TEXT NOT NULL DEFAULT '',
    auto_desk_enabled INTEGER NOT NULL DEFAULT 1,
    auto_booking_codes_enabled INTEGER NOT NULL DEFAULT 1,
    public_tickets_enabled INTEGER NOT NULL DEFAULT 1,
    refresh_enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS circuit_breakers (
    name TEXT PRIMARY KEY,
    state TEXT NOT NULL DEFAULT 'CLOSED',
    failure_count INTEGER NOT NULL DEFAULT 0,
    failure_threshold INTEGER NOT NULL DEFAULT 4,
    opened_at TEXT,
    cooldown_until TEXT,
    last_error TEXT,
    auto_paused INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS safety_audit_logs (
    id BIGSERIAL PRIMARY KEY,
    event_type TEXT NOT NULL,
    actor TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_safety_audit_created ON safety_audit_logs (created_at DESC)`,
  // SportyBet capability probe history & custom tickets & settlement verification tables
  `CREATE TABLE IF NOT EXISTS sportybet_capability_probes (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    http_status INTEGER,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    schema_valid INTEGER NOT NULL DEFAULT 0,
    fixture_snapshot_json TEXT NOT NULL DEFAULT '{}',
    error_message TEXT,
    checked_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sb_probes_checked ON sportybet_capability_probes (checked_at DESC)`,
  `CREATE TABLE IF NOT EXISTS custom_tickets (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL,
    parent_ticket_id TEXT NOT NULL,
    date_key TEXT NOT NULL,
    risk_profile TEXT NOT NULL,
    target_tier TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    removed_leg_ids_json TEXT NOT NULL DEFAULT '[]',
    legs_json TEXT NOT NULL DEFAULT '[]',
    metrics_json TEXT NOT NULL DEFAULT '{}',
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_custom_tickets_token ON custom_tickets (token_hash, status, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS settlement_corrections (
    id TEXT PRIMARY KEY,
    prediction_id TEXT NOT NULL,
    ticket_id TEXT,
    previous_status TEXT NOT NULL,
    new_status TEXT NOT NULL,
    previous_score TEXT,
    new_score TEXT,
    reason TEXT NOT NULL,
    actor TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_settlement_corr_pred ON settlement_corrections (prediction_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS result_retry_queue (
    id TEXT PRIMARY KEY,
    prediction_id TEXT NOT NULL,
    date_key TEXT NOT NULL,
    fixture TEXT NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    next_retry_at TEXT NOT NULL,
    last_error TEXT,
    conflict_details_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'PENDING',
    updated_at TEXT NOT NULL,
    UNIQUE (prediction_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_result_retry_next ON result_retry_queue (status, next_retry_at)`,
  `CREATE TABLE IF NOT EXISTS daily_immutable_reports (
    date_key TEXT PRIMARY KEY,
    report_hash TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    finalized_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS backfill_audit_log (
    id BIGSERIAL PRIMARY KEY,
    batch_id TEXT NOT NULL,
    prediction_id TEXT NOT NULL,
    date_key TEXT NOT NULL,
    sport TEXT NOT NULL DEFAULT '',
    action_type TEXT NOT NULL,
    prev_status TEXT,
    prev_actual_score TEXT,
    prev_settled_at TEXT,
    prev_settlement_notes TEXT,
    new_status TEXT NOT NULL,
    new_actual_score TEXT,
    provider TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    reverted_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_backfill_audit_batch ON backfill_audit_log (batch_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_backfill_audit_pred ON backfill_audit_log (prediction_id)`,
  // Enforce append-only semantics on safety_audit_logs at the DB level
  `CREATE OR REPLACE FUNCTION prevent_safety_audit_mutation()
   RETURNS trigger AS $$
   BEGIN
     RAISE EXCEPTION 'safety_audit_logs is append-only; % is prohibited', TG_OP;
   END;
   $$ LANGUAGE plpgsql`,
  `DROP TRIGGER IF EXISTS trg_safety_audit_no_update ON safety_audit_logs`,
  `CREATE TRIGGER trg_safety_audit_no_update
   BEFORE UPDATE OR DELETE ON safety_audit_logs
   FOR EACH ROW EXECUTE FUNCTION prevent_safety_audit_mutation()`,
];

export const STAGE4_COMPLETE_ROLLBACK_STATEMENTS: string[] = [
  `DROP TRIGGER IF EXISTS trg_safety_audit_no_update ON safety_audit_logs`,
  `DROP FUNCTION IF EXISTS prevent_safety_audit_mutation()`,
  `DROP TABLE IF EXISTS backfill_audit_log`,
  `DROP TABLE IF EXISTS daily_immutable_reports`,
  `DROP TABLE IF EXISTS result_retry_queue`,
  `DROP TABLE IF EXISTS settlement_corrections`,
  `DROP TABLE IF EXISTS custom_tickets`,
  `DROP TABLE IF EXISTS sportybet_capability_probes`,
  `DROP TABLE IF EXISTS safety_audit_logs`,
  `DROP TABLE IF EXISTS circuit_breakers`,
  `DROP TABLE IF EXISTS safety_controls`,
  `DELETE FROM schema_migrations WHERE version = '${STAGE4_COMPLETE_MIGRATION_VERSION}'`,
];

export function buildRlsHardeningStatements(tables: readonly string[] = ALL_PUBLIC_TABLES): string[] {
  const stmts: string[] = [];
  for (const table of tables) {
    stmts.push(`ALTER TABLE IF EXISTS public.${table} ENABLE ROW LEVEL SECURITY`);
    stmts.push(`DROP POLICY IF EXISTS deny_anon_all_${table} ON public.${table}`);
    // Explicit restrictive deny for Supabase anon/authenticated roles; postgres/service_role bypasses RLS.
    stmts.push(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) THEN
        EXECUTE 'CREATE POLICY deny_anon_all_${table} ON public.${table} AS RESTRICTIVE FOR ALL TO anon, authenticated USING (false) WITH CHECK (false)';
      END IF;
    END $$`);
  }
  return stmts;
}

/**
 * Step 1 of fresh PostgreSQL boot: creates core baseline tables only,
 * with zero ALTER TABLE references to Stage 3/4 tables that do not exist yet.
 */
export async function ensureBaselineCoreSchema(): Promise<void> {
  if (!isPostgresConfigured()) return;
  for (const stmt of BASELINE_UP_STATEMENTS) {
    await db.exec(stmt);
  }
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO schema_migrations (version, description, applied_at)
       VALUES (?, ?, ?) ON CONFLICT (version) DO NOTHING`
    )
    .run(
      BASELINE_MIGRATION_VERSION,
      'Complete baseline PostgreSQL schema covering all core predictions, logs, verifications, and slips tables.',
      now
    );
}

export async function ensureStage4CompleteUpgrade(): Promise<void> {
  if (!isPostgresConfigured()) return;

  await ensureBaselineCoreSchema();
  const now = new Date().toISOString();

  for (const stmt of STAGE4_COMPLETE_UP_STATEMENTS) {
    await db.exec(stmt);
  }
  await db
    .prepare(
      `INSERT INTO schema_migrations (version, description, applied_at)
       VALUES (?, ?, ?) ON CONFLICT (version) DO NOTHING`
    )
    .run(
      STAGE4_COMPLETE_MIGRATION_VERSION,
      'Stage 4 Complete upgrade: safety controls, circuit breakers, append-only audit log, SportyBet capability probes, custom tickets, settlement corrections, and RLS.',
      now
    );

  // Seed default safety control row if missing (auto_booking_codes_enabled = 1)
  await db
    .prepare(
      `INSERT INTO safety_controls (
        id, kill_switch_active, kill_switch_reason,
        auto_desk_enabled, auto_booking_codes_enabled, public_tickets_enabled, refresh_enabled, updated_at
      ) VALUES ('global', 0, '', 1, 1, 1, 1, ?)
      ON CONFLICT (id) DO NOTHING`
    )
    .run(now);

  // Legacy one-time guard (preserved for compatibility with already-applied DBs)
  const autoMintMigVersion = '20261219_enable_auto_booking_codes_default';
  const existingAutoMintMig = await db
    .prepare(`SELECT version FROM schema_migrations WHERE version = ?`)
    .get(autoMintMigVersion);
  if (!existingAutoMintMig) {
    await db
      .prepare(
        `UPDATE safety_controls
         SET auto_booking_codes_enabled = 1, updated_at = ?
         WHERE id = 'global'
           AND auto_booking_codes_enabled = 0
           AND kill_switch_active = 0
           AND NOT EXISTS (
             SELECT 1 FROM safety_audit_logs
             WHERE event_type IN ('FLAG_UPDATED', 'CIRCUIT_BREAKER_OPENED', 'KILL_SWITCH_ENABLED')
           )`
      )
      .run(now);
    await db
      .prepare(
        `INSERT INTO schema_migrations (version, description, applied_at)
         VALUES (?, ?, ?) ON CONFLICT (version) DO NOTHING`
      )
      .run(
        autoMintMigVersion,
        'Enable auto_booking_codes_enabled default once when never explicitly paused or tripped.',
        now
      );
  }

  // Dedicated versioned migration: turn auto_booking_codes_enabled ON for existing 'global' row
  // once (respecting active kill switch). Subsequent manual admin pauses are never overwritten.
  const existingRowMig = await db
    .prepare(`SELECT version FROM schema_migrations WHERE version = ?`)
    .get(AUTO_BOOKING_CODES_MIGRATION_VERSION);
  if (!existingRowMig) {
    await db
      .prepare(
        `UPDATE safety_controls
         SET auto_booking_codes_enabled = 1, updated_at = ?
         WHERE id = 'global'
           AND auto_booking_codes_enabled = 0
           AND kill_switch_active = 0`
      )
      .run(now);
    await db
      .prepare(
        `INSERT INTO schema_migrations (version, description, applied_at)
         VALUES (?, ?, ?) ON CONFLICT (version) DO NOTHING`
      )
      .run(
        AUTO_BOOKING_CODES_MIGRATION_VERSION,
        'Set auto_booking_codes_enabled = 1 for the existing global safety_controls row when kill switch is inactive.',
        now
      );
  }

  // Enable RLS across all application tables
  for (const stmt of buildRlsHardeningStatements()) {
    await db.exec(stmt);
  }
}

export async function getMigrationCatalog() {
  return [
    {
      version: BASELINE_MIGRATION_VERSION,
      description: 'Baseline core schema',
      upStatements: BASELINE_UP_STATEMENTS,
      downStatements: [] as string[],
    },
    {
      version: STAGE3_MIGRATION_VERSION,
      description: 'Stage 3 collection schema',
      upStatements: STAGE3_UP_STATEMENTS,
      downStatements: [] as string[],
    },
    {
      version: STAGE4_MIGRATION_VERSION,
      description: 'Stage 4 bet builder schema',
      upStatements: STAGE4_UP_STATEMENTS,
      downStatements: [] as string[],
    },
    {
      version: STAGE4_COMPLETE_MIGRATION_VERSION,
      description: 'Stage 4 complete upgrade, safety control plane & RLS',
      upStatements: STAGE4_COMPLETE_UP_STATEMENTS,
      downStatements: STAGE4_COMPLETE_ROLLBACK_STATEMENTS,
    },
    {
      version: AUTO_BOOKING_CODES_MIGRATION_VERSION,
      description: 'Enable auto_booking_codes_enabled ON for existing global safety_controls row',
      upStatements: [
        `UPDATE safety_controls SET auto_booking_codes_enabled = 1 WHERE id = 'global' AND auto_booking_codes_enabled = 0 AND kill_switch_active = 0`,
      ],
      downStatements: [
        `UPDATE safety_controls SET auto_booking_codes_enabled = 0 WHERE id = 'global'`,
      ],
    },
    {
      version: BACKFILL_AUDIT_MIGRATION_VERSION,
      description: 'Tag backfilled analyzed_predictions rows and track reversible backfill_audit_log batches',
      upStatements: [
        `ALTER TABLE analyzed_predictions ADD COLUMN IF NOT EXISTS is_backfilled INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE analyzed_predictions ADD COLUMN IF NOT EXISTS backfill_batch_id TEXT`,
        `CREATE TABLE IF NOT EXISTS backfill_audit_log (id BIGSERIAL PRIMARY KEY, batch_id TEXT NOT NULL, prediction_id TEXT NOT NULL, date_key TEXT NOT NULL, sport TEXT NOT NULL DEFAULT '', action_type TEXT NOT NULL, prev_status TEXT, prev_actual_score TEXT, prev_settled_at TEXT, prev_settlement_notes TEXT, new_status TEXT NOT NULL, new_actual_score TEXT, provider TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, reverted_at TEXT)`,
      ],
      downStatements: [
        `DROP TABLE IF EXISTS backfill_audit_log`,
        `ALTER TABLE analyzed_predictions DROP COLUMN IF EXISTS backfill_batch_id`,
        `ALTER TABLE analyzed_predictions DROP COLUMN IF EXISTS is_backfilled`,
      ],
    },
  ];
}
