import test from 'node:test';
import assert from 'node:assert/strict';
import { parseApiSportsRugbyGames } from './resultStatus';

test('rugby parser reads documented full-time and after-extra-time scores', () => {
  const outcomes = parseApiSportsRugbyGames({
    response: [
      {
        status: { short: 'FT' },
        teams: { home: { name: 'Bordeaux Begles' }, away: { name: 'Clermont' } },
        scores: { home: 23, away: 19 },
      },
      {
        status: { short: 'AET' },
        teams: { home: { name: 'Stade Francais' }, away: { name: 'Toulon' } },
        scores: { home: 28, away: 24 },
      },
    ],
  });

  const fullTime = outcomes.get('rugby::bordeaux begles::clermont');
  const extraTime = outcomes.get('rugby::stade francais::toulon');
  assert.equal(fullTime?.homeScore, 23);
  assert.equal(fullTime?.awayScore, 19);
  assert.equal(fullTime?.eventState, 'FINISHED');
  assert.equal(extraTime?.homeScore, 28);
  assert.equal(extraTime?.awayScore, 24);
  assert.equal(extraTime?.eventState, 'FINISHED');
});

test('rugby parser maps postponed, cancelled and abandoned events without scores', () => {
  const outcomes = parseApiSportsRugbyGames({
    response: [
      { status: { short: 'POST' }, teams: { home: { name: 'Leinster' }, away: { name: 'Munster' } } },
      { status: { short: 'CANC' }, teams: { home: { name: 'Bath' }, away: { name: 'Saracens' } } },
      { status: { short: 'ABD' }, teams: { home: { name: 'Toulouse' }, away: { name: 'La Rochelle' } } },
    ],
  });

  assert.equal(outcomes.get('rugby::leinster::munster')?.eventState, 'POSTPONED');
  assert.equal(outcomes.get('rugby::bath::saracens')?.eventState, 'CANCELLED');
  assert.equal(outcomes.get('rugby::toulouse::la rochelle')?.eventState, 'ABANDONED');
});

test('rugby parser leaves awarded, interrupted, live and scoreless records unconfirmed', () => {
  const outcomes = parseApiSportsRugbyGames({
    response: [
      { status: { short: 'AW' }, teams: { home: { name: 'Awarded Home' }, away: { name: 'Awarded Away' } }, scores: { home: 20, away: 0 } },
      { status: { short: 'INTR' }, teams: { home: { name: 'Interrupted Home' }, away: { name: 'Interrupted Away' } } },
      { status: { short: '1H' }, teams: { home: { name: 'Live Home' }, away: { name: 'Live Away' } } },
      { status: { short: 'FT' }, teams: { home: { name: 'Missing Score Home' }, away: { name: 'Missing Score Away' } }, scores: { home: null, away: null } },
    ],
  });

  assert.equal(outcomes.size, 0);
});

test('rugby parser excludes ambiguous duplicate team pairings', () => {
  const outcomes = parseApiSportsRugbyGames({
    response: [
      { status: { short: 'FT' }, teams: { home: { name: 'Team A' }, away: { name: 'Team B' } }, scores: { home: 20, away: 10 } },
      { status: { short: 'FT' }, teams: { home: { name: 'Team A' }, away: { name: 'Team B' } }, scores: { home: 14, away: 18 } },
    ],
  });

  assert.equal(outcomes.size, 0);
});
