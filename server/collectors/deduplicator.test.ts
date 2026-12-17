import test from 'node:test';
import assert from 'node:assert/strict';
import { deduplicateRawPool } from './deduplicator';
import type { RawPrediction } from '../../src/types/prediction';

const baseRaw: Omit<RawPrediction, 'id' | 'sourceId' | 'sourceName' | 'market' | 'selection' | 'odds'> = {
  dateKey: '2026-12-03',
  sectionUrl: 'https://example.com/tips',
  sectionName: 'Today Tips',
  sport: 'Football',
  competition: 'England: Premier League',
  fixture: 'Arsenal vs Chelsea',
  homeTeam: 'Arsenal',
  awayTeam: 'Chelsea',
  startTime: '20:00',
  sourceConfidence: '75%',
  sourceWinProb: 0.75,
  extraContext: {},
  collectedAt: '2026-12-03T06:00:00Z',
  isDuplicate: false,
  duplicateOfId: null,
};

test('deduplicator merges identical fixture+market+selection across sources while preserving distinct markets', () => {
  const pool: RawPrediction[] = [
    {
      ...baseRaw,
      id: '1',
      sourceId: 'everydaywinningtips',
      sourceName: 'Everyday Winning Tips',
      market: 'Match Winner',
      selection: 'Arsenal Win (1)',
      odds: 1.75,
    },
    {
      ...baseRaw,
      id: '2',
      sourceId: 'bet360prediction',
      sourceName: 'Bet360 Prediction',
      market: 'Match Winner',
      selection: 'Arsenal Win (1)',
      odds: 1.80,
    },
    {
      ...baseRaw,
      id: '3',
      sourceId: 'bet360prediction',
      sourceName: 'Bet360 Prediction',
      market: 'Over 1.5 Goals',
      selection: 'Over 1.5 Goals',
      odds: 1.28,
    },
  ];

  const result = deduplicateRawPool(pool);
  assert.equal(result.uniqueFixturesCount, 1);
  assert.equal(result.candidates.length, 2);
  assert.equal(result.crossSourceDuplicatesMerged, 1);

  const matchWinner = result.candidates.find((c) => c.market === 'Match Winner');
  assert.ok(matchWinner);
  assert.equal(matchWinner.sourceIds.length, 2);
  assert.equal(matchWinner.bestOdds, 1.80);

  const over15 = result.candidates.find((c) => c.market === 'Over 1.5 Goals');
  assert.ok(over15);
  assert.equal(over15.sourceIds.length, 1);
});
