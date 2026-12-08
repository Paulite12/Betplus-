import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AnalyzedPrediction,
  BookingCodeStatus,
  DailyReport,
  ModelVersionInfo,
  PerformanceBreakdownRow,
  PerformanceSummary,
  PredictionStatus,
  RawPrediction,
  ResultVerificationLog,
  ScanLogEntry,
  SlipCategory,
  SourceCoverageReport,
  SportyBetAvailabilityStatus,
  SportyBetCategoryPerformanceRow,
  SportyBetHistoryResponse,
  SportyBetRequestLog,
  SportyBetSlip,
  SportyBetSlipSelection,
  SportyBetVerificationRecord,
} from '../src/types/prediction';
import {
  formatLagosDisplayDate,
  getLagosDateKey,
  getLagosTimeMinutes,
  isFixtureAlreadyStarted,
  normalizeConfidenceTier,
} from './logic/marketMath';
import { SPORTYBET_CATEGORY_META, settleSlipFromPredictions } from './sportybet/slipBuilder';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'predictions.db');
const db = new DatabaseSync(DB_PATH);

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  try {
    if (typeof raw !== 'string' || !raw.trim()) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

db.exec(`
  PRAGMA journal_mode = DELETE;
  PRAGMA synchronous = FULL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS daily_reports (
    date_key TEXT PRIMARY KEY,
    display_date TEXT NOT NULL,
    published_at TEXT NOT NULL,
    status TEXT NOT NULL,
    model_version TEXT NOT NULL,
    total_websites_scanned INTEGER NOT NULL,
    total_sections_discovered INTEGER NOT NULL,
    total_sections_scanned INTEGER NOT NULL,
    total_raw_collected INTEGER NOT NULL,
    total_unique_fixtures INTEGER NOT NULL,
    total_published INTEGER NOT NULL,
    total_risky INTEGER NOT NULL DEFAULT 0,
    total_rejected INTEGER NOT NULL,
    sports_covered_json TEXT NOT NULL,
    coverage_reports_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS raw_predictions (
    id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_name TEXT NOT NULL,
    section_url TEXT NOT NULL,
    section_name TEXT NOT NULL,
    sport TEXT NOT NULL,
    competition TEXT NOT NULL,
    fixture TEXT NOT NULL,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    start_time TEXT NOT NULL,
    market TEXT NOT NULL,
    selection TEXT NOT NULL,
    odds REAL,
    source_confidence TEXT,
    source_win_prob REAL,
    extra_context_json TEXT NOT NULL,
    collected_at TEXT NOT NULL,
    is_duplicate INTEGER NOT NULL DEFAULT 0,
    duplicate_of_id TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_raw_date ON raw_predictions(date_key);

  CREATE TABLE IF NOT EXISTS analyzed_predictions (
    id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    fixture_key TEXT NOT NULL,
    sport TEXT NOT NULL,
    competition TEXT NOT NULL,
    fixture TEXT NOT NULL,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    start_time TEXT NOT NULL,
    market TEXT NOT NULL,
    our_selection TEXT NOT NULL,
    source_ids_json TEXT NOT NULL,
    source_names_json TEXT NOT NULL,
    source_attributions_json TEXT NOT NULL,
    odds REAL,
    implied_probability REAL,
    estimated_probability REAL NOT NULL,
    expected_value REAL,
    value_classification TEXT NOT NULL,
    confidence TEXT NOT NULL,
    decision TEXT NOT NULL,
    decision_reason TEXT NOT NULL,
    supporting_evidence_json TEXT NOT NULL,
    risk_factors_json TEXT NOT NULL,
    analytical_explanation TEXT NOT NULL,
    main_risk_warning TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    actual_score TEXT,
    settled_at TEXT,
    settlement_notes TEXT,
    model_version TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    is_latest_revision INTEGER NOT NULL DEFAULT 1,
    UNIQUE(date_key, fixture_key, market, our_selection, revision)
  );
  CREATE INDEX IF NOT EXISTS idx_analyzed_date ON analyzed_predictions(date_key);
  CREATE INDEX IF NOT EXISTS idx_analyzed_status ON analyzed_predictions(status);

  CREATE TABLE IF NOT EXISTS scan_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    date_key TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    summary TEXT NOT NULL,
    details_json TEXT NOT NULL,
    error_message TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_scan_logs_started ON scan_logs(started_at DESC);

  CREATE TABLE IF NOT EXISTS result_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    prediction_id TEXT NOT NULL,
    date_key TEXT NOT NULL,
    fixture TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    provider TEXT NOT NULL,
    outcome_status TEXT NOT NULL,
    actual_score TEXT,
    notes TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_result_logs_checked ON result_logs(checked_at DESC);

  CREATE TABLE IF NOT EXISTS model_versions (
    version TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    description TEXT NOT NULL,
    calibration_notes TEXT NOT NULL,
    parameters_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS source_fingerprints (
    source_id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sportybet_verifications (
    id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    prediction_id TEXT NOT NULL,
    fixture TEXT NOT NULL,
    sport TEXT NOT NULL,
    competition TEXT NOT NULL,
    start_time TEXT NOT NULL,
    market TEXT NOT NULL,
    selection TEXT NOT NULL,
    source_odds REAL,
    sportybet_event_id TEXT,
    sportybet_home_team TEXT,
    sportybet_away_team TEXT,
    sportybet_start_time TEXT,
    sportybet_market_id TEXT,
    sportybet_market_desc TEXT,
    sportybet_specifier TEXT,
    sportybet_outcome_id TEXT,
    sportybet_outcome_desc TEXT,
    sportybet_odds REAL,
    odds_delta_percent REAL,
    availability_status TEXT NOT NULL,
    notes TEXT NOT NULL,
    verified_at TEXT NOT NULL,
    UNIQUE(date_key, prediction_id)
  );
  CREATE INDEX IF NOT EXISTS idx_sb_verif_date ON sportybet_verifications(date_key);

  CREATE TABLE IF NOT EXISTS sportybet_slips (
    id TEXT PRIMARY KEY,
    date_key TEXT NOT NULL,
    display_date TEXT NOT NULL,
    category TEXT NOT NULL,
    category_label TEXT NOT NULL,
    version INTEGER NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL,
    target_range_label TEXT NOT NULL,
    combined_odds REAL NOT NULL,
    estimated_probability REAL NOT NULL,
    is_correlated INTEGER NOT NULL DEFAULT 0,
    correlation_notes TEXT NOT NULL,
    risk_level TEXT NOT NULL,
    risk_summary TEXT NOT NULL,
    explanation TEXT NOT NULL,
    closest_alternative INTEGER NOT NULL DEFAULT 0,
    selections_json TEXT NOT NULL,
    booking_code TEXT,
    share_url TEXT,
    booking_code_status TEXT NOT NULL,
    booking_code_verified_at TEXT,
    booking_code_error TEXT,
    settlement_status TEXT NOT NULL DEFAULT 'PENDING',
    settled_at TEXT,
    last_verified_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(date_key, category, version)
  );
  CREATE INDEX IF NOT EXISTS idx_sb_slips_date ON sportybet_slips(date_key, category);

  CREATE TABLE IF NOT EXISTS sportybet_request_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date_key TEXT NOT NULL,
    operation TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    status TEXT NOT NULL,
    http_status INTEGER,
    biz_code INTEGER,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sb_req_logs ON sportybet_request_logs(id DESC);
`);

function ensureColumn(table: string, column: string, colDef: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${colDef};`);
  }
}

ensureColumn('daily_reports', 'regression_alerts_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('analyzed_predictions', 'source_agreement', "TEXT NOT NULL DEFAULT 'AGREE_ALL'");
ensureColumn('analyzed_predictions', 'methodology', "TEXT NOT NULL DEFAULT ''");
ensureColumn('analyzed_predictions', 'alternative_markets_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('analyzed_predictions', 'external_signals_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('analyzed_predictions', 'revision', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('analyzed_predictions', 'is_latest_revision', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('sportybet_verifications', 'match_confidence', 'REAL');
ensureColumn('sportybet_verifications', 'match_details', 'TEXT');
ensureColumn('sportybet_slips', 'effective_settled_odds', 'REAL');
ensureColumn('sportybet_slips', 'settled_leg_count', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('sportybet_slips', 'pending_leg_count', 'INTEGER NOT NULL DEFAULT 0');

// One-time safe migration so existing analyzed_predictions tables support immutable versioned revisions
(() => {
  const schemaRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'analyzed_predictions'")
    .get() as { sql?: string } | undefined;
  if (schemaRow?.sql && !schemaRow.sql.includes('our_selection, revision')) {
    db.exec('BEGIN');
    try {
      db.exec('ALTER TABLE analyzed_predictions RENAME TO analyzed_predictions_legacy;');
      db.exec(`
        CREATE TABLE analyzed_predictions (
          id TEXT PRIMARY KEY,
          date_key TEXT NOT NULL,
          fixture_key TEXT NOT NULL,
          sport TEXT NOT NULL,
          competition TEXT NOT NULL,
          fixture TEXT NOT NULL,
          home_team TEXT NOT NULL,
          away_team TEXT NOT NULL,
          start_time TEXT NOT NULL,
          market TEXT NOT NULL,
          our_selection TEXT NOT NULL,
          source_ids_json TEXT NOT NULL,
          source_names_json TEXT NOT NULL,
          source_attributions_json TEXT NOT NULL,
          odds REAL,
          implied_probability REAL,
          estimated_probability REAL NOT NULL,
          expected_value REAL,
          value_classification TEXT NOT NULL,
          confidence TEXT NOT NULL,
          decision TEXT NOT NULL,
          decision_reason TEXT NOT NULL,
          supporting_evidence_json TEXT NOT NULL,
          risk_factors_json TEXT NOT NULL,
          analytical_explanation TEXT NOT NULL,
          main_risk_warning TEXT NOT NULL,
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
          revision INTEGER NOT NULL DEFAULT 1,
          is_latest_revision INTEGER NOT NULL DEFAULT 1,
          UNIQUE(date_key, fixture_key, market, our_selection, revision)
        );
        INSERT INTO analyzed_predictions (
          id, date_key, fixture_key, sport, competition, fixture, home_team, away_team, start_time,
          market, our_selection, source_ids_json, source_names_json, source_attributions_json,
          odds, implied_probability, estimated_probability, expected_value, value_classification,
          confidence, decision, decision_reason, supporting_evidence_json, risk_factors_json,
          analytical_explanation, main_risk_warning, status, actual_score, settled_at, settlement_notes,
          model_version, created_at, source_agreement, methodology, alternative_markets_json,
          external_signals_json, revision, is_latest_revision
        )
        SELECT
          id, date_key, fixture_key, sport, competition, fixture, home_team, away_team, start_time,
          market, our_selection, source_ids_json, source_names_json, source_attributions_json,
          odds, implied_probability, estimated_probability, expected_value, value_classification,
          confidence, decision, decision_reason, supporting_evidence_json, risk_factors_json,
          analytical_explanation, main_risk_warning, status, actual_score, settled_at, settlement_notes,
          model_version, created_at, source_agreement, methodology, alternative_markets_json,
          external_signals_json, COALESCE(revision, 1), COALESCE(is_latest_revision, 1)
        FROM analyzed_predictions_legacy;
        DROP TABLE analyzed_predictions_legacy;
        CREATE INDEX IF NOT EXISTS idx_analyzed_date ON analyzed_predictions(date_key);
        CREATE INDEX IF NOT EXISTS idx_analyzed_status ON analyzed_predictions(status);
      `);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
})();

export const ACTIVE_MODEL_VERSION = 'v2.3.0-quant-multisport';

const seedModelStmt = db.prepare(`
  INSERT OR IGNORE INTO model_versions (version, created_at, description, calibration_notes, parameters_json)
  VALUES (?, ?, ?, ?, ?)
`);
seedModelStmt.run(
  ACTIVE_MODEL_VERSION,
  new Date().toISOString(),
  'Full multi-sport 5-tier quant + Gemini research engine covering Football, Basketball, Ice Hockey, Tennis, Handball, Volleyball & additional SportyBet-supported markets.',
  'Classifies every sport using dedicated quantitative models (Dixon-Coles, Basketball Normal spread/totals, Tennis Best-of-3 Elo + Set Betting, Hockey Poisson + OT, Handball & Volleyball models) without rigid cutoffs or website-confidence copying.',
  JSON.stringify({
    minSampleForCalibration: 30,
    classificationTiers: ['VERY STRONG', 'STRONG', 'MODERATE', 'HIGH RISK', 'REJECTED'],
    sportybetEligibleTiers: ['VERY STRONG'],
    scheduleCron: '0 7 * * *',
    timezone: 'Africa/Lagos',
  })
);

export function getSetting(key: string, defaultValue: string): string {
  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : defaultValue;
}

export function setSetting(key: string, value: string): void {
  db.prepare(
    `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value, new Date().toISOString());
}

