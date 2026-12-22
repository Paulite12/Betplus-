import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AnalyzedPrediction,
  BoundSelectionApproval,
  OddsSnapshotRecord,
  SportyBetSelectionApproval,
  Stage4Ticket,
} from '../../src/types/prediction';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import { ACTIVE_POLICY_VERSION } from '../migrations/stage4BetBuilder';
import {
  buildStage4Tickets,
  type TicketCandidateInput,
} from './ticketEngine';
import {
  approveStage4Ticket,
  generateCodeForStage4Ticket,
  verifyAllSportyBetHistoryCodes,
  type Stage4DeskDeps,
} from './deskService';
import {
  LEGACY_POLICY_VERSION,
  computeActiveTicketPerformance,
  computeActiveTicketSettlement,
  isCurrentSystemTicket,
  mapActiveTicketToHistorySlip,
  sortHistorySlipsNewestFirst,
} from './ticketHistory';
import { selectApprovedBetSlipTickets } from '../../src/utils/stage4BetSlips';
import { evaluateShareResponseForBookingCode } from './sportybetClient';
import { before as __s44Before, after as __s44After } from 'node:test';
import { enableSyntheticTierAForTests, resetSyntheticTierAForTests } from '../testing/mockValidatedTierA';
__s44Before(() => enableSyntheticTierAForTests());
__s44After(() => resetSyntheticTierAForTests());


const NOW = new Date('2099-12-21T10:00:00.000Z');
const DATE_KEY = '2099-12-21';

function makeAnalyzedPrediction(
  overrides: Partial<AnalyzedPrediction> & { id: string }
): AnalyzedPrediction {
  const sport = overrides.sport ?? 'Football';
  const competition = overrides.competition ?? 'England: Premier League';
  const prob = overrides.estimatedProbability ?? 0.86;
  const odds = overrides.odds ?? 1.5;
  const market = overrides.market ?? (sport === 'Football' ? 'Over 1.5 Goals' : 'Match Winner');
  const selection = overrides.ourSelection ?? (sport === 'Football' ? 'Over 1.5 Goals' : 'Celtics Win');
  const fixtureKey = overrides.fixtureKey ?? `${DATE_KEY}::${sport.toLowerCase()}::${overrides.id}`;
  return {
    id: overrides.id,
    revision: overrides.revision ?? 1,
    dateKey: overrides.dateKey ?? DATE_KEY,
    fixtureKey,
    sport,
    competition,
    fixture: overrides.fixture ?? `Team A ${overrides.id} vs Team B ${overrides.id}`,
    homeTeam: overrides.homeTeam ?? `Team A ${overrides.id}`,
    awayTeam: overrides.awayTeam ?? `Team B ${overrides.id}`,
    startTime: overrides.startTime ?? '20:00',
    market,
    ourSelection: selection,
    sourceIds: overrides.sourceIds ?? ['everydaywinningtips'],
    sourceNames: overrides.sourceNames ?? ['Everyday Winning Tips'],
    sourceAttributions: overrides.sourceAttributions ?? [],
    odds,
    impliedProbability: overrides.impliedProbability ?? 1 / odds,
    estimatedProbability: prob,
    expectedValue: overrides.expectedValue ?? prob * odds - 1,
    valueClassification: overrides.valueClassification ?? 'GOOD_VALUE',
    confidence: overrides.confidence ?? 'VERY STRONG',
    decision: overrides.decision ?? 'PUBLISHED',
    decisionReason: overrides.decisionReason ?? 'Strong independent consensus & positive EV',
    supportingEvidence: overrides.supportingEvidence ?? ['High xG profile'],
    riskFactors: overrides.riskFactors ?? ['Match variance'],
    analyticalExplanation: overrides.analyticalExplanation ?? 'Verified multi-source analysis',
    mainRiskWarning: overrides.mainRiskWarning ?? 'Standard variance',
    sourceAgreement: overrides.sourceAgreement ?? 'AGREE_ALL',
    status: overrides.status ?? 'PENDING',
    actualScore: overrides.actualScore ?? null,
    settledAt: overrides.settledAt ?? null,
    settlementNotes: overrides.settlementNotes ?? null,
    modelVersion: overrides.modelVersion ?? ACTIVE_MODEL_VERSION,
    isLatestRevision: overrides.isLatestRevision ?? true,
    createdAt: overrides.createdAt ?? NOW.toISOString(),
    methodology: overrides.methodology ?? `${sport} Quantitative Probability Model`,
    modelEvaluation:
      overrides.modelEvaluation !== undefined
        ? overrides.modelEvaluation
        : {
            sport,
            competition,
            fixtureKey,
            market,
            selection,
            modelProbability: prob,
            sourcePublishedProbability: prob,
            bookmakerImpliedProbability: 1 / odds,
            modelVersion: ACTIVE_MODEL_VERSION,
            validationStatus: 'VALIDATED',
            dataQuality: 'COMPLETE',
            dataFreshness: {
              provider: 'ESPN Free Scoreboard',
              fetchedAt: NOW.toISOString(),
              isFresh: true,
            },
            estimatedUncertainty: 0.03,
            settlementSupport: 'SUPPORTED',
            settlementSupportReason: 'Confirmed full-game settlement.',
            eligibilityOrRestrictionReason: 'Eligible.',
          },
  };
}

