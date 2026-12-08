import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import type {
  ProviderStatus,
  SlipCategory,
  SourceId,
  SportyBetDeskResponse,
  SystemStatusResponse,
} from './src/types/prediction';
import {
  ACTIVE_MODEL_VERSION,
  getActiveSportyBetSlipsByDate,
  getAnalyzedPredictionsByDate,
  getDailyReport,
  getLastSuccessfulScanTime,
  getModelVersions,
  getPerformanceSummary,
  getRawPredictionsByDate,
  getRecentResultLogs,
  getRecentScanLogs,
  getRecentSportyBetRequestLogs,
  getSetting,
  getSportyBetAllTimeHistory,
  getSportyBetPerformance,
  getSportyBetSlipHistoryByDate,
  getSportyBetVerificationsByDate,
  listArchiveDates,
  syncSportyBetSlipsSettlement,
} from './server/db';
import {
  formatLagosDisplayDate,
  formatLagosTime,
  getLagosDateKey,
  getNext7AmLagosIso,
} from './server/logic/marketMath';
import {
  ensureTodayDataOnStartup,
  isPipelineCurrentlyRunning,
  runDailyAnalysisPipeline,
  runScheduledResultsCheck,
  startSchedulers,
  updateSchedulerConfig,
} from './server/scheduler';
import {
  buildDailySportyBetDesk,
  getSportyBetMaxSelectionsCap,
  refreshActiveSlipsOdds,
  retrySlipBookingCodeGeneration,
  setSportyBetMaxSelectionsCap,
  verifyExistingOrManualBookingCode,
} from './server/sportybet/deskService';

const PORT = 3000;
const VALID_SOURCES: SourceId[] = ['everydaywinningtips', 'victorspredict', 'bet360prediction'];
const VALID_SLIP_CATEGORIES: SlipCategory[] = [
  'BEST_SELECTIONS',
  'TWO_ODDS',
  'THREE_TO_SEVEN_ODDS',
  'TEN_ODDS',
  'MAXIMUM_ODDS',
];

function isValidDateKey(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(val);
}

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

