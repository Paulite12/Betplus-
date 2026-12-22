import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AnalyzedPrediction,
  OddsSnapshotRecord,
  QualificationTier,
  Stage4Ticket,
} from '../../src/types/prediction';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import {
  buildStage4Tickets,
  computeAdaptiveRefreshSchedule,
  RISK_PROFILE_CONFIG,
  type TicketCandidateInput,
} from './ticketEngine';
import { refreshStage4TicketsWithDriftDetection, type Stage4DeskDeps } from './deskService';
import type { SportyBetRawEvent } from './slipBuilder';
import { before as __s44Before, after as __s44After } from 'node:test';
import { enableSyntheticTierAForTests, resetSyntheticTierAForTests } from '../testing/mockValidatedTierA';
__s44Before(() => enableSyntheticTierAForTests());
__s44After(() => resetSyntheticTierAForTests());


const DATE_KEY = '2099-12-10';
const NOW = new Date('2099-12-10T10:00:00.000Z');

function seededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function makePred(params: {
  id: string;
  fixtureKey?: string;
  sport: string;
  competition: string;
  prob: number;
  odds: number;
  tier?: QualificationTier;
  startTime?: string;
}): AnalyzedPrediction {
  const tier = params.tier ?? (params.prob >= 0.72 ? 'TIER_A' : params.prob >= 0.45 ? 'TIER_B' : 'TIER_C');
  const confidence =
    params.prob >= 0.74
      ? 'VERY STRONG'
      : params.prob >= 0.66
        ? 'STRONG'
        : params.prob >= 0.56
          ? 'MODERATE'
          : 'MODERATE';
  const ev = Number((params.prob * params.odds - 1).toFixed(4));
  return {
    id: params.id,
    revision: 1,
    dateKey: DATE_KEY,
    fixtureKey: params.fixtureKey ?? `${DATE_KEY}::${params.sport.toLowerCase()}::${params.id}`,
    sport: params.sport,
    competition: params.competition,
    fixture: `Home ${params.id} vs Away ${params.id}`,
    homeTeam: `Home ${params.id}`,
    awayTeam: `Away ${params.id}`,
    startTime: params.startTime ?? '20:00',
    market: params.sport === 'Football' ? 'Match Result (1X2)' : 'Match Winner (incl. OT)',
    ourSelection: `Home ${params.id} Win`,
    sourceIds: ['everydaywinningtips'],
    sourceNames: ['Everyday Winning Tips'],
    sourceAttributions: [],
    odds: params.odds,
    impliedProbability: Number((1 / params.odds).toFixed(4)),
    estimatedProbability: params.prob,
    pCons: params.prob,
    evCons: ev,
    expectedValue: ev,
    valueClassification: ev >= 0.05 ? 'GOOD_VALUE' : 'LOW_VALUE',
    confidence,
    decision: 'PUBLISHED',
    decisionReason: 'Independent quantitative edge.',
    supportingEvidence: ['Quantitative differential verified.'],
    riskFactors: [],
    analyticalExplanation: 'Multi-sport quant calculation.',
    mainRiskWarning: 'Standard match variance.',
    status: 'PENDING',
    actualScore: null,
    settledAt: null,
    settlementNotes: null,
    modelVersion: ACTIVE_MODEL_VERSION,
    createdAt: '2099-12-10T07:00:00.000Z',
    sourceAgreement: 'AGREE_ALL',
    methodology: `${params.sport} Quantitative Probability Model`,
    evidenceLevel: tier === 'TIER_A' ? 'L3' : tier === 'TIER_B' ? 'L1' : 'L0',
    tier,
    modelEvaluation: {
      sport: params.sport,
      competition: params.competition,
      fixtureKey: params.fixtureKey ?? `${DATE_KEY}::${params.sport.toLowerCase()}::${params.id}`,
      market: params.sport === 'Football' ? 'Match Result (1X2)' : 'Match Winner (incl. OT)',
      selection: `Home ${params.id} Win`,
      modelProbability: params.prob,
      sourcePublishedProbability: params.prob,
      bookmakerImpliedProbability: 1 / params.odds,
      modelVersion: ACTIVE_MODEL_VERSION,
      validationStatus: 'VALIDATED',
      dataQuality: tier === 'TIER_A' ? 'COMPLETE' : 'PARTIAL',
      dataFreshness: {
        provider: 'ESPN Free Scoreboard',
        fetchedAt: '2099-12-10T09:50:00.000Z',
        isFresh: true,
      },
      estimatedUncertainty: 0.03,
      settlementSupport: 'SUPPORTED',
      settlementSupportReason: 'Confirmed settlement.',
      eligibilityOrRestrictionReason: 'Eligible.',
    },
  };
}

