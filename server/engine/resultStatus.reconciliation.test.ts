import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileVerifiedOutcomes, type VerifiedOutcome } from './resultStatus';

const footballData: VerifiedOutcome = {
  homeScore: 2,
  awayScore: 1,
  eventState: 'FINISHED',
  provider: 'football-data.org',
  notes: 'Official score.',
};
const apiSports: VerifiedOutcome = {
  homeScore: 2,
  awayScore: 1,
  eventState: 'FINISHED',
  provider: 'API-Sports Football',
  notes: 'Verified score.',
};

test('reconciliation accepts matching final scores and records both providers', () => {
  const result = reconcileVerifiedOutcomes([footballData, apiSports]);
  assert.ok(result);
  assert.equal(result.eventState, 'FINISHED');
  assert.equal(result.homeScore, 2);
  assert.equal(result.awayScore, 1);
  assert.equal(result.provider, 'football-data.org + API-Sports Football');
  assert.match(result.notes, /Independent providers agree/);
});

test('reconciliation withholds settlement when final scores disagree', () => {
  const result = reconcileVerifiedOutcomes([footballData, { ...apiSports, homeScore: 3 }]);
  assert.ok(result);
  assert.equal(result.eventState, 'UNCONFIRMED');
  assert.equal(result.homeScore, null);
  assert.equal(result.awayScore, null);
  assert.match(result.notes, /disagree/);
});

test('reconciliation withholds settlement when providers disagree on event state', () => {
  const result = reconcileVerifiedOutcomes([
    footballData,
    { ...apiSports, eventState: 'POSTPONED', homeScore: null, awayScore: null },
  ]);
  assert.ok(result);
  assert.equal(result.eventState, 'UNCONFIRMED');
  assert.equal(result.homeScore, null);
  assert.equal(result.awayScore, null);
});

test('matching non-score administrative states can be reconciled', () => {
  const result = reconcileVerifiedOutcomes([
    { ...footballData, homeScore: null, awayScore: null, eventState: 'CANCELLED' },
    { ...apiSports, homeScore: null, awayScore: null, eventState: 'CANCELLED' },
  ]);
  assert.ok(result);
  assert.equal(result.eventState, 'CANCELLED');
  assert.equal(result.homeScore, null);
});

test('reconciliation handles no provider and one provider without changing the outcome', () => {
  assert.equal(reconcileVerifiedOutcomes([]), null);
  assert.equal(reconcileVerifiedOutcomes([footballData]), footballData);
});
