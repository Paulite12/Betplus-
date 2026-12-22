import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AnalyzedPrediction,
  BoundSelectionApproval,
  OddsSnapshotRecord,
} from '../../src/types/prediction';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import {
  ACTIVE_POLICY_VERSION,
  evaluateEligibility,
  isOddsSnapshotFresh,
} from './eligibilityService';
import { before as __s44Before, after as __s44After } from 'node:test';
import { enableSyntheticTierAForTests, resetSyntheticTierAForTests } from '../testing/mockValidatedTierA';
__s44Before(() => enableSyntheticTierAForTests());
__s44After(() => resetSyntheticTierAForTests());


const FUTURE_NOW = new Date('2099-12-03T10:00:00.000Z');

function makeSnapshot(overrides: Partial<OddsSnapshotRecord> = {}): OddsSnapshotRecord {
  return {
    id: overrides.id ?? 'snap_1',
    dateKey: overrides.dateKey ?? '2099-12-03',
    predictionId: overrides.predictionId ?? 'pred_1',
    sportybetEventId: 'sr:match:100',
    sportybetMarketId: '1',
    sportybetSpecifier: '',
    sportybetOutcomeId: '1',
    sportybetMarketDesc: '1X2',
    sportybetOutcomeDesc: 'Home',
    sportybetOdds: overrides.sportybetOdds ?? 1.9,
    sourceOdds: 1.85,
    availabilityStatus: overrides.availabilityStatus ?? 'VERIFIED',
    fetchedAt: overrides.fetchedAt ?? '2099-12-03T09:55:00.000Z',
    expiresAt: overrides.expiresAt ?? '2099-12-03T10:15:00.000Z',
    ...overrides,
  };
}

function makeBoundApproval(overrides: Partial<BoundSelectionApproval> = {}): BoundSelectionApproval {
  return {
    dateKey: overrides.dateKey ?? '2099-12-03',
    predictionId: overrides.predictionId ?? 'pred_1',
    predictionRevision: overrides.predictionRevision ?? 1,
    oddsSnapshotId: overrides.oddsSnapshotId !== undefined ? overrides.oddsSnapshotId : 'snap_1',
    policyVersion: overrides.policyVersion ?? ACTIVE_POLICY_VERSION,
    approvalStatus: overrides.approvalStatus ?? 'APPROVED',
    note: null,
    updatedAt: '2099-12-03T09:56:00.000Z',
  };
}

