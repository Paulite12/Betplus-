import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnalyzedPrediction, BookingCodeStatus, Stage4Ticket } from '../../src/types/prediction';
import {
  SPORTYBET_EVENT_DETAIL_FIXTURE,
  SPORTYBET_SHARE_CREATE_FIXTURE,
  SPORTYBET_SHARE_VERIFY_FIXTURE,
  SPORTYBET_UPCOMING_FIXTURE,
  validateEventDetailPayloadSchema,
  validateSharePayloadSchema,
  validateUpcomingPayloadSchema,
} from '../data/sportybetContractFixtures';
import { ACTIVE_MODEL_VERSION } from '../db';
import { ACTIVE_POLICY_VERSION } from '../engine/eligibilityService';
import {
  getCircuitBreaker,
  resetMemorySafetyStateForTests,
} from '../safety/controlPlane';
import {
  probeSportyBetCapability,
  resetMemoryCapabilityProbeForTests,
} from './capabilityProbe';
import {
  autoMintBookingCodesForStage4Tickets,
  canTransitionBookingCodeStatus,
  transitionBookingCodeStatus,
} from './deskService';
import {
  evaluateShareResponseForBookingCode,
  fetchSportyBetJson,
  resetSportyBetClientStateForTests,
} from './sportybetClient';
import { computeLegSetHash } from './ticketEngine';
import { before as __s44Before, after as __s44After } from 'node:test';
import { enableSyntheticTierAForTests, resetSyntheticTierAForTests } from '../testing/mockValidatedTierA';
__s44Before(() => enableSyntheticTierAForTests());
__s44After(() => resetSyntheticTierAForTests());


function makeValidPred(id: string): AnalyzedPrediction {
  return {
    id,
    dateKey: '2099-12-18',
    fixtureKey: `2099-12-18::football::home${id}::away${id}`,
    sport: 'Football',
    competition: 'England: Premier League',
    fixture: 'Arsenal vs Chelsea',
    homeTeam: 'Arsenal',
    awayTeam: 'Chelsea',
    startTime: '20:00',
    market: 'Match Winner',
    ourSelection: 'Arsenal Win (1)',
    sourceIds: ['everydaywinningtips', 'bet360prediction'],
    sourceNames: ['Everyday Winning Tips', 'Bet360Prediction'],
    sourceAttributions: [
      {
        sourceId: 'everydaywinningtips',
        sourceName: 'Everyday Winning Tips',
        sectionName: 'Football',
        sectionUrl: 'https://www.everydaywinningtips.com.ng',
        originalSelection: 'Home Win',
        originalMarket: '1X2',
        odds: 1.82,
        sourceConfidence: 'Strong',
        sourceWinProb: null,
      },
    ],
    odds: 1.82,
    impliedProbability: 0.55,
    estimatedProbability: 0.80,
    expectedValue: 0.45,
    valueClassification: 'HIGH_PROBABILITY',
    confidence: 'VERY STRONG',
    decision: 'PUBLISHED',
    decisionReason: 'Qualified',
    supportingEvidence: ['Form advantage'],
    riskFactors: [],
    analyticalExplanation: 'Independent Poisson edge on home side.',
    mainRiskWarning: 'Normal variance.',
    status: 'PENDING',
    actualScore: null,
    settledAt: null,
    settlementNotes: null,
    modelVersion: ACTIVE_MODEL_VERSION,
    createdAt: '2099-12-18T06:00:00.000Z',
    sourceAgreement: 'AGREE_ALL',
    methodology: 'Quant-v3 Poisson model.',
    evidenceLevel: 'L2',
    tier: 'TIER_A',
    pCons: 0.72,
    evCons: 0.31,
  };
}

