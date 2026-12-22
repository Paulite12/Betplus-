import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeMarketBasedEstimate,
  evaluateWalkForwardBlend,
  fitOptimalBlendWeight,
  resolveBlendedProbability,
  setRuntimeMarketBlendRows,
} from './marketBlend';
import { determineStatusFromMetrics } from './backtestHarness';
import {
  evaluateValidationRecord,
  setRuntimeValidationEvidence,
} from './validationRegistry';
import {
  evaluateSupportedLaneEligibility,
  getSupportedLaneConfig,
  MARKET_BASED_LABEL,
  SUPPORTED_LEG_LABEL,
} from './supportedLane';
import { evaluateEligibility } from './eligibilityService';
import { computeMeasuredLiftReport } from './measuredLift';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import type { AnalyzedPrediction, OddsSnapshotRecord } from '../../src/types/prediction';

function makePred(overrides: Partial<AnalyzedPrediction> = {}): AnalyzedPrediction {
  return {
    id: 'p_s44_1',
    dateKey: '2099-05-01',
    sport: 'Football',
    competition: 'Premier League',
    homeTeam: 'Arsenal',
    awayTeam: 'Chelsea',
    fixture: 'Arsenal vs Chelsea',
    startTime: '18:00',
    market: 'Match Result (1X2)',
    ourSelection: 'Arsenal Win (1)',
    odds: 1.30,
    estimatedProbability: 0.78,
    pCons: 0.74,
    confidence: 'STRONG',
    decision: 'SOURCE_ONLY',
    tier: 'TIER_C',
    status: 'PENDING',
    sourceIds: ['everydaywinningtips'],
    sourceAgreement: 'SINGLE_SOURCE',
    methodology: 'Empirical Poisson',
    decisionReason: 'Missing stats fallback test',
    riskFactors: [],
    modelVersion: ACTIVE_MODEL_VERSION,
    modelEvaluation: {
      dataQuality: 'MISSING',
      modelProbability: null,
      bookmakerImpliedProbability: null,
      dataFreshness: { isFresh: true, ageHours: 1, maxAgeHours: 24, lastUpdatedIso: '2099-05-01T10:00:00Z' },
      eligibilityOrRestrictionReason: 'Missing historical stats',
    },
    ...overrides,
  } as unknown as AnalyzedPrediction;
}

test('fitOptimalBlendWeight and evaluateWalkForwardBlend recover signal and fall back to w=0 when model loses to market', () => {
  // Case 1: Model is noisier than market -> w falls back to 0 (useBlend=false)
  const noisyPairs = Array.from({ length: 400 }, (_, i) => {
    const pMarket = 0.5 + (i % 5 - 2) * 0.08;
    const outcome: 0 | 1 = i % 2 === 0 ? 1 : 0;
    const pModel = outcome === 1 ? Math.max(0.1, pMarket - 0.25) : Math.min(0.9, pMarket + 0.25);
    return { dateIso: `2025-01-${String((i % 28) + 1).padStart(2, '0')}`, pModel, pMarket, outcome };
  });
  const noisyRes = evaluateWalkForwardBlend({
    sport: 'Football',
    competitionGroup: 'Test',
    marketFamily: 'Match Result (1X2)',
    datasetSource: 'synthetic-test',
    pairs: noisyPairs,
    burnInSize: 100,
  });
  assert.equal(noisyRes.useBlend, false);
  assert.equal(noisyRes.activeWeight, 0);

  // Case 2: Model carries genuine orthogonal signal -> positive weight w > 0, positive skill
  const signalPairs = Array.from({ length: 400 }, (_, i) => {
    const outcome: 0 | 1 = i % 3 === 0 ? 1 : 0;
    const pMarket = 0.35;
    const pModel = outcome === 1 ? 0.65 : 0.2;
    return { dateIso: `2025-02-${String((i % 28) + 1).padStart(2, '0')}`, pModel, pMarket, outcome };
  });
  assert.ok(fitOptimalBlendWeight(signalPairs) > 0.5);
  const sigRes = evaluateWalkForwardBlend({
    sport: 'Football',
    competitionGroup: 'Test',
    marketFamily: 'Total Goals O/U',
    datasetSource: 'synthetic-test',
    pairs: signalPairs,
    burnInSize: 100,
  });
  assert.equal(sigRes.useBlend, true);
  assert.ok(sigRes.activeWeight > 0);
  assert.ok((sigRes.skillBlendVsMarket ?? -1) > 0);
});