function makePrediction(overrides: Partial<AnalyzedPrediction> = {}): AnalyzedPrediction {
  return {
    id: overrides.id ?? 'pred_1',
    revision: overrides.revision ?? 1,
    dateKey: overrides.dateKey ?? '2099-12-03',
    fixtureKey: overrides.fixtureKey ?? '2099-12-03::football::arsenal::chelsea',
    sport: overrides.sport ?? 'Football',
    competition: overrides.competition ?? 'England: Premier League',
    fixture: overrides.fixture ?? 'Arsenal vs Chelsea',
    homeTeam: overrides.homeTeam ?? 'Arsenal',
    awayTeam: overrides.awayTeam ?? 'Chelsea',
    startTime: overrides.startTime ?? '20:00',
    market: overrides.market ?? 'Match Result (1X2)',
    ourSelection: overrides.ourSelection ?? 'Arsenal Win (1)',
    sourceIds: ['everydaywinningtips'],
    sourceNames: ['Everyday Winning Tips'],
    sourceAttributions: [],
    odds: overrides.odds ?? 1.9,
    impliedProbability: 0.526,
    estimatedProbability: overrides.estimatedProbability ?? 0.65,
    expectedValue: 0.235,
    valueClassification: 'GOOD_VALUE',
    confidence: overrides.confidence ?? 'STRONG',
    decision: overrides.decision ?? 'PUBLISHED',
    decisionReason: overrides.decisionReason ?? 'Strong Dixon-Coles edge.',
    supportingEvidence: ['Positive Elo & attack ratio'],
    riskFactors: [],
    analyticalExplanation: 'Arsenal home superiority on expected goals.',
    mainRiskWarning: 'Normal variance',
    status: overrides.status ?? 'PENDING',
    actualScore: null,
    settledAt: null,
    settlementNotes: null,
    modelVersion: overrides.modelVersion ?? ACTIVE_MODEL_VERSION,
    createdAt: '2099-12-03T07:00:00.000Z',
    sourceAgreement: overrides.sourceAgreement ?? 'AGREE_ALL',
    methodology:
      overrides.methodology !== undefined
        ? overrides.methodology
        : 'Football Dixon-Coles Bivariate Poisson + Elo Rating & Home/Away Split Model',
    modelEvaluation:
      overrides.modelEvaluation !== undefined
        ? overrides.modelEvaluation
        : {
            sport: overrides.sport ?? 'Football',
            competition: overrides.competition ?? 'England: Premier League',
            fixtureKey: overrides.fixtureKey ?? '2099-12-03::football::arsenal::chelsea',
            market: overrides.market ?? 'Match Result (1X2)',
            selection: overrides.ourSelection ?? 'Arsenal Win (1)',
            modelProbability: overrides.estimatedProbability ?? 0.65,
            sourcePublishedProbability: 0.64,
            bookmakerImpliedProbability: 0.526,
            modelVersion: ACTIVE_MODEL_VERSION,
            validationStatus: 'PRODUCTION_READY',
            dataQuality: 'COMPLETE',
            dataFreshness: {
              provider: 'ESPN Free Public Scoreboard',
              fetchedAt: '2099-12-03T09:50:00.000Z',
              isFresh: true,
            },
            estimatedUncertainty: 0.03,
            settlementSupport: 'SUPPORTED',
            settlementSupportReason: '90m standard settlement.',
            eligibilityOrRestrictionReason: 'Eligible.',
          },
    ...overrides,
  };
}

test('evaluateEligibility passes valid Football 1X2 pick with fresh snapshot and matching bound approval', () => {
  const pred = makePrediction({ estimatedProbability: 0.70 });
  if (pred.modelEvaluation) pred.modelEvaluation.modelProbability = 0.70;
  const res = evaluateEligibility({
    prediction: pred,
    oddsSnapshot: makeSnapshot({ sportybetOdds: 1.9 }),
    boundApproval: makeBoundApproval(),
    now: FUTURE_NOW,
  });
  assert.equal(res.ok, true);
  assert.equal(res.disposition, 'RETAINED');
  assert.equal(res.tier, 'STRONG');
  assert.ok((res.pCons ?? 0) > 0.67 && (res.pCons ?? 0) < 0.70);
  assert.ok((res.evCons ?? -1) > 0.20);
});

test('Regression: missing verification/snapshot row NEVER skips checks and fails closed', () => {
  const res = evaluateEligibility({
    prediction: makePrediction(),
    oddsSnapshot: null,
    liveOdds: null,
    availabilityStatus: null,
    requireLiveOdds: true,
    requireUserApproval: false,
    now: FUTURE_NOW,
  });
  assert.equal(res.ok, false);
  assert.equal(res.disposition, 'AWAITING_VERIFICATION');
  assert.ok(res.reasonCodes.includes('ODDS_SNAPSHOT_MISSING'));
});

test('Regression: expired odds snapshot fails closed and requires live re-fetch', () => {
  const expired = makeSnapshot({
    fetchedAt: '2099-12-03T08:00:00.000Z',
    expiresAt: '2099-12-03T08:20:00.000Z',
  });
  assert.equal(isOddsSnapshotFresh(expired, FUTURE_NOW), false);

  const res = evaluateEligibility({
    prediction: makePrediction(),
    oddsSnapshot: expired,
    boundApproval: makeBoundApproval({ oddsSnapshotId: expired.id }),
    now: FUTURE_NOW,
  });
  assert.equal(res.ok, false);
  assert.ok(res.reasonCodes.includes('ODDS_SNAPSHOT_EXPIRED'));
});