export function getSourceFingerprint(sourceId: string): string | null {
  const row = db
    .prepare('SELECT fingerprint FROM source_fingerprints WHERE source_id = ?')
    .get(sourceId) as { fingerprint: string } | undefined;
  return row?.fingerprint ?? null;
}

export function saveSourceFingerprint(sourceId: string, fingerprint: string): void {
  db.prepare(
    `INSERT INTO source_fingerprints (source_id, fingerprint, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(source_id) DO UPDATE SET fingerprint = excluded.fingerprint, updated_at = excluded.updated_at`
  ).run(sourceId, fingerprint, new Date().toISOString());
}

export function insertScanLog(entry: Omit<ScanLogEntry, 'id'>): number {
  const res = db
    .prepare(
      `INSERT INTO scan_logs (run_id, date_key, trigger_type, status, started_at, finished_at, summary, details_json, error_message)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      entry.runId,
      entry.dateKey,
      entry.triggerType,
      entry.status,
      entry.startedAt,
      entry.finishedAt,
      entry.summary,
      JSON.stringify(entry.details ?? {}),
      entry.errorMessage
    );
  return Number(res.lastInsertRowid);
}

export function updateScanLog(
  id: number,
  updates: {
    status: ScanLogEntry['status'];
    finishedAt: string;
    summary: string;
    details: Record<string, unknown>;
    errorMessage: string | null;
  }
): void {
  db.prepare(
    `UPDATE scan_logs SET status = ?, finished_at = ?, summary = ?, details_json = ?, error_message = ? WHERE id = ?`
  ).run(
    updates.status,
    updates.finishedAt,
    updates.summary,
    JSON.stringify(updates.details),
    updates.errorMessage,
    id
  );
}

export function getRecentScanLogs(limit: number = 40): ScanLogEntry[] {
  const rows = db
    .prepare('SELECT * FROM scan_logs ORDER BY id DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    runId: String(r.run_id),
    dateKey: String(r.date_key),
    triggerType: r.trigger_type as ScanLogEntry['triggerType'],
    status: r.status as ScanLogEntry['status'],
    startedAt: String(r.started_at),
    finishedAt: r.finished_at ? String(r.finished_at) : null,
    summary: String(r.summary),
    details: JSON.parse(String(r.details_json || '{}')),
    errorMessage: r.error_message ? String(r.error_message) : null,
  }));
}

export function getLastSuccessfulScanTime(): string | null {
  const row = db
    .prepare(
      `SELECT finished_at FROM scan_logs WHERE status IN ('COMPLETE', 'PARTIAL') AND trigger_type != 'RESULTS_CHECK' ORDER BY id DESC LIMIT 1`
    )
    .get() as { finished_at: string | null } | undefined;
  return row?.finished_at ?? null;
}

export function saveDailySnapshot(params: {
  report: DailyReport;
  rawPredictions: RawPrediction[];
  analyzedPredictions: AnalyzedPrediction[];
}): void {
  const { report, rawPredictions, analyzedPredictions } = params;

  db.exec('BEGIN');
  try {
    // Save/update daily report for this specific dateKey without ever touching other dates
    db.prepare(
      `INSERT INTO daily_reports (
        date_key, display_date, published_at, status, model_version,
        total_websites_scanned, total_sections_discovered, total_sections_scanned,
        total_raw_collected, total_unique_fixtures, total_published, total_risky, total_rejected,
        sports_covered_json, coverage_reports_json, regression_alerts_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(date_key) DO UPDATE SET
        display_date = excluded.display_date,
        published_at = excluded.published_at,
        status = excluded.status,
        model_version = excluded.model_version,
        total_websites_scanned = excluded.total_websites_scanned,
        total_sections_discovered = excluded.total_sections_discovered,
        total_sections_scanned = excluded.total_sections_scanned,
        total_raw_collected = excluded.total_raw_collected,
        total_unique_fixtures = excluded.total_unique_fixtures,
        total_published = excluded.total_published,
        total_risky = excluded.total_risky,
        total_rejected = excluded.total_rejected,
        sports_covered_json = excluded.sports_covered_json,
        coverage_reports_json = excluded.coverage_reports_json,
        regression_alerts_json = excluded.regression_alerts_json`
    ).run(
      report.dateKey,
      report.displayDate,
      report.publishedAt,
      report.status,
      report.modelVersion,
      report.totalWebsitesScanned,
      report.totalSectionsDiscovered,
      report.totalSectionsScanned,
      report.totalRawCollected,
      report.totalUniqueFixtures,
      report.totalPublished,
      report.totalRisky,
      report.totalRejected,
      JSON.stringify(report.sportsCovered),
      JSON.stringify(report.coverageReports),
      JSON.stringify(report.regressionAlerts ?? [])
    );

    const insertRaw = db.prepare(
      `INSERT OR IGNORE INTO raw_predictions (
        id, date_key, source_id, source_name, section_url, section_name,
        sport, competition, fixture, home_team, away_team, start_time,
        market, selection, odds, source_confidence, source_win_prob,
        extra_context_json, collected_at, is_duplicate, duplicate_of_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const raw of rawPredictions) {
      insertRaw.run(
        raw.id,
        raw.dateKey,
        raw.sourceId,
        raw.sourceName,
        raw.sectionUrl,
        raw.sectionName,
        raw.sport,
        raw.competition,
        raw.fixture,
        raw.homeTeam,
        raw.awayTeam,
        raw.startTime,
        raw.market,
        raw.selection,
        raw.odds,
        raw.sourceConfidence,
        raw.sourceWinProb,
        JSON.stringify(raw.extraContext ?? {}),
        raw.collectedAt,
        raw.isDuplicate ? 1 : 0,
        raw.duplicateOfId
      );
    }

    // Immutable history: never overwrite existing predictions.
    // New model versions create separate pre-kickoff revisions while keeping originals intact.
    const findExistingStmt = db.prepare(
      `SELECT id, model_version, status, start_time, revision FROM analyzed_predictions
       WHERE date_key = ? AND fixture_key = ? AND market = ? AND our_selection = ?
       ORDER BY revision DESC`
    );
    const markNonLatestStmt = db.prepare(
      `UPDATE analyzed_predictions SET is_latest_revision = 0
       WHERE date_key = ? AND fixture_key = ? AND market = ? AND our_selection = ?`
    );
    const insertAnalyzed = db.prepare(
      `INSERT INTO analyzed_predictions (
        id, date_key, fixture_key, sport, competition, fixture,
        home_team, away_team, start_time, market, our_selection,
        source_ids_json, source_names_json, source_attributions_json,
        odds, implied_probability, estimated_probability, expected_value,
        value_classification, confidence, decision, decision_reason,
        supporting_evidence_json, risk_factors_json, analytical_explanation, main_risk_warning,
        status, actual_score, settled_at, settlement_notes, model_version, created_at,
        source_agreement, methodology, alternative_markets_json, external_signals_json,
        revision, is_latest_revision
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const nowDateKey = getLagosDateKey();
    const nowMinutesLagos = getLagosTimeMinutes();

    for (const pred of analyzedPredictions) {
      const existingRows = findExistingStmt.all(
        pred.dateKey,
        pred.fixtureKey,
        pred.market,
        pred.ourSelection
      ) as Array<{
        id: string;
        model_version: string;
        status: string;
        start_time: string;
        revision: number;
      }>;

      let targetId = pred.id;
      let targetRevision = 1;

      if (existingRows.length > 0) {
        // Already exists for this exact model version -> preserve original immutably
        if (existingRows.some((r) => r.model_version === pred.modelVersion)) {
          continue;
        }
        const latest = existingRows[0];
        // Never use post-kickoff / post-settlement runs to alter or re-revise an already published prediction
        if (
          latest.status !== 'PENDING' ||
          isFixtureAlreadyStarted(pred.dateKey, latest.start_time, nowDateKey, nowMinutesLagos, 0)
        ) {
          continue;
        }
        targetRevision = Number(latest.revision) + 1;
        targetId = `${pred.id}_r${targetRevision}`;
        markNonLatestStmt.run(pred.dateKey, pred.fixtureKey, pred.market, pred.ourSelection);
      }

      insertAnalyzed.run(
        targetId,
        pred.dateKey,
        pred.fixtureKey,
        pred.sport,
        pred.competition,
        pred.fixture,
        pred.homeTeam,
        pred.awayTeam,
        pred.startTime,
        pred.market,
        pred.ourSelection,
        JSON.stringify(pred.sourceIds),
        JSON.stringify(pred.sourceNames),
        JSON.stringify(pred.sourceAttributions),
        pred.odds,
        pred.impliedProbability,
        pred.estimatedProbability,
        pred.expectedValue,
        pred.valueClassification,
        pred.confidence,
        pred.decision,
        pred.decisionReason,
        JSON.stringify(pred.supportingEvidence),
        JSON.stringify(pred.riskFactors),
        pred.analyticalExplanation,
        pred.mainRiskWarning,
        pred.status,
        pred.actualScore,
        pred.settledAt,
        pred.settlementNotes,
        pred.modelVersion,
        pred.createdAt,
        pred.sourceAgreement ?? 'AGREE_ALL',
        pred.methodology ?? '',
        JSON.stringify(pred.alternativeMarketsEvaluated ?? []),
        JSON.stringify(pred.externalSignalsUsed ?? []),
        targetRevision,
        1
      );
    }

    const counts = db
      .prepare(
        `SELECT
          SUM(CASE WHEN decision = 'PUBLISHED' THEN 1 ELSE 0 END) AS pub,
          SUM(CASE WHEN decision = 'RISKY' THEN 1 ELSE 0 END) AS risky,
          SUM(CASE WHEN decision = 'REJECTED' THEN 1 ELSE 0 END) AS rej
         FROM analyzed_predictions WHERE date_key = ? AND is_latest_revision = 1`
      )
      .get(report.dateKey) as { pub: number | null; risky: number | null; rej: number | null };

    db.prepare(
      `UPDATE daily_reports SET total_published = ?, total_risky = ?, total_rejected = ? WHERE date_key = ?`
    ).run(counts.pub ?? 0, counts.risky ?? 0, counts.rej ?? 0, report.dateKey);

    db.exec('COMMIT');
    checkpointWal();
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function checkpointWal(): void {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore if another connection holds a lock
  }
}

export function getDailyReport(dateKey: string): DailyReport | null {
  const row = db
    .prepare('SELECT * FROM daily_reports WHERE date_key = ?')
    .get(dateKey) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    dateKey: String(row.date_key),
    displayDate: String(row.display_date),
    publishedAt: String(row.published_at),
    status: row.status as DailyReport['status'],
    modelVersion: String(row.model_version),
    totalWebsitesScanned: Number(row.total_websites_scanned),
    totalSectionsDiscovered: Number(row.total_sections_discovered),
    totalSectionsScanned: Number(row.total_sections_scanned),
    totalRawCollected: Number(row.total_raw_collected),
    totalUniqueFixtures: Number(row.total_unique_fixtures),
    totalPublished: Number(row.total_published),
    totalRisky: Number(row.total_risky ?? 0),
    totalRejected: Number(row.total_rejected),
    sportsCovered: JSON.parse(String(row.sports_covered_json || '[]')),
    coverageReports: JSON.parse(String(row.coverage_reports_json || '[]')) as SourceCoverageReport[],
    regressionAlerts: JSON.parse(String(row.regression_alerts_json || '[]')) as string[],
  };
}

export function listArchiveDates(): Array<{
  dateKey: string;
  displayDate: string;
  publishedAt: string;
  status: string;
  totalPublished: number;
  totalRisky: number;
  totalRejected: number;
  sportsCovered: string[];
}> {
  const rows = db
    .prepare(
      'SELECT date_key, display_date, published_at, status, total_published, total_risky, total_rejected, sports_covered_json FROM daily_reports ORDER BY date_key DESC'
    )
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    dateKey: String(r.date_key),
    displayDate: String(r.display_date),
    publishedAt: String(r.published_at),
    status: String(r.status),
    totalPublished: Number(r.total_published),
    totalRisky: Number(r.total_risky ?? 0),
    totalRejected: Number(r.total_rejected),
    sportsCovered: JSON.parse(String(r.sports_covered_json || '[]')),
  }));
}

function mapAnalyzedRow(r: Record<string, unknown>): AnalyzedPrediction {
  return {
    id: String(r.id),
    dateKey: String(r.date_key),
    fixtureKey: String(r.fixture_key),
    sport: String(r.sport),
    competition: String(r.competition),
    fixture: String(r.fixture),
    homeTeam: String(r.home_team),
    awayTeam: String(r.away_team),
    startTime: String(r.start_time),
    market: String(r.market),
    ourSelection: String(r.our_selection),
    sourceIds: JSON.parse(String(r.source_ids_json || '[]')),
    sourceNames: JSON.parse(String(r.source_names_json || '[]')),
    sourceAttributions: JSON.parse(String(r.source_attributions_json || '[]')),
    odds: r.odds !== null && r.odds !== undefined ? Number(r.odds) : null,
    impliedProbability:
      r.implied_probability !== null && r.implied_probability !== undefined
        ? Number(r.implied_probability)
        : null,
    estimatedProbability: Number(r.estimated_probability),
    expectedValue:
      r.expected_value !== null && r.expected_value !== undefined ? Number(r.expected_value) : null,
    valueClassification: r.value_classification as AnalyzedPrediction['valueClassification'],
    confidence: r.confidence as AnalyzedPrediction['confidence'],
    decision: r.decision as AnalyzedPrediction['decision'],
    decisionReason: String(r.decision_reason),
    supportingEvidence: JSON.parse(String(r.supporting_evidence_json || '[]')),
    riskFactors: JSON.parse(String(r.risk_factors_json || '[]')),
    analyticalExplanation: String(r.analytical_explanation),
    mainRiskWarning: String(r.main_risk_warning),
    status: r.status as PredictionStatus,
    actualScore: r.actual_score ? String(r.actual_score) : null,
    settledAt: r.settled_at ? String(r.settled_at) : null,
    settlementNotes: r.settlement_notes ? String(r.settlement_notes) : null,
    modelVersion: String(r.model_version),
    createdAt: String(r.created_at),
    sourceAgreement: (r.source_agreement ? String(r.source_agreement) : 'AGREE_ALL') as AnalyzedPrediction['sourceAgreement'],
    methodology: r.methodology ? String(r.methodology) : '',
    alternativeMarketsEvaluated: JSON.parse(String(r.alternative_markets_json || '[]')),
    externalSignalsUsed: JSON.parse(String(r.external_signals_json || '[]')),
    revision: Number(r.revision ?? 1),
    isLatestRevision: Number(r.is_latest_revision ?? 1) === 1,
  };
}

export function getAnalyzedPredictionsByDate(dateKey: string): AnalyzedPrediction[] {
  const rows = db
    .prepare(
      `SELECT * FROM analyzed_predictions WHERE date_key = ? AND is_latest_revision = 1 ORDER BY
       CASE decision WHEN 'PUBLISHED' THEN 1 WHEN 'RISKY' THEN 2 ELSE 3 END,
       estimated_probability DESC, start_time ASC`
    )
    .all(dateKey) as Array<Record<string, unknown>>;
  return rows.map(mapAnalyzedRow);
}

export function getRawPredictionsByDate(dateKey: string): RawPrediction[] {
  const rows = db
    .prepare('SELECT * FROM raw_predictions WHERE date_key = ? ORDER BY source_id, sport, start_time')
    .all(dateKey) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    dateKey: String(r.date_key),
    sourceId: r.source_id as RawPrediction['sourceId'],
    sourceName: String(r.source_name),
    sectionUrl: String(r.section_url),
    sectionName: String(r.section_name),
    sport: String(r.sport),
    competition: String(r.competition),
    fixture: String(r.fixture),
    homeTeam: String(r.home_team),
    awayTeam: String(r.away_team),
    startTime: String(r.start_time),
    market: String(r.market),
    selection: String(r.selection),
    odds: r.odds !== null && r.odds !== undefined ? Number(r.odds) : null,
    sourceConfidence: r.source_confidence ? String(r.source_confidence) : null,
    sourceWinProb:
      r.source_win_prob !== null && r.source_win_prob !== undefined ? Number(r.source_win_prob) : null,
    extraContext: JSON.parse(String(r.extra_context_json || '{}')),
    collectedAt: String(r.collected_at),
    isDuplicate: Number(r.is_duplicate) === 1,
    duplicateOfId: r.duplicate_of_id ? String(r.duplicate_of_id) : null,
  }));
}

export function getPendingPredictionsForSettlement(dateKey?: string): AnalyzedPrediction[] {
  const sql = dateKey
    ? `SELECT * FROM analyzed_predictions WHERE decision IN ('PUBLISHED', 'RISKY') AND status IN ('PENDING', 'RESULT UNCONFIRMED') AND date_key = ?`
    : `SELECT * FROM analyzed_predictions WHERE decision IN ('PUBLISHED', 'RISKY') AND status IN ('PENDING', 'RESULT UNCONFIRMED')`;
  const rows = (dateKey ? db.prepare(sql).all(dateKey) : db.prepare(sql).all()) as Array<
    Record<string, unknown>
  >;
  return rows.map(mapAnalyzedRow);
}

export function getPendingRejectedBenchmarkPredictions(dateKey?: string): AnalyzedPrediction[] {
  const sql = dateKey
    ? `SELECT * FROM analyzed_predictions WHERE decision = 'REJECTED' AND status = 'PENDING' AND date_key = ?`
    : `SELECT * FROM analyzed_predictions WHERE decision = 'REJECTED' AND status = 'PENDING'`;
  const rows = (dateKey ? db.prepare(sql).all(dateKey) : db.prepare(sql).all()) as Array<
    Record<string, unknown>
  >;
  return rows.map(mapAnalyzedRow);
}

export function settlePredictionRecord(params: {
  id: string;
  status: PredictionStatus;
  actualScore: string | null;
  settlementNotes: string;
  provider: string;
  dateKey: string;
  fixture: string;
}): void {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE analyzed_predictions
     SET status = ?, actual_score = COALESCE(?, actual_score), settled_at = ?, settlement_notes = ?
     WHERE id = ?`
  ).run(params.status, params.actualScore, now, params.settlementNotes, params.id);

  db.prepare(
    `INSERT INTO result_logs (prediction_id, date_key, fixture, checked_at, provider, outcome_status, actual_score, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.id,
    params.dateKey,
    params.fixture,
    now,
    params.provider,
    params.status,
    params.actualScore,
    params.settlementNotes
  );
}

export function getRecentResultLogs(limit: number = 50): ResultVerificationLog[] {
  const rows = db
    .prepare('SELECT * FROM result_logs ORDER BY id DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    predictionId: String(r.prediction_id),
    dateKey: String(r.date_key),
    fixture: String(r.fixture),
    checkedAt: String(r.checked_at),
    provider: String(r.provider),
    outcomeStatus: r.outcome_status as PredictionStatus,
    actualScore: r.actual_score ? String(r.actual_score) : null,
    notes: String(r.notes),
  }));
}

export function getModelVersions(): ModelVersionInfo[] {
  const rows = db
    .prepare('SELECT * FROM model_versions ORDER BY created_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    version: String(r.version),
    createdAt: String(r.created_at),
    description: String(r.description),
    calibrationNotes: String(r.calibration_notes),
    parameters: JSON.parse(String(r.parameters_json || '{}')),
  }));
}

function buildBreakdown(
  items: AnalyzedPrediction[],
  keyExtractor: (item: AnalyzedPrediction) => string[]
): PerformanceBreakdownRow[] {
  const groups = new Map<string, AnalyzedPrediction[]>();
  for (const item of items) {
    for (const k of keyExtractor(item)) {
      const list = groups.get(k) ?? [];
      list.push(item);
      groups.set(k, list);
    }
  }

  const rows: PerformanceBreakdownRow[] = [];
  for (const [key, list] of groups.entries()) {
    const won = list.filter((x) => x.status === 'WON').length;
    const lost = list.filter((x) => x.status === 'LOST').length;
    const voided = list.filter((x) => x.status === 'VOID').length;
    const pending = list.filter((x) => x.status === 'PENDING').length;
    const unconfirmed = list.filter((x) => x.status === 'RESULT UNCONFIRMED').length;
    const settledNonVoid = won + lost;
    const winRate = settledNonVoid > 0 ? Number(((won / settledNonVoid) * 100).toFixed(1)) : null;

    const probs = list.map((x) => x.estimatedProbability);
    const avgEstimatedProb = probs.length
      ? Number(((probs.reduce((a, b) => a + b, 0) / probs.length) * 100).toFixed(1))
      : null;

    const imp = list.map((x) => x.impliedProbability).filter((x): x is number => x !== null);
    const avgImpliedProb = imp.length
      ? Number(((imp.reduce((a, b) => a + b, 0) / imp.length) * 100).toFixed(1))
      : null;

    const settledWithOdds = list.filter(
      (x) => (x.status === 'WON' || x.status === 'LOST') && x.odds && x.odds > 1
    );
    let roiPercent: number | null = null;
    if (settledWithOdds.length > 0) {
      const profit = settledWithOdds.reduce((acc, x) => {
        return acc + (x.status === 'WON' ? (x.odds as number) - 1 : -1);
      }, 0);
      roiPercent = Number(((profit / settledWithOdds.length) * 100).toFixed(1));
    }

    rows.push({
      key,
      total: list.length,
      won,
      lost,
      voided,
      pending,
      unconfirmed,
      settledNonVoid,
      winRate,
      avgEstimatedProb,
      avgImpliedProb,
      roiPercent,
    });
  }

  return rows.sort((a, b) => b.total - a.total);
}

export function getPerformanceSummary(): PerformanceSummary {
  const allRows = db
    .prepare(`SELECT * FROM analyzed_predictions WHERE is_latest_revision = 1 ORDER BY date_key DESC`)
    .all() as Array<Record<string, unknown>>;
  const allItems = allRows.map(mapAnalyzedRow);
  const items = allItems.filter((x) => x.decision === 'PUBLISHED' || x.decision === 'RISKY');

  const won = items.filter((x) => x.status === 'WON').length;
  const lost = items.filter((x) => x.status === 'LOST').length;
  const voided = items.filter((x) => x.status === 'VOID').length;
  const pending = items.filter((x) => x.status === 'PENDING').length;
  const postponedOrAbandoned = items.filter(
    (x) => x.status === 'POSTPONED' || x.status === 'ABANDONED'
  ).length;
  const unconfirmed = items.filter((x) => x.status === 'RESULT UNCONFIRMED').length;
  const settledNonVoid = won + lost;
  const winRate = settledNonVoid > 0 ? Number(((won / settledNonVoid) * 100).toFixed(1)) : null;

  const settledWithOdds = items.filter(
    (x) => (x.status === 'WON' || x.status === 'LOST') && x.odds && x.odds > 1
  );
  let roiPercent: number | null = null;
  if (settledWithOdds.length > 0) {
    const net = settledWithOdds.reduce(
      (acc, x) => acc + (x.status === 'WON' ? (x.odds as number) - 1 : -1),
      0
    );
    roiPercent = Number(((net / settledWithOdds.length) * 100).toFixed(1));
  }

  const avgEstimatedProbability = items.length
    ? Number(((items.reduce((a, b) => a + b.estimatedProbability, 0) / items.length) * 100).toFixed(1))
    : null;

  const settledBinary = items.filter((x) => x.status === 'WON' || x.status === 'LOST');
  let brierScore: number | null = null;
  let logLoss: number | null = null;
  if (settledBinary.length > 0) {
    const sumSq = settledBinary.reduce((acc, x) => {
      const outcome = x.status === 'WON' ? 1 : 0;
      return acc + Math.pow(x.estimatedProbability - outcome, 2);
    }, 0);
    brierScore = Number((sumSq / settledBinary.length).toFixed(4));

    const sumLogLoss = settledBinary.reduce((acc, x) => {
      const outcome = x.status === 'WON' ? 1 : 0;
      const p = Math.min(0.99, Math.max(0.01, x.estimatedProbability));
      return acc - (outcome * Math.log(p) + (1 - outcome) * Math.log(1 - p));
    }, 0);
    logLoss = Number((sumLogLoss / settledBinary.length).toFixed(4));
  }

  // Evaluate model versions across all revisions (preserving historical originals!)
  const allRevisionRows = db
    .prepare(`SELECT * FROM analyzed_predictions WHERE decision IN ('PUBLISHED', 'RISKY') ORDER BY date_key DESC`)
    .all() as Array<Record<string, unknown>>;
  const allRevisionItems = allRevisionRows.map(mapAnalyzedRow);

  const bySport = buildBreakdown(items, (x) => [x.sport]);
  const byCompetition = buildBreakdown(items, (x) => [x.competition || 'General']);
  const bySource = buildBreakdown(items, (x) => x.sourceNames);
  const byMarket = buildBreakdown(items, (x) => [x.market]);
  const tierOrder = ['VERY STRONG', 'STRONG', 'MODERATE', 'HIGH RISK', 'REJECTED'];
  const byConfidence = buildBreakdown(allItems, (x) => [normalizeConfidenceTier(x.confidence)]).sort(
    (a, b) => tierOrder.indexOf(a.key) - tierOrder.indexOf(b.key)
  );
  const byDate = buildBreakdown(items, (x) => [x.dateKey]).map((r) => ({
    ...r,
    displayDate: formatLagosDisplayDate(r.key),
  }));
  const byModelVersion = buildBreakdown(allRevisionItems, (x) => [x.modelVersion]);

  const bucketDefs = [
    { label: '< 45%', min: 0, max: 0.45 },
    { label: '45% – 55%', min: 0.45, max: 0.55 },
    { label: '55% – 65%', min: 0.55, max: 0.65 },
    { label: '65% – 75%', min: 0.65, max: 0.75 },
    { label: '75% – 85%', min: 0.75, max: 0.85 },
    { label: '85%+', min: 0.85, max: 1.01 },
  ];
  const calibrationBuckets = bucketDefs.map((b) => {
    const inBucket = items.filter(
      (x) => x.estimatedProbability >= b.min && x.estimatedProbability < b.max
    );
    const settledInBucket = inBucket.filter((x) => x.status === 'WON' || x.status === 'LOST');
    const wonInBucket = settledInBucket.filter((x) => x.status === 'WON').length;
    const avgPred = inBucket.length
      ? Number(((inBucket.reduce((s, x) => s + x.estimatedProbability, 0) / inBucket.length) * 100).toFixed(1))
      : 0;
    return {
      bucketLabel: b.label,
      count: inBucket.length,
      avgPredictedProb: avgPred,
      actualWinRate: settledInBucket.length > 0 ? Number(((wonInBucket / settledInBucket.length) * 100).toFixed(1)) : null,
    };
  });

  const agreementSegments: Array<{ key: string; filter: (x: AnalyzedPrediction) => boolean }> = [
    { key: 'BetPulse All Published', filter: () => true },
    { key: 'Agreed With All Sources', filter: (x) => (x.sourceAgreement ?? 'AGREE_ALL') === 'AGREE_ALL' },
    { key: 'Agreed With Partial Sources', filter: (x) => x.sourceAgreement === 'AGREE_PARTIAL' },
    { key: 'BetPulse Downgraded / Disagreed', filter: (x) => x.sourceAgreement === 'DISAGREE_SOURCES' },
  ];
  if (items.some((x) => x.sourceAgreement === 'ALTERNATIVE_MARKET')) {
    agreementSegments.splice(3, 0, {
      key: 'Historical Alternative Market (Legacy)',
      filter: (x) => x.sourceAgreement === 'ALTERNATIVE_MARKET',
    });
  }

  const sourceComparison = agreementSegments.map((seg) => {
    const sub = items.filter(seg.filter);
    const w = sub.filter((x) => x.status === 'WON').length;
    const l = sub.filter((x) => x.status === 'LOST').length;
    const v = sub.filter((x) => x.status === 'VOID').length;
    const p = sub.filter((x) => x.status === 'PENDING').length;
    const snv = w + l;
    const withOdds = sub.filter((x) => (x.status === 'WON' || x.status === 'LOST') && x.odds && x.odds > 1);
    const roi = withOdds.length > 0
      ? Number(((withOdds.reduce((acc, x) => acc + (x.status === 'WON' ? (x.odds as number) - 1 : -1), 0) / withOdds.length) * 100).toFixed(1))
      : null;
    return {
      segment: seg.key,
      sampleSize: sub.length,
      won: w,
      lost: l,
      voided: v,
      pending: p,
      winRate: snv > 0 ? Number(((w / snv) * 100).toFixed(1)) : null,
      avgEstimatedProb: sub.length > 0
        ? Number(((sub.reduce((acc, x) => acc + x.estimatedProbability, 0) / sub.length) * 100).toFixed(1))
        : null,
      roiPercent: roi,
    };
  });

  // BetPulse vs each origin website comparison
  const sourceWebsites = ['Everyday Winning Tips', 'VictorsPredict', 'Bet360 Prediction'];
  const betpulseVsSources = sourceWebsites.map((website) => {
    const fromWebsite = allItems.filter((x) => x.sourceNames.includes(website));
    const webSettled = fromWebsite.filter((x) => x.status === 'WON' || x.status === 'LOST');
    const webWon = webSettled.filter((x) => x.status === 'WON').length;
    const webWithOdds = webSettled.filter((x) => x.odds && x.odds > 1);
    const websiteRoi =
      webWithOdds.length > 0
        ? Number(
            (
              (webWithOdds.reduce((acc, x) => acc + (x.status === 'WON' ? (x.odds as number) - 1 : -1), 0) /
                webWithOdds.length) *
              100
            ).toFixed(1)
          )
        : null;

    const selected = fromWebsite.filter((x) => x.decision === 'PUBLISHED' || x.decision === 'RISKY');
    const selSettled = selected.filter((x) => x.status === 'WON' || x.status === 'LOST');
    const selWon = selSettled.filter((x) => x.status === 'WON').length;
    const selWithOdds = selSettled.filter((x) => x.odds && x.odds > 1);
    const betpulseRoi =
      selWithOdds.length > 0
        ? Number(
            (
              (selWithOdds.reduce((acc, x) => acc + (x.status === 'WON' ? (x.odds as number) - 1 : -1), 0) /
                selWithOdds.length) *
              100
            ).toFixed(1)
          )
        : null;

    return {
      website,
      websiteTotal: fromWebsite.length,
      websiteSettled: webSettled.length,
      websiteWinRate: webSettled.length > 0 ? Number(((webWon / webSettled.length) * 100).toFixed(1)) : null,
      websiteRoiPercent: websiteRoi,
      betpulseSelectedTotal: selected.length,
      betpulseSelectedSettled: selSettled.length,
      betpulseWinRate: selSettled.length > 0 ? Number(((selWon / selSettled.length) * 100).toFixed(1)) : null,
      betpulseRoiPercent: betpulseRoi,
      rejectedTotal: fromWebsite.filter((x) => x.decision === 'REJECTED').length,
    };
  });

  const minimumSampleThreshold = 30;
  const sampleSizeSufficient = settledNonVoid >= minimumSampleThreshold;
  const qualifiedSports = bySport.filter((s) => s.settledNonVoid >= 5 && s.winRate !== null);
  const strongestSport =
    qualifiedSports.sort((a, b) => (b.winRate ?? 0) - (a.winRate ?? 0))[0]?.key ?? null;
  const qualifiedMarkets = byMarket.filter((m) => m.settledNonVoid >= 5 && m.winRate !== null);
  const weakestMarket =
    qualifiedMarkets.sort((a, b) => (a.winRate ?? 100) - (b.winRate ?? 100))[0]?.key ?? null;

  const settledAvgEst = settledBinary.length
    ? (settledBinary.reduce((a, b) => a + b.estimatedProbability, 0) / settledBinary.length) * 100
    : null;
  const calibrationDelta =
    winRate !== null && settledAvgEst !== null ? Number((winRate - settledAvgEst).toFixed(1)) : null;

  const recommendations: string[] = [];
  const vsRow = byConfidence.find((c) => c.key === 'VERY STRONG');
  const stRow = byConfidence.find((c) => c.key === 'STRONG');
  const modRow = byConfidence.find((c) => c.key === 'MODERATE');
  if (vsRow && vsRow.settledNonVoid >= 5 && vsRow.winRate !== null) {
    recommendations.push(
      `VERY STRONG realized win rate: ${vsRow.winRate.toFixed(1)}% across ${vsRow.settledNonVoid} settled pick(s) (model avg ${
        vsRow.avgEstimatedProb?.toFixed(1) ?? '—'
      }%).`
    );
  }
  if (stRow && stRow.settledNonVoid >= 5 && stRow.winRate !== null) {
    recommendations.push(
      `STRONG tier win rate: ${stRow.winRate.toFixed(1)}% across ${stRow.settledNonVoid} settled pick(s).`
    );
  }
  if (modRow && modRow.settledNonVoid >= 5 && modRow.winRate !== null) {
    recommendations.push(
      `MODERATE tier win rate: ${modRow.winRate.toFixed(1)}% across ${modRow.settledNonVoid} settled pick(s).`
    );
  }

  if (!sampleSizeSufficient) {
    recommendations.push(
      `Settled non-void sample is ${settledNonVoid}/${minimumSampleThreshold}. Long-term source & market weights remain in baseline observation mode until ${minimumSampleThreshold} settled outcomes are reached.`
    );
  } else {
    if (calibrationDelta !== null && Math.abs(calibrationDelta) > 4) {
      recommendations.push(
        `Model probability calibration drift detected (${calibrationDelta > 0 ? '+' : ''}${calibrationDelta}% vs realized win rate). Next model revision should recalibrate confidence priors.`
      );
    }
    if (strongestSport) {
      recommendations.push(`Highest empirical win rate observed in ${strongestSport}.`);
    }
    if (weakestMarket) {
      recommendations.push(`Underperforming market category identified: ${weakestMarket}. Increase evidence threshold before publishing.`);
    }
  }

  return {
    overall: {
      totalPredictions: items.length,
      won,
      lost,
      voided,
      pending,
      postponedOrAbandoned,
      unconfirmed,
      settledNonVoid,
      winRate,
      roiPercent,
      avgEstimatedProbability,
      brierScore,
      logLoss,
    },
    bySport,
    byCompetition,
    bySource,
    byMarket,
    byConfidence,
    byDate,
    byModelVersion,
    calibrationBuckets,
    sourceComparison,
    betpulseVsSources,
    learningInsights: {
      sampleSizeSufficient,
      minimumSampleThreshold,
      settledCount: settledNonVoid,
      strongestSport,
      weakestMarket,
      calibrationDelta,
      recommendations,
    },
  };
}

export function getHistoricalCalibrationAdjustments(): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT sport, market, status, estimated_probability FROM analyzed_predictions WHERE status IN ('WON', 'LOST')`
    )
    .all() as Array<{ sport: string; market: string; status: string; estimated_probability: number }>;

  const adjustments = new Map<string, number>();
  const buckets = new Map<string, Array<{ won: number; est: number }>>();

  for (const r of rows) {
    const key = `${r.sport}::${r.market}`;
    const list = buckets.get(key) ?? [];
    list.push({ won: r.status === 'WON' ? 1 : 0, est: r.estimated_probability });
    buckets.set(key, list);
  }

  // Only adjust priors when meaningful sample size (>= 15 settled in bucket) is available
  for (const [key, list] of buckets.entries()) {
    if (list.length >= 15) {
      const actualRate = list.reduce((a, b) => a + b.won, 0) / list.length;
      const avgEst = list.reduce((a, b) => a + b.est, 0) / list.length;
      const delta = Math.max(-0.08, Math.min(0.08, (actualRate - avgEst) * 0.5));
      adjustments.set(key, Number(delta.toFixed(4)));
    }
  }

  return adjustments;
}

export function maybeRecordCalibrationSnapshot(): void {
  const perf = getPerformanceSummary();
  if (!perf.learningInsights.sampleSizeSufficient) return;
  const settled = perf.overall.settledNonVoid;
  const versionId = `${ACTIVE_MODEL_VERSION}+cal-${settled}`;
  const notes = perf.learningInsights.recommendations.join(' ');
  db.prepare(
    `INSERT OR IGNORE INTO model_versions (version, created_at, description, calibration_notes, parameters_json)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    versionId,
    new Date().toISOString(),
    `Automated empirical calibration review after ${settled} settled non-void predictions.`,
    notes || 'Empirical probabilities calibrated against settled outcomes.',
    JSON.stringify({
      settledCount: settled,
      winRate: perf.overall.winRate,
      brierScore: perf.overall.brierScore,
      calibrationDelta: perf.learningInsights.calibrationDelta,
      strongestSport: perf.learningInsights.strongestSport,
      weakestMarket: perf.learningInsights.weakestMarket,
    })
  );
}

// ============================================================
// SPORTYBET BETTING DESK STORAGE & SETTLEMENT
// ============================================================

export function insertSportyBetRequestLog(entry: {
  dateKey: string;
  operation: string;
  endpoint: string;
  status: 'OK' | 'FAILED';
  httpStatus: number | null;
  bizCode: number | null;
  message: string;
}): void {
  db.prepare(
    `INSERT INTO sportybet_request_logs (date_key, operation, endpoint, status, http_status, biz_code, message, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.dateKey,
    entry.operation,
    entry.endpoint,
    entry.status,
    entry.httpStatus,
    entry.bizCode,
    entry.message,
    new Date().toISOString()
  );
}

export function getRecentSportyBetRequestLogs(limit: number = 60): SportyBetRequestLog[] {
  const rows = db
    .prepare('SELECT * FROM sportybet_request_logs ORDER BY id DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    dateKey: String(r.date_key),
    operation: String(r.operation),
    endpoint: String(r.endpoint),
    status: r.status as 'OK' | 'FAILED',
    httpStatus: r.http_status !== null && r.http_status !== undefined ? Number(r.http_status) : null,
    bizCode: r.biz_code !== null && r.biz_code !== undefined ? Number(r.biz_code) : null,
    message: String(r.message),
    createdAt: String(r.created_at),
  }));
}

export function saveSportyBetVerifications(
  dateKey: string,
  records: SportyBetVerificationRecord[]
): void {
  db.exec('BEGIN');
  try {
    const stmt = db.prepare(
      `INSERT INTO sportybet_verifications (
        id, date_key, prediction_id, fixture, sport, competition, start_time, market, selection,
        source_odds, sportybet_event_id, sportybet_home_team, sportybet_away_team, sportybet_start_time,
        sportybet_market_id, sportybet_market_desc, sportybet_specifier, sportybet_outcome_id,
        sportybet_outcome_desc, sportybet_odds, odds_delta_percent, match_confidence, match_details,
        availability_status, notes, verified_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(date_key, prediction_id) DO UPDATE SET
        sportybet_event_id = excluded.sportybet_event_id,
        sportybet_home_team = excluded.sportybet_home_team,
        sportybet_away_team = excluded.sportybet_away_team,
        sportybet_start_time = excluded.sportybet_start_time,
        sportybet_market_id = excluded.sportybet_market_id,
        sportybet_market_desc = excluded.sportybet_market_desc,
        sportybet_specifier = excluded.sportybet_specifier,
        sportybet_outcome_id = excluded.sportybet_outcome_id,
        sportybet_outcome_desc = excluded.sportybet_outcome_desc,
        sportybet_odds = excluded.sportybet_odds,
        odds_delta_percent = excluded.odds_delta_percent,
        match_confidence = excluded.match_confidence,
        match_details = excluded.match_details,
        availability_status = excluded.availability_status,
        notes = excluded.notes,
        verified_at = excluded.verified_at`
    );

    for (const r of records) {
      stmt.run(
        r.id,
        dateKey,
        r.predictionId,
        r.fixture,
        r.sport,
        r.competition,
        r.startTime,
        r.market,
        r.selection,
        r.sourceOdds,
        r.sportybetEventId,
        r.sportybetHomeTeam,
        r.sportybetAwayTeam,
        r.sportybetStartTime,
        r.sportybetMarketId,
        r.sportybetMarketDesc,
        r.sportybetSpecifier,
        r.sportybetOutcomeId,
        r.sportybetOutcomeDesc,
        r.sportybetOdds,
        r.oddsDeltaPercent,
        r.matchConfidence ?? null,
        r.matchDetails ?? null,
        r.availabilityStatus,
        r.notes,
        r.verifiedAt
      );
    }
    db.exec('COMMIT');
    checkpointWal();
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getSportyBetVerificationsByDate(dateKey: string): SportyBetVerificationRecord[] {
  const rows = db
    .prepare('SELECT * FROM sportybet_verifications WHERE date_key = ? ORDER BY availability_status, sport, start_time')
    .all(dateKey) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    dateKey: String(r.date_key),
    predictionId: String(r.prediction_id),
    fixture: String(r.fixture),
    sport: String(r.sport),
    competition: String(r.competition),
    startTime: String(r.start_time),
    market: String(r.market),
    selection: String(r.selection),
    sourceOdds: r.source_odds !== null && r.source_odds !== undefined ? Number(r.source_odds) : null,
    sportybetEventId: r.sportybet_event_id ? String(r.sportybet_event_id) : null,
    sportybetHomeTeam: r.sportybet_home_team ? String(r.sportybet_home_team) : null,
    sportybetAwayTeam: r.sportybet_away_team ? String(r.sportybet_away_team) : null,
    sportybetStartTime: r.sportybet_start_time ? String(r.sportybet_start_time) : null,
    sportybetMarketId: r.sportybet_market_id ? String(r.sportybet_market_id) : null,
    sportybetMarketDesc: r.sportybet_market_desc ? String(r.sportybet_market_desc) : null,
    sportybetSpecifier: r.sportybet_specifier ? String(r.sportybet_specifier) : null,
    sportybetOutcomeId: r.sportybet_outcome_id ? String(r.sportybet_outcome_id) : null,
    sportybetOutcomeDesc: r.sportybet_outcome_desc ? String(r.sportybet_outcome_desc) : null,
    sportybetOdds: r.sportybet_odds !== null && r.sportybet_odds !== undefined ? Number(r.sportybet_odds) : null,
    oddsDeltaPercent: r.odds_delta_percent !== null && r.odds_delta_percent !== undefined ? Number(r.odds_delta_percent) : null,
    matchConfidence: r.match_confidence !== null && r.match_confidence !== undefined ? Number(r.match_confidence) : null,
    matchDetails: r.match_details ? String(r.match_details) : null,
    availabilityStatus: r.availability_status as SportyBetAvailabilityStatus,
    notes: String(r.notes),
    verifiedAt: String(r.verified_at),
  }));
}

