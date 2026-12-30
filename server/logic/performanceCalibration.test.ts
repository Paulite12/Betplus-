import test from 'node:test';
import assert from 'node:assert/strict';
import type { AnalyzedPrediction } from '../../src/types/prediction';
import { computePerformanceSummary } from './performanceAnalytics';

function makePred(overrides: Partial<AnalyzedPrediction>): AnalyzedPrediction {
  return {
    id: 'p1',
    dateKey: '2026-12-10',
    fixtureKey: '2026-12-10::football::a::b',
    sport: 'Football',
    competition: 'Premier League',
    fixture: 'Team A vs Team B',
    homeTeam: 'Team A',
    awayTeam: 'Team B',
    startTime: '15:00',
    market: 'Match Winner',
    ourSelection: 'Team A Win (1)',
    sourceIds: ['bet360prediction'],
    sourceNames: ['Bet360 Prediction'],
    sourceAttributions: [],
    odds: 1.8,
    impliedProbability: 0.5556,
    estimatedProbability: 0.72,
    expectedValue: 0.296,
    valueClassification: 'GOOD_VALUE',
    confidence: 'STRONG',
    decision: 'PUBLISHED',
    decisionReason: 'Qualified',
    supportingEvidence: [],
    riskFactors: [],
    analyticalExplanation: '',
    mainRiskWarning: '',
    status: 'WON',
    actualScore: '2-0',
    settledAt: '2026-12-10T17:00:00.000Z',
    settlementNotes: 'Settled',
    modelVersion: 'v2.4.0-durable-multi-sport',
    createdAt: '2026-12-10T07:00:00.000Z',
    ...overrides,
  };
}

test('computePerformanceSummary tracks Brier score, log loss, sample sufficiency, and evaluation periods across breakdowns', () => {
  const items: AnalyzedPrediction[] = [];
  // Add 32 Football items across 2026-12-01..2026-12-10 (exceeds 30 threshold)
  for (let i = 0; i < 32; i++) {
    const day = String((i % 10) + 1).padStart(2, '0');
    items.push(
      makePred({
        id: `fb_${i}`,
        dateKey: `2026-12-${day}`,
        sport: 'Football',
        competition: i < 20 ? 'Premier League' : 'La Liga',
        market: i % 2 === 0 ? 'Match Winner' : 'Over 1.5 Goals',
        estimatedProbability: 0.75,
        status: i % 4 === 0 ? 'LOST' : 'WON',
        modelVersion: 'v2.4.0-durable-multi-sport',
      })
    );
  }
  // Add 3 Basketball items (below 30 sample threshold)
  for (let i = 0; i < 3; i++) {
    items.push(
      makePred({
        id: `bb_${i}`,
        dateKey: '2026-12-12',
        sport: 'Basketball',
        competition: 'USA: NBA',
        market: 'Handicap',
        estimatedProbability: 0.65,
        status: i === 0 ? 'LOST' : 'WON',
        modelVersion: 'v2.4.0-durable-multi-sport',
      })
    );
  }

  // Immutable legacy version revision
  const allRevisions: AnalyzedPrediction[] = [
    ...items,
    makePred({
      id: 'legacy_v23',
      dateKey: '2026-11-28',
      modelVersion: 'v2.3.0-legacy',
      estimatedProbability: 0.8,
      status: 'WON',
    }),
  ];

  const summary = computePerformanceSummary(items, allRevisions);

  assert.equal(summary.overall.settledNonVoid, 35);
  assert.ok(summary.overall.brierScore !== null && summary.overall.brierScore > 0);
  assert.ok(summary.overall.logLoss !== null && summary.overall.logLoss > 0);
  assert.equal(summary.learningInsights.sampleSizeSufficient, true);

  const footballRow = summary.bySport.find((r) => r.key === 'Football');
  assert.ok(footballRow);
  assert.equal(footballRow.settledNonVoid, 32);
  assert.equal(footballRow.sampleSizeSufficient, true);
  assert.ok(footballRow.brierScore !== null);
  assert.ok(footballRow.logLoss !== null);
  assert.deepEqual(footballRow.evaluationPeriod, {
    fromDate: '2026-12-01',
    toDate: '2026-12-10',
  });

  const bballRow = summary.bySport.find((r) => r.key === 'Basketball');
  assert.ok(bballRow);
  assert.equal(bballRow.settledNonVoid, 3);
  assert.equal(bballRow.sampleSizeSufficient, false);

  // Historical model versions remain preserved separately
  const v24 = summary.byModelVersion.find((r) => r.key === 'v2.4.0-durable-multi-sport');
  const v23 = summary.byModelVersion.find((r) => r.key === 'v2.3.0-legacy');
  assert.ok(v24 && v23);
  assert.equal(v24.settledNonVoid, 35);
  assert.equal(v23.settledNonVoid, 1);
  assert.deepEqual(v23.evaluationPeriod, { fromDate: '2026-11-28', toDate: '2026-11-28' });
});

test('computePerformanceSummary computes byOddsRange and rejectedOutcomeAudit including missed winners', () => {
  const allItems: AnalyzedPrediction[] = [
    makePred({ id: 'pub_low', decision: 'PUBLISHED', odds: 1.22, status: 'WON' }),
    makePred({ id: 'pub_mid', decision: 'PUBLISHED', odds: 1.75, status: 'LOST' }),
    makePred({ id: 'pub_high', decision: 'PUBLISHED', odds: 3.1, status: 'WON' }),
    makePred({ id: 'rej_win', decision: 'REJECTED', confidence: 'REJECTED', odds: 2.2, status: 'WON' }),
    makePred({ id: 'rej_loss', decision: 'REJECTED', confidence: 'REJECTED', odds: 1.9, status: 'LOST' }),
    makePred({ id: 'risky_loss', decision: 'RISKY', confidence: 'HIGH RISK', odds: 2.5, status: 'LOST' }),
    makePred({ id: 'src_win', decision: 'SOURCE_ONLY', confidence: 'SOURCE ONLY', odds: 1.5, status: 'WON' }),
  ];

  const summary = computePerformanceSummary(allItems, allItems);
  assert.ok(summary.byOddsRange && summary.byOddsRange.length === 3);
  assert.equal(summary.byOddsRange.find((r) => r.key === '< 1.30')?.won, 1);
  assert.equal(summary.byOddsRange.find((r) => r.key === '1.60 – 1.99')?.lost, 1);
  assert.equal(summary.byOddsRange.find((r) => r.key === '3.00+')?.won, 1);

  assert.ok(summary.rejectedOutcomeAudit && summary.rejectedOutcomeAudit.length === 3);
  const rejRow = summary.rejectedOutcomeAudit.find((r) => r.decision === 'REJECTED')!;
  assert.equal(rejRow.total, 2);
  assert.equal(rejRow.settledNonVoid, 2);
  assert.equal(rejRow.won, 1);
  assert.equal(rejRow.lost, 1);
  assert.equal(rejRow.winRate, 50);
  assert.equal(rejRow.roiPercent, 10); // (+1.2 - 1.0) / 2 = +10%
  assert.match(rejRow.missedWinnersNote, /inspect filter strictness/i);

  const riskyRow = summary.rejectedOutcomeAudit.find((r) => r.decision === 'RISKY / HIGH RISK')!;
  assert.equal(riskyRow.lost, 1);
  assert.equal(riskyRow.roiPercent, -100);

  const srcRow = summary.rejectedOutcomeAudit.find((r) => r.decision === 'SOURCE_ONLY')!;
  assert.equal(srcRow.won, 1);
  assert.equal(srcRow.roiPercent, 50);
});

