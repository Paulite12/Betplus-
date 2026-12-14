import test from 'node:test';
import assert from 'node:assert/strict';
import { selectEspnTargets, selectOddsSportKeys } from './externalResearch';

test('odds research only selects leagues represented in candidate competitions', () => {
  const activeSports = [
    { key: 'soccer_epl', group: 'Soccer', title: 'EPL', active: true },
    { key: 'soccer_spain_la_liga', group: 'Soccer', title: 'La Liga', active: true },
    { key: 'basketball_nba', group: 'Basketball', title: 'NBA', active: true },
    { key: 'icehockey_nhl', group: 'Ice Hockey', title: 'NHL', active: true },
  ];
  const candidates = [
    { sport: 'Football', competition: 'England Premier League' },
    { sport: 'Football', competition: 'England Premier League' },
    { sport: 'Basketball', competition: 'NBA' },
  ];

  assert.deepEqual(selectOddsSportKeys(activeSports, candidates), ['soccer_epl', 'basketball_nba']);
});

test('odds research does not fall back to unrelated leagues for an unmapped competition', () => {
  const activeSports = [
    { key: 'soccer_epl', group: 'Soccer', title: 'EPL', active: true },
    { key: 'basketball_nba', group: 'Basketball', title: 'NBA', active: true },
  ];
  const candidates = [
    { sport: 'Football', competition: 'Nigerian National League' },
    { sport: 'Tennis', competition: 'ATP Challenger Tour' },
  ];

  assert.deepEqual(selectOddsSportKeys(activeSports, candidates), []);
});

test('odds research respects the configured maximum and ignores inactive leagues', () => {
  const activeSports = [
    { key: 'soccer_epl', group: 'Soccer', title: 'Premier League', active: true },
    { key: 'soccer_spain_la_liga', group: 'Soccer', title: 'La Liga', active: true },
    { key: 'soccer_italy_serie_a', group: 'Soccer', title: 'Serie A', active: true },
    { key: 'soccer_germany_bundesliga', group: 'Soccer', title: 'Bundesliga', active: true },
    { key: 'soccer_france_ligue_one', group: 'Soccer', title: 'Ligue 1', active: false },
  ];
  const candidates = [
    { sport: 'Football', competition: 'Premier League' },
    { sport: 'Football', competition: 'La Liga' },
    { sport: 'Football', competition: 'Serie A' },
    { sport: 'Football', competition: 'Bundesliga' },
    { sport: 'Football', competition: 'Ligue 1' },
  ];

  assert.equal(selectOddsSportKeys(activeSports, candidates, 3).length, 3);
  assert.ok(!selectOddsSportKeys(activeSports, candidates).includes('soccer_france_ligue_one'));
});

test('ESPN target selector reserves NBA/NHL slots and includes Greek Super League before slicing', () => {
  const candidates = [
    { sport: 'Football', competition: 'England: Premier League' },
    { sport: 'Football', competition: 'England: Championship' },
    { sport: 'Football', competition: 'Germany: Bundesliga' },
    { sport: 'Football', competition: 'Italy: Serie A' },
    { sport: 'Football', competition: 'Spain: LaLiga' },
    { sport: 'Football', competition: 'France: Ligue 1' },
    { sport: 'Football', competition: 'Netherlands: Eredivisie' },
    { sport: 'Football', competition: 'Portugal: Liga Portugal' },
    { sport: 'Football', competition: 'Austria: Bundesliga' },
    { sport: 'Football', competition: 'Belgium: Jupiler Pro League' },
    { sport: 'Football', competition: 'Scotland: Premiership' },
    { sport: 'Football', competition: 'Turkey: Super Lig' },
    { sport: 'Football', competition: 'Greece: Super League' },
    { sport: 'Basketball', competition: 'USA: NBA' },
    { sport: 'Ice Hockey', competition: 'USA: NHL' },
  ];

  const targets = selectEspnTargets(candidates, 15);
  const paths = targets.map((t) => t.path);
  assert.ok(paths.includes('basketball/nba'), 'NBA must not be truncated by football leagues');
  assert.ok(paths.includes('hockey/nhl'), 'NHL must not be truncated by football leagues');
  assert.ok(paths.includes('soccer/gre.1'), 'Greek Super League must be included');
});

test('ESPN target selector includes WNBA, NCAAM, and MLB when present in candidates', () => {
  const candidates = [
    { sport: 'Basketball', competition: 'USA: WNBA' },
    { sport: 'Basketball', competition: 'USA: NCAA Basketball' },
    { sport: 'Baseball', competition: 'USA: MLB' },
  ];
  const paths = selectEspnTargets(candidates, 15).map((t) => t.path);
  assert.ok(paths.includes('basketball/wnba'));
  assert.ok(paths.includes('basketball/mens-college-basketball'));
  assert.ok(paths.includes('baseball/mlb'));
});

