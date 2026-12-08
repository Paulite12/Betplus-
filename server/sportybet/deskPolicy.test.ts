import assert from 'node:assert/strict';
import test from 'node:test';
import type { SlipCategory, SportyBetSlip } from '../../src/types/prediction';
import { isSlipLockedForDay, partitionCategoriesForBuild } from './deskPolicy';

function makeSlip(overrides: Partial<SportyBetSlip> & { category: SlipCategory }): SportyBetSlip {
  const { category, ...rest } = overrides;
  return {
    id: `slip-${category}`,
    dateKey: '2026-12-08',
    displayDate: 'Dec 8, 2026',
    category,
    categoryLabel: category,
    version: 1,
    isActive: true,
    status: 'READY',
    targetRangeLabel: '2 Odds',
    combinedOdds: 2.1,
    estimatedProbability: 0.72,
    isCorrelated: false,
    correlationNotes: '',
    riskLevel: 'LOW',
    riskSummary: '',
    explanation: '',
    closestAlternative: false,
    selections: [
      {
        predictionId: 'p1',
        fixture: 'Team A vs Team B',
        homeTeam: 'Team A',
        awayTeam: 'Team B',
        sport: 'Football',
        competition: 'League',
        startTime: '18:00',
        market: '1X2',
        ourSelection: 'Home Win (1)',
        confidence: 'VERY STRONG',
        estimatedProbability: 0.75,
        sourceOdds: 1.5,
        sportybetEventId: 'ev1',
        sportybetMarketId: '1',
        sportybetSpecifier: '',
        sportybetOutcomeId: '1',
        sportybetMarketDesc: '1X2',
        sportybetOutcomeDesc: 'Home',
        sportybetOdds: 1.52,
        oddsDeltaPercent: 1.3,
        legStatus: 'PENDING',
        actualScore: null,
        reasonForSelection: '',
        riskNote: '',
      },
    ],
    bookingCode: 'ABC123',
    shareUrl: 'https://www.sportybet.com/ng/m?shareCode=ABC123',
    bookingCodeStatus: 'VERIFIED',
    bookingCodeVerifiedAt: '2026-12-08T07:05:00.000Z',
    bookingCodeError: null,
    settlementStatus: 'PENDING',
    settledAt: null,
    lastVerifiedAt: '2026-12-08T07:05:00.000Z',
    createdAt: '2026-12-08T07:05:00.000Z',
    ...rest,
  };
}

test('verified active daily slips lock all 5 categories and prevent code rotation', () => {
  const slips: SportyBetSlip[] = [
    makeSlip({ category: 'BEST_SELECTIONS', bookingCode: 'ZJ33FF' }),
    makeSlip({ category: 'TWO_ODDS', bookingCode: 'VZ4NH8' }),
    makeSlip({ category: 'THREE_TO_SEVEN_ODDS', bookingCode: 'M9D0YA' }),
    makeSlip({ category: 'TEN_ODDS', bookingCode: 'HLK452' }),
    makeSlip({ category: 'MAXIMUM_ODDS', bookingCode: 'HLK452' }),
  ];

  for (const slip of slips) {
    assert.equal(isSlipLockedForDay(slip), true);
  }

  const partition = partitionCategoriesForBuild({ existingActiveSlips: slips });
  assert.equal(partition.lockedSlips.length, 5);
  assert.deepEqual(partition.categoriesToBuild, []);
});

test('missing or failed booking code categories rebuild without touching locked categories', () => {
  const slips: SportyBetSlip[] = [
    makeSlip({ category: 'BEST_SELECTIONS', bookingCode: 'ZJ33FF', bookingCodeStatus: 'VERIFIED' }),
    makeSlip({ category: 'TWO_ODDS', bookingCode: null, bookingCodeStatus: 'FAILED' }),
    makeSlip({ category: 'THREE_TO_SEVEN_ODDS', bookingCode: 'M9D0YA', bookingCodeStatus: 'VERIFIED' }),
    makeSlip({ category: 'TEN_ODDS', selections: [], status: 'UNAVAILABLE', bookingCode: null, bookingCodeStatus: 'UNAVAILABLE' }),
  ];

  const partition = partitionCategoriesForBuild({ existingActiveSlips: slips });
  assert.deepEqual(
    partition.lockedSlips.map((s) => s.category),
    ['BEST_SELECTIONS', 'THREE_TO_SEVEN_ODDS']
  );
  assert.deepEqual(partition.categoriesToBuild, ['TWO_ODDS', 'TEN_ODDS', 'MAXIMUM_ODDS']);
});

test('settled historical slips remain locked even when forceRegenerate is true', () => {
  const settledWon = makeSlip({
    category: 'TWO_ODDS',
    bookingCode: 'PX99QN',
    settlementStatus: 'WON',
  });
  const pendingVerified = makeSlip({
    category: 'TEN_ODDS',
    bookingCode: 'OLD111',
    settlementStatus: 'PENDING',
  });

  const partition = partitionCategoriesForBuild({
    existingActiveSlips: [settledWon, pendingVerified],
    forceRegenerate: true,
  });

  assert.deepEqual(
    partition.lockedSlips.map((s) => s.category),
    ['TWO_ODDS']
  );
  assert.ok(!partition.categoriesToBuild.includes('TWO_ODDS'));
  assert.ok(partition.categoriesToBuild.includes('TEN_ODDS'));
});
