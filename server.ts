import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  canBypassMissingAdminPasscode,
  getAdminAuthFailure,
  sanitizePublicBackgroundJob,
  verifySchedulerToken,
} from './server/adminAuth';
import type {
  PredictionStatus,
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
  getRawCountsBySource,
  getRawPredictionsByDate,
  getRecentResultLogs,
  getRecentScanLogs,
  getRecentSportyBetRequestLogs,
  getScanDiagnosticsByDate,
  getSetting,
  getSettledPredictionsForCalibration,
  getSettledPredictionsForLift,
  getSportyBetAllTimeHistory,
  getSportyBetApprovalsByDate,
  getSportyBetPerformance,
  getSportyBetVerificationsByDate,
  getStage4TicketsByDateAll,
  initDatabase,
  listArchiveDates,
  setSportyBetSelectionApproval,
  syncActiveTicketsSettlement,
  updateStage4TicketSettlementStatus,
  upsertBoundSelectionApproval,
} from './server/db';
import {
  buildAndFreezeDailyImmutableReport,
  getDailyImmutableReport,
  listPendingResultRetries,
  listSettlementCorrections,
  recordSettlementCorrection,
} from './server/engine/settlementEngine';
import { runStorageRetentionCleanup } from './server/ops/retentionAndPerf';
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
import { summarizeUnknownCompetitions } from './server/logic/sportClassification';
import {
  buildSourceTrackRecordMap,
  computeSourceReturnAdjustment,
  resolvePredictionSourceTrackRecord,
} from './server/engine/measuredLift';
import { isPostgresConfigured, postgresDb } from './server/postgresDb';
import { inspectSchemaAndRlsStatus } from './server/migrations/runner';
import { getFunnelDiagnosticsReport } from './server/engine/funnelDiagnostics';
import {
  LEAGUE_RESULTS_PROVIDER_MATRIX,
  backfillHistoricalPredictionsSettlement,
  listBackfillBatches,
  previewHistoricalBackfill,
  revertBackfillBatch,
} from './server/engine/resultsTracker';
import {
  buildExperimentalNonFootballAssessment,
  getNonFootballResearchOverview,
} from './server/engine/nonFootballResearch';
import {
  evaluateMatchWithPersistedRatings,
  getRatingsLeagueSummary,
  getRatingsMaxAgeDays,
  loadCachedRatingPool,
  refreshEntityRatings,
} from './server/engine/ratingsEngine';
import { buildFootballRejectionBreakdown } from './server/engine/footballRejectionBreakdown';
import {
  buildBlockedSportMarketReadiness,
  evaluateSourceCalibratedTierB,
  getTopCalibrationSegments,
  loadCachedSourceCalibrationTable,
  type SourceCalibrationSegmentStats,
} from './server/engine/sourceCalibration';
import {
  getGeminiHealthStatus,
  verifyGeminiModelAtStartup,
} from './server/engine/analyzer';
import { rankQualifiedSingles } from './server/engine/evidenceClassifier';
import {
  assertAutomationAllowed,
  getSafetyControls,
  listCircuitBreakers,
  listRecentAuditEvents,
  resetCircuitBreaker,
  setKillSwitch,
  updateFeatureFlags,
  type CircuitBreakerName,
  type FeatureFlagName,
} from './server/safety/controlPlane';
import {
  ensureScheduledTickJobs,
  ensureTodayDataOnStartup,
  getSchedulerAuthority,
  isPipelineCurrentlyRunning,
  kickBackgroundWorker,
  processNextBackgroundJob,
  startSchedulers,
  updateSchedulerConfig,
} from './server/scheduler';
import {
  getLatestCapabilityProbe,
  probeSportyBetCapability,
  SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
} from './server/sportybet/capabilityProbe';
import {
  createCustomTicketFromParent,
  getCustomTicketWithSuggestions,
  issueSignedAnonSessionToken,
  listCustomTicketsForSession,
  mutateCustomTicket,
  verifySignedAnonSessionToken,
} from './server/sportybet/customTickets';
import {
  approveStage4Ticket,
  autoMintBookingCodesForStage4Tickets,
  buildDailyAutoSlipsForDate,
  buildBoundApprovalsFromCleanItems,
  buildStage4TicketsForDate,
  evaluateCandidatesForDateStage4,
  generateCodeForStage4Ticket,
  getSportyBetMaxSelectionsCap,
  getStage4TicketExplanation,
  refreshActiveSlipsOdds,
  refreshStage4TicketsWithDriftDetection,
  retrySlipBookingCodeGeneration,
  setSportyBetMaxSelectionsCap,
  validateSportyBetApprovalItems,
  verifyAllSportyBetHistoryCodes,
  verifyExistingOrManualBookingCode,
} from './server/sportybet/deskService';
import { getDeskScorecardLegRows } from './server/db';
import {
  buildDeskScorecard,
  checkAndPersistSupportedLaneAutoDisable,
  resetSupportedLaneAutoDisable,
} from './server/sportybet/deskScorecard';
import {
  hasConfirmedResultTracking,
  RESULTS_TRACKING_UNAVAILABLE_LABEL,
} from './server/engine/supportedLane';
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

