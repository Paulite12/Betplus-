import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AnalyzedPrediction,
  BoundSelectionApproval,
  OddsSnapshotRecord,
  SportyBetVerificationRecord,
  Stage4Ticket,
} from '../../src/types/prediction';
import { computeFootballPoissonMatrix } from '../engine/quantModels';
import { ACTIVE_POLICY_VERSION } from '../migrations/stage4BetBuilder';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import {
  approveStage4Ticket,
  buildStage4TicketsForDate,
  evaluateCandidatesForDateStage4,
  generateCodeForStage4Ticket,
  type Stage4DeskDeps,
} from './deskService';
import {
  buildStage4Tickets,
  computeJointProbability,
  type TicketCandidateInput,
} from './ticketEngine';
import type { SportyBetRawEvent } from './slipBuilder';
import { before as __s44Before, after as __s44After } from 'node:test';
import { enableSyntheticTierAForTests, resetSyntheticTierAForTests } from '../testing/mockValidatedTierA';
__s44Before(() => enableSyntheticTierAForTests());
__s44After(() => resetSyntheticTierAForTests());


const FUTURE_NOW = new Date('2099-12-03T10:00:00.000Z');
const DATE_KEY = '2099-12-03';

function makePred(overrides: Partial<AnalyzedPrediction> & { id: string }): AnalyzedPrediction {
  const sport = overrides.sport ?? 'Football';
  const competition = overrides.competition ?? 'England: Premier League';
  const prob = overrides.estimatedProbability ?? 0.72;
  const market = overrides.market ?? (sport === 'Football' ? 'Match Result (1X2)' : 'Match Winner (incl. OT)');
  const selection = overrides.ourSelection ?? `Home ${overrides.id} Win`;
  return {
    ...overrides,
    id: overrides.id,
    revision: overrides.revision ?? 1,
    dateKey: overrides.dateKey ?? DATE_KEY,
    fixtureKey: overrides.fixtureKey ?? `${DATE_KEY}::${sport.toLowerCase()}::${overrides.id}`,
    sport,
    competition,
    fixture: overrides.fixture ?? `Home ${overrides.id} vs Away ${overrides.id}`,
    homeTeam: overrides.homeTeam ?? `Home ${overrides.id}`,
    awayTeam: overrides.awayTeam ?? `Away ${overrides.id}`,
    startTime: overrides.startTime ?? '20:00',
    market,
    ourSelection: selection,
    sourceIds: overrides.sourceIds ?? ['everydaywinningtips'],
    sourceNames: overrides.sourceNames ?? ['Everyday Winning Tips'],
    sourceAttributions: overrides.sourceAttributions ?? [],
    odds: overrides.odds ?? 1.75,
    impliedProbability: overrides.impliedProbability ?? 0.55,
    estimatedProbability: prob,
    expectedValue: overrides.expectedValue ?? 0.15,
    valueClassification: overrides.valueClassification ?? 'GOOD_VALUE',
    confidence: overrides.confidence ?? 'STRONG',
    decision: overrides.decision ?? 'PUBLISHED',
    decisionReason: overrides.decisionReason ?? 'Quantitative model edge verified.',
    supportingEvidence: overrides.supportingEvidence ?? ['Strong offensive differential'],
    riskFactors: overrides.riskFactors ?? [],
    analyticalExplanation: overrides.analyticalExplanation ?? 'Multi-sport model edge.',
    mainRiskWarning: overrides.mainRiskWarning ?? 'Variance',
    status: overrides.status ?? 'PENDING',
    actualScore: overrides.actualScore ?? null,
    settledAt: overrides.settledAt ?? null,
    settlementNotes: overrides.settlementNotes ?? null,
    modelVersion: overrides.modelVersion ?? ACTIVE_MODEL_VERSION,
    createdAt: overrides.createdAt ?? '2099-12-03T07:00:00.000Z',
    sourceAgreement: overrides.sourceAgreement ?? 'AGREE_ALL',
    methodology: overrides.methodology ?? `${sport} Quantitative Probability Model`,
    modelEvaluation:
      overrides.modelEvaluation !== undefined
        ? overrides.modelEvaluation
        : {
            sport,
            competition,
            fixtureKey: overrides.fixtureKey ?? `${DATE_KEY}::${sport.toLowerCase()}::${overrides.id}`,
            market,
            selection,
            modelProbability: prob,
            sourcePublishedProbability: prob,
            bookmakerImpliedProbability: 1 / (overrides.odds ?? 1.75),
            modelVersion: ACTIVE_MODEL_VERSION,
            validationStatus: 'VALIDATED',
            dataQuality: 'COMPLETE',
            dataFreshness: {
              provider: 'ESPN Free Scoreboard',
              fetchedAt: '2099-12-03T09:50:00.000Z',
              isFresh: true,
            },
            estimatedUncertainty: 0.03,
            settlementSupport: 'SUPPORTED',
            settlementSupportReason: 'Confirmed full-game settlement.',
            eligibilityOrRestrictionReason: 'Eligible.',
          },
  };
}

