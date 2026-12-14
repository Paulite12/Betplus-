import test from 'node:test';
import assert from 'node:assert/strict';
import { isPeriodMarket, settlePredictionMarket } from './marketMath';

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

test('set scores do not settle tennis game totals', () => {
  const result = settlePredictionMarket({
    ...base,
    sport: 'tennis',
    market: 'Total Games',
    selection: 'Over 22.5',
    scoreUnit: 'sets',
  });
  assert.equal(result.status, 'RESULT UNCONFIRMED');
});

test('unrecognised markets remain unconfirmed', () => {
  const result = settlePredictionMarket({ ...base, market: 'Player Props', selection: 'Player to score' });
  assert.equal(result.status, 'RESULT UNCONFIRMED');
});
