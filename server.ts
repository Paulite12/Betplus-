import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  canBypassMissingAdminPasscode,
  getAdminAuthFailure,
  sanitizePublicBackgroundJob,
} from './server/adminAuth';
import type {
  ProviderStatus,
  SlipCategory,
  SourceId,
  SportyBetDeskResponse,
  SystemStatusResponse,
} from './src/types/prediction';
import {
  ACTIVE_MODEL_VERSION,
  batchSetSportyBetApprovals,
  batchUpsertBoundSelectionApprovals,
  getActiveSportyBetSlipsByDate,
  getActiveStage4TicketsByDate,
  getAnalyzedPredictionsByDate,
  getBoundSelectionApprovalsByDate,
  getCandidateEvaluationsByDate,
  getDailyReport,
  getLastSuccessfulScanTime,
  getLatestOddsSnapshotsByDate,
  getMarketRegistryRows,
  getModelValidationRegistryRows,
  getModelVersions,
  getPerformanceSummary,
  getRawPredictionsByDate,
  getRecentResultLogs,
  getRecentScanLogs,
  getRecentSportyBetRequestLogs,
  getScanDiagnosticsByDate,
  getSetting,
  getSportyBetAllTimeHistory,
  getSportyBetApprovalsByDate,
  getSportyBetPerformance,
  getSportyBetSlipHistoryByDate,
  getSportyBetVerificationsByDate,
  initDatabase,
  listArchiveDates,
  setSportyBetSelectionApproval,
  upsertBoundSelectionApproval,
} from './server/db';
import { listPredictionSources } from './server/collectors/sourceRegistry';
import {
  getStage3CoverageByDate,
  toPublicSourceRegistryDto,
} from './server/collectors/stage3Coverage';
import { ACTIVE_POLICY_VERSION } from './server/engine/eligibilityService';
import { MARKET_REGISTRY } from './server/engine/marketRegistry';
import { MODEL_COVERAGE_MATRIX } from './server/engine/modelCoverageMatrix';
import { serializeDiagnosticsToCsv } from './server/engine/scanDiagnostics';
import { getAllValidationEvidenceRows } from './server/engine/validationRegistry';
import {
  enqueueBackgroundJob,
  getActiveBackgroundJob,
  getBackgroundJobById,
  listRecentBackgroundJobs,
} from './server/jobs/jobQueue';
import {
  formatLagosDisplayDate,
  formatLagosTime,
  getLagosDateKey,
  getNext7AmLagosIso,
  isValidDateKey,
} from './server/logic/marketMath';
import { isPostgresConfigured } from './server/postgresDb';
import {
  ensureTodayDataOnStartup,
  getSchedulerAuthority,
  isPipelineCurrentlyRunning,
  kickBackgroundWorker,
  startSchedulers,
  updateSchedulerConfig,
} from './server/scheduler';
import {
  approveStage4Ticket,
  buildBoundApprovalsFromCleanItems,
  buildStage4TicketsForDate,
  evaluateCandidatesForDateStage4,
  generateCodeForStage4Ticket,
  getSportyBetMaxSelectionsCap,
  getStage4TicketExplanation,
  refreshActiveSlipsOdds,
  retrySlipBookingCodeGeneration,
  setSportyBetMaxSelectionsCap,
  validateSportyBetApprovalItems,
  verifyAllSportyBetHistoryCodes,
  verifyExistingOrManualBookingCode,
} from './server/sportybet/deskService';
import type { Stage4RiskProfile, Stage4TargetTier } from './src/types/prediction';

const PORT = Number(process.env.PORT) || 3000;
const VALID_SOURCES: SourceId[] = ['everydaywinningtips', 'bet360prediction'];
const VALID_SLIP_CATEGORIES: SlipCategory[] = [
  'BEST_SELECTIONS',
  'TWO_ODDS',
  'THREE_TO_SEVEN_ODDS',
  'TEN_ODDS',
  'MAXIMUM_ODDS',
];

function getProviderStatuses(): ProviderStatus[] {
  const hasGemini = Boolean(
    process.env.GEMINI_API_KEY &&
      process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY' &&
      process.env.GEMINI_API_KEY.trim().length >= 10
  );
  const hasFootballData = Boolean(
    process.env.FOOTBALL_DATA_API_KEY && process.env.FOOTBALL_DATA_API_KEY.trim().length > 5
  );
  const hasApiSports = Boolean(
    process.env.API_SPORTS_KEY && process.env.API_SPORTS_KEY.trim().length > 5
  );
  const hasOddsApi = Boolean(
    process.env.THE_ODDS_API_KEY && process.env.THE_ODDS_API_KEY.trim().length > 5
  );

  return [
    {
      id: 'gemini',
      name: 'Gemini AI Research & Search Grounding',
      envVar: 'GEMINI_API_KEY',
      configured: hasGemini,
      purpose: 'Independent multi-sport market reasoning and search-grounded final score verification.',
      statusLabel: hasGemini ? 'OPERATIONAL' : 'NOT CONFIGURED',
    },
    {
      id: 'football-data',
      name: 'Football-Data.org v4 API',
      envVar: 'FOOTBALL_DATA_API_KEY',
      configured: hasFootballData,
      purpose: 'Official European football fixtures, standings, and full-time match results.',
      statusLabel: hasFootballData ? 'OPERATIONAL' : 'NOT CONFIGURED',
    },
    {
      id: 'api-sports',
      name: 'API-Sports Multi-Sport Data',
      envVar: 'API_SPORTS_KEY',
      configured: hasApiSports,
      purpose: 'Cross-sport fixtures, injuries, and final scores for Basketball, Hockey, Handball, and Tennis.',
      statusLabel: hasApiSports ? 'OPERATIONAL' : 'NOT CONFIGURED',
    },
    {
      id: 'the-odds-api',
      name: 'The Odds API',
      envVar: 'THE_ODDS_API_KEY',
      configured: hasOddsApi,
      purpose: 'Live multi-bookmaker odds comparison and closing-line validation.',
      statusLabel: hasOddsApi ? 'OPERATIONAL' : 'NOT CONFIGURED',
    },
  ];
}

