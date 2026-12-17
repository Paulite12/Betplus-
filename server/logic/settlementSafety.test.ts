import test from 'node:test';
import assert from 'node:assert/strict';
import {
  auditMarketSettlementSupport,
  isPeriodMarket,
  settlePredictionMarket,
} from './marketMath';

const base = {
  homeTeam: 'Arsenal',
  awayTeam: 'Chelsea',
  homeScore: 2,
  awayScore: 1,
  eventState: 'FINISHED' as const,
  sport: 'football',
};

test('does not settle regulation football markets from overtime-inclusive scores', () => {
  const result = settlePredictionMarket({
    ...base,
    market: 'Match Winner',
    selection: 'Arsenal',
    scoreUnit: 'goals',
    scoreScope: 'FINAL_INCL_OVERTIME',
    wentToOvertime: true,
  });
  assert.equal(result.status, 'RESULT UNCONFIRMED');
});

test('period markets require period scores instead of full-time scores', () => {
  assert.equal(isPeriodMarket('1st Half Over/Under', 'Over 1.5'), true);
  const result = settlePredictionMarket({ ...base, market: '1st Half Over/Under', selection: 'Over 1.5' });
  assert.equal(result.status, 'RESULT UNCONFIRMED');
});

test('ambiguous whole-number and quarter handicaps remain unconfirmed', () => {
  for (const selection of ['Arsenal +1', 'Arsenal -0.25']) {
    const result = settlePredictionMarket({ ...base, market: 'Asian Handicap', selection });
    assert.equal(result.status, 'RESULT UNCONFIRMED');
  }
});

test('team totals without an identifiable team remain unconfirmed', () => {
  const result = settlePredictionMarket({ ...base, market: 'Team Total Goals', selection: 'Over 1.5' });
  assert.equal(result.status, 'RESULT UNCONFIRMED');
});

test('set scores settle tennis set totals and Match Winner but refuse game totals', () => {
  const gameTotal = settlePredictionMarket({
    ...base,
    sport: 'tennis',
    market: 'Total Games',
    selection: 'Over 22.5',
    scoreUnit: 'sets',
  });
  assert.equal(gameTotal.status, 'RESULT UNCONFIRMED');

  const setMatchWinner = settlePredictionMarket({
    homeTeam: 'Sinner',
    awayTeam: 'Alcaraz',
    homeScore: 2,
    awayScore: 1,
    eventState: 'FINISHED',
    sport: 'Tennis',
    market: 'Match Winner',
    selection: 'Sinner Win (1)',
    scoreUnit: 'sets',
  });
  assert.equal(setMatchWinner.status, 'WON');

  const walkover = settlePredictionMarket({
    homeTeam: 'Sinner',
    awayTeam: 'Alcaraz',
    homeScore: null,
    awayScore: null,
    eventState: 'WALKOVER',
    sport: 'Tennis',
    market: 'Match Winner',
    selection: 'Sinner Win (1)',
  });
  assert.equal(walkover.status, 'RESULT UNCONFIRMED');
});

test('ice hockey differentiates 60m regulation 1X2 from overtime-inclusive Moneyline', () => {
  const otIncl1X2 = settlePredictionMarket({
    homeTeam: 'Oilers',
    awayTeam: 'Flames',
    homeScore: 4,
    awayScore: 3,
    eventState: 'FINISHED',
    sport: 'Ice Hockey',
    market: 'Match Result (1X2)',
    selection: 'Oilers Win (1)',
    scoreUnit: 'goals',
    scoreScope: 'FINAL_INCL_OVERTIME',
    wentToOvertime: true,
  });
  assert.equal(otIncl1X2.status, 'RESULT UNCONFIRMED');

  const otInclMl = settlePredictionMarket({
    homeTeam: 'Oilers',
    awayTeam: 'Flames',
    homeScore: 4,
    awayScore: 3,
    eventState: 'FINISHED',
    sport: 'Ice Hockey',
    market: 'Match Winner (incl. OT)',
    selection: 'Oilers Win (1)',
    scoreUnit: 'goals',
    scoreScope: 'FINAL_INCL_OVERTIME',
    wentToOvertime: true,
  });
  assert.equal(otInclMl.status, 'WON');
});

test('baseball accepts runs scoreUnit for Over/Under Runs totals and Run Line', () => {
  const ouRuns = settlePredictionMarket({
    homeTeam: 'Yankees',
    awayTeam: 'Red Sox',
    homeScore: 6,
    awayScore: 4,
    eventState: 'FINISHED',
    sport: 'Baseball',
    market: 'Over 8.5 Runs',
    selection: 'Over 8.5 Runs',
    scoreUnit: 'runs',
    scoreScope: 'FINAL_INCL_OVERTIME',
  });
  assert.equal(ouRuns.status, 'WON');
});

test('unrecognised markets remain unconfirmed and settlement audit flags unsupported markets', () => {
  const result = settlePredictionMarket({ ...base, market: 'Player Props', selection: 'Player to score' });
  assert.equal(result.status, 'RESULT UNCONFIRMED');

  assert.equal(auditMarketSettlementSupport('Football', 'Match Winner', 'Home').status, 'SUPPORTED');
  assert.equal(auditMarketSettlementSupport('Ice Hockey', 'Match Result (1X2)', 'Home').status, 'PARTIAL');
  assert.equal(auditMarketSettlementSupport('Badminton', 'Match Winner', 'Home').status, 'UNCONFIRMED');
  assert.equal(auditMarketSettlementSupport('Football', 'Asian Handicap', 'Home -0.25').status, 'UNCONFIRMED');
});

