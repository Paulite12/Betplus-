import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AnalyzedPrediction,
  DailyReport,
  RawPrediction,
} from '../../src/types/prediction';
import {
  canonicalFixtureKey,
  canonicalSelectionKey,
} from '../logic/marketMath';
import type { CandidateDiagnosticMeta } from './analyzer';
import {
  buildScanDiagnostics,
  DIAGNOSTIC_STAGES,
  serializeDiagnosticsToCsv,
} from './scanDiagnostics';
import { before as __s44Before, after as __s44After } from 'node:test';
import { enableSyntheticTierAForTests, resetSyntheticTierAForTests } from '../testing/mockValidatedTierA';
__s44Before(() => enableSyntheticTierAForTests());
__s44After(() => resetSyntheticTierAForTests());


function makeRaw(overrides: Partial<RawPrediction> & { id: string }): RawPrediction {
  return {
    dateKey: '2026-12-13',
    sourceId: 'bet360prediction',
    sourceName: 'Bet360 Prediction',
    sectionUrl: 'https://bet360prediction.com/banker/',
    sectionName: 'Banker',
    sport: 'Football',
    competition: 'Premier League',
    fixture: 'Arsenal vs Chelsea',
    homeTeam: 'Arsenal',
    awayTeam: 'Chelsea',
    startTime: '17:00',
    market: 'Match Winner',
    selection: 'Home',
    odds: 1.85,
    sourceConfidence: null,
    sourceWinProb: null,
    extraContext: {},
    collectedAt: '2026-12-13T07:00:00.000Z',
    isDuplicate: false,
    duplicateOfId: null,
    ...overrides,
  };
}

function makeAnalyzed(
  overrides: Partial<AnalyzedPrediction> & { id: string; fixtureKey: string }
): AnalyzedPrediction {
  return {
    dateKey: '2026-12-13',
    sport: 'Football',
    competition: 'Premier League',
    fixture: 'Arsenal vs Chelsea',
    homeTeam: 'Arsenal',
    awayTeam: 'Chelsea',
    startTime: '17:00',
    market: 'Match Winner',
    ourSelection: 'Home',
    sourceIds: ['bet360prediction'],
    sourceNames: ['Bet360 Prediction'],
    sourceAttributions: [],
    odds: 1.85,
    impliedProbability: 0.54,
    estimatedProbability: 0.68,
    expectedValue: 0.258,
    valueClassification: 'HIGH_PROBABILITY',
    confidence: 'STRONG',
    decision: 'PUBLISHED',
    decisionReason: 'Strong Poisson and form edge backed by empirical stats.',
    supportingEvidence: ['Dixon-Coles Poisson advantage', 'Team Elo differential +120'],
    riskFactors: [],
    analyticalExplanation: 'Independent statistical model supports Home win.',
    mainRiskWarning: '',
    status: 'PENDING',
    actualScore: null,
    settledAt: null,
    settlementNotes: null,
    modelVersion: 'v2.4.0-durable-multi-sport',
    createdAt: '2026-12-13T07:05:00.000Z',
    ...overrides,
  };
}

function makeReport(overrides: Partial<DailyReport> = {}): DailyReport {
  return {
    dateKey: '2026-12-13',
    displayDate: 'Sunday, December 13, 2026',
    publishedAt: '2026-12-13T07:10:00.000Z',
    status: 'PARTIAL',
    modelVersion: 'v2.4.0-durable-multi-sport',
    totalWebsitesScanned: 2,
    totalSectionsDiscovered: 10,
    totalSectionsScanned: 8,
    totalRawCollected: 0,
    totalUniqueFixtures: 0,
    totalPublished: 0,
    totalRisky: 0,
    totalRejected: 0,
    totalSourceOnly: 0,
    sportsCovered: ['Football', 'Basketball'],
    coverageReports: [
      {
        sourceId: 'bet360prediction',
        sourceName: 'Bet360 Prediction',
        baseUrl: 'https://bet360prediction.com/',
        reachable: true,
        robotsAllowed: true,
        scanStatus: 'COMPLETE',
        coveragePercent: 100,
        sectionsDiscovered: 5,
        sectionsAccessed: 5,
        sectionsScanned: 5,
        sectionsFailed: 0,
        sectionsRestricted: 0,
        sectionsUnscanned: 0,
        rawPredictionsCollected: 0,
        uniqueFixturesCollected: 0,
        marketsCollected: 0,
        duplicateEntries: 0,
        staleOrInvalidEntries: 4,
        layoutFingerprint: 'fp1',
        layoutChanged: false,
        sections: [],
      },
      {
        sourceId: 'bet360prediction',
        sourceName: 'Bet360 Prediction',
        baseUrl: 'https://bet360prediction.com/',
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
        errorMessage: 'HTTP 403 Forbidden',
        sections: [],
      },
    ],
    ...overrides,
  };
}

