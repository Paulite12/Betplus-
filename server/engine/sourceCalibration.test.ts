import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import type { AnalyzedPrediction, OddsSnapshotRecord } from '../../src/types/prediction';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import { evaluateEligibility } from './eligibilityService';
import { classifyEvidenceAndTier } from './evidenceClassifier';
import {
  MIN_SOURCE_CALIBRATION_SAMPLE,
  SOURCE_CALIBRATED_LABEL,
  SOURCE_CALIBRATED_LEG_CAP,
  buildSourceCalibrationTable,
  deVigProbabilities,
  deVigSingleOutcome,
  evaluateSourceCalibratedTierB,
  resolveOddsBand,
} from './sourceCalibration';
import { before as __s44Before, after as __s44After } from 'node:test';
import { enableSyntheticTierAForTests, resetSyntheticTierAForTests } from '../testing/mockValidatedTierA';
__s44Before(() => enableSyntheticTierAForTests());
__s44After(() => resetSyntheticTierAForTests());


const FUTURE_NOW = new Date('2099-12-20T09:00:00.000Z');

function makeSettledHistory(count: number, wins: number, overrides: Partial<AnalyzedPrediction> = {}) {
  const rows: Array<Pick<AnalyzedPrediction, 'sourceIds' | 'sport' | 'competition' | 'market' | 'ourSelection' | 'odds' | 'status'>> = [];
  for (let i = 0; i < count; i++) {
    rows.push({
      sourceIds: overrides.sourceIds ?? ['everydaywinningtips'],
      sport: overrides.sport ?? 'Basketball',
      competition: overrides.competition ?? 'Spain: ACB',
      market: overrides.market ?? 'Match Winner',
      ourSelection: overrides.ourSelection ?? 'Home Win',
      odds: overrides.odds ?? 1.75,
      status: i < wins ? 'WON' : 'LOST',
    });
  }
  return rows;
}

function makeSnapshot(odds = 1.75): OddsSnapshotRecord {
  return {
    id: 'snap_sc_1',
    dateKey: '2099-12-20',
    predictionId: 'pred_sc_1',
    sportybetEventId: 'sr:match:7001',
    sportybetMarketId: '186',
    sportybetSpecifier: '',
    sportybetOutcomeId: '4',
    sportybetMarketDesc: 'Winner (incl. overtime)',
    sportybetOutcomeDesc: 'Home',
    sportybetOdds: odds,
    sourceOdds: odds,
    availabilityStatus: 'VERIFIED',
    fetchedAt: '2099-12-20T08:55:00.000Z',
    expiresAt: '2099-12-20T09:15:00.000Z',
  };
}

function makePrediction(overrides: Partial<AnalyzedPrediction> = {}): AnalyzedPrediction {
  return {
    id: 'pred_sc_1',
    revision: 1,
    dateKey: '2099-12-20',
    fixtureKey: '2099-12-20::basketball::valencia::tenerife',
    sport: 'Basketball',
    competition: 'Spain: ACB',
    fixture: 'Valencia vs Tenerife',
    homeTeam: 'Valencia',
    awayTeam: 'Tenerife',
    startTime: '18:00',
    market: 'Match Winner',
    ourSelection: 'Valencia Win',
    sourceIds: ['everydaywinningtips'],
    sourceNames: ['Everyday Winning Tips'],
    sourceAttributions: [],
    odds: 1.75,
    impliedProbability: 0.5714,
    estimatedProbability: 0.55,
    expectedValue: -0.03,
    valueClassification: 'LOW_VALUE',
    confidence: 'SOURCE ONLY',
    decision: 'SOURCE_ONLY',
    decisionReason: 'SOURCE-ONLY (Not Yet Validated)',
    supportingEvidence: [],
    riskFactors: [],
    analyticalExplanation: 'Non-NBA basketball',
    mainRiskWarning: 'Source-calibrated variance.',
    status: 'PENDING',
    actualScore: null,
    settledAt: null,
    settlementNotes: null,
    modelVersion: ACTIVE_MODEL_VERSION,
    createdAt: '2099-12-20T07:00:00.000Z',
    sourceAgreement: 'AGREE_ALL',
    methodology: 'Not Yet Validated shadow model',
    ...overrides,
  };
}