export interface SportyBetVerifiedTarget {
  eventId: string;
  marketId: string | null;
  specifier: string | null;
  outcomeId: string | null;
  fixtureKey: string;
}

export function getSportyBetVerifiedEventLookup(dateKeys?: string[]): {
  byPredictionId: Map<string, SportyBetVerifiedTarget>;
  byFixture: Map<string, SportyBetVerifiedTarget>;
} {
  const byPredictionId = new Map<string, SportyBetVerifiedTarget>();
  const byFixture = new Map<string, SportyBetVerifiedTarget>();

  const verRows = (
    dateKeys && dateKeys.length > 0
      ? db
          .prepare(
            `SELECT date_key, prediction_id, fixture, sportybet_event_id, sportybet_market_id, sportybet_specifier, sportybet_outcome_id
             FROM sportybet_verifications
             WHERE sportybet_event_id IS NOT NULL AND date_key IN (${dateKeys.map(() => '?').join(',')})`
          )
          .all(...dateKeys)
      : db
          .prepare(
            `SELECT date_key, prediction_id, fixture, sportybet_event_id, sportybet_market_id, sportybet_specifier, sportybet_outcome_id
             FROM sportybet_verifications
             WHERE sportybet_event_id IS NOT NULL`
          )
          .all()
  ) as Array<Record<string, unknown>>;

  for (const r of verRows) {
    const eid = r.sportybet_event_id ? String(r.sportybet_event_id) : '';
    if (!eid) continue;
    const pid = String(r.prediction_id);
    const fixKey = `${String(r.date_key)}::${String(r.fixture)}`;
    const target: SportyBetVerifiedTarget = {
      eventId: eid,
      marketId: r.sportybet_market_id ? String(r.sportybet_market_id) : null,
      specifier: r.sportybet_specifier ? String(r.sportybet_specifier) : null,
      outcomeId: r.sportybet_outcome_id ? String(r.sportybet_outcome_id) : null,
      fixtureKey: fixKey,
    };
    byPredictionId.set(pid, target);
    if (!byFixture.has(fixKey)) {
      byFixture.set(fixKey, target);
    }
  }

  // Also include legs stored inside sportybet_slips (handles earlier revisions cleanly)
  const slipRows = (
    dateKeys && dateKeys.length > 0
      ? db
          .prepare(
            `SELECT date_key, selections_json FROM sportybet_slips WHERE date_key IN (${dateKeys
              .map(() => '?')
              .join(',')})`
          )
          .all(...dateKeys)
      : db.prepare('SELECT date_key, selections_json FROM sportybet_slips').all()
  ) as Array<Record<string, unknown>>;

  for (const r of slipRows) {
    const dKey = String(r.date_key);
    const sels = safeJsonParse<SportyBetSlipSelection[]>(r.selections_json, []);
    for (const s of sels) {
      if (!s.sportybetEventId) continue;
      const fixKey = `${dKey}::${s.fixture}`;
      const target: SportyBetVerifiedTarget = {
        eventId: s.sportybetEventId,
        marketId: s.sportybetMarketId ?? null,
        specifier: s.sportybetSpecifier ?? null,
        outcomeId: s.sportybetOutcomeId ?? null,
        fixtureKey: fixKey,
      };
      if (!byPredictionId.has(s.predictionId)) {
        byPredictionId.set(s.predictionId, target);
      }
      if (!byFixture.has(fixKey)) {
        byFixture.set(fixKey, target);
      }
    }
  }

  return { byPredictionId, byFixture };
}

