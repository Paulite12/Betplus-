import crypto from 'node:crypto';
import { MARKET_REGISTRY } from '../engine/marketRegistry';
import { getAllValidationEvidenceRows } from '../engine/validationRegistry';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import { isPostgresConfigured, postgresDb as db } from '../postgresDb';

export const STAGE4_MIGRATION_VERSION = '20261217_stage4_bet_builder_v1';
export const ACTIVE_POLICY_VERSION = 'policy-v4.0.0';

export const ACTIVE_POLICY_RULES = {
  version: ACTIVE_POLICY_VERSION,
  modelVersion: ACTIVE_MODEL_VERSION,
  oddsSnapshotTtlMs: 20 * 60 * 1000,
  minEvCons: 0.0,
  minProbConsFloor: 0.56,
  veryStrongProbFloor: 0.78,
  strongProbFloor: 0.66,
  moderateProbFloor: 0.56,
  minDataQualityForPublished: 0.55,
  maxAllowedBookmakerDivergence: 0.22,
  allowNegativeEvTolerance: false,
  allowWeakLegPadding: false,
  requireSameEventJointMatrix: true,
  correlationHaircuts: {
    sameCompetitionPerExtraLeg: 0.96,
    sameSportClusterBeyondTwo: 0.98,
    minJointFactor: 0.75,
  },
};

