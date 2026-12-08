import assert from 'node:assert/strict';
import test from 'node:test';
import type { RawPrediction, SectionAudit, SourceCoverageReport } from '../../src/types/prediction';
import {
  collectValidatedFullScan,
  mergeSourceScanResult,
  type SourceCollectionResult,
} from './fullScanOrchestrator';

function makeRaw(sourceId: RawPrediction['sourceId'], sectionUrl: string, id: string): RawPrediction {
  return {
    id,
    dateKey: '2026-12-08',
    sourceId,
    sourceName: sourceId,
    sectionUrl,
    sectionName: sectionUrl,
    sport: 'Football',
    competition: 'Premier League',
    fixture: 'Arsenal vs Chelsea',
    homeTeam: 'Arsenal',
    awayTeam: 'Chelsea',
    startTime: '20:00',
    market: '1X2',
    selection: 'Home Win (1)',
    odds: 1.8,
    sourceConfidence: 'High',
    sourceWinProb: 0.65,
    extraContext: {},
    collectedAt: '2026-12-08T07:00:00.000Z',
    isDuplicate: false,
    duplicateOfId: null,
  };
}

function makeSection(
  url: string,
  status: SectionAudit['status'],
  rawCount: number
): SectionAudit {
  return {
    url,
    sectionName: url,
    sportHint: 'Football',
    categoryType: 'Daily Predictions',
    discoveredFrom: 'nav',
    status,
    httpStatus: status === 'INACCESSIBLE_ERROR' ? 503 : 200,
    rawCollected: rawCount,
    validForToday: rawCount,
    staleOrWrongDate: 0,
  };
}

function makeCoverage(
  sourceId: SourceCoverageReport['sourceId'],
  sections: SectionAudit[],
  overrides: Partial<SourceCoverageReport> = {}
): SourceCoverageReport {
  const scanned = sections.filter((s) => s.status === 'SCANNED' || s.status === 'EMPTY').length;
  const failed = sections.filter((s) => s.status === 'INACCESSIBLE_ERROR').length;
  const restricted = sections.filter(
    (s) => s.status === 'INACCESSIBLE_RESTRICTED' || s.status === 'BLOCKED_ROBOTS'
  ).length;
  return {
    sourceId,
    sourceName: sourceId,
    baseUrl: `https://${sourceId}.example.com`,
    reachable: true,
    robotsAllowed: true,
    scanStatus: failed === 0 && restricted === 0 && scanned > 0 ? 'COMPLETE' : scanned > 0 ? 'PARTIAL' : 'FAILED',
    coveragePercent: sections.length > 0 ? Number(((scanned / sections.length) * 100).toFixed(1)) : 0,
    sectionsDiscovered: sections.length,
    sectionsAccessed: scanned + restricted,
    sectionsScanned: scanned,
    sectionsFailed: failed,
    sectionsRestricted: restricted,
    rawPredictionsCollected: sections.reduce((a, s) => a + s.rawCollected, 0),
    uniqueFixturesCollected: 1,
    marketsCollected: 1,
    duplicateEntries: 0,
    staleOrInvalidEntries: 0,
    layoutFingerprint: 'fp',
    layoutChanged: false,
    sections,
    ...overrides,
  };
}

test('collectValidatedFullScan retries failed sources/sections before prediction determination', async () => {
  let ewtAttempt = 0;
  let vpAttempt = 0;

  const res = await collectValidatedFullScan({
    maxRetryRounds: 2,
    retryDelayMs: 0,
    collectors: [
      {
        sourceId: 'everydaywinningtips',
        collect: async () => {
          ewtAttempt++;
          if (ewtAttempt === 1) {
            return {
              coverage: makeCoverage('everydaywinningtips', [], {
                reachable: false,
                scanStatus: 'FAILED',
                sectionsFailed: 1,
              }),
              rawPredictions: [],
            };
          }
          const s1 = makeSection('https://ewt/football', 'SCANNED', 2);
          return {
            coverage: makeCoverage('everydaywinningtips', [s1]),
            rawPredictions: [makeRaw('everydaywinningtips', s1.url, 'ewt-1')],
          };
        },
      },
      {
        sourceId: 'victorspredict',
        collect: async () => {
          vpAttempt++;
          if (vpAttempt === 1) {
            const s1 = makeSection('https://vp/football', 'SCANNED', 1);
            const s2 = makeSection('https://vp/basketball', 'INACCESSIBLE_ERROR', 0);
            return {
              coverage: makeCoverage('victorspredict', [s1, s2]),
              rawPredictions: [makeRaw('victorspredict', s1.url, 'vp-1')],
            };
          }
          const s1 = makeSection('https://vp/football', 'SCANNED', 1);
          const s2 = makeSection('https://vp/basketball', 'SCANNED', 1);
          return {
            coverage: makeCoverage('victorspredict', [s1, s2]),
            rawPredictions: [
              makeRaw('victorspredict', s1.url, 'vp-1'),
              makeRaw('victorspredict', s2.url, 'vp-2'),
            ],
          };
        },
      },
      {
        sourceId: 'bet360prediction',
        collect: async () => {
          const s1 = makeSection('https://b360/', 'SCANNED', 1);
          return {
            coverage: makeCoverage('bet360prediction', [s1]),
            rawPredictions: [makeRaw('bet360prediction', s1.url, 'b360-1')],
          };
        },
      },
    ],
  });

  assert.equal(ewtAttempt, 2);
  assert.equal(vpAttempt, 2);
  assert.equal(res.retryRoundsExecuted, 1);
  assert.equal(res.isValidFullScan, true);
  assert.equal(res.allSourcesFailed, false);
  assert.equal(res.rawPredictions.length, 4);
  assert.deepEqual(res.retriedSources.sort(), ['everydaywinningtips', 'victorspredict']);
});

test('mergeSourceScanResult preserves previously scanned sections if a later pass hits a transient error on one section', () => {
  const prev: SourceCollectionResult = {
    coverage: makeCoverage('victorspredict', [
      makeSection('https://vp/football', 'SCANNED', 1),
      makeSection('https://vp/hockey', 'INACCESSIBLE_ERROR', 0),
    ]),
    rawPredictions: [makeRaw('victorspredict', 'https://vp/football', 'vp-1')],
  };

  const next: SourceCollectionResult = {
    coverage: makeCoverage('victorspredict', [
      makeSection('https://vp/football', 'INACCESSIBLE_ERROR', 0),
      makeSection('https://vp/hockey', 'SCANNED', 1),
    ]),
    rawPredictions: [makeRaw('victorspredict', 'https://vp/hockey', 'vp-2')],
  };

  const merged = mergeSourceScanResult(prev, next);
  assert.equal(merged.coverage.sectionsScanned, 2);
  assert.equal(merged.coverage.sectionsFailed, 0);
  assert.equal(merged.coverage.scanStatus, 'COMPLETE');
  assert.equal(merged.rawPredictions.length, 2);
});

test('collectValidatedFullScan reports allSourcesFailed when all sites remain unreachable after retries', async () => {
  const res = await collectValidatedFullScan({
    maxRetryRounds: 1,
    retryDelayMs: 0,
    collectors: [
      {
        sourceId: 'everydaywinningtips',
        collect: async () => ({
          coverage: makeCoverage('everydaywinningtips', [], {
            reachable: false,
            scanStatus: 'FAILED',
            sectionsFailed: 1,
          }),
          rawPredictions: [],
        }),
      },
    ],
  });

  assert.equal(res.retryRoundsExecuted, 1);
  assert.equal(res.allSourcesFailed, true);
  assert.equal(res.isValidFullScan, false);
});
