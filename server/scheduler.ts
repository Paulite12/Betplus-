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
import {
  collectValidatedFullScan,
  mergeSourceScanResult,
  type SourceCollectorFn,
} from './collectors/fullScanOrchestrator';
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
import { partitionCategoriesForBuild } from './sportybet/deskPolicy';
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
    summary: `Started ${options.triggerType} full-scan pipeline for ${dateKey}${options.onlySourceId ? ` (${options.onlySourceId})` : ''}.`,
    details: { retryAttempt: options.retryAttempt ?? 0 },
    errorMessage: null,
  });

  try {
    const collectorSpecs: Array<{ sourceId: SourceId; collect: SourceCollectorFn }> = [];
    if (!options.onlySourceId || options.onlySourceId === 'everydaywinningtips') {
      collectorSpecs.push({
        sourceId: 'everydaywinningtips',
        collect: () => collectEverydayWinningTips(dateKey, dateKey),
      });
    }
    if (!options.onlySourceId || options.onlySourceId === 'victorspredict') {
      collectorSpecs.push({
        sourceId: 'victorspredict',
        collect: () => collectVictorsPredict(dateKey, dateKey),
      });
    }
    if (!options.onlySourceId || options.onlySourceId === 'bet360prediction') {
      collectorSpecs.push({
        sourceId: 'bet360prediction',
        collect: () => collectBet360Prediction(dateKey, dateKey),
      });
    }

    // Complete validated full scanning (including bounded pre-analysis retries on failed sources/sections)
    // BEFORE deduplicating, analyzing predictions, or locking in SportyBet Desk slips.
    const scanValidation = await collectValidatedFullScan({
      collectors: collectorSpecs,
      maxRetryRounds: 2,
      retryDelayMs: 2500,
    });

    if (scanValidation.allSourcesFailed) {
      const errMsg =
        scanValidation.validationNotes.join(' ') ||
        'All configured prediction sources were unreachable after retries; skipping prediction determination.';
      updateScanLog(logId, {
        status: 'FAILED',
        finishedAt: new Date().toISOString(),
        summary: `Scan FAILED before analysis: ${errMsg}`,
        details: {
          retryRoundsExecuted: scanValidation.retryRoundsExecuted,
          retriedSources: scanValidation.retriedSources,
          validationNotes: scanValidation.validationNotes,
        },
        errorMessage: errMsg,
      });
      return { ok: false, report: null, error: errMsg };
    }

    // If retrying a single source, merge with existing today's coverage reports cleanly
    let coverageReports: SourceCoverageReport[] = scanValidation.coverageReports;
    if (options.onlySourceId) {
      const prevReport = getDailyReport(dateKey);
      if (prevReport) {
        const prevForSource = prevReport.coverageReports.find(
          (r) => r.sourceId === options.onlySourceId
        );
        const nextResult = scanValidation.results[0];
        if (prevForSource && nextResult) {
          const merged = mergeSourceScanResult(
            { coverage: prevForSource, rawPredictions: [] },
            nextResult
          );
          coverageReports = [
            ...prevReport.coverageReports.filter((r) => r.sourceId !== options.onlySourceId),
            merged.coverage,
          ];
        } else {
          coverageReports = [
            ...prevReport.coverageReports.filter((r) => r.sourceId !== options.onlySourceId),
            ...coverageReports,
          ];
        }
      }
    }

    const regressionAlerts = detectSourceRegressions(dateKey, coverageReports);

    const rawPredictions = scanValidation.rawPredictions;
    const { candidates, uniqueFixturesCount } = deduplicateRawPool(rawPredictions);
    const { analyzed, geminiUsed, geminiError, externalStats } = await analyzeCandidates(
      candidates,
      dateKey,
      dateKey
    );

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

    // Recompute sportsCovered from persisted latest revisions so immutable earlier-revision non-rejected sports are also reflected
    const persistedLatest = getAnalyzedPredictionsByDate(dateKey);
    const mergedSportsCovered = Array.from(
      new Set(persistedLatest.filter((a) => a.decision !== 'REJECTED').map((a) => a.sport))
    );
    if (mergedSportsCovered.length > report.sportsCovered.length) {
      report.sportsCovered = mergedSportsCovered;
      saveDailySnapshot({
        report,
        rawPredictions: [],
        analyzedPredictions: [],
      });
    }

    // Build SportyBet Desk only after validated full scan & prediction determination;
    // any already-verified booking codes for this date remain locked and untouched.
    let sportybetSummary = 'skipped';
    if (!options.onlySourceId && reportStatus !== 'FAILED') {
      try {
        const sbRes = await buildDailySportyBetDesk({ dateKey });
        sportybetSummary = sbRes.preservedExisting
          ? `${sbRes.slips.length} slips (${sbRes.message})`
          : sbRes.sportybetReachable
            ? `${sbRes.verifiedCount} SportyBet markets verified, ${sbRes.slips.length} slips built`
            : 'SportyBet unreachable (verification pending)';
      } catch (sbErr) {
        sportybetSummary = `SportyBet desk error: ${sbErr instanceof Error ? sbErr.message : String(sbErr)}`;
      }
    }

    const alertSuffix =
      regressionAlerts.length > 0 ? ` Alerts: ${regressionAlerts.length} section regression(s).` : '';
    const summary = `Scan ${reportStatus}: ${rawPredictions.length} raw, ${uniqueFixturesCount} unique fixtures, ${totalPublished} published, ${totalRisky} speculative, ${totalRejected} rejected. Full-scan retries: ${scanValidation.retryRoundsExecuted}. Gemini AI: ${geminiUsed ? 'active' : 'off'}. SportyBet: ${sportybetSummary}.${alertSuffix}`;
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
        retryRoundsExecuted: scanValidation.retryRoundsExecuted,
        retriedSources: scanValidation.retriedSources,
        isValidFullScan: scanValidation.isValidFullScan,
        validationNotes: scanValidation.validationNotes,
        geminiUsed,
        geminiError,
        externalStats,
        sportybetSummary,
        regressionAlerts,
      },
      errorMessage: geminiError || (regressionAlerts.length > 0 ? regressionAlerts[0] : null),
    });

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

  // Always run an initial results settlement check shortly after startup so historical slips & dashboard are up to date
  setTimeout(() => {
    void runScheduledResultsCheck().catch((e) =>
      console.warn('[startup] Initial results check warn:', e)
    );
  }, 1500);

  if (
    !report ||
    report.status === 'NOT_RUN' ||
    report.status === 'FAILED' ||
    existingPreds.length === 0
  ) {
    console.log(
      `[startup] No daily edition found for ${dateKey}; triggering automatic full-scan pipeline...`
    );
    void runDailyAnalysisPipeline({ triggerType: 'STARTUP' })
      .then(() => runScheduledResultsCheck().catch((e) => console.warn('[startup] Post-scan results check warn:', e)))
      .catch((err) => {
        console.error('[startup] Automatic startup scan failed:', err);
      });
    return;
  }

  const activeSlips = getActiveSportyBetSlipsByDate(dateKey);
  const { categoriesToBuild } = partitionCategoriesForBuild({
    existingActiveSlips: activeSlips,
  });
  if (categoriesToBuild.length > 0) {
    console.log(
      `[startup] Building ${categoriesToBuild.length} missing/unverified SportyBet slip(s) for ${dateKey} while preserving locked codes...`
    );
    void buildDailySportyBetDesk({ dateKey }).catch((err) => {
      console.error('[startup] Automatic SportyBet desk build failed:', err);
    });
  }
}

