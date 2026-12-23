import test from 'node:test';
import assert from 'node:assert/strict';
import type { AnalyzedPrediction, OddsSnapshotRecord } from '../../src/types/prediction';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import { evaluateEligibility } from './eligibilityService';
import {
  SUPPORTED_LEG_LABEL,
  evaluateSupportedLaneEligibility,
  getSupportedLaneConfig,
  isSupportedTicketEvAcceptable,
} from './supportedLane';
import { buildStage4Tickets, type TicketCandidateInput } from '../sportybet/ticketEngine';
import {
  buildDeskScorecard,
  computeDeskLaneScorecard,
  evaluateSupportedLaneAutoDisable,
  type ScoreableTicketLeg,
} from '../sportybet/deskScorecard';
import { before as __s44Before, after as __s44After } from 'node:test';
import { enableSyntheticTierAForTests, resetSyntheticTierAForTests } from '../testing/mockValidatedTierA';
__s44Before(() => enableSyntheticTierAForTests());
__s44After(() => resetSyntheticTierAForTests());


const FUTURE_NOW = new Date('2099-12-22T10:00:00.000Z');
const DATE_KEY = '2099-12-22';

function makePred(overrides: Partial<AnalyzedPrediction> & { id: string }): AnalyzedPrediction {
  const odds = overrides.odds ?? 1.12;
  const prob = overrides.estimatedProbability ?? 0.88;
  const market = overrides.market ?? 'Match Result (1X2)';
  const selection = overrides.ourSelection ?? `Home ${overrides.id} Win (1)`;
  return {
    ...overrides,
    id: overrides.id,
    revision: 1,
    dateKey: DATE_KEY,
    fixtureKey: overrides.fixtureKey ?? `${DATE_KEY}::football::${overrides.id}`,
    sport: overrides.sport ?? 'Football',
    competition: overrides.competition ?? 'Portugal: Primeira Liga',
    fixture: overrides.fixture ?? `Home ${overrides.id} vs Away ${overrides.id}`,
    homeTeam: overrides.homeTeam ?? `Home ${overrides.id}`,
    awayTeam: overrides.awayTeam ?? `Away ${overrides.id}`,
    startTime: overrides.startTime ?? '20:00',
    market,
    ourSelection: selection,
    sourceIds: ['everydaywinningtips'],
    sourceNames: ['Everyday Winning Tips'],
    sourceAttributions: [],
    odds,
    impliedProbability: 1 / odds,
    estimatedProbability: prob,
    pCons: overrides.pCons ?? prob - 0.025,
    expectedValue: prob * odds - 1,
    valueClassification: 'GOOD_VALUE',
    confidence: overrides.confidence ?? 'STRONG',
    decision: overrides.decision ?? 'RISKY',
    decisionReason: 'Slight negative conservative EV',
    supportingEvidence: ['Strong offensive differential'],
    riskFactors: [],
    analyticalExplanation: 'Poisson projection.',
    mainRiskWarning: 'Variance',
    status: 'PENDING',
    actualScore: null,
    settledAt: null,
    settlementNotes: null,
    modelVersion: ACTIVE_MODEL_VERSION,
    createdAt: '2099-12-22T07:00:00.000Z',
    sourceAgreement: 'AGREE_ALL',
    methodology: 'Football Dixon-Coles Poisson',
    modelEvaluation:
      overrides.modelEvaluation !== undefined
        ? overrides.modelEvaluation
        : {
            sport: 'Football',
            competition: 'Portugal: Primeira Liga',
            fixtureKey: `${DATE_KEY}::football::${overrides.id}`,
            market,
            selection,
            modelProbability: prob,
            sourcePublishedProbability: prob,
            bookmakerImpliedProbability: 1 / odds,
            modelVersion: ACTIVE_MODEL_VERSION,
            validationStatus: 'PRODUCTION_READY',
            dataQuality: 'COMPLETE',
            dataFreshness: {
              provider: 'ESPN Free Scoreboard',
              fetchedAt: '2099-12-22T09:50:00.000Z',
              isFresh: true,
            },
            estimatedUncertainty: 0.025,
            settlementSupport: 'SUPPORTED',
            settlementSupportReason: 'Confirmed full-time settlement.',
            eligibilityOrRestrictionReason: 'Eligible.',
          },
  };
}