export const STAGE4_UP_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS market_registry (
    id TEXT PRIMARY KEY,
    sport TEXT NOT NULL,
    canonical_market_family TEXT NOT NULL,
    default_line_type TEXT NOT NULL,
    settlement_rule_id TEXT NOT NULL,
    settlement_confirmed INTEGER NOT NULL DEFAULT 0,
    sportybet_mapping_available INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_market_registry_sport ON market_registry (sport, canonical_market_family)`,
  `CREATE TABLE IF NOT EXISTS model_validation_registry (
    id TEXT PRIMARY KEY,
    sport TEXT NOT NULL,
    competition_group TEXT NOT NULL,
    market_family TEXT NOT NULL,
    model_version TEXT NOT NULL,
    status TEXT NOT NULL,
    sample_size INTEGER NOT NULL DEFAULT 0,
    brier_score DOUBLE PRECISION,
    log_loss DOUBLE PRECISION,
    calibration_ece DOUBLE PRECISION,
    skill_vs_baseline DOUBLE PRECISION,
    settlement_confirmed INTEGER NOT NULL DEFAULT 0,
    evidence_json TEXT NOT NULL DEFAULT '{}',
    missing_evidence_summary TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    UNIQUE (sport, competition_group, market_family, model_version)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_model_val_reg_lookup ON model_validation_registry (sport, market_family, model_version, status)`,
  `CREATE TABLE IF NOT EXISTS policy_versions (
    version TEXT PRIMARY KEY,
    rules_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS odds_snapshots (
    id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    prediction_id TEXT NOT NULL,
    sportybet_event_id TEXT NOT NULL,
    sportybet_market_id TEXT NOT NULL,
    sportybet_specifier TEXT NOT NULL DEFAULT '',
    sportybet_outcome_id TEXT NOT NULL,
    sportybet_market_desc TEXT NOT NULL,
    sportybet_outcome_desc TEXT NOT NULL,
    sportybet_odds DOUBLE PRECISION NOT NULL,
    source_odds DOUBLE PRECISION,
    availability_status TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}'
  )`,
  `CREATE INDEX IF NOT EXISTS idx_odds_snapshots_pred_fetched ON odds_snapshots (prediction_id, fetched_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_odds_snapshots_date ON odds_snapshots (date_key, fetched_at DESC)`,
  `CREATE TABLE IF NOT EXISTS candidate_evaluations (
    id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    prediction_id TEXT NOT NULL,
    prediction_revision INTEGER NOT NULL DEFAULT 1,
    sport TEXT NOT NULL,
    competition TEXT NOT NULL,
    fixture TEXT NOT NULL DEFAULT '',
    market_family TEXT NOT NULL,
    line_type TEXT NOT NULL,
    selection TEXT NOT NULL,
    p_raw DOUBLE PRECISION,
    p_cons DOUBLE PRECISION,
    p_prior DOUBLE PRECISION,
    shrinkage_weight DOUBLE PRECISION,
    data_quality_score DOUBLE PRECISION NOT NULL DEFAULT 0,
    model_reliability DOUBLE PRECISION NOT NULL DEFAULT 0,
    ev_raw DOUBLE PRECISION,
    ev_cons DOUBLE PRECISION,
    validation_status TEXT NOT NULL,
    disposition TEXT NOT NULL,
    reason_codes_json TEXT NOT NULL DEFAULT '[]',
    explanation TEXT NOT NULL DEFAULT '',
    policy_version TEXT NOT NULL,
    odds_snapshot_id TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (date_key, prediction_id, prediction_revision, policy_version)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_cand_eval_date_disp ON candidate_evaluations (date_key, disposition)`,
  `CREATE TABLE IF NOT EXISTS bound_selection_approvals (
    date_key TEXT NOT NULL,
    prediction_id TEXT NOT NULL,
    prediction_revision INTEGER NOT NULL DEFAULT 1,
    odds_snapshot_id TEXT,
    policy_version TEXT NOT NULL,
    approval_status TEXT NOT NULL,
    note TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (date_key, prediction_id)
  )`,
  `CREATE TABLE IF NOT EXISTS betpulse_tickets (
    id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    risk_profile TEXT NOT NULL,
    target_tier TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    is_active INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL,
    combined_odds DOUBLE PRECISION NOT NULL DEFAULT 0,
    p_naive DOUBLE PRECISION NOT NULL DEFAULT 0,
    p_joint DOUBLE PRECISION NOT NULL DEFAULT 0,
    correlation_haircut DOUBLE PRECISION NOT NULL DEFAULT 1,
    expected_value DOUBLE PRECISION NOT NULL DEFAULT 0,
    shortfall_reason TEXT,
    explanation TEXT NOT NULL DEFAULT '',
    policy_version TEXT NOT NULL,
    model_version TEXT NOT NULL,
    booking_code TEXT,
    share_url TEXT,
    booking_code_status TEXT NOT NULL DEFAULT 'PENDING',
    booking_code_verified_at TEXT,
    booking_code_error TEXT,
    settlement_status TEXT NOT NULL DEFAULT 'PENDING',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_betpulse_tickets_date_active ON betpulse_tickets (date_key, is_active, risk_profile, target_tier)`,
  `CREATE TABLE IF NOT EXISTS betpulse_ticket_legs (
    id TEXT PRIMARY KEY,
    ticket_id TEXT NOT NULL,
    leg_order INTEGER NOT NULL DEFAULT 1,
    prediction_id TEXT NOT NULL,
    prediction_revision INTEGER NOT NULL DEFAULT 1,
    sport TEXT NOT NULL,
    competition TEXT NOT NULL,
    fixture TEXT NOT NULL,
    start_time TEXT NOT NULL,
    market TEXT NOT NULL,
    selection TEXT NOT NULL,
    p_raw DOUBLE PRECISION NOT NULL,
    p_cons DOUBLE PRECISION NOT NULL,
    odds DOUBLE PRECISION NOT NULL,
    odds_snapshot_id TEXT NOT NULL DEFAULT '',
    sportybet_event_id TEXT NOT NULL,
    sportybet_market_id TEXT NOT NULL,
    sportybet_specifier TEXT NOT NULL DEFAULT '',
    sportybet_outcome_id TEXT NOT NULL,
    correlation_group TEXT NOT NULL DEFAULT '',
    leg_explanation TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS idx_betpulse_legs_ticket ON betpulse_ticket_legs (ticket_id, leg_order)`,
  `CREATE TABLE IF NOT EXISTS betpulse_rejected_alternatives (
    id TEXT PRIMARY KEY,
    ticket_id TEXT NOT NULL,
    prediction_id TEXT NOT NULL,
    fixture TEXT NOT NULL,
    sport TEXT NOT NULL,
    market TEXT NOT NULL,
    selection TEXT NOT NULL,
    disposition TEXT NOT NULL,
    reason_codes_json TEXT NOT NULL DEFAULT '[]',
    reason_text TEXT NOT NULL DEFAULT '',
    score_delta DOUBLE PRECISION
  )`,
  `CREATE INDEX IF NOT EXISTS idx_betpulse_rej_ticket ON betpulse_rejected_alternatives (ticket_id)`,
  `CREATE TABLE IF NOT EXISTS ticket_approvals (
    ticket_id TEXT PRIMARY KEY,
    approval_status TEXT NOT NULL,
    policy_version TEXT NOT NULL,
    snapshot_bundle_hash TEXT NOT NULL,
    note TEXT,
    updated_at TEXT NOT NULL
  )`,
];

export const STAGE4_ROLLBACK_STATEMENTS: string[] = [
  `DROP TABLE IF EXISTS ticket_approvals`,
  `DROP TABLE IF EXISTS betpulse_rejected_alternatives`,
  `DROP TABLE IF EXISTS betpulse_ticket_legs`,
  `DROP TABLE IF EXISTS betpulse_tickets`,
  `DROP TABLE IF EXISTS bound_selection_approvals`,
  `DROP TABLE IF EXISTS candidate_evaluations`,
  `DROP TABLE IF EXISTS odds_snapshots`,
  `DROP TABLE IF EXISTS policy_versions`,
  `DROP TABLE IF EXISTS model_validation_registry`,
  `DROP TABLE IF EXISTS market_registry`,
  `DELETE FROM schema_migrations WHERE version = '${STAGE4_MIGRATION_VERSION}'`,
];

function mapLegacyCategoryToRiskAndTier(category: string): {
  riskProfile: 'LOW_RISK' | 'MODERATE_RISK' | 'CALCULATED_RISK';
  targetTier: 'TWO_ODDS' | 'THREE_TO_SEVEN_ODDS' | 'TEN_ODDS' | 'MAX_REASONABLE';
} {
  if (category === 'TWO_ODDS') return { riskProfile: 'LOW_RISK', targetTier: 'TWO_ODDS' };
  if (category === 'THREE_TO_SEVEN_ODDS') return { riskProfile: 'MODERATE_RISK', targetTier: 'THREE_TO_SEVEN_ODDS' };
  if (category === 'TEN_ODDS') return { riskProfile: 'CALCULATED_RISK', targetTier: 'TEN_ODDS' };
  if (category === 'MAXIMUM_ODDS') return { riskProfile: 'CALCULATED_RISK', targetTier: 'MAX_REASONABLE' };
  return { riskProfile: 'LOW_RISK', targetTier: 'TWO_ODDS' };
}

let stage4MigrationPromise: Promise<void> | null = null;

export async function ensureStage4SchemaAndMigrate(): Promise<void> {
  if (!isPostgresConfigured()) return;
  if (stage4MigrationPromise) return stage4MigrationPromise;

  stage4MigrationPromise = (async () => {
    for (const stmt of STAGE4_UP_STATEMENTS) {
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
        STAGE4_MIGRATION_VERSION,
        'Stage 4 multi-sport ticket engine, market/model validation registries, snapshot caching, candidate evaluations, and bound approvals.',
        now
      );

    await db
      .prepare(
        `INSERT INTO policy_versions (version, rules_json, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT (version) DO NOTHING`
      )
      .run(ACTIVE_POLICY_VERSION, JSON.stringify(ACTIVE_POLICY_RULES), now);

    // Sync canonical market registry rows
    const upsertMkt = db.prepare(
      `INSERT INTO market_registry (
        id, sport, canonical_market_family, default_line_type, settlement_rule_id,
        settlement_confirmed, sportybet_mapping_available, notes, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET
        sport = excluded.sport,
        canonical_market_family = excluded.canonical_market_family,
        default_line_type = excluded.default_line_type,
        settlement_rule_id = excluded.settlement_rule_id,
        settlement_confirmed = excluded.settlement_confirmed,
        sportybet_mapping_available = excluded.sportybet_mapping_available,
        notes = excluded.notes,
        updated_at = excluded.updated_at`
    );
    for (const entry of MARKET_REGISTRY) {
      await upsertMkt.run(
        entry.id,
        entry.sport,
        entry.canonicalMarketFamily,
        entry.defaultLineType,
        entry.settlementRuleId,
        entry.baseSettlementConfirmed ? 1 : 0,
        entry.sportybetMappingAvailable ? 1 : 0,
        entry.notes,
        now
      );
    }

    // Sync empirical model validation registry rows from server/data/backtestEvidence.json
    const evidenceRows = getAllValidationEvidenceRows();
    const upsertVal = db.prepare(
      `INSERT INTO model_validation_registry (
        id, sport, competition_group, market_family, model_version, status,
        sample_size, brier_score, log_loss, calibration_ece, skill_vs_baseline,
        settlement_confirmed, evidence_json, missing_evidence_summary, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (sport, competition_group, market_family, model_version) DO UPDATE SET
        status = excluded.status,
        sample_size = excluded.sample_size,
        brier_score = excluded.brier_score,
        log_loss = excluded.log_loss,
        calibration_ece = excluded.calibration_ece,
        skill_vs_baseline = excluded.skill_vs_baseline,
        settlement_confirmed = excluded.settlement_confirmed,
        evidence_json = excluded.evidence_json,
        missing_evidence_summary = excluded.missing_evidence_summary,
        updated_at = excluded.updated_at`
    );
    for (const row of evidenceRows) {
      const id = crypto
        .createHash('sha1')
        .update(`${row.sport}|${row.competitionGroup}|${row.marketFamily}|${row.modelVersion}`)
        .digest('hex')
        .slice(0, 16);
      await upsertVal.run(
        id,
        row.sport,
        row.competitionGroup,
        row.marketFamily,
        row.modelVersion,
        row.validationStatus,
        row.sampleSize,
        row.brierScore,
        row.logLoss,
        row.ece,
        row.skillVsBaseline,
        row.settlementConfirmed ? 1 : 0,
        JSON.stringify(row),
        row.missingEvidenceSummary,
        now
      );
    }

    // Lossless migration of legacy sportybet_approvals -> bound_selection_approvals (preserving legacy rows untouched)
    const legacyApprovals = (await db
      .prepare(`SELECT date_key, prediction_id, approval_status, note, updated_at FROM sportybet_approvals`)
      .all()
      .catch(() => [])) as Array<Record<string, unknown>>;

    if (legacyApprovals.length > 0) {
      const predRevRows = (await db
        .prepare(`SELECT id, revision FROM analyzed_predictions`)
        .all()
        .catch(() => [])) as Array<{ id: string; revision: number }>;
      const revMap = new Map(predRevRows.map((r) => [r.id, Number(r.revision ?? 1)]));

      const insBound = db.prepare(
        `INSERT INTO bound_selection_approvals (
          date_key, prediction_id, prediction_revision, odds_snapshot_id, policy_version,
          approval_status, note, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (date_key, prediction_id) DO NOTHING`
      );
      for (const la of legacyApprovals) {
        const pid = String(la.prediction_id);
        await insBound.run(
          String(la.date_key),
          pid,
          revMap.get(pid) ?? 1,
          null,
          'legacy-pre-stage4',
          String(la.approval_status),
          la.note ? String(la.note) : 'Migrated losslessly from legacy sportybet_approvals',
          String(la.updated_at ?? now)
        );
      }
    }

    // Lossless migration of legacy sportybet_slips -> betpulse_tickets + betpulse_ticket_legs
    const legacySlips = (await db
      .prepare(`SELECT * FROM sportybet_slips`)
      .all()
      .catch(() => [])) as Array<Record<string, unknown>>;

    if (legacySlips.length > 0) {
      const insTicket = db.prepare(
        `INSERT INTO betpulse_tickets (
          id, date_key, risk_profile, target_tier, version, is_active, status,
          combined_odds, p_naive, p_joint, correlation_haircut, expected_value,
          shortfall_reason, explanation, policy_version, model_version, booking_code,
          share_url, booking_code_status, booking_code_verified_at, booking_code_error,
          settlement_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO NOTHING`
      );
      const insLeg = db.prepare(
        `INSERT INTO betpulse_ticket_legs (
          id, ticket_id, leg_order, prediction_id, prediction_revision,
          sport, competition, fixture, start_time, market, selection,
          p_raw, p_cons, odds, odds_snapshot_id, sportybet_event_id,
          sportybet_market_id, sportybet_specifier, sportybet_outcome_id,
          correlation_group, leg_explanation
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO NOTHING`
      );

      for (const s of legacySlips) {
        const ticketId = `legacy_${String(s.id)}`;
        const category = String(s.category ?? 'BEST_SELECTIONS');
        const { riskProfile, targetTier } = mapLegacyCategoryToRiskAndTier(category);
        let selections: Array<Record<string, unknown>> = [];
        try {
          selections = JSON.parse(String(s.selections_json || '[]')) as Array<Record<string, unknown>>;
        } catch {
          selections = [];
        }
        const combinedOdds = Number(s.combined_odds ?? 0);
        const estProb = Number(s.estimated_probability ?? 0);
        const evApprox = combinedOdds > 0 ? Number((estProb * combinedOdds - 1).toFixed(4)) : 0;

        await insTicket.run(
          ticketId,
          String(s.date_key),
          riskProfile,
          targetTier,
          Number(s.version ?? 1),
          0, // Keep legacy migrated tickets archived so they never overwrite active Stage 4 slots
          String(s.status ?? 'READY'),
          combinedOdds,
          estProb,
          estProb,
          1.0,
          evApprox,
          null,
          `Migrated legacy ${category} ticket: ${String(s.explanation ?? '')}`,
          'legacy-pre-stage4',
          ACTIVE_MODEL_VERSION,
          s.booking_code ? String(s.booking_code) : null,
          s.share_url ? String(s.share_url) : null,
          String(s.booking_code_status ?? 'PENDING'),
          s.booking_code_verified_at ? String(s.booking_code_verified_at) : null,
          s.booking_code_error ? String(s.booking_code_error) : null,
          String(s.settlement_status ?? 'PENDING'),
          String(s.created_at ?? now),
          String(s.last_verified_at ?? now)
        );

        for (let idx = 0; idx < selections.length; idx++) {
          const sel = selections[idx];
          const legId = crypto
            .createHash('sha1')
            .update(`${ticketId}|${idx}|${String(sel.predictionId ?? idx)}`)
            .digest('hex')
            .slice(0, 16);
          const legProb = Number(sel.estimatedProbability ?? 0.5);
          await insLeg.run(
            legId,
            ticketId,
            idx + 1,
            String(sel.predictionId ?? ''),
            1,
            String(sel.sport ?? 'Unknown'),
            String(sel.competition ?? 'Unknown'),
            String(sel.fixture ?? 'Unknown'),
            String(sel.startTime ?? ''),
            String(sel.market ?? ''),
            String(sel.ourSelection ?? ''),
            legProb,
            legProb,
            Number(sel.sportybetOdds ?? sel.sourceOdds ?? 1.0),
            '',
            String(sel.sportybetEventId ?? ''),
            String(sel.sportybetMarketId ?? ''),
            String(sel.sportybetSpecifier ?? ''),
            String(sel.sportybetOutcomeId ?? ''),
            `${String(sel.sport ?? '')}::${String(sel.competition ?? '')}`,
            String(sel.reasonForSelection ?? '')
          );
        }
      }
    }
  })().catch((err) => {
    stage4MigrationPromise = null;
    throw err;
  });

  return stage4MigrationPromise;
}

export async function rollbackStage4Migration(): Promise<void> {
  if (!isPostgresConfigured()) return;
  for (const stmt of STAGE4_ROLLBACK_STATEMENTS) {
    await db.exec(stmt);
  }
  stage4MigrationPromise = null;
}