export function getSportyBetBookingCodesForDates(dateKeys?: string[]): Array<{
  dateKey: string;
  bookingCode: string;
  selections: SportyBetSlipSelection[];
}> {
  const rows = (
    dateKeys && dateKeys.length > 0
      ? db
          .prepare(
            `SELECT date_key, booking_code, selections_json FROM sportybet_slips
             WHERE is_active = 1 AND booking_code IS NOT NULL AND booking_code != ''
               AND booking_code_status IN ('VERIFIED', 'GENERATED')
               AND date_key IN (${dateKeys.map(() => '?').join(',')})`
          )
          .all(...dateKeys)
      : db
          .prepare(
            `SELECT date_key, booking_code, selections_json FROM sportybet_slips
             WHERE is_active = 1 AND booking_code IS NOT NULL AND booking_code != ''
               AND booking_code_status IN ('VERIFIED', 'GENERATED')`
          )
          .all()
  ) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    dateKey: String(r.date_key),
    bookingCode: String(r.booking_code),
    selections: safeJsonParse<SportyBetSlipSelection[]>(r.selections_json, []),
  }));
}

export function getNextSlipVersionMap(dateKey: string): Partial<Record<SlipCategory, number>> {
  const rows = db
    .prepare('SELECT category, MAX(version) as max_v FROM sportybet_slips WHERE date_key = ? GROUP BY category')
    .all(dateKey) as Array<{ category: SlipCategory; max_v: number }>;
  const map: Partial<Record<SlipCategory, number>> = {};
  for (const r of rows) {
    map[r.category] = Number(r.max_v) + 1;
  }
  return map;
}