function makeCandidate(pred: AnalyzedPrediction, odds: number, avail: 'VERIFIED' | 'EVENT_NOT_FOUND' = 'VERIFIED'): TicketCandidateInput {
  const snap: OddsSnapshotRecord = {
    id: `snap_${pred.id}`,
    dateKey: DATE_KEY,
    predictionId: pred.id,
    sportybetEventId: `sr:match:${pred.id}`,
    sportybetMarketId: '1',
    sportybetSpecifier: '',
    sportybetOutcomeId: '1',
    sportybetMarketDesc: pred.market,
    sportybetOutcomeDesc: pred.ourSelection,
    sportybetOdds: odds,
    sourceOdds: odds,
    availabilityStatus: avail,
    fetchedAt: '2099-12-22T09:55:00.000Z',
    expiresAt: '2099-12-22T10:15:00.000Z',
  };
  return {
    candidate: {
      prediction: pred,
      sportybetEventId: snap.sportybetEventId,
      sportybetHomeTeam: pred.homeTeam,
      sportybetAwayTeam: pred.awayTeam,
      sportybetStartTime: pred.startTime,
      sportybetMarketId: snap.sportybetMarketId,
      sportybetSpecifier: '',
      sportybetOutcomeId: snap.sportybetOutcomeId,
      sportybetMarketDesc: snap.sportybetMarketDesc,
      sportybetOutcomeDesc: snap.sportybetOutcomeDesc,
      sportybetOdds: odds,
      oddsDeltaPercent: 0,
      availabilityStatus: avail,
      notes: avail,
    },
    oddsSnapshot: avail === 'VERIFIED' ? snap : null,
    approvalStatus: 'APPROVED',
  };
}

test('Supported lane defaults off and keeps Value lane strictly zero negative-EV', () => {
  const cfgOff = getSupportedLaneConfig({ SUPPORTED_LANE_ENABLED: 'false' });
  assert.equal(cfgOff.enabled, false);

  // Like Rio Ave vs Benfica: pRaw=0.896, pCons=0.867, odds=1.10 -> evRaw=-1.44%, evCons=-4.63%
  const pred = makePred({ id: 'benfica', odds: 1.10, estimatedProbability: 0.896, pCons: 0.8671 });
  const evalRes = evaluateEligibility({
    prediction: pred,
    liveOdds: 1.10,
    availabilityStatus: 'VERIFIED',
    requireLiveOdds: true,
    requireUserApproval: false,
    requireFutureKickoff: true,
    now: FUTURE_NOW,
  });
  assert.equal(evalRes.ok, false);

  const suppOff = evaluateSupportedLaneEligibility({
    prediction: pred,
    evalResult: evalRes,
    riskProfile: 'LOW_RISK',
    liveOdds: 1.10,
    availabilityStatus: 'VERIFIED',
    config: cfgOff,
    now: FUTURE_NOW,
  });
  assert.equal(suppOff.eligible, false);

  const builtOff = buildStage4Tickets({
    dateKey: DATE_KEY,
    candidates: [makeCandidate(pred, 1.10)],
    onlyRiskProfiles: ['LOW_RISK'],
    onlyTargetTiers: ['TWO_ODDS'],
    supportedLaneConfig: cfgOff,
    now: FUTURE_NOW,
  });
  assert.equal(builtOff.tickets[0].legs.length, 0);
});