test('Regression: approval bound to wrong snapshot, prediction revision, or policy version fails closed', () => {
  const snapMismatch = evaluateEligibility({
    prediction: makePrediction(),
    oddsSnapshot: makeSnapshot({ id: 'snap_new' }),
    boundApproval: makeBoundApproval({ oddsSnapshotId: 'snap_old' }),
    now: FUTURE_NOW,
  });
  assert.equal(snapMismatch.ok, false);
  assert.ok(snapMismatch.reasonCodes.includes('APPROVAL_BINDING_MISMATCH'));

  const revMismatch = evaluateEligibility({
    prediction: makePrediction({ revision: 2 }),
    oddsSnapshot: makeSnapshot(),
    boundApproval: makeBoundApproval({ predictionRevision: 1 }),
    now: FUTURE_NOW,
  });
  assert.equal(revMismatch.ok, false);
  assert.ok(revMismatch.reasonCodes.includes('APPROVAL_BINDING_MISMATCH'));

  const policyMismatch = evaluateEligibility({
    prediction: makePrediction(),
    oddsSnapshot: makeSnapshot(),
    boundApproval: makeBoundApproval({ policyVersion: 'legacy-pre-stage4' }),
    now: FUTURE_NOW,
  });
  assert.equal(policyMismatch.ok, false);
  assert.ok(policyMismatch.reasonCodes.includes('APPROVAL_BINDING_MISMATCH'));
});

test('Regression: zero negative-EV tolerance — VERY STRONG and STRONG fail when evCons < 0', () => {
  // Very Strong stored + high probability 0.80 -> pCons ~0.7828 -> at odds 1.25 -> evCons = -0.0215 < 0 (previously slipped under -0.045 tolerance!)
  const veryStrongNegEv = evaluateEligibility({
    prediction: makePrediction({
      confidence: 'VERY STRONG',
      estimatedProbability: 0.8,
      modelEvaluation: {
        ...makePrediction().modelEvaluation!,
        modelProbability: 0.8,
      },
    }),
    oddsSnapshot: makeSnapshot({ sportybetOdds: 1.25 }),
    boundApproval: makeBoundApproval(),
    now: FUTURE_NOW,
  });
  assert.equal(veryStrongNegEv.ok, false);
  assert.ok(veryStrongNegEv.reasonCodes.includes('NEGATIVE_EV_AT_LIVE_ODDS'));
  assert.ok((veryStrongNegEv.evCons ?? 0) < 0);

  // Even -0.005 negative EV must fail closed
  const slightNegEv = evaluateEligibility({
    prediction: makePrediction({
      confidence: 'STRONG',
      estimatedProbability: 0.65,
    }),
    oddsSnapshot: makeSnapshot({ sportybetOdds: 1.54 }), // 0.6388 * 1.54 - 1 = -0.0162
    boundApproval: makeBoundApproval(),
    now: FUTURE_NOW,
  });
  assert.equal(slightNegEv.ok, false);
  assert.ok(slightNegEv.reasonCodes.includes('NEGATIVE_EV_AT_LIVE_ODDS'));
});

