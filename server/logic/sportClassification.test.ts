import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySportAndCompetition } from './sportClassification';

test('resolves historical competition keyword-trap misclassifications accurately', () => {
  const traps: Array<{
    input: Parameters<typeof classifySportAndCompetition>[0];
    expectedSport: string;
    label: string;
  }> = [
    {
      label: 'Copa del Rey football',
      input: { competition: 'Spain: Copa del Rey', homeTeam: 'Real Betis', awayTeam: 'Sevilla' },
      expectedSport: 'Football',
    },
    {
      label: 'Copa del Rey Baloncesto basketball',
      input: { competition: 'Spain: Copa del Rey Baloncesto ACB', homeTeam: 'Real Madrid', awayTeam: 'Barcelona' },
      expectedSport: 'Basketball',
    },
    {
      label: 'US Open Cup football (not Tennis US Open)',
      input: { competition: 'USA: Lamar Hunt US Open Cup', homeTeam: 'LAFC', awayTeam: 'Austin FC' },
      expectedSport: 'Football',
    },
    {
      label: 'US Open tennis slam',
      input: { competition: 'US Open Men Singles', homeTeam: 'Carlos Alcaraz', awayTeam: 'Jannik Sinner' },
      expectedSport: 'Tennis',
    },
    {
      label: 'Hockey India League -> Field Hockey (not Ice Hockey)',
      input: { sportHint: 'Hockey', competition: 'Hockey India League', homeTeam: 'Soorma HC', awayTeam: 'Rarh Bengal Tigers' },
      expectedSport: 'Field Hockey',
    },
    {
      label: 'Premier League Darts -> Darts (not Football Premier League)',
      input: { competition: 'PDC Premier League Darts', homeTeam: 'Luke Littler', awayTeam: 'Michael van Gerwen' },
      expectedSport: 'Darts',
    },
    {
      label: 'NFL -> American Football (not Association Football)',
      input: { competition: 'USA: NFL', homeTeam: 'Kansas City Chiefs', awayTeam: 'Buffalo Bills' },
      expectedSport: 'American Football',
    },
    {
      label: 'NCAA Football -> American Football (not Association Football)',
      input: { competition: 'NCAA Football', homeTeam: 'Alabama', awayTeam: 'Georgia' },
      expectedSport: 'American Football',
    },
    {
      label: 'Beach Soccer -> Beach Soccer (not Association Football)',
      input: { competition: 'FIFA Beach Soccer World Cup', homeTeam: 'Brazil', awayTeam: 'Portugal' },
      expectedSport: 'Beach Soccer',
    },
    {
      label: 'Wimbledon / ATP / WTA -> Tennis',
      input: { competition: 'Wimbledon ATP Singles', homeTeam: 'Novak Djokovic', awayTeam: 'Taylor Fritz' },
      expectedSport: 'Tennis',
    },
    {
      label: 'TT Cup -> Table Tennis (not Tennis)',
      input: { sectionName: 'Tennis Tips', competition: 'Czech Republic: TT Cup', homeTeam: 'Novak J.', awayTeam: 'Klima P.' },
      expectedSport: 'Table Tennis',
    },
    {
      label: 'Badminton BWF -> Badminton',
      input: { competition: 'BWF World Tour All England Badminton', homeTeam: 'Viktor Axelsen', awayTeam: 'Shi Yuqi' },
      expectedSport: 'Badminton',
    },
  ];

  for (const tc of traps) {
    const res = classifySportAndCompetition(tc.input);
    assert.equal(res.sport, tc.expectedSport, `${tc.label}: got ${res.sport} (${res.reason})`);
    assert.equal(res.status, 'IDENTIFIED');
    assert.ok(res.signals.length > 0);
  }
});

test('never defaults unknown competitions or conflicting signals to Football', () => {
  const unknown = classifySportAndCompetition({
    sectionName: 'Daily Tips',
    competition: 'Regional President Cup 2026',
    homeTeam: 'Alpha Club',
    awayTeam: 'Beta Club',
  });
  assert.equal(unknown.sport, 'Unknown');
  assert.equal(unknown.status, 'UNKNOWN');
  assert.ok(unknown.reason.length > 10);

  const empty = classifySportAndCompetition({});
  assert.equal(empty.sport, 'Unknown');
  assert.equal(empty.status, 'UNKNOWN');

  // Conflicting equal-weight sports must return Unknown with conflict explanation
  const conflict = classifySportAndCompetition({
    sportHint: 'Handball',
    competition: 'USA: NBA',
    homeTeam: 'Team One',
    awayTeam: 'Team Two',
  });
  assert.equal(conflict.sport, 'Unknown');
  assert.equal(conflict.status, 'UNKNOWN');
  assert.match(conflict.reason, /conflicting sport signals/i);
});
