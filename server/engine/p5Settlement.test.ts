import test from 'node:test';
import assert from 'node:assert/strict';
import type { AnalyzedPrediction, Stage4Ticket } from '../../src/types/prediction';
import {
  buildAndFreezeDailyImmutableReport,
  computeUnitStakeLedger,
  enqueueResultRetry,
  getDailyImmutableReport,
  listPendingResultRetries,
  listSettlementCorrections,
  recordSettlementCorrection,
  resetP5SettlementMemoryForTests,
  resolveMultiSourceVerification,
  resolveResultRetry,
  settleAsianLineLeg,
  settleMultiLegAccumulator,
  settleStage4SingleLeg,
  settleStage4TicketsFromPredictionsInMemory,
} from './settlementEngine';
import { listRecentAuditEvents, resetMemorySafetyStateForTests } from '../safety/controlPlane';

function makePred(overrides: Partial<AnalyzedPrediction>): AnalyzedPrediction {
  return {
    id: overrides.id ?? 'pred_1',
    fixtureKey: overrides.fixtureKey ?? 'arsenal::chelsea',
    dateKey: overrides.dateKey ?? '2026-12-20',
    revision: 1,
    isLatestRevision: true,
    sport: overrides.sport ?? 'Football',
    competition: overrides.competition ?? 'Premier League',
    homeTeam: overrides.homeTeam ?? 'Arsenal',
    awayTeam: overrides.awayTeam ?? 'Chelsea',
    fixture: overrides.fixture ?? 'Arsenal vs Chelsea',
    startTime: '15:00',
    market: overrides.market ?? '1X2',
    ourSelection: overrides.ourSelection ?? 'Arsenal Win',
    sourceIds: ['everydaywinningtips', 'bet360prediction'],
    sourceNames: ['Everyday Winning Tips', 'Bet360Prediction'],
    sourceAttributions: [],
    odds: overrides.odds ?? 2.0,
    impliedProbability: 0.5,
    estimatedProbability: 0.58,
    expectedValue: 0.16,
    pCons: 0.56,
    evCons: 0.12,
    valueClassification: 'GOOD_VALUE',
    confidence: 'STRONG',
    decision: 'PUBLISHED',
    decisionReason: 'Qualified',
    supportingEvidence: [],
    riskFactors: [],
    analyticalExplanation: 'Evidence test',
    mainRiskWarning: 'None',
    status: overrides.status ?? 'PENDING',
    actualScore: overrides.actualScore ?? null,
    settledAt: overrides.settledAt ?? null,
    settlementNotes: overrides.settlementNotes ?? null,
    modelVersion: 'stage4-v1',
    createdAt: '2026-12-20T08:00:00.000Z',
  };
}

function makeTicket(overrides: Partial<Stage4Ticket>): Stage4Ticket {
  return {
    id: overrides.id ?? 'tkt_1',
    dateKey: '2026-12-20',
    riskProfile: 'LOW_RISK',
    targetTier: 'TWO_ODDS',
    version: 1,
    isActive: true,
    status: 'READY',
    combinedOdds: 3.6,
    pNaive: 0.5,
    pJoint: 0.48,
    pCons: 0.46,
    correlationHaircut: 0.96,
    expectedValue: 0.65,
    evCons: 0.65,
    shortfallReason: null,
    explanation: 'Test ticket',
    policyVersion: 'policy-v4',
    modelVersion: 'stage4-v1',
    bookingCode: 'BP-TEST',
    shareUrl: null,
    bookingCodeStatus: 'VERIFIED',
    bookingCodeVerifiedAt: '2026-12-20T10:00:00.000Z',
    bookingCodeError: null,
    settlementStatus: overrides.settlementStatus ?? 'PENDING',
    approvalStatus: 'APPROVED',
    legs: overrides.legs ?? [],
    rejectedAlternatives: [],
    createdAt: '2026-12-20T09:00:00.000Z',
    updatedAt: '2026-12-20T09:00:00.000Z',
  };
}

