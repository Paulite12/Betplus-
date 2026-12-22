import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  AnalyzedPrediction,
  OddsSnapshotRecord,
  SportyBetVerificationRecord,
  Stage4Ticket,
} from '../../src/types/prediction';
import type { DeduplicatedCandidate } from '../collectors/deduplicator';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import { ACTIVE_POLICY_VERSION } from '../migrations/stage4BetBuilder';
import {
  analyzeCandidates,
  DEFAULT_GEMINI_MODEL,
  getConfiguredGeminiModel,
} from './analyzer';
import {
  buildBlockedSportMarketReadiness,
  buildSourceCalibrationTable,
  invalidateSourceCalibrationCache,
  loadCachedSourceCalibrationTable,
  MIN_SOURCE_CALIBRATION_SAMPLE,
} from './sourceCalibration';
import { buildStage4TicketsForDate, type Stage4DeskDeps } from '../sportybet/deskService';
import type { SettledCalibrationRow } from '../db';
import { before as __s44Before, after as __s44After } from 'node:test';
import { enableSyntheticTierAForTests, resetSyntheticTierAForTests } from '../testing/mockValidatedTierA';
__s44Before(() => enableSyntheticTierAForTests());
__s44After(() => resetSyntheticTierAForTests());


function makeSeededBasketballHistory(count: number, wins: number): SettledCalibrationRow[] {
  const rows: SettledCalibrationRow[] = [];
  for (let i = 0; i < count; i++) {
    rows.push({
      id: `hist_bball_${i}`,
      dateKey: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
      sourceIds: ['everydaywinningtips'],
      sport: 'Basketball',
      competition: 'EuroLeague',
      market: 'Match Winner',
      ourSelection: 'Home Win',
      odds: 1.9,
      status: i < wins ? 'WON' : 'LOST',
      settledAt: '2026-11-30T22:00:00.000Z',
    });
  }
  return rows;
}

function makeNonNbaBasketballCandidate(dateKey: string): DeduplicatedCandidate {
  return {
    candidateKey: 'euroleague_real_vs_fener_home',
    fixtureKey: 'basketball::real madrid::fenerbahce',
    dateKey,
    sport: 'Basketball',
    competition: 'EuroLeague',
    fixture: 'Real Madrid vs Fenerbahce',
    homeTeam: 'Real Madrid',
    awayTeam: 'Fenerbahce',
    startTime: '23:00',
    market: 'Match Winner',
    selection: 'Home Win',
    bestOdds: 1.9,
    sourceIds: ['everydaywinningtips'],
    sourceNames: ['Everyday Winning Tips'],
    sourceAttributions: [
      {
        sourceId: 'everydaywinningtips',
        sourceName: 'Everyday Winning Tips',
        sectionUrl: 'https://www.everydaywinningtips.com.ng/basketball',
        sectionName: 'Basketball',
        originalMarket: 'Match Winner',
        originalSelection: 'Home Win',
        odds: 1.9,
        sourceConfidence: null,
        sourceWinProb: null,
      },
    ],
    mergedContext: {
      criteriaNotes: [],
    },
  };
}

