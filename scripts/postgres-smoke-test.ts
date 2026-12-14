import { postgresDb } from '../server/postgresDb';
import {
  ACTIVE_MODEL_VERSION,
  getActiveSportyBetSlipsByDate,
  getAnalyzedPredictionsByDate,
  getDailyReport,
  getHistoricalCalibrationAdjustments,
  getModelVersions,
  getPendingPredictionsForSettlement,
  getPendingRejectedBenchmarkPredictions,
  getPerformanceSummary,
  getRawPredictionsByDate,
  getRecentResultLogs,
  getRecentScanLogs,
  getRecentSportyBetRequestLogs,
  getSetting,
  getSourceFingerprint,
  getSportyBetAllTimeHistory,
  getSportyBetPerformance,
  getSportyBetSlipById,
  getSportyBetSlipHistoryByDate,
  getSportyBetVerificationsByDate,
  getNextSlipVersionMap,
  listArchiveDates,
} from '../server/db';

// This script validates the live Supabase session-pooler connection and DB adapter.
async function main() {
  const setting = await getSetting('scheduler_enabled', 'true');
  const fingerprint = await getSourceFingerprint('everydaywinningtips');
  const archive = await listArchiveDates();
  const recentScans = await getRecentScanLogs(2);
  const recentResults = await getRecentResultLogs(2);
  const models = await getModelVersions();
  const performance = await getPerformanceSummary();
  const calibration = await getHistoricalCalibrationAdjustments();
  const requestLogs = await getRecentSportyBetRequestLogs(2);
  const sportyPerformance = await getSportyBetPerformance();
  const sportyHistory = await getSportyBetAllTimeHistory();

  let latestDate: string | null = archive[0]?.dateKey ?? null;
  let latestReport = null;
  let analyzedCount = 0;
  let rawCount = 0;
  let activeSlips = [];
  if (latestDate) {
    latestReport = await getDailyReport(latestDate);
    analyzedCount = (await getAnalyzedPredictionsByDate(latestDate)).length;
    rawCount = (await getRawPredictionsByDate(latestDate)).length;
    await getPendingPredictionsForSettlement(latestDate);
    await getPendingRejectedBenchmarkPredictions(latestDate);
    await getSportyBetVerificationsByDate(latestDate);
    await getNextSlipVersionMap(latestDate);
    await getSportyBetSlipHistoryByDate(latestDate);
    activeSlips = await getActiveSportyBetSlipsByDate(latestDate);
    if (activeSlips[0]) await getSportyBetSlipById(activeSlips[0].id);
  }

  // Exercise nested savepoints and verify the outer rollback leaves no production data behind.
  const rollbackMarker = new Error('intentional outer smoke-test rollback');
  const nestedRollbackMarker = new Error('intentional nested smoke-test rollback');
  try {
    await postgresDb.transaction(async () => {
      await postgresDb.prepare('CREATE TEMP TABLE betpulse_connection_smoke (value TEXT)').run();
      await postgresDb.transaction(async () => {
        await postgresDb.prepare('INSERT INTO betpulse_connection_smoke (value) VALUES (?)').run('ok');
      });

      try {
        await postgresDb.transaction(async () => {
          await postgresDb.prepare('INSERT INTO betpulse_connection_smoke (value) VALUES (?)').run('rolled-back');
          throw nestedRollbackMarker;
        });
      } catch (error) {
        if (error !== nestedRollbackMarker) throw error;
      }

      const row = await postgresDb.prepare('SELECT COUNT(*) AS count FROM betpulse_connection_smoke').get();
      if (Number(row?.count) !== 1) throw new Error('Nested PostgreSQL savepoint did not roll back the failed inner write.');
      throw rollbackMarker;
    });
    throw new Error('PostgreSQL smoke-test transaction did not roll back as expected.');
  } catch (error) {
    if (error !== rollbackMarker) throw error;
  }

  console.log(JSON.stringify({
    ok: true,
    activeModelVersion: ACTIVE_MODEL_VERSION,
    schedulerSettingRead: setting,
    fingerprintPresent: Boolean(fingerprint),
    archiveDates: archive.length,
    latestDate,
    latestReportFound: Boolean(latestReport),
    latestAnalyzedPredictions: analyzedCount,
    latestRawPredictions: rawCount,
    recentScanLogs: recentScans.length,
    recentResultLogs: recentResults.length,
    modelVersions: models.length,
    performanceSettled: performance.overall.settledNonVoid,
    calibrationBuckets: calibration.size,
    sportyBetRequestLogs: requestLogs.length,
    sportyBetPerformanceCategories: sportyPerformance.length,
    sportyBetHistoryCount: sportyHistory.slips?.length ?? 0,
    activeSlips: activeSlips.length,
    transactionRollback: 'passed',
  }, null, 2));
}

main().catch((error) => {
  console.error('[postgres-smoke-test] failed:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
