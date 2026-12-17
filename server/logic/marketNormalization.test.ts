import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyLineType, normalizeMarketStructured } from './marketNormalization';

test('[SIMULATED] Arsenal to win 2-0 parses as CORRECT_SCORE 2-0 and NEVER as Handicap -0', () => {
  const res = normalizeMarketStructured('Arsenal to win 2-0', 'Correct Score', 'Arsenal', 'Chelsea');
  assert.equal(res.status, 'OK');
  assert.equal(res.marketFamily, 'CORRECT_SCORE');
  assert.equal(res.market, 'Correct Score');
  assert.equal(res.line, null);
  assert.equal(res.normalizedSelection, '2-0');
  assert.notEqual(res.marketFamily, 'HANDICAP');
});

test('[SIMULATED] classifyLineType classifies HALF, WHOLE, QUARTER, and NONE lines accurately', () => {
  assert.equal(classifyLineType(2.5), 'HALF');
  assert.equal(classifyLineType(-1.5), 'HALF');
  assert.equal(classifyLineType(2), 'WHOLE');
  assert.equal(classifyLineType(-1), 'WHOLE');
  assert.equal(classifyLineType(0.25), 'QUARTER');
  assert.equal(classifyLineType(-1.75), 'QUARTER');
  assert.equal(classifyLineType(null), 'NONE');
});

test('[SIMULATED] structured normalization extracts family, scope, unit, lineType, direction, teamSide, period and flags UNPARSED', () => {
  const overGoals = normalizeMarketStructured('Over 2.5 Goals', 'Daily Tips', 'Arsenal', 'Chelsea');
  assert.equal(overGoals.status, 'OK');
  assert.equal(overGoals.marketFamily, 'TOTAL');
  assert.equal(overGoals.unit, 'GOALS');
  assert.equal(overGoals.line, 2.5);
  assert.equal(overGoals.lineType, 'HALF');
  assert.equal(overGoals.direction, 'OVER');

  const spread = normalizeMarketStructured('Boston Celtics -4.5 Points', 'NBA', 'Boston Celtics', 'Miami Heat');
  assert.equal(spread.status, 'OK');
  assert.equal(spread.marketFamily, 'HANDICAP');
  assert.equal(spread.unit, 'POINTS');
  assert.equal(spread.line, -4.5);
  assert.equal(spread.lineType, 'HALF');
  assert.equal(spread.teamSide, 'HOME');

  const quarterWhole = normalizeMarketStructured('Over 2.25 Goals', 'Asian Totals', 'Inter', 'Roma');
  assert.equal(quarterWhole.status, 'OK');
  assert.equal(quarterWhole.lineType, 'QUARTER');

  const wholeLine = normalizeMarketStructured('Under 220 Points', 'NBA', 'Lakers', 'Nuggets');
  assert.equal(wholeLine.status, 'OK');
  assert.equal(wholeLine.lineType, 'WHOLE');

  const unparsed = normalizeMarketStructured('VIP Mega Banker Mystery Bonus', 'VIP', 'Club A', 'Club B');
  assert.equal(unparsed.status, 'UNPARSED');
  assert.equal(unparsed.marketFamily, 'UNPARSED');
  assert.ok(unparsed.reason && unparsed.reason.length > 5);
});