function makeFootballTierAPrediction(dateKey: string): AnalyzedPrediction {
  const nowIso = new Date().toISOString();
  return {
    id: 'pred_fb_tier_a_1',
    dateKey,
    fixtureKey: 'football::arsenal::chelsea',
    sport: 'Football',
    competition: 'England: Premier League',
    fixture: 'Arsenal vs Chelsea',
    homeTeam: 'Arsenal',
    awayTeam: 'Chelsea',
    startTime: '23:30',
    market: 'Match Result (1X2)',
    ourSelection: 'Home Win',
    sourceIds: ['everydaywinningtips'],
    sourceNames: ['Everyday Winning Tips'],
    sourceAttributions: [],
    odds: 1.85,
    impliedProbability: 0.5405,
    estimatedProbability: 0.72,
    expectedValue: 0.332,
    valueClassification: 'GOOD_VALUE',
    confidence: 'STRONG',
    decision: 'PUBLISHED',
    decisionReason: 'Validated Poisson model backing.',
    supportingEvidence: ['Empirical home scoring rate'],
    riskFactors: [],
    analyticalExplanation: 'Arsenal home attack edge.',
    mainRiskWarning: 'Derby variance.',
    status: 'PENDING',
    actualScore: null,
    settledAt: null,
    settlementNotes: null,
    modelVersion: ACTIVE_MODEL_VERSION,
    createdAt: nowIso,
    sourceAgreement: 'AGREE_ALL',
    methodology: 'Dixon-Coles Poisson',
    alternativeMarketsEvaluated: [],
    externalSignalsUsed: ['football-data.org'],
    evidenceLevel: 'L3',
    tier: 'TIER_A',
    pCons: 0.7,
    evCons: 0.295,
    uncertaintyLow: 0.65,
    uncertaintyHigh: 0.75,
    modelEvaluation: {
      sport: 'Football',
      competition: 'England: Premier League',
      fixtureKey: 'football::arsenal::chelsea',
      market: 'Match Result (1X2)',
      selection: 'Home Win',
      modelProbability: 0.72,
      sourcePublishedProbability: null,
      bookmakerImpliedProbability: 0.5405,
      modelVersion: ACTIVE_MODEL_VERSION,
      validationStatus: 'VALIDATED',
      dataQuality: 'COMPLETE',
      dataFreshness: {
        provider: 'football-data.org',
        fetchedAt: nowIso,
        isFresh: true,
      },
      estimatedUncertainty: 0.04,
      settlementSupport: 'SUPPORTED',
      settlementSupportReason: '90-minute regular time result.',
      eligibilityOrRestrictionReason: 'Validated',
    },
  };
}