test('Stage 4.4 Tier A stops base-rate-only validation and requires non-negative skill vs de-vigged baseline', () => {
  // Missing de-vigged baseline -> TESTED even with strong base-rate skill
  const noDV = determineStatusFromMetrics({
    sport: 'Football',
    competitionGroup: 'Premier League & Top European Leagues',
    marketFamily: 'Match Result (1X2)',
    sampleSize: 1500,
    brierScore: 0.20,
    logLoss: 0.58,
    ece: 0.02,
    skillVsBaseline: 0.12,
  });
  assert.equal(noDV.status, 'TESTED');

  // Negative skill vs de-vigged baseline -> TESTED
  const negDV = determineStatusFromMetrics({
    sport: 'Football',
    competitionGroup: 'Premier League & Top European Leagues',
    marketFamily: 'Match Result (1X2)',
    sampleSize: 1500,
    brierScore: 0.2174,
    logLoss: 0.62,
    ece: 0.024,
    skillVsBaseline: 0.11,
    deViggedBaselineBrier: 0.2016,
    skillVsDeVigged: -0.0782,
    deViggedSampleSize: 1500,
  });
  assert.equal(negDV.status, 'TESTED');

  // Positive skill vs de-vigged baseline -> PRODUCTION_READY
  const posDV = determineStatusFromMetrics({
    sport: 'Football',
    competitionGroup: 'Premier League & Top European Leagues',
    marketFamily: 'Match Result (1X2)',
    sampleSize: 1500,
    brierScore: 0.198,
    logLoss: 0.57,
    ece: 0.02,
    skillVsBaseline: 0.15,
    deViggedBaselineBrier: 0.2016,
    skillVsDeVigged: 0.0178,
    deViggedSampleSize: 1500,
  });
  assert.equal(posDV.status, 'PRODUCTION_READY');

  // Production registry check: no current market without beating de-vigged baseline is allowed Tier A desk publish
  setRuntimeValidationEvidence([]);
  const liveFb = evaluateValidationRecord({
    sport: 'Football',
    competition: 'Premier League',
    market: 'Match Result (1X2)',
    selection: 'Arsenal Win (1)',
  });
  assert.equal(liveFb.deskPublishAllowed, false);
  assert.equal(liveFb.status, 'TESTED');
});

test('computeMarketBasedEstimate and resolveBlendedProbability always provide probability, uncertainty, and market-based label', () => {
  const exact = computeMarketBasedEstimate({
    liveOdds: 1.25,
    marketOutcomeOdds: [1.25, 5.5, 11.0],
  });
  assert.equal(exact.exactBookDeVig, true);
  assert.equal(exact.label, 'market-based');
  assert.ok(exact.probability > 0.70 && exact.probability < 0.80);
  assert.ok(exact.uncertainty >= 0.02 && exact.uncertainty <= 0.06);
  assert.equal(exact.pCons, Number((exact.probability - exact.uncertainty).toFixed(4)));
  assert.equal(exact.expectedLossRate, Number((1 - exact.pCons).toFixed(4)));

  // Fallback without sibling odds uses wider uncertainty
  const fallback = computeMarketBasedEstimate({ liveOdds: 1.25 });
  assert.equal(fallback.exactBookDeVig, false);
  assert.ok(fallback.uncertainty > exact.uncertainty);

  // resolveBlendedProbability with real w=0 bundle returns MARKET_BASED
  setRuntimeMarketBlendRows(null);
  const resolved = resolveBlendedProbability({
    sport: 'Football',
    market: 'Match Result (1X2)',
    selectionSide: 'HOME',
    pModel: 0.90,
    pMarket: exact.probability,
    marketUncertainty: exact.uncertainty,
  });
  assert.equal(resolved.probabilitySource, 'MARKET_BASED');
  assert.equal(resolved.blendWeight, 0);
  assert.equal(resolved.pRaw, exact.probability);
});

