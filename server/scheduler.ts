import crypto from 'node:crypto';
import cron, { type ScheduledTask } from 'node-cron';
import type {
  BackgroundJobRecord,
  DailyReport,
  RawPrediction,
  ScanLogEntry,
  SchedulerAuthorityMode,
  SlipCategory,
  SourceCoverageReport,
  SourceId,
} from '../src/types/prediction';
import { Bet360PredictionAdapter } from './collectors/adapters/bet360PredictionAdapter';
import { EverydayWinningTipsAdapter } from './collectors/adapters/everydayWinningTipsAdapter';
import { collectBet360Prediction } from './collectors/bet360Prediction';
import { deduplicateRawPool } from './collectors/deduplicator';
import { collectEverydayWinningTips } from './collectors/everydayWinningTips';
import { isSourceRetired } from './collectors/sourceRegistry';
import { runSourceScan } from './collectors/sourceScanEngine';
import {
  ACTIVE_MODEL_VERSION,
  getAnalyzedPredictionsByDate,
  getDailyReport,
  getPendingPredictionsForSettlement,
  getRawPredictionsByDate,
  getSetting,
  getSportyBetVerificationsByDate,
  insertScanLog,
  listArchiveDates,
  restoreClobberedBookedStage4Tickets,
  saveDailySnapshot,
  saveScanDiagnostics,
  setSetting,
  syncActiveTicketsSettlement,
  updateScanLog,
} from './db';
import { analyzeCandidates } from './engine/analyzer';
import { refreshEntityRatings } from './engine/ratingsEngine';
import { runResultsVerification } from './engine/resultsTracker';
import { buildScanDiagnostics } from './engine/scanDiagnostics';
import { getSupportedLaneConfig, shouldAutoBuildDeskAfterScan } from './engine/supportedLane';
import {
  claimNextBackgroundJob,
  completeBackgroundJob,
  computeProgressPercent,
  enqueueBackgroundJob,
  failOrRetryBackgroundJob,
  getActiveBackgroundJob,
  heartbeatBackgroundJob,
  listRecentBackgroundJobs,
  recoverStaleRunningJobs,
} from './jobs/jobQueue';
import { formatLagosDisplayDate, getLagosDateKey } from './logic/marketMath';
import { isPostgresConfigured } from './postgresDb';
import { assertAutomationAllowed } from './safety/controlPlane';
import {
  getLatestCapabilityProbe,
  probeSportyBetCapability,
} from './sportybet/capabilityProbe';
import {
  autoMintBookingCodesForStage4Tickets,
  buildDailySportyBetDesk,
  verifyAllSportyBetHistoryCodes,
  verifySportyBetCandidatesForDate,
} from './sportybet/deskService';