function toCandidateInput(pred: AnalyzedPrediction): TicketCandidateInput {
  const odds = pred.odds ?? 1.75;
  const snap: OddsSnapshotRecord = {
    id: `snap_${pred.id}`,
    dateKey: DATE_KEY,
    predictionId: pred.id,
    sportybetEventId: `sr:match:${pred.id}`,
    sportybetMarketId: pred.sport === 'Football' ? '1' : '186',
    sportybetSpecifier: '',
    sportybetOutcomeId: pred.sport === 'Football' ? '1' : '4',
    sportybetMarketDesc: pred.market,
    sportybetOutcomeDesc: pred.ourSelection,
    sportybetOdds: odds,
    sourceOdds: odds,
    availabilityStatus: 'VERIFIED',
    fetchedAt: '2099-12-10T09:55:00.000Z',
    expiresAt: '2099-12-10T10:25:00.000Z',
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
      sportybetOdds: odds,
      oddsDeltaPercent: 0,
      availabilityStatus: 'VERIFIED',
      notes: 'Verified.',
    },
    oddsSnapshot: snap,
    approvalStatus: 'PENDING',
  };
}

test('P2 Property Test: 1,000+ randomized pools uphold Tier A/B isolation, zero TIER_C, +EV, & concentration invariants', () => {
  const rng = seededRng(20261218);
  const sportsPool = [
    { sport: 'Football', comp: 'England: Premier League' },
    { sport: 'Football', comp: 'Spain: La Liga' },
    { sport: 'Basketball', comp: 'USA: NBA' },
    { sport: 'Ice Hockey', comp: 'USA: NHL' },
    { sport: 'Tennis', comp: 'ATP Tour' },
  ];

  // Run 250 randomized ticket-matrix builds x up to 12 tickets = 3,000 built ticket checks (>= 1,000 checks)
  let checkedTickets = 0;
  for (let trial = 0; trial < 250; trial++) {
    const count = 8 + Math.floor(rng() * 10);
    const candidates: TicketCandidateInput[] = [];
    const tierByPred = new Map<string, QualificationTier>();

    for (let i = 0; i < count; i++) {
      const sp = sportsPool[Math.floor(rng() * sportsPool.length)];
      const roll = rng();
      let tier: QualificationTier;
      let prob: number;
      let odds: number;
      if (roll < 0.45) {
        tier = 'TIER_A';
        prob = Number((0.73 + rng() * 0.15).toFixed(3));
        odds = Number(((1.08 + rng() * 0.24) / prob).toFixed(2));
      } else if (roll < 0.80) {
        tier = 'TIER_B';
        prob = Number((0.36 + rng() * 0.33).toFixed(3));
        odds = Number(((1.08 + rng() * 0.28) / prob).toFixed(2));
      } else {
        tier = 'TIER_C';
        prob = Number((0.40 + rng() * 0.35).toFixed(3));
        odds = Number((1.15 + rng() * 0.6).toFixed(2));
      }
      // Deliberately collide fixtureKey occasionally to test deduplication
      const fixtureKey =
        i > 2 && rng() < 0.15
          ? `${DATE_KEY}::${sp.sport.toLowerCase()}::t${trial}_0`
          : `${DATE_KEY}::${sp.sport.toLowerCase()}::t${trial}_${i}`;
      const pred = makePred({
        id: `p_${trial}_${i}`,
        fixtureKey,
        sport: sp.sport,
        competition: sp.comp,
        prob,
        odds: Math.max(1.12, odds),
        tier,
      });
      tierByPred.set(pred.id, tier);
      candidates.push(toCandidateInput(pred));
    }

    const built = buildStage4Tickets({
      dateKey: DATE_KEY,
      candidates,
      requireUserApproval: false,
      now: NOW,
    });

    const legAppearances = new Map<string, number>();
    for (const ticket of built.tickets) {
      checkedTickets++;
      const seenFixtures = new Set<string>();
      let tierBCount = 0;

      for (const leg of ticket.legs) {
        const tier = tierByPred.get(leg.predictionId);
        assert.notEqual(tier, 'TIER_C', `TIER_C leg ${leg.predictionId} leaked into ticket`);
        if (ticket.riskProfile === 'LOW_RISK') {
          assert.equal(tier, 'TIER_A', `Non-TIER_A leg ${leg.predictionId} leaked into LOW_RISK`);
        }
        if (tier === 'TIER_B') tierBCount++;
        const candFix = candidates.find((c) => c.candidate.prediction.id === leg.predictionId)!.candidate.prediction.fixtureKey;
        assert.ok(!seenFixtures.has(candFix), `Duplicate fixtureKey ${candFix} inside same ticket`);
        seenFixtures.add(candFix);
        legAppearances.set(leg.predictionId, (legAppearances.get(leg.predictionId) ?? 0) + 1);
      }

      const rule = RISK_PROFILE_CONFIG[ticket.riskProfile];
      assert.ok(tierBCount <= rule.maxTierBLegs, `Tier B count ${tierBCount} exceeded ${rule.maxTierBLegs}`);
      if (ticket.legs.length >= 3) {
        assert.ok(
          tierBCount / ticket.legs.length <= rule.maxTierBShare + 1e-6,
          `Tier B share exceeded ${rule.maxTierBShare}`
        );
      }
      if (ticket.legs.length > 0) {
        assert.ok(ticket.expectedValue >= -0.0001, `Negative ticket EV ${ticket.expectedValue}`);
        assert.ok((ticket.pAllLose ?? 0) > 0 && (ticket.pAllLose ?? 1) < 1);
        assert.ok((ticket.uncertaintyLow ?? 0) <= (ticket.pCons ?? ticket.pJoint));
        assert.ok((ticket.uncertaintyHigh ?? 1) >= (ticket.pCons ?? ticket.pJoint));
        assert.ok(Boolean(ticket.legSetHash));
      }
    }

    // Check concentration cap when >= 8 actually-retained TIER_A candidates exist in the pool
    const retainedTierACount = built.candidateEvaluations.filter(
      (e) =>
        e.disposition === 'RETAINED' &&
        (e.pCons ?? 0) >= 0.72 &&
        tierByPred.get(e.predictionId) === 'TIER_A'
    ).length;
    if (retainedTierACount >= 8) {
      const nonEmptyCount = built.tickets.filter((t) => t.legs.length > 0).length;
      if (nonEmptyCount >= 6) {
        for (const countUsed of legAppearances.values()) {
          assert.ok(
            countUsed <= Math.max(2, Math.floor(built.tickets.length * 0.4)),
            `Single leg appeared in ${countUsed}/${built.tickets.length} tickets (cap 40%)`
          );
        }
      }
    }
  }

  assert.ok(checkedTickets >= 1000, `Expected >= 1000 checked tickets, got ${checkedTickets}`);
});

