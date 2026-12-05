import crypto from 'node:crypto';
import cron, { type ScheduledTask } from 'node-cron';
import type {
  DailyReport,
  RawPrediction,
  ScanLogEntry,
  SourceCoverageReport,
  SourceId,
} from '../src/types/prediction';
import { collectBet360Prediction } from './collectors/bet360Prediction';
import { deduplicateRawPool } from './collectors/deduplicator';
import { collectEverydayWinningTips } from './collectors/everydayWinningTips';
import { collectVictorsPredict } from './collectors/victorsPredict';
import {
  ACTIVE_MODEL_VERSION,
  getActiveSportyBetSlipsByDate,
  getAnalyzedPredictionsByDate,
  getDailyReport,
  getSetting,
  insertScanLog,
  listArchiveDates,
  saveDailySnapshot,
  setSetting,
  syncSportyBetSlipsSettlement,
  updateScanLog,
} from './db';
import { analyzeCandidates } from './engine/analyzer';
import { runResultsVerification } from './engine/resultsTracker';
import { formatLagosDisplayDate, getLagosDateKey } from './logic/marketMath';
import { buildDailySportyBetDesk } from './sportybet/deskService';

let pipelineRunning = false;
let dailyCronTask: ScheduledTask | null = null;
let resultsCronTask: ScheduledTask | null = null;

export function isPipelineCurrentlyRunning(): boolean {
  return pipelineRunning;
}

function detectSourceRegressions(
  dateKey: string,
  coverageReports: SourceCoverageReport[]
): string[] {
  const archive = listArchiveDates().filter((d) => d.dateKey < dateKey);
  if (archive.length === 0) return [];
  const prevReport = getDailyReport(archive[0].dateKey);
  if (!prevReport) return [];

  const allAlerts: string[] = [];
  for (const cov of coverageReports) {
    const prevCov = prevReport.coverageReports.find((r) => r.sourceId === cov.sourceId);
    if (!prevCov) continue;
    const prevAccessible = new Set(
      prevCov.sections
        .filter((s) => s.status === 'SCANNED' || s.status === 'EMPTY')
        .map((s) => s.url)
    );
    const sourceAlerts: string[] = [];
    for (const sec of cov.sections) {
      if (
        prevAccessible.has(sec.url) &&
        (sec.status === 'INACCESSIBLE_ERROR' ||
          sec.status === 'INACCESSIBLE_RESTRICTED' ||
          sec.status === 'BLOCKED_ROBOTS')
      ) {
        const msg = `${cov.sourceName}: Previously accessible section "${sec.sectionName}" (${sec.url}) became unavailable (${sec.status}${sec.errorMessage ? `: ${sec.errorMessage}` : ''}).`;
        sourceAlerts.push(msg);
        allAlerts.push(msg);
      }
    }
    if (prevCov.reachable && !cov.reachable) {
      const msg = `${cov.sourceName}: Previously reachable website became unreachable (${cov.errorMessage ?? 'network error'}).`;
      sourceAlerts.push(msg);
      allAlerts.push(msg);
    }
    cov.regressionAlerts = sourceAlerts;
  }
  return allAlerts;
}