const WORKER_ID = `worker_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;

let dailyCronTask: ScheduledTask | null = null;
let nightlyResultsCronTask: ScheduledTask | null = null;
let resultsIntervalCronTask: ScheduledTask | null = null;
let deskRefreshCronTask: ScheduledTask | null = null;
let workerTimer: NodeJS.Timeout | null = null;
let workerLoopBusy = false;

export function getSchedulerAuthority(): SchedulerAuthorityMode {
  const configured = (process.env.SCHEDULER_AUTHORITY ?? '').trim().toLowerCase();
  if (configured === 'external') return 'external';
  if (configured === 'in_process') return 'in_process';
  return process.env.NODE_ENV === 'production' ? 'external' : 'in_process';
}

export async function isPipelineCurrentlyRunning(): Promise<boolean> {
  if (!isPostgresConfigured()) return false;
  const active = await getActiveBackgroundJob(['DAILY_SCAN', 'SOURCE_RETRY']);
  return Boolean(active);
}

async function detectSourceRegressions(
  dateKey: string,
  coverageReports: SourceCoverageReport[]
): Promise<string[]> {
  const archive = (await listArchiveDates()).filter((d) => d.dateKey < dateKey);
  if (archive.length === 0) return [];
  const prevReport = await getDailyReport(archive[0].dateKey);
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
  dateKeyOverride?: string;
  jobContext?: { jobId: string; workerId: string };
}): Promise<{
  ok: boolean;
  report: DailyReport | null;
  error?: string;
}> {
  const dateKey = options.dateKeyOverride ?? getLagosDateKey();
  const displayDate = formatLagosDisplayDate(dateKey);
  const runId = crypto.randomUUID().slice(0, 8);
  const startedAt = new Date().toISOString();

  let logId: number | null = null;

  const updateJobProgress = async (params: {
    currentStage: string;
    processedItems: number;
    totalItems: number;
    checkpointPatch?: Parameters<typeof heartbeatBackgroundJob>[0]['checkpointPatch'];
  }) => {
    if (!options.jobContext) return;
    await heartbeatBackgroundJob({
      jobId: options.jobContext.jobId,
      workerId: options.jobContext.workerId,
      currentStage: params.currentStage,
      processedItems: params.processedItems,
      totalItems: params.totalItems,
      progressPercent: computeProgressPercent(params.processedItems, params.totalItems),
      checkpointPatch: params.checkpointPatch,
    }).catch((err) => console.warn('[jobs] heartbeat warning:', err));
  };

  try {
    logId = await insertScanLog({
      runId,
      dateKey,
      triggerType: options.triggerType,
      status: 'STARTED',
      startedAt,
      finishedAt: null,
      summary: `Started ${options.triggerType} scan for ${dateKey}${options.onlySourceId ? ` (${options.onlySourceId})` : ''}.`,
      details: { retryAttempt: options.retryAttempt ?? 0, jobId: options.jobContext?.jobId ?? null },
      errorMessage: null,
    });

    const collectorTasks: Array<{
      sourceId: SourceId;
      sourceName: string;
      baseUrl: string;
      run: (
        onProgress?: (info: { stage: string; completedSections: number; totalSections: number }) => Promise<void> | void
      ) => Promise<{ coverage: SourceCoverageReport; rawPredictions: RawPrediction[] }>;
    }> = [];

    if (options.onlySourceId && isSourceRetired(options.onlySourceId)) {
      throw new Error(`Source "${options.onlySourceId}" is permanently retired and cannot be scanned.`);
    }

    if (!options.onlySourceId || options.onlySourceId === 'everydaywinningtips') {
      collectorTasks.push({
        sourceId: 'everydaywinningtips',
        sourceName: 'Everyday Winning Tips',
        baseUrl: 'https://www.everydaywinningtips.com.ng/',
        run: (onProg) => collectEverydayWinningTips(dateKey, dateKey, onProg),
      });
    }
    if (!options.onlySourceId || options.onlySourceId === 'bet360prediction') {
      collectorTasks.push({
        sourceId: 'bet360prediction',
        sourceName: 'Bet360 Prediction',
        baseUrl: 'https://bet360prediction.com/',
        run: (onProg) => collectBet360Prediction(dateKey, dateKey, onProg),
      });
    }

    const totalSteps = collectorTasks.length * 10 + 10; // ~10 units per source + 10 for quant analysis/persist
    await updateJobProgress({
      currentStage: 'SCANNING_SOURCES',
      processedItems: 1,
      totalItems: totalSteps,
      checkpointPatch: { message: `Scanning ${collectorTasks.length} source(s) concurrently...` },
    });

    const collected: Array<{ coverage: SourceCoverageReport; rawPredictions: RawPrediction[] }> = [];
    const collectorFailures: SourceCoverageReport[] = [];
    const completedSources: SourceId[] = [];

    if (!options.onlySourceId && collectorTasks.length > 1) {
      const progressBySource = new Map<SourceId, { completedSections: number; totalSections: number }>();
      try {
        const scanRes = await runSourceScan({
          adapters: [new EverydayWinningTipsAdapter(), new Bet360PredictionAdapter()],
          dateKey,
          triggerType: options.triggerType,
          persistToDb: true,
          onProgress: async (info) => {
            progressBySource.set(info.sourceId, {
              completedSections: info.completedSections,
              totalSections: info.totalSections,
            });
            let totalCompleted = 0;
            let totalSections = 0;
            for (const p of progressBySource.values()) {
              totalCompleted += p.completedSections;
              totalSections += p.totalSections;
            }
            const frac = totalSections > 0 ? Math.min(1, totalCompleted / totalSections) : 0;
            await updateJobProgress({
              currentStage: 'SCANNING_SOURCES',
              processedItems: Math.max(1, Math.round(frac * collectorTasks.length * 10)),
              totalItems: totalSteps,
              checkpointPatch: {
                currentSource: info.sourceId,
                completedSections: totalCompleted,
                totalSections,
                message: `Scanning sources in parallel (${totalCompleted}/${totalSections} sections)...`,
              },
            });
          },
        });

        for (const cov of scanRes.coverageReports) {
          const sourceRaw = scanRes.rawPredictions.filter((r) => r.sourceId === cov.sourceId);
          if (cov.scanStatus === 'FAILED' && !cov.reachable) {
            collectorFailures.push(cov);
          } else {
            completedSources.push(cov.sourceId);
            collected.push({ coverage: cov, rawPredictions: sourceRaw });
          }
        }
      } catch (reason) {
        const errorMessage = reason instanceof Error ? reason.message : String(reason);
        for (const task of collectorTasks) {
          collectorFailures.push({
            sourceId: task.sourceId,
            sourceName: task.sourceName,
            baseUrl: task.baseUrl,
            reachable: false,
            robotsAllowed: false,
            scanStatus: 'FAILED',
            sectionsDiscovered: 0,
            sectionsAccessed: 0,
            sectionsScanned: 0,
            sectionsFailed: 1,
            sectionsRestricted: 0,
            sectionsUnscanned: 0,
            rawPredictionsCollected: 0,
            uniqueFixturesCollected: 0,
            marketsCollected: 0,
            duplicateEntries: 0,
            staleOrInvalidEntries: 0,
            layoutFingerprint: '',
            layoutChanged: false,
            errorMessage,
            sections: [],
          });
        }
      }
    } else {
      for (let idx = 0; idx < collectorTasks.length; idx++) {
        const task = collectorTasks[idx];
        await updateJobProgress({
          currentStage: `SCANNING_${task.sourceId.toUpperCase()}`,
          processedItems: idx * 10 + 1,
          totalItems: totalSteps,
          checkpointPatch: {
            currentSource: task.sourceId,
            completedSources: [...completedSources],
            message: `Scanning ${task.sourceName}...`,
          },
        });
        try {
          const value = await task.run(async (info) => {
            const frac = info.totalSections > 0 ? Math.min(1, info.completedSections / info.totalSections) : 0;
            await updateJobProgress({
              currentStage: `SCANNING_${task.sourceId.toUpperCase()}`,
              processedItems: idx * 10 + Math.round(frac * 9),
              totalItems: totalSteps,
              checkpointPatch: {
                currentSource: task.sourceId,
                completedSources: [...completedSources],
                completedSections: info.completedSections,
                totalSections: info.totalSections,
                message: `${task.sourceName}: scanned ${info.completedSections}/${info.totalSections} section(s)`,
              },
            });
          });
          completedSources.push(task.sourceId);
          collected.push(value);
        } catch (reason) {
          const errorMessage = reason instanceof Error ? reason.message : String(reason);
          collectorFailures.push({
            sourceId: task.sourceId,
            sourceName: task.sourceName,
            baseUrl: task.baseUrl,
            reachable: false,
            robotsAllowed: false,
            scanStatus: 'FAILED',
            sectionsDiscovered: 0,
            sectionsAccessed: 0,
            sectionsScanned: 0,
            sectionsFailed: 1,
            sectionsRestricted: 0,
            sectionsUnscanned: 0,
            rawPredictionsCollected: 0,
            uniqueFixturesCollected: 0,
            marketsCollected: 0,
            duplicateEntries: 0,
            staleOrInvalidEntries: 0,
            layoutFingerprint: '',
            layoutChanged: false,
            errorMessage,
            sections: [],
          });
        }
      }
    }

    // If retrying a single source, merge with existing today's coverage reports & preserved raw predictions
    let coverageReports: SourceCoverageReport[] = [...collected.map((c) => c.coverage), ...collectorFailures];
    let rawPredictions = collected.flatMap((c) => c.rawPredictions);

    if (options.onlySourceId) {
      const prevReport = await getDailyReport(dateKey);
      if (prevReport) {
        const mergedCov = prevReport.coverageReports.filter((r) => r.sourceId !== options.onlySourceId);
        coverageReports = [...mergedCov, ...coverageReports];
      }
      const prevRaw = await getRawPredictionsByDate(dateKey);
      const preservedOtherRaw = prevRaw.filter((r) => r.sourceId !== options.onlySourceId);
      rawPredictions = [...preservedOtherRaw, ...rawPredictions];
    }

    const regressionAlerts = await detectSourceRegressions(dateKey, coverageReports);

    await updateJobProgress({
      currentStage: 'DEDUPLICATING_AND_ANALYZING',
      processedItems: collectorTasks.length * 10 + 3,
      totalItems: totalSteps,
      checkpointPatch: {
        currentSource: null,
        completedSources: [...completedSources],
        message: `Analyzing ${rawPredictions.length} collected raw entries...`,
      },
    });

    const { candidates, uniqueFixturesCount } = deduplicateRawPool(rawPredictions);
    const { analyzed, geminiUsed, geminiError, externalStats, diagnosticMeta } = await analyzeCandidates(
      candidates,
      dateKey,
      dateKey
    );

    await updateJobProgress({
      currentStage: 'SAVING_SNAPSHOT',
      processedItems: totalSteps - 2,
      totalItems: totalSteps,
      checkpointPatch: {
        message: `Persisting ${analyzed.length} analyzed predictions to PostgreSQL...`,
      },
    });

    const totalSectionsDiscovered = coverageReports.reduce((a, c) => a + c.sectionsDiscovered, 0);
    const totalSectionsScanned = coverageReports.reduce((a, c) => a + c.sectionsScanned, 0);
    const anyIncomplete = coverageReports.some(
      (c) =>
        c.scanStatus === 'FAILED' ||
        c.scanStatus === 'PARTIAL' ||
        c.sectionsFailed > 0 ||
        c.sectionsRestricted > 0 ||
        (c.sectionsUnscanned ?? 0) > 0
    );
    const allFailed =
      coverageReports.length > 0 && coverageReports.every((c) => c.scanStatus === 'FAILED');

    const totalPublished = analyzed.filter((a) => a.decision === 'PUBLISHED').length;
    const totalRisky = analyzed.filter((a) => a.decision === 'RISKY').length;
    const totalRejected = analyzed.filter((a) => a.decision === 'REJECTED').length;
    const totalSourceOnly = analyzed.filter((a) => a.decision === 'SOURCE_ONLY').length;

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
      totalSourceOnly,
      sportsCovered: Array.from(sportsSet),
      coverageReports,
      regressionAlerts,
    };

    await saveDailySnapshot({
      report,
      rawPredictions,
      analyzedPredictions: analyzed,
    });

    const diagnostics = buildScanDiagnostics({
      report,
      rawPredictions,
      analyzedPredictions: analyzed,
      diagnosticMeta,
      externalStats,
      geminiError,
      reconstructedFromStoredData: false,
      includeRecordTraces: true,
    });
    await saveScanDiagnostics(diagnostics);

    // Automatically verify all SportyBet booking codes (pre-kickoff share checks & settled outcomes) after each scan
    const codeVerif = await verifyAllSportyBetHistoryCodes({ triggerResultsCheck: true }).catch((err) => {
      console.warn('[sportybet] post-scan history code verification warn:', err);
      return null;
    });

    // Automatically verify SportyBet markets, build active BetPulse tickets, and auto-mint shareable booking codes
    // without requiring manual approval (never places bets; still gated by kill switch, feature flags, probe & circuit breaker).
    let sportybetSummary = 'skipped — no published predictions';
    const deskGate = await assertAutomationAllowed('AUTO_DESK');
    const supportedCfg = getSupportedLaneConfig();
    const shouldBuildDesk = shouldAutoBuildDeskAfterScan({
      totalPublished,
      totalAnalyzed: analyzed.length,
      supportedLaneEnabled: supportedCfg.enabled,
    });
    if (!deskGate.allowed) {
      sportybetSummary = `desk paused (${deskGate.reason ?? 'safety control'})`;
    } else if (shouldBuildDesk) {
      const deskRes = await buildDailySportyBetDesk({ dateKey }).catch((err) => {
        console.warn('[sportybet] post-scan automatic desk build warn:', err);
        return null;
      });
      if (deskRes && deskRes.ok) {
        const mintGate = await assertAutomationAllowed('AUTO_BOOKING_CODES');
        if (mintGate.allowed) {
          const probe = await getLatestCapabilityProbe();
          const probeAgeMs = Date.now() - Date.parse(probe.checkedAt || '');
          const effectiveProbe =
            probe.status === 'VERIFIED' && Number.isFinite(probeAgeMs) && probeAgeMs < 6 * 3600_000
              ? probe
              : await probeSportyBetCapability();
          if (effectiveProbe.status === 'VERIFIED') {
            const mintRes = await autoMintBookingCodesForStage4Tickets({ dateKey }).catch((err) => {
              console.warn('[sportybet] post-scan auto-mint warn:', err);
              return null;
            });
            sportybetSummary = mintRes
              ? `desk built (${deskRes.verifiedCount} verified); booking codes: ${mintRes.mintedCount} minted, ${mintRes.reusedCount} reused`
              : `desk built (${deskRes.verifiedCount} verified); auto-mint encountered error`;
          } else {
            sportybetSummary = `desk built (${deskRes.verifiedCount} verified); auto-mint deferred (probe ${effectiveProbe.status})`;
          }
        } else {
          sportybetSummary = `desk built (${deskRes.verifiedCount} verified); auto-mint paused (${mintGate.reason ?? 'flag off'})`;
        }
      } else {
        sportybetSummary = deskRes?.message ?? 'desk build unavailable';
      }
    }

    if (codeVerif) {
      sportybetSummary = `${sportybetSummary}; history verified (${codeVerif.totals.won} WON, ${codeVerif.totals.lost} LOST, ${codeVerif.totals.pending} PENDING)`;
    }

    const alertSuffix =
      regressionAlerts.length > 0 ? ` Alerts: ${regressionAlerts.length} section regression(s).` : '';
    const summary = `Scan ${reportStatus}: ${rawPredictions.length} raw, ${uniqueFixturesCount} unique fixtures, ${totalPublished} qualified, ${totalRisky} high risk, ${totalSourceOnly} source-only, ${totalRejected} rejected. Gemini AI: ${geminiUsed ? 'active' : 'off'}. SportyBet: ${sportybetSummary}.${alertSuffix}`;
    await updateScanLog(logId, {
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
        totalSourceOnly,
        totalRejected,
        geminiUsed,
        geminiError,
        externalStats,
        sportybetSummary,
        codeVerification: codeVerif,
        regressionAlerts,
        diagnosticsReconciled: diagnostics.reconciliation.isReconciled,
        diagnosticsCategoryTotals: diagnostics.categoryTotals,
      },
      errorMessage: geminiError || (regressionAlerts.length > 0 ? regressionAlerts[0] : null),
    });

    // Durable retry job if scheduled run had a transient failure and hasn't retried yet
    const failedSource = coverageReports.find(
      (c) => c.scanStatus === 'FAILED' || c.sectionsFailed > 0
    );
    if (
      options.triggerType === 'SCHEDULED_7AM' &&
      failedSource &&
      (options.retryAttempt ?? 0) < 1 &&
      isPostgresConfigured()
    ) {
      const nextAttempt = (options.retryAttempt ?? 0) + 1;
      await enqueueBackgroundJob({
        jobType: 'SOURCE_RETRY',
        dateKey,
        idempotencyKey: `retry:${dateKey}:attempt${nextAttempt}`,
        payload: {
          triggerType: 'RETRY',
          retryAttempt: nextAttempt,
          onlySourceId: failedSource.sourceId,
        },
        runAfter: new Date(Date.now() + 30_000).toISOString(),
        maxAttempts: 2,
      }).catch((e) => console.warn('[jobs] failed to enqueue auto-retry:', e));
    }

    return { ok: true, report };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Pipeline execution error';
    if (logId !== null) {
      await updateScanLog(logId, {
        status: 'FAILED',
        finishedAt: new Date().toISOString(),
        summary: `Pipeline failed: ${msg}`,
        details: {},
        errorMessage: msg,
      }).catch(() => undefined);
    }

    if (
      options.triggerType === 'SCHEDULED_7AM' &&
      (options.retryAttempt ?? 0) < 1 &&
      isPostgresConfigured()
    ) {
      const nextAttempt = (options.retryAttempt ?? 0) + 1;
      await enqueueBackgroundJob({
        jobType: 'SOURCE_RETRY',
        dateKey,
        idempotencyKey: `retry:${dateKey}:attempt${nextAttempt}`,
        payload: {
          triggerType: 'RETRY',
          retryAttempt: nextAttempt,
        },
        runAfter: new Date(Date.now() + 30_000).toISOString(),
        maxAttempts: 2,
      }).catch(() => undefined);
    }

    return { ok: false, report: null, error: msg };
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
  let logId: number | null = null;

  try {
    logId = await insertScanLog({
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
    const res = await runResultsVerification(targetDateKey);
    const ticketsSettled = await syncActiveTicketsSettlement(targetDateKey);
    const codeVerif = await verifyAllSportyBetHistoryCodes({
      dateKey: targetDateKey,
      triggerResultsCheck: false,
    }).catch((err) => {
      console.warn('[sportybet] post-results history code verification warn:', err);
      return null;
    });
    await updateScanLog(logId, {
      status: 'COMPLETE',
      finishedAt: new Date().toISOString(),
      summary: `Results check complete: ${res.checked} checked, ${res.settled} settled, ${res.unconfirmed} unconfirmed, ${res.stillPending} pending (${ticketsSettled} ticket(s) updated${codeVerif ? `; codes ${codeVerif.totals.won} WON / ${codeVerif.totals.lost} LOST / ${codeVerif.totals.pending} PENDING` : ''}).`,
      details: { ...res, ticketsSettled, codeVerification: codeVerif },
      errorMessage: null,
    });
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Results check error';
    if (logId !== null) {
      await updateScanLog(logId, {
        status: 'FAILED',
        finishedAt: new Date().toISOString(),
        summary: `Results check failed: ${msg}`,
        details: {},
        errorMessage: msg,
      }).catch(() => undefined);
    }
    throw err;
  }
}

async function executeClaimedJob(job: BackgroundJobRecord): Promise<void> {
  const leaseMs = 180_000;
  const heartbeatInterval = setInterval(() => {
    void heartbeatBackgroundJob({
      jobId: job.id,
      workerId: WORKER_ID,
      leaseMs,
    }).catch(() => undefined);
  }, 60_000);

  try {
    if (job.jobType === 'DAILY_SCAN' || job.jobType === 'SOURCE_RETRY') {
      const payload = job.payload as {
        triggerType?: ScanLogEntry['triggerType'];
        onlySourceId?: SourceId;
        retryAttempt?: number;
      };
      const triggerType =
        payload.triggerType ?? (job.jobType === 'SOURCE_RETRY' ? 'RETRY' : 'MANUAL');
      const result = await runDailyAnalysisPipeline({
        triggerType,
        onlySourceId: payload.onlySourceId,
        retryAttempt: payload.retryAttempt,
        dateKeyOverride: job.dateKey,
        jobContext: { jobId: job.id, workerId: WORKER_ID },
      });

      if (!result.ok || !result.report) {
        await failOrRetryBackgroundJob({
          jobId: job.id,
          workerId: WORKER_ID,
          errorMessage: result.error || 'Daily analysis pipeline failed.',
        });
        return;
      }

      const r = result.report;
      await completeBackgroundJob({
        jobId: job.id,
        workerId: WORKER_ID,
        summary: `Scan ${r.status}: ${r.totalRawCollected} raw, ${r.totalUniqueFixtures} unique, ${r.totalPublished} qualified, ${r.totalRisky} high risk, ${r.totalSourceOnly ?? 0} source-only, ${r.totalRejected} rejected.`,
        checkpointPatch: {
          message: `Completed daily edition ${r.dateKey} (${r.status}).`,
        },
      });
      return;
    }

    if (job.jobType === 'RESULTS_CHECK') {
      const payload = job.payload as { targetDateKey?: string };
      await heartbeatBackgroundJob({
        jobId: job.id,
        workerId: WORKER_ID,
        leaseMs,
        currentStage: 'VERIFYING_SCORES',
        processedItems: 1,
        totalItems: 3,
        progressPercent: 30,
        checkpointPatch: { message: 'Querying independent score providers...' },
      });
      const summary = await runScheduledResultsCheck(payload.targetDateKey);
      // Incrementally update persisted non-football Elo ratings from free live feeds (non-blocking)
      let ratingsApplied = 0;
      try {
        const ratRes = await refreshEntityRatings({ includeHistoricalSeed: false });
        ratingsApplied = ratRes.results.reduce((s, r) => s + r.matchesApplied, 0);
      } catch (err) {
        console.warn('[ratingsEngine] Incremental live update skipped:', err instanceof Error ? err.message : err);
      }
      await completeBackgroundJob({
        jobId: job.id,
        workerId: WORKER_ID,
        summary: `Results verification complete: ${summary.checked} checked, ${summary.settled} settled, ${summary.unconfirmed} unconfirmed, ${summary.stillPending} pending${ratingsApplied > 0 ? `, ${ratingsApplied} rating matches applied` : ''}.`,
        checkpointPatch: { details: { ...summary, ratingsMatchesApplied: ratingsApplied } },
      });
      return;
    }

    if (job.jobType === 'SPORTYBET_VERIFY') {
      await heartbeatBackgroundJob({
        jobId: job.id,
        workerId: WORKER_ID,
        leaseMs,
        currentStage: 'VERIFYING_SPORTYBET_MARKETS',
        processedItems: 1,
        totalItems: 2,
        progressPercent: 45,
        checkpointPatch: { message: 'Matching predictions against live SportyBet Nigeria markets...' },
      });
      const res = await verifySportyBetCandidatesForDate(job.dateKey);
      if (!res.ok && !res.sportybetReachable) {
        await failOrRetryBackgroundJob({
          jobId: job.id,
          workerId: WORKER_ID,
          errorMessage: res.message,
        });
        return;
      }
      await completeBackgroundJob({
        jobId: job.id,
        workerId: WORKER_ID,
        summary: res.message,
        checkpointPatch: {
          details: { verifiedCount: res.verifiedCount, unavailableCount: res.unavailableCount },
        },
      });
      return;
    }

    if (job.jobType === 'SPORTYBET_BUILD') {
      const payload = job.payload as {
        onlyCategory?: SlipCategory;
      };
      await heartbeatBackgroundJob({
        jobId: job.id,
        workerId: WORKER_ID,
        leaseMs,
        currentStage: 'BUILDING_APPROVED_SLIPS',
        processedItems: 1,
        totalItems: 3,
        progressPercent: 40,
        checkpointPatch: { message: 'Re-checking live SportyBet odds and generating approved slips...' },
      });
      const res = await buildDailySportyBetDesk({
        dateKey: job.dateKey,
        onlyCategory: payload.onlyCategory,
      });
      if (!res.ok) {
        await failOrRetryBackgroundJob({
          jobId: job.id,
          workerId: WORKER_ID,
          errorMessage: res.message,
        });
        return;
      }
      let finalSummary = res.message;
      const mintGate = await assertAutomationAllowed('AUTO_BOOKING_CODES');
      if (mintGate.allowed) {
        const probe = await getLatestCapabilityProbe();
        const probeAgeMs = Date.now() - Date.parse(probe.checkedAt || '');
        const effectiveProbe =
          probe.status === 'VERIFIED' && Number.isFinite(probeAgeMs) && probeAgeMs < 6 * 3600_000
            ? probe
            : await probeSportyBetCapability();
        if (effectiveProbe.status === 'VERIFIED') {
          const mintRes = await autoMintBookingCodesForStage4Tickets({ dateKey: job.dateKey }).catch((err) => {
            console.warn('[sportybet] SPORTYBET_BUILD auto-mint warn:', err);
            return null;
          });
          if (mintRes) {
            finalSummary = `${res.message} | Booking codes: ${mintRes.mintedCount} minted, ${mintRes.reusedCount} reused`;
          }
        }
      }
      await completeBackgroundJob({
        jobId: job.id,
        workerId: WORKER_ID,
        summary: finalSummary,
        checkpointPatch: {
          details: { verifiedCount: res.verifiedCount, slipCount: res.slips.length },
        },
      });
      return;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[worker] Job ${job.jobType} (${job.id}) failed:`, msg);
    await failOrRetryBackgroundJob({
      jobId: job.id,
      workerId: WORKER_ID,
      errorMessage: msg,
    }).catch(() => undefined);
  } finally {
    clearInterval(heartbeatInterval);
  }
}