function assertReconcilesStrictly(diag: ReturnType<typeof buildScanDiagnostics>) {
  assert.equal(diag.stages.length, 10);
  assert.equal(diag.reconciliation.isReconciled, true);
  assert.equal(diag.stages[0].enteredCount, diag.reconciliation.totalRecordsTraced);
  for (let i = 0; i < 9; i++) {
    assert.equal(
      diag.stages[i].passedCount,
      diag.stages[i + 1].enteredCount,
      `Stage ${i + 1} passedCount must equal Stage ${i + 2} enteredCount`
    );
  }
  for (const s of diag.stages) {
    assert.equal(s.enteredCount - s.droppedCount, s.passedCount);
  }
  const sumDropped = diag.stages.reduce((acc, s) => acc + s.droppedCount, 0);
  assert.equal(diag.stages[9].passedCount + sumDropped, diag.reconciliation.totalRecordsTraced);
  assert.equal(
    diag.reconciliation.totalDeskEligible + diag.reconciliation.totalExcludedOrMerged,
    diag.reconciliation.totalRecordsTraced
  );
  const sumCategories = Object.values(diag.categoryTotals).reduce((a, b) => a + b, 0);
  assert.equal(sumCategories, diag.reconciliation.totalExcludedOrMerged);
  const sumPrimaryReasonDrops = diag.byRejectionReason.reduce(
    (acc, r) => acc + r.primaryDropCount,
    0
  );
  assert.equal(sumPrimaryReasonDrops, diag.reconciliation.totalExcludedOrMerged);
}