test('deVigProbabilities removes bookmaker overround and sums to 1', () => {
  const probs = deVigProbabilities([1.9, 1.9]);
  assert.equal(probs.length, 2);
  assert.ok(Math.abs(probs[0] - 0.5) < 0.001);
  assert.ok(Math.abs(probs[0] + probs[1] - 1.0) < 0.001);

  const pSingle = deVigSingleOutcome(1.75, [1.75, 2.15]);
  assert.ok(pSingle > 0.5 && pSingle < 0.5714);
});

test('source-calibrated Tier B enforces minimum settled sample size and shrinks toward de-vigged SportyBet probability', () => {
  assert.equal(resolveOddsBand(1.30), 'SHORT');
  assert.equal(resolveOddsBand(1.75), 'MEDIUM');
  assert.equal(resolveOddsBand(2.30), 'EVEN_PLUS');
  assert.equal(resolveOddsBand(3.50), 'HIGH');

  // Below minimum sample (24 < 25) -> ineligible
  const tooSmallTable = buildSourceCalibrationTable(makeSettledHistory(MIN_SOURCE_CALIBRATION_SAMPLE - 1, 22));
  const smallEst = evaluateSourceCalibratedTierB({
    sourceIds: ['everydaywinningtips'],
    sport: 'Basketball',
    competition: 'Spain: ACB',
    market: 'Match Winner',
    selection: 'Valencia Win',
    odds: 1.75,
    completeMarketOdds: [1.75, 2.15],
    calibrationTable: tooSmallTable,
  });
  assert.ok(smallEst);
  assert.equal(smallEst.eligible, false);
  assert.equal(smallEst.sampleSize, 24);

  // Strong settled segment (36/40 = 90%) shrunk toward de-vigged SportyBet prob (~55%)
  const strongTable = buildSourceCalibrationTable(makeSettledHistory(40, 36));
  const strongEst = evaluateSourceCalibratedTierB({
    sourceIds: ['everydaywinningtips'],
    sport: 'Basketball',
    competition: 'Spain: ACB',
    market: 'Match Winner',
    selection: 'Valencia Win',
    odds: 1.75,
    completeMarketOdds: [1.75, 2.15],
    calibrationTable: strongTable,
  });
  assert.ok(strongEst);
  assert.equal(strongEst.label, SOURCE_CALIBRATED_LABEL);
  assert.equal(strongEst.eligible, true);
  assert.ok(strongEst.posteriorMean < strongEst.rawHitRate, 'posteriorMean must shrink below raw 90% hit rate');
  assert.ok(strongEst.posteriorMean > strongEst.priorDeVigProbability, 'posteriorMean must rise above de-vig prior');
  assert.ok(strongEst.ciLow < strongEst.posteriorMean && strongEst.ciHigh > strongEst.posteriorMean);
  assert.ok((strongEst.evAtLowerBound ?? -1) >= 0);

  // Different league group or odds band must NOT leak across segments
  const wrongBand = evaluateSourceCalibratedTierB({
    sourceIds: ['everydaywinningtips'],
    sport: 'Basketball',
    competition: 'Spain: ACB',
    market: 'Match Winner',
    selection: 'Valencia Win',
    odds: 2.50,
    calibrationTable: strongTable,
  });
  assert.equal(wrongBand?.eligible, false);
  assert.equal(wrongBand?.sampleSize, 0);
});