export async function processNextBackgroundJob(): Promise<boolean> {
  if (!isPostgresConfigured() || workerLoopBusy) return false;
  workerLoopBusy = true;
  try {
    await recoverStaleRunningJobs();
    const job = await claimNextBackgroundJob(WORKER_ID, 150_000);
    if (!job) return false;
    await executeClaimedJob(job);
    return true;
  } catch (err) {
    console.warn('[jobs] worker poll error:', err);
    return false;
  } finally {
    workerLoopBusy = false;
  }
}

export function kickBackgroundWorker(): void {
  if (!isPostgresConfigured()) return;
  setImmediate(() => {
    void processNextBackgroundJob().then((processed) => {
      if (processed) {
        kickBackgroundWorker();
      }
    });
  });
}

export function startBackgroundWorkerLoop(): void {
  if (!isPostgresConfigured()) return;
  if (workerTimer) return;
  // Idle fallback poll every 60s instead of 4s (cuts idle DB egress/queries by ~93%).
  // Newly enqueued jobs wake the worker immediately via kickBackgroundWorker().
  workerTimer = setInterval(() => {
    void processNextBackgroundJob();
  }, 60_000);
  // Immediately recover any stale running jobs on boot and check queue
  kickBackgroundWorker();
}

export function stopBackgroundWorkerLoop(): void {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
}

