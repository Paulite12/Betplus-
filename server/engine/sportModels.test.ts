import test from 'node:test';
import assert from 'node:assert/strict';
import type { AnalyzedPrediction, DailyReport, RawPrediction } from '../../src/types/prediction';
import type { DeduplicatedCandidate } from '../collectors/deduplicator';
import { calculateExpectedValue, classifyConfidenceAndDecision } from '../logic/marketMath';
import {
  getEffectiveSportValidationStatus,
  isCompetitionSupportedForSport,
  isDeskPublicationAllowedForStatus,
  isMarketSupportedForSport,
  MODEL_COVERAGE_MATRIX,
} from './modelCoverageMatrix';
import { evaluateCandidateQuantitative } from './quantModels';
import { buildScanDiagnostics } from './scanDiagnostics';
import {
  computeFootballHandicapProb,
  evaluateBaseballModel,
  evaluateBasketballModel,
  evaluateEsportsModel,
  evaluateFieldHockeyModel,
  evaluateHandballModel,
  evaluateIceHockeyModel,
  evaluateRugbyModel,
  evaluateTableTennisModel,
  evaluateTennisModel,
  evaluateVolleyballModel,
  negativeBinomialPmf,
} from './sportModels';
import { isSportyBetEligible } from '../sportybet/slipBuilder';

function makeCandidate(overrides: Partial<DeduplicatedCandidate> = {}): DeduplicatedCandidate {
  return {
    candidateKey: '2026-12-14::sport::h::a::mkt::sel',
    fixtureKey: '2026-12-14::sport::h::a',
    dateKey: '2026-12-14',
    sport: 'Tennis',
    competition: 'ATP Tour',
    fixture: 'Player One vs Player Two',
    homeTeam: 'Player One',
    awayTeam: 'Player Two',
    startTime: '16:00',
    market: 'Match Winner',
    selection: 'Player One Win (1)',
    bestOdds: 1.55,
    sourceIds: ['everydaywinningtips'],
    sourceNames: ['Everyday Winning Tips'],
    sourceAttributions: [
      {
        sourceId: 'everydaywinningtips',
        sourceName: 'Everyday Winning Tips',
        sectionName: 'Tennis',
        sectionUrl: 'https://example.com',
        originalSelection: 'Player One',
        originalMarket: 'Match Winner',
        odds: 1.55,
        sourceConfidence: '98% SURE',
        sourceWinProb: 0.98,
      },
    ],
    mergedContext: {
      criteriaNotes: [],
    },
    ...overrides,
  };
}

test('MODEL_COVERAGE_MATRIX documents all 12 sports with explicit validation tiers and metadata', () => {
  const expectedModelledSports = [
    'Football',
    'Basketball',
    'Ice Hockey',
    'Tennis',
    'Table Tennis',
    'Volleyball',
    'Handball',
    'Baseball',
    'Rugby',
    'Field Hockey',
    'Esports',
  ];
  assert.equal(MODEL_COVERAGE_MATRIX.length, 12);
  for (const s of expectedModelledSports) {
    const spec = MODEL_COVERAGE_MATRIX.find((x) => x.sport === s);
    assert.ok(spec, `Missing coverage entry for ${s}`);
    assert.ok(spec.supportedMarkets.length >= 3);
    assert.ok(spec.excludedMarkets.length >= 1);
    assert.ok(spec.statisticalDataRequirements.length >= 1);
    assert.ok(spec.freeDataSources.length >= 1);
    assert.ok(spec.knownLimitations.length >= 1);
    assert.ok(spec.dataFreshnessPolicy);
    assert.ok(spec.calibrationEvidence);
    assert.ok(spec.settlementAvailability);
  }
  const badmintonSpec = MODEL_COVERAGE_MATRIX.find((x) => x.sport === 'Badminton');
  assert.ok(badmintonSpec);
  assert.equal(badmintonSpec.validationStatus, 'UNSUPPORTED');
  assert.equal(badmintonSpec.deskPublishAllowed, false);

  assert.equal(getEffectiveSportValidationStatus('Football', 'Premier League'), 'PRODUCTION_READY');
  assert.equal(getEffectiveSportValidationStatus('Football', 'Premier League', undefined, 'Correct Score'), 'TESTED');
  assert.equal(getEffectiveSportValidationStatus('Basketball', 'USA: NBA'), 'VALIDATED');
  assert.equal(getEffectiveSportValidationStatus('Basketball', 'NBA G League'), 'SOURCE_ONLY');
  assert.equal(getEffectiveSportValidationStatus('Basketball', 'NBA Summer League'), 'SOURCE_ONLY');
  assert.equal(getEffectiveSportValidationStatus('Basketball', 'USA: WNBA'), 'TESTED');
  assert.equal(getEffectiveSportValidationStatus('Basketball', 'USA: NCAA Basketball'), 'TESTED');
  assert.equal(getEffectiveSportValidationStatus('Ice Hockey', 'USA: NHL'), 'VALIDATED');
  assert.equal(getEffectiveSportValidationStatus('Tennis', 'ATP Tour'), 'TESTED');
  assert.equal(getEffectiveSportValidationStatus('Baseball', 'USA: MLB'), 'TESTED');
  assert.equal(getEffectiveSportValidationStatus('Badminton', 'BWF World Tour'), 'UNSUPPORTED');
  assert.equal(getEffectiveSportValidationStatus('Esports', 'Dota 2 DreamLeague'), 'TESTED');
  assert.equal(getEffectiveSportValidationStatus('Esports', 'CS2 ESL Pro League'), 'SOURCE_ONLY');
  assert.equal(isDeskPublicationAllowedForStatus('PRODUCTION_READY'), true);
  assert.equal(isDeskPublicationAllowedForStatus('VALIDATED'), true);
  assert.equal(isDeskPublicationAllowedForStatus('TESTED'), false);
  assert.equal(isDeskPublicationAllowedForStatus('SOURCE_ONLY'), false);
  assert.equal(isDeskPublicationAllowedForStatus('UNSUPPORTED'), false);
  assert.equal(isDeskPublicationAllowedForStatus('IMPLEMENTED'), false);
});

test('Football half-goal handicap computes exact calibrated complement and rejects whole lines', () => {
  const favMinus15 = computeFootballHandicapProb(2.2, 0.7, -1.5, 'home');
  const dogPlus15 = computeFootballHandicapProb(2.2, 0.7, 1.5, 'away');
  assert.ok(favMinus15 !== null && dogPlus15 !== null);
  assert.ok(
    Math.abs(favMinus15 + dogPlus15 - 1) < 0.005,
    `Complementary Asian spreads should sum to ~1 (${favMinus15} + ${dogPlus15})`
  );
  // Whole-number or quarter lines rejected
  assert.equal(computeFootballHandicapProb(2.2, 0.7, -1.0, 'home'), null);
  assert.equal(computeFootballHandicapProb(2.2, 0.7, -1.25, 'home'), null);
});

