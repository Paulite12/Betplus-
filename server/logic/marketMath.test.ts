import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateExpectedValue,
  calculateImpliedProbability,
  canonicalFixtureKey,
  classifyConfidenceAndDecision,
  formatLagosDisplayDate,
  isFixtureAlreadyStarted,
  normalizeMarketAndSelection,
  normalizeSport,
  settlePredictionMarket,
} from './marketMath';

test('implied probability and expected value calculations', () => {
  assert.equal(calculateImpliedProbability(2.0), 0.5);
  assert.equal(calculateImpliedProbability(1.25), 0.8);
  assert.equal(calculateImpliedProbability(null), null);
  assert.equal(calculateExpectedValue(0.6, 2.0), 0.2);
  assert.equal(calculateExpectedValue(0.4, 2.0), -0.2);
});

test('sport and market normalization preserve distinct markets', () => {
  assert.equal(normalizeSport(undefined, 'Free Basketball Tips', 'Lithuania: NKL'), 'Basketball');
  assert.equal(normalizeSport(undefined, 'Daily Table Tennis Prediction', 'TT Cup'), 'Table Tennis');
  assert.equal(normalizeSport(undefined, 'Free Ice Hockey Prediction', 'Russia: KHL'), 'Ice Hockey');
  // Football fixtures promoted onto Basketball/Tennis/Hockey pages must normalize as Football
  assert.equal(
    normalizeSport(undefined, 'Free Basketball Tips Today', 'England: Premier League'),
    'Football'
  );
  assert.equal(normalizeSport(undefined, 'Free Hockey Tips', 'Spain: La Liga'), 'Football');
  assert.equal(normalizeSport(undefined, 'Free Hockey Tips', 'England: Championship'), 'Football');

  const m1 = normalizeMarketAndSelection('Over 1.5 Goals', 'Over 1.5', 'Arsenal', 'Chelsea');
  const m2 = normalizeMarketAndSelection('1X', 'Double Chance', 'Arsenal', 'Chelsea');
  const m3 = normalizeMarketAndSelection(
    'Italy U19 W and Over 1.5 Goals',
    'Daily Tips',
    'Israel U19 W',
    'Italy U19 W'
  );
  const m4 = normalizeMarketAndSelection('Home/Away', 'Ice Hockey', 'Trinec', 'Sparta Prague', 'Ice Hockey');
  const m5 = normalizeMarketAndSelection('Draw/Away', 'Ice Hockey', 'Kometa', 'Pardubice', 'Ice Hockey');
  const m6 = normalizeMarketAndSelection('Over 131.5', 'Basketball', 'Duke', 'NC State', 'Basketball');
  const m7 = normalizeMarketAndSelection('Over 3.5', 'Volleyball', 'Modena', 'Trentino', 'Volleyball');
  assert.equal(m1.market, 'Over 1.5 Goals');
  assert.equal(m2.market, 'Double Chance');
  assert.equal(m3.normalizedSelection, 'Italy U19 W Win & Over 1.5');
  assert.equal(m4.market, 'Double Chance');
  assert.equal(m4.normalizedSelection, '12 (Trinec or Sparta Prague)');
  assert.equal(m5.market, 'Double Chance');
  assert.equal(m5.normalizedSelection, 'X2 (Draw or Pardubice)');
  assert.equal(m6.market, 'Over 131.5 Points');
  assert.equal(m7.market, 'Over 3.5 Sets');
  assert.notEqual(m1.market, m2.market);

  const key1 = canonicalFixtureKey('2026-12-03', 'Football', 'FC Arsenal', 'Chelsea FC');
  const key2 = canonicalFixtureKey('2026-12-03', 'Football', 'Arsenal', 'Chelsea');
  assert.equal(key1, key2);
  assert.equal(
    canonicalFixtureKey('2026-12-08', 'Football', 'Manchester Utd', 'RB Leipzig'),
    canonicalFixtureKey('2026-12-08', 'Football', 'Manchester United', 'RB Leipzig')
  );
});

test('date & kickoff validation flags past events', () => {
  assert.equal(formatLagosDisplayDate('2026-12-03'), 'THURSDAY, DECEMBER 3, 2026');
  assert.equal(isFixtureAlreadyStarted('2026-12-02', '21:00', '2026-12-03', 8 * 60), true);
  assert.equal(isFixtureAlreadyStarted('2026-12-03', '14:00', '2026-12-03', 7 * 60), false);
  assert.equal(isFixtureAlreadyStarted('2026-12-03', '07:00', '2026-12-03', 7 * 60 + 25), true);
});

