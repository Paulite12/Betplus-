import type {
  AnalyzedPrediction,
  BookingCodeStatus,
  BoundSelectionApproval,
  CandidateEvaluationRecord,
  DailyReport,
  MarketRegistryRow,
  ModelValidationRegistryRow,
  ModelVersionInfo,
  OddsSnapshotRecord,
  PerformanceBreakdownRow,
  PerformanceSummary,
  PredictionStatus,
  RawPrediction,
  RejectedAlternativeRecord,
  ResultVerificationLog,
  ScanDiagnosticsReport,
  ScanLogEntry,
  SlipCategory,
  SourceCoverageReport,
  SportyBetApprovalStatus,
  SportyBetAvailabilityStatus,
  SportyBetCategoryPerformanceRow,
  SportyBetHistoryResponse,
  SportyBetRequestLog,
  SportyBetSelectionApproval,
  SportyBetSlip,
  SportyBetSlipSelection,
  SportyBetVerificationRecord,
  Stage4RiskProfile,
  Stage4TargetTier,
  Stage4Ticket,
  Stage4TicketLeg,
} from '../src/types/prediction';
import {
  formatLagosDisplayDate,
  getLagosDateKey,
  getLagosTimeMinutes,
  isFixtureAlreadyStarted,
} from './logic/marketMath';
import { computePerformanceSummary } from './logic/performanceAnalytics';
import {
  normalizeCodeOutcomeStatus,
  settleSlipFromPredictions,
} from './sportybet/slipBuilder';
import {
  ACTIVE_TICKET_SQL_FILTER,
  computeActiveTicketPerformance,
  computeActiveTicketSettlement,
  mapActiveTicketToHistorySlip,
  sortHistorySlipsNewestFirst,
} from './sportybet/ticketHistory';
import { isFinalPredictionStatus } from './engine/resultStatus';
import { buildScanDiagnostics } from './engine/scanDiagnostics';
import { ensureDurableJobsSchema } from './jobs/jobQueue';
import { runAllMigrationsWithLock } from './migrations/runner';
import { ensureStage4SchemaAndMigrate } from './migrations/stage4BetBuilder';

import { registerCalibrationInvalidationListener } from './engine/sourceCalibration';
import { isPostgresConfigured, postgresDb as db } from './postgresDb';
import { ACTIVE_MODEL_VERSION } from './modelVersion';
export { ACTIVE_MODEL_VERSION };
export { ACTIVE_POLICY_VERSION } from './migrations/stage4BetBuilder';

// Explicit column projections avoid SELECT * egress on wide JSON columns
const ANALYZED_COLUMNS = `id, date_key, fixture_key, sport, competition, fixture, home_team, away_team, start_time, market, our_selection, source_ids_json, source_names_json, source_attributions_json, odds, implied_probability, estimated_probability, expected_value, value_classification, confidence, decision, decision_reason, supporting_evidence_json, risk_factors_json, analytical_explanation, main_risk_warning, status, actual_score, settled_at, settlement_notes, model_version, created_at, source_agreement, methodology, alternative_markets_json, external_signals_json, model_evaluation_json, revision, is_latest_revision, evidence_level, tier, claim_verification_json, p_cons, ev_cons, uncertainty_low, uncertainty_high, kickoff_utc`;

const ANALYZED_PERF_COLUMNS = `id, date_key, sport, competition, market, source_names_json, odds, implied_probability, estimated_probability, expected_value, value_classification, confidence, decision, status, model_version, source_agreement, revision, is_latest_revision`;

// Lean projection for score settlement, slip syncing, and booking-code history (omits heavy narrative/JSON blobs)
const ANALYZED_SETTLEMENT_COLUMNS = `id, date_key, fixture_key, sport, competition, fixture, home_team, away_team, start_time, market, our_selection, source_ids_json, source_names_json, odds, implied_probability, estimated_probability, expected_value, value_classification, confidence, decision, status, actual_score, settled_at, settlement_notes, model_version, created_at, source_agreement, revision, is_latest_revision, evidence_level, tier, p_cons, ev_cons, uncertainty_low, uncertainty_high, kickoff_utc`;

const RAW_COLUMNS = `id, date_key, source_id, source_name, section_url, section_name, sport, competition, fixture, home_team, away_team, start_time, market, selection, odds, source_confidence, source_win_prob, extra_context_json, collected_at, is_duplicate, duplicate_of_id`;

const RAW_LIGHT_COLUMNS = `id, date_key, source_id, source_name, section_url, section_name, sport, competition, fixture, home_team, away_team, start_time, market, selection, odds, source_confidence, source_win_prob, collected_at, is_duplicate, duplicate_of_id`;

const PERFORMANCE_CACHE_TTL_MS = 2 * 60 * 1000;
const SPORTYBET_PERF_CACHE_TTL_MS = 2 * 60 * 1000;
const CALIBRATION_ROWS_CACHE_TTL_MS = 10 * 60 * 1000;
const DAILY_READ_CACHE_TTL_MS = 2 * 60 * 1000;
const DIAGNOSTICS_CACHE_TTL_MS = 5 * 60 * 1000;
const HISTORY_CACHE_TTL_MS = 2 * 60 * 1000;

let performanceCache: { data: PerformanceSummary; expiresAt: number } | null = null;
let sportyBetPerfCache: { data: SportyBetCategoryPerformanceRow[]; expiresAt: number } | null = null;
let calibrationRowsCache: { data: SettledCalibrationRow[]; expiresAt: number } | null = null;
const dailyAnalyzedCache = new Map<string, { data: AnalyzedPrediction[]; expiresAt: number }>();
const verificationsCache = new Map<string, { data: SportyBetVerificationRecord[]; expiresAt: number }>();
const scanDiagnosticsCache = new Map<string, { data: ScanDiagnosticsReport; expiresAt: number }>();
let historyCache: { data: SportyBetHistoryResponse; expiresAt: number } | null = null;

export function invalidatePerformanceCache(): void {
  performanceCache = null;
}

export function invalidateSportyBetPerformanceCache(): void {
  sportyBetPerfCache = null;
  historyCache = null;
}

export function invalidateSettledCalibrationRowsCache(): void {
  calibrationRowsCache = null;
}

export function invalidateDailyReadCaches(dateKey?: string): void {
  if (dateKey) {
    dailyAnalyzedCache.delete(dateKey);
    verificationsCache.delete(dateKey);
    scanDiagnosticsCache.delete(dateKey);
  } else {
    dailyAnalyzedCache.clear();
    verificationsCache.clear();
    scanDiagnosticsCache.clear();
  }
  historyCache = null;
}

registerCalibrationInvalidationListener(invalidateSettledCalibrationRowsCache);

function clampPagination(
  options?: { limit?: number; offset?: number },
  maxLimit: number = 1000
): { limit: number | null; offset: number } {
  const offset =
    typeof options?.offset === 'number' && Number.isFinite(options.offset)
      ? Math.max(0, Math.floor(options.offset))
      : 0;
  if (typeof options?.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0) {
    return { limit: Math.min(maxLimit, Math.floor(options.limit)), offset };
  }
  return { limit: null, offset };
}

let dbInitPromise: Promise<void> | null = null;

export async function initDatabase(): Promise<void> {
  if (!isPostgresConfigured()) return;
  if (dbInitPromise) return dbInitPromise;
  dbInitPromise = (async () => {
    await runAllMigrationsWithLock();
    const seedModelStmt = db.prepare(`
      INSERT OR IGNORE INTO model_versions (version, created_at, description, calibration_notes, parameters_json)
      VALUES (?, ?, ?, ?, ?)
    `);
    await seedModelStmt.run(
      ACTIVE_MODEL_VERSION,
      new Date().toISOString(),
      'Durable multi-sport quantitative evidence engine: strict team-identity canonicalization, source-only labelling for unsupported markets, PostgreSQL background jobs, single scheduling authority, and user-approved SportyBet slip generation.',
      'Classifies original markets using independently sourced statistical completeness, form/rating depth, market realism, expected value, and conflict checks; unsupported markets stay source-only.',
      JSON.stringify({
        minSampleForCalibration: 30,
        classificationTiers: ['VERY STRONG', 'STRONG', 'MODERATE', 'HIGH RISK', 'SOURCE ONLY', 'REJECTED'],
        sportybetEligibleTiers: ['VERY STRONG', 'STRONG', 'MODERATE'],
        scheduleCron: '0 7 * * *',
        resultsReviewCron: '0 23 * * *',
        timezone: 'Africa/Lagos',
      })
    );
  })().catch((err) => {
    dbInitPromise = null;
    throw err;
  });
  return dbInitPromise;
}

export async function getSetting(key: string, defaultValue: string): Promise<string> {
  const row = await db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : defaultValue;
}