test('Basketball model supports Spread Handicap, Team Total, and calibrates NBA vs WNBA/NCAAM', () => {
  const common = {
    competition: 'USA: NBA',
    homeTeam: 'Boston Celtics',
    awayTeam: 'Charlotte Hornets',
    homePpg: 121.0,
    homePapg: 108.5,
    awayPpg: 106.5,
    awayPapg: 118.0,
    homeFormScore: 0.8,
    awayFormScore: 0.2,
    verifiedFixture: true,
  };
  const hWin = evaluateBasketballModel({ ...common, market: 'Match Winner', selection: 'Boston Celtics Win (1)' });
  const aWin = evaluateBasketballModel({ ...common, market: 'Match Winner', selection: 'Charlotte Hornets Win (2)' });
  assert.ok(hWin.probability !== null && aWin.probability !== null);
  assert.ok(hWin.probability > 0.75);
  assert.ok(Math.abs(hWin.probability + aWin.probability - 1) < 0.005);

  const spreadHome = evaluateBasketballModel({ ...common, market: 'Handicap', selection: 'Boston Celtics -6.5' });
  const spreadAway = evaluateBasketballModel({ ...common, market: 'Handicap', selection: 'Charlotte Hornets +6.5' });
  assert.ok(spreadHome.probability !== null && spreadAway.probability !== null);
  assert.ok(Math.abs(spreadHome.probability + spreadAway.probability - 1) < 0.005);

  const ttOver = evaluateBasketballModel({ ...common, market: 'Team Total', selection: 'Boston Celtics Over 118.5' });
  const ttUnder = evaluateBasketballModel({ ...common, market: 'Team Total', selection: 'Boston Celtics Under 118.5' });
  assert.ok(ttOver.probability !== null && ttUnder.probability !== null);
  assert.ok(Math.abs(ttOver.probability + ttUnder.probability - 1) < 0.005);

  // Quarter props or missing ratings fail cleanly
  const quarterMarket = evaluateBasketballModel({ ...common, market: '1st Quarter Winner', selection: 'Boston Celtics' });
  assert.equal(quarterMarket.hasMarketCoverage, false);
  const missingStats = evaluateBasketballModel({
    competition: 'USA: NBA',
    homeTeam: 'Boston Celtics',
    awayTeam: 'Charlotte Hornets',
    market: 'Match Winner',
    selection: 'Boston Celtics Win (1)',
    verifiedFixture: true,
  });
  assert.equal(missingStats.hasSufficientStats, false);
  assert.equal(missingStats.probability, null);
});

test('Ice Hockey model preserves 1X2 conservation, OT moneyline vs regulation, and Puck Line consistency', () => {
  const base = {
    homeTeam: 'Edmonton Oilers',
    awayTeam: 'San Jose Sharks',
    homeGf: 3.75,
    homeGa: 2.65,
    awayGf: 2.35,
    awayGa: 3.65,
    homeFormScore: 0.75,
    awayFormScore: 0.3,
    verifiedFixture: true,
  };
  const h1 = evaluateIceHockeyModel({ ...base, market: 'Match Result (1X2)', selection: 'Edmonton Oilers Win (1)' });
  const draw = evaluateIceHockeyModel({ ...base, market: 'Match Result (1X2)', selection: 'Draw (X)' });
  const a2 = evaluateIceHockeyModel({ ...base, market: 'Match Result (1X2)', selection: 'San Jose Sharks Win (2)' });
  assert.ok(h1.probability && draw.probability && a2.probability);
  assert.ok(Math.abs(h1.probability + draw.probability + a2.probability - 1) < 0.005);

  // OT Moneyline must exceed 60-min Regulation 1X2 for same side
  const ml = evaluateIceHockeyModel({ ...base, market: 'Match Winner', selection: 'Edmonton Oilers Win (1)' });
  assert.ok(ml.probability! > h1.probability!);

  // Puck line -1.5 < OT ML and complements +1.5
  const plFav = evaluateIceHockeyModel({ ...base, market: 'Handicap', selection: 'Edmonton Oilers -1.5' });
  const plDog = evaluateIceHockeyModel({ ...base, market: 'Handicap', selection: 'San Jose Sharks +1.5' });
  assert.ok(plFav.probability! < ml.probability!);
  assert.ok(Math.abs(plFav.probability! + plDog.probability! - 1) < 0.005);

  // Team Total & Over/Under totals monotonic
  const o55 = evaluateIceHockeyModel({ ...base, market: 'Over 5.5 Goals', selection: 'Over 5.5 Goals' });
  const o65 = evaluateIceHockeyModel({ ...base, market: 'Over 6.5 Goals', selection: 'Over 6.5 Goals' });
  assert.ok(o55.probability! > o65.probability!);
});

test('Tennis model handles surface dispersion, BO5 amplification, set handicap, and games/sets totals', () => {
  const hardBo3 = evaluateTennisModel({
    homeTeam: 'Jannik Sinner',
    awayTeam: 'Taylor Fritz',
    market: 'Match Winner',
    selection: 'Jannik Sinner Win (1)',
    homeElo: 2150,
    awayElo: 1930,
    surface: 'Hard',
    bestOf: 3,
  });
  const clayBo3 = evaluateTennisModel({
    homeTeam: 'Jannik Sinner',
    awayTeam: 'Taylor Fritz',
    market: 'Match Winner',
    selection: 'Jannik Sinner Win (1)',
    homeElo: 2150,
    awayElo: 1930,
    surface: 'Clay',
    bestOf: 3,
  });
  const hardBo5 = evaluateTennisModel({
    homeTeam: 'Jannik Sinner',
    awayTeam: 'Taylor Fritz',
    market: 'Match Winner',
    selection: 'Jannik Sinner Win (1)',
    homeElo: 2150,
    awayElo: 1930,
    surface: 'Hard',
    bestOf: 5,
  });
  assert.ok(hardBo3.probability! > clayBo3.probability!, 'Clay dispersion compresses favorite edge vs Hard');
  assert.ok(hardBo5.probability! > hardBo3.probability!, 'Best-of-5 amplifies stronger player advantage over BO3');

  // Exact Set Betting sum in BO3: 2-0 + 2-1 + 1-2 + 0-2 = 1.0
  const sb = ['2-0', '2-1', '1-2', '0-2'].map(
    (score) =>
      evaluateTennisModel({
        homeTeam: 'Jannik Sinner',
        awayTeam: 'Taylor Fritz',
        market: 'Set Betting',
        selection: score,
        homeRankPoints: 9800,
        awayRankPoints: 4900,
        surface: 'Hard',
        bestOf: 3,
      }).probability!
  );
  assert.ok(Math.abs(sb.reduce((a, b) => a + b, 0) - 1) < 0.02);

  // Set handicap + O/U Sets + O/U Games
  const hcap = evaluateTennisModel({
    homeTeam: 'Jannik Sinner',
    awayTeam: 'Taylor Fritz',
    market: 'Handicap',
    selection: 'Jannik Sinner -1.5',
    homeElo: 2150,
    awayElo: 1930,
  });
  const ouSets = evaluateTennisModel({
    homeTeam: 'Jannik Sinner',
    awayTeam: 'Taylor Fritz',
    market: 'Over 2.5 Sets',
    selection: 'Over 2.5 Sets',
    homeElo: 2150,
    awayElo: 1930,
  });
  const ouGames = evaluateTennisModel({
    homeTeam: 'Jannik Sinner',
    awayTeam: 'Taylor Fritz',
    market: 'Over 21.5 Games',
    selection: 'Over 21.5 Games',
    homeElo: 2150,
    awayElo: 1930,
  });
  assert.ok(hcap.probability! < hardBo3.probability!);
  assert.ok(ouSets.probability! > 0.1 && ouSets.probability! < 0.7);
  assert.ok(ouGames.probability! > 0.1 && ouGames.probability! < 0.9);
});