test('P5 5-outcome discrete Asian handicaps and totals cover WIN, HALF_WIN, PUSH, HALF_LOSS, LOSS', () => {
  // Quarter Handicap: Home -0.25 at odds 2.0
  assert.equal(
    settleAsianLineLeg({ kind: 'HANDICAP', side: 'home', line: -0.25, homeScore: 2, awayScore: 1, odds: 2.0 }).outcome,
    'WIN'
  );
  const halfLossHcap = settleAsianLineLeg({
    kind: 'HANDICAP',
    side: 'home',
    line: -0.25,
    homeScore: 1,
    awayScore: 1,
    odds: 2.0,
  });
  assert.equal(halfLossHcap.outcome, 'HALF_LOSS');
  assert.equal(halfLossHcap.effectiveFactor, 0.5);
  assert.equal(halfLossHcap.pnlUnit, -0.5);

  // Quarter Handicap: Away +0.75 at odds 1.9 on 1-0 loss -> -1 + 0.5 = -0.5 (LOSS) & -1 + 1.0 = 0 (PUSH) -> HALF_LOSS
  const awayQuarterLoss = settleAsianLineLeg({
    kind: 'HANDICAP',
    side: 'away',
    line: 0.75,
    homeScore: 1,
    awayScore: 0,
    odds: 1.9,
  });
  assert.equal(awayQuarterLoss.outcome, 'HALF_LOSS');
  assert.equal(awayQuarterLoss.effectiveFactor, 0.5);

  // Whole line PUSH: Home -1.0 on 2-1 -> PUSH
  const wholePush = settleAsianLineLeg({
    kind: 'HANDICAP',
    side: 'home',
    line: -1.0,
    homeScore: 2,
    awayScore: 1,
    odds: 2.1,
  });
  assert.equal(wholePush.outcome, 'PUSH');
  assert.equal(wholePush.effectiveFactor, 1);
  assert.equal(wholePush.pnlUnit, 0);

  // Quarter Total: Over 2.25 on 2-1 (total 3 -> WIN), 1-1 (total 2 -> HALF_LOSS), 0-0 (LOSS)
  assert.equal(
    settleAsianLineLeg({ kind: 'TOTAL', side: 'over', line: 2.25, homeScore: 2, awayScore: 1, odds: 1.8 }).outcome,
    'WIN'
  );
  assert.equal(
    settleAsianLineLeg({ kind: 'TOTAL', side: 'over', line: 2.25, homeScore: 1, awayScore: 1, odds: 1.8 }).outcome,
    'HALF_LOSS'
  );

  // Quarter Total: Under 2.75 on 1-1 (total 2 -> WIN), 2-1 (total 3: 2.5 LOSS + 3.0 PUSH -> HALF_LOSS), 2-0 (total 2 -> WIN)
  // Plus Over 2.75 on 2-1 (total 3: 2.5 WIN + 3.0 PUSH -> HALF_WIN, factor (2.0+1)/2 = 1.5)
  const over275 = settleAsianLineLeg({
    kind: 'TOTAL',
    side: 'over',
    line: 2.75,
    homeScore: 2,
    awayScore: 1,
    odds: 2.0,
  });
  assert.equal(over275.outcome, 'HALF_WIN');
  assert.equal(over275.effectiveFactor, 1.5);
  assert.equal(over275.pnlUnit, 0.5);

  // stage4SingleLeg team matching via canonical team key ("Arsenal -0.25" against "Arsenal FC")
  const canonicalHcap = settleStage4SingleLeg({
    market: 'Asian Handicap',
    selection: 'Arsenal -0.25',
    homeTeam: 'Arsenal FC',
    awayTeam: 'Chelsea',
    sport: 'Football',
    odds: 2.0,
    homeScore: 1,
    awayScore: 1,
    eventState: 'FINISHED',
  });
  assert.equal(canonicalHcap.outcome, 'HALF_LOSS');
});