test('buildScanDiagnostics reconciles all 10 stages strictly across mixed outcomes and duplicates', () => {
  const rawList: RawPrediction[] = [
    // 1. Canonical Desk Eligible (STRONG, Football)
    makeRaw({
      id: 'r1',
      fixture: 'Arsenal vs Chelsea',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      market: 'Match Winner',
      selection: 'Home',
      odds: 1.85,
    }),
    // 2. Multi-source duplicate of #1 (must merge at Stage 4 as DUPLICATE_MERGED, NOT inflate Desk Eligible!)
    makeRaw({
      id: 'r2',
      sourceId: 'everydaywinningtips',
      sourceName: 'Everyday Winning Tips',
      fixture: 'Arsenal vs Chelsea',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      market: 'Match Winner',
      selection: 'Home',
      odds: 1.82,
      isDuplicate: true,
      duplicateOfId: 'r1',
    }),
    // 3. Stage 2 drop: Unknown sport + missing odds
    makeRaw({
      id: 'r3',
      sport: 'Unknown',
      competition: 'Mystery League',
      sectionName: 'Specials',
      fixture: 'Alpha vs Beta',
      homeTeam: 'Alpha',
      awayTeam: 'Beta',
      market: 'Match Winner',
      selection: 'Home',
      odds: null,
    }),
    // 4. Stage 3 drop: Wrong date / already started
    makeRaw({
      id: 'r4',
      dateKey: '2026-12-12',
      fixture: 'Leeds vs Hull',
      homeTeam: 'Leeds',
      awayTeam: 'Hull',
      market: 'Over 2.5 Goals',
      selection: 'Over 2.5',
      odds: 1.9,
    }),
    // 5. Stage 5 drop: Unsupported Football market (Correct Score)
    makeRaw({
      id: 'r5',
      fixture: 'Liverpool vs Everton',
      homeTeam: 'Liverpool',
      awayTeam: 'Everton',
      market: 'Correct Score',
      selection: '2-0',
      odds: 6.5,
    }),
    // 6. Stage 5 drop: Non-NBA Basketball league
    makeRaw({
      id: 'r6',
      sport: 'Basketball',
      competition: 'EuroLeague',
      fixture: 'Real Madrid vs Barcelona',
      homeTeam: 'Real Madrid',
      awayTeam: 'Barcelona',
      market: 'Match Winner',
      selection: 'Home',
      odds: 1.7,
    }),
    // 7. Stage 7 drop: Missing empirical team stats
    makeRaw({
      id: 'r7',
      fixture: 'Volos vs Atromitos',
      homeTeam: 'Volos',
      awayTeam: 'Atromitos',
      competition: 'Greece Super League',
      market: 'Over 1.5 Goals',
      selection: 'Over 1.5',
      odds: 1.45,
    }),
    // 8. Stage 8 drop: Genuine REJECTED (multiple reasons: LOW_MODEL_PROBABILITY + SEVERE_NEGATIVE_EV)
    makeRaw({
      id: 'r8',
      fixture: 'Burnley vs Brighton',
      homeTeam: 'Burnley',
      awayTeam: 'Brighton',
      market: 'Match Winner',
      selection: 'Home',
      odds: 1.8,
    }),
    // 9. Stage 9 drop: Genuine HIGH RISK (RISKY) with conflict + sub-50% prob + no odds
    makeRaw({
      id: 'r9',
      fixture: 'Roma vs Lazio',
      homeTeam: 'Roma',
      awayTeam: 'Lazio',
      market: 'Both Teams to Score',
      selection: 'Yes',
      odds: null,
    }),
    // 10. Stage 10 drop: Analyzed record missing despite passing prior stages & having stats meta
    makeRaw({
      id: 'r10',
      fixture: 'Sevilla vs Betis',
      homeTeam: 'Sevilla',
      awayTeam: 'Betis',
      market: 'Match Winner',
      selection: 'Home',
      odds: 2.1,
    }),
  ];

  const fKeyBurnley = canonicalFixtureKey('2026-12-13', 'Football', 'Burnley', 'Brighton');
  const candBurnley = `${fKeyBurnley}::${canonicalSelectionKey('Match Winner', 'Home', 'Burnley', 'Brighton')}`;
  const fKeyRoma = canonicalFixtureKey('2026-12-13', 'Football', 'Roma', 'Lazio');
  const candRoma = `${fKeyRoma}::${canonicalSelectionKey('Both Teams to Score', 'Yes', 'Roma', 'Lazio')}`;
  const fKeySevilla = canonicalFixtureKey('2026-12-13', 'Football', 'Sevilla', 'Betis');
  const candSevilla = `${fKeySevilla}::${canonicalSelectionKey('Match Winner', 'Home', 'Sevilla', 'Betis')}`;

  const analyzedList: AnalyzedPrediction[] = [
    makeAnalyzed({
      id: 'a1',
      fixtureKey: canonicalFixtureKey('2026-12-13', 'Football', 'Arsenal', 'Chelsea'),
      fixture: 'Arsenal vs Chelsea',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      market: 'Match Winner',
      ourSelection: 'Home',
      decision: 'PUBLISHED',
      confidence: 'STRONG',
      estimatedProbability: 0.68,
      expectedValue: 0.258,
    }),
    makeAnalyzed({
      id: 'a3',
      fixtureKey: canonicalFixtureKey('2026-12-13', 'Unknown', 'Alpha', 'Beta'),
      sport: 'Unknown',
      competition: 'Mystery League',
      fixture: 'Alpha vs Beta',
      homeTeam: 'Alpha',
      awayTeam: 'Beta',
      market: 'Match Winner',
      ourSelection: 'Home',
      odds: null,
      impliedProbability: null,
      decision: 'SOURCE_ONLY',
      confidence: 'SOURCE ONLY',
      estimatedProbability: 0.45,
      expectedValue: null,
    }),
    makeAnalyzed({
      id: 'a5',
      fixtureKey: canonicalFixtureKey('2026-12-13', 'Football', 'Liverpool', 'Everton'),
      fixture: 'Liverpool vs Everton',
      homeTeam: 'Liverpool',
      awayTeam: 'Everton',
      market: 'Correct Score',
      ourSelection: '2-0',
      odds: 6.5,
      impliedProbability: 0.15,
      decision: 'SOURCE_ONLY',
      confidence: 'SOURCE ONLY',
      estimatedProbability: 0.14,
      expectedValue: -0.09,
    }),
    makeAnalyzed({
      id: 'a6',
      fixtureKey: canonicalFixtureKey('2026-12-13', 'Basketball', 'Real Madrid', 'Barcelona'),
      sport: 'Basketball',
      competition: 'EuroLeague',
      fixture: 'Real Madrid vs Barcelona',
      homeTeam: 'Real Madrid',
      awayTeam: 'Barcelona',
      market: 'Match Winner',
      ourSelection: 'Home',
      decision: 'SOURCE_ONLY',
      confidence: 'SOURCE ONLY',
      estimatedProbability: 0.56,
      expectedValue: -0.04,
    }),
    makeAnalyzed({
      id: 'a7',
      fixtureKey: canonicalFixtureKey('2026-12-13', 'Football', 'Volos', 'Atromitos'),
      competition: 'Greece Super League',
      fixture: 'Volos vs Atromitos',
      homeTeam: 'Volos',
      awayTeam: 'Atromitos',
      market: 'Over 1.5 Goals',
      ourSelection: 'Over 1.5',
      decision: 'SOURCE_ONLY',
      confidence: 'SOURCE ONLY',
      estimatedProbability: 0.62,
      expectedValue: -0.1,
      riskFactors: ['No match-specific team statistics found for Volos or Atromitos.'],
      supportingEvidence: ['Generic league-prior poisson output was not used as verified prediction.'],
    }),
    makeAnalyzed({
      id: 'a8',
      fixtureKey: fKeyBurnley,
      fixture: 'Burnley vs Brighton',
      homeTeam: 'Burnley',
      awayTeam: 'Brighton',
      market: 'Match Winner',
      ourSelection: 'Home',
      odds: 1.8,
      impliedProbability: 0.556,
      estimatedProbability: 0.38,
      expectedValue: -0.316,
      decision: 'REJECTED',
      confidence: 'REJECTED',
      decisionReason: 'Rejected: 38.0% probability and -31.6% EV.',
      supportingEvidence: ['Dixon-Coles Poisson model evaluated both sides'],
    }),
    makeAnalyzed({
      id: 'a9',
      fixtureKey: fKeyRoma,
      fixture: 'Roma vs Lazio',
      homeTeam: 'Roma',
      awayTeam: 'Lazio',
      market: 'Both Teams to Score',
      ourSelection: 'Yes',
      odds: null,
      impliedProbability: null,
      estimatedProbability: 0.49,
      expectedValue: null,
      decision: 'RISKY',
      confidence: 'HIGH RISK',
      decisionReason: 'High risk: analytical conflict and sub-50% probability.',
      mainRiskWarning: 'Derby variance and conflicting attack/defense splits.',
      supportingEvidence: ['Dixon-Coles Poisson simulation'],
    }),
  ];

  const diagMeta = new Map<string, CandidateDiagnosticMeta>([
    [
      candBurnley,
      {
        candidateKey: candBurnley,
        alreadySettledOnSite: false,
        alreadyStarted: false,
        hasMarketModelCoverage: true,
        hasCompleteStatisticalData: true,
        hasEmpiricalTeamStats: true,
        evidenceStrength: 0.7,
        marketImpliedFair: 0.556,
        marketConflictDetected: false,
        aiConflict: false,
        aiUnresolvedRisk: false,
        aiForceReject: false,
      },
    ],
    [
      candRoma,
      {
        candidateKey: candRoma,
        alreadySettledOnSite: false,
        alreadyStarted: false,
        hasMarketModelCoverage: true,
        hasCompleteStatisticalData: true,
        hasEmpiricalTeamStats: true,
        evidenceStrength: 0.65,
        marketImpliedFair: null,
        marketConflictDetected: true,
        aiConflict: false,
        aiUnresolvedRisk: true,
        aiForceReject: false,
      },
    ],
    [
      candSevilla,
      {
        candidateKey: candSevilla,
        alreadySettledOnSite: false,
        alreadyStarted: false,
        hasMarketModelCoverage: true,
        hasCompleteStatisticalData: true,
        hasEmpiricalTeamStats: true,
        evidenceStrength: 0.68,
        marketImpliedFair: 0.46,
        marketConflictDetected: false,
        aiConflict: false,
        aiUnresolvedRisk: false,
        aiForceReject: false,
      },
    ],
  ]);

  const diag = buildScanDiagnostics({
    report: makeReport({ totalRawCollected: 11, totalUniqueFixtures: 9, totalPublished: 1 }),
    rawPredictions: rawList,
    analyzedPredictions: analyzedList,
    diagnosticMeta: diagMeta,
    externalStats: {
      oddsApiMatched: 4,
      footballDataMatched: 3,
      apiSportsMatched: 0,
      espnMatched: 2,
      providerWarnings: ['API-Sports rate limit reached'],
    },
    reconstructedFromStoredData: false,
  });

  assert.equal(DIAGNOSTIC_STAGES.length, 10);
  assertReconcilesStrictly(diag);
  assert.equal(diag.reconciliation.reportedTotalRawCollected, 11);
  assert.equal(diag.reconciliation.storageRowDiscrepancy, 1);
  assert.equal(diag.reconciliation.totalRecordsTraced, 11);
  // Only r1 passes Stage 10; r2 was consolidated at Stage 4 as DUPLICATE
  assert.equal(diag.reconciliation.totalDeskEligible, 1);
  assert.equal(diag.reconciliation.totalExcludedOrMerged, 10);
  assert.equal(diag.stages[0].droppedCount, 1); // DB discrepancy at Stage 1
  assert.equal(diag.stages[1].droppedCount, 1); // r3 Unknown sport
  assert.equal(diag.stages[2].droppedCount, 1); // r4 wrong date
  assert.equal(diag.stages[3].droppedCount, 1); // r2 duplicate merged
  assert.equal(diag.stages[4].droppedCount, 2); // r5 Correct Score + r6 EuroLeague
  assert.equal(diag.stages[6].droppedCount, 1); // r7 missing stats
  assert.equal(diag.stages[7].droppedCount, 1); // r8 REJECTED
  assert.equal(diag.stages[8].droppedCount, 1); // r9 RISKY
  assert.equal(diag.stages[9].droppedCount, 1); // r10 missing analysis row

  // Multi-reason verification: r8 had BOTH LOW_MODEL_PROBABILITY and SEVERE_NEGATIVE_EV
  const r8Trace = diag.records?.find((r) => r.rawId === 'r8');
  assert.ok(r8Trace);
  assert.ok(r8Trace.rejectionReasons.some((x) => x.code === 'LOW_MODEL_PROBABILITY'));
  assert.ok(r8Trace.rejectionReasons.some((x) => x.code === 'SEVERE_NEGATIVE_EV'));

  // r9 had SUB_50_PROBABILITY_HIGH_RISK + UNRESOLVED_MARKET_OR_RISK_CONFLICT + NO_QUOTED_ODDS_AVAILABLE
  const r9Trace = diag.records?.find((r) => r.rawId === 'r9');
  assert.ok(r9Trace);
  assert.equal(r9Trace.firstFailedStage, 9);
  assert.ok(r9Trace.rejectionReasons.some((x) => x.code === 'SUB_50_PROBABILITY_HIGH_RISK'));
  assert.ok(
    r9Trace.rejectionReasons.some((x) => x.code === 'UNRESOLVED_MARKET_OR_RISK_CONFLICT')
  );
  assert.ok(r9Trace.rejectionReasons.some((x) => x.code === 'NO_QUOTED_ODDS_AVAILABLE'));

  // Breakdown sums match traced totals
  const sourceSum = diag.bySource.reduce((acc, row) => acc + row.totalCollected, 0);
  const sportSum = diag.bySport.reduce((acc, row) => acc + row.totalCollected, 0);
  const marketSum = diag.byMarket.reduce((acc, row) => acc + row.totalCollected, 0);
  assert.equal(sourceSum, 11);
  assert.equal(sportSum, 11);
  assert.equal(marketSum, 11);
  assert.ok(diag.systemIssues.some((i) => i.scope === 'SOURCE'));
  assert.ok(diag.systemIssues.some((i) => i.scope === 'PROVIDER'));
  assert.ok(diag.systemIssues.some((i) => i.scope === 'STORAGE'));
});