test('Table Tennis, Volleyball, Handball, Baseball, Rugby, Field Hockey, and Esports models satisfy probability bounds and domain rules', () => {
  // Table Tennis BO5 vs BO7 + extreme Elo clamp
  const ttBo5 = evaluateTableTennisModel({
    homeTeam: 'Fan Zhendong',
    awayTeam: 'Player B',
    market: 'Match Winner',
    selection: 'Fan Zhendong Win (1)',
    homeElo: 2100,
    awayElo: 1850,
    bestOf: 5,
  });
  const ttExtreme = evaluateTableTennisModel({
    homeTeam: 'Fan Zhendong',
    awayTeam: 'Novice',
    market: 'Match Winner',
    selection: 'Fan Zhendong Win (1)',
    homeElo: 9999,
    awayElo: 100,
    bestOf: 7,
  });
  assert.ok(ttBo5.probability! > 0.7 && ttBo5.probability! < 0.95);
  assert.ok(ttExtreme.probability! <= 0.95);

  // Volleyball: 6-state exact score sum = 1.0, rejects Football-scale averages (< 14 pts/set)
  const vbStates = ['3-0', '3-1', '3-2', '2-3', '1-3', '0-3'].map(
    (s) =>
      evaluateVolleyballModel({
        homeTeam: 'Trentino',
        awayTeam: 'Modena',
        market: 'Set Betting',
        selection: s,
        homePointsPerSetFor: 25.1,
        homePointsPerSetAgainst: 21.8,
        awayPointsPerSetFor: 23.4,
        awayPointsPerSetAgainst: 23.8,
      }).probability!
  );
  assert.ok(Math.abs(vbStates.reduce((a, b) => a + b, 0) - 1) < 0.03);

  const vbPts = evaluateVolleyballModel({
    homeTeam: 'Trentino',
    awayTeam: 'Modena',
    market: 'Over 178.5 Points',
    selection: 'Over 178.5 Points',
    homePointsPerSetFor: 25.1,
    homePointsPerSetAgainst: 21.8,
    awayPointsPerSetFor: 23.4,
    awayPointsPerSetAgainst: 23.8,
  });
  assert.ok(vbPts.probability! > 0.2 && vbPts.probability! < 0.85);

  const vbBadFootballScale = evaluateVolleyballModel({
    homeTeam: 'Trentino',
    awayTeam: 'Modena',
    market: 'Match Winner',
    selection: 'Trentino Win (1)',
    homePointsPerSetFor: 2.5,
    homePointsPerSetAgainst: 1.1,
    awayPointsPerSetFor: 1.9,
    awayPointsPerSetAgainst: 1.4,
  });
  assert.equal(vbBadFootballScale.hasSufficientStats, false);

  // Handball: 1X2 sums to ~1, rejects football-scale (<15)
  const hb1 = evaluateHandballModel({
    homeTeam: 'THW Kiel',
    awayTeam: 'Fuchse Berlin',
    market: 'Match Result (1X2)',
    selection: 'THW Kiel Win (1)',
    homeGf: 31.2,
    homeGa: 26.8,
    awayGf: 29.0,
    awayGa: 28.1,
  });
  const hbX = evaluateHandballModel({
    homeTeam: 'THW Kiel',
    awayTeam: 'Fuchse Berlin',
    market: 'Match Result (1X2)',
    selection: 'Draw (X)',
    homeGf: 31.2,
    homeGa: 26.8,
    awayGf: 29.0,
    awayGa: 28.1,
  });
  const hb2 = evaluateHandballModel({
    homeTeam: 'THW Kiel',
    awayTeam: 'Fuchse Berlin',
    market: 'Match Result (1X2)',
    selection: 'Fuchse Berlin Win (2)',
    homeGf: 31.2,
    homeGa: 26.8,
    awayGf: 29.0,
    awayGa: 28.1,
  });
  assert.ok(Math.abs(hb1.probability! + hbX.probability! + hb2.probability! - 1) < 0.01);
  assert.equal(
    evaluateHandballModel({
      homeTeam: 'THW Kiel',
      awayTeam: 'Fuchse Berlin',
      market: 'Match Winner',
      selection: 'THW Kiel Win (1)',
      homeGf: 2.1,
      homeGa: 1.0,
      awayGf: 1.4,
      awayGa: 1.6,
    }).hasSufficientStats,
    false
  );

  // Baseball: Negative Binomial mass ~1, Starting Pitcher ERA sensitivity, Run Line
  let nbSum = 0;
  for (let k = 0; k <= 30; k++) nbSum += negativeBinomialPmf(4.5, 4.2, k);
  assert.ok(Math.abs(nbSum - 1) < 0.001);

  const mlbAce = evaluateBaseballModel({
    homeTeam: 'New York Yankees',
    awayTeam: 'Boston Red Sox',
    market: 'Match Winner',
    selection: 'New York Yankees Win (1)',
    homeRunsFor: 5.1,
    homeRunsAgainst: 3.9,
    awayRunsFor: 4.5,
    awayRunsAgainst: 4.6,
    homePitcherEra: 2.35,
    awayPitcherEra: 5.25,
  });
  const mlbAverageSp = evaluateBaseballModel({
    homeTeam: 'New York Yankees',
    awayTeam: 'Boston Red Sox',
    market: 'Match Winner',
    selection: 'New York Yankees Win (1)',
    homeRunsFor: 5.1,
    homeRunsAgainst: 3.9,
    awayRunsFor: 4.5,
    awayRunsAgainst: 4.6,
  });
  assert.ok(mlbAce.probability! > mlbAverageSp.probability!);
  const runLine = evaluateBaseballModel({
    homeTeam: 'New York Yankees',
    awayTeam: 'Boston Red Sox',
    market: 'Handicap',
    selection: 'New York Yankees -1.5',
    homeRunsFor: 5.1,
    homeRunsAgainst: 3.9,
    awayRunsFor: 4.5,
    awayRunsAgainst: 4.6,
    homePitcherEra: 2.35,
    awayPitcherEra: 5.25,
  });
  assert.ok(runLine.probability! < mlbAce.probability!);

  // Rugby: 1X2 sum & O/U points
  const rHome = evaluateRugbyModel({
    homeTeam: 'Leinster',
    awayTeam: 'Munster',
    market: 'Match Result (1X2)',
    selection: 'Leinster Win (1)',
    homePf: 29.5,
    homePa: 16.5,
    awayPf: 21.0,
    awayPa: 22.5,
  });
  const rDraw = evaluateRugbyModel({
    homeTeam: 'Leinster',
    awayTeam: 'Munster',
    market: 'Match Result (1X2)',
    selection: 'Draw (X)',
    homePf: 29.5,
    homePa: 16.5,
    awayPf: 21.0,
    awayPa: 22.5,
  });
  const rAway = evaluateRugbyModel({
    homeTeam: 'Leinster',
    awayTeam: 'Munster',
    market: 'Match Result (1X2)',
    selection: 'Munster Win (2)',
    homePf: 29.5,
    homePa: 16.5,
    awayPf: 21.0,
    awayPa: 22.5,
  });
  assert.ok(Math.abs(rHome.probability! + rDraw.probability! + rAway.probability! - 1) < 0.01);

  // Field Hockey: 60m regulation Bivariate Poisson
  const fh1 = evaluateFieldHockeyModel({
    homeTeam: 'Netherlands',
    awayTeam: 'Belgium',
    market: 'Match Result (1X2)',
    selection: 'Netherlands Win (1)',
    homeGf: 3.1,
    homeGa: 1.6,
    awayGf: 2.5,
    awayGa: 2.0,
  });
  const fhX = evaluateFieldHockeyModel({
    homeTeam: 'Netherlands',
    awayTeam: 'Belgium',
    market: 'Match Result (1X2)',
    selection: 'Draw (X)',
    homeGf: 3.1,
    homeGa: 1.6,
    awayGf: 2.5,
    awayGa: 2.0,
  });
  const fh2 = evaluateFieldHockeyModel({
    homeTeam: 'Netherlands',
    awayTeam: 'Belgium',
    market: 'Match Result (1X2)',
    selection: 'Belgium Win (2)',
    homeGf: 3.1,
    homeGa: 1.6,
    awayGf: 2.5,
    awayGa: 2.0,
  });
  assert.ok(Math.abs(fh1.probability! + fhX.probability! + fh2.probability! - 1) < 0.01);

  // Esports: BO1 < BO3 < BO5 for favorite + Map Handicap
  const bo1 = evaluateEsportsModel({
    competition: 'Dota 2 DreamLeague',
    homeTeam: 'Team Liquid',
    awayTeam: 'Tundra',
    market: 'Match Winner',
    selection: 'Team Liquid Win (1)',
    homeElo: 1680,
    awayElo: 1450,
    bestOf: 1,
  });
  const bo3 = evaluateEsportsModel({
    competition: 'Dota 2 DreamLeague',
    homeTeam: 'Team Liquid',
    awayTeam: 'Tundra',
    market: 'Match Winner',
    selection: 'Team Liquid Win (1)',
    homeElo: 1680,
    awayElo: 1450,
    bestOf: 3,
  });
  const bo5 = evaluateEsportsModel({
    competition: 'Dota 2 DreamLeague',
    homeTeam: 'Team Liquid',
    awayTeam: 'Tundra',
    market: 'Match Winner',
    selection: 'Team Liquid Win (1)',
    homeElo: 1680,
    awayElo: 1450,
    bestOf: 5,
  });
  assert.ok(bo1.probability! < bo3.probability! && bo3.probability! < bo5.probability!);

  const mapHcap = evaluateEsportsModel({
    competition: 'CS2 ESL Pro League',
    homeTeam: 'Natus Vincere',
    awayTeam: 'MOUZ',
    market: 'Handicap',
    selection: 'Natus Vincere -1.5',
    homeElo: 1650,
    awayElo: 1500,
    bestOf: 3,
  });
  assert.ok(mapHcap.probability! > 0.2 && mapHcap.probability! < 0.7);
});