export async function setSetting(key: string, value: string): Promise<void> {
  await db.prepare(
    `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value, new Date().toISOString());
}

export async function getSourceFingerprint(sourceId: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT fingerprint FROM source_fingerprints WHERE source_id = ?')
    .get(sourceId) as { fingerprint: string } | undefined;
  return row?.fingerprint ?? null;
}

export async function saveSourceFingerprint(sourceId: string, fingerprint: string): Promise<void> {
  await db.prepare(
    `INSERT INTO source_fingerprints (source_id, fingerprint, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(source_id) DO UPDATE SET fingerprint = excluded.fingerprint, updated_at = excluded.updated_at`
  ).run(sourceId, fingerprint, new Date().toISOString());
}

export async function insertScanLog(entry: Omit<ScanLogEntry, 'id'>): Promise<number> {
  const res = await db
    .prepare(
      `INSERT INTO scan_logs (run_id, date_key, trigger_type, status, started_at, finished_at, summary, details_json, error_message)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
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

export async function updateScanLog(
  id: number,
  updates: {
    status: ScanLogEntry['status'];
    finishedAt: string;
    summary: string;
    details: Record<string, unknown>;
    errorMessage: string | null;
  }
): Promise<void> {
  await db.prepare(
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

export async function getRecentScanLogs(limit: number = 40): Promise<ScanLogEntry[]> {
  const rows = await db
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

export async function getLastSuccessfulScanTime(): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT finished_at FROM scan_logs WHERE status IN ('COMPLETE', 'PARTIAL') AND trigger_type != 'RESULTS_CHECK' ORDER BY id DESC LIMIT 1`
    )
    .get() as { finished_at: string | null } | undefined;
  return row?.finished_at ?? null;
}

async function execChunkedInsert(
  prefixSql: string,
  rows: unknown[][],
  suffixSql = ''
): Promise<void> {
  if (rows.length === 0) return;
  const colCount = rows[0].length;
  const chunkSize = Math.max(1, Math.min(200, Math.floor(60_000 / Math.max(1, colCount))));
  const rowPlaceholder = `(${new Array(colCount).fill('?').join(', ')})`;

  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const valuesSql = new Array(chunk.length).fill(rowPlaceholder).join(', ');
    const flatParams: unknown[] = [];
    for (const row of chunk) {
      flatParams.push(...row);
    }
    await db.prepare(`${prefixSql} VALUES ${valuesSql} ${suffixSql}`).run(...flatParams);
  }
}

export async function saveDailySnapshot(params: {
  report: DailyReport;
  rawPredictions: RawPrediction[];
  analyzedPredictions: AnalyzedPrediction[];
}): Promise<void> {
  const { report, rawPredictions, analyzedPredictions } = params;

  await db.transaction(async () => {
    // Save/update daily report for this specific dateKey without ever touching other dates
    await db.prepare(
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

    // Batch upsert raw_predictions (deduplicated by id to keep Postgres conflict statements deterministic)
    const rawMap = new Map<string, RawPrediction>();
    for (const raw of rawPredictions) {
      if (!rawMap.has(raw.id)) rawMap.set(raw.id, raw);
    }
    const rawRows = Array.from(rawMap.values()).map((raw) => [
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
      raw.duplicateOfId,
    ]);
    await execChunkedInsert(
      `INSERT INTO raw_predictions (
        id, date_key, source_id, source_name, section_url, section_name,
        sport, competition, fixture, home_team, away_team, start_time,
        market, selection, odds, source_confidence, source_win_prob,
        extra_context_json, collected_at, is_duplicate, duplicate_of_id
      )`,
      rawRows,
      `ON CONFLICT(id) DO NOTHING`
    );

    // Immutable history: load all existing predictions for this date in one query, then batch revisions & inserts.
    const existingAll = (await db
      .prepare(
        `SELECT id, fixture_key, market, our_selection, model_version, status, start_time, revision
         FROM analyzed_predictions
         WHERE date_key = ?
         ORDER BY revision DESC`
      )
      .all(report.dateKey)) as Array<{
      id: string;
      fixture_key: string;
      market: string;
      our_selection: string;
      model_version: string;
      status: string;
      start_time: string;
      revision: number;
    }>;

    const existingByKey = new Map<string, typeof existingAll>();
    for (const row of existingAll) {
      const key = `${row.fixture_key}::${row.market}::${row.our_selection}`;
      const list = existingByKey.get(key) ?? [];
      list.push(row);
      existingByKey.set(key, list);
    }

    const nowDateKey = getLagosDateKey();
    const nowMinutesLagos = getLagosTimeMinutes();
    const idsToDemote: string[] = [];
    const analyzedInsertMap = new Map<string, unknown[]>();

    for (const pred of analyzedPredictions) {
      const lookupKey = `${pred.fixtureKey}::${pred.market}::${pred.ourSelection}`;
      const existingRows = existingByKey.get(lookupKey) ?? [];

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
        for (const r of existingRows) {
          idsToDemote.push(r.id);
        }
      }

      if (analyzedInsertMap.has(targetId)) continue;
      analyzedInsertMap.set(targetId, [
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
        pred.modelEvaluation ? JSON.stringify(pred.modelEvaluation) : null,
        targetRevision,
        1,
        pred.evidenceLevel ?? null,
        pred.tier ?? null,
        pred.claimVerification ? JSON.stringify(pred.claimVerification) : null,
        pred.pCons ?? null,
        pred.evCons ?? null,
        pred.uncertaintyLow ?? null,
        pred.uncertaintyHigh ?? null,
        pred.kickoffUtc ?? null,
      ]);
    }

    if (idsToDemote.length > 0) {
      const demoteChunkSize = 500;
      for (let i = 0; i < idsToDemote.length; i += demoteChunkSize) {
        const chunk = idsToDemote.slice(i, i + demoteChunkSize);
        const placeholders = new Array(chunk.length).fill('?').join(', ');
        await db
          .prepare(`UPDATE analyzed_predictions SET is_latest_revision = 0 WHERE id IN (${placeholders})`)
          .run(...chunk);
      }
    }

    await execChunkedInsert(
      `INSERT INTO analyzed_predictions (
        id, date_key, fixture_key, sport, competition, fixture,
        home_team, away_team, start_time, market, our_selection,
        source_ids_json, source_names_json, source_attributions_json,
        odds, implied_probability, estimated_probability, expected_value,
        value_classification, confidence, decision, decision_reason,
        supporting_evidence_json, risk_factors_json, analytical_explanation, main_risk_warning,
        status, actual_score, settled_at, settlement_notes, model_version, created_at,
        source_agreement, methodology, alternative_markets_json, external_signals_json,
        model_evaluation_json, revision, is_latest_revision,
        evidence_level, tier, claim_verification_json, p_cons, ev_cons,
        uncertainty_low, uncertainty_high, kickoff_utc
      )`,
      Array.from(analyzedInsertMap.values()),
      `ON CONFLICT(id) DO NOTHING`
    );

    const counts = await db
      .prepare(
        `SELECT
          SUM(CASE WHEN decision = 'PUBLISHED' THEN 1 ELSE 0 END) AS pub,
          SUM(CASE WHEN decision = 'RISKY' THEN 1 ELSE 0 END) AS risky,
          SUM(CASE WHEN decision = 'REJECTED' THEN 1 ELSE 0 END) AS rej
         FROM analyzed_predictions WHERE date_key = ? AND is_latest_revision = 1`
      )
      .get(report.dateKey) as { pub: number | null; risky: number | null; rej: number | null };

    await db.prepare(
      `UPDATE daily_reports SET total_published = ?, total_risky = ?, total_rejected = ? WHERE date_key = ?`
    ).run(counts.pub ?? 0, counts.risky ?? 0, counts.rej ?? 0, report.dateKey);

  });
  invalidatePerformanceCache();
  invalidateDailyReadCaches(report.dateKey);
  await checkpointWal();
}

export async function checkpointWal(): Promise<void> {
  // PostgreSQL manages WAL checkpoints automatically; there is no per-request checkpoint.
}

export async function getDailyReport(dateKey: string): Promise<DailyReport | null> {
  const row = await db
    .prepare('SELECT * FROM daily_reports WHERE date_key = ?')
    .get(dateKey) as Record<string, unknown> | undefined;
  if (!row) return null;
  const sourceOnlyRow = await db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM analyzed_predictions
       WHERE date_key = ? AND is_latest_revision = 1 AND decision = 'SOURCE_ONLY'`
    )
    .get(dateKey) as { cnt?: number | string } | undefined;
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
    totalSourceOnly: Number(sourceOnlyRow?.cnt ?? 0),
    sportsCovered: JSON.parse(String(row.sports_covered_json || '[]')),
    coverageReports: JSON.parse(String(row.coverage_reports_json || '[]')) as SourceCoverageReport[],
    regressionAlerts: JSON.parse(String(row.regression_alerts_json || '[]')) as string[],
  };
}

export async function listArchiveDates(): Promise<Array<{
  dateKey: string;
  displayDate: string;
  publishedAt: string;
  status: string;
  totalPublished: number;
  totalRisky: number;
  totalRejected: number;
  totalSourceOnly: number;
  sportsCovered: string[];
}>> {
  const rows = await db
    .prepare(
      `SELECT dr.date_key, dr.display_date, dr.published_at, dr.status,
              dr.total_published, dr.total_risky, dr.total_rejected, dr.sports_covered_json,
              COALESCE(so.source_only_count, 0) AS total_source_only
       FROM daily_reports dr
       LEFT JOIN (
         SELECT date_key, COUNT(*) AS source_only_count
         FROM analyzed_predictions
         WHERE is_latest_revision = 1 AND decision = 'SOURCE_ONLY'
         GROUP BY date_key
       ) so ON so.date_key = dr.date_key
       ORDER BY dr.date_key DESC`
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
    totalSourceOnly: Number(r.total_source_only ?? 0),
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
    decisionReason: String(r.decision_reason ?? ''),
    supportingEvidence: JSON.parse(String(r.supporting_evidence_json || '[]')),
    riskFactors: JSON.parse(String(r.risk_factors_json || '[]')),
    analyticalExplanation: String(r.analytical_explanation ?? ''),
    mainRiskWarning: String(r.main_risk_warning ?? ''),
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
    modelEvaluation: (() => {
      if (!r.model_evaluation_json) return undefined;
      try {
        return JSON.parse(String(r.model_evaluation_json));
      } catch {
        return undefined;
      }
    })(),
    revision: Number(r.revision ?? 1),
    isLatestRevision: Number(r.is_latest_revision ?? 1) === 1,
    evidenceLevel: (r.evidence_level ? String(r.evidence_level) : undefined) as AnalyzedPrediction['evidenceLevel'],
    tier: (r.tier ? String(r.tier) : undefined) as AnalyzedPrediction['tier'],
    claimVerification: (() => {
      if (!r.claim_verification_json) return undefined;
      try {
        return JSON.parse(String(r.claim_verification_json));
      } catch {
        return undefined;
      }
    })(),
    pCons: r.p_cons !== null && r.p_cons !== undefined ? Number(r.p_cons) : null,
    evCons: r.ev_cons !== null && r.ev_cons !== undefined ? Number(r.ev_cons) : null,
    uncertaintyLow:
      r.uncertainty_low !== null && r.uncertainty_low !== undefined ? Number(r.uncertainty_low) : null,
    uncertaintyHigh:
      r.uncertainty_high !== null && r.uncertainty_high !== undefined ? Number(r.uncertainty_high) : null,
    kickoffUtc: r.kickoff_utc ? String(r.kickoff_utc) : null,
  };
}

export async function getAnalyzedPredictionsByDate(
  dateKey: string,
  options?: { limit?: number; offset?: number; forceRefresh?: boolean }
): Promise<AnalyzedPrediction[]> {
  const { limit, offset } = clampPagination(options, 1000);
  const canUseCache = limit === null && offset === 0 && !options?.forceRefresh;
  if (canUseCache) {
    const cached = dailyAnalyzedCache.get(dateKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.data;
    }
  }
  const baseSql = `SELECT ${ANALYZED_COLUMNS} FROM analyzed_predictions WHERE date_key = ? AND is_latest_revision = 1 ORDER BY
     CASE decision WHEN 'PUBLISHED' THEN 1 WHEN 'RISKY' THEN 2 WHEN 'SOURCE_ONLY' THEN 3 ELSE 4 END,
     estimated_probability DESC, start_time ASC`;
  const rows = (
    limit !== null
      ? await db.prepare(`${baseSql} LIMIT ? OFFSET ?`).all(dateKey, limit, offset)
      : await db.prepare(baseSql).all(dateKey)
  ) as Array<Record<string, unknown>>;
  const mapped = rows.map(mapAnalyzedRow);
  if (canUseCache) {
    if (dailyAnalyzedCache.size > 15) dailyAnalyzedCache.clear();
    dailyAnalyzedCache.set(dateKey, {
      data: mapped,
      expiresAt: Date.now() + DAILY_READ_CACHE_TTL_MS,
    });
  }
  return mapped;
}

export async function getRawCountsBySource(dateKey: string): Promise<Record<string, number>> {
  const rows = (await db
    .prepare(
      `SELECT source_id, COUNT(*) AS cnt FROM raw_predictions WHERE date_key = ? GROUP BY source_id`
    )
    .all(dateKey)) as Array<{ source_id?: string; cnt?: number | string }>;
  const counts: Record<string, number> = {};
  for (const r of rows) {
    if (r.source_id) {
      counts[String(r.source_id)] = Number(r.cnt ?? 0);
    }
  }
  return counts;
}

export async function getRawPredictionsByDate(
  dateKey: string,
  options?: { limit?: number; offset?: number; includeExtraContext?: boolean }
): Promise<RawPrediction[]> {
  const { limit, offset } = clampPagination(options, 2000);
  const cols = options?.includeExtraContext === false ? RAW_LIGHT_COLUMNS : RAW_COLUMNS;
  const baseSql = `SELECT ${cols} FROM raw_predictions WHERE date_key = ? ORDER BY source_id, sport, start_time`;
  const rows = (
    limit !== null
      ? await db.prepare(`${baseSql} LIMIT ? OFFSET ?`).all(dateKey, limit, offset)
      : await db.prepare(baseSql).all(dateKey)
  ) as Array<Record<string, unknown>>;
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
    extraContext:
      options?.includeExtraContext === false
        ? {}
        : JSON.parse(String(r.extra_context_json || '{}')),
    collectedAt: String(r.collected_at),
    isDuplicate: Number(r.is_duplicate) === 1,
    duplicateOfId: r.duplicate_of_id ? String(r.duplicate_of_id) : null,
  }));
}

export async function getPendingPredictionsForSettlement(dateKey?: string): Promise<AnalyzedPrediction[]> {
  if (isPostgresConfigured()) {
    await ensureStage4SchemaAndMigrate();
  }
  const ticketLegClause = `id IN (SELECT DISTINCT prediction_id FROM betpulse_ticket_legs WHERE prediction_id IS NOT NULL AND prediction_id != '')`;
  const sql = dateKey
    ? `SELECT ${ANALYZED_SETTLEMENT_COLUMNS} FROM analyzed_predictions WHERE (decision IN ('PUBLISHED', 'RISKY') OR ${ticketLegClause}) AND status IN ('PENDING', 'RESULT UNCONFIRMED') AND date_key = ?`
    : `SELECT ${ANALYZED_SETTLEMENT_COLUMNS} FROM analyzed_predictions WHERE (decision IN ('PUBLISHED', 'RISKY') OR ${ticketLegClause}) AND status IN ('PENDING', 'RESULT UNCONFIRMED')`;
  const rows = (dateKey ? await db.prepare(sql).all(dateKey) : await db.prepare(sql).all()) as Array<
    Record<string, unknown>
  >;
  return rows.map(mapAnalyzedRow);
}

export async function getSportyBetEventIdsByPredictionIds(
  predictionIds: string[]
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!isPostgresConfigured() || predictionIds.length === 0) return result;
  await ensureStage4SchemaAndMigrate();
  const uniqueIds = Array.from(new Set(predictionIds.filter(Boolean)));
  const chunkSize = 200;
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    const legRows = (await db
      .prepare(
        `SELECT DISTINCT prediction_id, sportybet_event_id
         FROM betpulse_ticket_legs
         WHERE prediction_id IN (${placeholders})
           AND sportybet_event_id IS NOT NULL AND sportybet_event_id != ''`
      )
      .all(...chunk)) as Array<{ prediction_id: string; sportybet_event_id: string }>;
    for (const r of legRows) {
      if (r.prediction_id && r.sportybet_event_id && !result.has(r.prediction_id)) {
        result.set(String(r.prediction_id), String(r.sportybet_event_id));
      }
    }
    const missing = chunk.filter((id) => !result.has(id));
    if (missing.length > 0) {
      const mPlaceholders = missing.map(() => '?').join(',');
      const verRows = (await db
        .prepare(
          `SELECT DISTINCT prediction_id, sportybet_event_id
           FROM sportybet_verifications
           WHERE prediction_id IN (${mPlaceholders})
             AND sportybet_event_id IS NOT NULL AND sportybet_event_id != ''`
        )
        .all(...missing)) as Array<{ prediction_id: string; sportybet_event_id: string }>;
      for (const r of verRows) {
        if (r.prediction_id && r.sportybet_event_id && !result.has(r.prediction_id)) {
          result.set(String(r.prediction_id), String(r.sportybet_event_id));
        }
      }
    }
  }
  return result;
}