export async function runDailyAnalysisPipeline(options: {
  triggerType: ScanLogEntry['triggerType'];
  onlySourceId?: SourceId;
  retryAttempt?: number;
}): Promise<{
  ok: boolean;
  report: DailyReport | null;
  error?: string;
}> {
  if (pipelineRunning) {
    return {
      ok: false,
      report: null,
      error: 'An analysis pipeline run is already in progress.',
    };
  }

  pipelineRunning = true;
  const dateKey = getLagosDateKey();
  const displayDate = formatLagosDisplayDate(dateKey);
  const runId = crypto.randomUUID().slice(0, 8);
  const startedAt = new Date().toISOString();

  const logId = insertScanLog({
    runId,
    dateKey,
    triggerType: options.triggerType,
    status: 'STARTED',
    startedAt,
    finishedAt: null,
    summary: `Started ${options.triggerType} scan for ${dateKey}${options.onlySourceId ? ` (${options.onlySourceId})` : ''}.`,
    details: { retryAttempt: options.retryAttempt ?? 0 },
    errorMessage: null,
  });

  try {
    const collectorTasks: Array<
      Promise<{ coverage: SourceCoverageReport; rawPredictions: RawPrediction[] }>
    > = [];

    if (!options.onlySourceId || options.onlySourceId === 'everydaywinningtips') {
      collectorTasks.push(collectEverydayWinningTips(dateKey, dateKey));
    }
    if (!options.onlySourceId || options.onlySourceId === 'victorspredict') {
      collectorTasks.push(collectVictorsPredict(dateKey, dateKey));
    }
    if (!options.onlySourceId || options.onlySourceId === 'bet360prediction') {
      collectorTasks.push(collectBet360Prediction(dateKey, dateKey));
    }

    const collected = await Promise.all(collectorTasks);

    // If retrying a single failed website, merge with existing today's coverage reports
    let coverageReports: SourceCoverageReport[] = collected.map((c) => c.coverage);
    if (options.onlySourceId) {
      const prevReport = getDailyReport(dateKey);
      if (prevReport) {
        const merged = prevReport.coverageReports.filter((r) => r.sourceId !== options.onlySourceId);
        coverageReports = [...merged, ...coverageReports];
      }
    }

    const regressionAlerts = detectSourceRegressions(dateKey, coverageReports);

    const rawPredictions = collected.flatMap((c) => c.rawPredictions);
    const { candidates, uniqueFixturesCount } = deduplicateRawPool(rawPredictions);
    const { analyzed, geminiUsed, geminiError, externalStats } = await analyzeCandidates(candidates, dateKey, dateKey);

    const totalSectionsDiscovered = coverageReports.reduce((a, c) => a + c.sectionsDiscovered, 0);
    const totalSectionsScanned = coverageReports.reduce((a, c) => a + c.sectionsScanned, 0);
    const anyIncomplete = coverageReports.some(
      (c) => c.scanStatus === 'FAILED' || c.sectionsFailed > 0 || c.sectionsRestricted > 0
    );
    const allFailed = coverageReports.every((c) => c.scanStatus === 'FAILED');

    const totalPublished = analyzed.filter((a) => a.decision === 'PUBLISHED').length;
    const totalRisky = analyzed.filter((a) => a.decision === 'RISKY').length;
    const totalRejected = analyzed.filter((a) => a.decision === 'REJECTED').length;

    const sportsSet = new Set<string>(
      analyzed.filter((a) => a.decision !== 'REJECTED').map((a) => a.sport)
    );

    const reportStatus: DailyReport['status'] = allFailed
      ? 'FAILED'
      : anyIncomplete
        ? 'PARTIAL'
        : 'COMPLETE';

    const report: DailyReport = {
      dateKey,
      displayDate,
      publishedAt: new Date().toISOString(),
      status: reportStatus,
      modelVersion: ACTIVE_MODEL_VERSION,
      totalWebsitesScanned: coverageReports.filter((c) => c.reachable).length,
      totalSectionsDiscovered,
      totalSectionsScanned,
      totalRawCollected: rawPredictions.length,
      totalUniqueFixtures: uniqueFixturesCount,
      totalPublished,
      totalRisky,
      totalRejected,
      sportsCovered: Array.from(sportsSet),
      coverageReports,
      regressionAlerts,
    };

    saveDailySnapshot({
      report,
      rawPredictions,
      analyzedPredictions: analyzed,
    });

    // Automatically verify SportyBet Nigeria markets, construct the 5 slips, and generate genuine booking codes
    let sportybetSummary = 'skipped';
    if (!options.onlySourceId && reportStatus !== 'FAILED') {
      try {
        const sbRes = await buildDailySportyBetDesk({ dateKey });
        sportybetSummary = sbRes.sportybetReachable
          ? `${sbRes.verifiedCount} SportyBet markets verified, ${sbRes.slips.length} slips built`
          : 'SportyBet unreachable (verification pending)';
      } catch (sbErr) {
        sportybetSummary = `SportyBet desk error: ${sbErr instanceof Error ? sbErr.message : String(sbErr)}`;
      }
    }

    const alertSuffix =
      regressionAlerts.length > 0 ? ` Alerts: ${regressionAlerts.length} section regression(s).` : '';
    const summary = `Scan ${reportStatus}: ${rawPredictions.length} raw, ${uniqueFixturesCount} unique fixtures, ${totalPublished} published, ${totalRisky} speculative, ${totalRejected} rejected. Gemini AI: ${geminiUsed ? 'active' : 'off'}. SportyBet: ${sportybetSummary}.${alertSuffix}`;
    updateScanLog(logId, {
      status: reportStatus,
      finishedAt: new Date().toISOString(),
      summary,
      details: {
        totalSectionsDiscovered,
        totalSectionsScanned,
        totalRawCollected: rawPredictions.length,
        totalUniqueFixtures: uniqueFixturesCount,
        totalPublished,
        totalRisky,
        totalRejected,
        geminiUsed,
        geminiError,
        externalStats,
        sportybetSummary,
        regressionAlerts,
      },
      errorMessage: geminiError || (regressionAlerts.length > 0 ? regressionAlerts[0] : null),
    });

    // Safe automatic retry if scheduled run had a transient failure (sectionsFailed > 0) and hasn't retried yet
    const anyTransientFailure = coverageReports.some(
      (c) => c.scanStatus === 'FAILED' || c.sectionsFailed > 0
    );
    if (
      options.triggerType === 'SCHEDULED_7AM' &&
      anyTransientFailure &&
      (options.retryAttempt ?? 0) < 1
    ) {
      setTimeout(() => {
        void runDailyAnalysisPipeline({
          triggerType: 'RETRY',
          retryAttempt: (options.retryAttempt ?? 0) + 1,
        });
      }, 30_000);
    }

    return { ok: true, report };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Pipeline execution error';
    updateScanLog(logId, {
      status: 'FAILED',
      finishedAt: new Date().toISOString(),
      summary: `Pipeline failed: ${msg}`,
      details: {},
      errorMessage: msg,
    });

    if (options.triggerType === 'SCHEDULED_7AM' && (options.retryAttempt ?? 0) < 1) {
      setTimeout(() => {
        void runDailyAnalysisPipeline({
          triggerType: 'RETRY',
          retryAttempt: (options.retryAttempt ?? 0) + 1,
        });
      }, 30_000);
    }

    return { ok: false, report: null, error: msg };
  } finally {
    pipelineRunning = false;
  }
}