test('buildScanDiagnostics reconstructs cleanly from stored records when zero Desk Eligible picks exist', () => {
  const rawList: RawPrediction[] = [
    makeRaw({
      id: 'z1',
      fixture: 'Team A vs Team B',
      homeTeam: 'Team A',
      awayTeam: 'Team B',
      market: '/daily-tips/',
      odds: null,
    }),
    makeRaw({
      id: 'z2',
      fixture: 'Team C vs Team D',
      homeTeam: 'Team C',
      awayTeam: 'Team D',
      market: 'Over 2.5 Goals',
      selection: 'Over 2.5',
      odds: 1.75,
    }),
  ];

  const analyzedList: AnalyzedPrediction[] = [
    makeAnalyzed({
      id: 'za2',
      fixtureKey: canonicalFixtureKey('2026-12-13', 'Football', 'Team C', 'Team D'),
      fixture: 'Team C vs Team D',
      homeTeam: 'Team C',
      awayTeam: 'Team D',
      market: 'Over 2.5 Goals',
      ourSelection: 'Over 2.5',
      odds: 1.75,
      impliedProbability: 0.571,
      estimatedProbability: 0.53,
      expectedValue: -0.072,
      decision: 'RISKY',
      confidence: 'HIGH RISK',
      decisionReason: 'Negative EV (-7.2%) below Desk threshold despite 66% empirical evidence.',
      supportingEvidence: ['Dixon-Coles Poisson total expectation 2.58'],
      riskFactors: [],
    }),
  ];

  const diag = buildScanDiagnostics({
    report: makeReport({ totalRawCollected: 2, totalUniqueFixtures: 2, totalPublished: 0, totalRisky: 1 }),
    rawPredictions: rawList,
    analyzedPredictions: analyzedList,
  });

  assert.equal(diag.reconstructedFromStoredData, true);
  assert.equal(diag.reconciliation.totalDeskEligible, 0);
  assertReconcilesStrictly(diag);
  assert.ok(
    diag.reconciliation.notes.some((n) => n.includes('Zero Desk Eligible picks'))
  );
  // Check z1 caught UNNORMALIZED_MARKET_PATH at Stage 2
  const z1Trace = diag.records?.find((r) => r.rawId === 'z1');
  assert.equal(z1Trace?.firstFailedStage, 2);
  assert.equal(z1Trace?.primaryCategory, 'SYSTEM_ERROR');
  // Check z2 reconstructed HIGH RISK Stage 9 drop with NEGATIVE_VALUE_HIGH_RISK
  const z2Trace = diag.records?.find((r) => r.rawId === 'z2');
  assert.equal(z2Trace?.firstFailedStage, 9);
  assert.equal(z2Trace?.primaryCategory, 'GENUINE_REJECTION');
});

