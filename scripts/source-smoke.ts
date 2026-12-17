import 'dotenv/config';
import { Bet360PredictionAdapter } from '../server/collectors/adapters/bet360PredictionAdapter';
import { EverydayWinningTipsAdapter } from '../server/collectors/adapters/everydayWinningTipsAdapter';
import { runSourceScan } from '../server/collectors/sourceScanEngine';
import { getLagosDateKey } from '../server/logic/marketMath';

/**
 * Opt-in LIVE smoke test against Everyday Winning Tips and Bet360 Prediction.
 * Never runs in `npm test`; invoke manually via `npm run smoke:sources`.
 */
async function main() {
  const dateKey = getLagosDateKey();
  console.log(`[smoke:sources] Running opt-in LIVE Stage 3 scan for ${dateKey}...`);
  const result = await runSourceScan({
    adapters: [new EverydayWinningTipsAdapter(), new Bet360PredictionAdapter()],
    dateKey,
    triggerType: 'LIVE_SMOKE',
    persistToDb: false,
  });

  for (const cov of result.coverageReports) {
    console.log(
      `[smoke:sources] ${cov.sourceName}: status=${cov.scanStatus}, sections=${cov.sectionsScanned}/${cov.sectionsDiscovered}, raw=${cov.rawPredictionsCollected}, failed=${cov.sectionsFailed}, restricted=${cov.sectionsRestricted}`
    );
  }
  console.log(
    `[smoke:sources] Total verbatim=${result.verbatimExtractions.length}, normalized=${result.normalizedRecords.length}, compatibleRaw=${result.rawPredictions.length}`
  );
}

main().catch((err) => {
  console.error('[smoke:sources] Fatal error:', err);
  process.exit(1);
});
