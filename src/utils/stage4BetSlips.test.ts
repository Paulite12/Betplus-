import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  AnalyzedPrediction,
  CandidateEvaluationRecord,
  SportyBetVerificationRecord,
  Stage4Ticket,
} from '../types/prediction';
import {
  formatRiskProfileLabel,
  getTicketKickoffStatus,
  isKickoffPassed,
  parseLagosKickoffMs,
  selectApprovedBetSlipTickets,
  selectAutoBuiltDeskBetSlips,
  summarizeApprovableCandidates,
} from './stage4BetSlips';

function makeTicket(overrides: Partial<Stage4Ticket> = {}): Stage4Ticket {
  return {
    id: 't1',
    dateKey: '2026-12-20',
    riskProfile: 'LOW_RISK',
    targetTier: 'TWO_ODDS',
    version: 1,
    status: 'READY',
    approvalStatus: 'PENDING',
    policyVersion: 'policy-v4.0.0',
    combinedOdds: 1.83,
    pNaive: 0.68,
    pJoint: 0.65,
    correlationHaircut: 0.96,
    expectedValue: 0.19,
    bookingCode: 'QX3ZZF',
    shareUrl: 'https://www.sportybet.com/ng/share/QX3ZZF',
    bookingCodeStatus: 'VERIFIED',
    bookingCodeError: null,
    shortfallReason: null,
    explanation: 'Test ticket',
    legs: [
      {
        id: 'l1',
        predictionId: 'p1',
        legOrder: 1,
        sport: 'Football',
        competition: 'EPL',
        fixture: 'Arsenal vs Chelsea',
        market: '1X2',
        selection: 'Home',
        odds: 1.83,
        oddsSnapshotId: 'snap1',
        pRaw: 0.72,
        pCons: 0.65,
        startTime: '17:30',
        evCons: 0.19,
      },
    ],
    rejectedAlternatives: [],
    createdAt: '2026-12-20T09:00:00.000Z',
    updatedAt: '2026-12-20T09:00:00.000Z',
    ...overrides,
  } as Stage4Ticket;
}

function makeVerif(
  predictionId: string,
  overrides: Partial<SportyBetVerificationRecord> = {}
): SportyBetVerificationRecord {
  return {
    id: `v-${predictionId}`,
    dateKey: '2026-12-20',
    predictionId,
    fixture: `Fixture ${predictionId}`,
    sport: 'Football',
    competition: 'EPL',
    startTime: '18:00',
    market: '1X2',
    selection: 'Home',
    sourceOdds: 1.5,
    sportybetEventId: `ev-${predictionId}`,
    sportybetHomeTeam: 'Home',
    sportybetAwayTeam: 'Away',
    sportybetStartTime: '18:00',
    sportybetMarketId: '1',
    sportybetMarketDesc: '1X2',
    sportybetSpecifier: '',
    sportybetOutcomeId: '1',
    sportybetOutcomeDesc: 'Home',
    sportybetOdds: 1.5,
    oddsDeltaPercent: 0,
    availabilityStatus: 'VERIFIED',
    notes: '',
    verifiedAt: '2026-12-20T09:00:00.000Z',
    ...overrides,
  };
}

function makeEval(
  predictionId: string,
  overrides: Partial<CandidateEvaluationRecord> = {}
): CandidateEvaluationRecord {
  return {
    id: `e-${predictionId}`,
    dateKey: '2026-12-20',
    predictionId,
    disposition: 'RETAINED',
    reasonCodes: ['ELIGIBLE'],
    explanation: 'Eligible',
    pRaw: 0.72,
    pCons: 0.7,
    evCons: 0.05,
    dataQualityScore: 0.9,
    policyVersion: 'policy-v4.0.0',
    createdAt: '2026-12-20T09:00:00.000Z',
    ...overrides,
  } as CandidateEvaluationRecord;
}

