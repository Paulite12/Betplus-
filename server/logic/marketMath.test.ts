import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateExpectedValue,
  calculateImpliedProbability,
  canonicalFixtureKey,
  classifyConfidenceAndDecision,
  formatLagosDisplayDate,
  isValidDateKey,
  isFixtureAlreadyStarted,
  normalizeMarketAndSelection,
  normalizeSport,
  resolveSelectionSide,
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
  assert.equal(normalizeSport(undefined, 'NCAA Football', 'USA'), 'American Football');
  assert.equal(normalizeSport(undefined, 'NCAA', 'USA'), 'Unknown');
  assert.equal(normalizeSport(undefined, 'Daily Football Tips', 'England: Championship'), 'Football');
  assert.equal(normalizeSport(undefined, 'Home Wins', 'Spain: LaLiga'), 'Football');
  assert.equal(normalizeSport(undefined, 'Tips', 'Belgium: Jupiler Pro League'), 'Football');
  assert.equal(normalizeSport(undefined, 'Tips', 'Romania: Superliga'), 'Football');
  assert.equal(normalizeSport(undefined, 'Tips', 'Greece: Super League'), 'Football');
  assert.equal(normalizeSport(undefined, 'Tips', 'Germany: 3. Liga'), 'Football');
  assert.equal(normalizeSport(undefined, 'Tips', 'Bolivia: Division Profesional'), 'Football');
  assert.equal(normalizeSport(undefined, 'Franklin Cup', 'Unknown league'), 'Unknown');
  assert.equal(normalizeSport(undefined, 'Daily odds', 'Unknown competition'), 'Unknown');

  const m1 = normalizeMarketAndSelection('Over 1.5 Goals', 'Over 1.5', 'Arsenal', 'Chelsea');
  const m2 = normalizeMarketAndSelection('1X', 'Double Chance', 'Arsenal', 'Chelsea');
  const m3 = normalizeMarketAndSelection(
    'Italy U19 W and Over 1.5 Goals',
    'Daily Tips',
    'Israel U19 W',
    'Italy U19 W'
  );
  const csParen = normalizeMarketAndSelection('Correct Score (1-3)', 'Correct Score', 'Parma', 'Fiorentina');
  assert.equal(csParen.market, 'Correct Score');
  assert.equal(csParen.normalizedSelection, '1-3');
  const dc12Named = normalizeMarketAndSelection('Lyon or Marseille', 'Double Chance', 'Lyon', 'Marseille');
  assert.equal(dc12Named.market, 'Double Chance');
  assert.equal(dc12Named.normalizedSelection, '12 (Lyon or Marseille)');
  assert.equal(m1.market, 'Over 1.5 Goals');
  const firstHalf = normalizeMarketAndSelection('Over 1.5 Goals', '1st Half Goals', 'Arsenal', 'Chelsea');
  assert.equal(firstHalf.market, '1st Half Over 1.5 Goals');
  assert.equal(firstHalf.normalizedSelection, 'Over 1.5 Goals');
  const secondHalf = normalizeMarketAndSelection('Under 0.5 Goals', 'Second Half Goals', 'Arsenal', 'Chelsea');
  assert.equal(secondHalf.market, '2nd Half Under 0.5 Goals');
  assert.equal(m2.market, 'Double Chance');
  assert.equal(m3.normalizedSelection, 'Italy U19 W Win & Over 1.5');
  assert.notEqual(m1.market, m2.market);

  const key1 = canonicalFixtureKey('2026-12-03', 'Football', 'FC Arsenal', 'Chelsea FC');
  const key2 = canonicalFixtureKey('2026-12-03', 'Football', 'Arsenal', 'Chelsea');
  assert.equal(key1, key2);

  // Expanded sport & market normalization checks
  assert.equal(normalizeSport(undefined, 'Dota 2 Predictions', 'DreamLeague'), 'Esports');
  assert.equal(normalizeSport(undefined, 'Field Hockey Tips', 'FIH Pro League'), 'Field Hockey');
  assert.equal(normalizeSport(undefined, 'Rugby Union', 'Six Nations'), 'Rugby');
  assert.equal(normalizeSport(undefined, 'Baseball Picks', 'USA: MLB'), 'Baseball');

  const runLine = normalizeMarketAndSelection('Yankees -1.5', 'Run Line', 'Yankees', 'Red Sox');
  assert.equal(runLine.market, 'Handicap');
  assert.equal(runLine.normalizedSelection, 'Yankees -1.5');

  const puckLine = normalizeMarketAndSelection('Oilers -1.5', 'Puck Line', 'Oilers', 'Sharks');
  assert.equal(puckLine.market, 'Handicap');
  assert.equal(puckLine.normalizedSelection, 'Oilers -1.5');

  const ouSets = normalizeMarketAndSelection('Over 2.5 Sets', 'Sets Total', 'Sinner', 'Fritz');
  assert.equal(ouSets.market, 'Over 2.5 Sets');
  const ouMaps = normalizeMarketAndSelection('Over 2.5 Maps', 'Maps', 'Liquid', 'Tundra');
  assert.equal(ouMaps.market, 'Over 2.5 Maps');
});