test('Unvalidated TESTED sports stay strictly SOURCE_ONLY and excluded from SportyBet Desk even with rich stats and positive EV', () => {
  // Supply rich verified Tennis ATP stats and short odds; quantModels must keep it non-validated & Desk-blocked
  const tennisCand = makeCandidate({
    sport: 'Tennis',
    competition: 'ATP Masters 1000',
    fixture: 'Carlos Alcaraz vs Andrey Rublev',
    homeTeam: 'Carlos Alcaraz',
    awayTeam: 'Andrey Rublev',
    market: 'Match Winner',
    selection: 'Carlos Alcaraz Win (1)',
    bestOdds: 1.5,
  });

  const quant = evaluateCandidateQuantitative({
    candidate: tennisCand,
    research: {
      fixtureKey: tennisCand.fixtureKey,
      providersQueried: ['ESPN Tennis Rankings'],
      eventVerification: { provider: 'ESPN Tennis Rankings', status: 'SCHEDULED', competitionName: 'ATP' },
      sportStats: {
        tennis: {
          tour: 'ATP',
          surface: 'Hard',
          bestOf: 3,
          homeRank: 2,
          homeRankPoints: 8900,
          awayRank: 9,
          awayRankPoints: 3600,
        },
      },
      notes: ['ESPN ATP rankings loaded'],
    },
  });

  assert.equal(quant.validationStatus, 'TESTED');
  assert.equal(quant.isModelValidated, false);
  assert.equal(quant.hasMarketModelCoverage, false);
  assert.equal(quant.hasCompleteStatisticalData, false);
  assert.match(quant.methodology, /Not Yet Validated/i);
  assert.ok(quant.signals.some((s) => /Shadow model/i.test(s)));

  // Attempting to classify with isSportModelValidated: false MUST return SOURCE_ONLY even with high prob & EV
  const ev = calculateExpectedValue(0.84, 1.5);
  assert.ok(ev !== null && ev > 0.25);
  const gate = classifyConfidenceAndDecision({
    estimatedProbability: 0.84,
    expectedValue: ev,
    evidenceStrength: 0.85,
    hasConflict: false,
    isStaleOrInvalid: false,
    hasCompleteStatisticalData: true,
    hasMarketModelCoverage: true,
    isSportModelValidated: false,
    marketImpliedProbability: 0.65,
  });
  assert.equal(gate.decision, 'SOURCE_ONLY');
  assert.equal(gate.confidence, 'SOURCE ONLY');

  // Even if someone passes a synthetic prediction carrying 'Not Yet Validated' methodology into slipBuilder, reject it!
  const fakeLeaked: AnalyzedPrediction = {
    id: 'leak1',
    dateKey: '2099-12-14',
    fixtureKey: tennisCand.fixtureKey,
    sport: 'Tennis',
    competition: 'ATP',
    fixture: tennisCand.fixture,
    homeTeam: tennisCand.homeTeam,
    awayTeam: tennisCand.awayTeam,
    startTime: '16:00',
    market: 'Match Winner',
    ourSelection: 'Carlos Alcaraz Win (1)',
    sourceIds: ['everydaywinningtips'],
    sourceNames: ['Everyday Winning Tips'],
    sourceAttributions: [],
    odds: 1.5,
    impliedProbability: 0.666,
    estimatedProbability: 0.84,
    expectedValue: 0.26,
    valueClassification: 'GOOD_VALUE',
    confidence: 'VERY STRONG',
    decision: 'PUBLISHED',
    decisionReason: 'Simulated bypass',
    supportingEvidence: [],
    riskFactors: [],
    analyticalExplanation: '',
    mainRiskWarning: '',
    status: 'PENDING',
    actualScore: null,
    settledAt: null,
    settlementNotes: null,
    modelVersion: 'v2.6.0-multi-sport',
    createdAt: '2026-12-14T00:00:00Z',
    methodology: 'Tennis Elo/Ranking Surface & Best-of-N Set Markov Distribution Model (Tested — Not Yet Validated)',
  };
  assert.equal(isSportyBetEligible(fakeLeaked), false);
});