test('parseLagosKickoffMs interprets HH:mm strictly as Africa/Lagos (+01:00)', () => {
  const ms = parseLagosKickoffMs('2026-12-20', '17:30');
  assert.equal(ms, Date.parse('2026-12-20T16:30:00.000Z'));
  assert.equal(isKickoffPassed('2026-12-20', '17:30', new Date('2026-12-20T16:29:59.000Z')), false);
  assert.equal(isKickoffPassed('2026-12-20', '17:30', new Date('2026-12-20T16:30:00.000Z')), true);
  assert.equal(parseLagosKickoffMs('2026-12-20', 'invalid'), null);
});

test('getTicketKickoffStatus flags started legs and expired booking codes honestly', () => {
  const before = getTicketKickoffStatus(makeTicket(), '2026-12-20', new Date('2026-12-20T15:00:00.000Z'));
  assert.equal(before.hasStartedLeg, false);
  assert.equal(before.isExpiredCode, false);
  assert.equal(before.reason, null);

  const after = getTicketKickoffStatus(
    makeTicket({ bookingCodeStatus: 'EXPIRED' }),
    '2026-12-20',
    new Date('2026-12-20T21:26:00.000Z')
  );
  assert.equal(after.hasStartedLeg, true);
  assert.equal(after.isExpiredCode, true);
  assert.equal(after.earliestStartedTime, '17:30');
  assert.match(after.reason ?? '', /kicked off/i);
});

test('summarizeApprovableCandidates separates already approved, kicked off, negative EV, and approvable picks', () => {
  const now = new Date('2026-12-20T15:00:00.000Z'); // 16:00 WAT
  const vApproved = makeVerif('approved', { sportybetStartTime: '18:00' });
  const vKicked = makeVerif('kicked', { sportybetStartTime: '14:00' });
  const vNegEv = makeVerif('negev', { sportybetStartTime: '18:00' });
  const vReady = makeVerif('ready', { sportybetStartTime: '18:00' });

  const evalByPredId = new Map<string, CandidateEvaluationRecord>([
    ['approved', makeEval('approved', { evCons: 0.08 })],
    ['kicked', makeEval('kicked', { evCons: 0.08 })],
    ['negev', makeEval('negev', { disposition: 'REJECTED', evCons: -0.04, explanation: 'Negative EV' })],
    ['ready', makeEval('ready', { evCons: 0.06 })],
  ]);

  const summary = summarizeApprovableCandidates({
    verifiedCandidates: [vApproved, vKicked, vNegEv, vReady],
    predById: new Map<string, AnalyzedPrediction>(),
    evalByPredId,
    getApprovalStatus: (id) => (id === 'approved' ? 'APPROVED' : 'PENDING'),
    dateKey: '2026-12-20',
    now,
  });

  assert.deepEqual(
    summary.approvable.map((v) => v.predictionId),
    ['ready']
  );
  assert.equal(summary.alreadyApprovedCount, 1);
  assert.equal(summary.kickedOffCount, 1);
  assert.equal(summary.negativeEvCount, 1);

  const emptySummary = summarizeApprovableCandidates({
    verifiedCandidates: [vApproved, vKicked, vNegEv],
    predById: new Map<string, AnalyzedPrediction>(),
    evalByPredId,
    getApprovalStatus: (id) => (id === 'approved' ? 'APPROVED' : 'PENDING'),
    dateKey: '2026-12-20',
    now,
  });
  assert.equal(emptySummary.approvable.length, 0);
  assert.match(emptySummary.emptyMessage, /1 already approved/);
  assert.match(emptySummary.emptyMessage, /1 already kicked off/);
  assert.match(emptySummary.emptyMessage, /1 negative EV/);
});