function isAdminPasscodeRequired(): boolean {
  return (
    Boolean(process.env.ADMIN_PASSCODE?.trim()) ||
    !canBypassMissingAdminPasscode({
      nodeEnv: process.env.NODE_ENV,
      allowDevBypass: process.env.ALLOW_UNCONFIGURED_DEV_ADMIN,
    })
  );
}

function requireAdminIfConfigured(req: Request, res: Response, next: NextFunction): void {
  const failure = getAdminAuthFailure({
    configuredPasscode: process.env.ADMIN_PASSCODE,
    providedPasscode: req.header('x-admin-passcode'),
    nodeEnv: process.env.NODE_ENV,
    allowDevBypass: process.env.ALLOW_UNCONFIGURED_DEV_ADMIN,
  });
  if (failure === 'NOT_CONFIGURED') {
    res.status(503).json({ error: 'Admin access is disabled until ADMIN_PASSCODE is configured.' });
    return;
  }
  if (failure === 'INVALID') {
    res.status(401).json({ error: 'Valid admin passcode required.' });
    return;
  }
  next();
}

function requireDatabaseConfigured(_req: Request, res: Response, next: NextFunction): void {
  if (!isPostgresConfigured()) {
    res.status(503).json({
      error: 'Supabase PostgreSQL connection string is not configured on this runtime (SUPABASE_DB_URL).',
      databaseConfigured: false,
    });
    return;
  }
  next();
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res, next).catch((err) => {
      console.error(`[api] ${req.method} ${req.path} error:`, err);
      if (!res.headersSent) {
        res.status(500).json({
          error: 'Internal server error.',
        });
      }
    });
  };
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/health', async (_req: Request, res: Response) => {
    if (!isPostgresConfigured()) {
      res.status(503).json({ ok: false, database: 'unconfigured' });
      return;
    }
    try {
      await getSetting('scheduler_enabled', 'true');
      res.status(200).json({ ok: true, database: 'connected' });
    } catch {
      res.status(503).json({ ok: false, database: 'unavailable' });
    }
  });

  app.get(
    '/api/status',
    asyncHandler(async (_req: Request, res: Response) => {
      const now = new Date();
      const dateKey = getLagosDateKey(now);
      const dbReady = isPostgresConfigured();
      const authority = getSchedulerAuthority();

      if (!dbReady) {
        const response: SystemStatusResponse = {
          lagosDateKey: dateKey,
          lagosDisplayDate: formatLagosDisplayDate(dateKey),
          lagosTimeFormatted: formatLagosTime(now),
          nextScheduledScan: getNext7AmLagosIso(now),
          schedulerActive: false,
          schedulerCron: '0 7 * * *',
          schedulerAuthority: authority,
          resultsCheckIntervalMinutes: 30,
          isPipelineRunning: false,
          databaseConfigured: false,
          activeJob: null,
          recentJobs: [],
          lastSuccessfulScan: null,
          activeModelVersion: ACTIVE_MODEL_VERSION,
          providers: getProviderStatuses(),
          sportybetMaxSelections: 12,
          adminPasscodeRequired: isAdminPasscodeRequired(),
        };
        res.json(response);
        return;
      }

      await initDatabase();
      const [
        schedulerEnabled,
        schedulerCron,
        resultsIntervalRaw,
        pipelineRunning,
        activeJob,
        recentJobs,
        lastSuccessfulScan,
        sportybetMaxSelections,
      ] = await Promise.all([
        getSetting('scheduler_enabled', 'true'),
        getSetting('scheduler_cron', '0 7 * * *'),
        getSetting('results_check_interval_minutes', '30'),
        isPipelineCurrentlyRunning(),
        getActiveBackgroundJob(),
        listRecentBackgroundJobs(15),
        getLastSuccessfulScanTime(),
        getSportyBetMaxSelectionsCap(),
      ]);

      const response: SystemStatusResponse = {
        lagosDateKey: dateKey,
        lagosDisplayDate: formatLagosDisplayDate(dateKey),
        lagosTimeFormatted: formatLagosTime(now),
        nextScheduledScan: getNext7AmLagosIso(now),
        schedulerActive: schedulerEnabled === 'true',
        schedulerCron,
        schedulerAuthority: authority,
        resultsCheckIntervalMinutes: Number(resultsIntervalRaw) || 30,
        isPipelineRunning: pipelineRunning,
        databaseConfigured: true,
        activeJob: activeJob ? sanitizePublicBackgroundJob(activeJob) : null,
        recentJobs: recentJobs.map(sanitizePublicBackgroundJob),
        lastSuccessfulScan,
        activeModelVersion: ACTIVE_MODEL_VERSION,
        providers: getProviderStatuses(),
        sportybetMaxSelections,
        adminPasscodeRequired: isAdminPasscodeRequired(),
      };
      res.json(response);
    })
  );

  app.get('/api/model-coverage', (_req: Request, res: Response) => {
    res.json({
      modelVersion: ACTIVE_MODEL_VERSION,
      sports: MODEL_COVERAGE_MATRIX,
    });
  });

  app.get(
    '/api/sources/registry',
    asyncHandler(async (_req: Request, res: Response) => {
      const records = await listPredictionSources();
      res.json({
        sources: toPublicSourceRegistryDto(records),
      });
    })
  );

  app.get(
    '/api/sources/coverage',
    asyncHandler(async (req: Request, res: Response) => {
      const rawParam = typeof req.query.dateKey === 'string' ? req.query.dateKey.trim() : 'today';
      const dateKey = rawParam === 'today' || !rawParam ? getLagosDateKey() : rawParam;
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey format. Expected YYYY-MM-DD or today.' });
        return;
      }
      const coverage = await getStage3CoverageByDate(dateKey);
      res.json(coverage);
    })
  );

  app.get(
    '/api/jobs',
    requireDatabaseConfigured,
    asyncHandler(async (_req: Request, res: Response) => {
      await initDatabase();
      const [activeJob, jobs] = await Promise.all([
        getActiveBackgroundJob(),
        listRecentBackgroundJobs(30),
      ]);
      res.json({
        activeJob: activeJob ? sanitizePublicBackgroundJob(activeJob) : null,
        jobs: jobs.map(sanitizePublicBackgroundJob),
      });
    })
  );

  app.get(
    '/api/jobs/:jobId',
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      await initDatabase();
      const jobId = Array.isArray(req.params.jobId) ? req.params.jobId[0] : req.params.jobId;
      const job = await getBackgroundJobById(jobId);
      if (!job) {
        res.status(404).json({ error: 'Background job not found.' });
        return;
      }
      res.json({ job: sanitizePublicBackgroundJob(job) });
    })
  );

  app.get(
    '/api/daily/:dateKey',
    asyncHandler(async (req: Request, res: Response) => {
      const rawParam = Array.isArray(req.params.dateKey) ? req.params.dateKey[0] : req.params.dateKey;
      const dateKey = rawParam === 'today' ? getLagosDateKey() : rawParam;
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey format. Expected YYYY-MM-DD or today.' });
        return;
      }

      const emptyReport = {
        dateKey,
        displayDate: formatLagosDisplayDate(dateKey),
        publishedAt: '',
        status: 'NOT_RUN' as const,
        modelVersion: ACTIVE_MODEL_VERSION,
        totalWebsitesScanned: 0,
        totalSectionsDiscovered: 0,
        totalSectionsScanned: 0,
        totalRawCollected: 0,
        totalUniqueFixtures: 0,
        totalPublished: 0,
        totalRisky: 0,
        totalRejected: 0,
        totalSourceOnly: 0,
        sportsCovered: [],
        coverageReports: [],
      };

      if (!isPostgresConfigured()) {
        res.json({
          dateKey,
          displayDate: formatLagosDisplayDate(dateKey),
          report: emptyReport,
          predictions: [],
          rawPredictions: [],
          sportybetVerifications: [],
        });
        return;
      }

      const [report, predictions, rawPredictions, sportybetVerifications] = await Promise.all([
        getDailyReport(dateKey),
        getAnalyzedPredictionsByDate(dateKey),
        getRawPredictionsByDate(dateKey),
        getSportyBetVerificationsByDate(dateKey),
      ]);

      res.json({
        dateKey,
        displayDate: formatLagosDisplayDate(dateKey),
        report: report ?? emptyReport,
        predictions,
        rawPredictions,
        sportybetVerifications,
      });
    })
  );

  app.get(
    '/api/daily/:dateKey/diagnostics',
    asyncHandler(async (req: Request, res: Response) => {
      const rawParam = Array.isArray(req.params.dateKey) ? req.params.dateKey[0] : req.params.dateKey;
      const dateKey = rawParam === 'today' ? getLagosDateKey() : rawParam;
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey format. Expected YYYY-MM-DD or today.' });
        return;
      }
      if (!isPostgresConfigured()) {
        res.json({ dateKey, diagnostics: null, databaseConfigured: false });
        return;
      }
      const diagnostics = await getScanDiagnosticsByDate(dateKey);
      res.json({ dateKey, diagnostics });
    })
  );

  app.get(
    '/api/daily/:dateKey/diagnostics/export.json',
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const rawParam = Array.isArray(req.params.dateKey) ? req.params.dateKey[0] : req.params.dateKey;
      const dateKey = rawParam === 'today' ? getLagosDateKey() : rawParam;
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey format. Expected YYYY-MM-DD or today.' });
        return;
      }
      const diagnostics = await getScanDiagnosticsByDate(dateKey);
      if (!diagnostics) {
        res.status(404).json({ error: `No scan diagnostics found for ${dateKey}.` });
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="betpulse-diagnostics-${dateKey}.json"`
      );
      res.send(JSON.stringify(diagnostics, null, 2));
    })
  );

  app.get(
    '/api/daily/:dateKey/diagnostics/export.csv',
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const rawParam = Array.isArray(req.params.dateKey) ? req.params.dateKey[0] : req.params.dateKey;
      const dateKey = rawParam === 'today' ? getLagosDateKey() : rawParam;
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey format. Expected YYYY-MM-DD or today.' });
        return;
      }
      const diagnostics = await getScanDiagnosticsByDate(dateKey);
      if (!diagnostics) {
        res.status(404).json({ error: `No scan diagnostics found for ${dateKey}.` });
        return;
      }
      const csv = serializeDiagnosticsToCsv(diagnostics);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="betpulse-diagnostics-${dateKey}.csv"`
      );
      res.send(csv);
    })
  );

  app.get(
    '/api/archive',
    asyncHandler(async (_req: Request, res: Response) => {
      if (!isPostgresConfigured()) {
        res.json({ dates: [] });
        return;
      }
      res.json({ dates: await listArchiveDates() });
    })
  );

  app.get(
    '/api/performance',
    asyncHandler(async (_req: Request, res: Response) => {
      if (!isPostgresConfigured()) {
        res.json({
          overall: {
            totalPredictions: 0,
            won: 0,
            lost: 0,
            voided: 0,
            pending: 0,
            postponedOrAbandoned: 0,
            unconfirmed: 0,
            settledNonVoid: 0,
            winRate: null,
            roiPercent: null,
            avgEstimatedProbability: null,
            brierScore: null,
            logLoss: null,
          },
          bySport: [],
          byCompetition: [],
          bySource: [],
          byMarket: [],
          byConfidence: [],
          byDate: [],
          byModelVersion: [],
          calibrationBuckets: [],
          sourceComparison: [],
          betpulseVsSources: [],
          learningInsights: {
            sampleSizeSufficient: false,
            minimumSampleThreshold: 30,
            settledCount: 0,
            strongestSport: null,
            weakestMarket: null,
            calibrationDelta: null,
            recommendations: [
              'Connect Supabase PostgreSQL (SUPABASE_DB_URL) to view historical performance records.',
            ],
          },
        });
        return;
      }
      res.json(await getPerformanceSummary());
    })
  );

  app.get(
    '/api/admin/logs',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (_req: Request, res: Response) => {
      res.json({
        scanLogs: await getRecentScanLogs(50),
        resultLogs: await getRecentResultLogs(60),
        modelVersions: await getModelVersions(),
        adminPasscodeRequired: isAdminPasscodeRequired(),
      });
    })
  );

  app.post(
    '/api/pipeline/run',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (_req: Request, res: Response) => {
      const dateKey = getLagosDateKey();
      const { job, deduplicated } = await enqueueBackgroundJob({
        jobType: 'DAILY_SCAN',
        dateKey,
        idempotencyKey: `daily-scan:${dateKey}:manual`,
        payload: { triggerType: 'MANUAL' },
        maxAttempts: 2,
      });
      kickBackgroundWorker();
      res.status(202).json({
        ok: true,
        queued: true,
        deduplicated,
        job: sanitizePublicBackgroundJob(job),
        message: deduplicated
          ? `A daily scan job for ${dateKey} is already queued/running (${job.currentStage}, ${job.progressPercent}%).`
          : `Queued durable daily prediction scan job for ${dateKey}.`,
      });
    })
  );

  app.post(
    '/api/pipeline/scheduled',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (_req: Request, res: Response) => {
      const dateKey = getLagosDateKey();
      const { job, deduplicated } = await enqueueBackgroundJob({
        jobType: 'DAILY_SCAN',
        dateKey,
        idempotencyKey: `daily-scan:${dateKey}:scheduled`,
        payload: { triggerType: 'SCHEDULED_7AM' },
        maxAttempts: 2,
      });
      kickBackgroundWorker();
      res.status(202).json({
        ok: true,
        queued: true,
        deduplicated,
        job: sanitizePublicBackgroundJob(job),
        message: deduplicated
          ? `Scheduled scan job for ${dateKey} already active.`
          : `Queued scheduled 07:00 WAT daily scan job for ${dateKey}.`,
      });
    })
  );

  app.post(
    '/api/pipeline/retry-source',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const sourceId = String(req.body?.sourceId || '') as SourceId;
      if (!VALID_SOURCES.includes(sourceId)) {
        res.status(400).json({ error: 'Invalid sourceId.' });
        return;
      }
      const dateKey = getLagosDateKey();
      const { job, deduplicated } = await enqueueBackgroundJob({
        jobType: 'SOURCE_RETRY',
        dateKey,
        idempotencyKey: `source-retry:${dateKey}:${sourceId}`,
        payload: { triggerType: 'RETRY', onlySourceId: sourceId },
        maxAttempts: 2,
      });
      kickBackgroundWorker();
      res.status(202).json({
        ok: true,
        queued: true,
        deduplicated,
        job: sanitizePublicBackgroundJob(job),
        message: deduplicated
          ? `Retry job for ${sourceId} is already queued/running.`
          : `Queued durable retry scan for ${sourceId}.`,
      });
    })
  );

  app.post(
    '/api/results/verify',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const dateKey = req.body?.dateKey ? String(req.body.dateKey) : undefined;
      if (dateKey && !isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey.' });
        return;
      }
      const targetDate = dateKey ?? getLagosDateKey();
      const { job, deduplicated } = await enqueueBackgroundJob({
        jobType: 'RESULTS_CHECK',
        dateKey: targetDate,
        idempotencyKey: `results-check:${targetDate}`,
        payload: { targetDateKey: dateKey },
        maxAttempts: 2,
      });
      kickBackgroundWorker();
      res.status(202).json({
        ok: true,
        queued: true,
        deduplicated,
        job: sanitizePublicBackgroundJob(job),
        message: deduplicated
          ? `Results verification job for ${targetDate} is already running.`
          : `Queued results verification job for ${targetDate}.`,
      });
    })
  );

  app.post(
    '/api/admin/scheduler',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const enabled = Boolean(req.body?.enabled);
      const interval = Number(req.body?.resultsCheckIntervalMinutes ?? 30);
      if (!Number.isFinite(interval) || interval < 5 || interval > 180) {
        res.status(400).json({ error: 'resultsCheckIntervalMinutes must be between 5 and 180.' });
        return;
      }
      await updateSchedulerConfig({ enabled, resultsCheckIntervalMinutes: interval });
      res.json({
        ok: true,
        schedulerActive: enabled,
        resultsCheckIntervalMinutes: interval,
        schedulerAuthority: getSchedulerAuthority(),
      });
    })
  );

  // ============================================================
  // SPORTYBET BETTING DESK ENDPOINTS
  // ============================================================

  app.get(
    '/api/sportybet/desk/:dateKey',
    asyncHandler(async (req: Request, res: Response) => {
      const rawParam = Array.isArray(req.params.dateKey) ? req.params.dateKey[0] : req.params.dateKey;
      const dateKey = rawParam === 'today' ? getLagosDateKey() : rawParam;
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey format. Expected YYYY-MM-DD or today.' });
        return;
      }

      if (!isPostgresConfigured()) {
        const emptyDesk: SportyBetDeskResponse = {
          dateKey,
          displayDate: formatLagosDisplayDate(dateKey),
          slips: [],
          versionHistory: [],
          verifications: [],
          unavailableVerifications: [],
          approvals: {},
          boundApprovals: {},
          candidateEvaluations: [],
          stage4Tickets: [],
          activePolicyVersion: ACTIVE_POLICY_VERSION,
          summary: {
            totalChecked: 0,
            verifiedCount: 0,
            unavailableCount: 0,
            approvedCount: 0,
            rejectedCount: 0,
            pendingApprovalCount: 0,
            lastVerifiedAt: null,
            maxSelectionsCap: 12,
          },
        };
        res.json(emptyDesk);
        return;
      }

      const [
        slips,
        versionHistory,
        verifications,
        approvalsMap,
        boundApprovalsMap,
        candidateEvaluations,
        stage4Tickets,
        maxSelectionsCap,
      ] = await Promise.all([
        getActiveSportyBetSlipsByDate(dateKey),
        getSportyBetSlipHistoryByDate(dateKey),
        getSportyBetVerificationsByDate(dateKey),
        getSportyBetApprovalsByDate(dateKey),
        getBoundSelectionApprovalsByDate(dateKey),
        getCandidateEvaluationsByDate(dateKey),
        getActiveStage4TicketsByDate(dateKey),
        getSportyBetMaxSelectionsCap(),
      ]);

      const verifiedList = verifications.filter(
        (v) => v.availabilityStatus === 'VERIFIED' || v.availabilityStatus === 'ODDS_CHANGED'
      );
      const verifiedCount = verifiedList.length;
      const unavailableVerifications = verifications.filter(
        (v) => v.availabilityStatus !== 'VERIFIED' && v.availabilityStatus !== 'ODDS_CHANGED'
      );
      const lastVerifiedAt =
        verifications.length > 0
          ? verifications.reduce((latest, v) => (v.verifiedAt > latest ? v.verifiedAt : latest), verifications[0].verifiedAt)
          : slips[0]?.lastVerifiedAt ?? null;

      let approvedCount = 0;
      let rejectedCount = 0;
      for (const v of verifiedList) {
        const appEntry = approvalsMap.get(v.predictionId);
        if (appEntry?.approvalStatus === 'APPROVED') approvedCount++;
        else if (appEntry?.approvalStatus === 'REJECTED') rejectedCount++;
      }
      const pendingApprovalCount = Math.max(0, verifiedList.length - approvedCount - rejectedCount);

      const payload: SportyBetDeskResponse = {
        dateKey,
        displayDate: formatLagosDisplayDate(dateKey),
        slips,
        versionHistory,
        verifications,
        unavailableVerifications,
        approvals: Object.fromEntries(approvalsMap.entries()),
        boundApprovals: Object.fromEntries(boundApprovalsMap.entries()),
        candidateEvaluations,
        stage4Tickets,
        activePolicyVersion: ACTIVE_POLICY_VERSION,
        summary: {
          totalChecked: verifications.length,
          verifiedCount,
          unavailableCount: unavailableVerifications.length,
          approvedCount,
          rejectedCount,
          pendingApprovalCount,
          lastVerifiedAt,
          maxSelectionsCap,
        },
      };
      res.json(payload);
    })
  );

  app.get(
    '/api/sportybet/performance',
    asyncHandler(async (_req: Request, res: Response) => {
      if (!isPostgresConfigured()) {
        res.json({ categories: [] });
        return;
      }
      res.json({ categories: await getSportyBetPerformance() });
    })
  );

  app.get(
    '/api/sportybet/history',
    asyncHandler(async (_req: Request, res: Response) => {
      if (!isPostgresConfigured()) {
        res.json({
          slips: [],
          totals: {
            totalTickets: 0,
            won: 0,
            lost: 0,
            voided: 0,
            partiallySettled: 0,
            pending: 0,
            unconfirmed: 0,
          },
        });
        return;
      }
      res.json(await getSportyBetAllTimeHistory());
    })
  );

  app.post(
    '/api/sportybet/history/verify',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const dateKey = req.body?.dateKey ? String(req.body.dateKey) : undefined;
      if (dateKey && !isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey.' });
        return;
      }
      const verification = await verifyAllSportyBetHistoryCodes({
        dateKey,
        triggerResultsCheck: req.body?.triggerResultsCheck !== false,
      });
      const history = await getSportyBetAllTimeHistory();
      res.json({
        ...verification,
        history,
      });
    })
  );

  app.get(
    '/api/sportybet/logs',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (_req: Request, res: Response) => {
      res.json({ requestLogs: await getRecentSportyBetRequestLogs(60) });
    })
  );

  app.post(
    '/api/sportybet/verify-candidates',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const dateKey = req.body?.dateKey ? String(req.body.dateKey) : getLagosDateKey();
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey.' });
        return;
      }
      const predictions = await getAnalyzedPredictionsByDate(dateKey);
      if (predictions.length === 0) {
        res.status(400).json({
          ok: false,
          error: `No BetPulse predictions found for ${dateKey}. Run the daily prediction scan first.`,
        });
        return;
      }

      const { job, deduplicated } = await enqueueBackgroundJob({
        jobType: 'SPORTYBET_VERIFY',
        dateKey,
        idempotencyKey: `sportybet-verify:${dateKey}`,
        payload: {},
        maxAttempts: 2,
      });
      kickBackgroundWorker();
      res.status(202).json({
        ok: true,
        queued: true,
        deduplicated,
        job: sanitizePublicBackgroundJob(job),
        message: deduplicated
          ? `SportyBet candidate verification for ${dateKey} is already in progress.`
          : `Queued live SportyBet candidate verification for ${dateKey}. Review and approve selections before building slips.`,
      });
    })
  );

  app.post(
    '/api/sportybet/approvals',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const dateKey = req.body?.dateKey ? String(req.body.dateKey) : getLagosDateKey();
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey.' });
        return;
      }

      const rawItems = Array.isArray(req.body?.items)
        ? (req.body.items as Array<{
            predictionId?: unknown;
            approvalStatus?: unknown;
            note?: unknown;
          }>)
        : req.body?.predictionId
          ? [
              {
                predictionId: req.body.predictionId,
                approvalStatus: req.body.approvalStatus,
                note: req.body.note,
              },
            ]
          : [];

      const [predictions, verifications, snapshotMap] = await Promise.all([
        getAnalyzedPredictionsByDate(dateKey),
        getSportyBetVerificationsByDate(dateKey),
        getLatestOddsSnapshotsByDate(dateKey),
      ]);
      const predMap = new Map(predictions.map((p) => [p.id, p]));
      const verifMap = new Map(verifications.map((v) => [v.predictionId, v]));

      const validation = validateSportyBetApprovalItems({
        dateKey,
        rawItems,
        predMap,
        verifMap,
        snapshotMap,
      });
      if (!validation.ok) {
        res.status(validation.statusCode).json({ error: validation.error });
        return;
      }
      const { cleanItems } = validation;

      const boundItems = buildBoundApprovalsFromCleanItems({
        dateKey,
        cleanItems,
        predMap,
        snapshotMap,
      });

      if (cleanItems.length === 1) {
        await Promise.all([
          setSportyBetSelectionApproval({ dateKey, ...cleanItems[0] }),
          upsertBoundSelectionApproval(boundItems[0]),
        ]);
      } else {
        await Promise.all([
          batchSetSportyBetApprovals({ dateKey, items: cleanItems }),
          batchUpsertBoundSelectionApprovals(boundItems),
        ]);
      }

      const [approvalsMap, boundApprovalsMap] = await Promise.all([
        getSportyBetApprovalsByDate(dateKey),
        getBoundSelectionApprovalsByDate(dateKey),
      ]);
      const approvals = Object.fromEntries(approvalsMap.entries());
      const boundApprovals = Object.fromEntries(boundApprovalsMap.entries());
      const approvedCount = Array.from(approvalsMap.values()).filter(
        (a) => a.approvalStatus === 'APPROVED'
      ).length;
      res.json({
        ok: true,
        dateKey,
        approvals,
        boundApprovals,
        approvedCount,
        activePolicyVersion: ACTIVE_POLICY_VERSION,
        message: `Updated snapshot-bound approval for ${cleanItems.length} selection(s) under ${ACTIVE_POLICY_VERSION} (${approvedCount} approved).`,
      });
    })
  );

  app.post(
    '/api/sportybet/generate',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const rawDate = req.body?.dateKey ? String(req.body.dateKey) : getLagosDateKey();
      if (!isValidDateKey(rawDate)) {
        res.status(400).json({ error: 'Invalid dateKey.' });
        return;
      }

      const predictions = await getAnalyzedPredictionsByDate(rawDate);
      if (predictions.length === 0) {
        res.status(400).json({
          ok: false,
          error: `No BetPulse predictions found for ${rawDate}. Run the daily prediction scan first.`,
        });
        return;
      }

      const approvals = await getSportyBetApprovalsByDate(rawDate);
      const approvedCount = Array.from(approvals.values()).filter(
        (a) => a.approvalStatus === 'APPROVED'
      ).length;
      if (approvedCount === 0) {
        res.status(400).json({
          ok: false,
          awaitingApproval: true,
          message:
            'User approval required: verify candidates on SportyBet Nigeria and approve at least one qualifying selection before generating slips.',
        });
        return;
      }

      const { job, deduplicated } = await enqueueBackgroundJob({
        jobType: 'SPORTYBET_BUILD',
        dateKey: rawDate,
        idempotencyKey: `sportybet-build:${rawDate}:ALL`,
        payload: {},
        maxAttempts: 2,
      });
      kickBackgroundWorker();
      res.status(202).json({
        ok: true,
        queued: true,
        deduplicated,
        job: sanitizePublicBackgroundJob(job),
        message: deduplicated
          ? `Slip generation job for ${rawDate} is already queued/running.`
          : `Queued live-price re-check & slip generation job for ${rawDate}.`,
      });
    })
  );

  app.post(
    '/api/sportybet/regenerate-slip',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const rawDate = req.body?.dateKey ? String(req.body.dateKey) : getLagosDateKey();
      const category = String(req.body?.category || '') as SlipCategory;
      if (!isValidDateKey(rawDate)) {
        res.status(400).json({ error: 'Invalid dateKey.' });
        return;
      }
      if (!VALID_SLIP_CATEGORIES.includes(category)) {
        res.status(400).json({ error: 'Invalid slip category.' });
        return;
      }

      const approvals = await getSportyBetApprovalsByDate(rawDate);
      const approvedCount = Array.from(approvals.values()).filter(
        (a) => a.approvalStatus === 'APPROVED'
      ).length;
      if (approvedCount === 0) {
        res.status(400).json({
          ok: false,
          awaitingApproval: true,
          message:
            'User approval required: approve at least one SportyBet-verified selection before regenerating slips.',
        });
        return;
      }

      const { job, deduplicated } = await enqueueBackgroundJob({
        jobType: 'SPORTYBET_BUILD',
        dateKey: rawDate,
        idempotencyKey: `sportybet-build:${rawDate}:${category}`,
        payload: { onlyCategory: category },
        maxAttempts: 2,
      });
      kickBackgroundWorker();
      res.status(202).json({
        ok: true,
        queued: true,
        deduplicated,
        job: sanitizePublicBackgroundJob(job),
        message: deduplicated
          ? `Slip regeneration for ${category} is already running.`
          : `Queued live-price re-check & regeneration for ${category}.`,
      });
    })
  );

  app.post(
    '/api/sportybet/refresh-odds',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const rawDate = req.body?.dateKey ? String(req.body.dateKey) : getLagosDateKey();
      if (!isValidDateKey(rawDate)) {
        res.status(400).json({ error: 'Invalid dateKey.' });
        return;
      }
      const result = await refreshActiveSlipsOdds(rawDate);
      res.status(result.ok ? 200 : 400).json(result);
    })
  );

  app.post(
    '/api/sportybet/retry-code',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const slipId = String(req.body?.slipId || '').trim();
      if (!slipId) {
        res.status(400).json({ error: 'slipId is required.' });
        return;
      }
      const result = await retrySlipBookingCodeGeneration(slipId);
      res.status(result.slip ? 200 : 404).json(result);
    })
  );

  app.post(
    '/api/sportybet/verify-code',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const code = String(req.body?.code || '').trim();
      const slipId = req.body?.slipId ? String(req.body.slipId).trim() : undefined;
      if (!code) {
        res.status(400).json({ error: 'Booking code is required.' });
        return;
      }
      const result = await verifyExistingOrManualBookingCode({ code, slipId });
      res.json(result);
    })
  );

  app.post(
    '/api/sportybet/config',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const cap = Number(req.body?.maxSelectionsCap ?? 12);
      if (!Number.isFinite(cap) || cap < 3 || cap > 25) {
        res.status(400).json({ error: 'maxSelectionsCap must be between 3 and 25.' });
        return;
      }
      const saved = await setSportyBetMaxSelectionsCap(cap);
      res.json({ ok: true, maxSelectionsCap: saved });
    })
  );

  // ============================================================
  // STAGE 4 MULTI-SPORT TICKET ENGINE & REGISTRY ENDPOINTS
  // ============================================================

  app.post(
    '/api/sportybet/evaluate',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const dateKey = req.body?.dateKey ? String(req.body.dateKey) : getLagosDateKey();
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey.' });
        return;
      }
      const result = await evaluateCandidatesForDateStage4(dateKey);
      res.status(result.ok ? 200 : 400).json(result);
    })
  );

  app.post(
    '/api/sportybet/build',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const dateKey = req.body?.dateKey ? String(req.body.dateKey) : getLagosDateKey();
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey.' });
        return;
      }
      const onlyRiskProfiles = Array.isArray(req.body?.riskProfiles)
        ? (req.body.riskProfiles as Stage4RiskProfile[])
        : undefined;
      const onlyTargetTiers = Array.isArray(req.body?.targetTiers)
        ? (req.body.targetTiers as Stage4TargetTier[])
        : undefined;
      const requireUserApproval = req.body?.requireUserApproval === true;
      const refreshFromSportyBet = req.body?.refreshFromSportyBet === true;

      const result = await buildStage4TicketsForDate({
        dateKey,
        onlyRiskProfiles,
        onlyTargetTiers,
        requireUserApproval,
        refreshFromSportyBet,
      });
      res.status(result.ok ? 200 : 400).json(result);
    })
  );

  app.post(
    '/api/sportybet/approve-ticket',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const ticketId = String(req.body?.ticketId || '').trim();
      const approvalStatus = req.body?.approvalStatus;
      if (!ticketId) {
        res.status(400).json({ error: 'ticketId is required.' });
        return;
      }
      if (approvalStatus !== 'APPROVED' && approvalStatus !== 'REJECTED' && approvalStatus !== 'PENDING') {
        res.status(400).json({ error: 'approvalStatus must be APPROVED, REJECTED, or PENDING.' });
        return;
      }
      const result = await approveStage4Ticket({
        ticketId,
        approvalStatus,
        note: typeof req.body?.note === 'string' ? req.body.note : undefined,
      });
      res.status(result.ok ? 200 : result.ticket ? 400 : 404).json(result);
    })
  );

  app.post(
    '/api/sportybet/generate-code',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const ticketId = String(req.body?.ticketId || '').trim();
      if (!ticketId) {
        res.status(400).json({ error: 'ticketId is required.' });
        return;
      }
      const result = await generateCodeForStage4Ticket({ ticketId });
      res.status(result.ok ? 200 : result.ticket ? 400 : 404).json(result);
    })
  );

  app.get(
    '/api/sportybet/explain/:ticketId',
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const ticketId = Array.isArray(req.params.ticketId) ? req.params.ticketId[0] : req.params.ticketId;
      if (!ticketId?.trim()) {
        res.status(400).json({ error: 'ticketId is required.' });
        return;
      }
      const explanation = await getStage4TicketExplanation(ticketId.trim());
      if (!explanation.ok || !explanation.ticket) {
        res.status(404).json({ error: 'Stage 4 ticket not found.' });
        return;
      }
      res.json(explanation);
    })
  );

  app.get(
    '/api/models/validation-registry',
    asyncHandler(async (_req: Request, res: Response) => {
      if (isPostgresConfigured()) {
        const dbRows = await getModelValidationRegistryRows();
        if (dbRows.length > 0) {
          res.json({
            modelVersion: ACTIVE_MODEL_VERSION,
            policyVersion: ACTIVE_POLICY_VERSION,
            rows: dbRows,
          });
          return;
        }
      }
      res.json({
        modelVersion: ACTIVE_MODEL_VERSION,
        policyVersion: ACTIVE_POLICY_VERSION,
        rows: getAllValidationEvidenceRows(),
      });
    })
  );

  app.get(
    '/api/models/market-registry',
    asyncHandler(async (_req: Request, res: Response) => {
      if (isPostgresConfigured()) {
        const dbRows = await getMarketRegistryRows();
        if (dbRows.length > 0) {
          res.json({
            policyVersion: ACTIVE_POLICY_VERSION,
            rows: dbRows,
          });
          return;
        }
      }
      res.json({
        policyVersion: ACTIVE_POLICY_VERSION,
        rows: MARKET_REGISTRY,
      });
    })
  );

  // Vite dev middleware vs production dist serving
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[server] BetPulse AI running on http://0.0.0.0:${PORT}`);
  });

  if (isPostgresConfigured()) {
    void (async () => {
      try {
        await initDatabase();
        await startSchedulers();
        await ensureTodayDataOnStartup();
      } catch (err) {
        console.error('[server] Database startup warning (serving HTTP without background jobs):', err);
      }
    })();
  } else {
    console.warn('[server] SUPABASE_DB_URL / DATABASE_URL not set; serving web UI with read-only unconfigured DB notice.');
  }
}

startServer().catch((err) => {
  console.error('[server] Fatal startup error:', err);
  process.exit(1);
});