test('serializeDiagnosticsToCsv escapes commas, quotes, and emits complete rows', () => {
  const fKey = canonicalFixtureKey('2026-12-13', 'Football', 'Real Madrid', 'Barcelona');
  const candKey = `${fKey}::${canonicalSelectionKey('Match Winner', 'Home', 'Real Madrid', 'Barcelona')}`;

  const rawList: RawPrediction[] = [
    makeRaw({
      id: 'csv1',
      competition: 'Spain, "LaLiga"',
      fixture: 'Real Madrid vs Barcelona',
      homeTeam: 'Real Madrid',
      awayTeam: 'Barcelona',
      market: 'Match Winner',
      selection: 'Home',
      odds: 2.05,
    }),
  ];
  const analyzedList: AnalyzedPrediction[] = [
    makeAnalyzed({
      id: 'acsv1',
      fixtureKey: fKey,
      competition: 'Spain, "LaLiga"',
      fixture: 'Real Madrid vs Barcelona',
      homeTeam: 'Real Madrid',
      awayTeam: 'Barcelona',
      decision: 'REJECTED',
      confidence: 'REJECTED',
      estimatedProbability: 0.41,
      expectedValue: -0.159,
      decisionReason: 'Probability "too low", negative EV',
      supportingEvidence: ['Dixon-Coles Poisson differential'],
    }),
  ];

  const diag = buildScanDiagnostics({
    report: makeReport({ totalRawCollected: 1, totalRejected: 1 }),
    rawPredictions: rawList,
    analyzedPredictions: analyzedList,
    diagnosticMeta: new Map([
      [
        candKey,
        {
          candidateKey: candKey,
          alreadySettledOnSite: false,
          alreadyStarted: false,
          hasMarketModelCoverage: true,
          hasCompleteStatisticalData: true,
          hasEmpiricalTeamStats: true,
          evidenceStrength: 0.72,
          marketImpliedFair: 0.487,
          marketConflictDetected: false,
          aiConflict: false,
          aiUnresolvedRisk: false,
          aiForceReject: false,
        },
      ],
    ]),
  });

  const csv = serializeDiagnosticsToCsv(diag);
  const lines = csv.split('\n');
  assert.equal(lines.length, 2); // 1 header + 1 record
  assert.ok(lines[0].startsWith('raw_id,date_key,source,section,sport'));
  assert.ok(lines[1].includes('"Spain, ""LaLiga"""'));
  assert.ok(lines[1].includes('[S8:GENUINE_REJECTION] LOW_MODEL_PROBABILITY'));
});

