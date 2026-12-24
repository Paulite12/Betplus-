import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupVerifiedOutcomeByTeamMatch } from './resultsTracker';
import { canonicalTeamKey } from '../logic/teamIdentity';
import type { VerifiedOutcome } from './resultStatus';

function makeOutcome(homeScore: number, awayScore: number, provider = 'LiveScore'): VerifiedOutcome {
  return {
    homeScore,
    awayScore,
    eventState: 'FINISHED',
    provider,
    notes: `${homeScore}-${awayScore}`,
    scoreUnit: 'goals',
    scoreScope: 'REGULATION',
    wentToOvertime: false,
  };
}

test('lookupVerifiedOutcomeByTeamMatch resolves exact canonical keys immediately', () => {
  const map = new Map<string, VerifiedOutcome>();
  const h = canonicalTeamKey('Elgin City');
  const a = canonicalTeamKey('Forfar Athletic');
  map.set(`football::${h}::${a}`, makeOutcome(0, 4));

  const res = lookupVerifiedOutcomeByTeamMatch(map, 'football', 'Elgin City', 'Forfar Athletic');
  assert.ok(res);
  assert.equal(res.homeScore, 0);
  assert.equal(res.awayScore, 4);
});

test('lookupVerifiedOutcomeByTeamMatch resolves club suffix variations across prior-day stuck matches', () => {
  const map = new Map<string, VerifiedOutcome>();
  const add = (home: string, away: string, hs: number, as: number, provider = 'LiveScore') => {
    map.set(
      `football::${canonicalTeamKey(home)}::${canonicalTeamKey(away)}`,
      makeOutcome(hs, as, provider)
    );
  };

  add('Portmore United', 'Cavalier SC', 2, 0);
  add('Stranraer', 'Annan Athletic', 2, 4);
  add('Brighton & Hove Albion', 'Ipswich Town', 4, 0, 'ESPN');
  add('Swansea City', 'Preston North End', 1, 1, 'ESPN');

  const portmore = lookupVerifiedOutcomeByTeamMatch(map, 'football', 'Portmore', 'Cavalier');
  assert.equal(portmore?.homeScore, 2);
  assert.equal(portmore?.awayScore, 0);

  const stranraer = lookupVerifiedOutcomeByTeamMatch(map, 'football', 'Stranraer', 'Annan');
  assert.equal(stranraer?.homeScore, 2);
  assert.equal(stranraer?.awayScore, 4);

  const brighton = lookupVerifiedOutcomeByTeamMatch(map, 'football', 'Brighton', 'Ipswich');
  assert.equal(brighton?.homeScore, 4);
  assert.equal(brighton?.awayScore, 0);

  const swansea = lookupVerifiedOutcomeByTeamMatch(map, 'football', 'Swansea', 'Preston');
  assert.equal(swansea?.homeScore, 1);
  assert.equal(swansea?.awayScore, 1);
});

test('lookupVerifiedOutcomeByTeamMatch enforces women, youth, and reserve qualifier guards', () => {
  const map = new Map<string, VerifiedOutcome>();
  map.set(`football::${canonicalTeamKey('Arsenal Women')}::${canonicalTeamKey('Chelsea Women')}`, makeOutcome(1, 0));
  map.set(`football::${canonicalTeamKey('Arsenal U23')}::${canonicalTeamKey('Chelsea U23')}`, makeOutcome(3, 2));

  assert.equal(
    lookupVerifiedOutcomeByTeamMatch(map, 'football', 'Arsenal', 'Chelsea'),
    undefined
  );
  assert.equal(
    lookupVerifiedOutcomeByTeamMatch(map, 'football', 'Arsenal U21', 'Chelsea U21'),
    undefined
  );
  const wMatch = lookupVerifiedOutcomeByTeamMatch(map, 'football', 'Arsenal (W)', 'Chelsea W');
  assert.equal(wMatch?.homeScore, 1);
  assert.equal(wMatch?.awayScore, 0);
});

test('lookupVerifiedOutcomeByTeamMatch rejects ambiguous tied candidates instead of guessing', () => {
  const map = new Map<string, VerifiedOutcome>();
  map.set(`football::al ahli::al hilal`, makeOutcome(1, 0));
  map.set(`football::al ahli jeddah::al hilal riyadh`, makeOutcome(2, 1));

  // Query with two distinct equally plausible matches where neither is exact
  const mapTie = new Map<string, VerifiedOutcome>();
  mapTie.set(`football::united city::rangers fc`, makeOutcome(1, 0));
  mapTie.set(`football::united town::rangers sc`, makeOutcome(0, 2));

  assert.equal(
    lookupVerifiedOutcomeByTeamMatch(mapTie, 'football', 'United', 'Rangers'),
    undefined
  );
});

test('lookupVerifiedOutcomeByTeamMatch scopes lookups to the requested sport prefix', () => {
  const map = new Map<string, VerifiedOutcome>();
  map.set(`basketball::${canonicalTeamKey('Barcelona')}::${canonicalTeamKey('Real Madrid')}`, makeOutcome(84, 79));

  assert.equal(
    lookupVerifiedOutcomeByTeamMatch(map, 'football', 'Barcelona', 'Real Madrid'),
    undefined
  );
  assert.equal(
    lookupVerifiedOutcomeByTeamMatch(map, 'basketball', 'Barcelona', 'Real Madrid')?.homeScore,
    84
  );
});
