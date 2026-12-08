import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBet360ScoreText,
  parseSportyBetEventOutcome,
  resolvePredictionAgainstOutcome,
} from './resultsTracker';

test('parseBet360ScoreText strips kickoff times and extracts only genuine scores', () => {
  assert.equal(parseBet360ScoreText('18:00 Real Avila vs Getafe Under 3.5'), null);
  assert.equal(parseBet360ScoreText('20:00 Juventus vs Sassuolo'), null);
  const realScore = parseBet360ScoreText('20:00 Juventus vs Sassuolo 2-1 FT');
  assert.deepEqual(realScore, { homeScore: 2, awayScore: 1, raw: '2-1' });
});

test('parseSportyBetEventOutcome & resolvePredictionAgainstOutcome handle Football, Tennis, Retired VOID, and Hockey OT accurately', () => {
  // 1. Tennis ITF finished match where SportyBet keeps status=3 ("set 3") with settled markets
  const mettrauxOutcome = parseSportyBetEventOutcome(
    {
      eventId: 'sr:match:1',
      status: 3,
      matchStatus: 'set 3',
      setScore: '1:2',
      gameScore: ['7:6', '6:7', '4:6'],
      sport: { name: 'Tennis' },
      markets: [
        {
          id: '186',
          specifier: '',
          status: 3,
          outcomes: [{ id: '5', isWinning: 1, refundFactor: 0 }],
        },
      ],
    },
    'SportyBet Ticket (TCRTGR)'
  );
  assert.ok(mettrauxOutcome);
  assert.equal(mettrauxOutcome.homeScore, 1);
  assert.equal(mettrauxOutcome.awayScore, 2);

  const mettrauxSettled = resolvePredictionAgainstOutcome({
    pred: {
      sport: 'Tennis',
      market: 'Match Winner',
      ourSelection: 'Gatica B. Win (2)',
      homeTeam: 'Mettraux M.',
      awayTeam: 'Gatica B.',
    },
    outcome: mettrauxOutcome,
    sbTarget: {
      eventId: 'sr:match:1',
      marketId: '186',
      specifier: '',
      outcomeId: '5',
      fixtureKey: '2026-12-03::Mettraux M. vs Gatica B.',
    },
  });
  assert.equal(mettrauxSettled.status, 'WON');
  assert.equal(mettrauxSettled.actualScore, '1-2');

  // 2. Tennis Retired match -> VOID
  const retiredOutcome = parseSportyBetEventOutcome(
    {
      eventId: 'sr:match:2',
      status: 4,
      matchStatus: 'Retired',
      setScore: '1:0',
      gameScore: ['6:2', '5:0'],
      sport: { name: 'Tennis' },
      markets: [
        {
          id: '186',
          specifier: '',
          status: 3,
          outcomes: [{ id: '4', isWinning: 0, refundFactor: 1 }],
        },
      ],
    },
    'SportyBet Official Match Feed'
  );
  assert.ok(retiredOutcome);
  const retiredSettled = resolvePredictionAgainstOutcome({
    pred: {
      sport: 'Tennis',
      market: 'Match Winner',
      ourSelection: 'Maxted L. Win (1)',
      homeTeam: 'Maxted L.',
      awayTeam: 'Ursu V.',
    },
    outcome: retiredOutcome,
  });
  assert.equal(retiredSettled.status, 'VOID');

  // 3. Ice Hockey 4-period OT score: regulation 1X2 uses 3 periods (2-2 draw -> Home Win LOST), while OT Winner uses full 3-2 (WON)
  const hockeyOtOutcome = parseSportyBetEventOutcome(
    {
      eventId: 'sr:match:3',
      status: 4,
      matchStatus: 'Ended',
      setScore: '3:2',
      gameScore: ['1:0', '0:1', '1:1', '1:0'],
      sport: { name: 'Ice Hockey' },
    },
    'SportyBet Official Match Feed'
  );
  assert.ok(hockeyOtOutcome);
  const hockey1X2 = resolvePredictionAgainstOutcome({
    pred: {
      sport: 'Ice Hockey',
      market: 'Match Result (1X2)',
      ourSelection: 'HomeTeam Win (1)',
      homeTeam: 'HomeTeam',
      awayTeam: 'AwayTeam',
    },
    outcome: hockeyOtOutcome,
  });
  assert.equal(hockey1X2.status, 'LOST');
  assert.equal(hockey1X2.actualScore, '2-2');

  const hockeyInclOt = resolvePredictionAgainstOutcome({
    pred: {
      sport: 'Ice Hockey',
      market: 'Winner (incl. overtime)',
      ourSelection: 'HomeTeam Win (1)',
      homeTeam: 'HomeTeam',
      awayTeam: 'AwayTeam',
    },
    outcome: hockeyOtOutcome,
  });
  assert.equal(hockeyInclOt.status, 'WON');
  assert.equal(hockeyInclOt.actualScore, '3-2');
});
