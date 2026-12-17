import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalizeMarketFamily,
  classifyNumericLineType,
  evaluateAsianLineDistribution,
  evaluateMarketSelectionAsianEV,
  MARKET_REGISTRY,
  resolveMarketRegistryEntry,
} from './marketRegistry';
import { computeFootballPoissonMatrix } from './quantModels';

test('canonicalizeMarketFamily and classifyNumericLineType normalize multi-sport markets accurately', () => {
  assert.equal(classifyNumericLineType(2.5), 'HALF');
  assert.equal(classifyNumericLineType(-1.5), 'HALF');
  assert.equal(classifyNumericLineType(2.25), 'QUARTER');
  assert.equal(classifyNumericLineType(-0.75), 'QUARTER');
  assert.equal(classifyNumericLineType(2.0), 'WHOLE');
  assert.equal(classifyNumericLineType(-1), 'WHOLE');

  assert.equal(canonicalizeMarketFamily('Football', 'Match Winner', 'Arsenal Win (1)'), 'Match Result (1X2)');
  assert.equal(canonicalizeMarketFamily('Basketball', 'Match Winner', 'Boston Celtics Win'), 'Match Winner (incl. OT)');
  assert.equal(canonicalizeMarketFamily('Ice Hockey', 'Puck Line', 'Edmonton Oilers -1.5'), 'Handicap');
  assert.equal(canonicalizeMarketFamily('Football', 'Over 2.5 Goals', 'Over 2.5 Goals'), 'Total Goals O/U');
  assert.equal(canonicalizeMarketFamily('Basketball', 'Over 224.5 Points', 'Over 224.5 Points'), 'Total Points O/U');
});

test('resolveMarketRegistryEntry distinguishes confirmed half-lines, pending whole/quarter/combo settlement, and period markets', () => {
  const halfTotals = resolveMarketRegistryEntry('Football', 'Over 2.5 Goals', 'Over 2.5 Goals');
  assert.equal(halfTotals.settlementConfirmed, true);
  assert.equal(halfTotals.settlementStatus, 'CONFIRMED');
  assert.equal(halfTotals.resolvedLineType, 'HALF');

  const wholeTotals = resolveMarketRegistryEntry('Football', 'Total Goals O/U', 'Over 2.0 Goals');
  assert.equal(wholeTotals.settlementConfirmed, false);
  assert.equal(wholeTotals.settlementStatus, 'PENDING_STAGE_5');
  assert.equal(wholeTotals.resolvedLineType, 'WHOLE');

  const quarterHcap = resolveMarketRegistryEntry('Football', 'Asian Handicap', 'Arsenal -0.25');
  assert.equal(quarterHcap.settlementConfirmed, false);
  assert.equal(quarterHcap.settlementStatus, 'PENDING_STAGE_5');
  assert.equal(quarterHcap.resolvedLineType, 'QUARTER');

  const bttsResult = resolveMarketRegistryEntry('Football', 'BTTS & Result', 'Home & Yes');
  assert.equal(bttsResult.id, 'FB_BTTS_AND_RESULT');
  assert.equal(bttsResult.settlementConfirmed, false);
  assert.equal(bttsResult.settlementStatus, 'PENDING_STAGE_5');
  assert.equal(bttsResult.sportybetMappingAvailable, false);

  const firstHalf = resolveMarketRegistryEntry('Football', '1st Half 1X2', 'Home 1st Half');
  assert.equal(firstHalf.settlementConfirmed, false);
  assert.equal(firstHalf.settlementStatus, 'UNSUPPORTED');
  assert.equal(firstHalf.settlementRuleId, 'UNCONFIRMED_PERIOD_MARKET');

  const badminton = resolveMarketRegistryEntry('Badminton', 'Match Winner', 'Player A');
  assert.equal(badminton.settlementConfirmed, false);
  assert.equal(badminton.settlementStatus, 'UNSUPPORTED');

  assert.ok(MARKET_REGISTRY.length >= 20);
});

test('evaluateAsianLineDistribution computes exact 5-outcome discrete Asian Handicap and Goal Total EV', () => {
  const matrix = computeFootballPoissonMatrix(1.65, 1.05);

  // Quarter Handicap (-0.25): Home loses by 1+ -> full loss; Draw -> half loss; Home wins by 1+ -> full win
  const qHcap = evaluateAsianLineDistribution({
    matrix,
    kind: 'HANDICAP',
    line: -0.25,
    side: 'home',
    decimalOdds: 2.05,
  });
  assert.equal(qHcap.lineCategory, 'QUARTER');
  assert.ok(Math.abs(qHcap.sumCheck - 1) <= 1e-4, `Expected sumCheck ~1, got ${qHcap.sumCheck}`);
  assert.ok(Math.abs(qHcap.pFullWin - matrix.homeWin) < 0.015, 'Full win matches home win mass');
  assert.ok(Math.abs(qHcap.pHalfLoss - matrix.draw) < 0.015, 'Half loss on -0.25 matches draw mass');
  assert.equal(qHcap.pHalfWin, 0);
  assert.equal(qHcap.pPush, 0);
  assert.ok(qHcap.expectedValue !== null);

  // Whole Total (Over 2.0): exact total == 2 is push
  const wholeOver = evaluateMarketSelectionAsianEV({
    matrix,
    market: 'Total Goals',
    selection: 'Over 2.0 Goals',
    homeTeam: 'Arsenal',
    awayTeam: 'Everton',
    decimalOdds: 1.9,
  });
  assert.ok(wholeOver !== null);
  assert.equal(wholeOver.lineCategory, 'WHOLE');
  assert.ok(wholeOver.pPush > 0.15, 'Total Goals Over 2.0 must carry real push probability');
  assert.equal(wholeOver.pHalfWin, 0);
  assert.equal(wholeOver.pHalfLoss, 0);
  assert.ok(Math.abs(wholeOver.sumCheck - 1) <= 1e-4);

  // Quarter Total (Over 2.25): total == 2 is Half Loss, total >= 3 is Full Win
  const qOver = evaluateMarketSelectionAsianEV({
    matrix,
    market: 'Total Goals',
    selection: 'Over 2.25 Goals',
    homeTeam: 'Arsenal',
    awayTeam: 'Everton',
    decimalOdds: 1.95,
  });
  assert.ok(qOver !== null);
  assert.equal(qOver.lineCategory, 'QUARTER');
  assert.ok(qOver.pHalfLoss > 0.15, 'Over 2.25 has non-zero half-loss probability at exact 2 goals');
  assert.ok(Math.abs(qOver.pHalfLoss - wholeOver.pPush) < 0.015);
});
