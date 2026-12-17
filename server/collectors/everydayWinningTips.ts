import type { RawPrediction, SourceCoverageReport } from '../../src/types/prediction';
import { EverydayWinningTipsAdapter } from './adapters/everydayWinningTipsAdapter';
import { runSourceScan } from './sourceScanEngine';

const SOURCE_ID = 'everydaywinningtips' as const;
const SOURCE_NAME = 'Everyday Winning Tips';
const BASE_URL = 'https://www.everydaywinningtips.com.ng';

export async function collectEverydayWinningTips(
  dateKey: string,
  _nowDateKey: string,
  onProgress?: (info: { stage: string; completedSections: number; totalSections: number }) => Promise<void> | void
): Promise<{
  coverage: SourceCoverageReport;
  rawPredictions: RawPrediction[];
}> {
  const adapter = new EverydayWinningTipsAdapter();
  const res = await runSourceScan({
    adapters: [adapter],
    dateKey,
    triggerType: 'COLLECTOR',
    persistToDb: true,
    onProgress: onProgress
      ? (info) =>
          onProgress({
            stage: info.stage,
            completedSections: info.completedSections,
            totalSections: info.totalSections,
          })
      : undefined,
  });

  const coverage: SourceCoverageReport = res.coverageReports[0] ?? {
    sourceId: SOURCE_ID,
    sourceName: SOURCE_NAME,
    baseUrl: BASE_URL,
    reachable: false,
    robotsAllowed: true,
    scanStatus: 'FAILED',
    coveragePercent: 0,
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
    errorMessage: 'Collector returned no coverage report.',
    sections: [],
  };

  return {
    coverage,
    rawPredictions: res.rawPredictions,
  };
}