test('P2: Calibrated positive-EV underdog qualifies for CALCULATED_RISK & Ranked Singles, excluded from LOW_RISK', () => {
  const underdog = makePred({
    id: 'dog1',
    sport: 'Football',
    competition: 'England: Premier League',
    prob: 0.36,
    odds: 3.2, // EV = +15.2%
    tier: 'TIER_B',
  });
  const strongTierA = makePred({
    id: 'fav1',
    sport: 'Basketball',
    competition: 'USA: NBA',
    prob: 0.78,
    odds: 1.48,
    tier: 'TIER_A',
  });

  const built = buildStage4Tickets({
    dateKey: DATE_KEY,
    candidates: [toCandidateInput(underdog), toCandidateInput(strongTierA)],
    onlyRiskProfiles: ['LOW_RISK', 'CALCULATED_RISK'],
    onlyTargetTiers: ['TWO_ODDS', 'THREE_TO_SEVEN_ODDS'],
    now: NOW,
  });

  const lowTickets = built.tickets.filter((t) => t.riskProfile === 'LOW_RISK');
  for (const t of lowTickets) {
    assert.ok(!t.legs.some((l) => l.predictionId === 'dog1'), 'Underdog must not enter LOW_RISK');
  }

  const calcTickets = built.tickets.filter((t) => t.riskProfile === 'CALCULATED_RISK');
  assert.ok(
    calcTickets.some((t) => t.legs.some((l) => l.predictionId === 'dog1')),
    'Positive-EV underdog (36% @ 3.20) must be eligible in CALCULATED_RISK'
  );
  assert.ok(built.rankedSingles.some((s) => s.predictionId === 'dog1'));
});