test('buildScanDiagnostics classifies unmodelled selection variant on supported market as Stage 5 UNSUPPORTED_MARKET', () => {
  const fKey = canonicalFixtureKey('2026-12-13', 'Football', 'Lyon', 'Marseille');
  const rawList: RawPrediction[] = [
    makeRaw({
      id: 'dc1',
      fixture: 'Lyon vs Marseille',
      homeTeam: 'Lyon',
      awayTeam: 'Marseille',
      competition: 'France: Ligue 1',
      market: 'Double Chance',
      selection: 'Lyon or Marseille',
      odds: 1.32,
    }),
  ];
  const analyzedList: AnalyzedPrediction[] = [
    makeAnalyzed({
      id: 'adc1',
      fixtureKey: fKey,
      fixture: 'Lyon vs Marseille',
      homeTeam: 'Lyon',
      awayTeam: 'Marseille',
      competition: 'France: Ligue 1',
      market: 'Double Chance',
      ourSelection: 'Lyon or Marseille',
      odds: 1.32,
      impliedProbability: 0.758,
      estimatedProbability: 0.5,
      expectedValue: -0.34,
      confidence: 'SOURCE ONLY',
      decision: 'SOURCE_ONLY',
      decisionReason:
        'SOURCE-ONLY (Not Model-Qualified): Football / Double Chance lacks a validated quantitative probability model on BetPulse.',
      supportingEvidence: ['Team Elo differential +40'],
      riskFactors: [],
    }),
  ];

  const diag = buildScanDiagnostics({
    report: makeReport({ totalRawCollected: 1, totalSourceOnly: 1 }),
    rawPredictions: rawList,
    analyzedPredictions: analyzedList,
  });

  assertReconcilesStrictly(diag);
  const tr = diag.records?.[0];
  assert.equal(tr?.firstFailedStage, 5);
  assert.equal(tr?.primaryCategory, 'UNSUPPORTED_MARKET');
  assert.equal(tr?.rejectionReasons[0]?.code, 'UNSUPPORTED_SELECTION_VARIANT');
});
