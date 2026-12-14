import test from 'node:test';
import assert from 'node:assert/strict';
import { parseApiSportsBaseballGames } from './resultStatus';

test('baseball parser reads documented final score and exact team pairing', () => {
  const outcomes = parseApiSportsBaseballGames({
    response: [{
      status: { short: 'FT' },
      teams: { home: { name: 'Boston Red Sox' }, away: { name: 'Chicago Cubs' } },
      scores: { home: { total: 5 }, away: { total: 3 } },
    }],
  });

  const outcome = outcomes.get('baseball::boston red sox::chicago cubs');
  assert.ok(outcome);
  assert.equal(outcome.homeScore, 5);
  assert.equal(outcome.awayScore, 3);
  assert.equal(outcome.eventState, 'FINISHED');
  assert.equal(outcome.provider, 'API-Sports Baseball');
});

test('baseball parser records postponed, cancelled and abandoned events without inventing scores', () => {
  const outcomes = parseApiSportsBaseballGames({
    response: [
      { status: { short: 'POST' }, teams: { home: { name: 'Atlanta Braves' }, away: { name: 'Miami Marlins' } } },
      { status: { short: 'CANC' }, teams: { home: { name: 'Tampa Bay Rays' }, away: { name: 'Baltimore Orioles' } } },
      { status: { short: 'ABD' }, teams: { home: { name: 'Seattle Mariners' }, away: { name: 'Texas Rangers' } } },
    ],
  });

  assert.equal(outcomes.get('baseball::atlanta braves::miami marlins')?.eventState, 'POSTPONED');
  assert.equal(outcomes.get('baseball::tampa bay rays::baltimore orioles')?.eventState, 'CANCELLED');
  assert.equal(outcomes.get('baseball::seattle mariners::texas rangers')?.eventState, 'ABANDONED');
  for (const outcome of outcomes.values()) {
    assert.equal(outcome.homeScore, null);
    assert.equal(outcome.awayScore, null);
  }
});

test('baseball parser ignores live, interrupted, malformed and scoreless finished records', () => {
  const outcomes = parseApiSportsBaseballGames({
    response: [
      { status: { short: 'IN7' }, teams: { home: { name: 'Live Home' }, away: { name: 'Live Away' } } },
      { status: { short: 'INTR' }, teams: { home: { name: 'Interrupted Home' }, away: { name: 'Interrupted Away' } } },
      { status: { short: 'FT' }, teams: { home: { name: 'No Score Home' }, away: { name: 'No Score Away' } }, scores: { home: { total: null }, away: { total: null } } },
      { status: { short: 'FT' }, teams: { home: { name: 'Missing Away' } }, scores: { home: { total: 2 }, away: { total: 1 } } },
    ],
  });

  assert.equal(outcomes.size, 0);
});

test('baseball parser excludes same-team doubleheaders because fixture identity is ambiguous', () => {
  const outcomes = parseApiSportsBaseballGames({
    response: [
      { status: { short: 'FT' }, teams: { home: { name: 'New York Yankees' }, away: { name: 'Boston Red Sox' } }, scores: { home: { total: 4 }, away: { total: 2 } } },
      { status: { short: 'FT' }, teams: { home: { name: 'New York Yankees' }, away: { name: 'Boston Red Sox' } }, scores: { home: { total: 1 }, away: { total: 3 } } },
    ],
  });

  assert.equal(outcomes.size, 0);
});