export async function startSchedulers(): Promise<void> {
  if (!isPostgresConfigured()) {
    console.warn('[scheduler] Database not configured; background worker and cron schedulers disabled.');
    return;
  }

  startBackgroundWorkerLoop();

  if (dailyCronTask) {
    dailyCronTask.stop();
    dailyCronTask = null;
  }
  if (nightlyResultsCronTask) {
    nightlyResultsCronTask.stop();
    nightlyResultsCronTask = null;
  }
  if (resultsIntervalCronTask) {
    resultsIntervalCronTask.stop();
    resultsIntervalCronTask = null;
  }
  if (deskRefreshCronTask) {
    deskRefreshCronTask.stop();
    deskRefreshCronTask = null;
  }

  const authority = getSchedulerAuthority();
  if (authority !== 'in_process') {
    console.log(
      '[scheduler] Scheduling authority is "external": in-process node-cron timers skipped to prevent duplicate triggers. Durable job worker loop remains active.'
    );
    return;
  }

  const enabled = (await getSetting('scheduler_enabled', 'true')) === 'true';
  const cronExpr = await getSetting('scheduler_cron', '0 7 * * *');
  const resultsIntervalMin = Number(await getSetting('results_check_interval_minutes', '30')) || 30;

  if (enabled && cron.validate(cronExpr)) {
    dailyCronTask = cron.schedule(
      cronExpr,
      () => {
        const lagosDateKey = getLagosDateKey();
        console.log(`[scheduler] Enqueueing 7:00 AM Africa/Lagos daily scan for ${lagosDateKey}...`);
        void enqueueBackgroundJob({
          jobType: 'DAILY_SCAN',
          dateKey: lagosDateKey,
          idempotencyKey: `daily-scan:${lagosDateKey}:scheduled`,
          payload: { triggerType: 'SCHEDULED_7AM' },
          maxAttempts: 2,
        }).then(() => kickBackgroundWorker());
      },
      { timezone: 'Africa/Lagos' }
    );
  }

  // Dedicated 23:00 Africa/Lagos nightly results review job
  nightlyResultsCronTask = cron.schedule(
    '0 23 * * *',
    () => {
      const lagosDateKey = getLagosDateKey();
      console.log(`[scheduler] Enqueueing 23:00 Africa/Lagos results review for ${lagosDateKey}...`);
      void enqueueBackgroundJob({
        jobType: 'RESULTS_CHECK',
        dateKey: lagosDateKey,
        idempotencyKey: `results-nightly:${lagosDateKey}`,
        payload: {},
        maxAttempts: 2,
      }).then(() => kickBackgroundWorker());
    },
    { timezone: 'Africa/Lagos' }
  );

  // Periodic results check with idempotent slot key so overlapping checks never duplicate
  const clampedMin = Math.max(5, Math.min(59, resultsIntervalMin));
  const resultsCron = `*/${clampedMin} * * * *`;
  resultsIntervalCronTask = cron.schedule(
    resultsCron,
    () => {
      const lagosDateKey = getLagosDateKey();
      const slot = Math.floor(Date.now() / (clampedMin * 60_000));
      void enqueueBackgroundJob({
        jobType: 'RESULTS_CHECK',
        dateKey: lagosDateKey,
        idempotencyKey: `results-interval:${lagosDateKey}:${slot}`,
        payload: {},
        maxAttempts: 1,
      })
        .then(() => kickBackgroundWorker())
        .catch((e) => console.warn('[scheduler] Periodic results check enqueue warn:', e));
    },
    { timezone: 'Africa/Lagos' }
  );

  // Periodic SportyBet desk verification & ticket refresh (every 2 hours Lagos time)
  deskRefreshCronTask = cron.schedule(
    '0 */2 * * *',
    () => {
      const lagosDateKey = getLagosDateKey();
      const slot = Math.floor(Date.now() / (120 * 60_000));
      void (async () => {
        const deskGate = await assertAutomationAllowed('AUTO_DESK');
        if (!deskGate.allowed) return;
        const preds = await getAnalyzedPredictionsByDate(lagosDateKey);
        if (preds.length === 0) return;
        await enqueueBackgroundJob({
          jobType: 'SPORTYBET_BUILD',
          dateKey: lagosDateKey,
          idempotencyKey: `sportybet-build:${lagosDateKey}:slot-${slot}`,
          payload: {},
          maxAttempts: 2,
        });
        kickBackgroundWorker();
      })().catch((e) => console.warn('[scheduler] Periodic desk refresh enqueue warn:', e));
    },
    { timezone: 'Africa/Lagos' }
  );

  // Non-blocking startup self-check: verify SportyBet capability probe and refresh empty Desk once per date.
  setTimeout(() => {
    void (async () => {
      try {
        const probe = await getLatestCapabilityProbe();
        const probeAgeMs = Date.now() - Date.parse(probe.checkedAt || '');
        if (probe.status !== 'VERIFIED' || !Number.isFinite(probeAgeMs) || probeAgeMs >= 6 * 3600_000) {
          const freshProbe = await probeSportyBetCapability();
          console.log(`[scheduler] Startup SportyBet capability probe: ${freshProbe.status}`);
        }
        const lagosDateKey = getLagosDateKey();
        const [verifications, todayPreds] = await Promise.all([
          getSportyBetVerificationsByDate(lagosDateKey),
          getAnalyzedPredictionsByDate(lagosDateKey),
        ]);
        const deskGate = await assertAutomationAllowed('AUTO_DESK');
        if (deskGate.allowed && verifications.length === 0) {
          if (todayPreds.length > 0) {
            console.log(`[scheduler] Empty SportyBet Desk for ${lagosDateKey} (${todayPreds.length} predictions exist); enqueueing SPORTYBET_BUILD...`);
            await enqueueBackgroundJob({
              jobType: 'SPORTYBET_BUILD',
              dateKey: lagosDateKey,
              idempotencyKey: `sportybet-build:${lagosDateKey}:startup-empty-desk`,
              payload: {},
              maxAttempts: 2,
            });
          } else {
            console.log(`[scheduler] Empty SportyBet Desk & slate for ${lagosDateKey}; enqueueing refresh scan...`);
            await enqueueBackgroundJob({
              jobType: 'DAILY_SCAN',
              dateKey: lagosDateKey,
              idempotencyKey: `daily-scan:${lagosDateKey}:stage4-v24-refresh`,
              payload: { triggerType: 'STARTUP_REFRESH' },
              maxAttempts: 2,
            });
          }
          kickBackgroundWorker();
        } else {
          const mintGate = await assertAutomationAllowed('AUTO_BOOKING_CODES');
          const latestProbe = await getLatestCapabilityProbe();
          if (mintGate.allowed && latestProbe.status === 'VERIFIED') {
            const mintRes = await autoMintBookingCodesForStage4Tickets({ dateKey: lagosDateKey }).catch((err) => {
              console.warn('[scheduler] Startup Stage 4 auto-mint warn:', err);
              return null;
            });
            if (mintRes && (mintRes.mintedCount > 0 || mintRes.reusedCount > 0)) {
              console.log(
                `[scheduler] Startup Stage 4 auto-mint: ${mintRes.mintedCount} minted, ${mintRes.reusedCount} reused`
              );
            }
          }
        }
      } catch (err) {
        console.warn('[scheduler] Startup self-check warn:', err instanceof Error ? err.message : err);
      }
    })();
  }, 3000);
}