function makeStage4Ticket(id: string, overrides: Partial<Stage4Ticket> = {}): Stage4Ticket {
  const legs = overrides.legs ?? [
    {
      id: `${id}_l1`,
      ticketId: id,
      legOrder: 1,
      predictionId: 'p1',
      predictionRevision: 1,
      sport: 'Football',
      competition: 'England: Premier League',
      fixture: 'Arsenal vs Chelsea',
      startTime: '20:00',
      market: 'Match Winner',
      selection: 'Arsenal Win (1)',
      pRaw: 0.80,
      pCons: 0.72,
      odds: 1.82,
      oddsSnapshotId: 'snap1',
      sportybetEventId: 'sr:match:990001',
      sportybetMarketId: '1',
      sportybetSpecifier: '',
      sportybetOutcomeId: '1',
      correlationGroup: 'football:premierleague',
      legExplanation: 'High probability',
    },
  ];
  return {
    id,
    dateKey: '2099-12-18',
    riskProfile: 'LOW_RISK',
    targetTier: 'TWO_ODDS',
    version: 1,
    isActive: true,
    status: 'READY',
    combinedOdds: 1.82,
    pNaive: 0.8,
    pJoint: 0.8,
    pCons: 0.72,
    pAllLose: 0.28,
    uncertaintyLow: 0.66,
    uncertaintyHigh: 0.78,
    correlationHaircut: 0,
    expectedValue: 0.45,
    evCons: 0.31,
    evidenceQuality: 'L2/L3 (Strong)',
    expiresAt: '2099-12-18T19:45:00.000Z',
    lastRefreshedAt: '2099-12-18T10:00:00.000Z',
    refreshCadenceMinutes: 180,
    driftStatus: 'OK',
    legSetHash: computeLegSetHash(legs),
    shortfallReason: null,
    explanation: 'Verified multi-sport low risk slip',
    policyVersion: ACTIVE_POLICY_VERSION,
    modelVersion: ACTIVE_MODEL_VERSION,
    bookingCode: null,
    shareUrl: null,
    bookingCodeStatus: 'NONE',
    bookingCodeVerifiedAt: null,
    bookingCodeError: null,
    settlementStatus: 'PENDING',
    approvalStatus: 'APPROVED',
    legs,
    rejectedAlternatives: [],
    createdAt: '2099-12-18T10:00:00.000Z',
    updatedAt: '2099-12-18T10:00:00.000Z',
    ...overrides,
  };
}

test('P3: Sanitised SportyBet contract fixtures pass schema validation and reject mutated payloads', () => {
  assert.equal(validateUpcomingPayloadSchema(SPORTYBET_UPCOMING_FIXTURE).valid, true);
  assert.equal(validateEventDetailPayloadSchema(SPORTYBET_EVENT_DETAIL_FIXTURE).valid, true);
  assert.equal(validateSharePayloadSchema(SPORTYBET_SHARE_CREATE_FIXTURE).valid, true);
  assert.equal(validateSharePayloadSchema(SPORTYBET_SHARE_VERIFY_FIXTURE).valid, true);

  assert.equal(validateUpcomingPayloadSchema({ bizCode: 10000, data: { tournaments: 'broken' } }).valid, false);
  assert.equal(validateEventDetailPayloadSchema({ bizCode: 10000, data: { eventId: '' } }).valid, false);
  assert.equal(validateSharePayloadSchema({ bizCode: 10000, data: { outcomes: 'bad' } }).valid, false);
});

