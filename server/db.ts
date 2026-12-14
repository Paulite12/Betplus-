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
} from '../src/types/prediction';
import {
  formatLagosDisplayDate,
  getLagosDateKey,
  getLagosTimeMinutes,
  isFixtureAlreadyStarted,
  normalizeConfidenceTier,
} from './logic/marketMath';
import { SPORTYBET_CATEGORY_META, settleSlipFromPredictions } from './sportybet/slipBuilder';
import { isFinalPredictionStatus } from './engine/resultStatus';
import { buildScanDiagnostics } from './engine/scanDiagnostics';
import { ensureDurableJobsSchema } from './jobs/jobQueue';

import { isPostgresConfigured, postgresDb as db } from './postgresDb';

export const ACTIVE_MODEL_VERSION = 'v2.4.0-durable-multi-sport';

let dbInitPromise: Promise<void> | null = null;

export async function initDatabase(): Promise<void> {
  if (!isPostgresConfigured()) return;
  if (dbInitPromise) return dbInitPromise;
  dbInitPromise = (async () => {
    await ensureDurableJobsSchema();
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

    const insertRaw = db.prepare(
      `INSERT OR IGNORE INTO raw_predictions (
        id, date_key, source_id, source_name, section_url, section_name,
        sport, competition, fixture, home_team, away_team, start_time,
        market, selection, odds, source_confidence, source_win_prob,
        extra_context_json, collected_at, is_duplicate, duplicate_of_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const raw of rawPredictions) {
      await insertRaw.run(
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
      const existingRows = await findExistingStmt.all(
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
        await markNonLatestStmt.run(pred.dateKey, pred.fixtureKey, pred.market, pred.ourSelection);
      }

      await insertAnalyzed.run(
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

export async function getAnalyzedPredictionsByDate(dateKey: string): Promise<AnalyzedPrediction[]> {
  const rows = await db
    .prepare(
      `SELECT * FROM analyzed_predictions WHERE date_key = ? AND is_latest_revision = 1 ORDER BY
       CASE decision WHEN 'PUBLISHED' THEN 1 WHEN 'RISKY' THEN 2 WHEN 'SOURCE_ONLY' THEN 3 ELSE 4 END,
       estimated_probability DESC, start_time ASC`
    )
    .all(dateKey) as Array<Record<string, unknown>>;
  return rows.map(mapAnalyzedRow);
}

export async function getRawPredictionsByDate(dateKey: string): Promise<RawPrediction[]> {
  const rows = await db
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

export async function getPendingPredictionsForSettlement(dateKey?: string): Promise<AnalyzedPrediction[]> {
  const sql = dateKey
    ? `SELECT * FROM analyzed_predictions WHERE decision IN ('PUBLISHED', 'RISKY') AND status IN ('PENDING', 'RESULT UNCONFIRMED') AND date_key = ?`
    : `SELECT * FROM analyzed_predictions WHERE decision IN ('PUBLISHED', 'RISKY') AND status IN ('PENDING', 'RESULT UNCONFIRMED')`;
  const rows = (dateKey ? await db.prepare(sql).all(dateKey) : await db.prepare(sql).all()) as Array<
    Record<string, unknown>
  >;
  return rows.map(mapAnalyzedRow);
}

export async function getPendingRejectedBenchmarkPredictions(dateKey?: string): Promise<AnalyzedPrediction[]> {
  const sql = dateKey
    ? `SELECT * FROM analyzed_predictions WHERE decision = 'REJECTED' AND status = 'PENDING' AND date_key = ?`
    : `SELECT * FROM analyzed_predictions WHERE decision = 'REJECTED' AND status = 'PENDING'`;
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

export async function getPerformanceSummary(): Promise<PerformanceSummary> {
  const allRows = await db
    .prepare(`SELECT * FROM analyzed_predictions WHERE is_latest_revision = 1 ORDER BY date_key DESC`)
    .all() as Array<Record<string, unknown>>;
  const allItems = allRows.map(mapAnalyzedRow);
  // Headline performance reflects only selections eligible for the user's approved shortlist.
  // HIGH RISK (RISKY) and REJECTED candidates remain visible in tier/admin views but do not
  // inflate or dilute the recommended-pick win rate and ROI.
  const items = allItems.filter((x) => x.decision === 'PUBLISHED');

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
  const allRevisionRows = await db
    .prepare(`SELECT * FROM analyzed_predictions WHERE decision = 'PUBLISHED' ORDER BY date_key DESC`)
    .all() as Array<Record<string, unknown>>;
  const allRevisionItems = allRevisionRows.map(mapAnalyzedRow);

  const bySport = buildBreakdown(items, (x) => [x.sport]);
  const byCompetition = buildBreakdown(items, (x) => [x.competition || 'General']);
  const bySource = buildBreakdown(items, (x) => x.sourceNames);
  const byMarket = buildBreakdown(items, (x) => [x.market]);
  const tierOrder = ['VERY STRONG', 'STRONG', 'MODERATE', 'HIGH RISK', 'SOURCE ONLY', 'REJECTED'];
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

    const selected = fromWebsite.filter((x) => x.decision === 'PUBLISHED');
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

export async function saveSportyBetVerifications(
  dateKey: string,
  records: SportyBetVerificationRecord[]
): Promise<void> {
  await db.transaction(async () => {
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
      await stmt.run(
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
  });
  await checkpointWal();
}

export async function getSportyBetVerificationsByDate(dateKey: string): Promise<SportyBetVerificationRecord[]> {
  const rows = await db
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
            "SELECT * FROM sportybet_slips WHERE settlement_status IN ('PENDING', 'PARTIALLY SETTLED', 'RESULT UNCONFIRMED') OR (settlement_status = 'LOST' AND pending_leg_count > 0)"
          )
          .all()
  ) as Array<Record<string, unknown>>;

  if (slipRows.length === 0) return 0;

  const slips = slipRows.map(mapSlipRow);
  const dates = Array.from(new Set(slips.map((s) => s.dateKey)));
  const predMap = new Map<string, AnalyzedPrediction>();
  for (const d of dates) {
    // Load ALL revisions so slips created against earlier or latest model revisions settle consistently.
    const allRevisionRows = (await db
      .prepare('SELECT * FROM analyzed_predictions WHERE date_key = ? ORDER BY revision ASC')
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
    const settledAt =
      slip.selections.length === 0
        ? null
        : res.settlementStatus !== 'PENDING' &&
            res.settlementStatus !== 'PARTIALLY SETTLED' &&
            res.settlementStatus !== 'RESULT UNCONFIRMED'
          ? slip.settledAt ?? now
          : slip.settledAt;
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

export async function getSportyBetAllTimeHistory(): Promise<SportyBetHistoryResponse> {
  const rows = await db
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

export async function getSportyBetPerformance(): Promise<SportyBetCategoryPerformanceRow[]> {
  const rows = await db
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
}

export async function getScanDiagnosticsByDate(
  dateKey: string
): Promise<ScanDiagnosticsReport | null> {
  await ensureDurableJobsSchema();
  const row = (await db
    .prepare('SELECT diagnostics_json FROM scan_diagnostics WHERE date_key = ?')
    .get(dateKey)) as { diagnostics_json?: string } | undefined;

  if (row?.diagnostics_json) {
    try {
      return JSON.parse(row.diagnostics_json) as ScanDiagnosticsReport;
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