test('Supported lane enforces Tier A, validated market, SportyBet match, pCons floors, evRaw >= -3%, and excludes Calculated Risk', () => {
  const cfgOn = getSupportedLaneConfig({ SUPPORTED_LANE_ENABLED: 'true' });
  assert.equal(cfgOn.enabled, true);

  const valid = makePred({ id: 'benfica', odds: 1.10, estimatedProbability: 0.896, pCons: 0.8671 });
  const evalValid = evaluateEligibility({ prediction: valid, liveOdds: 1.10, availabilityStatus: 'VERIFIED', now: FUTURE_NOW });

  const okLow = evaluateSupportedLaneEligibility({
    prediction: valid,
    evalResult: evalValid,
    riskProfile: 'LOW_RISK',
    liveOdds: 1.10,
    availabilityStatus: 'VERIFIED',
    config: cfgOn,
    now: FUTURE_NOW,
  });
  assert.equal(okLow.eligible, true);
  assert.equal(okLow.lane, 'SUPPORTED');
  assert.equal(okLow.label, SUPPORTED_LEG_LABEL);
  assert.ok(okLow.expectedLossRate > 0.1 && okLow.expectedLossRate < 0.2);

  // Excluded from CALCULATED_RISK
  const calcRes = evaluateSupportedLaneEligibility({
    prediction: valid,
    evalResult: evalValid,
    riskProfile: 'CALCULATED_RISK',
    liveOdds: 1.10,
    availabilityStatus: 'VERIFIED',
    config: cfgOn,
    now: FUTURE_NOW,
  });
  assert.equal(calcRes.eligible, false);

  // Rejected when unmatched on SportyBet
  const unmatched = evaluateSupportedLaneEligibility({
    prediction: valid,
    evalResult: evalValid,
    riskProfile: 'LOW_RISK',
    liveOdds: 1.10,
    availabilityStatus: 'EVENT_NOT_FOUND',
    config: cfgOn,
    now: FUTURE_NOW,
  });
  assert.equal(unmatched.eligible, false);

  // Rejected when Tier B
  const tierB = makePred({ id: 'tb', odds: 1.10, estimatedProbability: 0.896, tier: 'TIER_B', calibrationLabel: 'source-calibrated' });
  const evalTierB = evaluateEligibility({ prediction: tierB, liveOdds: 1.10, availabilityStatus: 'VERIFIED', now: FUTURE_NOW });
  assert.equal(
    evaluateSupportedLaneEligibility({
      prediction: tierB,
      evalResult: evalTierB,
      riskProfile: 'LOW_RISK',
      liveOdds: 1.10,
      availabilityStatus: 'VERIFIED',
      config: cfgOn,
      now: FUTURE_NOW,
    }).eligible,
    false
  );

  // Rejected when market is TESTED (BTTS)
  const btts = makePred({ id: 'btts', market: 'Both Teams To Score', ourSelection: 'BTTS Yes', odds: 1.2, estimatedProbability: 0.84 });
  const evalBtts = evaluateEligibility({ prediction: btts, liveOdds: 1.2, availabilityStatus: 'VERIFIED', now: FUTURE_NOW });
  assert.equal(
    evaluateSupportedLaneEligibility({
      prediction: btts,
      evalResult: evalBtts,
      riskProfile: 'LOW_RISK',
      liveOdds: 1.2,
      availabilityStatus: 'VERIFIED',
      config: cfgOn,
      now: FUTURE_NOW,
    }).eligible,
    false
  );

  // Rejected when point EV < -3%
  const badEv = makePred({ id: 'badev', odds: 1.05, estimatedProbability: 0.89 }); // evRaw = -6.55%
  const evalBadEv = evaluateEligibility({ prediction: badEv, liveOdds: 1.05, availabilityStatus: 'VERIFIED', now: FUTURE_NOW });
  assert.equal(
    evaluateSupportedLaneEligibility({
      prediction: badEv,
      evalResult: evalBadEv,
      riskProfile: 'LOW_RISK',
      liveOdds: 1.05,
      availabilityStatus: 'VERIFIED',
      config: cfgOn,
      now: FUTURE_NOW,
    }).eligible,
    false
  );

  // Margin-aware ticket EV & cap checks (Low <= 2 legs & >= 86/100; Moderate <= 3 legs & >= 80/100)
  assert.equal(isSupportedTicketEvAcceptable({ riskProfile: 'LOW_RISK', supportedLegCount: 3, ticketEvPoint: -0.02, config: cfgOn }).ok, false);
  assert.equal(isSupportedTicketEvAcceptable({ riskProfile: 'LOW_RISK', supportedLegCount: 2, ticketEvPoint: -0.15, config: cfgOn }).ok, false);
  assert.equal(isSupportedTicketEvAcceptable({ riskProfile: 'LOW_RISK', supportedLegCount: 2, ticketEvPoint: -0.12, config: cfgOn }).ok, true);
  assert.equal(isSupportedTicketEvAcceptable({ riskProfile: 'MODERATE_RISK', supportedLegCount: 3, ticketEvPoint: -0.18, config: cfgOn }).ok, true);
  assert.equal(isSupportedTicketEvAcceptable({ riskProfile: 'MODERATE_RISK', supportedLegCount: 3, ticketEvPoint: -0.22, config: cfgOn }).ok, false);
});