function makeCandidateInput(params: {
  id: string;
  sport: string;
  competition: string;
  prob: number;
  odds: number;
  confidence?: AnalyzedPrediction['confidence'];
  decision?: AnalyzedPrediction['decision'];
  market?: string;
  selection?: string;
}): TicketCandidateInput {
  const pred = makePred({
    id: params.id,
    sport: params.sport,
    competition: params.competition,
    estimatedProbability: params.prob,
    odds: params.odds,
    confidence: params.confidence ?? (params.prob >= 0.74 ? 'VERY STRONG' : 'STRONG'),
    decision: params.decision ?? 'PUBLISHED',
    ...(params.market ? { market: params.market } : {}),
    ...(params.selection ? { ourSelection: params.selection } : {}),
  });
  const snap: OddsSnapshotRecord = {
    id: `snap_${params.id}`,
    dateKey: DATE_KEY,
    predictionId: pred.id,
    sportybetEventId: `sr:match:${params.id}`,
    sportybetMarketId: params.sport === 'Football' ? '1' : '186',
    sportybetSpecifier: '',
    sportybetOutcomeId: params.sport === 'Football' ? '1' : '4',
    sportybetMarketDesc: pred.market,
    sportybetOutcomeDesc: pred.ourSelection,
    sportybetOdds: params.odds,
    sourceOdds: params.odds,
    availabilityStatus: 'VERIFIED',
    fetchedAt: '2099-12-03T09:55:00.000Z',
    expiresAt: '2099-12-03T10:15:00.000Z',
  };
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
      sportybetMarketDesc: snap.sportybetMarketDesc,
      sportybetOutcomeDesc: snap.sportybetOutcomeDesc,
      sportybetOdds: params.odds,
      oddsDeltaPercent: 0,
      availabilityStatus: 'VERIFIED',
      notes: 'Verified.',
    },
    oddsSnapshot: snap,
    approvalStatus: 'APPROVED',
  };
}