test('5-tier confidence classification evaluates evidence, completeness, EV, and conflicts without rigid 85% cutoff', () => {
  // VERY STRONG: strong evidence-backed probability (>= 78%) without requiring rigid 85%
  const veryStrong = classifyConfidenceAndDecision({
    estimatedProbability: 0.81,
    expectedValue: 0.03,
    evidenceStrength: 0.74,
    hasConflict: false,
    isStaleOrInvalid: false,
    hasCompleteStatisticalData: true,
    marketImpliedProbability: 0.75,
  });
  assert.equal(veryStrong.confidence, 'VERY STRONG');
  assert.equal(veryStrong.decision, 'PUBLISHED');

  // STRONG: solid probability (>= 66%) and strong evidence
  const strong = classifyConfidenceAndDecision({
    estimatedProbability: 0.72,
    expectedValue: 0.02,
    evidenceStrength: 0.65,
    hasConflict: false,
    isStaleOrInvalid: false,
    hasCompleteStatisticalData: true,
    marketImpliedProbability: 0.68,
  });
  assert.equal(strong.confidence, 'STRONG');
  assert.equal(strong.decision, 'PUBLISHED');

  // MODERATE: justified probability (>= 56%) or value-supported (>= 50% with +3% EV)
  const moderate = classifyConfidenceAndDecision({
    estimatedProbability: 0.61,
    expectedValue: 0.01,
    evidenceStrength: 0.55,
    hasConflict: false,
    isStaleOrInvalid: false,
    hasCompleteStatisticalData: true,
    marketImpliedProbability: 0.58,
  });
  assert.equal(moderate.confidence, 'MODERATE');
  assert.equal(moderate.decision, 'PUBLISHED');

  const moderateValue = classifyConfidenceAndDecision({
    estimatedProbability: 0.52,
    expectedValue: 0.04,
    evidenceStrength: 0.55,
    hasConflict: false,
    isStaleOrInvalid: false,
    hasCompleteStatisticalData: true,
    marketImpliedProbability: 0.48,
  });
  assert.equal(moderateValue.confidence, 'MODERATE');
  assert.equal(moderateValue.decision, 'PUBLISHED');

  // HIGH RISK: coin-flip without EV edge, unresolved conflict, or thin evidence
  const coinFlipNoEdge = classifyConfidenceAndDecision({
    estimatedProbability: 0.52,
    expectedValue: -0.02,
    evidenceStrength: 0.58,
    hasConflict: false,
    isStaleOrInvalid: false,
    hasCompleteStatisticalData: true,
    marketImpliedProbability: 0.52,
  });
  assert.equal(coinFlipNoEdge.confidence, 'HIGH RISK');
  assert.equal(coinFlipNoEdge.decision, 'RISKY');

  const conflicting = classifyConfidenceAndDecision({
    estimatedProbability: 0.76,
    expectedValue: 0.1,
    evidenceStrength: 0.75,
    hasConflict: true,
    isStaleOrInvalid: false,
    hasCompleteStatisticalData: true,
    marketImpliedProbability: 0.68,
  });
  assert.equal(conflicting.confidence, 'HIGH RISK');
  assert.equal(conflicting.decision, 'RISKY');

  const thinEvidence = classifyConfidenceAndDecision({
    estimatedProbability: 0.72,
    expectedValue: 0.04,
    evidenceStrength: 0.38,
    hasConflict: false,
    isStaleOrInvalid: false,
    hasCompleteStatisticalData: false,
    marketImpliedProbability: 0.68,
  });
  assert.equal(thinEvidence.confidence, 'HIGH RISK');
  assert.equal(thinEvidence.decision, 'RISKY');

  // REJECTED: low probability, deep negative EV, stale event, or AI forceReject
  const lowProb = classifyConfidenceAndDecision({
    estimatedProbability: 0.39,
    expectedValue: 0.02,
    evidenceStrength: 0.6,
    hasConflict: false,
    isStaleOrInvalid: false,
    hasCompleteStatisticalData: true,
    marketImpliedProbability: 0.38,
  });
  assert.equal(lowProb.confidence, 'REJECTED');
  assert.equal(lowProb.decision, 'REJECTED');

  const badEv = classifyConfidenceAndDecision({
    estimatedProbability: 0.68,
    expectedValue: -0.14,
    evidenceStrength: 0.65,
    hasConflict: false,
    isStaleOrInvalid: false,
    hasCompleteStatisticalData: true,
    marketImpliedProbability: 0.78,
  });
  assert.equal(badEv.confidence, 'REJECTED');
  assert.equal(badEv.decision, 'REJECTED');
});