export async function getPendingRejectedBenchmarkPredictions(dateKey?: string): Promise<AnalyzedPrediction[]> {
  const sql = dateKey
    ? `SELECT ${ANALYZED_SETTLEMENT_COLUMNS} FROM analyzed_predictions WHERE decision = 'REJECTED' AND status = 'PENDING' AND date_key = ?`
    : `SELECT ${ANALYZED_SETTLEMENT_COLUMNS} FROM analyzed_predictions WHERE decision = 'REJECTED' AND status = 'PENDING'`;
  const rows = (dateKey ? await db.prepare(sql).all(dateKey) : await db.prepare(sql).all()) as Array<
    Record<string, unknown>
  >;
  return rows.map(mapAnalyzedRow);
}

export async function settlePredictionRecord(params: {
  id: string;
  status: PredictionStatus;
  actualScore: string | null;
  settlementNotes: string;
  provider: string;
  dateKey: string;
  fixture: string;
}): Promise<void> {
  const now = new Date().toISOString();
  await db.prepare(
    `UPDATE analyzed_predictions
     SET status = ?, actual_score = COALESCE(?, actual_score),
         settled_at = CASE WHEN ? = 1 THEN COALESCE(settled_at, ?) ELSE NULL END,
         settlement_notes = ?
     WHERE id = ?`
  ).run(
    params.status,
    params.actualScore,
    isFinalPredictionStatus(params.status) ? 1 : 0,
    now,
    params.settlementNotes,
    params.id
  );

  await db.prepare(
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
  invalidatePerformanceCache();
  invalidateSettledCalibrationRowsCache();
  invalidateDailyReadCaches(params.dateKey);
}

export async function getRecentResultLogs(limit: number = 50): Promise<ResultVerificationLog[]> {
  const rows = await db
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

export async function getModelVersions(): Promise<ModelVersionInfo[]> {
  const rows = await db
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

export async function getPerformanceSummary(options?: {
  forceRefresh?: boolean;
}): Promise<PerformanceSummary> {
  if (!options?.forceRefresh && performanceCache && Date.now() < performanceCache.expiresAt) {
    return performanceCache.data;
  }

  // Single source of truth: exclude pre-current model versions from active performance reports.
  // Use lean column projection without heavy narrative/evidence JSON blobs.
  const [allRows, allRevisionRows] = await Promise.all([
    db
      .prepare(
        `SELECT ${ANALYZED_PERF_COLUMNS} FROM analyzed_predictions
         WHERE is_latest_revision = 1 AND model_version = ?
         ORDER BY date_key DESC`
      )
      .all(ACTIVE_MODEL_VERSION) as Promise<Array<Record<string, unknown>>>,
    db
      .prepare(
        `SELECT ${ANALYZED_PERF_COLUMNS} FROM analyzed_predictions
         WHERE decision = 'PUBLISHED' AND model_version = ?
         ORDER BY date_key DESC`
      )
      .all(ACTIVE_MODEL_VERSION) as Promise<Array<Record<string, unknown>>>,
  ]);
  const allItems = allRows.map(mapAnalyzedRow);
  const allRevisionItems = allRevisionRows.map(mapAnalyzedRow);

  const summary = computePerformanceSummary(allItems, allRevisionItems);
  performanceCache = { data: summary, expiresAt: Date.now() + PERFORMANCE_CACHE_TTL_MS };
  return summary;
}

export type SettledCalibrationRow = Pick<
  AnalyzedPrediction,
  'id' | 'dateKey' | 'sourceIds' | 'sport' | 'competition' | 'market' | 'ourSelection' | 'odds' | 'status' | 'settledAt'
> & { isBackfilled?: boolean };

export async function getSettledPredictionsForCalibration(options?: {
  forceRefresh?: boolean;
}): Promise<SettledCalibrationRow[]> {
  if (
    !options?.forceRefresh &&
    calibrationRowsCache &&
    Date.now() < calibrationRowsCache.expiresAt
  ) {
    return calibrationRowsCache.data;
  }

  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = (await db
      .prepare(
        `SELECT id, date_key, source_ids_json, sport, competition, market, our_selection, odds, status, settled_at,
                COALESCE(is_backfilled, 0) AS is_backfilled
         FROM analyzed_predictions
         WHERE status IN ('WON', 'LOST') AND is_latest_revision = 1`
      )
      .all()) as Array<Record<string, unknown>>;
  } catch {
    // Backward compatibility before backfill audit migration has run
    rows = (await db
      .prepare(
        `SELECT id, date_key, source_ids_json, sport, competition, market, our_selection, odds, status, settled_at
         FROM analyzed_predictions
         WHERE status IN ('WON', 'LOST') AND is_latest_revision = 1`
      )
      .all()) as Array<Record<string, unknown>>;
  }

  const mapped = rows.map((r) => {
    let sourceIds: AnalyzedPrediction['sourceIds'] = [];
    try {
      const parsed = JSON.parse(String(r.source_ids_json || '[]'));
      if (Array.isArray(parsed)) {
        sourceIds = parsed.map((s) => String(s)).filter(Boolean) as AnalyzedPrediction['sourceIds'];
      }
    } catch {
      sourceIds = [];
    }
    return {
      id: String(r.id),
      dateKey: String(r.date_key),
      sourceIds,
      sport: String(r.sport || ''),
      competition: String(r.competition || ''),
      market: String(r.market || ''),
      ourSelection: String(r.our_selection || ''),
      odds: r.odds !== null && r.odds !== undefined ? Number(r.odds) : null,
      status: String(r.status) as AnalyzedPrediction['status'],
      settledAt: r.settled_at ? String(r.settled_at) : null,
      isBackfilled: Number(r.is_backfilled ?? 0) === 1,
    };
  });
  calibrationRowsCache = { data: mapped, expiresAt: Date.now() + CALIBRATION_ROWS_CACHE_TTL_MS };
  return mapped;
}

export async function getSettledPredictionsForLift(): Promise<
  Array<{
    id: string;
    sourceIds: string[];
    decision: string;
    estimatedProbability: number | null;
    odds: number | null;
    status: string;
    isBackfilled: boolean;
  }>
> {
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = (await db
      .prepare(
        `SELECT id, source_ids_json, decision, estimated_probability, odds, status,
                COALESCE(is_backfilled, 0) AS is_backfilled
         FROM analyzed_predictions
         WHERE status IN ('WON', 'LOST') AND is_latest_revision = 1`
      )
      .all()) as Array<Record<string, unknown>>;
  } catch {
    rows = (await db
      .prepare(
        `SELECT id, source_ids_json, decision, estimated_probability, odds, status
         FROM analyzed_predictions
         WHERE status IN ('WON', 'LOST') AND is_latest_revision = 1`
      )
      .all()) as Array<Record<string, unknown>>;
  }

  return rows.map((r) => {
    let sourceIds: string[] = [];
    try {
      const parsed = JSON.parse(String(r.source_ids_json || '[]'));
      if (Array.isArray(parsed)) {
        sourceIds = parsed.map((s) => String(s)).filter(Boolean);
      }
    } catch {
      sourceIds = [];
    }
    const probNum =
      r.estimated_probability !== null && r.estimated_probability !== undefined
        ? Number(r.estimated_probability)
        : null;
    const oddsNum =
      r.odds !== null && r.odds !== undefined ? Number(r.odds) : null;
    return {
      id: String(r.id),
      sourceIds,
      decision: String(r.decision || ''),
      estimatedProbability: probNum !== null && Number.isFinite(probNum) ? probNum : null,
      odds: oddsNum !== null && Number.isFinite(oddsNum) && oddsNum > 1 ? oddsNum : null,
      status: String(r.status || ''),
      isBackfilled: Number(r.is_backfilled ?? 0) === 1,
    };
  });
}

export async function getHistoricalCalibrationAdjustments(): Promise<Map<string, number>> {
  const rows = await db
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

export async function maybeRecordCalibrationSnapshot(): Promise<void> {
  const perf = await getPerformanceSummary();
  if (!perf.learningInsights.sampleSizeSufficient) return;
  const settled = perf.overall.settledNonVoid;
  const versionId = `${ACTIVE_MODEL_VERSION}+cal-${settled}`;
  const notes = perf.learningInsights.recommendations.join(' ');
  await db.prepare(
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

export async function insertSportyBetRequestLog(entry: {
  dateKey: string;
  operation: string;
  endpoint: string;
  status: 'OK' | 'FAILED';
  httpStatus: number | null;
  bizCode: number | null;
  message: string;
}): Promise<void> {
  await db.prepare(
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

export async function getRecentSportyBetRequestLogs(limit: number = 60): Promise<SportyBetRequestLog[]> {
  const rows = await db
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

let sportyBetVerifMetaColumnsEnsured = false;
async function ensureSportyBetVerificationMetaColumns(): Promise<void> {
  if (sportyBetVerifMetaColumnsEnsured || !isPostgresConfigured()) return;
  const stmts = [
    `ALTER TABLE sportybet_verifications ADD COLUMN IF NOT EXISTS not_found_reason_code TEXT`,
    `ALTER TABLE sportybet_verifications ADD COLUMN IF NOT EXISTS market_margin DOUBLE PRECISION`,
    `ALTER TABLE sportybet_verifications ADD COLUMN IF NOT EXISTS expected_return_per_100 DOUBLE PRECISION`,
    `ALTER TABLE sportybet_verifications ADD COLUMN IF NOT EXISTS market_probability DOUBLE PRECISION`,
    `ALTER TABLE sportybet_verifications ADD COLUMN IF NOT EXISTS market_uncertainty DOUBLE PRECISION`,
    `ALTER TABLE sportybet_verifications ADD COLUMN IF NOT EXISTS push_probability DOUBLE PRECISION`,
    `ALTER TABLE sportybet_verifications ADD COLUMN IF NOT EXISTS de_vig_method TEXT`,
    `ALTER TABLE sportybet_verifications ADD COLUMN IF NOT EXISTS exact_book_de_vig INTEGER`,
  ];
  for (const sql of stmts) {
    await db.exec(sql).catch(() => {});
  }
  sportyBetVerifMetaColumnsEnsured = true;
}

export async function saveSportyBetVerifications(
  dateKey: string,
  records: SportyBetVerificationRecord[]
): Promise<void> {
  if (records.length === 0) return;
  await ensureSportyBetVerificationMetaColumns();
  await db.transaction(async () => {
    const deduped = new Map<string, SportyBetVerificationRecord>();
    for (const r of records) {
      deduped.set(`${dateKey}::${r.predictionId}`, r);
    }
    const verifRows = Array.from(deduped.values()).map((r) => [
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
      r.verifiedAt,
      r.notFoundReasonCode ?? null,
      r.marketMargin ?? null,
      r.expectedReturnPer100 ?? null,
      r.marketProbability ?? null,
      r.marketUncertainty ?? null,
      r.pushProbability ?? null,
      r.deVigMethod ?? null,
      r.exactBookDeVig === undefined ? null : r.exactBookDeVig ? 1 : 0,
    ]);

    await execChunkedInsert(
      `INSERT INTO sportybet_verifications (
        id, date_key, prediction_id, fixture, sport, competition, start_time, market, selection,
        source_odds, sportybet_event_id, sportybet_home_team, sportybet_away_team, sportybet_start_time,
        sportybet_market_id, sportybet_market_desc, sportybet_specifier, sportybet_outcome_id,
        sportybet_outcome_desc, sportybet_odds, odds_delta_percent, match_confidence, match_details,
        availability_status, notes, verified_at,
        not_found_reason_code, market_margin, expected_return_per_100, market_probability,
        market_uncertainty, push_probability, de_vig_method, exact_book_de_vig
      )`,
      verifRows,
      `ON CONFLICT(date_key, prediction_id) DO UPDATE SET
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
        verified_at = excluded.verified_at,
        not_found_reason_code = excluded.not_found_reason_code,
        market_margin = excluded.market_margin,
        expected_return_per_100 = excluded.expected_return_per_100,
        market_probability = excluded.market_probability,
        market_uncertainty = excluded.market_uncertainty,
        push_probability = excluded.push_probability,
        de_vig_method = excluded.de_vig_method,
        exact_book_de_vig = excluded.exact_book_de_vig`
    );
  });
  invalidateDailyReadCaches(dateKey);
  await checkpointWal();
}

export async function getSportyBetVerificationsByDate(
  dateKey: string,
  options?: { forceRefresh?: boolean }
): Promise<SportyBetVerificationRecord[]> {
  if (!options?.forceRefresh) {
    const cached = verificationsCache.get(dateKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.data;
    }
  }
  await ensureSportyBetVerificationMetaColumns();
  const rows = await db
    .prepare('SELECT * FROM sportybet_verifications WHERE date_key = ? ORDER BY availability_status, sport, start_time')
    .all(dateKey) as Array<Record<string, unknown>>;

  const mapped = rows.map((r) => {
    const marketProb =
      r.market_probability !== null && r.market_probability !== undefined
        ? Number(r.market_probability)
        : null;
    const marketUnc =
      r.market_uncertainty !== null && r.market_uncertainty !== undefined
        ? Number(r.market_uncertainty)
        : null;
    const marketPCons =
      marketProb !== null && marketUnc !== null
        ? Number(Math.max(0.01, Math.min(0.98, marketProb - marketUnc)).toFixed(4))
        : null;
    const pushProb =
      r.push_probability !== null && r.push_probability !== undefined
        ? Number(r.push_probability)
        : null;
    return {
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
      notFoundReasonCode: r.not_found_reason_code
        ? (String(r.not_found_reason_code) as SportyBetVerificationRecord['notFoundReasonCode'])
        : null,
      marketProbability: marketProb,
      marketUncertainty: marketUnc,
      marketPCons,
      marketMargin:
        r.market_margin !== null && r.market_margin !== undefined ? Number(r.market_margin) : null,
      expectedReturnPer100:
        r.expected_return_per_100 !== null && r.expected_return_per_100 !== undefined
          ? Number(r.expected_return_per_100)
          : null,
      pushProbability: pushProb,
      deVigMethod: r.de_vig_method
        ? (String(r.de_vig_method) as SportyBetVerificationRecord['deVigMethod'])
        : null,
      exactBookDeVig:
        r.exact_book_de_vig !== null && r.exact_book_de_vig !== undefined
          ? Number(r.exact_book_de_vig) === 1
          : undefined,
      probabilitySource: marketProb !== null ? ('MARKET_BASED' as const) : undefined,
      blendWeight: marketProb !== null ? 0 : null,
      expectedLossRate:
        marketPCons !== null
          ? Number(Math.max(0, Math.min(1, 1 - marketPCons - (pushProb ?? 0))).toFixed(4))
          : null,
      notes: String(r.notes),
      verifiedAt: String(r.verified_at),
    };
  });
  if (verificationsCache.size > 15) verificationsCache.clear();
  verificationsCache.set(dateKey, {
    data: mapped,
    expiresAt: Date.now() + DAILY_READ_CACHE_TTL_MS,
  });
  return mapped;
}

export async function getSportyBetApprovalsByDate(
  dateKey: string
): Promise<Map<string, SportyBetSelectionApproval>> {
  await ensureDurableJobsSchema();
  const rows = (await db
    .prepare('SELECT * FROM sportybet_approvals WHERE date_key = ?')
    .all(dateKey)) as Array<Record<string, unknown>>;
  const map = new Map<string, SportyBetSelectionApproval>();
  for (const r of rows) {
    const predictionId = String(r.prediction_id);
    map.set(predictionId, {
      dateKey: String(r.date_key),
      predictionId,
      approvalStatus: r.approval_status as SportyBetApprovalStatus,
      note: r.note ? String(r.note) : null,
      updatedAt: String(r.updated_at),
    });
  }
  return map;
}

export async function setSportyBetSelectionApproval(params: {
  dateKey: string;
  predictionId: string;
  approvalStatus: SportyBetApprovalStatus;
  note?: string | null;
}): Promise<SportyBetSelectionApproval> {
  await ensureDurableJobsSchema();
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO sportybet_approvals (date_key, prediction_id, approval_status, note, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(date_key, prediction_id) DO UPDATE SET
         approval_status = excluded.approval_status,
         note = excluded.note,
         updated_at = excluded.updated_at`
    )
    .run(params.dateKey, params.predictionId, params.approvalStatus, params.note ?? null, now);

  return {
    dateKey: params.dateKey,
    predictionId: params.predictionId,
    approvalStatus: params.approvalStatus,
    note: params.note ?? null,
    updatedAt: now,
  };
}

export async function batchSetSportyBetApprovals(params: {
  dateKey: string;
  items: Array<{ predictionId: string; approvalStatus: SportyBetApprovalStatus; note?: string | null }>;
}): Promise<SportyBetSelectionApproval[]> {
  await ensureDurableJobsSchema();
  const now = new Date().toISOString();
  const saved: SportyBetSelectionApproval[] = [];
  await db.transaction(async () => {
    const stmt = db.prepare(
      `INSERT INTO sportybet_approvals (date_key, prediction_id, approval_status, note, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(date_key, prediction_id) DO UPDATE SET
         approval_status = excluded.approval_status,
         note = excluded.note,
         updated_at = excluded.updated_at`
    );
    for (const item of params.items) {
      await stmt.run(params.dateKey, item.predictionId, item.approvalStatus, item.note ?? null, now);
      saved.push({
        dateKey: params.dateKey,
        predictionId: item.predictionId,
        approvalStatus: item.approvalStatus,
        note: item.note ?? null,
        updatedAt: now,
      });
    }
  });
  return saved;
}

export async function getNextSlipVersionMap(dateKey: string): Promise<Partial<Record<SlipCategory, number>>> {
  const rows = await db
    .prepare('SELECT category, MAX(version) as max_v FROM sportybet_slips WHERE date_key = ? GROUP BY category')
    .all(dateKey) as Array<{ category: SlipCategory; max_v: number }>;
  const map: Partial<Record<SlipCategory, number>> = {};
  for (const r of rows) {
    map[r.category] = Number(r.max_v) + 1;
  }
  return map;
}

export async function saveSportyBetSlipsVersioned(slips: SportyBetSlip[]): Promise<void> {
  if (slips.length === 0) return;
  await db.transaction(async () => {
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
      await deactivateStmt.run(s.dateKey, s.category);
      await insertStmt.run(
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
  });
  await checkpointWal();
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
    selections: JSON.parse(String(r.selections_json || '[]')) as SportyBetSlipSelection[],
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

export async function getActiveSportyBetSlipsByDate(dateKey: string): Promise<SportyBetSlip[]> {
  const rows = await db
    .prepare('SELECT * FROM sportybet_slips WHERE date_key = ? AND is_active = 1')
    .all(dateKey) as Array<Record<string, unknown>>;
  return rows
    .map(mapSlipRow)
    .sort((a, b) => (CATEGORY_ORDER[a.category] ?? 9) - (CATEGORY_ORDER[b.category] ?? 9));
}

export async function getSportyBetSlipHistoryByDate(dateKey: string): Promise<SportyBetSlip[]> {
  const rows = await db
    .prepare('SELECT * FROM sportybet_slips WHERE date_key = ? ORDER BY version DESC, created_at DESC')
    .all(dateKey) as Array<Record<string, unknown>>;
  return rows.map(mapSlipRow);
}

export async function getSportyBetSlipById(id: string): Promise<SportyBetSlip | null> {
  const row = await db
    .prepare('SELECT * FROM sportybet_slips WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapSlipRow(row) : null;
}

export async function updateSportyBetSlipFields(params: {
  id: string;
  status?: SportyBetSlip['status'];
  combinedOdds?: number;
  selections?: SportyBetSlipSelection[];
  bookingCode?: string | null;
  shareUrl?: string | null;
  bookingCodeStatus?: BookingCodeStatus;
  bookingCodeVerifiedAt?: string | null;
  bookingCodeError?: string | null;
  lastVerifiedAt?: string;
}): Promise<void> {
  const existing = await getSportyBetSlipById(params.id);
  if (!existing) return;
  await db.prepare(
    `UPDATE sportybet_slips SET
      status = ?,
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
    params.status ?? existing.status,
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

export async function syncSportyBetSlipsSettlement(targetDateKey?: string): Promise<number> {
  const slipRows = (
    targetDateKey
      ? await db.prepare('SELECT * FROM sportybet_slips WHERE date_key = ?').all(targetDateKey)
      : await db
          .prepare(
            `SELECT * FROM sportybet_slips
             WHERE (is_active = 1 OR (booking_code IS NOT NULL AND booking_code != ''))
               AND (
                 settlement_status NOT IN ('WON', 'LOST')
                 OR (settlement_status = 'LOST' AND pending_leg_count > 0)
               )`
          )
          .all()
  ) as Array<Record<string, unknown>>;

  if (slipRows.length === 0) return 0;

  const slips = slipRows.map(mapSlipRow);
  const dates = Array.from(new Set(slips.map((s) => s.dateKey)));
  const predMap = new Map<string, AnalyzedPrediction>();
  for (const d of dates) {
    // Load ALL revisions using lean settlement columns (omits heavy narrative/JSON blobs).
    const allRevisionRows = (await db
      .prepare(
        `SELECT ${ANALYZED_SETTLEMENT_COLUMNS} FROM analyzed_predictions WHERE date_key = ? ORDER BY revision ASC`
      )
      .all(d)) as Array<Record<string, unknown>>;
    for (const row of allRevisionRows) {
      const p = mapAnalyzedRow(row);
      predMap.set(p.id, p);
    }
  }

  const now = new Date().toISOString();
  let updated = 0;
  const updateStmt = db.prepare(
    'UPDATE sportybet_slips SET selections_json = ?, settlement_status = ?, settled_at = ?, effective_settled_odds = ?, settled_leg_count = ?, pending_leg_count = ? WHERE id = ?'
  );

  for (const slip of slips) {
    const res = settleSlipFromPredictions(slip, predMap);
    const isSettledOutcome = res.settlementStatus === 'WON' || res.settlementStatus === 'LOST';
    const settledAt =
      slip.selections.length === 0
        ? null
        : isSettledOutcome
          ? slip.settledAt ?? now
          : null;
    await updateStmt.run(
      JSON.stringify(res.updatedSelections),
      res.settlementStatus,
      settledAt,
      res.effectiveSettledOdds,
      res.settledLegCount,
      res.pendingLegCount,
      slip.id
    );
    if (
      res.settlementStatus !== slip.settlementStatus ||
      res.settledLegCount !== (slip.settledLegCount ?? 0) ||
      res.pendingLegCount !== (slip.pendingLegCount ?? 0)
    ) {
      updated++;
    }
  }
  return updated;
}

async function loadPredictionsMapForDates(
  dates: string[]
): Promise<Map<string, AnalyzedPrediction>> {
  const predMap = new Map<string, AnalyzedPrediction>();
  if (dates.length === 0) return predMap;
  const uniqueDates = Array.from(new Set(dates));
  const placeholders = uniqueDates.map(() => '?').join(', ');
  const allRevisionRows = (await db
    .prepare(
      `SELECT ${ANALYZED_SETTLEMENT_COLUMNS} FROM analyzed_predictions
       WHERE date_key IN (${placeholders})
       ORDER BY date_key ASC, revision ASC`
    )
    .all(...uniqueDates)) as Array<Record<string, unknown>>;
  for (const row of allRevisionRows) {
    const p = mapAnalyzedRow(row);
    predMap.set(p.id, p);
  }
  return predMap;
}

export async function syncActiveTicketsSettlement(targetDateKey?: string): Promise<number> {
  if (!isPostgresConfigured()) return 0;
  await ensureStage4SchemaAndMigrate();
  const ticketRows = (
    targetDateKey
      ? await db
          .prepare(
            `SELECT * FROM betpulse_tickets
             WHERE date_key = ? AND ${ACTIVE_TICKET_SQL_FILTER}`
          )
          .all(targetDateKey)
      : await db
          .prepare(
            `SELECT * FROM betpulse_tickets
             WHERE ${ACTIVE_TICKET_SQL_FILTER}
               AND (is_active = 1 OR (booking_code IS NOT NULL AND booking_code != ''))
               AND settlement_status NOT IN ('WON', 'LOST')`
          )
          .all()
  ) as Array<Record<string, unknown>>;

  if (ticketRows.length === 0) return 0;
  const tickets = await hydrateStage4Tickets(ticketRows, { includeRejectedAlternatives: false });
  const dates = Array.from(new Set(tickets.map((t) => t.dateKey)));
  const predMap = await loadPredictionsMapForDates(dates);

  const now = new Date().toISOString();
  let updated = 0;
  const updateStmt = db.prepare(
    'UPDATE betpulse_tickets SET settlement_status = ?, updated_at = ? WHERE id = ?'
  );

  for (const ticket of tickets) {
    if (ticket.legs.length === 0) continue;
    const res = computeActiveTicketSettlement(ticket, predMap);
    if (res.settlementStatus !== ticket.settlementStatus) {
      await updateStmt.run(res.settlementStatus, now, ticket.id);
      updated++;
    }
  }
  if (updated > 0) {
    invalidateSportyBetPerformanceCache();
  }
  return updated;
}

export async function getSportyBetHistorySlipsForVerification(options?: {
  dateKey?: string;
  limit?: number;
  offset?: number;
}): Promise<SportyBetSlip[]> {
  if (!isPostgresConfigured()) return [];
  await ensureStage4SchemaAndMigrate();
  const { limit, offset } = clampPagination(options, 200);
  const whereClause = options?.dateKey
    ? `WHERE date_key = ? AND is_active = 1 AND ${ACTIVE_TICKET_SQL_FILTER} AND booking_code IS NOT NULL AND booking_code != ''`
    : `WHERE is_active = 1 AND ${ACTIVE_TICKET_SQL_FILTER} AND booking_code IS NOT NULL AND booking_code != ''`;
  const orderClause = `ORDER BY date_key DESC, version DESC, created_at DESC`;
  const sql = `SELECT * FROM betpulse_tickets ${whereClause} ${orderClause}${limit !== null ? ' LIMIT ? OFFSET ?' : ''}`;
  const params: unknown[] = [];
  if (options?.dateKey) params.push(options.dateKey);
  if (limit !== null) {
    params.push(limit, offset);
  }
  const rows = (await db.prepare(sql).all(...params)) as Array<Record<string, unknown>>;

  if (rows.length === 0) return [];
  const tickets = (
    await hydrateStage4Tickets(rows, { includeRejectedAlternatives: false })
  ).filter((t) => t.legs.length > 0);
  const dates = Array.from(new Set(tickets.map((t) => t.dateKey)));
  const predMap = await loadPredictionsMapForDates(dates);

  return tickets.map((t) => mapActiveTicketToHistorySlip(t, predMap));
}

export async function getSportyBetAllTimeHistory(options?: {
  limit?: number;
  offset?: number;
  forceRefresh?: boolean;
}): Promise<SportyBetHistoryResponse> {
  const { limit, offset } = clampPagination(options, 200);
  const canUseCache = limit === null && offset === 0 && !options?.forceRefresh;
  if (canUseCache && historyCache && Date.now() < historyCache.expiresAt) {
    return historyCache.data;
  }
  const slips = sortHistorySlipsNewestFirst(
    await getSportyBetHistorySlipsForVerification({ limit: limit ?? undefined, offset })
  );

  if (limit !== null && isPostgresConfigured()) {
    const agg = (await db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN settlement_status = 'WON' THEN 1 ELSE 0 END) AS won,
           SUM(CASE WHEN settlement_status = 'LOST' THEN 1 ELSE 0 END) AS lost,
           SUM(CASE WHEN settlement_status = 'PENDING' THEN 1 ELSE 0 END) AS pending
         FROM betpulse_tickets
         WHERE is_active = 1
           AND ${ACTIVE_TICKET_SQL_FILTER}
           AND booking_code IS NOT NULL AND booking_code != ''`
      )
      .get()) as { total?: number; won?: number; lost?: number; pending?: number } | undefined;

    return {
      slips,
      totals: {
        totalTickets: Number(agg?.total ?? slips.length),
        won: Number(agg?.won ?? 0),
        lost: Number(agg?.lost ?? 0),
        voided: 0,
        partiallySettled: 0,
        pending: Number(agg?.pending ?? 0),
        unconfirmed: 0,
      },
    };
  }

  const won = slips.filter((s) => s.settlementStatus === 'WON').length;
  const lost = slips.filter((s) => s.settlementStatus === 'LOST').length;
  const pending = slips.filter((s) => s.settlementStatus === 'PENDING').length;

  const response: SportyBetHistoryResponse = {
    slips,
    totals: {
      totalTickets: slips.length,
      won,
      lost,
      voided: 0,
      partiallySettled: 0,
      pending,
      unconfirmed: 0,
    },
  };
  if (canUseCache) {
    historyCache = { data: response, expiresAt: Date.now() + HISTORY_CACHE_TTL_MS };
  }
  return response;
}

export async function getSportyBetPerformance(options?: {
  forceRefresh?: boolean;
}): Promise<SportyBetCategoryPerformanceRow[]> {
  if (!isPostgresConfigured()) return [];
  if (!options?.forceRefresh && sportyBetPerfCache && Date.now() < sportyBetPerfCache.expiresAt) {
    return sportyBetPerfCache.data;
  }
  await ensureStage4SchemaAndMigrate();
  const rows = (await db
    .prepare(
      `SELECT * FROM betpulse_tickets
       WHERE is_active = 1 AND ${ACTIVE_TICKET_SQL_FILTER}
       ORDER BY date_key DESC`
    )
    .all()) as Array<Record<string, unknown>>;
  const result =
    rows.length === 0
      ? computeActiveTicketPerformance([])
      : computeActiveTicketPerformance(
          await hydrateStage4Tickets(rows, { includeRejectedAlternatives: false })
        );
  sportyBetPerfCache = { data: result, expiresAt: Date.now() + SPORTYBET_PERF_CACHE_TTL_MS };
  return result;
}

export async function saveScanDiagnostics(diagnostics: ScanDiagnosticsReport): Promise<void> {
  await ensureDurableJobsSchema();
  await db
    .prepare(
      `INSERT INTO scan_diagnostics (date_key, diagnostics_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(date_key) DO UPDATE SET
         diagnostics_json = excluded.diagnostics_json,
         updated_at = excluded.updated_at`
    )
    .run(diagnostics.dateKey, JSON.stringify(diagnostics), new Date().toISOString());
  if (scanDiagnosticsCache.size > 15) scanDiagnosticsCache.clear();
  scanDiagnosticsCache.set(diagnostics.dateKey, {
    data: diagnostics,
    expiresAt: Date.now() + DIAGNOSTICS_CACHE_TTL_MS,
  });
}

export async function getScanDiagnosticsByDate(
  dateKey: string,
  options?: { forceRefresh?: boolean }
): Promise<ScanDiagnosticsReport | null> {
  if (!options?.forceRefresh) {
    const cached = scanDiagnosticsCache.get(dateKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.data;
    }
  }
  await ensureDurableJobsSchema();
  const row = (await db
    .prepare('SELECT diagnostics_json FROM scan_diagnostics WHERE date_key = ?')
    .get(dateKey)) as { diagnostics_json?: string } | undefined;

  if (row?.diagnostics_json) {
    try {
      const parsed = JSON.parse(row.diagnostics_json) as ScanDiagnosticsReport;
      if (scanDiagnosticsCache.size > 15) scanDiagnosticsCache.clear();
      scanDiagnosticsCache.set(dateKey, {
        data: parsed,
        expiresAt: Date.now() + DIAGNOSTICS_CACHE_TTL_MS,
      });
      return parsed;
    } catch {
      // Fall through to deterministic reconstruction from stored tables
    }
  }

  const [report, rawPredictions, analyzedPredictions] = await Promise.all([
    getDailyReport(dateKey),
    getRawPredictionsByDate(dateKey),
    getAnalyzedPredictionsByDate(dateKey),
  ]);

  if (!report && rawPredictions.length === 0) {
    return null;
  }

  const effectiveReport: DailyReport = report ?? {
    dateKey,
    displayDate: formatLagosDisplayDate(dateKey),
    publishedAt: new Date().toISOString(),
    status: 'PARTIAL',
    modelVersion: ACTIVE_MODEL_VERSION,
    totalWebsitesScanned: new Set(rawPredictions.map((r) => r.sourceId)).size,
    totalSectionsDiscovered: 0,
    totalSectionsScanned: 0,
    totalRawCollected: rawPredictions.length,
    totalUniqueFixtures: 0,
    totalPublished: analyzedPredictions.filter((p) => p.decision === 'PUBLISHED').length,
    totalRisky: analyzedPredictions.filter((p) => p.decision === 'RISKY').length,
    totalRejected: analyzedPredictions.filter((p) => p.decision === 'REJECTED').length,
    totalSourceOnly: analyzedPredictions.filter((p) => p.decision === 'SOURCE_ONLY').length,
    sportsCovered: Array.from(new Set(analyzedPredictions.map((p) => p.sport))),
    coverageReports: [],
  };

  return buildScanDiagnostics({
    report: effectiveReport,
    rawPredictions,
    analyzedPredictions,
    reconstructedFromStoredData: true,
    includeRecordTraces: true,
  });
}

// ============================================================
// STAGE 4 PERSISTENCE HELPERS (SNAPSHOTS, ELIGIBILITY, TICKETS, REGISTRIES)
// ============================================================

function mapOddsSnapshotRow(r: Record<string, unknown>): OddsSnapshotRecord {
  let payload: Record<string, unknown> = {};
  try {
    if (r.payload_json) {
      payload = JSON.parse(String(r.payload_json)) as Record<string, unknown>;
    }
  } catch {
    payload = {};
  }
  return {
    id: String(r.id),
    dateKey: String(r.date_key),
    predictionId: String(r.prediction_id),
    sportybetEventId: String(r.sportybet_event_id),
    sportybetMarketId: String(r.sportybet_market_id),
    sportybetSpecifier: String(r.sportybet_specifier ?? ''),
    sportybetOutcomeId: String(r.sportybet_outcome_id),
    sportybetMarketDesc: String(r.sportybet_market_desc),
    sportybetOutcomeDesc: String(r.sportybet_outcome_desc),
    sportybetOdds: Number(r.sportybet_odds),
    sourceOdds: r.source_odds !== null && r.source_odds !== undefined ? Number(r.source_odds) : null,
    availabilityStatus: r.availability_status as SportyBetAvailabilityStatus,
    marketOutcomeOdds: Array.isArray(payload.marketOutcomeOdds)
      ? (payload.marketOutcomeOdds as number[]).filter((n) => typeof n === 'number' && Number.isFinite(n))
      : undefined,
    marketProbability:
      typeof payload.marketProbability === 'number' ? payload.marketProbability : null,
    marketUncertainty:
      typeof payload.marketUncertainty === 'number' ? payload.marketUncertainty : null,
    marketMargin: typeof payload.marketMargin === 'number' ? payload.marketMargin : null,
    expectedReturnPer100:
      typeof payload.expectedReturnPer100 === 'number' ? payload.expectedReturnPer100 : null,
    pushProbability:
      typeof payload.pushProbability === 'number' ? payload.pushProbability : null,
    deVigMethod:
      typeof payload.deVigMethod === 'string'
        ? (payload.deVigMethod as OddsSnapshotRecord['deVigMethod'])
        : null,
    exactBookDeVig:
      typeof payload.exactBookDeVig === 'boolean' ? payload.exactBookDeVig : undefined,
    fetchedAt: String(r.fetched_at),
    expiresAt: String(r.expires_at),
  };
}

export async function saveOddsSnapshots(snapshots: OddsSnapshotRecord[]): Promise<void> {
  if (!isPostgresConfigured() || snapshots.length === 0) return;
  await ensureStage4SchemaAndMigrate();
  const rows = snapshots.map((s) => [
    s.id,
    s.dateKey,
    s.predictionId,
    s.sportybetEventId,
    s.sportybetMarketId,
    s.sportybetSpecifier ?? '',
    s.sportybetOutcomeId,
    s.sportybetMarketDesc,
    s.sportybetOutcomeDesc,
    s.sportybetOdds,
    s.sourceOdds,
    s.availabilityStatus,
    s.fetchedAt,
    s.expiresAt,
    JSON.stringify({
      marketOutcomeOdds: s.marketOutcomeOdds ?? null,
      marketProbability: s.marketProbability ?? null,
      marketUncertainty: s.marketUncertainty ?? null,
      marketMargin: s.marketMargin ?? null,
      expectedReturnPer100: s.expectedReturnPer100 ?? null,
      pushProbability: s.pushProbability ?? null,
      deVigMethod: s.deVigMethod ?? null,
      exactBookDeVig: s.exactBookDeVig ?? null,
    }),
  ]);
  await execChunkedInsert(
    `INSERT INTO odds_snapshots (
      id, date_key, prediction_id, sportybet_event_id, sportybet_market_id,
      sportybet_specifier, sportybet_outcome_id, sportybet_market_desc,
      sportybet_outcome_desc, sportybet_odds, source_odds, availability_status,
      fetched_at, expires_at, payload_json
    )`,
    rows,
    `ON CONFLICT (id) DO NOTHING`
  );
}

export async function getLatestOddsSnapshotsByDate(
  dateKey: string
): Promise<Map<string, OddsSnapshotRecord>> {
  const map = new Map<string, OddsSnapshotRecord>();
  if (!isPostgresConfigured()) return map;
  await ensureStage4SchemaAndMigrate();
  const rows = (await db
    .prepare(
      `SELECT * FROM odds_snapshots
       WHERE date_key = ?
       ORDER BY fetched_at DESC`
    )
    .all(dateKey)) as Array<Record<string, unknown>>;
  for (const r of rows) {
    const pid = String(r.prediction_id);
    if (!map.has(pid)) {
      map.set(pid, mapOddsSnapshotRow(r));
    }
  }
  return map;
}

export async function getLatestValidOddsSnapshotForPrediction(
  predictionId: string,
  nowIso: string = new Date().toISOString()
): Promise<OddsSnapshotRecord | null> {
  if (!isPostgresConfigured()) return null;
  await ensureStage4SchemaAndMigrate();
  const row = (await db
    .prepare(
      `SELECT * FROM odds_snapshots
       WHERE prediction_id = ? AND expires_at >= ?
       ORDER BY fetched_at DESC
       LIMIT 1`
    )
    .get(predictionId, nowIso)) as Record<string, unknown> | undefined;
  return row ? mapOddsSnapshotRow(row) : null;
}

export async function upsertBoundSelectionApproval(params: BoundSelectionApproval): Promise<BoundSelectionApproval> {
  if (!isPostgresConfigured()) return params;
  await ensureStage4SchemaAndMigrate();
  const now = params.updatedAt || new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO bound_selection_approvals (
        date_key, prediction_id, prediction_revision, odds_snapshot_id,
        policy_version, approval_status, note, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (date_key, prediction_id) DO UPDATE SET
        prediction_revision = excluded.prediction_revision,
        odds_snapshot_id = excluded.odds_snapshot_id,
        policy_version = excluded.policy_version,
        approval_status = excluded.approval_status,
        note = excluded.note,
        updated_at = excluded.updated_at`
    )
    .run(
      params.dateKey,
      params.predictionId,
      params.predictionRevision,
      params.oddsSnapshotId ?? null,
      params.policyVersion,
      params.approvalStatus,
      params.note ?? null,
      now
    );
  return { ...params, updatedAt: now };
}

export async function batchUpsertBoundSelectionApprovals(
  items: BoundSelectionApproval[]
): Promise<BoundSelectionApproval[]> {
  if (!isPostgresConfigured() || items.length === 0) return items;
  await ensureStage4SchemaAndMigrate();
  const out: BoundSelectionApproval[] = [];
  await db.transaction(async () => {
    const stmt = db.prepare(
      `INSERT INTO bound_selection_approvals (
        date_key, prediction_id, prediction_revision, odds_snapshot_id,
        policy_version, approval_status, note, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (date_key, prediction_id) DO UPDATE SET
        prediction_revision = excluded.prediction_revision,
        odds_snapshot_id = excluded.odds_snapshot_id,
        policy_version = excluded.policy_version,
        approval_status = excluded.approval_status,
        note = excluded.note,
        updated_at = excluded.updated_at`
    );
    for (const item of items) {
      const now = item.updatedAt || new Date().toISOString();
      await stmt.run(
        item.dateKey,
        item.predictionId,
        item.predictionRevision,
        item.oddsSnapshotId ?? null,
        item.policyVersion,
        item.approvalStatus,
        item.note ?? null,
        now
      );
      out.push({ ...item, updatedAt: now });
    }
  });
  return out;
}

export async function getBoundSelectionApprovalsByDate(
  dateKey: string
): Promise<Map<string, BoundSelectionApproval>> {
  const map = new Map<string, BoundSelectionApproval>();
  if (!isPostgresConfigured()) return map;
  await ensureStage4SchemaAndMigrate();
  const rows = (await db
    .prepare(`SELECT * FROM bound_selection_approvals WHERE date_key = ?`)
    .all(dateKey)) as Array<Record<string, unknown>>;
  for (const r of rows) {
    const pid = String(r.prediction_id);
    map.set(pid, {
      dateKey: String(r.date_key),
      predictionId: pid,
      predictionRevision: Number(r.prediction_revision ?? 1),
      oddsSnapshotId: r.odds_snapshot_id ? String(r.odds_snapshot_id) : null,
      policyVersion: String(r.policy_version ?? 'legacy-pre-stage4'),
      approvalStatus: r.approval_status as SportyBetApprovalStatus,
      note: r.note ? String(r.note) : null,
      updatedAt: String(r.updated_at),
    });
  }
  return map;
}

export async function saveCandidateEvaluations(
  evaluations: CandidateEvaluationRecord[]
): Promise<void> {
  if (!isPostgresConfigured() || evaluations.length === 0) return;
  await ensureStage4SchemaAndMigrate();
  const deduped = new Map<string, CandidateEvaluationRecord>();
  for (const e of evaluations) {
    deduped.set(`${e.dateKey}|${e.predictionId}|${e.predictionRevision}|${e.policyVersion}`, e);
  }
  const rows = Array.from(deduped.values()).map((e) => [
    e.id,
    e.dateKey,
    e.predictionId,
    e.predictionRevision,
    e.sport,
    e.competition,
    e.fixture,
    e.marketFamily,
    e.lineType,
    e.selection,
    e.pRaw,
    e.pCons,
    e.pPrior,
    e.shrinkageWeight,
    e.dataQualityScore,
    e.modelReliability,
    e.evRaw,
    e.evCons,
    e.validationStatus,
    e.disposition,
    JSON.stringify(e.reasonCodes),
    e.explanation,
    e.policyVersion,
    e.oddsSnapshotId ?? null,
    e.createdAt,
  ]);

  await execChunkedInsert(
    `INSERT INTO candidate_evaluations (
      id, date_key, prediction_id, prediction_revision, sport, competition,
      fixture, market_family, line_type, selection, p_raw, p_cons, p_prior,
      shrinkage_weight, data_quality_score, model_reliability, ev_raw, ev_cons,
      validation_status, disposition, reason_codes_json, explanation,
      policy_version, odds_snapshot_id, created_at
    )`,
    rows,
    `ON CONFLICT (date_key, prediction_id, prediction_revision, policy_version) DO UPDATE SET
      p_raw = excluded.p_raw,
      p_cons = excluded.p_cons,
      p_prior = excluded.p_prior,
      shrinkage_weight = excluded.shrinkage_weight,
      data_quality_score = excluded.data_quality_score,
      model_reliability = excluded.model_reliability,
      ev_raw = excluded.ev_raw,
      ev_cons = excluded.ev_cons,
      validation_status = excluded.validation_status,
      disposition = excluded.disposition,
      reason_codes_json = excluded.reason_codes_json,
      explanation = excluded.explanation,
      odds_snapshot_id = excluded.odds_snapshot_id,
      created_at = excluded.created_at`
  );
}

export async function getCandidateEvaluationsByDate(
  dateKey: string
): Promise<CandidateEvaluationRecord[]> {
  if (!isPostgresConfigured()) return [];
  await ensureStage4SchemaAndMigrate();
  const rows = (await db
    .prepare(
      `SELECT * FROM candidate_evaluations
       WHERE date_key = ?
       ORDER BY created_at DESC, ev_cons DESC NULLS LAST`
    )
    .all(dateKey)) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    dateKey: String(r.date_key),
    predictionId: String(r.prediction_id),
    predictionRevision: Number(r.prediction_revision ?? 1),
    sport: String(r.sport),
    competition: String(r.competition),
    fixture: String(r.fixture ?? ''),
    marketFamily: String(r.market_family),
    lineType: String(r.line_type),
    selection: String(r.selection),
    pRaw: r.p_raw !== null && r.p_raw !== undefined ? Number(r.p_raw) : null,
    pCons: r.p_cons !== null && r.p_cons !== undefined ? Number(r.p_cons) : null,
    pPrior: r.p_prior !== null && r.p_prior !== undefined ? Number(r.p_prior) : null,
    shrinkageWeight:
      r.shrinkage_weight !== null && r.shrinkage_weight !== undefined
        ? Number(r.shrinkage_weight)
        : null,
    dataQualityScore: Number(r.data_quality_score ?? 0),
    modelReliability: Number(r.model_reliability ?? 0),
    evRaw: r.ev_raw !== null && r.ev_raw !== undefined ? Number(r.ev_raw) : null,
    evCons: r.ev_cons !== null && r.ev_cons !== undefined ? Number(r.ev_cons) : null,
    validationStatus: r.validation_status as CandidateEvaluationRecord['validationStatus'],
    disposition: r.disposition as CandidateEvaluationRecord['disposition'],
    reasonCodes: JSON.parse(String(r.reason_codes_json || '[]')),
    explanation: String(r.explanation ?? ''),
    policyVersion: String(r.policy_version),
    oddsSnapshotId: r.odds_snapshot_id ? String(r.odds_snapshot_id) : null,
    createdAt: String(r.created_at),
  }));
}

export async function getNextStage4TicketVersionMap(
  dateKey: string
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (!isPostgresConfigured()) return map;
  await ensureStage4SchemaAndMigrate();
  const rows = (await db
    .prepare(
      `SELECT risk_profile, target_tier, MAX(version) AS max_v
       FROM betpulse_tickets WHERE date_key = ?
       GROUP BY risk_profile, target_tier`
    )
    .all(dateKey)) as Array<{ risk_profile: string; target_tier: string; max_v: number }>;
  for (const r of rows) {
    map.set(`${r.risk_profile}::${r.target_tier}`, Number(r.max_v) + 1);
  }
  return map;
}

export interface ActiveTicketProtectionInput {
  existingBookingCode: string | null;
  existingSettlementStatus: string;
  existingLegCount: number;
  incomingLegCount: number;
  incomingBookingCode: string | null;
}

/**
 * Prevents automatic or late-day rebuilds from wiping out real launched slips:
 * 1) Never replace an active ticket that has legs or a booking code with an empty 0-leg rebuild.
 * 2) Never replace an active ticket that already has a booking code and is settled (WON/LOST).
 * 3) Never replace an active ticket that already has a booking code with an unbooked rebuild.
 */
export function shouldProtectActiveStage4Ticket(input: ActiveTicketProtectionInput): boolean {
  const hasExistingCode = Boolean(input.existingBookingCode && input.existingBookingCode.trim());
  const hasIncomingCode = Boolean(input.incomingBookingCode && input.incomingBookingCode.trim());
  const settled =
    input.existingSettlementStatus === 'WON' || input.existingSettlementStatus === 'LOST';

  if (input.incomingLegCount === 0 && (hasExistingCode || input.existingLegCount > 0 || settled)) {
    return true;
  }
  if (hasExistingCode && settled) {
    return true;
  }
  if (hasExistingCode && !hasIncomingCode && input.incomingLegCount < input.existingLegCount) {
    return true;
  }
  return false;
}

export async function restoreClobberedBookedStage4Tickets(dateKey?: string): Promise<number> {
  if (!isPostgresConfigured()) return 0;
  await ensureStage4SchemaAndMigrate();
  let restored = 0;

  await db.transaction(async () => {
    const scopeClause = dateKey ? 'WHERE t.date_key = ?' : '';
    const rows = (await db
      .prepare(
        `SELECT
           t.id, t.date_key, t.risk_profile, t.target_tier, t.version, t.is_active,
           t.booking_code, t.settlement_status,
           (SELECT COUNT(*) FROM betpulse_ticket_legs l WHERE l.ticket_id = t.id) AS leg_count
         FROM betpulse_tickets t
         ${scopeClause}
         ORDER BY t.date_key DESC, t.risk_profile, t.target_tier, t.version DESC, t.created_at DESC`
      )
      .all(...(dateKey ? [dateKey] : []))) as Array<{
      id: string;
      date_key: string;
      risk_profile: string;
      target_tier: string;
      version: number;
      is_active: number;
      booking_code: string | null;
      settlement_status: string;
      leg_count: number | string;
    }>;

    const groups = new Map<string, typeof rows>();
    for (const r of rows) {
      const k = `${r.date_key}::${r.risk_profile}::${r.target_tier}`;
      const list = groups.get(k) ?? [];
      list.push(r);
      groups.set(k, list);
    }

    const deactivateGroupStmt = db.prepare(
      `UPDATE betpulse_tickets SET is_active = 0
       WHERE date_key = ? AND risk_profile = ? AND target_tier = ?`
    );
    const activateStmt = db.prepare(`UPDATE betpulse_tickets SET is_active = 1 WHERE id = ?`);

    for (const list of groups.values()) {
      const active = list.find((r) => Number(r.is_active) === 1);
      const activeHasRealContent =
        active &&
        (Number(active.leg_count) > 0 ||
          Boolean(active.booking_code && active.booking_code.trim()));
      if (activeHasRealContent) continue;

      const bestBooked = list.find(
        (r) => Boolean(r.booking_code && r.booking_code.trim()) && Number(r.leg_count) > 0
      );
      if (!bestBooked) continue;

      await deactivateGroupStmt.run(
        bestBooked.date_key,
        bestBooked.risk_profile,
        bestBooked.target_tier
      );
      await activateStmt.run(bestBooked.id);
      restored++;
    }
  });

  if (restored > 0) {
    invalidateSportyBetPerformanceCache();
  }
  return restored;
}

export async function saveStage4TicketsVersioned(tickets: Stage4Ticket[]): Promise<void> {
  if (!isPostgresConfigured() || tickets.length === 0) return;
  await ensureStage4SchemaAndMigrate();
  await ensureTicketLegLaneColumns();
  await db.transaction(async () => {
    const existingActiveStmt = db.prepare(
      `SELECT t.id, t.booking_code, t.settlement_status,
              (SELECT COUNT(*) FROM betpulse_ticket_legs l WHERE l.ticket_id = t.id) AS leg_count
       FROM betpulse_tickets t
       WHERE t.date_key = ? AND t.risk_profile = ? AND t.target_tier = ? AND t.is_active = 1`
    );
    const deactivateStmt = db.prepare(
      `UPDATE betpulse_tickets SET is_active = 0
       WHERE date_key = ? AND risk_profile = ? AND target_tier = ?`
    );
    const insTicketStmt = db.prepare(
      `INSERT INTO betpulse_tickets (
        id, date_key, risk_profile, target_tier, version, is_active, status,
        combined_odds, p_naive, p_joint, correlation_haircut, expected_value,
        shortfall_reason, explanation, policy_version, model_version, booking_code,
        share_url, booking_code_status, booking_code_verified_at, booking_code_error,
        settlement_status, created_at, updated_at,
        evidence_quality, p_cons, ev_cons, p_all_lose, uncertainty_low, uncertainty_high,
        expires_at, last_refreshed_at, refresh_cadence_minutes, drift_status, leg_set_hash,
        expected_return_per_100, avg_market_margin, max_market_margin, hit_probability
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insLegStmt = db.prepare(
      `INSERT INTO betpulse_ticket_legs (
        id, ticket_id, leg_order, prediction_id, prediction_revision,
        sport, competition, fixture, start_time, market, selection,
        p_raw, p_cons, odds, odds_snapshot_id, sportybet_event_id,
        sportybet_market_id, sportybet_specifier, sportybet_outcome_id,
        correlation_group, leg_explanation,
        lane, lane_label, expected_loss_rate, leg_ev_raw, leg_ev_cons,
        market_margin, expected_return_per_100, hit_probability, push_probability,
        de_vig_method, probability_source, probability_label,
        results_tracking_available, results_tracking_note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insRejStmt = db.prepare(
      `INSERT INTO betpulse_rejected_alternatives (
        id, ticket_id, prediction_id, fixture, sport, market, selection,
        disposition, reason_codes_json, reason_text, score_delta
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const t of tickets) {
      const existingRows = (await existingActiveStmt.all(
        t.dateKey,
        t.riskProfile,
        t.targetTier
      )) as Array<{
        id: string;
        booking_code: string | null;
        settlement_status: string;
        leg_count: number | string;
      }>;
      const shouldKeepExisting = existingRows.some((r) =>
        shouldProtectActiveStage4Ticket({
          existingBookingCode: r.booking_code,
          existingSettlementStatus: String(r.settlement_status || 'PENDING'),
          existingLegCount: Number(r.leg_count || 0),
          incomingLegCount: t.legs.length,
          incomingBookingCode: t.bookingCode,
        })
      );
      if (shouldKeepExisting) {
        continue;
      }

      await deactivateStmt.run(t.dateKey, t.riskProfile, t.targetTier);
      await insTicketStmt.run(
        t.id,
        t.dateKey,
        t.riskProfile,
        t.targetTier,
        t.version,
        t.isActive ? 1 : 0,
        t.status,
        t.combinedOdds,
        t.pNaive,
        t.pJoint,
        t.correlationHaircut,
        t.expectedValue,
        t.shortfallReason,
        t.explanation,
        t.policyVersion,
        t.modelVersion,
        t.bookingCode,
        t.shareUrl,
        t.bookingCodeStatus,
        t.bookingCodeVerifiedAt,
        t.bookingCodeError,
        t.settlementStatus,
        t.createdAt,
        t.updatedAt,
        t.evidenceQuality ?? null,
        t.pCons ?? t.pJoint,
        t.evCons ?? t.expectedValue,
        t.pAllLose ?? null,
        t.uncertaintyLow ?? null,
        t.uncertaintyHigh ?? null,
        t.expiresAt ?? null,
        t.lastRefreshedAt ?? null,
        t.refreshCadenceMinutes ?? null,
        t.driftStatus ?? 'OK',
        t.legSetHash ?? null,
        t.expectedReturnPer100 ?? null,
        t.avgMarketMargin ?? null,
        t.maxMarketMargin ?? null,
        t.hitProbability ?? null
      );
      for (const leg of t.legs) {
        await insLegStmt.run(
          leg.id,
          t.id,
          leg.legOrder,
          leg.predictionId,
          leg.predictionRevision,
          leg.sport,
          leg.competition,
          leg.fixture,
          leg.startTime,
          leg.market,
          leg.selection,
          leg.pRaw,
          leg.pCons,
          leg.odds,
          leg.oddsSnapshotId,
          leg.sportybetEventId,
          leg.sportybetMarketId,
          leg.sportybetSpecifier ?? '',
          leg.sportybetOutcomeId,
          leg.correlationGroup,
          leg.legExplanation,
          leg.lane ?? 'VALUE',
          leg.laneLabel ?? null,
          leg.expectedLossRate ?? Number(Math.max(0, Math.min(1, 1 - leg.pCons)).toFixed(4)),
          leg.legEvRaw ?? Number((leg.pRaw * leg.odds - 1).toFixed(4)),
          leg.legEvCons ?? Number((leg.pCons * leg.odds - 1).toFixed(4)),
          leg.marketMargin ?? null,
          leg.expectedReturnPer100 ?? null,
          leg.pRaw ?? null,
          leg.pushProbability ?? null,
          leg.deVigMethod ?? null,
          leg.probabilitySource ?? null,
          leg.probabilityLabel ?? null,
          leg.resultsTrackingAvailable === false ? false : true,
          leg.resultsTrackingNote ?? null
        );
      }
      for (const rej of t.rejectedAlternatives) {
        await insRejStmt.run(
          rej.id,
          t.id,
          rej.predictionId,
          rej.fixture,
          rej.sport,
          rej.market,
          rej.selection,
          rej.disposition,
          JSON.stringify(rej.reasonCodes),
          rej.reasonText,
          rej.scoreDelta
        );
      }
    }
  });
  invalidateSportyBetPerformanceCache();
}

async function hydrateStage4Tickets(
  ticketRows: Array<Record<string, unknown>>,
  options?: { includeRejectedAlternatives?: boolean }
): Promise<Stage4Ticket[]> {
  if (ticketRows.length === 0) return [];
  const ids = ticketRows.map((r) => String(r.id));
  const placeholders = new Array(ids.length).fill('?').join(', ');
  const includeRej = options?.includeRejectedAlternatives !== false;

  const [legRows, rejRows, appRows] = await Promise.all([
    db
      .prepare(
        `SELECT * FROM betpulse_ticket_legs WHERE ticket_id IN (${placeholders}) ORDER BY leg_order ASC`
      )
      .all(...ids) as Promise<Array<Record<string, unknown>>>,
    includeRej
      ? (db
          .prepare(`SELECT * FROM betpulse_rejected_alternatives WHERE ticket_id IN (${placeholders})`)
          .all(...ids) as Promise<Array<Record<string, unknown>>>)
      : Promise.resolve([] as Array<Record<string, unknown>>),
    db
      .prepare(`SELECT * FROM ticket_approvals WHERE ticket_id IN (${placeholders})`)
      .all(...ids) as Promise<Array<Record<string, unknown>>>,
  ]);

  const legsByTicket = new Map<string, Stage4TicketLeg[]>();
  for (const r of legRows) {
    const tid = String(r.ticket_id);
    const list = legsByTicket.get(tid) ?? [];
    list.push({
      id: String(r.id),
      ticketId: tid,
      legOrder: Number(r.leg_order),
      predictionId: String(r.prediction_id),
      predictionRevision: Number(r.prediction_revision ?? 1),
      sport: String(r.sport),
      competition: String(r.competition),
      fixture: String(r.fixture),
      startTime: String(r.start_time),
      market: String(r.market),
      selection: String(r.selection),
      pRaw: Number(r.p_raw),
      pCons: Number(r.p_cons),
      odds: Number(r.odds),
      oddsSnapshotId: String(r.odds_snapshot_id ?? ''),
      sportybetEventId: String(r.sportybet_event_id),
      sportybetMarketId: String(r.sportybet_market_id),
      sportybetSpecifier: String(r.sportybet_specifier ?? ''),
      sportybetOutcomeId: String(r.sportybet_outcome_id),
      correlationGroup: String(r.correlation_group ?? ''),
      legExplanation: String(r.leg_explanation ?? ''),
      lane: r.lane === 'SUPPORTED' ? 'SUPPORTED' : 'VALUE',
      laneLabel: r.lane_label ? String(r.lane_label) : null,
      expectedLossRate:
        r.expected_loss_rate !== null && r.expected_loss_rate !== undefined
          ? Number(r.expected_loss_rate)
          : Number(Math.max(0, Math.min(1, 1 - Number(r.p_cons))).toFixed(4)),
      legEvRaw:
        r.leg_ev_raw !== null && r.leg_ev_raw !== undefined
          ? Number(r.leg_ev_raw)
          : Number((Number(r.p_raw) * Number(r.odds) - 1).toFixed(4)),
      legEvCons:
        r.leg_ev_cons !== null && r.leg_ev_cons !== undefined
          ? Number(r.leg_ev_cons)
          : Number((Number(r.p_cons) * Number(r.odds) - 1).toFixed(4)),
      marketMargin:
        r.market_margin !== null && r.market_margin !== undefined
          ? Number(r.market_margin)
          : null,
      expectedReturnPer100:
        r.expected_return_per_100 !== null && r.expected_return_per_100 !== undefined
          ? Number(r.expected_return_per_100)
          : Number((100 * Number(r.p_raw) * Number(r.odds)).toFixed(2)),
      pushProbability:
        r.push_probability !== null && r.push_probability !== undefined
          ? Number(r.push_probability)
          : null,
      deVigMethod: r.de_vig_method
        ? (String(r.de_vig_method) as Stage4TicketLeg['deVigMethod'])
        : null,
      probabilitySource: r.probability_source
        ? (String(r.probability_source) as Stage4TicketLeg['probabilitySource'])
        : undefined,
      probabilityLabel: r.probability_label ? String(r.probability_label) : null,
      resultsTrackingAvailable:
        r.results_tracking_available === false ? false : true,
      resultsTrackingNote: r.results_tracking_note ? String(r.results_tracking_note) : null,
    });
    legsByTicket.set(tid, list);
  }

  const rejByTicket = new Map<string, RejectedAlternativeRecord[]>();
  for (const r of rejRows) {
    const tid = String(r.ticket_id);
    const list = rejByTicket.get(tid) ?? [];
    list.push({
      id: String(r.id),
      ticketId: tid,
      predictionId: String(r.prediction_id),
      fixture: String(r.fixture),
      sport: String(r.sport),
      market: String(r.market),
      selection: String(r.selection),
      disposition: r.disposition as RejectedAlternativeRecord['disposition'],
      reasonCodes: JSON.parse(String(r.reason_codes_json || '[]')),
      reasonText: String(r.reason_text ?? ''),
      scoreDelta:
        r.score_delta !== null && r.score_delta !== undefined ? Number(r.score_delta) : null,
    });
    rejByTicket.set(tid, list);
  }

  const appByTicket = new Map<string, { approvalStatus: SportyBetApprovalStatus; snapshotBundleHash: string }>();
  for (const r of appRows) {
    appByTicket.set(String(r.ticket_id), {
      approvalStatus: r.approval_status as SportyBetApprovalStatus,
      snapshotBundleHash: String(r.snapshot_bundle_hash ?? ''),
    });
  }

  return ticketRows.map((r) => {
    const id = String(r.id);
    const app = appByTicket.get(id);
    return {
      id,
      dateKey: String(r.date_key),
      riskProfile: r.risk_profile as Stage4RiskProfile,
      targetTier: r.target_tier as Stage4TargetTier,
      version: Number(r.version ?? 1),
      isActive: Number(r.is_active ?? 1) === 1,
      status: r.status as Stage4Ticket['status'],
      combinedOdds: Number(r.combined_odds ?? 0),
      pNaive: Number(r.p_naive ?? 0),
      pJoint: Number(r.p_joint ?? 0),
      pCons: r.p_cons !== null && r.p_cons !== undefined ? Number(r.p_cons) : Number(r.p_joint ?? 0),
      pAllLose: r.p_all_lose !== null && r.p_all_lose !== undefined ? Number(r.p_all_lose) : undefined,
      uncertaintyLow:
        r.uncertainty_low !== null && r.uncertainty_low !== undefined ? Number(r.uncertainty_low) : undefined,
      uncertaintyHigh:
        r.uncertainty_high !== null && r.uncertainty_high !== undefined ? Number(r.uncertainty_high) : undefined,
      correlationHaircut: Number(r.correlation_haircut ?? 1),
      expectedValue: Number(r.expected_value ?? 0),
      evCons: r.ev_cons !== null && r.ev_cons !== undefined ? Number(r.ev_cons) : Number(r.expected_value ?? 0),
      evidenceQuality: r.evidence_quality ? String(r.evidence_quality) : undefined,
      expectedReturnPer100:
        r.expected_return_per_100 !== null && r.expected_return_per_100 !== undefined
          ? Number(r.expected_return_per_100)
          : null,
      avgMarketMargin:
        r.avg_market_margin !== null && r.avg_market_margin !== undefined
          ? Number(r.avg_market_margin)
          : null,
      maxMarketMargin:
        r.max_market_margin !== null && r.max_market_margin !== undefined
          ? Number(r.max_market_margin)
          : null,
      hitProbability:
        r.hit_probability !== null && r.hit_probability !== undefined
          ? Number(r.hit_probability)
          : null,
      expiresAt: r.expires_at ? String(r.expires_at) : null,
      lastRefreshedAt: r.last_refreshed_at ? String(r.last_refreshed_at) : null,
      refreshCadenceMinutes:
        r.refresh_cadence_minutes !== null && r.refresh_cadence_minutes !== undefined
          ? Number(r.refresh_cadence_minutes)
          : null,
      driftStatus: (r.drift_status ? String(r.drift_status) : 'OK') as Stage4Ticket['driftStatus'],
      legSetHash: r.leg_set_hash ? String(r.leg_set_hash) : null,
      shortfallReason: r.shortfall_reason ? String(r.shortfall_reason) : null,
      explanation: String(r.explanation ?? ''),
      policyVersion: String(r.policy_version),
      modelVersion: String(r.model_version),
      bookingCode: r.booking_code ? String(r.booking_code) : null,
      shareUrl: r.share_url ? String(r.share_url) : null,
      bookingCodeStatus: r.booking_code_status as BookingCodeStatus,
      bookingCodeVerifiedAt: r.booking_code_verified_at ? String(r.booking_code_verified_at) : null,
      bookingCodeError: r.booking_code_error ? String(r.booking_code_error) : null,
      settlementStatus: r.settlement_status as PredictionStatus,
      approvalStatus: app?.approvalStatus ?? 'PENDING',
      snapshotBundleHash: app?.snapshotBundleHash,
      legs: legsByTicket.get(id) ?? [],
      supportedLegCount: (legsByTicket.get(id) ?? []).filter((l) => l.lane === 'SUPPORTED').length,
      rejectedAlternatives: rejByTicket.get(id) ?? [],
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  });
}

let ticketLegLaneColumnsEnsured = false;
async function ensureTicketLegLaneColumns(): Promise<void> {
  if (ticketLegLaneColumnsEnsured || !isPostgresConfigured()) return;
  const stmts = [
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS lane TEXT DEFAULT 'VALUE'`,
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS lane_label TEXT`,
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS expected_loss_rate DOUBLE PRECISION`,
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS leg_ev_raw DOUBLE PRECISION`,
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS leg_ev_cons DOUBLE PRECISION`,
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS market_margin DOUBLE PRECISION`,
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS expected_return_per_100 DOUBLE PRECISION`,
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS hit_probability DOUBLE PRECISION`,
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS push_probability DOUBLE PRECISION`,
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS de_vig_method TEXT`,
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS probability_source TEXT`,
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS probability_label TEXT`,
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS results_tracking_available BOOLEAN`,
    `ALTER TABLE betpulse_ticket_legs ADD COLUMN IF NOT EXISTS results_tracking_note TEXT`,
    `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS expected_return_per_100 DOUBLE PRECISION`,
    `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS avg_market_margin DOUBLE PRECISION`,
    `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS max_market_margin DOUBLE PRECISION`,
    `ALTER TABLE betpulse_tickets ADD COLUMN IF NOT EXISTS hit_probability DOUBLE PRECISION`,
  ];
  for (const sql of stmts) {
    await db.exec(sql).catch(() => {});
  }
  ticketLegLaneColumnsEnsured = true;
}

export async function getDeskScorecardLegRows(): Promise<
  Array<{
    lane: 'VALUE' | 'SUPPORTED';
    pCons: number;
    odds: number;
    outcome: 'WON' | 'LOST' | 'PENDING' | 'VOID';
    sport: string;
    market: string;
    selection: string;
    resultsTrackingAvailable: boolean;
  }>
> {
  if (!isPostgresConfigured()) return [];
  await ensureStage4SchemaAndMigrate();
  await ensureTicketLegLaneColumns();
  const rows = (await db
    .prepare(
      `SELECT DISTINCT ON (l.prediction_id, COALESCE(l.lane, 'VALUE'))
         COALESCE(l.lane, 'VALUE') AS lane,
         l.p_cons AS p_cons,
         l.odds AS odds,
         l.sport AS sport,
         l.market AS market,
         l.selection AS selection,
         COALESCE(l.results_tracking_available, TRUE) AS results_tracking_available,
         COALESCE(ap.status, 'PENDING') AS outcome
       FROM betpulse_ticket_legs l
       INNER JOIN betpulse_tickets t ON t.id = l.ticket_id
       LEFT JOIN analyzed_predictions ap ON ap.id = l.prediction_id
       WHERE t.is_active = 1
       ORDER BY l.prediction_id, COALESCE(l.lane, 'VALUE'), t.created_at DESC`
    )
    .all()
    .catch(() => [])) as Array<Record<string, unknown>>;

  return rows.map((r) => {
    const rawOutcome = String(r.outcome ?? 'PENDING').toUpperCase();
    const outcome: 'WON' | 'LOST' | 'PENDING' | 'VOID' =
      rawOutcome === 'WON' || rawOutcome === 'LOST' || rawOutcome === 'VOID'
        ? rawOutcome
        : 'PENDING';
    return {
      lane: r.lane === 'SUPPORTED' ? 'SUPPORTED' : 'VALUE',
      pCons: Number(r.p_cons ?? 0),
      odds: Number(r.odds ?? 1),
      outcome,
      sport: String(r.sport ?? ''),
      market: String(r.market ?? ''),
      selection: String(r.selection ?? ''),
      resultsTrackingAvailable: r.results_tracking_available !== false,
    };
  });
}

export async function getActiveStage4TicketsByDate(dateKey: string): Promise<Stage4Ticket[]> {
  if (!isPostgresConfigured()) return [];
  await ensureStage4SchemaAndMigrate();
  const rows = (await db
    .prepare(
      `SELECT * FROM betpulse_tickets
       WHERE date_key = ? AND is_active = 1 AND ${ACTIVE_TICKET_SQL_FILTER}
       ORDER BY risk_profile, target_tier`
    )
    .all(dateKey)) as Array<Record<string, unknown>>;
  return hydrateStage4Tickets(rows);
}

export async function getStage4TicketById(ticketId: string): Promise<Stage4Ticket | null> {
  if (!isPostgresConfigured()) return null;
  await ensureStage4SchemaAndMigrate();
  const row = (await db
    .prepare(`SELECT * FROM betpulse_tickets WHERE id = ?`)
    .get(ticketId)) as Record<string, unknown> | undefined;
  if (!row) return null;
  const hydrated = await hydrateStage4Tickets([row]);
  return hydrated[0] ?? null;
}

export async function setStage4TicketApproval(params: {
  ticketId: string;
  approvalStatus: SportyBetApprovalStatus;
  policyVersion: string;
  snapshotBundleHash: string;
  note?: string | null;
}): Promise<void> {
  if (!isPostgresConfigured()) return;
  await ensureStage4SchemaAndMigrate();
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO ticket_approvals (
        ticket_id, approval_status, policy_version, snapshot_bundle_hash, note, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (ticket_id) DO UPDATE SET
        approval_status = excluded.approval_status,
        policy_version = excluded.policy_version,
        snapshot_bundle_hash = excluded.snapshot_bundle_hash,
        note = excluded.note,
        updated_at = excluded.updated_at`
    )
    .run(
      params.ticketId,
      params.approvalStatus,
      params.policyVersion,
      params.snapshotBundleHash,
      params.note ?? null,
      now
    );
  invalidateSportyBetPerformanceCache();
}

export async function updateStage4TicketBookingFields(params: {
  id: string;
  status?: Stage4Ticket['status'];
  combinedOdds?: number;
  bookingCode?: string | null;
  shareUrl?: string | null;
  bookingCodeStatus?: BookingCodeStatus;
  bookingCodeVerifiedAt?: string | null;
  bookingCodeError?: string | null;
  driftStatus?: Stage4Ticket['driftStatus'];
  lastRefreshedAt?: string | null;
  expiresAt?: string | null;
  refreshCadenceMinutes?: number | null;
  evCons?: number;
  expectedValue?: number;
}): Promise<void> {
  if (!isPostgresConfigured()) return;
  await ensureStage4SchemaAndMigrate();
  const existing = await getStage4TicketById(params.id);
  if (!existing) return;
  const now = new Date().toISOString();
  await db
    .prepare(
      `UPDATE betpulse_tickets SET
        status = ?,
        combined_odds = ?,
        booking_code = ?,
        share_url = ?,
        booking_code_status = ?,
        booking_code_verified_at = ?,
        booking_code_error = ?,
        drift_status = ?,
        last_refreshed_at = ?,
        expires_at = ?,
        refresh_cadence_minutes = ?,
        ev_cons = ?,
        expected_value = ?,
        updated_at = ?
       WHERE id = ?`
    )
    .run(
      params.status ?? existing.status,
      params.combinedOdds ?? existing.combinedOdds,
      params.bookingCode !== undefined ? params.bookingCode : existing.bookingCode,
      params.shareUrl !== undefined ? params.shareUrl : existing.shareUrl,
      params.bookingCodeStatus ?? existing.bookingCodeStatus,
      params.bookingCodeVerifiedAt !== undefined
        ? params.bookingCodeVerifiedAt
        : existing.bookingCodeVerifiedAt,
      params.bookingCodeError !== undefined ? params.bookingCodeError : existing.bookingCodeError,
      params.driftStatus ?? existing.driftStatus ?? 'OK',
      params.lastRefreshedAt !== undefined ? params.lastRefreshedAt : (existing.lastRefreshedAt ?? null),
      params.expiresAt !== undefined ? params.expiresAt : (existing.expiresAt ?? null),
      params.refreshCadenceMinutes !== undefined
        ? params.refreshCadenceMinutes
        : (existing.refreshCadenceMinutes ?? null),
      params.evCons ?? existing.evCons ?? existing.expectedValue,
      params.expectedValue ?? existing.expectedValue,
      now,
      params.id
    );
  invalidateSportyBetPerformanceCache();
}

export async function getStage4TicketsByDateAll(dateKey: string): Promise<Stage4Ticket[]> {
  if (!isPostgresConfigured()) return [];
  await ensureStage4SchemaAndMigrate();
  const rows = (await db
    .prepare(
      `SELECT * FROM betpulse_tickets
       WHERE date_key = ?
       ORDER BY is_active DESC, risk_profile, target_tier, version DESC`
    )
    .all(dateKey)) as Array<Record<string, unknown>>;
  return hydrateStage4Tickets(rows);
}

export async function updateStage4TicketSettlementStatus(params: {
  id: string;
  settlementStatus: PredictionStatus;
}): Promise<void> {
  if (!isPostgresConfigured()) return;
  await ensureStage4SchemaAndMigrate();
  await db
    .prepare(
      `UPDATE betpulse_tickets
       SET settlement_status = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(params.settlementStatus, new Date().toISOString(), params.id);
}

export async function getModelValidationRegistryRows(): Promise<ModelValidationRegistryRow[]> {
  if (!isPostgresConfigured()) return [];
  await ensureStage4SchemaAndMigrate();
  const rows = (await db
    .prepare(`SELECT * FROM model_validation_registry ORDER BY sport, competition_group, market_family`)
    .all()) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    sport: String(r.sport),
    competitionGroup: String(r.competition_group),
    marketFamily: String(r.market_family),
    modelVersion: String(r.model_version),
    status: r.status as ModelValidationRegistryRow['status'],
    sampleSize: Number(r.sample_size ?? 0),
    brierScore: r.brier_score !== null && r.brier_score !== undefined ? Number(r.brier_score) : null,
    logLoss: r.log_loss !== null && r.log_loss !== undefined ? Number(r.log_loss) : null,
    calibrationEce:
      r.calibration_ece !== null && r.calibration_ece !== undefined ? Number(r.calibration_ece) : null,
    skillVsBaseline:
      r.skill_vs_baseline !== null && r.skill_vs_baseline !== undefined
        ? Number(r.skill_vs_baseline)
        : null,
    settlementConfirmed: Number(r.settlement_confirmed ?? 0) === 1,
    missingEvidenceSummary: String(r.missing_evidence_summary ?? ''),
    updatedAt: String(r.updated_at),
  }));
}

export async function getMarketRegistryRows(): Promise<MarketRegistryRow[]> {
  if (!isPostgresConfigured()) return [];
  await ensureStage4SchemaAndMigrate();
  const rows = (await db
    .prepare(`SELECT * FROM market_registry ORDER BY sport, canonical_market_family`)
    .all()) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    sport: String(r.sport),
    canonicalMarketFamily: String(r.canonical_market_family),
    defaultLineType: String(r.default_line_type),
    settlementRuleId: String(r.settlement_rule_id),
    settlementConfirmed: Number(r.settlement_confirmed ?? 0) === 1,
    sportybetMappingAvailable: Number(r.sportybet_mapping_available ?? 0) === 1,
    notes: String(r.notes ?? ''),
    updatedAt: String(r.updated_at),
  }));
}