export async function updateSchedulerConfig(params: {
  enabled: boolean;
  resultsCheckIntervalMinutes: number;
}): Promise<void> {
  await setSetting('scheduler_enabled', params.enabled ? 'true' : 'false');
  await setSetting(
    'results_check_interval_minutes',
    String(Math.max(5, Math.min(180, params.resultsCheckIntervalMinutes)))
  );
  await startSchedulers();
}

export async function ensureTodayDataOnStartup(): Promise<void> {
  if (!isPostgresConfigured()) return;
  if (process.env.NODE_ENV === 'production' && process.env.STARTUP_SCAN_ENABLED !== 'true') {
    console.log('[startup] Automatic scan disabled in production; use the scheduled or manual scan trigger.');
    return;
  }

  const dateKey = getLagosDateKey();
  const report = await getDailyReport(dateKey);
  const existingPreds = await getAnalyzedPredictionsByDate(dateKey);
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
        ? `[startup] Queueing upgrade scan for today's edition (${dateKey}) to ${ACTIVE_MODEL_VERSION}...`
        : `[startup] No daily edition found for ${dateKey}; queueing startup scan...`
    );
    await enqueueBackgroundJob({
      jobType: 'DAILY_SCAN',
      dateKey,
      idempotencyKey: `daily-scan:${dateKey}:startup`,
      payload: { triggerType: 'STARTUP' },
      maxAttempts: 2,
    });
    kickBackgroundWorker();
    return;
  }

  setTimeout(() => {
    void (async () => {
      const restoredCount = await restoreClobberedBookedStage4Tickets().catch((err) => {
        console.warn('[startup] Restore clobbered booked tickets warn:', err);
        return 0;
      });
      if (restoredCount > 0) {
        console.log(`[startup] Restored ${restoredCount} previously booked ticket(s) that were overwritten by empty rebuilds.`);
      }
      const pendingAll = await getPendingPredictionsForSettlement().catch(() => []);
      const hasStalePriorDay = pendingAll.some((p) => p.dateKey < dateKey);
      const hasUnconfirmed = pendingAll.some((p) => p.status === 'RESULT UNCONFIRMED');
      const needsCatchup = hasStalePriorDay || restoredCount > 0 || hasUnconfirmed;
      const idempotencyKey = needsCatchup
        ? `results-startup-catchup:${dateKey}:${Math.floor(Date.now() / 60_000)}`
        : `results-startup:${dateKey}`;
      if (hasStalePriorDay) {
        console.log(
          `[startup] Detected ${pendingAll.filter((p) => p.dateKey < dateKey).length} unsettled prior-day prediction(s); queueing immediate catch-up results check...`
        );
      }
      await enqueueBackgroundJob({
        jobType: 'RESULTS_CHECK',
        dateKey,
        idempotencyKey,
        payload: {},
        maxAttempts: 2,
      });
      kickBackgroundWorker();
    })().catch((e) => console.warn('[startup] Delayed results check enqueue warn:', e));
  }, 5000);
}

