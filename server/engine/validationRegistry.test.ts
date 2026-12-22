import test from 'node:test';
import assert from 'node:assert/strict';
import {
  auditEmpiricalValidationCandidate,
  evaluateValidationRecord,
  resolveCompetitionGroupScope,
  setRuntimeValidationEvidence,
} from './validationRegistry';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';

test('evaluateValidationRecord enforces per-(sport, competitionGroup, marketFamily, modelVersion) granularity', () => {
  // Stage 4.4: real production backtestEvidence.json holds all families at TESTED
  // because none currently match/beat the de-vigged closing-odds baseline.
  const fb1x2 = evaluateValidationRecord({
    sport: 'Football',
    competition: 'England: Premier League',
    market: 'Match Result (1X2)',
    selection: 'Arsenal Win (1)',
  });
  assert.equal(fb1x2.deskPublishAllowed, false);
  assert.equal(fb1x2.status, 'TESTED');
  assert.ok((fb1x2.evidence?.sampleSize ?? 0) >= 30);

  const nbaMl = evaluateValidationRecord({
    sport: 'Basketball',
    competition: 'USA: NBA',
    market: 'Match Winner (incl. OT)',
    selection: 'Boston Celtics Win',
  });
  assert.equal(nbaMl.deskPublishAllowed, false);
  assert.equal(nbaMl.status, 'TESTED');

  const nhlMl = evaluateValidationRecord({
    sport: 'Ice Hockey',
    competition: 'USA: NHL',
    market: 'Match Winner (incl. OT)',
    selection: 'Edmonton Oilers Win',
  });
  assert.equal(nhlMl.deskPublishAllowed, false);
  assert.equal(nhlMl.status, 'TESTED');

  // Markets held at TESTED due to negative/insufficient backtest skill or Stage 5 settlement holds
  const fbBtts = evaluateValidationRecord({
    sport: 'Football',
    competition: 'England: Premier League',
    market: 'Both Teams To Score',
    selection: 'BTTS Yes (GG)',
  });
  assert.equal(fbBtts.deskPublishAllowed, false);
  assert.equal(fbBtts.status, 'TESTED');

  const nhlTotals = evaluateValidationRecord({
    sport: 'Ice Hockey',
    competition: 'USA: NHL',
    market: 'Total Goals O/U',
    selection: 'Over 5.5 Goals',
  });
  assert.equal(nhlTotals.deskPublishAllowed, false);
  assert.equal(nhlTotals.status, 'TESTED');

  const nhlHcap = evaluateValidationRecord({
    sport: 'Ice Hockey',
    competition: 'USA: NHL',
    market: 'Handicap',
    selection: 'Edmonton Oilers -1.5',
  });
  assert.equal(nhlHcap.deskPublishAllowed, false);
  assert.equal(nhlHcap.status, 'TESTED');

  // Football BTTS & Result has settlementConfirmed=false -> cannot be published
  const bttsResult = evaluateValidationRecord({
    sport: 'Football',
    competition: 'England: Premier League',
    market: 'BTTS & Result',
    selection: 'Home & Yes',
  });
  assert.equal(bttsResult.deskPublishAllowed, false);
  assert.equal(bttsResult.settlementConfirmed, false);
});

test('non-NBA / non-NHL competitions and unknown/unsupported sports fail closed', () => {
  const wnba = evaluateValidationRecord({
    sport: 'Basketball',
    competition: 'USA: WNBA',
    market: 'Match Winner (incl. OT)',
    selection: 'New York Liberty Win',
  });
  assert.equal(wnba.deskPublishAllowed, false);
  assert.equal(wnba.status, 'TESTED');

  const gLeague = resolveCompetitionGroupScope('Basketball', 'NBA G League');
  assert.equal(gLeague.inModelScope, false);
  assert.equal(gLeague.fallbackStatus, 'SOURCE_ONLY');

  const khl = evaluateValidationRecord({
    sport: 'Ice Hockey',
    competition: 'Russia: KHL',
    market: 'Match Winner (incl. OT)',
    selection: 'SKA Win',
  });
  assert.equal(khl.deskPublishAllowed, false);
  assert.equal(khl.status, 'TESTED');

  const badminton = evaluateValidationRecord({
    sport: 'Badminton',
    competition: 'BWF World Tour',
    market: 'Match Winner',
    selection: 'Player A',
  });
  assert.equal(badminton.deskPublishAllowed, false);
  assert.equal(badminton.status, 'UNSUPPORTED');

  const staleVer = evaluateValidationRecord({
    sport: 'Football',
    competition: 'England: Premier League',
    market: 'Match Result (1X2)',
    selection: 'Arsenal Win',
    modelVersion: 'v0.0.0-legacy',
  });
  assert.equal(staleVer.deskPublishAllowed, false);
  assert.equal(staleVer.status, 'TESTED');
});

test('auditEmpiricalValidationCandidate refuses VALIDATED label without sample size, live feed, settlement, and calibration', () => {
  const lowN = auditEmpiricalValidationCandidate({
    sport: 'Tennis',
    competition: 'ATP Tour',
    market: 'Match Winner',
    settledSampleSize: 12,
    brierScore: 0.19,
    logLoss: 0.55,
    hasLiveStatsFeed: true,
    settlementSupport: 'SUPPORTED',
  });
  assert.equal(lowN.empiricalStatus, 'TESTED');
  assert.equal(lowN.meetsSampleThreshold, false);

  const badBrier = auditEmpiricalValidationCandidate({
    sport: 'Football',
    competition: 'England: Premier League',
    market: 'Match Result (1X2)',
    settledSampleSize: 120,
    brierScore: 0.31,
    logLoss: 0.85,
    hasLiveStatsFeed: true,
    settlementSupport: 'SUPPORTED',
  });
  assert.equal(badBrier.empiricalStatus, 'TESTED');

  // Verify runtime evidence override never grants VALIDATED when sample < 30 or skill <= 0
  setRuntimeValidationEvidence([
    {
      sport: 'Tennis',
      competitionGroup: 'ATP Tour',
      marketFamily: 'Match Winner',
      modelVersion: ACTIVE_MODEL_VERSION,
      datasetSource: 'Synthetic Unit Test',
      sampleSize: 20,
      brierScore: 0.18,
      logLoss: 0.54,
      ece: 0.02,
      baselineBrier: 0.22,
      skillVsBaseline: 0.15,
      validationStatus: 'VALIDATED',
      settlementConfirmed: true,
      evaluatedAt: '2026-12-17T00:00:00.000Z',
      missingEvidenceSummary: 'Synthetic small sample',
      calibrationBins: [],
    },
  ]);
  const blockedOverride = evaluateValidationRecord({
    sport: 'Tennis',
    competition: 'ATP Tour',
    market: 'Match Winner',
    selection: 'Alcaraz Win',
  });
  assert.equal(blockedOverride.deskPublishAllowed, false);
  setRuntimeValidationEvidence([]);
});
