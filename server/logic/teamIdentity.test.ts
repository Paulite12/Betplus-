import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCanonicalEventKey,
  canonicalTeamName,
  deterministicTeamId,
  extractTeamQualifiers,
  isReversedMatchup,
  isSameMatchup,
  matchMatchupsWithContext,
  teamSimilarity,
} from './teamIdentity';

test('aliases of the same club match', () => {
  assert.equal(teamSimilarity('Man United', 'Manchester United'), 1);
  assert.equal(teamSimilarity('Man Utd', 'Manchester United'), 1);
  assert.equal(teamSimilarity('PSG', 'Paris Saint-Germain'), 1);
  assert.equal(teamSimilarity('Wolves', 'Wolverhampton Wanderers'), 1);
  assert.equal(teamSimilarity('Inter', 'Inter Milan'), 1);
  assert.ok(teamSimilarity('Brighton', 'Brighton & Hove Albion') >= 0.6);
  assert.equal(canonicalTeamName('Bayern Munich'), canonicalTeamName('Bayern München'));
  assert.equal(teamSimilarity('Ajax', 'Ajax Amsterdam'), 1);
  assert.equal(teamSimilarity('Royale Union SG', 'Union St.-Gilloise'), 1);
  assert.equal(teamSimilarity('PSV', 'PSV Eindhoven'), 1);
  assert.equal(teamSimilarity('AZ', 'AZ Alkmaar'), 1);
  assert.equal(teamSimilarity('Volos', 'Volos NFC'), 1);
});

test('gender, age-group and reserve sides never match the senior men\'s team', () => {
  for (const [a, b] of [
    ['Arsenal', 'Arsenal W'],
    ['Arsenal', 'Arsenal Women'],
    ['Barcelona', 'Barcelona B'],
    ['Real Madrid', 'Real Madrid Castilla'],
    ['Italy', 'Italy U19 W'],
    ['Italy', 'Italy U21'],
    ['Bayern Munich', 'Bayern Munich II'],
    ['Ajax', 'Jong Ajax'],
    ['Chelsea', 'Chelsea (W)'],
  ] as const) {
    assert.equal(teamSimilarity(a, b), 0, `${a} must not match ${b}`);
  }
  // ...but the same women's / youth side in two spellings does match.
  assert.equal(teamSimilarity('Arsenal W', 'Arsenal Women'), 1);
  assert.equal(teamSimilarity('Italy U19 W', 'Italy Women U19'), 1);
});

test('different clubs sharing a word do not match', () => {
  assert.ok(teamSimilarity('Inter Miami', 'Inter Milan') < 0.6);
  assert.ok(teamSimilarity('Real Madrid', 'Real Sociedad') < 0.6);
  assert.ok(teamSimilarity('Atletico Madrid', 'Atletico Mineiro') < 0.6);
  assert.ok(teamSimilarity('Sporting CP', 'Sporting Gijon') < 0.6);
  assert.ok(teamSimilarity('Manchester City', 'Manchester United') < 0.6);
});

test('qualifier extraction', () => {
  assert.deepEqual(extractTeamQualifiers('Lyon Women U19').qualifiers, { gender: 'women', ageGroup: 'u19', reserve: null });
  assert.deepEqual(extractTeamQualifiers('Atletico Madrid B').qualifiers, { gender: 'men', ageGroup: null, reserve: 'b' });
  assert.equal(extractTeamQualifiers('Liverpool').qualifiers.gender, 'men');
});

test('matchup helpers', () => {
  assert.equal(isSameMatchup('Man City', 'Chelsea', 'Manchester City', 'Chelsea FC'), true);
  assert.equal(isSameMatchup('Man City', 'Chelsea', 'Manchester City W', 'Chelsea W'), false);
  assert.equal(isReversedMatchup('Arsenal', 'Chelsea', 'Chelsea', 'Arsenal'), true);
  assert.equal(isSameMatchup('Arsenal', 'Chelsea', 'Chelsea', 'Arsenal'), false);
});