test('P5 accumulator payout math computes exact discrete combo multipliers & short-circuits on LOSS', () => {
  // Leg 1: WIN @ 2.0, Leg 2: HALF_WIN @ 1.8 -> factor (1.8+1)/2 = 1.4 -> total mult = 2.8, pnl = +1.8u
  const comboWinHalfWin = settleMultiLegAccumulator([
    { legId: 'l1', odds: 2.0, outcome: 'WIN' },
    { legId: 'l2', odds: 1.8, outcome: 'HALF_WIN' },
  ]);
  assert.equal(comboWinHalfWin.ticketStatus, 'WON');
  assert.equal(comboWinHalfWin.payoutMultiplier, 2.8);
  assert.equal(comboWinHalfWin.pnlUnit, 1.8);

  // Leg 1: WIN @ 2.0, Leg 2: HALF_LOSS @ 1.9 -> factor 0.5 -> total mult = 1.0 (VOID/break-even)
  const comboWinHalfLoss = settleMultiLegAccumulator([
    { legId: 'l1', odds: 2.0, outcome: 'WIN' },
    { legId: 'l2', odds: 1.9, outcome: 'HALF_LOSS' },
  ]);
  assert.equal(comboWinHalfLoss.ticketStatus, 'VOID');
  assert.equal(comboWinHalfLoss.payoutMultiplier, 1);
  assert.equal(comboWinHalfLoss.pnlUnit, 0);

  // Leg 1: WIN @ 1.6, Leg 2: HALF_LOSS @ 1.9 -> factor 0.5 -> total mult = 0.8 -> LOST (-0.2u)
  const comboNetLoss = settleMultiLegAccumulator([
    { legId: 'l1', odds: 1.6, outcome: 'WIN' },
    { legId: 'l2', odds: 1.9, outcome: 'HALF_LOSS' },
  ]);
  assert.equal(comboNetLoss.ticketStatus, 'LOST');
  assert.equal(comboNetLoss.payoutMultiplier, 0.8);
  assert.equal(comboNetLoss.pnlUnit, -0.2);

  // Leg 1: WIN @ 2.0, Leg 2: VOID -> 2.0
  const comboVoid = settleMultiLegAccumulator([
    { legId: 'l1', odds: 2.0, outcome: 'WIN' },
    { legId: 'l2', odds: 1.75, outcome: 'VOID' },
  ]);
  assert.equal(comboVoid.ticketStatus, 'WON');
  assert.equal(comboVoid.payoutMultiplier, 2);

  // Any LOSS settles accumulator LOST immediately even with PENDING second leg
  const comboAnyLoss = settleMultiLegAccumulator([
    { legId: 'l1', odds: 1.8, outcome: 'LOSS' },
    { legId: 'l2', odds: 2.1, outcome: 'PENDING' },
  ]);
  assert.equal(comboAnyLoss.ticketStatus, 'LOST');
  assert.equal(comboAnyLoss.payoutMultiplier, 0);
  assert.equal(comboAnyLoss.pnlUnit, -1);

  // Pending without loss stays PENDING
  const comboPending = settleMultiLegAccumulator([
    { legId: 'l1', odds: 2.0, outcome: 'WIN' },
    { legId: 'l2', odds: 1.8, outcome: 'PENDING' },
  ]);
  assert.equal(comboPending.ticketStatus, 'PENDING');
  assert.equal(comboPending.payoutMultiplier, null);
});

test('P5 FT vs OT strict isolation & suspended/postponed/abandoned semantics', () => {
  // Football FT market must NOT settle on FINAL_INCL_OVERTIME score
  const footballOt = settleStage4SingleLeg({
    market: '1X2',
    selection: 'Home Win',
    homeTeam: 'Real Madrid',
    awayTeam: 'Atletico Madrid',
    sport: 'Football',
    odds: 2.0,
    homeScore: 2,
    awayScore: 1,
    eventState: 'FINISHED',
    scoreUnit: 'goals',
    scoreScope: 'FINAL_INCL_OVERTIME',
    wentToOvertime: true,
  });
  assert.equal(footballOt.outcome, 'UNCONFIRMED');

  // Basketball Moneyline (incl. OT) DOES settle on OT final score
  const nbaOt = settleStage4SingleLeg({
    market: 'Match Winner (incl. OT)',
    selection: 'Boston Celtics',
    homeTeam: 'Boston Celtics',
    awayTeam: 'Miami Heat',
    sport: 'Basketball',
    odds: 1.75,
    homeScore: 112,
    awayScore: 108,
    eventState: 'FINISHED',
    scoreUnit: 'points',
    scoreScope: 'FINAL_INCL_OVERTIME',
    wentToOvertime: true,
  });
  assert.equal(nbaOt.outcome, 'WIN');

  // Postponed -> PENDING; Cancelled -> VOID; Abandoned -> UNCONFIRMED
  assert.equal(
    settleStage4SingleLeg({
      market: '1X2',
      selection: 'Home Win',
      homeTeam: 'A',
      awayTeam: 'B',
      sport: 'Football',
      odds: 2.0,
      homeScore: null,
      awayScore: null,
      eventState: 'POSTPONED',
    }).outcome,
    'PENDING'
  );
  assert.equal(
    settleStage4SingleLeg({
      market: '1X2',
      selection: 'Home Win',
      homeTeam: 'A',
      awayTeam: 'B',
      sport: 'Football',
      odds: 2.0,
      homeScore: null,
      awayScore: null,
      eventState: 'CANCELLED',
    }).outcome,
    'VOID'
  );
  assert.equal(
    settleStage4SingleLeg({
      market: '1X2',
      selection: 'Home Win',
      homeTeam: 'A',
      awayTeam: 'B',
      sport: 'Football',
      odds: 2.0,
      homeScore: null,
      awayScore: null,
      eventState: 'ABANDONED',
    }).outcome,
    'UNCONFIRMED'
  );
});

