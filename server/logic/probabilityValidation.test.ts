import test from 'node:test';
import assert from 'node:assert/strict';
import { assessEmpiricalValidationStatus } from '../engine/modelCoverageMatrix';
import {
  buildBinaryComplement,
  normalizeOutcomeDistribution,
  normalizeScorelineMatrix,
  separateProbabilitySources,
  validateOutcomeDistribution,
  validateProbability,
} from './probabilityValidation';

test('validateProbability enforces finite numbers within [0, 1]', () => {
  assert.equal(validateProbability(0.625).valid, true);
  assert.equal(validateProbability(NaN).valid, false);
  assert.equal(validateProbability(Infinity).valid, false);
  assert.equal(validateProbability(-0.01).valid, false);
  assert.equal(validateProbability(1.01).valid, false);
});

test('normalizeOutcomeDistribution enforces bounds AND strict sum = 1.0 ± 1e-4', () => {
  const skewed = normalizeOutcomeDistribution(
    { home: 0.99, draw: 0.005, away: 0.005 },
    { minProb: 0.03, maxProb: 0.93, decimals: 4 }
  );
  assert.ok(skewed);
  assert.ok(skewed.home <= 0.93);
  assert.ok(skewed.draw >= 0.03 && skewed.away >= 0.03);
  const check = validateOutcomeDistribution(skewed);
  assert.equal(check.valid, true, check.reason);
  assert.ok(Math.abs(skewed.home + skewed.draw + skewed.away - 1) <= 1e-4);

  const binary = buildBinaryComplement(0.995, { minProb: 0.05, maxProb: 0.95, decimals: 4 });
  assert.ok(binary);
  assert.equal(binary[0], 0.95);
  assert.equal(binary[1], 0.05);
  assert.ok(Math.abs(binary[0] + binary[1] - 1) <= 1e-4);
});

test('normalizeScorelineMatrix scales any positive grid to sum = 1.0', () => {
  const res = normalizeScorelineMatrix([
    [1.2, 0.8],
    [0.6, 0.4],
  ]);
  assert.ok(res);
  assert.ok(Math.abs(res.totalSum - 1) <= 1e-5);
});

test('separateProbabilitySources keeps model, source, and bookmaker probabilities cleanly isolated', () => {
  const triplet = separateProbabilitySources({
    modelProbability: null,
    sourcePublishedProbability: 0.88,
    bookmakerImpliedProbability: 0.72,
  });
  assert.equal(triplet.modelProbability, null);
  assert.equal(triplet.sourcePublishedProbability, 0.88);
  assert.equal(triplet.bookmakerImpliedProbability, 0.72);
});

test('high output probability never upgrades an unvalidated or undersampled model to VALIDATED', () => {
  const smallSample = assessEmpiricalValidationStatus({
    sport: 'Tennis',
    settledSampleSize: 12,
    brierScore: 0.14,
    logLoss: 0.45,
    hasLiveStatsFeed: true,
    settlementSupport: 'PARTIAL',
  });
  assert.equal(smallSample.meetsSampleThreshold, false);
  assert.notEqual(smallSample.empiricalStatus, 'VALIDATED');

  const noLiveFeed = assessEmpiricalValidationStatus({
    sport: 'Handball',
    settledSampleSize: 80,
    brierScore: 0.16,
    logLoss: 0.48,
    hasLiveStatsFeed: false,
    settlementSupport: 'PARTIAL',
  });
  assert.equal(noLiveFeed.empiricalStatus, 'SOURCE_ONLY');

  const calibratedFootball = assessEmpiricalValidationStatus({
    sport: 'Football',
    settledSampleSize: 45,
    brierScore: 0.18,
    logLoss: 0.54,
    hasLiveStatsFeed: true,
    settlementSupport: 'SUPPORTED',
  });
  assert.equal(calibratedFootball.meetsSampleThreshold, true);
  assert.equal(calibratedFootball.empiricalStatus, 'PRODUCTION_READY');
});