test('source-calibrated Tier B rejects unconfirmed settlement rules and qualifies inside evidenceClassifier & eligibilityService', () => {
  const table = buildSourceCalibrationTable(
    makeSettledHistory(40, 36, { market: 'First Half Winner', ourSelection: 'Home' })
  );
  const unconfirmed = evaluateSourceCalibratedTierB({
    sourceIds: ['everydaywinningtips'],
    sport: 'Basketball',
    competition: 'Spain: ACB',
    market: 'First Half Winner',
    selection: 'Home',
    odds: 1.75,
    calibrationTable: table,
  });
  assert.ok(unconfirmed);
  assert.equal(unconfirmed.eligible, false);
  assert.equal(unconfirmed.settlementConfirmed, false);

  // Qualifying source-calibrated Tier B flows cleanly through evidenceClassifier + eligibilityService
  const validTable = buildSourceCalibrationTable(makeSettledHistory(40, 36));
  const est = evaluateSourceCalibratedTierB({
    sourceIds: ['everydaywinningtips'],
    sport: 'Basketball',
    competition: 'Spain: ACB',
    market: 'Match Winner',
    selection: 'Valencia Win',
    odds: 1.75,
    completeMarketOdds: [1.75, 2.15],
    calibrationTable: validTable,
  })!;
  assert.equal(est.eligible, true);

  const evClass = classifyEvidenceAndTier({
    isModelValidated: false,
    hasMarketModelCoverage: false,
    hasCompleteStatisticalData: false,
    hasEmpiricalTeamStats: false,
    dataQuality: 'MISSING',
    dataFreshnessIsFresh: false,
    hasClaimContradiction: false,
    marketConflictDetected: false,
    sourceCalibration: est,
  });
  assert.equal(evClass.qualificationTier, 'TIER_B');
  assert.equal(evClass.evidenceLevel, 'L1');
  assert.equal(evClass.calibrationLabel, 'source-calibrated');

  const elig = evaluateEligibility({
    prediction: makePrediction({ decision: 'SOURCE_ONLY', tier: 'TIER_B' }),
    oddsSnapshot: makeSnapshot(1.75),
    sourceCalibration: est,
    now: FUTURE_NOW,
  });
  assert.equal(elig.ok, true);
  assert.equal(elig.qualificationTier, 'TIER_B');
  assert.equal(elig.calibrationLabel, 'source-calibrated');
  assert.equal(SOURCE_CALIBRATED_LEG_CAP, 2);
});

test('evidence-tier pre-gate rejects forged decision=PUBLISHED with tier=TIER_C and admits evidence-tier TIER_A with decision=RISKY', () => {
  const forged = evaluateEligibility({
    prediction: makePrediction({
      sport: 'Football',
      competition: 'England: Premier League',
      market: 'Match Winner',
      ourSelection: 'Arsenal Win (1)',
      decision: 'PUBLISHED',
      confidence: 'STRONG',
      estimatedProbability: 0.72,
      tier: 'TIER_C',
      methodology: 'Football Dixon-Coles Bivariate Poisson',
      decisionReason: 'Qualified',
    }),
    oddsSnapshot: makeSnapshot(1.90),
    now: FUTURE_NOW,
  });
  assert.equal(forged.ok, false);
  assert.ok(forged.reasonCodes.includes('DECISION_NOT_PUBLISHED'));

  const tierARiskyDecision = evaluateEligibility({
    prediction: makePrediction({
      sport: 'Football',
      competition: 'England: Premier League',
      fixture: 'Arsenal vs Chelsea',
      fixtureKey: '2099-12-20::football::arsenal::chelsea',
      market: 'Match Result (1X2)',
      ourSelection: 'Arsenal Win (1)',
      decision: 'RISKY',
      confidence: 'STRONG',
      estimatedProbability: 0.72,
      tier: 'TIER_A',
      evidenceLevel: 'L3',
      methodology: 'Football Dixon-Coles Bivariate Poisson + Elo Rating & Home/Away Split Model',
      decisionReason: 'High variance note',
      modelEvaluation: {
        sport: 'Football',
        competition: 'England: Premier League',
        fixtureKey: '2099-12-20::football::arsenal::chelsea',
        market: 'Match Result (1X2)',
        selection: 'Arsenal Win (1)',
        modelProbability: 0.72,
        sourcePublishedProbability: 0.70,
        bookmakerImpliedProbability: 0.526,
        modelVersion: ACTIVE_MODEL_VERSION,
        validationStatus: 'PRODUCTION_READY',
        dataQuality: 'COMPLETE',
        dataFreshness: {
          provider: 'ESPN Free Public Scoreboard',
          fetchedAt: '2099-12-20T08:50:00.000Z',
          isFresh: true,
        },
        estimatedUncertainty: 0.03,
        settlementSupport: 'SUPPORTED',
        settlementSupportReason: '90m standard settlement.',
        eligibilityOrRestrictionReason: 'Eligible.',
      },
    }),
    oddsSnapshot: makeSnapshot(1.90),
    now: FUTURE_NOW,
  });
  assert.equal(tierARiskyDecision.ok, true);
  assert.equal(tierARiskyDecision.qualificationTier, 'TIER_A');
});

test('quantModels.ts no longer contains hard-coded football/basketball/ice hockey sport list', () => {
  const src = fs.readFileSync('server/engine/quantModels.ts', 'utf8');
  assert.equal(
    /\['football',\s*'basketball',\s*'ice hockey'\]\.includes\(sportLow\)/i.test(src),
    false,
    'quantModels.ts must not hard-code the sport validation list'
  );
});
