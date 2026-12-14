import test from 'node:test';
import assert from 'node:assert/strict';
import { isFinalPredictionStatus, mapApiSportsEventState, reconcileVerifiedOutcomes } from './resultStatus';

test('API-Sports administrative event statuses map to the correct lifecycle state', () => {
  assert.equal(mapApiSportsEventState('POST'), 'POSTPONED');
  assert.equal(mapApiSportsEventState('PST'), 'POSTPONED');
  assert.equal(mapApiSportsEventState('ABD'), 'ABANDONED');
  assert.equal(mapApiSportsEventState('CANC'), 'CANCELLED');
  assert.equal(mapApiSportsEventState('RET'), 'RETIRED');
});

test('unknown and in-progress API-Sports statuses are not treated as final states', () => {
  assert.equal(mapApiSportsEventState('NS'), null);
  assert.equal(mapApiSportsEventState('1H'), null);
  assert.equal(mapApiSportsEventState('FT'), null);
  assert.equal(mapApiSportsEventState(''), null);
});

test('only confirmed terminal prediction outcomes receive a settlement timestamp', () => {
  for (const status of ['WON', 'LOST', 'VOID', 'ABANDONED'] as const) {
    assert.equal(isFinalPredictionStatus(status), true, status);
  }
  for (const status of ['PENDING', 'RESULT UNCONFIRMED', 'POSTPONED', 'PARTIALLY SETTLED'] as const) {
    assert.equal(isFinalPredictionStatus(status), false, status);
  }
});


test('independent providers with different score scopes are not reconciled as an agreement', () => {
  const result = reconcileVerifiedOutcomes([
    { homeScore: 2, awayScore: 1, eventState: 'FINISHED', provider: 'Provider A', notes: 'regulation', scoreUnit: 'goals', scoreScope: 'REGULATION', wentToOvertime: true },
    { homeScore: 2, awayScore: 1, eventState: 'FINISHED', provider: 'Provider B', notes: 'final incl OT', scoreUnit: 'goals', scoreScope: 'FINAL_INCL_OVERTIME', wentToOvertime: true },
  ]);
  assert.equal(result?.eventState, 'UNCONFIRMED');
  assert.equal(result?.homeScore, null);
});