test('getConfiguredGeminiModel reads GEMINI_MODEL env var and falls back to default', () => {
  const prev = process.env.GEMINI_MODEL;
  try {
    delete process.env.GEMINI_MODEL;
    assert.equal(getConfiguredGeminiModel(), DEFAULT_GEMINI_MODEL);
    process.env.GEMINI_MODEL = 'gemini-2.5-flash';
    assert.equal(getConfiguredGeminiModel(), 'gemini-2.5-flash');
  } finally {
    if (prev === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = prev;
  }
});

test('loadCachedSourceCalibrationTable caches built segment map until invalidated', async () => {
  invalidateSourceCalibrationCache();
  let calls = 0;
  const loader = async () => {
    calls += 1;
    return makeSeededBasketballHistory(25, 22);
  };
  const t1 = await loadCachedSourceCalibrationTable(loader, { nowMs: 1_000 });
  const t2 = await loadCachedSourceCalibrationTable(loader, { nowMs: 2_000 });
  assert.equal(calls, 1, 'second read within TTL must reuse cached calibration table');
  assert.equal(t1, t2);
  invalidateSourceCalibrationCache();
  await loadCachedSourceCalibrationTable(loader, { nowMs: 3_000 });
  assert.equal(calls, 2, 'invalidation must trigger fresh DB read');
});

test('seeded end-to-end integration: non-NBA EuroLeague basketball pick reaches Desk with 25+ settled rows and is blocked below threshold', async () => {
  const dateKey = '2026-12-20';
  const now = new Date('2026-12-20T12:00:00.000Z');
  const candidate = makeNonNbaBasketballCandidate(dateKey);

  // 1. Below threshold (24 settled rows): analyzer must NOT admit source-calibrated Tier B
  const belowTable = buildSourceCalibrationTable(
    makeSeededBasketballHistory(MIN_SOURCE_CALIBRATION_SAMPLE - 1, 22)
  );
  const belowRes = await analyzeCandidates([candidate], dateKey, dateKey, {
    calibrationTable: belowTable,
  });
  const belowPred = belowRes.analyzed[0];
  assert.ok(belowPred, 'analyzed prediction should exist');
  assert.equal(belowPred.tier, 'TIER_C');
  assert.equal(belowPred.calibrationLabel, undefined);

  // 2. Seeded 28 settled rows (25 wins / 3 losses): non-NBA EuroLeague basketball pick reaches Desk
  const seededHistory = makeSeededBasketballHistory(28, 25);
  const seededTable = buildSourceCalibrationTable(seededHistory);
  const aboveRes = await analyzeCandidates([candidate], dateKey, dateKey, {
    calibrationTable: seededTable,
  });
  const abovePred = aboveRes.analyzed[0];
  assert.ok(abovePred, 'analyzed prediction should exist');
  assert.equal(abovePred.sport, 'Basketball');
  assert.equal(abovePred.competition, 'EuroLeague');
  assert.equal(abovePred.tier, 'TIER_B', 'analyzer must promote eligible source-calibrated pick to TIER_B');
  assert.equal(abovePred.evidenceLevel, 'L1');
  assert.equal(abovePred.calibrationLabel, 'source-calibrated');
  assert.equal(abovePred.decision, 'PUBLISHED');
  assert.ok(abovePred.sourceCalibration && abovePred.sourceCalibration.sampleSize === 28);

  // Also test stale prediction stored earlier as TIER_C + SOURCE_ONLY still gets admitted by Desk
  const staleStoredNonNba: AnalyzedPrediction = {
    ...abovePred,
    id: 'pred_bball_euro_stale',
    tier: 'TIER_C',
    decision: 'SOURCE_ONLY',
    confidence: 'SOURCE ONLY',
    calibrationLabel: undefined,
  };
  const fbTierA = makeFootballTierAPrediction(dateKey);

  const verifications: SportyBetVerificationRecord[] = [
    {
      id: 'verif_bball_1',
      dateKey,
      predictionId: staleStoredNonNba.id,
      fixture: staleStoredNonNba.fixture,
      sport: staleStoredNonNba.sport,
      competition: staleStoredNonNba.competition,
      startTime: staleStoredNonNba.startTime,
      market: staleStoredNonNba.market,
      selection: staleStoredNonNba.ourSelection,
      sourceOdds: 1.9,
      sportybetEventId: 'sr:match:euro1',
      sportybetHomeTeam: 'Real Madrid',
      sportybetAwayTeam: 'Fenerbahce',
      sportybetStartTime: '23:00',
      sportybetMarketId: '219',
      sportybetMarketDesc: 'Winner',
      sportybetSpecifier: null,
      sportybetOutcomeId: '4',
      sportybetOutcomeDesc: 'Home',
      sportybetOdds: 1.9,
      oddsDeltaPercent: 0,
      availabilityStatus: 'VERIFIED',
      notes: 'Live verified',
      verifiedAt: now.toISOString(),
    },
    {
      id: 'verif_fb_1',
      dateKey,
      predictionId: fbTierA.id,
      fixture: fbTierA.fixture,
      sport: fbTierA.sport,
      competition: fbTierA.competition,
      startTime: fbTierA.startTime,
      market: fbTierA.market,
      selection: fbTierA.ourSelection,
      sourceOdds: 1.85,
      sportybetEventId: 'sr:match:fb1',
      sportybetHomeTeam: 'Arsenal',
      sportybetAwayTeam: 'Chelsea',
      sportybetStartTime: '23:30',
      sportybetMarketId: '1',
      sportybetMarketDesc: '1X2',
      sportybetSpecifier: null,
      sportybetOutcomeId: '1',
      sportybetOutcomeDesc: 'Home',
      sportybetOdds: 1.85,
      oddsDeltaPercent: 0,
      availabilityStatus: 'VERIFIED',
      notes: 'Live verified',
      verifiedAt: now.toISOString(),
    },
  ];

  const snapshots = new Map<string, OddsSnapshotRecord>([
    [
      staleStoredNonNba.id,
      {
        id: 'snap_bball_1',
        dateKey,
        predictionId: staleStoredNonNba.id,
        sourceOdds: 1.9,
        sportybetEventId: 'sr:match:euro1',
        sportybetMarketId: '219',
        sportybetSpecifier: '',
        sportybetOutcomeId: '4',
        sportybetMarketDesc: 'Winner',
        sportybetOutcomeDesc: 'Home',
        sportybetOdds: 1.9,
        availabilityStatus: 'VERIFIED',
        fetchedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
      },
    ],
    [
      fbTierA.id,
      {
        id: 'snap_fb_1',
        dateKey,
        predictionId: fbTierA.id,
        sourceOdds: 1.85,
        sportybetEventId: 'sr:match:fb1',
        sportybetMarketId: '1',
        sportybetSpecifier: '',
        sportybetOutcomeId: '1',
        sportybetMarketDesc: '1X2',
        sportybetOutcomeDesc: 'Home',
        sportybetOdds: 1.85,
        availabilityStatus: 'VERIFIED',
        fetchedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
      },
    ],
  ]);

  let savedTickets: Stage4Ticket[] = [];
  const fakeDeps: Partial<Stage4DeskDeps> = {
    getAnalyzedPredictionsByDate: async () => [fbTierA, staleStoredNonNba],
    getSportyBetVerificationsByDate: async () => verifications,
    getLatestOddsSnapshotsByDate: async () => snapshots,
    getBoundSelectionApprovalsByDate: async () => new Map(),
    getSportyBetApprovalsByDate: async () => new Map(),
    getNextStage4TicketVersionMap: async () => new Map(),
    getSportyBetMaxSelectionsCap: async () => 12,
    getSettledPredictionsForCalibration: async () => seededHistory,
    saveCandidateEvaluations: async () => {},
    saveStage4TicketsVersioned: async (tickets) => {
      savedTickets = tickets;
    },
    now: () => now,
  };

  invalidateSourceCalibrationCache();
  const deskRes = await buildStage4TicketsForDate(
    { dateKey, requireUserApproval: false, refreshFromSportyBet: false },
    fakeDeps
  );

  assert.equal(deskRes.ok, true);
  assert.equal(
    deskRes.retainedCount,
    2,
    `both Football Tier A and non-NBA EuroLeague Tier B must be retained; got ${JSON.stringify(
      deskRes.candidateEvaluations.map((e) => ({ id: e.predictionId, disp: e.disposition, codes: e.reasonCodes, expl: e.explanation }))
    )}`
  );
  assert.ok(
    deskRes.rankedSingles.some((s) => s.predictionId === staleStoredNonNba.id && s.tier === 'TIER_B'),
    'non-NBA EuroLeague basketball pick must appear in rankedSingles as TIER_B'
  );

  // Excluded from LOW_RISK
  const lowRiskTickets = savedTickets.filter((t) => t.riskProfile === 'LOW_RISK');
  for (const t of lowRiskTickets) {
    assert.equal(
      t.legs.some((l) => l.predictionId === staleStoredNonNba.id),
      false,
      'source-calibrated Tier B must be excluded from LOW_RISK'
    );
  }

  // Reaches MODERATE_RISK or CALCULATED_RISK ticket
  const modOrCalcWithBball = savedTickets.filter(
    (t) =>
      (t.riskProfile === 'MODERATE_RISK' || t.riskProfile === 'CALCULATED_RISK') &&
      t.legs.some((l) => l.predictionId === staleStoredNonNba.id)
  );
  assert.ok(
    modOrCalcWithBball.length > 0,
    'non-NBA EuroLeague basketball pick must reach a MODERATE_RISK or CALCULATED_RISK Desk ticket'
  );
});

test('buildBlockedSportMarketReadiness reports exact settled/25 progress and missing pieces', () => {
  const table = buildSourceCalibrationTable(makeSeededBasketballHistory(12, 8));
  const readiness = buildBlockedSportMarketReadiness({
    predictions: [
      {
        sport: 'Basketball',
        competition: 'EuroLeague',
        market: 'Match Winner',
        ourSelection: 'Home Win',
        decision: 'SOURCE_ONLY',
        tier: 'TIER_C',
      },
      {
        sport: 'Tennis',
        competition: 'ATP Challenger',
        market: 'Match Winner',
        ourSelection: 'Player 1',
        decision: 'SOURCE_ONLY',
        tier: 'TIER_C',
      },
    ],
    calibrationTable: table,
  });

  const bball = readiness.find((r) => r.sport === 'Basketball');
  assert.ok(bball);
  assert.equal(bball.progressLabel, '12/25');
  assert.equal(bball.wins, 8);
  assert.equal(bball.losses, 4);
  assert.ok(bball.missingPieces.includes('settled history (12/25)'));

  const tennis = readiness.find((r) => r.sport === 'Tennis');
  assert.ok(tennis);
  assert.equal(tennis.progressLabel, '0/25');
  assert.equal(tennis.settlementProviderAvailable, false);
  assert.ok(tennis.missingPieces.includes('settlement provider'));
});