test('computeJointProbability rejects naive P(A)*P(B) on same event and uses exact scoreline matrix for Football', () => {
  const disallowed = computeJointProbability([
    {
      fixtureKey: '2099-12-03::football::arsenal::chelsea',
      sport: 'Football',
      competition: 'England: Premier League',
      market: 'Match Result (1X2)',
      selection: 'Arsenal Win (1)',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      pCons: 0.65,
    },
    {
      fixtureKey: '2099-12-03::football::arsenal::chelsea',
      sport: 'Football',
      competition: 'England: Premier League',
      market: 'Over 2.5 Goals',
      selection: 'Over 2.5 Goals',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      pCons: 0.60,
    },
  ]);
  assert.equal(disallowed.sameFixtureDisallowed, true);
  assert.equal(disallowed.pJoint, 0);

  const matrix = computeFootballPoissonMatrix(1.9, 1.1);
  const matrices = new Map([['2099-12-03::football::arsenal::chelsea', matrix]]);
  const exact = computeJointProbability(
    [
      {
        fixtureKey: '2099-12-03::football::arsenal::chelsea',
        sport: 'Football',
        competition: 'England: Premier League',
        market: 'Match Result (1X2)',
        selection: 'Arsenal Win (1)',
        homeTeam: 'Arsenal',
        awayTeam: 'Chelsea',
        pCons: matrix.homeWin,
      },
      {
        fixtureKey: '2099-12-03::football::arsenal::chelsea',
        sport: 'Football',
        competition: 'England: Premier League',
        market: 'Over 2.5 Goals',
        selection: 'Over 2.5 Goals',
        homeTeam: 'Arsenal',
        awayTeam: 'Chelsea',
        pCons: matrix.over25,
      },
    ],
    matrices
  );
  assert.equal(exact.sameFixtureDisallowed, false);
  assert.equal(exact.isCorrelated, true);
  assert.ok(exact.pJoint > 0);

  // Cross-fixture deterministic monotonic competition haircut
  const oneLeg = computeJointProbability([
    { fixtureKey: 'f1', sport: 'Football', competition: 'EPL', market: '1X2', selection: 'Home', pCons: 0.8 },
  ]);
  const twoSameComp = computeJointProbability([
    { fixtureKey: 'f1', sport: 'Football', competition: 'EPL', market: '1X2', selection: 'Home', pCons: 0.8 },
    { fixtureKey: 'f2', sport: 'Football', competition: 'EPL', market: '1X2', selection: 'Home', pCons: 0.8 },
  ]);
  const threeSameComp = computeJointProbability([
    { fixtureKey: 'f1', sport: 'Football', competition: 'EPL', market: '1X2', selection: 'Home', pCons: 0.8 },
    { fixtureKey: 'f2', sport: 'Football', competition: 'EPL', market: '1X2', selection: 'Home', pCons: 0.8 },
    { fixtureKey: 'f3', sport: 'Football', competition: 'EPL', market: '1X2', selection: 'Home', pCons: 0.8 },
  ]);
  assert.equal(oneLeg.correlationHaircut, 1);
  assert.ok(twoSameComp.correlationHaircut < 1);
  assert.ok(threeSameComp.correlationHaircut < twoSameComp.correlationHaircut);
});

test('Multi-sport fairness, honest shortfall reporting, and zero weak-leg padding', () => {
  const candidates: TicketCandidateInput[] = [
    // Stronger NBA & NHL selections (high pCons, strong EV)
    makeCandidateInput({ id: 'nba1', sport: 'Basketball', competition: 'USA: NBA', prob: 0.78, odds: 1.48 }),
    makeCandidateInput({ id: 'nhl1', sport: 'Ice Hockey', competition: 'USA: NHL', prob: 0.77, odds: 1.50 }),
    // Weaker Football pick
    makeCandidateInput({ id: 'fb1', sport: 'Football', competition: 'England: Premier League', prob: 0.65, odds: 1.60 }),
    // Ineligible TESTED Football BTTS pick — MUST NEVER pad TEN_ODDS
    makeCandidateInput({
      id: 'btts1',
      sport: 'Football',
      competition: 'England: Premier League',
      prob: 0.75,
      odds: 2.1,
      market: 'Both Teams To Score',
      selection: 'BTTS Yes (GG)',
    }),
  ];

  const built = buildStage4Tickets({
    dateKey: DATE_KEY,
    candidates,
    requireUserApproval: true,
    now: FUTURE_NOW,
  });

  // 12 tickets (3 profiles x 4 tiers)
  assert.equal(built.tickets.length, 12);
  assert.equal(built.retainedCount, 3);
  assert.equal(built.rejectedCount, 1);

  const lowTwoOdds = built.tickets.find(
    (t) => t.riskProfile === 'LOW_RISK' && t.targetTier === 'TWO_ODDS'
  )!;
  assert.equal(lowTwoOdds.status, 'READY');
  // Must select NBA + NHL (~1.48 * 1.50 = 2.22x) purely on quantitative strength
  const sportsInLow2 = new Set(lowTwoOdds.legs.map((l) => l.sport));
  assert.ok(sportsInLow2.has('Basketball') && sportsInLow2.has('Ice Hockey'));

  const lowTenOdds = built.tickets.find(
    (t) => t.riskProfile === 'LOW_RISK' && t.targetTier === 'TEN_ODDS'
  )!;
  // Cannot reach 8.50x with only 2 qualified LOW_RISK legs (2.22x), must honestly report SHORTFALL without padding
  assert.equal(lowTenOdds.status, 'SHORTFALL');
  assert.ok(lowTenOdds.shortfallReason && lowTenOdds.shortfallReason.includes('Refusing weak-leg padding'));
  const lowMaxReasonable = built.tickets.find(
    (t) => t.riskProfile === 'MODERATE_RISK' && t.targetTier === 'MAX_REASONABLE'
  )!;
  assert.equal(lowMaxReasonable.status, 'READY');
  assert.equal(lowMaxReasonable.legs.length, 3);
  assert.ok(!lowTenOdds.legs.some((l) => l.predictionId === 'btts1' || l.predictionId === 'fb1'));
  assert.ok(lowTenOdds.rejectedAlternatives.some((a) => a.predictionId === 'btts1'));
});