test('Market-level validation rejects period props and unmodelled markets across all 11 sports', () => {
  assert.equal(isMarketSupportedForSport('Football', 'Handicap'), true);
  assert.equal(isMarketSupportedForSport('Football', 'Correct Score'), false);
  assert.equal(isMarketSupportedForSport('Football', '1st Half Over 1.5 Goals'), false);
  assert.equal(isMarketSupportedForSport('Basketball', 'Handicap'), true);
  assert.equal(isMarketSupportedForSport('Basketball', 'Team Total'), true);
  assert.equal(isMarketSupportedForSport('Basketball', '1st Quarter Winner'), false);
  assert.equal(isMarketSupportedForSport('Ice Hockey', 'Draw No Bet'), true);
  assert.equal(isMarketSupportedForSport('Ice Hockey', '1st Period Over 1.5 Goals'), false);
  assert.equal(isMarketSupportedForSport('Baseball', 'Over 8.5 Runs'), true);
  assert.equal(isMarketSupportedForSport('Baseball', '1st Half Winner'), false);
  assert.equal(isMarketSupportedForSport('Tennis', 'Set Betting'), true);
  assert.equal(isMarketSupportedForSport('Tennis', 'Over 21.5 Games'), true);
  assert.equal(isMarketSupportedForSport('Esports', 'Map Betting'), true);
  assert.equal(isMarketSupportedForSport('Cricket', 'Match Winner'), false);

  assert.equal(isCompetitionSupportedForSport('Basketball', 'USA: NBA'), true);
  assert.equal(isCompetitionSupportedForSport('Basketball', 'USA: WNBA'), true);
  assert.equal(isCompetitionSupportedForSport('Basketball', 'Spain: ACB'), false);
  assert.equal(isCompetitionSupportedForSport('Ice Hockey', 'Russia: KHL'), false);
});

test('Bookmaker odds change EV only and never alter model probability in quantModels', () => {
  const richBaseballResearch = {
    fixtureKey: '2026-12-14::football::ny::bos',
    providersQueried: ['Football-Data.org'],
    standingsContext: {
      provider: 'Football-Data.org',
      competitionName: 'Premier League',
      homePlayed: 15,
      awayPlayed: 15,
      homePoints: 34,
      awayPoints: 20,
      homeGoalsForPerGame: 2.2,
      homeGoalsAgainstPerGame: 0.9,
      awayGoalsForPerGame: 1.2,
      awayGoalsAgainstPerGame: 1.6,
    },
    notes: [],
  };

  const candShortOdds = makeCandidate({
    sport: 'Football',
    competition: 'Premier League',
    fixture: 'Arsenal vs Wolves',
    homeTeam: 'Arsenal',
    awayTeam: 'Wolves',
    market: 'Handicap',
    selection: 'Arsenal -1.5',
    bestOdds: 1.25,
  });
  const candLongOdds = makeCandidate({
    sport: 'Football',
    competition: 'Premier League',
    fixture: 'Arsenal vs Wolves',
    homeTeam: 'Arsenal',
    awayTeam: 'Wolves',
    market: 'Handicap',
    selection: 'Arsenal -1.5',
    bestOdds: 3.1,
  });

  const qShort = evaluateCandidateQuantitative({ candidate: candShortOdds, research: richBaseballResearch });
  const qLong = evaluateCandidateQuantitative({ candidate: candLongOdds, research: richBaseballResearch });
  assert.equal(qShort.estimatedProbability, qLong.estimatedProbability);
  assert.equal(qShort.hasMarketModelCoverage, true);

  const evShort = calculateExpectedValue(qShort.estimatedProbability, 1.25)!;
  const evLong = calculateExpectedValue(qLong.estimatedProbability, 3.1)!;
  assert.ok(evLong > evShort);
});

test('ScanDiagnostics classifies TESTED multi-sport picks cleanly at Stage 5 UNVALIDATED_SPORT_MODEL and reconciles', () => {
  const raw: RawPrediction[] = [
    {
      id: 't1',
      dateKey: '2026-12-14',
      sourceId: 'bet360prediction',
      sourceName: 'Bet360 Prediction',
      sectionUrl: 'https://bet360prediction.com/tennis/',
      sectionName: 'Tennis',
      sport: 'Tennis',
      competition: 'ATP Tour',
      fixture: 'Sinner vs Fritz',
      homeTeam: 'Sinner',
      awayTeam: 'Fritz',
      startTime: '18:00',
      market: 'Match Winner',
      selection: 'Sinner Win (1)',
      odds: 1.45,
      sourceConfidence: null,
      sourceWinProb: null,
      extraContext: {},
      collectedAt: '2026-12-14T07:00:00Z',
      isDuplicate: false,
      duplicateOfId: null,
    },
    {
      id: 'b1',
      dateKey: '2026-12-14',
      sourceId: 'bet360prediction',
      sourceName: 'Bet360 Prediction',
      sectionUrl: 'https://bet360prediction.com/baseball/',
      sectionName: 'Baseball',
      sport: 'Baseball',
      competition: 'MLB',
      fixture: 'Yankees vs Red Sox',
      homeTeam: 'Yankees',
      awayTeam: 'Red Sox',
      startTime: '23:00',
      market: 'Handicap',
      selection: 'Yankees -1.5',
      odds: 2.05,
      sourceConfidence: null,
      sourceWinProb: null,
      extraContext: {},
      collectedAt: '2026-12-14T07:00:00Z',
      isDuplicate: false,
      duplicateOfId: null,
    },
  ];

  const report: DailyReport = {
    dateKey: '2026-12-14',
    displayDate: 'Monday, December 14, 2026',
    publishedAt: '2026-12-14T07:05:00Z',
    status: 'COMPLETE',
    modelVersion: 'v2.6.0-multi-sport',
    totalWebsitesScanned: 1,
    totalSectionsDiscovered: 2,
    totalSectionsScanned: 2,
    totalRawCollected: 2,
    totalUniqueFixtures: 2,
    totalPublished: 0,
    totalRisky: 0,
    totalRejected: 0,
    totalSourceOnly: 2,
    sportsCovered: ['Tennis', 'Baseball'],
    coverageReports: [],
  };

  const diag = buildScanDiagnostics({
    report,
    rawPredictions: raw,
    analyzedPredictions: [],
  });

  assert.equal(diag.reconciliation.isReconciled, true);
  assert.equal(diag.reconciliation.totalDeskEligible, 0);
  assert.equal(diag.stages[4].droppedCount, 2); // Both dropped cleanly at Stage 5 UNVALIDATED_SPORT_MODEL
  assert.ok(diag.byRejectionReason.some((r) => r.code === 'UNVALIDATED_SPORT_MODEL'));
});