export async function runScheduledResultsCheck(targetDateKey?: string): Promise<{
  checked: number;
  settled: number;
  unconfirmed: number;
  stillPending: number;
}> {
  const dateKey = targetDateKey ?? getLagosDateKey();
  const runId = crypto.randomUUID().slice(0, 8);
  const startedAt = new Date().toISOString();
  const logId = insertScanLog({
    runId,
    dateKey,
    triggerType: 'RESULTS_CHECK',
    status: 'STARTED',
    startedAt,
    finishedAt: null,
    summary: `Running automatic results verification check${targetDateKey ? ` for ${targetDateKey}` : ''}.`,
    details: {},
    errorMessage: null,
  });

  try {
    const res = await runResultsVerification(targetDateKey);
    const slipsSettled = syncSportyBetSlipsSettlement(targetDateKey);
    updateScanLog(logId, {
      status: 'COMPLETE',
      finishedAt: new Date().toISOString(),
      summary: `Results check complete: ${res.checked} checked, ${res.settled} settled, ${res.unconfirmed} unconfirmed, ${res.stillPending} pending (${slipsSettled} SportyBet slip(s) updated).`,
      details: { ...res, slipsSettled },
      errorMessage: null,
    });
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Results check error';
    updateScanLog(logId, {
      status: 'FAILED',
      finishedAt: new Date().toISOString(),
      summary: `Results check failed: ${msg}`,
      details: {},
      errorMessage: msg,
    });
    throw err;
  }
}