test('Beam search performance stays well under budget across 200 multi-sport candidates', () => {
  const sports = [
    { sport: 'Football', comp: 'England: Premier League' },
    { sport: 'Basketball', comp: 'USA: NBA' },
    { sport: 'Ice Hockey', comp: 'USA: NHL' },
  ];
  const candidates: TicketCandidateInput[] = Array.from({ length: 200 }, (_, i) => {
    const sp = sports[i % sports.length];
    return makeCandidateInput({
      id: `perf_${i}`,
      sport: sp.sport,
      competition: sp.comp,
      prob: 0.62 + ((i % 20) * 0.01),
      odds: 1.45 + ((i % 8) * 0.12),
    });
  });

  const t0 = performance.now();
  const built = buildStage4Tickets({
    dateKey: DATE_KEY,
    candidates,
    requireUserApproval: true,
    now: FUTURE_NOW,
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(built.tickets.length, 12);
  assert.ok(elapsedMs < 1500, `Expected beam search for 200 candidates <= 1500ms, took ${elapsedMs.toFixed(1)}ms`);
});

test('Stage 4 orchestrators enforce snapshot approval binding, live pre-mint re-check, and post-share EV guard', async () => {
  const p1 = makePred({
    id: 'p1',
    sport: 'Football',
    competition: 'England: Premier League',
    estimatedProbability: 0.72,
    odds: 1.85,
  });
  const snap1: OddsSnapshotRecord = {
    id: 'snap_p1_v1',
    dateKey: DATE_KEY,
    predictionId: 'p1',
    sportybetEventId: 'sr:match:p1',
    sportybetMarketId: '1',
    sportybetSpecifier: '',
    sportybetOutcomeId: '1',
    sportybetMarketDesc: '1X2',
    sportybetOutcomeDesc: 'Home',
    sportybetOdds: 1.85,
    sourceOdds: 1.85,
    availabilityStatus: 'VERIFIED',
    fetchedAt: '2099-12-03T09:55:00.000Z',
    expiresAt: '2099-12-03T10:15:00.000Z',
  };
  const verif1: SportyBetVerificationRecord = {
    id: 'ver_p1',
    dateKey: DATE_KEY,
    predictionId: 'p1',
    fixture: p1.fixture,
    sport: p1.sport,
    competition: p1.competition,
    startTime: p1.startTime,
    market: p1.market,
    selection: p1.ourSelection,
    sourceOdds: 1.85,
    sportybetEventId: 'sr:match:p1',
    sportybetHomeTeam: p1.homeTeam,
    sportybetAwayTeam: p1.awayTeam,
    sportybetStartTime: p1.startTime,
    sportybetMarketId: '1',
    sportybetMarketDesc: '1X2',
    sportybetSpecifier: '',
    sportybetOutcomeId: '1',
    sportybetOutcomeDesc: 'Home',
    sportybetOdds: 1.85,
    oddsDeltaPercent: 0,
    availabilityStatus: 'VERIFIED',
    notes: 'Verified.',
    verifiedAt: '2099-12-03T09:55:00.000Z',
  };

  let storedTickets: Stage4Ticket[] = [];
  const storedBound = new Map<string, BoundSelectionApproval>();
  const storedLegacyApprovals = new Map<string, 'APPROVED' | 'REJECTED' | 'PENDING'>();
  let shareOddsToReturn = 1.85;
  let liveMarketStatus = 0;

  const mockDeps: Partial<Stage4DeskDeps> = {
    getAnalyzedPredictionsByDate: async () => [p1],
    getSportyBetVerificationsByDate: async () => [verif1],
    getLatestOddsSnapshotsByDate: async () => new Map([['p1', snap1]]),
    getBoundSelectionApprovalsByDate: async () => storedBound,
    getSportyBetApprovalsByDate: async () => new Map(),
    getCandidateEvaluationsByDate: async () => [],
    getNextStage4TicketVersionMap: async () => new Map(),
    saveCandidateEvaluations: async () => {},
    saveOddsSnapshots: async () => {},
    saveStage4TicketsVersioned: async (tickets) => {
      storedTickets = tickets;
    },
    getActiveStage4TicketsByDate: async () => storedTickets,
    getStage4TicketById: async (id) => storedTickets.find((t) => t.id === id) ?? null,
    batchUpsertBoundSelectionApprovals: async (items) => {
      for (const it of items) storedBound.set(it.predictionId, it);
      return items;
    },
    setStage4TicketApproval: async ({ ticketId, approvalStatus, snapshotBundleHash }) => {
      storedTickets = storedTickets.map((t) =>
        t.id === ticketId ? { ...t, approvalStatus, snapshotBundleHash } : t
      );
    },
    batchSetSportyBetApprovals: async (params) => {
      return params.items.map((item) => {
        storedLegacyApprovals.set(item.predictionId, item.approvalStatus);
        return {
          dateKey: params.dateKey,
          predictionId: item.predictionId,
          approvalStatus: item.approvalStatus,
          note: item.note ?? null,
          updatedAt: FUTURE_NOW.toISOString(),
        };
      });
    },
    updateStage4TicketBookingFields: async (params) => {
      storedTickets = storedTickets.map((t) =>
        t.id === params.id
          ? {
              ...t,
              bookingCode: params.bookingCode !== undefined ? params.bookingCode : t.bookingCode,
              shareUrl: params.shareUrl !== undefined ? params.shareUrl : t.shareUrl,
              bookingCodeStatus: params.bookingCodeStatus ?? t.bookingCodeStatus,
              bookingCodeError: params.bookingCodeError !== undefined ? params.bookingCodeError : t.bookingCodeError,
              combinedOdds: params.combinedOdds ?? t.combinedOdds,
            }
          : t
      );
    },
    fetchSportyBetEventDetail: async (): Promise<SportyBetRawEvent> => ({
      eventId: 'sr:match:p1',
      estimateStartTime: Date.parse('2099-12-03T19:00:00.000Z'),
      status: 0,
      homeTeamName: p1.homeTeam,
      awayTeamName: p1.awayTeam,
      markets: [
        {
          id: '1',
          desc: '1X2',
          status: liveMarketStatus,
          outcomes: [{ id: '1', desc: 'Home', odds: '1.85', isActive: liveMarketStatus === 0 ? 1 : 0 }],
        },
      ],
    }),
    generateAndVerifySportyBetBookingCode: async () => ({
      ok: true,
      shareCode: 'STAGE4CODE',
      shareUrl: 'https://www.sportybet.com/ng/share/STAGE4CODE',
      status: 'VERIFIED',
      error: null,
      verifiedCombinedOdds: shareOddsToReturn,
      updatedOddsByKey: new Map([['sr:match:p1::1::::1', shareOddsToReturn]]),
    }),
    insertSportyBetRequestLog: async () => {},
    getSportyBetMaxSelectionsCap: async () => 12,
    now: () => FUTURE_NOW,
  };

  const evalRes = await evaluateCandidatesForDateStage4(DATE_KEY, mockDeps);
  assert.equal(evalRes.ok, true);
  assert.equal(evalRes.retainedCount, 1);

  const built = await buildStage4TicketsForDate(
    {
      dateKey: DATE_KEY,
      onlyRiskProfiles: ['MODERATE_RISK'],
      onlyTargetTiers: ['MAX_REASONABLE'],
      refreshFromSportyBet: false,
    },
    mockDeps
  );
  assert.equal(built.tickets.length, 1);
  const ticket = built.tickets[0];
  assert.equal(ticket.approvalStatus, 'PENDING');

  // Generating code BEFORE approval must fail closed
  const preApprovalMint = await generateCodeForStage4Ticket({ ticketId: ticket.id }, mockDeps);
  assert.equal(preApprovalMint.ok, false);
  assert.match(preApprovalMint.message, /approval required/i);

  // Approve ticket -> writes snapshot-bound approvals & bundle hash
  const appRes = await approveStage4Ticket({ ticketId: ticket.id, approvalStatus: 'APPROVED' }, mockDeps);
  assert.equal(appRes.ok, true);
  assert.equal(appRes.ticket?.approvalStatus, 'APPROVED');
  assert.ok(storedBound.get('p1')?.oddsSnapshotId === 'snap_p1_v1');
  assert.equal(storedLegacyApprovals.get('p1'), 'APPROVED');

  // Post-share negative EV odds drop (e.g. drops to 1.10 during mint) must REJECT the booking code!
  shareOddsToReturn = 1.1;
  const negPostShare = await generateCodeForStage4Ticket({ ticketId: ticket.id }, mockDeps);
  assert.equal(negPostShare.ok, false);
  assert.match(negPostShare.message, /share-odds verification|live EV/i);
  assert.equal(negPostShare.ticket?.bookingCode, null);

  // Suspended live market on pre-mint fetch must block code generation!
  shareOddsToReturn = 1.85;
  liveMarketStatus = 1;
  const suspendedRes = await generateCodeForStage4Ticket({ ticketId: ticket.id }, mockDeps);
  assert.equal(suspendedRes.ok, false);
  assert.match(suspendedRes.message, /pre-mint sportybet check failed/i);

  // Valid healthy mint succeeds cleanly
  liveMarketStatus = 0;
  const okMint = await generateCodeForStage4Ticket({ ticketId: ticket.id }, mockDeps);
  assert.equal(okMint.ok, true);
  assert.equal(okMint.ticket?.bookingCode, 'STAGE4CODE');
  assert.equal(okMint.ticket?.bookingCodeStatus, 'VERIFIED');
});

test('Security Audit: zero negative-EV tolerances remain across codebase call sites', () => {
  const filesToAudit = [
    'server/sportybet/slipBuilder.ts',
    'server/sportybet/deskService.ts',
    'server/sportybet/ticketEngine.ts',
    'server/engine/eligibilityService.ts',
    'src/components/SportyBetDesk.tsx',
  ];

  for (const relPath of filesToAudit) {
    const content = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf-8');
    assert.ok(
      !content.includes('-0.035') && !content.includes('-0.045'),
      `Legacy negative-EV bypass tolerance found in ${relPath}`
    );
  }

  const slipBuilderSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/sportybet/slipBuilder.ts'), 'utf-8');
  assert.ok(
    slipBuilderSrc.includes('evaluateEligibility'),
    'slipBuilder.ts must delegate eligibility checks to evaluateEligibility'
  );

  const deskSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/sportybet/deskService.ts'), 'utf-8');
  assert.ok(
    deskSrc.includes('evaluateEligibility'),
    'deskService.ts must enforce evaluateEligibility before approval and booking code generation'
  );
  assert.ok(ACTIVE_POLICY_VERSION.startsWith('policy-v4'));
});