test('Supported lane accepts high-probability market-based missing-stats pick with expected loss; Value rejects w=0', () => {
  const now = new Date('2099-05-01T10:00:00Z');
  const pred = makePred();
  const snap: OddsSnapshotRecord = {
    id: 'snap_s44',
    dateKey: '2099-05-01',
    predictionId: pred.id,
    sportybetEventId: 'ev_1',
    sportybetMarketId: '1',
    sportybetSpecifier: '',
    sportybetOutcomeId: '1',
    sportybetMarketDesc: '1X2',
    sportybetOutcomeDesc: 'Home',
    sportybetOdds: 1.18,
    sourceOdds: 1.20,
    availabilityStatus: 'VERIFIED',
    marketOutcomeOdds: [1.18, 6.5, 15.0],
    marketProbability: 0.7939,
    marketUncertainty: 0.0418,
    exactBookDeVig: true,
    fetchedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 600_000).toISOString(),
  };

  // Value lane strictly fails closed
  const valueEval = evaluateEligibility({
    prediction: pred,
    liveOdds: 1.18,
    availabilityStatus: 'VERIFIED',
    oddsSnapshot: snap,
    requireUserApproval: false,
    now,
  });
  assert.equal(valueEval.ok, false);

  // Supported lane (when flag on, LOW_RISK) accepts market-based leg and always shows expected loss
  const suppRes = evaluateSupportedLaneEligibility({
    prediction: pred,
    evalResult: valueEval,
    riskProfile: 'LOW_RISK',
    liveOdds: 1.18,
    availabilityStatus: 'VERIFIED',
    oddsSnapshot: snap,
    config: getSupportedLaneConfig({ SUPPORTED_LANE_ENABLED: 'true' }),
    now,
  });
  assert.equal(suppRes.eligible, true);
  assert.equal(suppRes.lane, 'SUPPORTED');
  assert.equal(suppRes.probabilitySource, 'MARKET_BASED');
  assert.equal(suppRes.probabilityLabel, MARKET_BASED_LABEL);
  assert.ok(suppRes.label?.includes(SUPPORTED_LEG_LABEL));
  assert.ok(suppRes.label?.includes(MARKET_BASED_LABEL));
  assert.ok(suppRes.expectedLossRate > 0 && suppRes.expectedLossRate < 0.30);

  // Excluded from CALCULATED_RISK
  const calcRisk = evaluateSupportedLaneEligibility({
    prediction: pred,
    evalResult: valueEval,
    riskProfile: 'CALCULATED_RISK',
    liveOdds: 1.18,
    availabilityStatus: 'VERIFIED',
    oddsSnapshot: snap,
    config: getSupportedLaneConfig({ SUPPORTED_LANE_ENABLED: 'true' }),
    now,
  });
  assert.equal(calcRisk.eligible, false);
});

test('computeMeasuredLiftReport computes hit rate, Brier, ROI deltas and refuses to claim lift on small sample', () => {
  const rows = [
    { id: '1', sourceIds: ['srcA'], decision: 'PUBLISHED', estimatedProbability: 0.8, odds: 1.5, status: 'WON' },
    { id: '2', sourceIds: ['srcA'], decision: 'PUBLISHED', estimatedProbability: 0.7, odds: 1.6, status: 'WON' },
    { id: '3', sourceIds: ['srcA'], decision: 'REJECTED', estimatedProbability: 0.6, odds: 2.0, status: 'LOST' },
    { id: '4', sourceIds: ['srcA'], decision: 'SOURCE_ONLY', estimatedProbability: 0.5, odds: 2.0, status: 'LOST' },
  ];
  const report = computeMeasuredLiftReport(rows, { minRetainedForClaim: 10 });
  const srcA = report.bySource[0];
  assert.equal(srcA.allPicks.sampleSize, 4);
  assert.equal(srcA.retainedPicks.sampleSize, 2);
  assert.equal(srcA.allPicks.hitRate, 0.5);
  assert.equal(srcA.retainedPicks.hitRate, 1.0);
  assert.equal(srcA.hitRateLift, 0.5);
  assert.ok((srcA.brierLift ?? 0) > 0);
  assert.ok((srcA.roiLift ?? 0) > 0);
  // Sample size 2 < 10 -> MUST NOT claim lift!
  assert.equal(srcA.hasMeasuredPositiveLift, false);
});