test('P5 multi-source conflict detection, exponential retry queue, unit-stake ROI, and idempotent ticket sync', async () => {
  resetP5SettlementMemoryForTests();
  resetMemorySafetyStateForTests();

  const agreeing = resolveMultiSourceVerification([
    { homeScore: 2, awayScore: 1, eventState: 'FINISHED', provider: 'football-data.org', notes: 'FT' },
    { homeScore: 2, awayScore: 1, eventState: 'FINISHED', provider: 'ESPN scoreboard', notes: 'FT' },
  ]);
  assert.equal(agreeing.verificationStatus, 'VERIFIED');
  assert.equal(agreeing.hasConflict, false);
  assert.equal(agreeing.sourceCount, 2);

  const conflict = resolveMultiSourceVerification([
    { homeScore: 2, awayScore: 1, eventState: 'FINISHED', provider: 'football-data.org', notes: 'FT' },
    { homeScore: 1, awayScore: 1, eventState: 'FINISHED', provider: 'ESPN scoreboard', notes: 'FT' },
  ]);
  assert.equal(conflict.verificationStatus, 'CONFLICT');
  assert.equal(conflict.hasConflict, true);
  assert.equal(conflict.agreedOutcome, null);

  const r1 = await enqueueResultRetry({
    predictionId: 'pred_conflict_1',
    dateKey: '2026-12-20',
    fixture: 'A vs B',
    error: 'Score disagreement',
    conflictDetails: conflict.conflictDetails ?? {},
    now: new Date('2026-12-20T18:00:00.000Z'),
  });
  assert.equal(r1.attemptCount, 1);
  assert.equal(r1.nextRetryAt, '2026-12-20T18:05:00.000Z'); // +5m

  const r2 = await enqueueResultRetry({
    predictionId: 'pred_conflict_1',
    dateKey: '2026-12-20',
    fixture: 'A vs B',
    error: 'Score disagreement',
    now: new Date('2026-12-20T18:05:00.000Z'),
  });
  assert.equal(r2.attemptCount, 2);
  assert.equal(r2.nextRetryAt, '2026-12-20T18:20:00.000Z'); // +15m
  assert.equal((await listPendingResultRetries()).length, 1);

  await resolveResultRetry('pred_conflict_1');
  assert.equal((await listPendingResultRetries()).length, 0);

  // Unit-stake ledger must include losses and exclude voids/pending
  const ledger = computeUnitStakeLedger([
    { outcome: 'WIN', odds: 2.0 }, // +1.0
    { outcome: 'LOSS', odds: 1.8 }, // -1.0
    { outcome: 'HALF_WIN', odds: 2.0 }, // +0.5
    { outcome: 'VOID', odds: 1.9 }, // 0, excluded from staked denominator
    { outcome: 'PENDING', odds: 2.5 }, // ignored
  ]);
  assert.equal(ledger.settledCount, 3);
  assert.equal(ledger.stakedUnits, 3);
  assert.equal(ledger.returnedUnits, 3.5);
  assert.equal(ledger.netPnlUnits, 0.5);
  assert.equal(ledger.roiPercent, 16.67);

  // Idempotent Stage 4 ticket settlement skips already finalized tickets
  const pWon = makePred({ id: 'p_won', status: 'WON', settlementNotes: '[WIN] Home win' });
  const pHalfWin = makePred({ id: 'p_hw', status: 'WON', settlementNotes: '[HALF_WIN] Quarter line' });
  const pMap = new Map([
    ['p_won', pWon],
    ['p_hw', pHalfWin],
  ]);
  const pendingTicket = makeTicket({
    id: 't_pending',
    settlementStatus: 'PENDING',
    legs: [
      {
        id: 'l1',
        ticketId: 't_pending',
        legOrder: 1,
        predictionId: 'p_won',
        predictionRevision: 1,
        sport: 'Football',
        competition: 'EPL',
        fixture: 'A vs B',
        startTime: '15:00',
        market: '1X2',
        selection: 'Home',
        pRaw: 0.55,
        pCons: 0.54,
        odds: 2.0,
        oddsSnapshotId: 'snap_1',
        sportybetEventId: 'ev_1',
        sportybetMarketId: '1',
        sportybetSpecifier: '',
        sportybetOutcomeId: '1',
        correlationGroup: 'g1',
        legExplanation: 'Leg 1',
      },
      {
        id: 'l2',
        ticketId: 't_pending',
        legOrder: 2,
        predictionId: 'p_hw',
        predictionRevision: 1,
        sport: 'Football',
        competition: 'EPL',
        fixture: 'C vs D',
        startTime: '17:00',
        market: 'Asian Handicap',
        selection: 'Home +0.25',
        pRaw: 0.6,
        pCons: 0.58,
        odds: 1.8,
        oddsSnapshotId: 'snap_2',
        sportybetEventId: 'ev_2',
        sportybetMarketId: '66',
        sportybetSpecifier: 'hcp=0.25',
        sportybetOutcomeId: '1',
        correlationGroup: 'g2',
        legExplanation: 'Leg 2',
      },
    ],
  });
  const alreadyFinalTicket = makeTicket({
    id: 't_already_lost',
    settlementStatus: 'LOST',
    legs: pendingTicket.legs,
  });

  const updates = settleStage4TicketsFromPredictionsInMemory({
    tickets: [pendingTicket, alreadyFinalTicket],
    predictionsById: pMap,
  });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].ticketId, 't_pending');
  assert.equal(updates[0].nextStatus, 'WON');
  assert.equal(updates[0].accResult.payoutMultiplier, 2.8);
});