export function startSchedulers(): void {
  const enabled = getSetting('scheduler_enabled', 'true') === 'true';
  const cronExpr = getSetting('scheduler_cron', '0 7 * * *');
  const resultsIntervalMin = Number(getSetting('results_check_interval_minutes', '30')) || 30;

  if (dailyCronTask) {
    dailyCronTask.stop();
    dailyCronTask = null;
  }
  if (resultsCronTask) {
    resultsCronTask.stop();
    resultsCronTask = null;
  }

  if (enabled && cron.validate(cronExpr)) {
    dailyCronTask = cron.schedule(
      cronExpr,
      () => {
        console.log('[scheduler] Triggering scheduled 7:00 AM Africa/Lagos daily analysis...');
        void runDailyAnalysisPipeline({ triggerType: 'SCHEDULED_7AM' });
      },
      { timezone: 'Africa/Lagos' }
    );
  }

  const resultsCron = `*/${Math.max(5, Math.min(59, resultsIntervalMin))} * * * *`;
  resultsCronTask = cron.schedule(
    resultsCron,
    () => {
      void runScheduledResultsCheck().catch((e) =>
        console.warn('[scheduler] Periodic results check error:', e)
      );
    },
    { timezone: 'Africa/Lagos' }
  );
}

export function updateSchedulerConfig(params: {
  enabled: boolean;
  resultsCheckIntervalMinutes: number;
}): void {
  setSetting('scheduler_enabled', params.enabled ? 'true' : 'false');
  setSetting(
    'results_check_interval_minutes',
    String(Math.max(5, Math.min(180, params.resultsCheckIntervalMinutes)))
  );
  startSchedulers();
}

export function ensureTodayDataOnStartup(): void {
  const dateKey = getLagosDateKey();
  const report = getDailyReport(dateKey);
  const existingPreds = getAnalyzedPredictionsByDate(dateKey);
  const hasAnySettled = existingPreds.some(
    (p) => p.decision !== 'REJECTED' && p.status !== 'PENDING'
  );
  const needsModelUpgradeScan =
    Boolean(report && report.modelVersion !== ACTIVE_MODEL_VERSION && !hasAnySettled);

  if (
    !report ||
    report.status === 'NOT_RUN' ||
    report.status === 'FAILED' ||
    existingPreds.length === 0 ||
    needsModelUpgradeScan
  ) {
    console.log(
      needsModelUpgradeScan
        ? `[startup] Upgrading today's edition (${dateKey}) from ${report?.modelVersion} to ${ACTIVE_MODEL_VERSION}...`
        : `[startup] No daily edition found for ${dateKey}; triggering automatic startup scan...`
    );
    void runDailyAnalysisPipeline({ triggerType: 'STARTUP' })
      .then(() => runScheduledResultsCheck().catch((e) => console.warn('[startup] Results check warn:', e)))
      .catch((err) => {
        console.error('[startup] Automatic startup scan failed:', err);
      });
    return;
  }

  const activeSlips = getActiveSportyBetSlipsByDate(dateKey);
  if (activeSlips.length === 0) {
    console.log(`[startup] Building missing SportyBet slips for ${dateKey}...`);
    void buildDailySportyBetDesk({ dateKey }).catch((err) => {
      console.error('[startup] Automatic SportyBet desk build failed:', err);
    });
  }

  setTimeout(() => {
    void runScheduledResultsCheck().catch((e) =>
      console.warn('[startup] Delayed results check warn:', e)
    );
  }, 5000);
}