test('Regression: forged VERY STRONG label, NULL methodology, stale modelVersion, SOURCE_ONLY, period & unvalidated markets fail closed', () => {
  // Forged label: VERY STRONG with 0.50 probability
  const forgedTier = evaluateEligibility({
    prediction: makePrediction({
      confidence: 'VERY STRONG',
      estimatedProbability: 0.5,
      modelEvaluation: {
        ...makePrediction().modelEvaluation!,
        modelProbability: 0.5,
      },
    }),
    oddsSnapshot: makeSnapshot({ sportybetOdds: 2.5 }),
    boundApproval: makeBoundApproval(),
    now: FUTURE_NOW,
  });
  assert.equal(forgedTier.ok, false);
  assert.ok(forgedTier.reasonCodes.includes('CONFIDENCE_FLOOR_FAILED'));

  // Missing / NULL methodology
  const nullMethod = evaluateEligibility({
    prediction: makePrediction({ methodology: '' }),
    oddsSnapshot: makeSnapshot(),
    boundApproval: makeBoundApproval(),
    now: FUTURE_NOW,
  });
  assert.equal(nullMethod.ok, false);
  assert.ok(nullMethod.reasonCodes.includes('FORGED_OR_MISSING_METHODOLOGY'));

  // Legacy model version
  const oldVersion = evaluateEligibility({
    prediction: makePrediction({ modelVersion: 'v1.0.0-old' }),
    oddsSnapshot: makeSnapshot(),
    boundApproval: makeBoundApproval(),
    now: FUTURE_NOW,
  });
  assert.equal(oldVersion.ok, false);
  assert.ok(oldVersion.reasonCodes.includes('MODEL_VERSION_MISMATCH'));

  // SOURCE_ONLY decision
  const sourceOnly = evaluateEligibility({
    prediction: makePrediction({ decision: 'SOURCE_ONLY' }),
    oddsSnapshot: makeSnapshot(),
    boundApproval: makeBoundApproval(),
    now: FUTURE_NOW,
  });
  assert.equal(sourceOnly.ok, false);
  assert.equal(sourceOnly.disposition, 'SOURCE_ONLY');

  // Football BTTS (empirically TESTED -> deskPublishAllowed=false)
  const testedMarket = evaluateEligibility({
    prediction: makePrediction({
      market: 'Both Teams To Score',
      ourSelection: 'BTTS Yes (GG)',
    }),
    oddsSnapshot: makeSnapshot(),
    boundApproval: makeBoundApproval(),
    now: FUTURE_NOW,
  });
  assert.equal(testedMarket.ok, false);
  assert.ok(testedMarket.reasonCodes.includes('UNVALIDATED_MODEL_OR_MARKET'));

  // Period market (1st Half)
  const periodMarket = evaluateEligibility({
    prediction: makePrediction({
      market: '1st Half 1X2',
      ourSelection: 'Arsenal 1st Half',
    }),
    oddsSnapshot: makeSnapshot(),
    boundApproval: makeBoundApproval(),
    now: FUTURE_NOW,
  });
  assert.equal(periodMarket.ok, false);
  assert.ok(periodMarket.reasonCodes.includes('PERIOD_MARKET_EXCLUDED'));

  // Started fixture
  const started = evaluateEligibility({
    prediction: makePrediction({ startTime: '08:00' }),
    oddsSnapshot: makeSnapshot(),
    boundApproval: makeBoundApproval(),
    now: FUTURE_NOW,
  });
  assert.equal(started.ok, false);
  assert.ok(started.reasonCodes.includes('UNKNOWN_OR_STARTED_KICKOFF'));

  // MODERATE with DISAGREE_SOURCES
  const disagreeMod = evaluateEligibility({
    prediction: makePrediction({
      confidence: 'MODERATE',
      estimatedProbability: 0.6,
      sourceAgreement: 'DISAGREE_SOURCES',
      modelEvaluation: {
        ...makePrediction().modelEvaluation!,
        modelProbability: 0.6,
      },
    }),
    oddsSnapshot: makeSnapshot({ sportybetOdds: 1.9 }),
    boundApproval: makeBoundApproval(),
    now: FUTURE_NOW,
  });
  assert.equal(disagreeMod.ok, false);
  assert.ok(disagreeMod.reasonCodes.includes('DISAGREEING_SOURCES'));

  // High divergence with PARTIAL data quality
  const highDiv = evaluateEligibility({
    prediction: makePrediction({
      estimatedProbability: 0.78,
      modelEvaluation: {
        ...makePrediction().modelEvaluation!,
        dataQuality: 'PARTIAL',
        modelProbability: 0.78,
        bookmakerImpliedProbability: 0.45, // divergence 0.33 > 0.25 with dataQualityScore 0.65 < 0.70
      },
    }),
    oddsSnapshot: makeSnapshot({ sportybetOdds: 2.1 }),
    boundApproval: makeBoundApproval(),
    now: FUTURE_NOW,
  });
  assert.equal(highDiv.ok, false);
  assert.ok(highDiv.reasonCodes.includes('HIGH_DIVERGENCE'));
});