function parseCookiesHeader(rawCookie: string | undefined): Record<string, string> {
  if (!rawCookie) return {};
  const out: Record<string, string> = {};
  for (const part of rawCookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function getAnonCustomSession(req: Request): { valid: boolean; sessionId?: string; tokenHash?: string } {
  const cookies = parseCookiesHeader(req.headers.cookie);
  const raw = cookies.bp_custom_session || req.header('x-betpulse-session');
  return verifySignedAnonSessionToken(raw);
}

function setAnonCustomSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps =
    req.secure || String(req.headers['x-forwarded-proto'] || '').toLowerCase().includes('https');
  const attrs = [
    `bp_custom_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${3 * 24 * 3600}`,
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function verifySameOriginForMutation(req: Request): boolean {
  const origin = req.header('origin');
  const host = (req.header('x-forwarded-host') || req.header('host') || '').split(',')[0]?.trim().toLowerCase();
  if (!origin) {
    const referer = req.header('referer');
    if (!referer) {
      // Allow same-app fetch/CLI with X-Requested-With or non-browser direct calls cleanly; block mismatched Referer
      return true;
    }
    try {
      const refHost = new URL(referer).host.toLowerCase();
      return !host || refHost === host;
    } catch {
      return false;
    }
  }
  if (origin === 'null') return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    return !host || originHost === host;
  } catch {
    return false;
  }
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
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
    '/readyz',
    asyncHandler(async (_req: Request, res: Response) => {
      const controls = await getSafetyControls();
      const breakers = await listCircuitBreakers();
      if (!isPostgresConfigured()) {
        res.status(503).json({
          ok: false,
          database: 'unconfigured',
          safeMode: controls.killSwitchActive,
          controls,
          breakers,
        });
        return;
      }
      try {
        await initDatabase();
        const migrationStatus = await inspectSchemaAndRlsStatus();
        const ready =
          migrationStatus.pendingVersions.length === 0 &&
          migrationStatus.missingTables.length === 0;
        res.status(ready ? 200 : 503).json({
          ok: ready,
          database: 'connected',
          safeMode: controls.killSwitchActive,
          appliedMigrations: migrationStatus.appliedVersions.length,
          pendingMigrations: migrationStatus.pendingVersions,
          missingTables: migrationStatus.missingTables,
          rlsUnprotectedTables: migrationStatus.rlsUnprotectedTables,
          storage: migrationStatus.storage ?? null,
          controls,
          breakers,
        });
      } catch (err) {
        res.status(503).json({
          ok: false,
          database: 'unavailable',
          error: err instanceof Error ? err.message : 'Readiness check failed',
        });
      }
    })
  );

  app.get('/api/version', (_req: Request, res: Response) => {
    let pkgVersion = '0.0.0';
    try {
      const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
      pkgVersion = String(pkg.version || '0.0.0');
    } catch {
      pkgVersion = '0.0.0';
    }
    const commitHash =
      process.env.RENDER_GIT_COMMIT ||
      process.env.GITHUB_SHA ||
      process.env.APP_COMMIT_HASH ||
      'unknown';
    res.json({
      name: 'betpulse-ai',
      buildVersion: pkgVersion,
      modelVersion: ACTIVE_MODEL_VERSION,
      policyVersion: ACTIVE_POLICY_VERSION,
      commitHash,
      nodeVersion: process.version,
      uptimeSeconds: Math.round(process.uptime()),
      gemini: getGeminiHealthStatus(),
    });
  });

  app.get(
    '/api/diagnostics/funnel',
    asyncHandler(async (req: Request, res: Response) => {
      const rawDate = typeof req.query.date === 'string' ? req.query.date.trim() : '';
      const dateKey = !rawDate || rawDate === 'today' ? getLagosDateKey() : rawDate;
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid date parameter. Expected YYYY-MM-DD or today.' });
        return;
      }
      if (isPostgresConfigured()) {
        await initDatabase();
      }
      res.json(await getFunnelDiagnosticsReport(dateKey));
    })
  );

  let lastCalibrationRowCounts: { total: number; backfilled: number } | null = null;

  app.get(
    '/api/diagnostics/calibration-segments',
    requireAdminIfConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const rawDate = typeof req.query.date === 'string' ? req.query.date.trim() : '';
      const dateKey = !rawDate || rawDate === 'today' ? getLagosDateKey() : rawDate;
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid date parameter. Expected YYYY-MM-DD or today.' });
        return;
      }
      if (!isPostgresConfigured()) {
        res.json({
          dateKey,
          databaseConfigured: false,
          totalSettledRows: 0,
          backfilledSettledRows: 0,
          totalSegments: 0,
          segmentsMeetingMinSample: 0,
          demotedSegments: 0,
          topSegments: [],
          beforeAfterBySport: [],
          leagueResultsProviders: LEAGUE_RESULTS_PROVIDER_MATRIX,
        });
        return;
      }

      await initDatabase();
      const forceRefresh = req.query.refresh === '1';
      const [calTable, predictions, tickets, verifications] = await Promise.all([
        loadCachedSourceCalibrationTable(
          async () => {
            const rows = await getSettledPredictionsForCalibration({ forceRefresh });
            lastCalibrationRowCounts = {
              total: rows.length,
              backfilled: rows.filter((r) => Boolean(r.isBackfilled)).length,
            };
            return rows;
          },
          { forceRefresh }
        ),
        getAnalyzedPredictionsByDate(dateKey),
        getStage4TicketsByDateAll(dateKey),
        getSportyBetVerificationsByDate(dateKey),
      ]);

      const settledRowCounts = lastCalibrationRowCounts ?? {
        total: Array.from(calTable.values()).reduce((sum, seg) => sum + seg.sampleSize, 0),
        backfilled: Array.from(calTable.values()).reduce(
          (sum, seg) => sum + (seg.backfilledCount ?? 0),
          0
        ),
      };
      const topSegments = getTopCalibrationSegments(calTable, { limit: 10 });
      const allSegmentSummary = getTopCalibrationSegments(calTable, { limit: 50 });

      let segmentsMeetingMinSample = 0;
      let demotedSegments = 0;
      for (const s of allSegmentSummary) {
        if (s.sampleSize >= 25) segmentsMeetingMinSample += 1;
        if (s.demoted) demotedSegments += 1;
      }

      const verifByPredId = new Map(verifications.map((v) => [v.predictionId, v]));
      const activeTickets = tickets.filter((t) => t.isActive);
      const predIdsInTickets = new Set<string>();
      const predIdsWithCodes = new Set<string>();
      for (const t of activeTickets) {
        const hasCode = Boolean(t.bookingCode && t.bookingCodeStatus === 'VERIFIED');
        for (const l of t.legs ?? []) {
          predIdsInTickets.add(l.predictionId);
          if (hasCode) predIdsWithCodes.add(l.predictionId);
        }
      }

      type SportBA = {
        sport: string;
        totalAnalyzed: number;
        before: { qualified: number; deskEligible: number; withCodes: number };
        after: { qualified: number; deskEligible: number; withCodes: number; tierBAdded: number; tierBDemoted: number };
      };
      const bySportMap = new Map<string, SportBA>();

      for (const p of predictions) {
        const sport = p.sport || 'Unknown';
        const cur: SportBA = bySportMap.get(sport) ?? {
          sport,
          totalAnalyzed: 0,
          before: { qualified: 0, deskEligible: 0, withCodes: 0 },
          after: { qualified: 0, deskEligible: 0, withCodes: 0, tierBAdded: 0, tierBDemoted: 0 },
        };
        cur.totalAnalyzed += 1;

        const verif = verifByPredId.get(p.id);
        const liveOdds =
          verif?.availabilityStatus === 'VERIFIED' && verif.sportybetOdds && verif.sportybetOdds > 1
            ? verif.sportybetOdds
            : p.odds;

        const isTierA = p.tier === 'TIER_A' && p.decision === 'PUBLISHED';
        const isExistingTierB = p.tier === 'TIER_B' && p.calibrationLabel === 'source-calibrated';
        const sbVerified = verif?.availabilityStatus === 'VERIFIED';

        if (isTierA) {
          cur.before.qualified += 1;
          if (sbVerified || predIdsInTickets.has(p.id)) cur.before.deskEligible += 1;
          if (predIdsWithCodes.has(p.id)) cur.before.withCodes += 1;
        }

        const est = evaluateSourceCalibratedTierB({
          sourceIds: p.sourceIds ?? [],
          sport: p.sport,
          competition: p.competition,
          market: p.market,
          selection: p.ourSelection,
          odds: liveOdds,
          calibrationTable: calTable,
        });
        if (est?.demoted) cur.after.tierBDemoted += 1;

        const qualifiesAfter = isTierA || isExistingTierB || Boolean(est?.eligible);
        if (qualifiesAfter) {
          cur.after.qualified += 1;
          if (!isTierA) cur.after.tierBAdded += 1;
          if (sbVerified || predIdsInTickets.has(p.id)) cur.after.deskEligible += 1;
          if (predIdsWithCodes.has(p.id)) cur.after.withCodes += 1;
        }
        bySportMap.set(sport, cur);
      }

      res.json({
        dateKey,
        databaseConfigured: true,
        totalSettledRows: settledRowCounts.total,
        backfilledSettledRows: settledRowCounts.backfilled,
        totalSegments: calTable.size,
        segmentsMeetingMinSample,
        demotedSegments,
        topSegments,
        beforeAfterBySport: Array.from(bySportMap.values()).sort(
          (a, b) => b.totalAnalyzed - a.totalAnalyzed
        ),
        leagueResultsProviders: LEAGUE_RESULTS_PROVIDER_MATRIX,
      });
    })
  );

  app.get(
    '/api/admin/backfill-history',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (_req: Request, res: Response) => {
      const batches = await listBackfillBatches(30);
      res.json({ ok: true, batches });
    })
  );

  app.post(
    '/api/admin/backfill-history/preview',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const maxDates =
        typeof req.body?.maxDates === 'number' && Number.isFinite(req.body.maxDates)
          ? Math.max(1, Math.min(60, Math.round(req.body.maxDates)))
          : 30;
      const preview = await previewHistoricalBackfill({ maxDates });
      res.json({ ok: true, preview });
    })
  );

  app.post(
    '/api/admin/backfill-history',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const maxDates =
        typeof req.body?.maxDates === 'number' && Number.isFinite(req.body.maxDates)
          ? Math.max(1, Math.min(60, Math.round(req.body.maxDates)))
          : 30;
      const report = await backfillHistoricalPredictionsSettlement({ maxDates });
      lastCalibrationRowCounts = null;
      res.json({ ok: true, report });
    })
  );

  app.get(
    '/api/admin/ratings/summary',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (_req: Request, res: Response) => {
      const summary = await getRatingsLeagueSummary();
      res.json({ ok: true, maxAgeDays: getRatingsMaxAgeDays(), leagues: summary });
    })
  );

  app.post(
    '/api/admin/ratings/refresh',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const includeHistoricalSeed = Boolean(req.body?.includeHistoricalSeed);
      const outcome = await refreshEntityRatings({ includeHistoricalSeed });
      res.json({ ok: true, maxAgeDays: getRatingsMaxAgeDays(), ...outcome });
    })
  );

  app.post(
    '/api/admin/backfill-history/revert',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const batchId = typeof req.body?.batchId === 'string' ? req.body.batchId.trim() : '';
      if (!batchId) {
        res.status(400).json({ error: 'batchId is required.' });
        return;
      }
      const result = await revertBackfillBatch(batchId);
      lastCalibrationRowCounts = null;
      res.json({ ok: true, result });
    })
  );

  app.get(
    '/api/admin/safety',
    requireAdminIfConfigured,
    asyncHandler(async (_req: Request, res: Response) => {
      const [controls, breakers, auditLogs, storage] = await Promise.all([
        getSafetyControls(),
        listCircuitBreakers(),
        listRecentAuditEvents(50),
        isPostgresConfigured() ? postgresDb.getStorageStats().catch(() => null) : Promise.resolve(null),
      ]);
      res.json({ controls, breakers, auditLogs, storage });
    })
  );

  app.post(
    '/api/admin/safety/kill-switch',
    requireAdminIfConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const active = Boolean(req.body?.active);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
      const controls = await setKillSwitch({
        active,
        reason,
        actor: 'admin',
      });
      res.json({ ok: true, controls });
    })
  );

  app.post(
    '/api/admin/safety/flags',
    requireAdminIfConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const validKeys: FeatureFlagName[] = [
        'auto_desk_enabled',
        'auto_booking_codes_enabled',
        'public_tickets_enabled',
        'refresh_enabled',
      ];
      const patch: Partial<Record<FeatureFlagName, boolean>> = {};
      for (const k of validKeys) {
        if (typeof req.body?.[k] === 'boolean') {
          patch[k] = req.body[k];
        }
      }
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : 'Admin flag update';
      const controls = await updateFeatureFlags({ patch, actor: 'admin', reason });
      res.json({ ok: true, controls });
    })
  );

  app.post(
    '/api/admin/safety/circuit-breaker/reset',
    requireAdminIfConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const name = String(req.body?.name || '').trim() as CircuitBreakerName;
      const valid: CircuitBreakerName[] = [
        'sportybet_api',
        'source_scraper',
        'results_verifier',
        'ticket_engine',
      ];
      if (!valid.includes(name)) {
        res.status(400).json({ error: 'Invalid circuit breaker name.' });
        return;
      }
      const breaker = await resetCircuitBreaker({
        name,
        actor: 'admin',
        reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
      });
      res.json({ ok: true, breaker });
    })
  );

  app.post(
    '/api/internal/tick',
    asyncHandler(async (req: Request, res: Response) => {
      const auth = verifySchedulerToken({
        configuredToken: process.env.SCHEDULER_TOKEN,
        providedHeader: req.header('x-scheduler-token'),
        providedBearer: req.header('authorization'),
      });
      if (!auth.ok) {
        res.status(auth.reason === 'NOT_CONFIGURED' ? 503 : 401).json({
          error:
            auth.reason === 'NOT_CONFIGURED'
              ? 'SCHEDULER_TOKEN is not configured.'
              : 'Invalid scheduler token.',
        });
        return;
      }
      if (!isPostgresConfigured()) {
        res.status(503).json({ ok: false, error: 'Database not configured.' });
        return;
      }
      await initDatabase();
      const startedAt = Date.now();
      const now = new Date();
      const scheduled = await ensureScheduledTickJobs(now);
      const timeBudgetMs = Math.min(22_000, Math.max(2_000, Number(req.body?.timeBudgetMs ?? 12_000)));
      let processedJobs = 0;
      while (Date.now() - startedAt < timeBudgetMs) {
        const ran = await processNextBackgroundJob();
        if (!ran) break;
        processedJobs++;
        if (processedJobs >= 4) break;
      }
      const retentionResult =
        req.body?.runRetention === true && Date.now() - startedAt < timeBudgetMs - 1500
          ? await runStorageRetentionCleanup()
          : null;
      res.json({
        ok: true,
        scheduled,
        processedJobs,
        retentionResult,
        elapsedMs: Date.now() - startedAt,
        timestamp: now.toISOString(),
      });
    })
  );

  app.post(
    '/api/admin/maintenance/retention',
    requireAdminIfConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const result = await runStorageRetentionCleanup({
        dryRun: req.body?.dryRun === true,
      });
      res.json(result);
    })
  );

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

      const includeRaw = req.query.includeRaw !== '0';
      const includeRawContext = req.query.includeRawContext !== '0';
      const rawLimit =
        typeof req.query.rawLimit === 'string' && /^\d+$/.test(req.query.rawLimit)
          ? Math.max(1, Math.min(2000, Number(req.query.rawLimit)))
          : undefined;
      const rawOffset =
        typeof req.query.rawOffset === 'string' && /^\d+$/.test(req.query.rawOffset)
          ? Math.max(0, Number(req.query.rawOffset))
          : undefined;
      const predLimit =
        typeof req.query.predLimit === 'string' && /^\d+$/.test(req.query.predLimit)
          ? Math.max(1, Math.min(1000, Number(req.query.predLimit)))
          : undefined;
      const predOffset =
        typeof req.query.predOffset === 'string' && /^\d+$/.test(req.query.predOffset)
          ? Math.max(0, Number(req.query.predOffset))
          : undefined;

      const nonFootballResearch = getNonFootballResearchOverview();

      if (!isPostgresConfigured()) {
        res.json({
          dateKey,
          displayDate: formatLagosDisplayDate(dateKey),
          report: emptyReport,
          predictions: [],
          rawPredictions: [],
          rawCountsBySource: {},
          sportybetVerifications: [],
          nonFootballResearch,
        });
        return;
      }

      const [
        report,
        rawCountsBySource,
        rawPredictionsAnalyzed,
        rawPredictions,
        sportybetVerifications,
        ratingPool,
        ratingsSummary,
      ] = await Promise.all([
        getDailyReport(dateKey),
        getRawCountsBySource(dateKey),
        getAnalyzedPredictionsByDate(dateKey, { limit: predLimit, offset: predOffset }),
        includeRaw
          ? getRawPredictionsByDate(dateKey, {
              limit: rawLimit,
              offset: rawOffset,
              includeExtraContext: includeRawContext,
            })
          : Promise.resolve([]),
        getSportyBetVerificationsByDate(dateKey),
        loadCachedRatingPool(),
        getRatingsLeagueSummary(),
      ]);

      const maxAgeDays = getRatingsMaxAgeDays();
      // Attach Stage 4.2 experimental / stale / source-only assessments for non-football picks (read-only; never alters Desk eligibility)
      const predictions = rawPredictionsAnalyzed.map((p) => {
        const matchRating = evaluateMatchWithPersistedRatings(p, ratingPool, {
          maxAgeDays,
          referenceDateKey: dateKey,
        });
        const experimentalAssessment = buildExperimentalNonFootballAssessment(p, matchRating);
        return experimentalAssessment ? { ...p, experimentalAssessment } : p;
      });

      const footballRejectionBreakdown = buildFootballRejectionBreakdown(rawPredictionsAnalyzed);

      res.json({
        dateKey,
        displayDate: formatLagosDisplayDate(dateKey),
        report: report ?? emptyReport,
        predictions,
        rawPredictions,
        rawCountsBySource,
        sportybetVerifications,
        nonFootballResearch,
        footballRejectionBreakdown,
        ratingsSummary,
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
        versionHistory,
        verifications,
        approvalsMap,
        boundApprovalsMap,
        candidateEvaluations,
        stage4Tickets,
        maxSelectionsCap,
        safetyControls,
        latestProbe,
        breakers,
        analyzedForDate,
        deskCalibrationTable,
      ] = await Promise.all([
        Promise.resolve([] as SportyBetDeskResponse['versionHistory']),
        getSportyBetVerificationsByDate(dateKey),
        getSportyBetApprovalsByDate(dateKey),
        getBoundSelectionApprovalsByDate(dateKey),
        getCandidateEvaluationsByDate(dateKey),
        getActiveStage4TicketsByDate(dateKey),
        getSportyBetMaxSelectionsCap(),
        getSafetyControls(),
        getLatestCapabilityProbe(),
        listCircuitBreakers(),
        getAnalyzedPredictionsByDate(dateKey),
        loadCachedSourceCalibrationTable(getSettledPredictionsForCalibration).catch(
          () => new Map<string, SourceCalibrationSegmentStats>()
        ),
      ]);
      const slips: SportyBetDeskResponse['slips'] = [];
      const blockedReadiness = buildBlockedSportMarketReadiness({
        predictions: analyzedForDate,
        calibrationTable: deskCalibrationTable,
      });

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
          : stage4Tickets[0]?.lastRefreshedAt ?? null;

      let approvedCount = 0;
      let rejectedCount = 0;
      for (const v of verifiedList) {
        const appEntry = approvalsMap.get(v.predictionId);
        if (appEntry?.approvalStatus === 'APPROVED') approvedCount++;
        else if (appEntry?.approvalStatus === 'REJECTED') rejectedCount++;
      }
      const pendingApprovalCount = Math.max(0, verifiedList.length - approvedCount - rejectedCount);

      const sbBreaker = breakers.find((b) => b.name === 'sportybet_api');
      const qualifiedCandidatesCount = candidateEvaluations.filter((c) => c.disposition === 'RETAINED').length;
      const mintedCodesCount = stage4Tickets.filter((t) => Boolean(t.bookingCode)).length;
      const diagReasons: string[] = [];
      if (safetyControls.killSwitchActive) {
        diagReasons.push(`Kill switch is active${safetyControls.killSwitchReason ? `: ${safetyControls.killSwitchReason}` : ''}.`);
      }
      if (!safetyControls.flags.auto_desk_enabled) {
        diagReasons.push('Auto Desk flag (auto_desk_enabled) is OFF.');
      }
      if (!safetyControls.flags.auto_booking_codes_enabled) {
        diagReasons.push('Auto booking codes flag (auto_booking_codes_enabled) is OFF.');
      }
      if (latestProbe.status !== 'VERIFIED') {
        diagReasons.push(
          `SportyBet capability probe is ${latestProbe.status}${latestProbe.errorMessage ? `: ${latestProbe.errorMessage}` : ' (round-trip code test has not passed yet).'}`
        );
      }
      if (sbBreaker && sbBreaker.state !== 'CLOSED') {
        diagReasons.push(
          `Circuit breaker sportybet_api is ${sbBreaker.state}${sbBreaker.lastError ? `: ${sbBreaker.lastError}` : '.'}`
        );
      }
      if (verifications.length === 0) {
        diagReasons.push('No candidates have been verified against live SportyBet odds for this date yet.');
      } else if (verifiedCount === 0) {
        diagReasons.push('No verified SportyBet markets matched today\'s qualified picks.');
      } else if (stage4Tickets.length === 0 && qualifiedCandidatesCount === 0) {
        diagReasons.push('No qualified picks met conservative positive-EV thresholds for ticket building.');
      } else if (stage4Tickets.length > 0 && mintedCodesCount === 0 && diagReasons.length === 0) {
        diagReasons.push('Active tickets exist, but no booking codes have been minted yet. Run verification/minting or check SportyBet response logs.');
      }

      const unknownCompetitions = summarizeUnknownCompetitions(analyzedForDate);
      const unmatchedCounts = new Map<string, number>();
      for (const u of unavailableVerifications) {
        const code = u.notFoundReasonCode || u.availabilityStatus || 'OTHER';
        unmatchedCounts.set(code, (unmatchedCounts.get(code) ?? 0) + 1);
      }
      const unmatchedReasonBreakdown = Array.from(unmatchedCounts.entries())
        .map(([code, count]) => ({ code, count }))
        .sort((a, b) => b.count - a.count);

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
        deskDiagnostics: {
          autoBookingCodesEnabled: safetyControls.flags.auto_booking_codes_enabled,
          autoDeskEnabled: safetyControls.flags.auto_desk_enabled,
          killSwitchActive: safetyControls.killSwitchActive,
          killSwitchReason: safetyControls.killSwitchReason,
          probeStatus: latestProbe.status,
          probeError: latestProbe.errorMessage,
          probeCheckedAt: latestProbe.checkedAt,
          circuitBreakerState: sbBreaker?.state ?? 'CLOSED',
          circuitBreakerError: sbBreaker?.lastError ?? null,
          qualifiedCandidatesCount,
          verifiedCandidatesCount: verifiedCount,
          activeTicketsCount: stage4Tickets.length,
          mintedCodesCount,
          reasons: diagReasons,
          blockedReadiness,
          unknownCompetitions,
          unmatchedReasonBreakdown,
        },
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
    '/api/sportybet/scorecard',
    asyncHandler(async (_req: Request, res: Response) => {
      if (!isPostgresConfigured()) {
        res.json(buildDeskScorecard([]));
        return;
      }
      const legRows = await getDeskScorecardLegRows();
      const scorecard = await checkAndPersistSupportedLaneAutoDisable(legRows);
      res.json(scorecard);
    })
  );

  app.post(
    '/api/admin/supported-lane/reset',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (_req: Request, res: Response) => {
      await resetSupportedLaneAutoDisable('admin');
      const legRows = await getDeskScorecardLegRows();
      const scorecard = await checkAndPersistSupportedLaneAutoDisable(legRows);
      res.json({ ok: true, scorecard });
    })
  );

  app.get(
    '/api/models/market-blends',
    asyncHandler(async (_req: Request, res: Response) => {
      const { loadMarketBlendBundle } = await import('./server/engine/marketBlend');
      res.json(loadMarketBlendBundle());
    })
  );

  app.get(
    '/api/diagnostics/measured-lift',
    asyncHandler(async (req: Request, res: Response) => {
      const includeBackfilled = String(req.query.includeBackfilled ?? 'false').toLowerCase() === 'true';
      const { computeMeasuredLiftReport } = await import('./server/engine/measuredLift');
      if (!isPostgresConfigured()) {
        res.json(computeMeasuredLiftReport([], { includeBackfilled }));
        return;
      }
      const rows = await getSettledPredictionsForLift();
      res.json(computeMeasuredLiftReport(rows, { includeBackfilled }));
    })
  );

  app.get(
    '/api/sportybet/history',
    asyncHandler(async (req: Request, res: Response) => {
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
      const limit =
        typeof req.query.limit === 'string' && /^\d+$/.test(req.query.limit)
          ? Math.max(1, Math.min(200, Number(req.query.limit)))
          : undefined;
      const offset =
        typeof req.query.offset === 'string' && /^\d+$/.test(req.query.offset)
          ? Math.max(0, Number(req.query.offset))
          : undefined;
      res.json(await getSportyBetAllTimeHistory({ limit, offset }));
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

      const [predictions, verifications, snapshotMap, approvalCalTable] = await Promise.all([
        getAnalyzedPredictionsByDate(dateKey),
        getSportyBetVerificationsByDate(dateKey),
        getLatestOddsSnapshotsByDate(dateKey),
        loadCachedSourceCalibrationTable(getSettledPredictionsForCalibration).catch(
          () => new Map<string, SourceCalibrationSegmentStats>()
        ),
      ]);
      const predMap = new Map(predictions.map((p) => [p.id, p]));
      const verifMap = new Map(verifications.map((v) => [v.predictionId, v]));

      const validation = validateSportyBetApprovalItems({
        dateKey,
        rawItems,
        predMap,
        verifMap,
        snapshotMap,
        calibrationTable: approvalCalTable,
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

      const gate = await assertAutomationAllowed('AUTO_DESK');
      if (!gate.allowed) {
        res.status(423).json({ ok: false, error: gate.reason || 'Automated SportyBet desk is paused.' });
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
          ? `Ticket generation job for ${rawDate} is already queued/running.`
          : `Queued automated SportyBet verification & ticket build job for ${rawDate}.`,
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

      const gate = await assertAutomationAllowed('AUTO_DESK');
      if (!gate.allowed) {
        res.status(423).json({ ok: false, error: gate.reason || 'Automated SportyBet desk is paused.' });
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
      const dailyRes = await buildDailyAutoSlipsForDate({ dateKey }).catch((err) => {
        console.warn('[sportybet] build daily slips warn:', err);
        return null;
      });
      if (result.ok && !requireUserApproval && (result.tickets.some((t) => t.legs.length > 0) || dailyRes?.tickets.some((t) => t.legs.length > 0))) {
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
              console.warn('[sportybet] manual build auto-mint warn:', err);
              return null;
            });
            if (mintRes) {
              res.status(200).json({
                ...result,
                tickets: mintRes.tickets,
                dailySlips: dailyRes,
                message: `${dailyRes ? `${dailyRes.message} ` : ''}${result.message} Booking codes: ${mintRes.mintedCount} minted, ${mintRes.reusedCount} reused.`,
              });
              return;
            }
          }
        }
      }
      res.status(result.ok ? 200 : 400).json(result);
    })
  );

  app.post(
    '/api/sportybet/build-daily-slips',
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const dateKey = req.body?.dateKey ? String(req.body.dateKey) : getLagosDateKey();
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey.' });
        return;
      }
      const deskGate = await assertAutomationAllowed('AUTO_DESK');
      if (!deskGate.allowed) {
        res.status(400).json({ error: deskGate.reason || 'Desk automation is paused by safety controls.' });
        return;
      }
      const dailyRes = await buildDailyAutoSlipsForDate({ dateKey });
      let mintSummary = '';
      if (dailyRes.tickets.some((t) => t.legs.length > 0)) {
        const mintGate = await assertAutomationAllowed('AUTO_BOOKING_CODES');
        if (mintGate.allowed) {
          const probe = await getLatestCapabilityProbe();
          const probeAgeMs = Date.now() - Date.parse(probe.checkedAt || '');
          const effectiveProbe =
            probe.status === 'VERIFIED' && Number.isFinite(probeAgeMs) && probeAgeMs < 6 * 3600_000
              ? probe
              : await probeSportyBetCapability();
          if (effectiveProbe.status === 'VERIFIED') {
            const ticketIds = dailyRes.tickets.filter((t) => t.legs.length > 0).map((t) => t.id);
            const mintRes = await autoMintBookingCodesForStage4Tickets({ dateKey, ticketIds }).catch((err) => {
              console.warn('[sportybet] daily-slips auto-mint warn:', err);
              return null;
            });
            if (mintRes) {
              mintSummary = ` Booking codes: ${mintRes.mintedCount} minted, ${mintRes.reusedCount} reused.`;
            }
          }
        }
      }
      await syncActiveTicketsSettlement(dateKey).catch(() => {});
      res.status(200).json({
        ...dailyRes,
        message: `${dailyRes.message}${mintSummary}`,
      });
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

  app.get(
    '/api/sportybet/ranked-singles',
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const dateKey = req.query.date ? String(req.query.date) : getLagosDateKey();
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid date parameter.' });
        return;
      }
      const limit = Math.max(1, Math.min(50, Number(req.query.limit ?? 25) || 25));
      const [predictions, verifications, snapshots, liftRows] = await Promise.all([
        getAnalyzedPredictionsByDate(dateKey),
        getSportyBetVerificationsByDate(dateKey),
        getLatestOddsSnapshotsByDate(dateKey),
        getSettledPredictionsForLift().catch(() => []),
      ]);
      const sourceTrackMap = buildSourceTrackRecordMap(liftRows);
      const predById = new Map(predictions.map((p) => [p.id, p]));
      const verifById = new Map(verifications.map((v) => [v.predictionId, v]));

      const valueSingles = rankQualifiedSingles(predictions, limit).map((s) => {
        const pred = predById.get(s.predictionId);
        const srcTrack = resolvePredictionSourceTrackRecord(pred?.sourceIds, sourceTrackMap);
        const snap = snapshots.get(s.predictionId);
        const verif = verifById.get(s.predictionId);
        const pushProb = snap?.pushProbability ?? verif?.pushProbability ?? null;
        const ret100 =
          pushProb !== null
            ? Number((100 * (s.pCons * (1 - pushProb) * s.odds + pushProb)).toFixed(2))
            : Number((100 * s.pCons * s.odds).toFixed(2));
        return {
          ...s,
          expectedReturnPer100: ret100,
          marketMargin: snap?.marketMargin ?? verif?.marketMargin ?? null,
          marketUncertainty: snap?.marketUncertainty ?? verif?.marketUncertainty ?? null,
          pushProbability: pushProb,
          deVigMethod: snap?.deVigMethod ?? verif?.deVigMethod ?? null,
          probabilitySource: 'MODEL_BLEND' as const,
          probabilityLabel: 'model-blend',
          lane: 'VALUE' as const,
          sourceIds: pred?.sourceIds,
          sourceTrackRecord: srcTrack
            ? {
                sourceId: srcTrack.sourceId,
                sampleSize: srcTrack.sampleSize,
                hitRate: srcTrack.hitRate,
                roi: srcTrack.roi,
                shrunkRoi: srcTrack.shrunkRoi,
              }
            : null,
        };
      });
      const seenIds = new Set(valueSingles.map((s) => s.predictionId));

      const marketSingles = verifications
        .filter((v) => {
          if (seenIds.has(v.predictionId)) return false;
          if (v.availabilityStatus !== 'VERIFIED' && v.availabilityStatus !== 'ODDS_CHANGED') return false;
          if (!v.sportybetOdds || v.sportybetOdds < 1.05) return false;
          const p = predById.get(v.predictionId);
          if (!p || p.status !== 'PENDING' || p.decision === 'REJECTED') return false;
          const mp = snapshots.get(v.predictionId)?.marketProbability ?? v.marketProbability;
          return typeof mp === 'number' && Number.isFinite(mp);
        })
        .map((v) => {
          const p = predById.get(v.predictionId)!;
          const snap = snapshots.get(v.predictionId);
          const odds = snap?.sportybetOdds ?? v.sportybetOdds!;
          const mp = snap?.marketProbability ?? v.marketProbability!;
          const unc = snap?.marketUncertainty ?? v.marketUncertainty ?? 0.035;
          const margin = snap?.marketMargin ?? v.marketMargin ?? null;
          const pushProb = snap?.pushProbability ?? v.pushProbability ?? null;
          const deVigMethod = snap?.deVigMethod ?? v.deVigMethod ?? null;
          const ret100 =
            snap?.expectedReturnPer100 ??
            v.expectedReturnPer100 ??
            (pushProb !== null
              ? Number((100 * (mp * (1 - pushProb) * odds + pushProb)).toFixed(2))
              : Number((100 * mp * odds).toFixed(2)));
          const pCons = Number(Math.max(0.01, Math.min(0.98, mp - unc)).toFixed(4));
          const evRaw = Number((ret100 / 100 - 1).toFixed(4));
          const evCons =
            pushProb !== null
              ? Number((pCons * (1 - pushProb) * odds + pushProb - 1).toFixed(4))
              : Number((pCons * odds - 1).toFixed(4));
          const srcTrack = resolvePredictionSourceTrackRecord(p.sourceIds, sourceTrackMap);
          const srcAdj = computeSourceReturnAdjustment(srcTrack);
          return {
            predictionId: p.id,
            fixture: p.fixture,
            sport: p.sport,
            competition: p.competition,
            startTime: p.startTime,
            market: p.market,
            selection: p.ourSelection,
            odds,
            pRaw: mp,
            pCons,
            evCons,
            expectedReturnPer100: ret100,
            marketMargin: margin,
            marketUncertainty: unc,
            pushProbability: pushProb,
            deVigMethod,
            probabilitySource: 'MARKET_BASED' as const,
            probabilityLabel: 'market-based (not independent)',
            lane: 'SUPPORTED' as const,
            evidenceLevel: p.evidenceLevel ?? 'L0',
            tier: p.tier ?? 'TIER_C',
            calibrationLabel: 'market-based (not independent)',
            resultsTrackingAvailable: hasConfirmedResultTracking(
              p.sport,
              p.market,
              p.ourSelection
            ),
            resultsTrackingNote: hasConfirmedResultTracking(
              p.sport,
              p.market,
              p.ourSelection
            )
              ? null
              : RESULTS_TRACKING_UNAVAILABLE_LABEL,
            sourceIds: p.sourceIds,
            sourceTrackRecord: srcTrack
              ? {
                  sourceId: srcTrack.sourceId,
                  sampleSize: srcTrack.sampleSize,
                  hitRate: srcTrack.hitRate,
                  roi: srcTrack.roi,
                  shrunkRoi: srcTrack.shrunkRoi,
                }
              : null,
            score: Number((ret100 + srcAdj - (margin ?? 0.06) * 200 + evRaw * 10).toFixed(4)),
          };
        })
        .sort((a, b) => {
          const scoreDiff = b.score - a.score;
          if (Math.abs(scoreDiff) >= 0.25) return scoreDiff;
          const retDiff = (b.expectedReturnPer100 ?? 0) - (a.expectedReturnPer100 ?? 0);
          if (Math.abs(retDiff) >= 0.25) return retDiff;
          return (a.marketMargin ?? 1) - (b.marketMargin ?? 1);
        });

      const rankedSingles = [...valueSingles, ...marketSingles].slice(0, limit);
      res.json({ ok: true, dateKey, count: rankedSingles.length, singles: rankedSingles });
    })
  );

  app.post(
    '/api/sportybet/refresh-stage4',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const dateKey = req.body?.dateKey ? String(req.body.dateKey) : getLagosDateKey();
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey.' });
        return;
      }
      const result = await refreshStage4TicketsWithDriftDetection({
        dateKey,
        force: req.body?.force === true,
      });
      res.status(result.ok ? 200 : 423).json(result);
    })
  );

  app.get(
    '/api/sportybet/probe',
    asyncHandler(async (_req: Request, res: Response) => {
      const probe = await getLatestCapabilityProbe();
      res.json({
        ok: probe.status === 'VERIFIED',
        probe,
        unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
      });
    })
  );

  app.post(
    '/api/admin/sportybet/probe',
    requireAdminIfConfigured,
    asyncHandler(async (_req: Request, res: Response) => {
      const probe = await probeSportyBetCapability();
      res.json({
        ok: probe.status === 'VERIFIED',
        probe,
        unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
      });
    })
  );

  app.post(
    '/api/sportybet/auto-mint',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const dateKey = req.body?.dateKey ? String(req.body.dateKey) : getLagosDateKey();
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ error: 'Invalid dateKey.' });
        return;
      }
      const ticketIds = Array.isArray(req.body?.ticketIds)
        ? req.body.ticketIds.map((id: unknown) => String(id).trim()).filter(Boolean)
        : undefined;
      const result = await autoMintBookingCodesForStage4Tickets({
        dateKey,
        ticketIds,
      });
      res.status(result.ok ? 200 : 423).json(result);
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
      const result = await generateCodeForStage4Ticket({
        ticketId,
        requireUserApproval: req.body?.requireUserApproval === true,
      });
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

  // ============================================================
  // ANONYMOUS CUSTOM TICKET EDITING (HMAC SIGNED HTTPONLY SESSION)
  // ============================================================

  app.get(
    '/api/tickets/custom',
    asyncHandler(async (req: Request, res: Response) => {
      const session = getAnonCustomSession(req);
      if (!session.valid || !session.tokenHash) {
        res.json({ ok: true, tickets: [] });
        return;
      }
      const tickets = await listCustomTicketsForSession(session.tokenHash);
      res.json({ ok: true, tickets });
    })
  );

  app.post(
    '/api/tickets/custom',
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      if (!verifySameOriginForMutation(req)) {
        res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
        return;
      }
      const parentTicketId = String(req.body?.parentTicketId || '').trim();
      if (!parentTicketId) {
        res.status(400).json({ ok: false, error: 'parentTicketId is required.' });
        return;
      }

      let session = getAnonCustomSession(req);
      if (!session.valid || !session.tokenHash) {
        const freshToken = issueSignedAnonSessionToken();
        session = verifySignedAnonSessionToken(freshToken);
        setAnonCustomSessionCookie(req, res, freshToken);
      }

      const result = await createCustomTicketFromParent({
        tokenHash: session.tokenHash!,
        parentTicketId,
      });
      res.status(result.statusCode).json(result);
    })
  );

  app.get(
    '/api/tickets/custom/:id',
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const customId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const session = getAnonCustomSession(req);
      if (!session.valid || !session.tokenHash) {
        res.status(401).json({ ok: false, error: 'Valid custom ticket session required.' });
        return;
      }
      const result = await getCustomTicketWithSuggestions({
        customTicketId: customId,
        tokenHash: session.tokenHash,
      });
      res.status(result.statusCode).json(result);
    })
  );

  app.patch(
    '/api/tickets/custom/:id',
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      if (!verifySameOriginForMutation(req)) {
        res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
        return;
      }
      const customId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const session = getAnonCustomSession(req);
      if (!session.valid || !session.tokenHash) {
        res.status(401).json({ ok: false, error: 'Valid custom ticket session required.' });
        return;
      }
      const action = req.body?.action;
      if (action !== 'REMOVE_LEG' && action !== 'RESTORE_LEG' && action !== 'SWAP_LEG') {
        res.status(400).json({ ok: false, error: 'action must be REMOVE_LEG, RESTORE_LEG, or SWAP_LEG.' });
        return;
      }
      const expectedVersion = Number(req.body?.version);
      if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
        res.status(400).json({ ok: false, error: 'Integer expected version >= 1 is required.' });
        return;
      }

      const result = await mutateCustomTicket({
        customTicketId: customId,
        tokenHash: session.tokenHash,
        expectedVersion,
        action,
        legId: typeof req.body?.legId === 'string' ? req.body.legId.trim() : undefined,
        replacementPredictionId:
          typeof req.body?.replacementPredictionId === 'string'
            ? req.body.replacementPredictionId.trim()
            : undefined,
      });
      res.status(result.statusCode).json(result);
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

  // ============================================================
  // P5: SETTLEMENT CORRECTIONS, RETRY QUEUE & IMMUTABLE REPORTS
  // ============================================================

  const ALLOWED_PREDICTION_STATUSES = new Set<PredictionStatus>([
    'PENDING',
    'WON',
    'LOST',
    'VOID',
    'POSTPONED',
    'ABANDONED',
    'RESULT UNCONFIRMED',
  ]);

  app.get(
    '/api/admin/results/retry-queue',
    requireAdminIfConfigured,
    asyncHandler(async (_req: Request, res: Response) => {
      const items = await listPendingResultRetries(100);
      res.json({ ok: true, items });
    })
  );

  app.get(
    '/api/admin/settlement/corrections',
    requireAdminIfConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const predictionId =
        typeof req.query.predictionId === 'string' && req.query.predictionId.trim()
          ? req.query.predictionId.trim()
          : undefined;
      const items = await listSettlementCorrections(predictionId);
      res.json({ ok: true, items });
    })
  );

  app.post(
    '/api/admin/settlement/correct',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const predictionId = String(req.body?.predictionId || '').trim();
      const reason = String(req.body?.reason || '').trim();
      const previousStatus = String(req.body?.previousStatus || 'RESULT UNCONFIRMED').trim() as PredictionStatus;
      const newStatus = String(req.body?.newStatus || '').trim() as PredictionStatus;
      const ticketId = req.body?.ticketId ? String(req.body.ticketId).trim() : null;
      const previousScore = req.body?.previousScore ? String(req.body.previousScore).trim() : null;
      const newScore = req.body?.newScore ? String(req.body.newScore).trim() : null;
      const actor = String(req.body?.actor || 'admin').trim() || 'admin';

      if (!predictionId || !reason) {
        res.status(400).json({ ok: false, error: 'predictionId and reason are required.' });
        return;
      }
      if (!ALLOWED_PREDICTION_STATUSES.has(previousStatus) || !ALLOWED_PREDICTION_STATUSES.has(newStatus)) {
        res.status(400).json({ ok: false, error: 'Invalid previousStatus or newStatus.' });
        return;
      }

      const correction = await recordSettlementCorrection({
        predictionId,
        ticketId,
        previousStatus,
        newStatus,
        previousScore,
        newScore,
        reason,
        actor,
      });

      if (ticketId) {
        await updateStage4TicketSettlementStatus({
          id: ticketId,
          settlementStatus: newStatus,
        });
      }

      res.json({ ok: true, correction });
    })
  );

  app.get(
    '/api/reports/immutable/:dateKey',
    asyncHandler(async (req: Request, res: Response) => {
      const rawParam = Array.isArray(req.params.dateKey) ? req.params.dateKey[0] : req.params.dateKey;
      const dateKey = rawParam === 'today' ? getLagosDateKey() : rawParam;
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ ok: false, error: 'Invalid dateKey.' });
        return;
      }
      const report = await getDailyImmutableReport(dateKey);
      if (!report) {
        res.status(404).json({ ok: false, error: `No finalized immutable report found for ${dateKey}.` });
        return;
      }
      res.json({ ok: true, report });
    })
  );

  app.post(
    '/api/admin/reports/immutable/:dateKey/finalize',
    requireAdminIfConfigured,
    requireDatabaseConfigured,
    asyncHandler(async (req: Request, res: Response) => {
      const rawParam = Array.isArray(req.params.dateKey) ? req.params.dateKey[0] : req.params.dateKey;
      const dateKey = rawParam === 'today' ? getLagosDateKey() : rawParam;
      if (!isValidDateKey(dateKey)) {
        res.status(400).json({ ok: false, error: 'Invalid dateKey.' });
        return;
      }
      const [predictions, tickets] = await Promise.all([
        getAnalyzedPredictionsByDate(dateKey),
        getStage4TicketsByDateAll(dateKey),
      ]);
      const result = await buildAndFreezeDailyImmutableReport({
        dateKey,
        predictions,
        tickets,
      });
      res.json({ ok: true, ...result });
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

  // Verify GEMINI_MODEL once at startup; fall back cleanly to deterministic templates if unavailable
  void verifyGeminiModelAtStartup().catch((err) => {
    console.warn('[gemini] Startup verification warning:', err);
  });

  if (isPostgresConfigured()) {
    void (async () => {
      try {
        await initDatabase();
        void (async () => {
          const existing = await getRatingsLeagueSummary();
          if (existing.length === 0) {
            console.log('[ratings] entity_ratings empty on startup; seeding open historical datasets + live feeds...');
            const seeded = await refreshEntityRatings({ includeHistoricalSeed: true });
            console.log(
              '[ratings] Initial seed complete:',
              seeded.results.map((r) => `${r.leagueKey}:${r.matchesApplied}m/${r.entitiesUpdated}e${r.skippedReason ? ` (${r.skippedReason})` : ''}`).join(', ')
            );
          }
        })().catch((err) => {
          console.warn('[ratings] Startup seed warning:', err);
        });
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