function requireAdminIfConfigured(req: Request, res: Response, next: NextFunction): void {
  const configuredPasscode = process.env.ADMIN_PASSCODE?.trim();
  if (!configuredPasscode) {
    next();
    return;
  }
  const provided = req.header('x-admin-passcode') || '';
  if (provided !== configuredPasscode) {
    res.status(401).json({ error: 'Valid admin passcode required.' });
    return;
  }
  next();
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/status', (_req: Request, res: Response) => {
    const now = new Date();
    const dateKey = getLagosDateKey(now);
    const response: SystemStatusResponse = {
      lagosDateKey: dateKey,
      lagosDisplayDate: formatLagosDisplayDate(dateKey),
      lagosTimeFormatted: formatLagosTime(now),
      nextScheduledScan: getNext7AmLagosIso(now),
      schedulerActive: getSetting('scheduler_enabled', 'true') === 'true',
      schedulerCron: getSetting('scheduler_cron', '0 7 * * *'),
      resultsCheckIntervalMinutes: Number(getSetting('results_check_interval_minutes', '30')) || 30,
      isPipelineRunning: isPipelineCurrentlyRunning(),
      lastSuccessfulScan: getLastSuccessfulScanTime(),
      activeModelVersion: ACTIVE_MODEL_VERSION,
      providers: getProviderStatuses(),
      sportybetMaxSelections: getSportyBetMaxSelectionsCap(),
      adminPasscodeRequired: Boolean(process.env.ADMIN_PASSCODE?.trim()),
    };
    res.json(response);
  });

  app.get('/api/daily/:dateKey', (req: Request, res: Response) => {
    const rawParam = Array.isArray(req.params.dateKey) ? req.params.dateKey[0] : req.params.dateKey;
    const dateKey = rawParam === 'today' ? getLagosDateKey() : rawParam;
    if (!isValidDateKey(dateKey)) {
      res.status(400).json({ error: 'Invalid dateKey format. Expected YYYY-MM-DD or today.' });
      return;
    }

    const report = getDailyReport(dateKey);
    const predictions = getAnalyzedPredictionsByDate(dateKey);
    const rawPredictions = getRawPredictionsByDate(dateKey);
    const sportybetVerifications = getSportyBetVerificationsByDate(dateKey);

    res.json({
      dateKey,
      displayDate: formatLagosDisplayDate(dateKey),
      report: report ?? {
        dateKey,
        displayDate: formatLagosDisplayDate(dateKey),
        publishedAt: '',
        status: 'NOT_RUN',
        modelVersion: ACTIVE_MODEL_VERSION,
        totalWebsitesScanned: 0,
        totalSectionsDiscovered: 0,
        totalSectionsScanned: 0,
        totalRawCollected: 0,
        totalUniqueFixtures: 0,
        totalPublished: 0,
        totalRisky: 0,
        totalRejected: 0,
        sportsCovered: [],
        coverageReports: [],
      },
      predictions,
      rawPredictions,
      sportybetVerifications,
    });
  });

  app.get('/api/archive', (_req: Request, res: Response) => {
    res.json({ dates: listArchiveDates() });
  });

  app.get('/api/performance', (_req: Request, res: Response) => {
    res.json(getPerformanceSummary());
  });

  app.get('/api/admin/logs', (_req: Request, res: Response) => {
    res.json({
      scanLogs: getRecentScanLogs(50),
      resultLogs: getRecentResultLogs(60),
      modelVersions: getModelVersions(),
      adminPasscodeRequired: Boolean(process.env.ADMIN_PASSCODE?.trim()),
    });
  });

  app.post('/api/pipeline/run', requireAdminIfConfigured, async (_req: Request, res: Response) => {
    const result = await runDailyAnalysisPipeline({ triggerType: 'MANUAL' });
    if (!result.ok) {
      res.status(409).json({ error: result.error || 'Failed to run pipeline.' });
      return;
    }
    res.json({ ok: true, report: result.report });
  });

  app.post('/api/pipeline/retry-source', requireAdminIfConfigured, async (req: Request, res: Response) => {
    const sourceId = String(req.body?.sourceId || '') as SourceId;
    if (!VALID_SOURCES.includes(sourceId)) {
      res.status(400).json({ error: 'Invalid sourceId.' });
      return;
    }
    const result = await runDailyAnalysisPipeline({ triggerType: 'RETRY', onlySourceId: sourceId });
    if (!result.ok) {
      res.status(409).json({ error: result.error || 'Retry failed.' });
      return;
    }
    res.json({ ok: true, report: result.report });
  });

  app.post('/api/results/verify', requireAdminIfConfigured, async (req: Request, res: Response) => {
    const dateKey = req.body?.dateKey ? String(req.body.dateKey) : undefined;
    if (dateKey && !isValidDateKey(dateKey)) {
      res.status(400).json({ error: 'Invalid dateKey.' });
      return;
    }
    const summary = await runScheduledResultsCheck(dateKey);
    res.json({ ok: true, ...summary });
  });

  app.post('/api/admin/scheduler', requireAdminIfConfigured, (req: Request, res: Response) => {
    const enabled = Boolean(req.body?.enabled);
    const interval = Number(req.body?.resultsCheckIntervalMinutes ?? 30);
    if (!Number.isFinite(interval) || interval < 5 || interval > 180) {
      res.status(400).json({ error: 'resultsCheckIntervalMinutes must be between 5 and 180.' });
      return;
    }
    updateSchedulerConfig({ enabled, resultsCheckIntervalMinutes: interval });
    res.json({
      ok: true,
      schedulerActive: enabled,
      resultsCheckIntervalMinutes: interval,
    });
  });

  // ============================================================
  // SPORTYBET BETTING DESK ENDPOINTS
  // ============================================================

  app.get('/api/sportybet/desk/:dateKey', (req: Request, res: Response) => {
    const rawParam = Array.isArray(req.params.dateKey) ? req.params.dateKey[0] : req.params.dateKey;
    const dateKey = rawParam === 'today' ? getLagosDateKey() : rawParam;
    if (!isValidDateKey(dateKey)) {
      res.status(400).json({ error: 'Invalid dateKey format. Expected YYYY-MM-DD or today.' });
      return;
    }

    syncSportyBetSlipsSettlement(dateKey);
    const slips = getActiveSportyBetSlipsByDate(dateKey);
    const versionHistory = getSportyBetSlipHistoryByDate(dateKey);
    const verifications = getSportyBetVerificationsByDate(dateKey);
    const verifiedCount = verifications.filter(
      (v) => v.availabilityStatus === 'VERIFIED' || v.availabilityStatus === 'ODDS_CHANGED'
    ).length;
    const unavailableVerifications = verifications.filter(
      (v) => v.availabilityStatus !== 'VERIFIED' && v.availabilityStatus !== 'ODDS_CHANGED'
    );
    const lastVerifiedAt =
      verifications.length > 0
        ? verifications.reduce((latest, v) => (v.verifiedAt > latest ? v.verifiedAt : latest), verifications[0].verifiedAt)
        : slips[0]?.lastVerifiedAt ?? null;

    const payload: SportyBetDeskResponse = {
      dateKey,
      displayDate: formatLagosDisplayDate(dateKey),
      slips,
      versionHistory,
      verifications,
      unavailableVerifications,
      summary: {
        totalChecked: verifications.length,
        verifiedCount,
        unavailableCount: unavailableVerifications.length,
        lastVerifiedAt,
        maxSelectionsCap: getSportyBetMaxSelectionsCap(),
      },
    };
    res.json(payload);
  });

  app.get('/api/sportybet/performance', (_req: Request, res: Response) => {
    syncSportyBetSlipsSettlement();
    res.json({ categories: getSportyBetPerformance() });
  });

  app.get('/api/sportybet/history', (_req: Request, res: Response) => {
    syncSportyBetSlipsSettlement();
    res.json(getSportyBetAllTimeHistory());
  });

  app.get('/api/sportybet/logs', (_req: Request, res: Response) => {
    res.json({ requestLogs: getRecentSportyBetRequestLogs(60) });
  });

  app.post('/api/sportybet/generate', requireAdminIfConfigured, async (req: Request, res: Response) => {
    const rawDate = req.body?.dateKey ? String(req.body.dateKey) : getLagosDateKey();
    if (!isValidDateKey(rawDate)) {
      res.status(400).json({ error: 'Invalid dateKey.' });
      return;
    }
    const result = await buildDailySportyBetDesk({
      dateKey: rawDate,
      forceRegenerate: Boolean(req.body?.force),
    });
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/sportybet/regenerate-slip', requireAdminIfConfigured, async (req: Request, res: Response) => {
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
    const result = await buildDailySportyBetDesk({
      dateKey: rawDate,
      onlyCategory: category,
      forceRegenerate: Boolean(req.body?.force),
    });
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/sportybet/refresh-odds', requireAdminIfConfigured, async (req: Request, res: Response) => {
    const rawDate = req.body?.dateKey ? String(req.body.dateKey) : getLagosDateKey();
    if (!isValidDateKey(rawDate)) {
      res.status(400).json({ error: 'Invalid dateKey.' });
      return;
    }
    const result = await refreshActiveSlipsOdds(rawDate);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/sportybet/retry-code', requireAdminIfConfigured, async (req: Request, res: Response) => {
    const slipId = String(req.body?.slipId || '').trim();
    if (!slipId) {
      res.status(400).json({ error: 'slipId is required.' });
      return;
    }
    const result = await retrySlipBookingCodeGeneration(slipId);
    res.status(result.slip ? 200 : 404).json(result);
  });

  app.post('/api/sportybet/verify-code', requireAdminIfConfigured, async (req: Request, res: Response) => {
    const code = String(req.body?.code || '').trim();
    const slipId = req.body?.slipId ? String(req.body.slipId).trim() : undefined;
    if (!code) {
      res.status(400).json({ error: 'Booking code is required.' });
      return;
    }
    const result = await verifyExistingOrManualBookingCode({ code, slipId });
    res.json(result);
  });

  app.post('/api/sportybet/config', requireAdminIfConfigured, (req: Request, res: Response) => {
    const cap = Number(req.body?.maxSelectionsCap ?? 12);
    if (!Number.isFinite(cap) || cap < 3 || cap > 25) {
      res.status(400).json({ error: 'maxSelectionsCap must be between 3 and 25.' });
      return;
    }
    const saved = setSportyBetMaxSelectionsCap(cap);
    res.json({ ok: true, maxSelectionsCap: saved });
  });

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

  startSchedulers();
  ensureTodayDataOnStartup();

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[server] Aegis Quant Sports running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[server] Fatal startup error:', err);
  process.exit(1);
});