test('single-letter player/club initials never collide across siblings while matching unambiguous full names', () => {
  assert.equal(teamSimilarity('A. Zverev', 'M. Zverev'), 0);
  assert.equal(teamSimilarity('S. Williams', 'V. Williams'), 0);
  assert.equal(teamSimilarity('A. Zverev', 'Mischa Zverev'), 0);
  assert.equal(teamSimilarity('Real Madrid', 'A. Madrid'), 0);
  assert.ok(teamSimilarity('A. Zverev', 'Alexander Zverev') >= 0.65);
  assert.ok(teamSimilarity('J. Sinner', 'Jannik Sinner') >= 0.65);
  assert.ok(teamSimilarity('1. FC Koln', 'FC Koln') >= 0.9);
});

test('[SIMULATED] Stage 3 protects Barcelona vs Barcelona SC and distinct clubs sharing prefixes', () => {
  assert.ok(teamSimilarity('Barcelona', 'Barcelona SC') < 0.6);
  assert.ok(teamSimilarity('Red Star Belgrade', 'Red Star Paris') <= 0.35);
  assert.ok(teamSimilarity('Red Bull Salzburg', 'Red Bull Leipzig') <= 0.35);

  const direct = matchMatchupsWithContext({
    sportA: 'Football',
    competitionA: 'Premier League',
    homeA: 'Man United',
    awayA: 'Liverpool',
    sportB: 'Football',
    competitionB: 'England: Premier League',
    homeB: 'Manchester United',
    awayB: 'Liverpool FC',
  });
  assert.equal(direct.status, 'MATCH');

  const reversed = matchMatchupsWithContext({
    sportA: 'Football',
    competitionA: 'Premier League',
    homeA: 'Arsenal',
    awayA: 'Chelsea',
    sportB: 'Football',
    competitionB: 'Premier League',
    homeB: 'Chelsea',
    awayB: 'Arsenal',
  });
  assert.equal(reversed.status, 'REVERSED');

  const hId = deterministicTeamId('Football', 'Manchester United');
  const aId = deterministicTeamId('Football', 'Liverpool');
  const key = buildCanonicalEventKey({
    sport: 'Football',
    competitionNormalized: 'Premier League',
    kickoffUtc: '2026-12-16T19:00:00.000Z',
    dateKey: '2026-12-16',
    homeTeamId: hId,
    awayTeamId: aId,
  });
  assert.ok(key.startsWith('football::premier_league::2026-12-16T19::'));
});

test('multi-sport club prefixes, Arabic al/el, Turkish kulubu/genclik, and (EGY) tags match safely', () => {
  assert.ok(teamSimilarity('Al Sharjah', 'Sharjah FC') >= 0.8);
  assert.ok(teamSimilarity('Al Ain', 'Al Ain FC') >= 0.9);
  assert.ok(teamSimilarity('Al Kuwait', 'Kuwait SC') >= 0.8);
  assert.ok(teamSimilarity('Al Fahaheel', 'Al-Fahaheel') >= 0.95);
  assert.ok(teamSimilarity('Basket Zivinice', 'KK Basket Zivinice') >= 0.95);
  assert.ok(teamSimilarity('Sebat Spor Kulubu', 'Sebat Genclik Spor') >= 0.8);
  assert.ok(teamSimilarity('Teuta', 'KF Teuta') >= 0.95);
  assert.ok(teamSimilarity('Al Ahly', 'AL Ahly SC (EGY)') >= 0.95);

  // Conflict guards must remain intact for distinct Al-* clubs and qualifier mismatches
  assert.ok(teamSimilarity('Al Nasr', 'Al Ain') <= 0.35);
  assert.ok(teamSimilarity('Al Sharjah', 'Al Ittihad') <= 0.35);
  assert.equal(teamSimilarity('Al Ahly', 'Al Ahly Women'), 0);
  assert.equal(teamSimilarity('United FC U23', 'Dubai United'), 0);
});