export interface LagosDailySlotStatus {
  due: boolean;
  dateKey: string;
  idempotencyKey: string;
  lagosHour: number;
  lagosMinute: number;
}

export function isDailyScanDueForLagosSlot(
  now: Date = new Date(),
  options: { scanHour?: number; hasScanForSlot?: boolean } = {}
): LagosDailySlotStatus {
  const scanHour = options.scanHour ?? 7;
  const dateKey = getLagosDateKey(now);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const lagosHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
  const lagosMinute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const idempotencyKey = `daily-scan:${dateKey}:slot-${String(scanHour).padStart(2, '0')}00`;
  const due = lagosHour >= scanHour && !options.hasScanForSlot;
  return { due, dateKey, idempotencyKey, lagosHour, lagosMinute };
}

export async function ensureScheduledTickJobs(now: Date = new Date()): Promise<{
  dateKey: string;
  slotIdempotencyKey: string;
  scanEnqueued: boolean;
  scanJobId: string | null;
  deskBuildEnqueued: boolean;
  deskBuildJobId: string | null;
  reason: string;
}> {
  const dateKey = getLagosDateKey(now);
  const initialSlot = isDailyScanDueForLagosSlot(now, { scanHour: 7, hasScanForSlot: false });

  const recentJobs = await listRecentBackgroundJobs(40).catch(() => []);
  const hasSlotScan = recentJobs.some(
    (j) =>
      j.jobType === 'DAILY_SCAN' &&
      j.dateKey === dateKey &&
      (j.idempotencyKey === initialSlot.idempotencyKey ||
        j.status === 'SUCCEEDED' ||
        j.status === 'RUNNING' ||
        j.status === 'QUEUED')
  );

  const slot = isDailyScanDueForLagosSlot(now, { scanHour: 7, hasScanForSlot: hasSlotScan });

  let scanEnqueued = false;
  let scanJobId: string | null = null;
  let deskBuildEnqueued = false;
  let deskBuildJobId: string | null = null;
  const notes: string[] = [];

  if (slot.due) {
    const { job, deduplicated } = await enqueueBackgroundJob({
      jobType: 'DAILY_SCAN',
      dateKey: slot.dateKey,
      idempotencyKey: slot.idempotencyKey,
      payload: { triggerType: 'SCHEDULED_7AM', triggeredBy: 'tick' },
      maxAttempts: 2,
    });
    scanEnqueued = !deduplicated;
    scanJobId = job.id;
    notes.push(
      deduplicated
        ? `Daily scan slot already queued (${job.id}).`
        : `Enqueued 07:00 Africa/Lagos scan (${job.id}).`
    );
  } else if (hasSlotScan) {
    notes.push(`Daily scan already queued/run for ${dateKey} slot.`);
  } else {
    notes.push(`Before 07:00 Africa/Lagos (${String(slot.lagosHour).padStart(2, '0')}:${String(slot.lagosMinute).padStart(2, '0')} WAT).`);
  }

  const hasSucceededScanToday = recentJobs.some(
    (j) => j.jobType === 'DAILY_SCAN' && j.dateKey === dateKey && j.status === 'SUCCEEDED'
  );
  const hasActiveDeskBuild = recentJobs.some(
    (j) =>
      j.jobType === 'SPORTYBET_BUILD' &&
      j.dateKey === dateKey &&
      (j.status === 'QUEUED' || j.status === 'RUNNING')
  );
  if (hasSucceededScanToday && !hasActiveDeskBuild && !scanEnqueued) {
    const deskGate = await assertAutomationAllowed('AUTO_DESK');
    if (deskGate.allowed) {
      const hourBucket = Math.floor(now.getTime() / (30 * 60_000));
      const { job: buildJob, deduplicated: buildDedup } = await enqueueBackgroundJob({
        jobType: 'SPORTYBET_BUILD',
        dateKey,
        idempotencyKey: `sportybet-build:${dateKey}:tick-${hourBucket}`,
        payload: { triggeredBy: 'tick' },
        maxAttempts: 2,
      });
      deskBuildEnqueued = !buildDedup;
      deskBuildJobId = buildJob.id;
      notes.push(
        buildDedup
          ? `SPORTYBET_BUILD already queued for current window (${buildJob.id}).`
          : `Enqueued SPORTYBET_BUILD + auto-mint (${buildJob.id}).`
      );
    }
  }

  return {
    dateKey,
    slotIdempotencyKey: slot.idempotencyKey,
    scanEnqueued,
    scanJobId,
    deskBuildEnqueued,
    deskBuildJobId,
    reason: notes.join(' '),
  };
}