test('selectApprovedBetSlipTickets includes strictly APPROVED non-empty Stage 4 tickets and filters by tier', () => {
  const pending = makeTicket({ id: 'p', approvalStatus: 'PENDING', targetTier: 'TWO_ODDS' });
  const approvedTwo = makeTicket({ id: 'a2', approvalStatus: 'APPROVED', targetTier: 'TWO_ODDS' });
  const approvedMax = makeTicket({ id: 'am', approvalStatus: 'APPROVED', targetTier: 'MAX_REASONABLE' });
  const approvedEmpty = makeTicket({ id: 'ae', approvalStatus: 'APPROVED', targetTier: 'TEN_ODDS', legs: [] });

  const all = selectApprovedBetSlipTickets([pending, approvedTwo, approvedMax, approvedEmpty], 'ALL');
  assert.deepEqual(
    all.map((t) => t.id),
    ['a2', 'am']
  );

  const twoOnly = selectApprovedBetSlipTickets([pending, approvedTwo, approvedMax], 'TWO_ODDS');
  assert.deepEqual(
    twoOnly.map((t) => t.id),
    ['a2']
  );

  assert.equal(formatRiskProfileLabel('LOW_RISK'), 'Low Risk');
  assert.equal(formatRiskProfileLabel('MODERATE_RISK'), 'Moderate Risk');
  assert.equal(formatRiskProfileLabel('CALCULATED_RISK'), 'Calculated Risk');
});

test('selectAutoBuiltDeskBetSlips exposes READY and SHORTFALL slips, deduplicates identical leg sets, and keeps approval honesty', () => {
  const readyPending = makeTicket({
    id: 'rp',
    riskProfile: 'LOW_RISK',
    targetTier: 'MAX_REASONABLE',
    status: 'READY',
    approvalStatus: 'PENDING',
    legSetHash: 'hash_ready_1',
    bookingCode: 'RJK4UE',
    bookingCodeStatus: 'VERIFIED',
    expectedReturnPer100: 86.9,
  });
  const readyApproved = makeTicket({
    id: 'ra',
    riskProfile: 'MODERATE_RISK',
    targetTier: 'TWO_ODDS',
    status: 'READY',
    approvalStatus: 'APPROVED',
    legSetHash: 'hash_approved_1',
    bookingCode: 'VW12ZQ',
    bookingCodeStatus: 'VERIFIED',
    expectedReturnPer100: 84.0,
  });
  const shortfallDupA = makeTicket({
    id: 'sa',
    riskProfile: 'LOW_RISK',
    targetTier: 'TWO_ODDS',
    status: 'SHORTFALL',
    approvalStatus: 'PENDING',
    legSetHash: 'hash_short_1',
    bookingCode: 'XSVARX',
    bookingCodeStatus: 'VERIFIED',
    expectedReturnPer100: 91.0,
  });
  const shortfallDupB = makeTicket({
    id: 'sb',
    riskProfile: 'MODERATE_RISK',
    targetTier: 'TEN_ODDS',
    status: 'SHORTFALL',
    approvalStatus: 'PENDING',
    legSetHash: 'hash_short_1',
    bookingCode: 'XSVARX',
    bookingCodeStatus: 'VERIFIED',
    expectedReturnPer100: 91.0,
  });
  const unavailable = makeTicket({
    id: 'unavail',
    status: 'UNAVAILABLE',
    legs: [],
    approvalStatus: 'PENDING',
  });
  const rejected = makeTicket({
    id: 'rej',
    status: 'READY',
    approvalStatus: 'REJECTED',
    legSetHash: 'hash_rej',
  });

  const all = selectAutoBuiltDeskBetSlips(
    [shortfallDupB, unavailable, rejected, readyPending, shortfallDupA, readyApproved],
    'ALL'
  );
  assert.deepEqual(
    all.map((item) => item.ticket.id),
    ['ra', 'rp', 'sa']
  );
  assert.equal(all[0].isAutoBuilt, false);
  assert.equal(all[1].isAutoBuilt, true);
  assert.equal(all[2].isAutoBuilt, true);
  assert.deepEqual(all[2].alsoCovers, ['Moderate Risk · 10 Odds']);

  const twoOnly = selectAutoBuiltDeskBetSlips(
    [readyPending, shortfallDupA, shortfallDupB, readyApproved],
    'TWO_ODDS'
  );
  assert.deepEqual(
    twoOnly.map((item) => item.ticket.id),
    ['ra', 'sa']
  );
  assert.equal(twoOnly[1].alsoCovers.length, 0);
});