test('P5 admin settlement correction audit trail & deterministic daily immutable SHA-256 report', async () => {
  resetP5SettlementMemoryForTests();
  resetMemorySafetyStateForTests();

  const corr = await recordSettlementCorrection({
    predictionId: 'pred_fix_1',
    ticketId: 'tkt_1',
    previousStatus: 'LOST',
    newStatus: 'WON',
    previousScore: '1-1',
    newScore: '2-1',
    reason: 'Official league late goal confirmation',
    actor: 'admin:paul',
  });
  assert.equal(corr.previousStatus, 'LOST');
  assert.equal(corr.newStatus, 'WON');
  assert.equal((await listSettlementCorrections('pred_fix_1')).length, 1);
  const audits = await listRecentAuditEvents(10);
  assert.equal(audits.some((a) => a.eventType === 'SETTLEMENT_CORRECTION_APPLIED'), true);

  const preds = [makePred({ id: 'p1', status: 'WON', actualScore: '2-0' })];
  const tickets = [makeTicket({ id: 't1', settlementStatus: 'WON' })];

  const firstReport = await buildAndFreezeDailyImmutableReport({
    dateKey: '2026-12-20',
    predictions: preds,
    tickets,
    now: new Date('2026-12-20T23:55:00.000Z'),
  });
  assert.equal(firstReport.alreadyFinalized, false);
  assert.match(firstReport.reportHash, /^[a-f0-9]{64}$/);

  // Re-calling freeze with mutated data must return original frozen report unchanged!
  const secondReport = await buildAndFreezeDailyImmutableReport({
    dateKey: '2026-12-20',
    predictions: [makePred({ id: 'p1', status: 'LOST', actualScore: '0-2' })],
    tickets: [],
  });
  assert.equal(secondReport.alreadyFinalized, true);
  assert.equal(secondReport.reportHash, firstReport.reportHash);
  const fetched = await getDailyImmutableReport('2026-12-20');
  assert.equal(fetched?.reportHash, firstReport.reportHash);
});