test('Ticket builder caps Supported legs at 3 per ticket, labels them, and excludes them from Calculated Risk', () => {
  const cfgOn = getSupportedLaneConfig({ SUPPORTED_LANE_ENABLED: 'true' });
  const candidates = [1, 2, 3, 4].map((i) =>
    makeCandidate(
      makePred({
        id: `s${i}`,
        odds: 1.12,
        estimatedProbability: 0.885, // evRaw = -0.88%, evCons < 0
      }),
      1.12
    )
  );

  const built = buildStage4Tickets({
    dateKey: DATE_KEY,
    candidates,
    onlyRiskProfiles: ['LOW_RISK', 'CALCULATED_RISK'],
    onlyTargetTiers: ['MAX_REASONABLE'],
    supportedLaneConfig: cfgOn,
    now: FUTURE_NOW,
  });

  const low = built.tickets.find((t) => t.riskProfile === 'LOW_RISK')!;
  const calc = built.tickets.find((t) => t.riskProfile === 'CALCULATED_RISK')!;

  assert.ok(low.legs.length >= 1 && low.legs.length <= 2, `Expected 1..2 Supported legs in LOW_RISK, got ${low.legs.length}`);
  assert.equal(calc.legs.length, 0, 'CALCULATED_RISK must exclude Supported legs');
  for (const leg of low.legs) {
    assert.equal(leg.lane, 'SUPPORTED');
    assert.equal(leg.laneLabel, SUPPORTED_LEG_LABEL);
    assert.ok(leg.legExplanation.includes(SUPPORTED_LEG_LABEL));
    assert.ok(leg.legExplanation.includes('loss='));
  }
});

test('Desk scorecard computes predicted vs actual hit rate, Brier, ROI per lane, and auto-disables Supported only after min sample', () => {
  const legs: ScoreableTicketLeg[] = [
    { lane: 'VALUE', pCons: 0.8, odds: 1.4, outcome: 'WON' },
    { lane: 'VALUE', pCons: 0.6, odds: 1.9, outcome: 'LOST' },
    { lane: 'VALUE', pCons: 0.7, odds: 1.5, outcome: 'PENDING' },
    // 10 poor Supported legs — still below default minSettled=25
    ...Array.from({ length: 10 }, () => ({ lane: 'SUPPORTED' as const, pCons: 0.85, odds: 1.12, outcome: 'LOST' as const })),
  ];

  const valCard = computeDeskLaneScorecard('VALUE', legs);
  assert.equal(valCard.sampleSize, 2);
  assert.equal(valCard.wins, 1);
  assert.equal(valCard.losses, 1);
  assert.equal(valCard.pendingCount, 1);
  assert.equal(valCard.predictedHitRate, 0.7);
  assert.equal(valCard.actualHitRate, 0.5);
  assert.equal(valCard.calibrationGap, -0.2);
  assert.equal(valCard.brierScore, 0.2); // ((0.8-1)^2 + (0.6-0)^2)/2 = (0.04+0.36)/2 = 0.2
  assert.equal(valCard.roi, -0.3); // (0.4 - 1)/2 = -0.3

  const cfg = getSupportedLaneConfig({ SUPPORTED_LANE_ENABLED: 'true', SUPPORTED_LANE_MIN_SETTLED: '25' });
  const beforeMin = buildDeskScorecard(legs, { env: { SUPPORTED_LANE_ENABLED: 'true', SUPPORTED_LANE_MIN_SETTLED: '25' } });
  assert.equal(beforeMin.supportedLaneAutoDisabled, false);

  // Add 15 more poor Supported legs -> n=25, hits limit -> auto-disable triggers!
  const moreLegs: ScoreableTicketLeg[] = [
    ...legs,
    ...Array.from({ length: 15 }, () => ({ lane: 'SUPPORTED' as const, pCons: 0.85, odds: 1.12, outcome: 'LOST' as const })),
  ];
  const supCard = computeDeskLaneScorecard('SUPPORTED', moreLegs);
  const guard = evaluateSupportedLaneAutoDisable(supCard, cfg);
  assert.equal(guard.shouldDisable, true);
  assert.ok(guard.reasons.length >= 2);

  const afterMin = buildDeskScorecard(moreLegs, { env: { SUPPORTED_LANE_ENABLED: 'true', SUPPORTED_LANE_MIN_SETTLED: '25' } });
  assert.equal(afterMin.supportedLaneAutoDisabled, true);
  assert.equal(afterMin.supportedLaneEnabled, false);
});