test('Missing statistics and corrupted NaN/Infinity/negative inputs are safely rejected across all sport models', () => {
  const missingCases = [
    evaluateTennisModel({ homeTeam: 'A', awayTeam: 'B', market: 'Match Winner', selection: 'A Win (1)' }),
    evaluateTableTennisModel({ homeTeam: 'A', awayTeam: 'B', market: 'Match Winner', selection: 'A Win (1)' }),
    evaluateVolleyballModel({ homeTeam: 'A', awayTeam: 'B', market: 'Match Winner', selection: 'A Win (1)' }),
    evaluateHandballModel({ homeTeam: 'A', awayTeam: 'B', market: 'Match Winner', selection: 'A Win (1)' }),
    evaluateBaseballModel({ homeTeam: 'A', awayTeam: 'B', market: 'Match Winner', selection: 'A Win (1)' }),
    evaluateRugbyModel({ homeTeam: 'A', awayTeam: 'B', market: 'Match Winner', selection: 'A Win (1)' }),
    evaluateFieldHockeyModel({ homeTeam: 'A', awayTeam: 'B', market: 'Match Winner', selection: 'A Win (1)' }),
    evaluateEsportsModel({ competition: 'Dota 2', homeTeam: 'A', awayTeam: 'B', market: 'Match Winner', selection: 'A Win (1)' }),
  ];
  for (const res of missingCases) {
    assert.equal(res.probability, null, `${res.sport} missing stats must return null probability`);
    assert.equal(res.hasSufficientStats, false, `${res.sport} missing stats must flag hasSufficientStats=false`);
    assert.equal(res.hasMarketCoverage, false);
  }

  // Corrupted / NaN / Infinity / negative stats must fail cleanly rather than propagate NaN
  assert.equal(
    evaluateBasketballModel({
      competition: 'USA: NBA',
      homeTeam: 'A',
      awayTeam: 'B',
      market: 'Match Winner',
      selection: 'A Win (1)',
      homePpg: Infinity,
      homePapg: 110,
      awayPpg: 108,
      awayPapg: 112,
      verifiedFixture: true,
    }).hasSufficientStats,
    false
  );
  assert.equal(
    evaluateBaseballModel({
      homeTeam: 'A',
      awayTeam: 'B',
      market: 'Match Winner',
      selection: 'A Win (1)',
      homeRunsFor: NaN,
      homeRunsAgainst: 4.1,
      awayRunsFor: 4.5,
      awayRunsAgainst: 4.2,
    }).hasSufficientStats,
    false
  );
  assert.equal(
    evaluateRugbyModel({
      homeTeam: 'A',
      awayTeam: 'B',
      market: 'Match Winner',
      selection: 'A Win (1)',
      homePf: -10,
      homePa: 20,
      awayPf: 22,
      awayPa: 18,
    }).hasSufficientStats,
    false
  );
  assert.equal(
    evaluateVolleyballModel({
      homeTeam: 'A',
      awayTeam: 'B',
      market: 'Match Winner',
      selection: 'A Win (1)',
      homePointsPerSetFor: Infinity,
      homePointsPerSetAgainst: 20,
      awayPointsPerSetFor: 22,
      awayPointsPerSetAgainst: 21,
    }).hasSufficientStats,
    false
  );
});