function makeSnapshot(pred: AnalyzedPrediction, odds: number, id: string): OddsSnapshotRecord {
  return {
    id,
    dateKey: pred.dateKey,
    predictionId: pred.id,
    sportybetEventId: `sr:match:${pred.id}`,
    sportybetMarketId: pred.sport === 'Football' ? '18' : '219',
    sportybetSpecifier: pred.sport === 'Football' ? 'total=1.5' : '',
    sportybetOutcomeId: pred.sport === 'Football' ? '12' : '4',
    sportybetMarketDesc: pred.market,
    sportybetOutcomeDesc: pred.ourSelection,
    sportybetOdds: odds,
    sourceOdds: odds,
    availabilityStatus: 'VERIFIED',
    fetchedAt: new Date(NOW.getTime() - 5 * 60_000).toISOString(),
    expiresAt: new Date(NOW.getTime() + 15 * 60_000).toISOString(),
  };
}

test('Unified BetPulse workflow: build → approve → Bet Slips → booking code → History → settlement → Performance (excludes all legacy records)', async () => {
  // 1. Research → Analysis (current model version only)
  const p1 = makeAnalyzedPrediction({
    id: 'm1',
    fixtureKey: `${DATE_KEY}::football::arsenal::everton`,
    fixture: 'Arsenal vs Everton',
    homeTeam: 'Arsenal',
    awayTeam: 'Everton',
    odds: 1.48,
    estimatedProbability: 0.88,
  });
  const p2 = makeAnalyzedPrediction({
    id: 'm2',
    sport: 'Basketball',
    competition: 'USA: NBA',
    market: 'Match Winner',
    ourSelection: 'Celtics Win',
    fixtureKey: `${DATE_KEY}::basketball::celtics::hawks`,
    fixture: 'Celtics vs Hawks',
    homeTeam: 'Celtics',
    awayTeam: 'Hawks',
    startTime: '22:00',
    odds: 1.52,
    estimatedProbability: 0.86,
  });

  const s1 = makeSnapshot(p1, 1.48, 'snap_m1');
  const s2 = makeSnapshot(p2, 1.52, 'snap_m2');

  const candidates: TicketCandidateInput[] = [p1, p2].map((pred, idx) => {
    const snap = idx === 0 ? s1 : s2;
    return {
      candidate: {
        prediction: pred,
        sportybetEventId: snap.sportybetEventId,
        sportybetHomeTeam: pred.homeTeam,
        sportybetAwayTeam: pred.awayTeam,
        sportybetStartTime: pred.startTime,
        sportybetMarketId: snap.sportybetMarketId,
        sportybetSpecifier: snap.sportybetSpecifier,
        sportybetOutcomeId: snap.sportybetOutcomeId,
        sportybetMarketDesc: pred.market,
        sportybetOutcomeDesc: pred.ourSelection,
        sportybetOdds: snap.sportybetOdds,
        oddsDeltaPercent: 0,
        availabilityStatus: 'VERIFIED',
        notes: 'Verified live',
      },
      oddsSnapshot: snap,
      approvalStatus: null,
      boundApproval: null,
    };
  });

  // 2. Analysis → Ticket Generation (active policy-v4.0.0)
  const built = buildStage4Tickets({
    dateKey: DATE_KEY,
    candidates,
    maxSelectionsCap: 12,
    requireUserApproval: false,
    onlyRiskProfiles: ['LOW_RISK'],
    onlyTargetTiers: ['TWO_ODDS'],
    now: NOW,
  });

  assert.equal(built.tickets.length, 1);
  let activeTicket: Stage4Ticket = built.tickets[0];
  assert.equal(activeTicket.policyVersion, ACTIVE_POLICY_VERSION);
  assert.ok(activeTicket.legs.length >= 1, 'Expected at least 1 leg on built ticket');
  assert.equal(activeTicket.approvalStatus, 'PENDING');
  assert.equal(isCurrentSystemTicket(activeTicket), true);

  // In-memory stores backing orchestrators
  const ticketStore = new Map<string, Stage4Ticket>([[activeTicket.id, activeTicket]]);
  const predStore = new Map<string, AnalyzedPrediction>([
    [p1.id, p1],
    [p2.id, p2],
  ]);
  const snapStore = new Map<string, OddsSnapshotRecord>([
    [p1.id, s1],
    [p2.id, s2],
  ]);
  const boundApprovals: BoundSelectionApproval[] = [];
  const syncedApprovals: SportyBetSelectionApproval[] = [];

  const deps: Partial<Stage4DeskDeps> = {
    now: () => NOW,
    getStage4TicketById: async (id: string) => ticketStore.get(id) ?? null,
    getActiveStage4TicketsByDate: async () => Array.from(ticketStore.values()),
    getAnalyzedPredictionsByDate: async () => Array.from(predStore.values()),
    getLatestOddsSnapshotsByDate: async () => snapStore,
    getSettledPredictionsForCalibration: async () => [],
    batchUpsertBoundSelectionApprovals: async (items: BoundSelectionApproval[]) => {
      boundApprovals.push(...items);
      return items;
    },
    batchSetSportyBetApprovals: async (params) => {
      const rows: SportyBetSelectionApproval[] = params.items.map((item) => ({
        dateKey: params.dateKey,
        predictionId: item.predictionId,
        approvalStatus: item.approvalStatus,
        note: item.note ?? null,
        updatedAt: NOW.toISOString(),
      }));
      syncedApprovals.push(...rows);
      return rows;
    },
    setStage4TicketApproval: async (params) => {
      const cur = ticketStore.get(params.ticketId)!;
      ticketStore.set(params.ticketId, {
        ...cur,
        approvalStatus: params.approvalStatus,
        snapshotBundleHash: params.snapshotBundleHash,
      });
    },
    updateStage4TicketBookingFields: async (patch) => {
      const cur = ticketStore.get(patch.id)!;
      ticketStore.set(patch.id, { ...cur, ...patch });
    },
    getSportyBetApprovalsByDate: async () =>
      new Map(syncedApprovals.map((a) => [a.predictionId, a])),
    getBoundSelectionApprovalsByDate: async () =>
      new Map(boundApprovals.map((b) => [b.predictionId, b])),
    fetchSportyBetEventDetail: async (eventId: string) => {
      const leg = activeTicket.legs.find((l) => l.sportybetEventId === eventId);
      if (!leg) return null;
      return {
        eventId: leg.sportybetEventId,
        homeTeamName: predStore.get(leg.predictionId)?.homeTeam ?? '',
        awayTeamName: predStore.get(leg.predictionId)?.awayTeam ?? '',
        estimateStartTime: Date.parse(`${DATE_KEY}T${leg.startTime}:00+01:00`),
        status: 0,
        sport: {
          id: leg.sport === 'Football' ? 'sr:sport:1' : 'sr:sport:2',
          name: leg.sport,
        },
        markets: [
          {
            id: leg.sportybetMarketId,
            desc: leg.sport === 'Football' ? 'Over/Under' : leg.market,
            specifier: leg.sportybetSpecifier,
            status: 0,
            outcomes: [
              {
                id: leg.sportybetOutcomeId,
                desc: leg.sport === 'Football' ? 'Over 1.5' : 'Home',
                odds: leg.odds.toFixed(2),
                isActive: 1,
              },
            ],
          },
        ],
      };
    },
    insertSportyBetRequestLog: async () => {},
    generateAndVerifySportyBetBookingCode: async (sels) => ({
      ok: true,
      shareCode: 'UNIF99',
      shareUrl: 'https://www.sportybet.com/ng/?shareCode=UNIF99',
      status: 'VERIFIED' as const,
      verifiedCombinedOdds: Number(sels.reduce((acc, s) => acc * s.sportybetOdds, 1).toFixed(2)),
      error: null,
      updatedOddsByKey: new Map<string, number>(),
    }),
  };

  // Before approval, Bet Slips must be empty
  assert.equal(selectApprovedBetSlipTickets(Array.from(ticketStore.values()), 'ALL').length, 0);

  // 3. Ticket Approval
  const approveRes = await approveStage4Ticket(
    { ticketId: activeTicket.id, approvalStatus: 'APPROVED' },
    deps
  );
  assert.equal(approveRes.ok, true, approveRes.message);
  assert.equal(approveRes.ticket?.approvalStatus, 'APPROVED');
  assert.equal(boundApprovals.length, activeTicket.legs.length);
  assert.equal(syncedApprovals.length, activeTicket.legs.length);

  // 4. Approved ticket automatically appears in Bet Slips
  const approvedSlips = selectApprovedBetSlipTickets(Array.from(ticketStore.values()), 'ALL');
  assert.equal(approvedSlips.length, 1);
  assert.equal(approvedSlips[0].id, activeTicket.id);

  // 5. SportyBet Booking-Code Generation on active ticket
  const codeRes = await generateCodeForStage4Ticket(
    { ticketId: activeTicket.id, requireUserApproval: true },
    deps
  );
  assert.equal(codeRes.ok, true, codeRes.message);
  assert.equal(codeRes.ticket?.bookingCode, 'UNIF99');
  assert.equal(codeRes.ticket?.bookingCodeStatus, 'VERIFIED');
  activeTicket = codeRes.ticket!;

  // 6. History excludes all legacy pre-Stage-4 rows and records only current-system booking code
  const legacyTicket: Stage4Ticket = {
    ...activeTicket,
    id: 'legacy_oldslip123',
    policyVersion: LEGACY_POLICY_VERSION,
    bookingCode: 'OLDLEG1',
    settlementStatus: 'LOST',
    combinedOdds: 5.5,
  };
  assert.equal(isCurrentSystemTicket(legacyTicket), false);
  const historyRaw = [activeTicket, legacyTicket]
    .filter((t) => isCurrentSystemTicket(t) && Boolean(t.bookingCode))
    .map((t) => mapActiveTicketToHistorySlip(t, predStore));
  const history = sortHistorySlipsNewestFirst(historyRaw);
  assert.equal(history.length, 1);
  assert.equal(history[0].bookingCode, 'UNIF99');
  assert.equal(history[0].approvalStatus, 'APPROVED');
  assert.equal(history[0].settlementStatus, 'PENDING');

  // Verify code round-trip updates active ticket cleanly
  let syncInvoked = false;
  const verifRes = await verifyAllSportyBetHistoryCodes(
    { dateKey: DATE_KEY, triggerResultsCheck: false },
    {
      now: () => NOW,
      syncActiveTicketsSettlement: async () => {
        syncInvoked = true;
        return 0;
      },
      getSportyBetHistorySlipsForVerification: async () => history,
      verifySportyBetBookingCode: async (code, expected = []) =>
        evaluateShareResponseForBookingCode({
          shareCode: code,
          expectedSelections: expected,
          data: {
            outcomes: expected.map((sel) => ({
              eventId: sel.sportybetEventId,
              status: 0,
              markets: [
                {
                  id: sel.sportybetMarketId,
                  specifier: sel.sportybetSpecifier,
                  status: 0,
                  outcomes: [
                    {
                      id: sel.sportybetOutcomeId,
                      odds: sel.sportybetOdds.toFixed(2),
                      isActive: 1,
                    },
                  ],
                },
              ],
            })),
          },
        }),
      updateStage4TicketBookingFields: deps.updateStage4TicketBookingFields,
      insertSportyBetRequestLog: async () => {},
      getSportyBetAllTimeHistory: async () => ({
        slips: history,
        totals: {
          totalTickets: 1,
          won: 0,
          lost: 0,
          voided: 0,
          partiallySettled: 0,
          pending: 1,
          unconfirmed: 0,
        },
      }),
    }
  );
  assert.equal(syncInvoked, true);
  assert.equal(verifRes.preKickoffVerifiedCount, 1);

  // 7. Settlement updates the correct active history record (all legs WON -> ticket WON)
  for (const leg of activeTicket.legs) {
    const curPred = predStore.get(leg.predictionId)!;
    predStore.set(leg.predictionId, { ...curPred, status: 'WON', actualScore: '2-0' });
  }
  const winSettlement = computeActiveTicketSettlement(activeTicket, predStore);
  assert.equal(winSettlement.settlementStatus, 'WON');
  assert.equal(winSettlement.pendingLegCount, 0);
  const settledTicket: Stage4Ticket = {
    ...activeTicket,
    settlementStatus: winSettlement.settlementStatus,
  };
  const settledHistorySlip = mapActiveTicketToHistorySlip(settledTicket, predStore);
  assert.equal(settledHistorySlip.settlementStatus, 'WON');
  assert.ok(settledHistorySlip.selections.every((s) => s.legStatus === 'WON'));

  // 8. Performance report excludes legacy ticket and reflects strictly active Risk Profile × Target Tier data
  const perf = computeActiveTicketPerformance([settledTicket, legacyTicket]);
  assert.equal(perf.length, 12);
  const row = perf.find(
    (r) => r.riskProfile === 'LOW_RISK' && r.targetTier === 'TWO_ODDS'
  )!;
  assert.equal(row.totalSlips, 1, 'Legacy ticket must NOT be counted in Performance');
  assert.equal(row.won, 1);
  assert.equal(row.lost, 0);
  assert.equal(row.winRate, 100);
  assert.equal(
    row.roiPercent,
    Number((((settledTicket.combinedOdds - 1) / 1) * 100).toFixed(1))
  );
  assert.equal(
    perf.some((r) => r.categoryLabel.includes('Best Selections')),
    false
  );
});