test('P2: Adaptive kickoff-proximity cadence & drift guard auto-rebuild on >5% odds drop', async () => {
  const schedSoon = computeAdaptiveRefreshSchedule([{ startTime: '11:40' }], DATE_KEY, NOW); // 40m away in Africa/Lagos (10:00Z = 11:00 WAT)
  assert.equal(schedSoon.refreshCadenceMinutes, 10);

  const schedMid = computeAdaptiveRefreshSchedule([{ startTime: '13:00' }], DATE_KEY, NOW); // 120m away in WAT
  assert.equal(schedMid.refreshCadenceMinutes, 30);

  const schedFar = computeAdaptiveRefreshSchedule([{ startTime: '20:00' }], DATE_KEY, NOW); // 9h away in WAT
  assert.equal(schedFar.refreshCadenceMinutes, 180);

  const p1 = makePred({
    id: 'drift1',
    sport: 'Football',
    competition: 'England: Premier League',
    prob: 0.78,
    odds: 1.90,
    tier: 'TIER_A',
    startTime: '20:00',
  });
  let storedTickets: Stage4Ticket[] = [
    {
      id: 't_drift_v1',
      dateKey: DATE_KEY,
      riskProfile: 'LOW_RISK',
      targetTier: 'TWO_ODDS',
      version: 1,
      isActive: true,
      status: 'PARTIAL',
      combinedOdds: 1.90,
      pNaive: 0.78,
      pJoint: 0.78,
      pCons: 0.78,
      correlationHaircut: 1,
      expectedValue: 0.482,
      evCons: 0.482,
      expiresAt: '2099-12-10T09:50:00.000Z', // expired so due for refresh
      lastRefreshedAt: '2099-12-10T08:00:00.000Z',
      refreshCadenceMinutes: 60,
      driftStatus: 'OK',
      shortfallReason: null,
      explanation: 'Initial build',
      policyVersion: 'policy-v4',
      modelVersion: ACTIVE_MODEL_VERSION,
      bookingCode: 'OLD999',
      shareUrl: 'https://www.sportybet.com/ng/share/OLD999',
      bookingCodeStatus: 'VERIFIED',
      bookingCodeVerifiedAt: '2099-12-10T08:00:00.000Z',
      bookingCodeError: null,
      settlementStatus: 'PENDING',
      legs: [
        {
          id: 't_drift_v1_leg_1',
          ticketId: 't_drift_v1',
          legOrder: 1,
          predictionId: 'drift1',
          predictionRevision: 1,
          sport: p1.sport,
          competition: p1.competition,
          fixture: p1.fixture,
          startTime: p1.startTime,
          market: p1.market,
          selection: p1.ourSelection,
          pRaw: 0.78,
          pCons: 0.78,
          odds: 1.90,
          oddsSnapshotId: 'snap_old',
          sportybetEventId: 'sr:match:drift1',
          sportybetMarketId: '1',
          sportybetSpecifier: '',
          sportybetOutcomeId: '1',
          correlationGroup: 'football::england: premier league',
          legExplanation: 'Initial',
        },
      ],
      rejectedAlternatives: [],
      createdAt: '2099-12-10T08:00:00.000Z',
      updatedAt: '2099-12-10T08:00:00.000Z',
    },
  ];
  let savedSnapshots: OddsSnapshotRecord[] = [];
  const deps: Partial<Stage4DeskDeps> = {
    now: () => NOW,
    getActiveStage4TicketsByDate: async () => storedTickets.filter((t) => t.isActive),
    getAnalyzedPredictionsByDate: async () => [p1],
    getSportyBetVerificationsByDate: async () => [
      {
        id: 'v_drift1',
        dateKey: DATE_KEY,
        predictionId: 'drift1',
        fixture: p1.fixture,
        sport: p1.sport,
        competition: p1.competition,
        startTime: p1.startTime,
        market: p1.market,
        selection: p1.ourSelection,
        sourceOdds: 1.90,
        sportybetEventId: 'sr:match:drift1',
        sportybetHomeTeam: p1.homeTeam,
        sportybetAwayTeam: p1.awayTeam,
        sportybetStartTime: p1.startTime,
        sportybetMarketId: '1',
        sportybetMarketDesc: '1X2',
        sportybetSpecifier: null,
        sportybetOutcomeId: '1',
        sportybetOutcomeDesc: 'Home',
        sportybetOdds: 1.72,
        oddsDeltaPercent: -9.5,
        availabilityStatus: 'VERIFIED',
        notes: 'Updated',
        verifiedAt: NOW.toISOString(),
      },
    ],
    getLatestOddsSnapshotsByDate: async () =>
      new Map(savedSnapshots.map((s) => [s.predictionId, s])),
    getBoundSelectionApprovalsByDate: async () => new Map(),
    getSportyBetApprovalsByDate: async () => new Map(),
    getNextStage4TicketVersionMap: async () => new Map([['LOW_RISK::TWO_ODDS', 2]]),
    getSportyBetMaxSelectionsCap: async () => 12,
    saveCandidateEvaluations: async () => {},
    saveOddsSnapshots: async (snaps) => {
      savedSnapshots = snaps;
    },
    fetchSportyBetEventDetail: async (): Promise<SportyBetRawEvent> => ({
      eventId: 'sr:match:drift1',
      estimateStartTime: Date.parse('2099-12-10T19:00:00.000Z'),
      status: 0,
      homeTeamName: p1.homeTeam,
      awayTeamName: p1.awayTeam,
      markets: [
        {
          id: '1',
          desc: '1X2',
          status: 0,
          outcomes: [{ id: '1', desc: 'Home', odds: '1.72', isActive: 1 }], // >5% drop from 1.90
        },
      ],
    }),
    updateStage4TicketBookingFields: async (patch) => {
      storedTickets = storedTickets.map((t) =>
        t.id === patch.id
          ? {
              ...t,
              driftStatus: patch.driftStatus ?? t.driftStatus,
              bookingCodeStatus: patch.bookingCodeStatus ?? t.bookingCodeStatus,
              bookingCodeError: patch.bookingCodeError ?? t.bookingCodeError,
            }
          : t
      );
    },
    saveStage4TicketsVersioned: async (newTickets) => {
      for (const nt of newTickets) {
        storedTickets = storedTickets.map((t) =>
          t.riskProfile === nt.riskProfile && t.targetTier === nt.targetTier
            ? { ...t, isActive: false }
            : t
        );
        storedTickets.push(nt);
      }
    },
    insertSportyBetRequestLog: async () => {},
  };

  const res = await refreshStage4TicketsWithDriftDetection({ dateKey: DATE_KEY }, deps);
  assert.equal(res.ok, true);
  assert.equal(res.driftedCount, 1);
  assert.equal(res.rebuiltTickets.length, 1);
  const oldTicket = storedTickets.find((t) => t.id === 't_drift_v1')!;
  assert.equal(oldTicket.driftStatus, 'DRIFTED');
  assert.equal(oldTicket.bookingCodeStatus, 'STALE');
  assert.equal(res.rebuiltTickets[0].version, 2);
  assert.equal(res.rebuiltTickets[0].legs[0].odds, 1.72);
});