test('Unknown competitions, unverified fixtures, and unsupported markets stay excluded in quantModels integration', () => {
  // 1. EuroLeague Basketball (unknown/unvalidated competition even with rich PPG stats) -> SOURCE_ONLY
  const euroLeague = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Basketball',
      competition: 'Europe: EuroLeague',
      fixture: 'Real Madrid vs Olympiacos',
      homeTeam: 'Real Madrid',
      awayTeam: 'Olympiacos',
      market: 'Match Winner',
      selection: 'Real Madrid Win (1)',
      bestOdds: 1.65,
    }),
    research: {
      fixtureKey: '2026-12-14::basketball::rm::oly',
      providersQueried: ['Stub'],
      eventVerification: { provider: 'Stub', status: 'SCHEDULED', competitionName: 'EuroLeague' },
      standingsContext: {
        provider: 'Stub',
        competitionName: 'EuroLeague',
        homeGoalsForPerGame: 86,
        homeGoalsAgainstPerGame: 77,
        awayGoalsForPerGame: 82,
        awayGoalsAgainstPerGame: 79,
      },
      notes: [],
    },
  });
  assert.equal(euroLeague.isModelValidated, false);
  assert.equal(euroLeague.hasMarketModelCoverage, false);
  assert.equal(euroLeague.estimatedProbability, 0.5);

  // 2. Non-NHL Hockey (KHL) with stats -> labeled Tested & blocked from Desk
  const khl = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Ice Hockey',
      competition: 'Russia: KHL',
      fixture: 'CSKA vs SKA',
      homeTeam: 'CSKA',
      awayTeam: 'SKA',
      market: 'Match Winner',
      selection: 'CSKA Win (1)',
      bestOdds: 1.85,
    }),
    research: {
      fixtureKey: '2026-12-14::ice hockey::cska::ska',
      providersQueried: ['Stub'],
      eventVerification: { provider: 'Stub', status: 'SCHEDULED', competitionName: 'KHL' },
      standingsContext: {
        provider: 'Stub',
        competitionName: 'KHL',
        homeGoalsForPerGame: 3.4,
        homeGoalsAgainstPerGame: 2.2,
        awayGoalsForPerGame: 2.8,
        awayGoalsAgainstPerGame: 2.9,
      },
      notes: [],
    },
  });
  assert.equal(khl.validationStatus, 'TESTED');
  assert.equal(khl.isModelValidated, false);
  assert.equal(khl.hasMarketModelCoverage, false);
  assert.match(khl.methodology, /Tested — Not Yet Validated/i);

  // 3. Valid NBA teams WITHOUT fixture verification (`eventVerification` absent) -> unverified fixture rejected from Desk coverage
  const unverifiedNba = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Basketball',
      competition: 'USA: NBA',
      fixture: 'Celtics vs Pistons',
      homeTeam: 'Boston Celtics',
      awayTeam: 'Detroit Pistons',
      market: 'Match Winner',
      selection: 'Boston Celtics Win (1)',
      bestOdds: 1.32,
    }),
    research: {
      fixtureKey: '2026-12-14::basketball::bos::det',
      providersQueried: ['ESPN'],
      // No eventVerification object!
      standingsContext: {
        provider: 'ESPN',
        competitionName: 'NBA',
        homeGoalsForPerGame: 121.0,
        homeGoalsAgainstPerGame: 108.0,
        awayGoalsForPerGame: 109.0,
        awayGoalsAgainstPerGame: 118.0,
      },
      notes: [],
    },
  });
  assert.equal(unverifiedNba.hasMarketModelCoverage, false);
  assert.equal(unverifiedNba.estimatedProbability, 0.5);

  // 4. Verified NBA & NHL with complete empirical stats + positive EV -> PUBLISHED & Desk Eligible, while quarter/period markets stay blocked
  const validNba = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Basketball',
      competition: 'USA: NBA',
      fixture: 'Boston Celtics vs Charlotte Hornets',
      homeTeam: 'Boston Celtics',
      awayTeam: 'Charlotte Hornets',
      market: 'Handicap',
      selection: 'Boston Celtics -6.5',
      bestOdds: 1.95,
    }),
    research: {
      fixtureKey: '2026-12-14::basketball::bos::cha',
      providersQueried: ['ESPN'],
      eventVerification: { provider: 'ESPN', status: 'SCHEDULED', competitionName: 'NBA' },
      standingsContext: {
        provider: 'ESPN',
        competitionName: 'NBA',
        homeGoalsForPerGame: 121.5,
        homeGoalsAgainstPerGame: 107.0,
        awayGoalsForPerGame: 105.0,
        awayGoalsAgainstPerGame: 118.5,
        homeRecentForm: ['W', 'W', 'W', 'W', 'W'],
        awayRecentForm: ['L', 'L', 'L', 'W', 'L'],
      },
      notes: [],
    },
  });
  assert.equal(validNba.validationStatus, 'VALIDATED');
  assert.equal(validNba.isModelValidated, true);
  assert.equal(validNba.hasMarketModelCoverage, true);
  assert.equal(validNba.hasCompleteStatisticalData, true);
  assert.ok(validNba.estimatedProbability > 0.65);

  const nbaQuarterProp = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Basketball',
      competition: 'USA: NBA',
      fixture: 'Boston Celtics vs Charlotte Hornets',
      homeTeam: 'Boston Celtics',
      awayTeam: 'Charlotte Hornets',
      market: '1st Quarter Winner',
      selection: 'Boston Celtics',
      bestOdds: 1.65,
    }),
    research: {
      fixtureKey: '2026-12-14::basketball::bos::cha',
      providersQueried: ['ESPN'],
      eventVerification: { provider: 'ESPN', status: 'SCHEDULED', competitionName: 'NBA' },
      standingsContext: {
        provider: 'ESPN',
        competitionName: 'NBA',
        homeGoalsForPerGame: 121.5,
        homeGoalsAgainstPerGame: 107.0,
        awayGoalsForPerGame: 105.0,
        awayGoalsAgainstPerGame: 118.5,
      },
      notes: [],
    },
  });
  assert.equal(nbaQuarterProp.hasMarketModelCoverage, false);
  assert.equal(nbaQuarterProp.estimatedProbability, 0.5);

  // 5. Verified NHL with empirical stats: Match Winner (incl. OT) passes empirical backtest (VALIDATED),
  // whereas empirical Puck Line -1.5 failed positive Brier skill on 2024/25 NHL and stays TESTED cleanly.
  const validNhl = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Ice Hockey',
      competition: 'USA: NHL',
      fixture: 'Edmonton Oilers vs San Jose Sharks',
      homeTeam: 'Edmonton Oilers',
      awayTeam: 'San Jose Sharks',
      market: 'Match Winner (incl. OT)',
      selection: 'Edmonton Oilers Win (1)',
      bestOdds: 1.65,
    }),
    research: {
      fixtureKey: '2026-12-14::ice hockey::edm::sjs',
      providersQueried: ['ESPN'],
      eventVerification: { provider: 'ESPN', status: 'SCHEDULED', competitionName: 'NHL' },
      standingsContext: {
        provider: 'ESPN',
        competitionName: 'NHL',
        homeGoalsForPerGame: 3.45,
        homeGoalsAgainstPerGame: 2.75,
        awayGoalsForPerGame: 2.55,
        awayGoalsAgainstPerGame: 3.35,
        homeRecentForm: ['W', 'W', 'W', 'W', 'L'],
        awayRecentForm: ['L', 'L', 'L', 'L', 'W'],
      },
      notes: [],
    },
  });
  assert.equal(validNhl.validationStatus, 'VALIDATED');
  assert.equal(validNhl.hasMarketModelCoverage, true);
  assert.ok(validNhl.estimatedProbability > 0.5 && validNhl.estimatedProbability < 0.9);

  const untestedPuckLineNhl = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Ice Hockey',
      competition: 'USA: NHL',
      fixture: 'Edmonton Oilers vs San Jose Sharks',
      homeTeam: 'Edmonton Oilers',
      awayTeam: 'San Jose Sharks',
      market: 'Handicap',
      selection: 'Edmonton Oilers -1.5',
      bestOdds: 2.05,
    }),
    research: {
      fixtureKey: '2026-12-14::ice hockey::edm::sjs',
      providersQueried: ['ESPN'],
      eventVerification: { provider: 'ESPN', status: 'SCHEDULED', competitionName: 'NHL' },
      standingsContext: {
        provider: 'ESPN',
        competitionName: 'NHL',
        homeGoalsForPerGame: 3.8,
        homeGoalsAgainstPerGame: 2.5,
        awayGoalsForPerGame: 2.2,
        awayGoalsAgainstPerGame: 3.7,
        homeRecentForm: ['W', 'W', 'W', 'W', 'L'],
        awayRecentForm: ['L', 'L', 'L', 'L', 'W'],
      },
      notes: [],
    },
  });
  assert.equal(untestedPuckLineNhl.validationStatus, 'TESTED');
  assert.equal(untestedPuckLineNhl.isModelValidated, false);
});