test('resolveSelectionSide disambiguates overlapping team names accurately', () => {
  assert.equal(resolveSelectionSide('Inter Miami Win (2)', 'Inter', 'Inter Miami'), 'away');
  assert.equal(resolveSelectionSide('Inter Win (1)', 'Inter', 'Inter Miami'), 'home');
  assert.equal(
    resolveSelectionSide('Manchester United Win (2)', 'Manchester City', 'Manchester United'),
    'away'
  );
  assert.equal(resolveSelectionSide('Home DNB', 'Real Madrid', 'Barcelona'), 'home');
  assert.equal(resolveSelectionSide('Away Win', 'Real Madrid', 'Barcelona'), 'away');
});

test('date-key validation rejects impossible calendar dates', () => {
  assert.equal(isValidDateKey('2026-12-12'), true);
  assert.equal(isValidDateKey('2024-02-29'), true);
  assert.equal(isValidDateKey('2025-02-29'), false);
  assert.equal(isValidDateKey('2026-04-31'), false);
  assert.equal(isValidDateKey('2026-13-01'), false);
  assert.equal(isValidDateKey('2026-00-10'), false);
  assert.equal(isValidDateKey('2026-1-01'), false);
  assert.equal(isValidDateKey('not-a-date'), false);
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

  const unsupportedLowEdge = classifyConfidenceAndDecision({
    estimatedProbability: 0.53,
    expectedValue: -0.01,
    evidenceStrength: 0.65,
    hasConflict: false,
    isStaleOrInvalid: false,
    hasCompleteStatisticalData: true,
    marketImpliedProbability: 0.54,
  });
  assert.equal(unsupportedLowEdge.confidence, 'HIGH RISK');
  assert.equal(unsupportedLowEdge.decision, 'RISKY');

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

  const unsupportedMarket = classifyConfidenceAndDecision({
    estimatedProbability: 0.90,
    expectedValue: 0.20,
    evidenceStrength: 0.90,
    hasConflict: false,
    isStaleOrInvalid: false,
    hasCompleteStatisticalData: true,
    hasMarketModelCoverage: false,
    marketImpliedProbability: 0.70,
  });
  assert.equal(unsupportedMarket.confidence, 'SOURCE ONLY');
  assert.equal(unsupportedMarket.decision, 'SOURCE_ONLY');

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

  // Tennis retirement -> RESULT UNCONFIRMED (bookmaker retirement rules vary)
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
    'RESULT UNCONFIRMED'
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

  // Period/quarter/F5/single-map selections must preserve period markers and never leak to full-match O/U
  const f5Runs = normalizeMarketAndSelection('F5 Over 4.5 Runs', 'Baseball', 'Yankees', 'Red Sox');
  assert.equal(f5Runs.market, 'First 5 Innings Over 4.5 Runs');
  const q1Pts = normalizeMarketAndSelection('Over 54.5 Points', '1st Quarter Totals', 'Celtics', 'Heat');
  assert.equal(q1Pts.market, '1st Quarter Over 54.5 Points');
  const bballBareTotal = normalizeMarketAndSelection('Over 221.5', 'Basketball', 'Celtics', 'Heat');
  assert.equal(bballBareTotal.market, 'Over 221.5 Points');
  assert.equal(
    settlePredictionMarket({
      market: f5Runs.market,
      selection: f5Runs.normalizedSelection,
      homeTeam: 'Yankees',
      awayTeam: 'Red Sox',
      homeScore: 6,
      awayScore: 3,
      sport: 'Baseball',
    }).status,
    'RESULT UNCONFIRMED'
  );
});