test('exact market settlement settles Over 1.5, Under 2.5, Double Chance, BTTS, Handicap, and Postponed', () => {
  // Over 1.5 goals: 2-0 -> WON; 1-0 -> LOST
  assert.equal(
    settlePredictionMarket({
      market: 'Over 1.5 Goals',
      selection: 'Over 1.5 Goals',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      homeScore: 2,
      awayScore: 0,
    }).status,
    'WON'
  );
  assert.equal(
    settlePredictionMarket({
      market: 'Over 1.5 Goals',
      selection: 'Over 1.5 Goals',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      homeScore: 1,
      awayScore: 0,
    }).status,
    'LOST'
  );

  // Under 2.5 goals: 1-1 -> WON; 2-1 -> LOST
  assert.equal(
    settlePredictionMarket({
      market: 'Under 2.5 Goals',
      selection: 'Under 2.5 Goals',
      homeTeam: 'Roma',
      awayTeam: 'Lazio',
      homeScore: 1,
      awayScore: 1,
    }).status,
    'WON'
  );
  assert.equal(
    settlePredictionMarket({
      market: 'Under 2.5 Goals',
      selection: 'Under 2.5 Goals',
      homeTeam: 'Roma',
      awayTeam: 'Lazio',
      homeScore: 2,
      awayScore: 1,
    }).status,
    'LOST'
  );

  // Double Chance 1X on 0-0 draw -> WON
  assert.equal(
    settlePredictionMarket({
      market: 'Double Chance',
      selection: '1X (Tottenham or Draw)',
      homeTeam: 'Tottenham',
      awayTeam: 'Fulham',
      homeScore: 0,
      awayScore: 0,
    }).status,
    'WON'
  );

  // Handicap +13.5 on Away team losing by 10 -> WON
  assert.equal(
    settlePredictionMarket({
      market: 'Handicap',
      selection: 'Mazeikiai +13.5',
      homeTeam: 'Vytis VDU',
      awayTeam: 'Mazeikiai',
      homeScore: 85,
      awayScore: 75,
    }).status,
    'WON'
  );

  // Postponed -> POSTPONED
  assert.equal(
    settlePredictionMarket({
      market: 'Match Winner',
      selection: 'Arsenal Win (1)',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      homeScore: null,
      awayScore: null,
      eventState: 'POSTPONED',
    }).status,
    'POSTPONED'
  );

  // Tennis retirement -> VOID
  assert.equal(
    settlePredictionMarket({
      market: 'Match Winner',
      selection: 'Alcaraz Win (1)',
      homeTeam: 'Alcaraz',
      awayTeam: 'Sinner',
      homeScore: 1,
      awayScore: 0,
      eventState: 'RETIRED',
      sport: 'Tennis',
    }).status,
    'VOID'
  );
});

test('prop markets do not misclassify as Match Winner and enforce exact settlement requirements', () => {
  const winEitherHalf = normalizeMarketAndSelection(
    'Arsenal Win Either Half',
    'Match Props',
    'Arsenal',
    'Chelsea'
  );
  assert.equal(winEitherHalf.market, 'Win Either Half');
  assert.equal(winEitherHalf.normalizedSelection, 'Arsenal Win Either Half');

  // Full-time only score cannot confirm Win Either Half -> RESULT UNCONFIRMED
  assert.equal(
    settlePredictionMarket({
      market: 'Win Either Half',
      selection: 'Arsenal to Win Either Half',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      homeScore: 2,
      awayScore: 1,
    }).status,
    'RESULT UNCONFIRMED'
  );

  // Draw No Bet settles VOID on draw, WON on team win, LOST on team loss
  const dnbNorm = normalizeMarketAndSelection('Home DNB', 'Draw No Bet', 'Arsenal', 'Chelsea');
  assert.equal(dnbNorm.market, 'Draw No Bet');
  assert.equal(
    settlePredictionMarket({
      market: 'Draw No Bet',
      selection: dnbNorm.normalizedSelection,
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      homeScore: 1,
      awayScore: 1,
    }).status,
    'VOID'
  );
  assert.equal(
    settlePredictionMarket({
      market: 'Draw No Bet',
      selection: dnbNorm.normalizedSelection,
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      homeScore: 2,
      awayScore: 1,
    }).status,
    'WON'
  );

  // Win to Nil
  assert.equal(
    settlePredictionMarket({
      market: 'Win to Nil',
      selection: 'Arsenal Win to Nil',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      homeScore: 2,
      awayScore: 0,
    }).status,
    'WON'
  );
  assert.equal(
    settlePredictionMarket({
      market: 'Win to Nil',
      selection: 'Arsenal Win to Nil',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      homeScore: 2,
      awayScore: 1,
    }).status,
    'LOST'
  );

  // Win Either Half settles accurately when periodScores are verified
  assert.equal(
    settlePredictionMarket({
      market: 'Win Either Half',
      selection: 'Tottenham Win Either Half',
      homeTeam: 'Tottenham',
      awayTeam: 'Fulham',
      homeScore: 1,
      awayScore: 1,
      periodScores: [
        { home: 0, away: 1 },
        { home: 1, away: 0 },
      ],
    }).status,
    'WON'
  );
  assert.equal(
    settlePredictionMarket({
      market: 'Set Betting',
      selection: 'Nadal to Win a Set',
      homeTeam: 'Nadal',
      awayTeam: 'Zverev',
      homeScore: 1,
      awayScore: 2,
      sport: 'Tennis',
    }).status,
    'WON'
  );
});