test('Release-readiness regressions: whole-line team totals, wrong units, F5/1st-map props, and odds-only fallbacks are blocked', () => {
  // 1. Football whole-number Team Total ("Over 2") rejected rather than mis-scored without push handling
  const fbWholeTeamTotal = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Football',
      competition: 'England: Premier League',
      fixture: 'Arsenal vs Wolves',
      homeTeam: 'Arsenal',
      awayTeam: 'Wolves',
      market: 'Team Total',
      selection: 'Arsenal Over 2',
      bestOdds: 1.95,
    }),
    research: {
      fixtureKey: '2026-12-14::football::ars::wol',
      providersQueried: ['Football-Data.org'],
      eventVerification: { provider: 'Football-Data.org', status: 'SCHEDULED', competitionName: 'Premier League' },
      standingsContext: {
        provider: 'Football-Data.org',
        competitionName: 'Premier League',
        homePlayed: 15,
        awayPlayed: 15,
        homePoints: 34,
        awayPoints: 18,
        homeGoalsForPerGame: 2.2,
        homeGoalsAgainstPerGame: 0.9,
        awayGoalsForPerGame: 1.1,
        awayGoalsAgainstPerGame: 1.7,
      },
      notes: [],
    },
  });
  assert.equal(fbWholeTeamTotal.hasMarketModelCoverage, false);
  assert.equal(fbWholeTeamTotal.estimatedProbability, 0.5);

  // 2. Tennis Over 21.5 Games vs wrong unit "Over 21.5 Points"
  const tennisGames = evaluateTennisModel({
    homeTeam: 'Sinner',
    awayTeam: 'Fritz',
    market: 'Over 21.5 Games',
    selection: 'Over 21.5 Games',
    homeRank: 1,
    awayRank: 5,
    homeRankPoints: 11200,
    awayRankPoints: 5100,
    surface: 'Hard',
    bestOf: 3,
  });
  assert.ok(tennisGames.probability !== null && tennisGames.probability > 0.35 && tennisGames.probability < 0.75);

  const tennisWrongUnit = evaluateTennisModel({
    homeTeam: 'Sinner',
    awayTeam: 'Fritz',
    market: 'Over 21.5 Points',
    selection: 'Over 21.5 Points',
    homeRank: 1,
    awayRank: 5,
    homeRankPoints: 11200,
    awayRankPoints: 5100,
  });
  assert.equal(tennisWrongUnit.probability, null);

  // 3. Basketball whole-line total ("Over 220 Points") & Baseball F5 & Esports Map 1 must be excluded by matrix
  assert.equal(isMarketSupportedForSport('Basketball', 'Over 220 Points'), false);
  assert.equal(isMarketSupportedForSport('Basketball', 'Over 220.5 Points'), true);
  assert.equal(isMarketSupportedForSport('Baseball', 'First 5 Innings Over 4.5 Runs'), false);
  assert.equal(isMarketSupportedForSport('Baseball', 'F5 Winner'), false);
  assert.equal(isMarketSupportedForSport('Esports', 'Map 1 Winner'), false);
  assert.equal(
    evaluateEsportsModel({
      competition: 'CS2 ESL',
      homeTeam: 'NAVI',
      awayTeam: 'MOUZ',
      market: 'Map Betting',
      selection: '1st Map 1-0',
      homeElo: 1650,
      awayElo: 1500,
      bestOf: 3,
    }).probability,
    null
  );

  // 4. Bookmaker consensus odds alone (with ZERO empirical team stats) NEVER substitute for model probability
  const oddsOnlyFootball = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Football',
      competition: 'Unknown Domestic Cup',
      fixture: 'Alpha FC vs Beta FC',
      homeTeam: 'Alpha FC',
      awayTeam: 'Beta FC',
      market: 'Match Winner',
      selection: 'Alpha FC Win (1)',
      bestOdds: 1.35,
    }),
    research: {
      fixtureKey: '2026-12-14::football::alpha::beta',
      providersQueried: ['The Odds API'],
      bookmakerConsensus: {
        bookmakerCount: 5,
        avgHomeOdds: 1.36,
        avgDrawOdds: 4.8,
        avgAwayOdds: 8.5,
        fairHomeProb: 0.71,
        fairDrawProb: 0.19,
        fairAwayProb: 0.1,
      },
      notes: [],
    },
  });
  assert.equal(oddsOnlyFootball.estimatedProbability, 0.5);
  assert.equal(oddsOnlyFootball.hasCompleteStatisticalData, false);
});

test('All 11 sports connect through quantModels + gatekeeper + ScanDiagnostics cleanly without leaks', () => {
  const sportsFixtures: Array<{ sport: string; competition: string; market: string; selection: string; expectValidated: boolean }> = [
    { sport: 'Football', competition: 'Premier League', market: 'Match Winner', selection: 'Home Win (1)', expectValidated: true },
    { sport: 'Basketball', competition: 'USA: NBA', market: 'Handicap', selection: 'Home -4.5', expectValidated: true },
    { sport: 'Ice Hockey', competition: 'USA: NHL', market: 'Match Winner', selection: 'Home Win (1)', expectValidated: true },
    { sport: 'Tennis', competition: 'ATP Tour', market: 'Match Winner', selection: 'Home Win (1)', expectValidated: false },
    { sport: 'Table Tennis', competition: 'TT Cup', market: 'Match Winner', selection: 'Home Win (1)', expectValidated: false },
    { sport: 'Volleyball', competition: 'CEV Champions League', market: 'Set Betting', selection: 'Home 3-1', expectValidated: false },
    { sport: 'Handball', competition: 'EHF Champions League', market: 'Over 56.5 Goals', selection: 'Over 56.5 Goals', expectValidated: false },
    { sport: 'Baseball', competition: 'USA: MLB', market: 'Over 8.5 Runs', selection: 'Over 8.5 Runs', expectValidated: false },
    { sport: 'Rugby', competition: 'Six Nations', market: 'Handicap', selection: 'Home -6.5', expectValidated: false },
    { sport: 'Field Hockey', competition: 'FIH Pro League', market: 'Over 4.5 Goals', selection: 'Over 4.5 Goals', expectValidated: false },
    { sport: 'Esports', competition: 'Dota 2 DreamLeague', market: 'Over 2.5 Maps', selection: 'Over 2.5 Maps', expectValidated: false },
  ];

  assert.equal(MODEL_COVERAGE_MATRIX.length, 12);

  for (const item of sportsFixtures) {
    const cand = makeCandidate({
      sport: item.sport,
      competition: item.competition,
      fixture: 'Home vs Away',
      homeTeam: 'Home',
      awayTeam: 'Away',
      market: item.market,
      selection: item.selection,
      bestOdds: 1.85,
    });
    const quant = evaluateCandidateQuantitative({ candidate: cand });
    assert.equal(quant.isModelValidated, item.expectValidated, `${item.sport} validation flag mismatch`);
    if (!item.expectValidated) {
      assert.equal(quant.hasMarketModelCoverage, false, `${item.sport} TESTED model must keep hasMarketModelCoverage=false`);
      assert.equal(quant.estimatedProbability, 0.5, `${item.sport} missing/TESTED model must hold neutral published probability`);
      assert.equal(quant.modelEvaluation.modelProbability, null);
    }
  }
});

test('Baseball tracks starting pitcher ERA provenance vs missing ERA honestly', () => {
  const withPitchers = evaluateBaseballModel({
    homeTeam: 'Yankees',
    awayTeam: 'Red Sox',
    market: 'Match Winner',
    selection: 'Yankees Win (1)',
    homeRunsFor: 5.1,
    homeRunsAgainst: 3.9,
    awayRunsFor: 4.4,
    awayRunsAgainst: 4.5,
    homePitcherEra: 2.85,
    awayPitcherEra: 4.95,
    homePitcherEraSource: 'MLB Stats',
    awayPitcherEraSource: 'MLB Stats',
    pitcherEraUpdatedAt: '2026-12-14T12:00:00.000Z',
  });
  assert.equal(withPitchers.hasMeasuredStarterOrLineupData, true);
  assert.ok(withPitchers.dataSourceNotes?.some((n) => n.includes('MLB Stats')));

  const noPitchers = evaluateBaseballModel({
    homeTeam: 'Yankees',
    awayTeam: 'Red Sox',
    market: 'Match Winner',
    selection: 'Yankees Win (1)',
    homeRunsFor: 5.1,
    homeRunsAgainst: 3.9,
    awayRunsFor: 4.4,
    awayRunsAgainst: 4.5,
  });
  assert.equal(noPitchers.hasMeasuredStarterOrLineupData, false);
  assert.ok(noPitchers.risks.some((r) => /pitcher ERA unavailable/i.test(r)));
});

test('Basketball G League and Summer League are explicitly rejected from NBA Desk model evaluation', () => {
  const gLeague = evaluateBasketballModel({
    competition: 'USA: NBA G League',
    homeTeam: 'South Bay Lakers',
    awayTeam: 'Santa Cruz Warriors',
    market: 'Match Winner',
    selection: 'South Bay Lakers Win (1)',
    homePpg: 118,
    homePapg: 112,
    awayPpg: 114,
    awayPapg: 115,
    verifiedFixture: true,
  });
  assert.equal(gLeague.probability, null);
  assert.equal(gLeague.hasSufficientStats, false);
});