test('computeActiveTicketSettlement marks accumulator LOST if any single leg loses', () => {
  const pWin = makeAnalyzedPrediction({ id: 'w1', status: 'WON', actualScore: '3-1' });
  const pLoss = makeAnalyzedPrediction({ id: 'l1', status: 'LOST', actualScore: '0-0' });
  const predMap = new Map<string, AnalyzedPrediction>([
    [pWin.id, pWin],
    [pLoss.id, pLoss],
  ]);
  const ticket: Stage4Ticket = {
    id: 't_mixed',
    dateKey: DATE_KEY,
    riskProfile: 'LOW_RISK',
    targetTier: 'TWO_ODDS',
    version: 1,
    isActive: true,
    status: 'READY',
    combinedOdds: 2.25,
    pNaive: 0.72,
    pJoint: 0.7,
    pCons: 0.7,
    correlationHaircut: 1,
    expectedValue: 0.57,
    shortfallReason: null,
    explanation: 'Test',
    policyVersion: ACTIVE_POLICY_VERSION,
    modelVersion: ACTIVE_MODEL_VERSION,
    bookingCode: 'MIX123',
    shareUrl: 'https://www.sportybet.com/ng/?shareCode=MIX123',
    bookingCodeStatus: 'VERIFIED',
    bookingCodeVerifiedAt: NOW.toISOString(),
    bookingCodeError: null,
    settlementStatus: 'PENDING',
    approvalStatus: 'APPROVED',
    legs: [
      {
        id: 'leg1',
        ticketId: 't_mixed',
        legOrder: 1,
        predictionId: pWin.id,
        predictionRevision: 1,
        sport: 'Football',
        competition: 'EPL',
        fixture: pWin.fixture,
        startTime: '20:00',
        market: 'Over 1.5 Goals',
        selection: 'Over 1.5 Goals',
        pRaw: 0.85,
        pCons: 0.84,
        odds: 1.5,
        oddsSnapshotId: 's1',
        sportybetEventId: 'sr:1',
        sportybetMarketId: '18',
        sportybetSpecifier: 'total=1.5',
        sportybetOutcomeId: '12',
        correlationGroup: 'g1',
        legExplanation: 'ok',
      },
      {
        id: 'leg2',
        ticketId: 't_mixed',
        legOrder: 2,
        predictionId: pLoss.id,
        predictionRevision: 1,
        sport: 'Football',
        competition: 'LaLiga',
        fixture: pLoss.fixture,
        startTime: '21:00',
        market: 'Over 1.5 Goals',
        selection: 'Over 1.5 Goals',
        pRaw: 0.85,
        pCons: 0.84,
        odds: 1.5,
        oddsSnapshotId: 's2',
        sportybetEventId: 'sr:2',
        sportybetMarketId: '18',
        sportybetSpecifier: 'total=1.5',
        sportybetOutcomeId: '12',
        correlationGroup: 'g2',
        legExplanation: 'ok',
      },
    ],
    rejectedAlternatives: [],
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };

  const settled = computeActiveTicketSettlement(ticket, predMap);
  assert.equal(settled.settlementStatus, 'LOST');
  assert.equal(settled.settledLegCount, 2);
  assert.equal(settled.pendingLegCount, 0);
});