test('P3: capability probe requires full share-code round trip for VERIFIED and fails closed on mismatch/403', async () => {
  resetMemorySafetyStateForTests();
  resetMemoryCapabilityProbeForTests();

  const okProbe = await probeSportyBetCapability({
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const s = String(url);
      if (s.includes('/orders/share/')) {
        return new Response(JSON.stringify(SPORTYBET_SHARE_VERIFY_FIXTURE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (s.includes('/orders/share') && init?.method === 'POST') {
        return new Response(JSON.stringify(SPORTYBET_SHARE_CREATE_FIXTURE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const body = s.includes('/factsCenter/event')
        ? SPORTYBET_EVENT_DETAIL_FIXTURE
        : SPORTYBET_UPCOMING_FIXTURE;
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch,
  });

  assert.equal(okProbe.status, 'VERIFIED');
  assert.equal(okProbe.schemaValid, true);
  assert.equal(okProbe.httpStatus, 200);
  assert.equal(okProbe.fixtureSnapshot.roundTripCreateOk, true);
  assert.equal(okProbe.fixtureSnapshot.roundTripRetrieveOk, true);
  assert.equal(okProbe.fixtureSnapshot.roundTripMatchOk, true);
  assert.match(okProbe.unofficialNotice, /Unofficial SportyBet/i);

  // If POST /orders/share fails, probe MUST NOT report VERIFIED
  const createFailProbe = await probeSportyBetCapability({
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const s = String(url);
      if (s.includes('/orders/share') && init?.method === 'POST') {
        return new Response(JSON.stringify({ bizCode: 19999, message: 'Unavailable' }), { status: 200 });
      }
      const body = s.includes('/factsCenter/event')
        ? SPORTYBET_EVENT_DETAIL_FIXTURE
        : SPORTYBET_UPCOMING_FIXTURE;
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch,
  });
  assert.equal(createFailProbe.status, 'FAILED');
  assert.equal(createFailProbe.fixtureSnapshot.roundTripCreateOk, false);

  // If GET /orders/share/{code} returns a mismatched selection, probe MUST fail
  const mismatchProbe = await probeSportyBetCapability({
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const s = String(url);
      if (s.includes('/orders/share/')) {
        return new Response(
          JSON.stringify({
            bizCode: 10000,
            data: {
              shareCode: 'BPX94K2',
              outcomes: [{ eventId: 'sr:match:WRONG', markets: [] }],
            },
          }),
          { status: 200 }
        );
      }
      if (s.includes('/orders/share') && init?.method === 'POST') {
        return new Response(JSON.stringify(SPORTYBET_SHARE_CREATE_FIXTURE), { status: 200 });
      }
      const body = s.includes('/factsCenter/event')
        ? SPORTYBET_EVENT_DETAIL_FIXTURE
        : SPORTYBET_UPCOMING_FIXTURE;
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch,
  });
  assert.equal(mismatchProbe.status, 'FAILED');
  assert.equal(mismatchProbe.fixtureSnapshot.roundTripMatchOk, false);

  const failProbe = await probeSportyBetCapability({
    fetchImpl: (async () =>
      new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403 })) as typeof fetch,
  });
  assert.equal(failProbe.status, 'FAILED');
  assert.equal(failProbe.httpStatus, 403);
  const breaker = await getCircuitBreaker('sportybet_api');
  assert.equal(breaker.state, 'OPEN');
});

test('P3: SportyBet client coalesces concurrent identical requests and recovers on 429 backoff retry', async () => {
  resetMemorySafetyStateForTests();
  resetSportyBetClientStateForTests();

  let fetchCalls = 0;
  const concurrentFetch = (async () => {
    fetchCalls++;
    await new Promise((r) => setTimeout(r, 25));
    return new Response(JSON.stringify(SPORTYBET_EVENT_DETAIL_FIXTURE), { status: 200 });
  }) as typeof fetch;

  const [a, b, c] = await Promise.all([
    fetchSportyBetJson('/factsCenter/event?eventId=sr:match:990001', {
      operation: 'DETAIL',
      fetchImpl: concurrentFetch,
    }),
    fetchSportyBetJson('/factsCenter/event?eventId=sr:match:990001', {
      operation: 'DETAIL',
      fetchImpl: concurrentFetch,
    }),
    fetchSportyBetJson('/factsCenter/event?eventId=sr:match:990001', {
      operation: 'DETAIL',
      fetchImpl: concurrentFetch,
    }),
  ]);

  assert.equal(fetchCalls, 1, 'Identical concurrent requests must coalesce to 1 upstream call');
  assert.equal(a.ok && b.ok && c.ok, true);

  // Backoff retry recovers cleanly after initial 429
  let attemptCount = 0;
  const retryFetch = (async () => {
    attemptCount++;
    if (attemptCount === 1) {
      return new Response(JSON.stringify({ message: 'Too Many Requests' }), { status: 429 });
    }
    return new Response(JSON.stringify(SPORTYBET_EVENT_DETAIL_FIXTURE), { status: 200 });
  }) as typeof fetch;

  const retried = await fetchSportyBetJson('/factsCenter/event?eventId=sr:match:retry', {
    operation: 'DETAIL',
    fetchImpl: retryFetch,
    maxRetries: 2,
  });
  assert.equal(retried.ok, true);
  assert.equal(attemptCount, 2);
});

test('P3: booking-code state machine validates allowed transitions and rejects invalid jumps', () => {
  assert.equal(canTransitionBookingCodeStatus('NONE', 'QUEUED'), true);
  assert.equal(canTransitionBookingCodeStatus('QUEUED', 'GENERATING'), true);
  assert.equal(canTransitionBookingCodeStatus('GENERATING', 'GENERATED'), true);
  assert.equal(canTransitionBookingCodeStatus('GENERATED', 'VERIFIED'), true);
  assert.equal(canTransitionBookingCodeStatus('VERIFIED', 'STALE'), true);
  assert.equal(canTransitionBookingCodeStatus('STALE', 'EXPIRED'), true);

  // Disallowed direct jump NONE -> VERIFIED without queue/generate or EXPIRED -> VERIFIED
  assert.equal(canTransitionBookingCodeStatus('NONE', 'VERIFIED'), false);
  assert.equal(canTransitionBookingCodeStatus('EXPIRED', 'VERIFIED'), false);
  assert.throws(() => transitionBookingCodeStatus('EXPIRED', 'VERIFIED'));
});

test('P3: auto-mint respects feature gate & probe verification, reuses by legSetHash, and marks expired/invalid codes', async () => {
  resetMemorySafetyStateForTests();
  resetMemoryCapabilityProbeForTests();

  const pred1 = makeValidPred('p1');
  const ticketA = makeStage4Ticket('tA', { bookingCodeStatus: 'NONE' });
  const ticketSameHash = makeStage4Ticket('tB', {
    riskProfile: 'MODERATE_RISK',
    bookingCodeStatus: 'NONE',
    legSetHash: ticketA.legSetHash,
  });
  const ticketExpired = makeStage4Ticket('tExp', {
    bookingCodeStatus: 'STALE',
    expiresAt: '2020-01-01T00:00:00.000Z',
    legs: [
      {
        ...ticketA.legs[0],
        id: 'tExp_l1',
        ticketId: 'tExp',
        startTime: '08:00',
      },
    ],
  });
  // Put ticketExpired's dateKey in past relative to test clock 2099-12-18T12:00Z
  const ticketsStore = new Map<string, Stage4Ticket>([
    [ticketA.id, ticketA],
    [ticketSameHash.id, ticketSameHash],
    [ticketExpired.id, { ...ticketExpired, dateKey: '2099-12-18' }],
  ]);

  const commonDeps = {
    now: () => new Date('2099-12-18T11:00:00.000Z'),
    getAnalyzedPredictionsByDate: async () => [pred1],
    getActiveStage4TicketsByDate: async () => Array.from(ticketsStore.values()),
    getStage4TicketById: async (id: string) => ticketsStore.get(id) ?? null,
    getBoundSelectionApprovalsByDate: async () => new Map(),
    updateStage4TicketBookingFields: async (patch: { id: string } & Partial<Stage4Ticket>) => {
      const prev = ticketsStore.get(patch.id);
      if (prev) {
        ticketsStore.set(patch.id, { ...prev, ...patch } as Stage4Ticket);
      }
    },
    fetchSportyBetEventDetail: async () => SPORTYBET_EVENT_DETAIL_FIXTURE.data!,
    saveOddsSnapshots: async () => {},
    insertSportyBetRequestLog: async () => {},
  };

  // 1) Blocked when auto_booking_codes_enabled is false
  const disabledRes = await autoMintBookingCodesForStage4Tickets(
    { dateKey: '2099-12-18' },
    {
      ...commonDeps,
      isAutomationAllowed: async () => ({
        allowed: false,
        reason: 'Feature flag auto_booking_codes_enabled is OFF',
        safeMode: true,
      }),
      getLatestCapabilityProbe: async () => ({
        id: 'p_ok',
        status: 'VERIFIED',
        endpoint: '/upcoming',
        httpStatus: 200,
        latencyMs: 50,
        schemaValid: true,
        fixtureSnapshot: {},
        errorMessage: null,
        checkedAt: '2099-12-18T10:00:00.000Z',
        unofficialNotice: 'Unofficial',
      }),
    }
  );
  assert.equal(disabledRes.ok, false);
  assert.match(disabledRes.message, /OFF|paused/i);

  // 2) Blocked when probe is UNVERIFIED
  const unverifiedProbeRes = await autoMintBookingCodesForStage4Tickets(
    { dateKey: '2099-12-18' },
    {
      ...commonDeps,
      isAutomationAllowed: async () => ({ allowed: true, safeMode: false }),
      getLatestCapabilityProbe: async () => ({
        id: 'p_unv',
        status: 'UNVERIFIED',
        endpoint: '/upcoming',
        httpStatus: null,
        latencyMs: 0,
        schemaValid: false,
        fixtureSnapshot: {},
        errorMessage: 'Not verified yet',
        checkedAt: '2099-12-18T10:00:00.000Z',
        unofficialNotice: 'Unofficial',
      }),
    }
  );
  assert.equal(unverifiedProbeRes.ok, false);
  assert.match(unverifiedProbeRes.message, /UNVERIFIED/i);

  // 3) Enabled + VERIFIED probe -> mints tA once, reuses hash for tB without double-minting, marks tExp EXPIRED
  let mintCalls = 0;
  const runOk = await autoMintBookingCodesForStage4Tickets(
    { dateKey: '2099-12-18' },
    {
      ...commonDeps,
      isAutomationAllowed: async () => ({ allowed: true, safeMode: false }),
      getLatestCapabilityProbe: async () => ({
        id: 'p_ok',
        status: 'VERIFIED',
        endpoint: '/upcoming',
        httpStatus: 200,
        latencyMs: 45,
        schemaValid: true,
        fixtureSnapshot: {},
        errorMessage: null,
        checkedAt: '2099-12-18T10:00:00.000Z',
        unofficialNotice: 'Unofficial',
      }),
      generateAndVerifySportyBetBookingCode: async () => {
        mintCalls++;
        return {
          ok: true,
          shareCode: 'BPX94K2',
          shareUrl: 'https://www.sportybet.com/ng/?shareCode=BPX94K2',
          status: 'VERIFIED',
          verifiedCombinedOdds: 1.82,
          updatedOddsByKey: new Map([['sr:match:990001::1::::1', 1.82]]),
          error: null,
        };
      },
      verifySportyBetBookingCode: async (code, selections) =>
        evaluateShareResponseForBookingCode({
          shareCode: code,
          expectedSelections: selections,
          data: SPORTYBET_SHARE_VERIFY_FIXTURE.data!,
        }),
    }
  );

  assert.equal(runOk.ok, true);
  assert.equal(mintCalls, 1, 'Duplicate legSetHash ticket tB must reuse tA booking code without extra mint');
  assert.equal(runOk.mintedCount, 1);
  assert.equal(runOk.reusedCount, 1);
  assert.equal(runOk.expiredCount, 1);
  assert.equal(ticketsStore.get('tA')?.bookingCode, 'BPX94K2');
  assert.equal(ticketsStore.get('tB')?.bookingCode, 'BPX94K2');
  assert.equal(ticketsStore.get('tB')?.bookingCodeStatus, 'VERIFIED');
  assert.equal(ticketsStore.get('tExp')?.bookingCodeStatus, 'EXPIRED' as BookingCodeStatus);
});