export function saveSportyBetSlipsVersioned(slips: SportyBetSlip[]): void {
  if (slips.length === 0) return;
  db.exec('BEGIN');
  try {
    const deactivateStmt = db.prepare(
      'UPDATE sportybet_slips SET is_active = 0 WHERE date_key = ? AND category = ?'
    );
    const insertStmt = db.prepare(
      `INSERT INTO sportybet_slips (
        id, date_key, display_date, category, category_label, version, is_active, status,
        target_range_label, combined_odds, estimated_probability, is_correlated, correlation_notes,
        risk_level, risk_summary, explanation, closest_alternative, selections_json,
        booking_code, share_url, booking_code_status, booking_code_verified_at, booking_code_error,
        settlement_status, settled_at, last_verified_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const s of slips) {
      deactivateStmt.run(s.dateKey, s.category);
      insertStmt.run(
        s.id,
        s.dateKey,
        s.displayDate,
        s.category,
        s.categoryLabel,
        s.version,
        s.isActive ? 1 : 0,
        s.status,
        s.targetRangeLabel,
        s.combinedOdds,
        s.estimatedProbability,
        s.isCorrelated ? 1 : 0,
        s.correlationNotes,
        s.riskLevel,
        s.riskSummary,
        s.explanation,
        s.closestAlternative ? 1 : 0,
        JSON.stringify(s.selections),
        s.bookingCode,
        s.shareUrl,
        s.bookingCodeStatus,
        s.bookingCodeVerifiedAt,
        s.bookingCodeError,
        s.settlementStatus,
        s.settledAt,
        s.lastVerifiedAt,
        s.createdAt
      );
    }
    db.exec('COMMIT');
    checkpointWal();
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function mapSlipRow(r: Record<string, unknown>): SportyBetSlip {
  return {
    id: String(r.id),
    dateKey: String(r.date_key),
    displayDate: String(r.display_date),
    category: r.category as SlipCategory,
    categoryLabel: String(r.category_label),
    version: Number(r.version),
    isActive: Number(r.is_active) === 1,
    status: r.status as SportyBetSlip['status'],
    targetRangeLabel: String(r.target_range_label),
    combinedOdds: Number(r.combined_odds),
    estimatedProbability: Number(r.estimated_probability),
    isCorrelated: Number(r.is_correlated) === 1,
    correlationNotes: String(r.correlation_notes),
    riskLevel: r.risk_level as SportyBetSlip['riskLevel'],
    riskSummary: String(r.risk_summary),
    explanation: String(r.explanation),
    closestAlternative: Number(r.closest_alternative) === 1,
    selections: safeJsonParse<SportyBetSlipSelection[]>(r.selections_json, []),
    bookingCode: r.booking_code ? String(r.booking_code) : null,
    shareUrl: r.share_url ? String(r.share_url) : null,
    bookingCodeStatus: r.booking_code_status as BookingCodeStatus,
    bookingCodeVerifiedAt: r.booking_code_verified_at ? String(r.booking_code_verified_at) : null,
    bookingCodeError: r.booking_code_error ? String(r.booking_code_error) : null,
    settlementStatus: r.settlement_status as PredictionStatus,
    settledAt: r.settled_at ? String(r.settled_at) : null,
    lastVerifiedAt: String(r.last_verified_at),
    createdAt: String(r.created_at),
    effectiveSettledOdds:
      r.effective_settled_odds !== null && r.effective_settled_odds !== undefined
        ? Number(r.effective_settled_odds)
        : null,
    settledLegCount: Number(r.settled_leg_count ?? 0),
    pendingLegCount: Number(r.pending_leg_count ?? 0),
  };
}

const CATEGORY_ORDER: Record<SlipCategory, number> = {
  BEST_SELECTIONS: 1,
  TWO_ODDS: 2,
  THREE_TO_SEVEN_ODDS: 3,
  TEN_ODDS: 4,
  MAXIMUM_ODDS: 5,
};

export function getActiveSportyBetSlipsByDate(dateKey: string): SportyBetSlip[] {
  const rows = db
    .prepare('SELECT * FROM sportybet_slips WHERE date_key = ? AND is_active = 1')
    .all(dateKey) as Array<Record<string, unknown>>;
  return rows
    .map(mapSlipRow)
    .sort((a, b) => (CATEGORY_ORDER[a.category] ?? 9) - (CATEGORY_ORDER[b.category] ?? 9));
}

export function getSportyBetSlipHistoryByDate(dateKey: string): SportyBetSlip[] {
  const rows = db
    .prepare('SELECT * FROM sportybet_slips WHERE date_key = ? ORDER BY version DESC, created_at DESC')
    .all(dateKey) as Array<Record<string, unknown>>;
  return rows.map(mapSlipRow);
}

export function getSportyBetSlipById(id: string): SportyBetSlip | null {
  const row = db
    .prepare('SELECT * FROM sportybet_slips WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapSlipRow(row) : null;
}

export function updateSportyBetSlipFields(params: {
  id: string;
  combinedOdds?: number;
  selections?: SportyBetSlipSelection[];
  bookingCode?: string | null;
  shareUrl?: string | null;
  bookingCodeStatus?: BookingCodeStatus;
  bookingCodeVerifiedAt?: string | null;
  bookingCodeError?: string | null;
  lastVerifiedAt?: string;
}): void {
  const existing = getSportyBetSlipById(params.id);
  if (!existing) return;
  db.prepare(
    `UPDATE sportybet_slips SET
      combined_odds = ?,
      selections_json = ?,
      booking_code = ?,
      share_url = ?,
      booking_code_status = ?,
      booking_code_verified_at = ?,
      booking_code_error = ?,
      last_verified_at = ?
     WHERE id = ?`
  ).run(
    params.combinedOdds ?? existing.combinedOdds,
    params.selections ? JSON.stringify(params.selections) : JSON.stringify(existing.selections),
    params.bookingCode !== undefined ? params.bookingCode : existing.bookingCode,
    params.shareUrl !== undefined ? params.shareUrl : existing.shareUrl,
    params.bookingCodeStatus ?? existing.bookingCodeStatus,
    params.bookingCodeVerifiedAt !== undefined
      ? params.bookingCodeVerifiedAt
      : existing.bookingCodeVerifiedAt,
    params.bookingCodeError !== undefined ? params.bookingCodeError : existing.bookingCodeError,
    params.lastVerifiedAt ?? existing.lastVerifiedAt,
    params.id
  );
}

export function syncSportyBetSlipsSettlement(targetDateKey?: string): number {
  const slipRows = (
    targetDateKey
      ? db.prepare('SELECT * FROM sportybet_slips WHERE date_key = ?').all(targetDateKey)
      : db
          .prepare(
            "SELECT * FROM sportybet_slips WHERE settlement_status IN ('PENDING', 'PARTIALLY SETTLED', 'RESULT UNCONFIRMED') OR pending_leg_count > 0 OR settled_leg_count = 0"
          )
          .all()
  ) as Array<Record<string, unknown>>;

  if (slipRows.length === 0) return 0;

  const slips = slipRows.map(mapSlipRow);
  const dates = Array.from(new Set(slips.map((s) => s.dateKey)));
  const predMap = new Map<string, AnalyzedPrediction>();
  const selectPredsStmt = db.prepare('SELECT * FROM analyzed_predictions WHERE date_key = ?');
  for (const d of dates) {
    const rows = selectPredsStmt.all(d) as Array<Record<string, unknown>>;
    for (const row of rows) {
      const p = mapAnalyzedRow(row);
      predMap.set(p.id, p);
      // Composite fallback key by date + fixture + market + selection (latest revision overwrites earlier)
      const compKey = `${p.dateKey}::${p.fixtureKey}::${p.market}::${p.ourSelection}`;
      const prev = predMap.get(compKey);
      if (!prev || (p.revision ?? 1) >= (prev.revision ?? 1)) {
        predMap.set(compKey, p);
      }
    }
  }

  const now = new Date().toISOString();
  let updated = 0;
  const updateStmt = db.prepare(
    'UPDATE sportybet_slips SET selections_json = ?, settlement_status = ?, settled_at = ?, effective_settled_odds = ?, settled_leg_count = ?, pending_leg_count = ? WHERE id = ?'
  );

  for (const slip of slips) {
    const res = settleSlipFromPredictions(slip, predMap);
    const settledAt =
      slip.selections.length === 0
        ? null
        : res.settlementStatus !== 'PENDING' &&
            res.settlementStatus !== 'PARTIALLY SETTLED' &&
            res.settlementStatus !== 'RESULT UNCONFIRMED'
          ? slip.settledAt ?? now
          : slip.settledAt;
    const prevJson = JSON.stringify(slip.selections);
    const nextJson = JSON.stringify(res.updatedSelections);
    const changed =
      prevJson !== nextJson ||
      res.settlementStatus !== slip.settlementStatus ||
      res.settledLegCount !== (slip.settledLegCount ?? 0) ||
      res.pendingLegCount !== (slip.pendingLegCount ?? 0);

    if (changed) {
      updateStmt.run(
        nextJson,
        res.settlementStatus,
        settledAt,
        res.effectiveSettledOdds,
        res.settledLegCount,
        res.pendingLegCount,
        slip.id
      );
      updated++;
    }
  }
  return updated;
}

export function getSportyBetAllTimeHistory(): SportyBetHistoryResponse {
  const rows = db
    .prepare('SELECT * FROM sportybet_slips WHERE is_active = 1 ORDER BY date_key DESC, created_at DESC')
    .all() as Array<Record<string, unknown>>;

  const slips = rows
    .map(mapSlipRow)
    .filter((s) => s.selections.length > 0)
    .sort((a, b) => {
      if (b.dateKey !== a.dateKey) return b.dateKey.localeCompare(a.dateKey);
      return (CATEGORY_ORDER[a.category] ?? 9) - (CATEGORY_ORDER[b.category] ?? 9);
    });

  return {
    slips,
    totals: {
      totalTickets: slips.length,
      won: slips.filter((s) => s.settlementStatus === 'WON').length,
      lost: slips.filter((s) => s.settlementStatus === 'LOST').length,
      voided: slips.filter(
        (s) =>
          s.settlementStatus === 'VOID' ||
          s.settlementStatus === 'POSTPONED' ||
          s.settlementStatus === 'ABANDONED'
      ).length,
      partiallySettled: slips.filter((s) => s.settlementStatus === 'PARTIALLY SETTLED').length,
      pending: slips.filter((s) => s.settlementStatus === 'PENDING').length,
      unconfirmed: slips.filter((s) => s.settlementStatus === 'RESULT UNCONFIRMED').length,
    },
  };
}

export function getSportyBetPerformance(): SportyBetCategoryPerformanceRow[] {
  const rows = db
    .prepare('SELECT * FROM sportybet_slips WHERE is_active = 1 ORDER BY date_key DESC')
    .all() as Array<Record<string, unknown>>;
  const slips = rows.map(mapSlipRow);

  const categories: SlipCategory[] = [
    'BEST_SELECTIONS',
    'TWO_ODDS',
    'THREE_TO_SEVEN_ODDS',
    'TEN_ODDS',
    'MAXIMUM_ODDS',
  ];

  return categories.map((cat) => {
    const list = slips.filter((s) => s.category === cat && s.selections.length > 0);
    const won = list.filter((s) => s.settlementStatus === 'WON').length;
    const lost = list.filter((s) => s.settlementStatus === 'LOST').length;
    const voided = list.filter(
      (s) =>
        s.settlementStatus === 'VOID' ||
        s.settlementStatus === 'POSTPONED' ||
        s.settlementStatus === 'ABANDONED'
    ).length;
    const pending = list.filter((s) => s.settlementStatus === 'PENDING').length;
    const partiallySettled = list.filter((s) => s.settlementStatus === 'PARTIALLY SETTLED').length;
    const unconfirmed = list.filter((s) => s.settlementStatus === 'RESULT UNCONFIRMED').length;
    const settledNonVoid = won + lost;
    const winRate = settledNonVoid > 0 ? Number(((won / settledNonVoid) * 100).toFixed(1)) : null;

    const avgCombinedOdds = list.length
      ? Number((list.reduce((a, b) => a + b.combinedOdds, 0) / list.length).toFixed(2))
      : null;
    const avgEstProbability = list.length
      ? Number(((list.reduce((a, b) => a + b.estimatedProbability, 0) / list.length) * 100).toFixed(2))
      : null;

    const settledWithOdds = list.filter((s) => {
      const oddsUsed = s.effectiveSettledOdds ?? s.combinedOdds;
      return (s.settlementStatus === 'WON' || s.settlementStatus === 'LOST') && oddsUsed > 1;
    });
    let roiPercent: number | null = null;
    if (settledWithOdds.length > 0) {
      const profit = settledWithOdds.reduce((acc, s) => {
        const oddsUsed = s.effectiveSettledOdds ?? s.combinedOdds;
        return acc + (s.settlementStatus === 'WON' ? oddsUsed - 1 : -1);
      }, 0);
      roiPercent = Number(((profit / settledWithOdds.length) * 100).toFixed(1));
    }

    return {
      category: cat,
      categoryLabel: SPORTYBET_CATEGORY_META[cat].label,
      totalSlips: list.length,
      won,
      lost,
      voided,
      pending,
      partiallySettled,
      unconfirmed,
      winRate,
      avgCombinedOdds,
      avgEstProbability,
      roiPercent,
    };
  });
}

