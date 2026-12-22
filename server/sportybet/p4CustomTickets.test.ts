import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  AnalyzedPrediction,
  OddsSnapshotRecord,
  Stage4Ticket,
} from '../../src/types/prediction';
import { ACTIVE_MODEL_VERSION } from '../db';
import { ACTIVE_POLICY_VERSION } from '../engine/eligibilityService';
import { resetMemorySafetyStateForTests } from '../safety/controlPlane';
import {
  createCustomTicketFromParent,
  getCustomTicketWithSuggestions,
  hashSessionToken,
  issueSignedAnonSessionToken,
  mutateCustomTicket,
  resetCustomTicketsMemoryForTests,
  verifySignedAnonSessionToken,
} from './customTickets';
import { computeLegSetHash } from './ticketEngine';
import { before as __s44Before, after as __s44After } from 'node:test';
import { enableSyntheticTierAForTests, resetSyntheticTierAForTests } from '../testing/mockValidatedTierA';
__s44Before(() => enableSyntheticTierAForTests());
__s44After(() => resetSyntheticTierAForTests());


function makePred(
  id: string,
  home: string,
  away: string,
  odds: number,
  prob: number,
  tier: 'TIER_A' | 'TIER_B' = 'TIER_A'
): AnalyzedPrediction {
  return {
    id,
    dateKey: '2099-12-18',
    fixtureKey: `2099-12-18::football::${home.toLowerCase()}::${away.toLowerCase()}`,
    sport: 'Football',
    competition: 'England: Premier League',
    fixture: `${home} vs ${away}`,
    homeTeam: home,
    awayTeam: away,
    startTime: '20:00',
    market: 'Match Winner',
    ourSelection: `${home} Win (1)`,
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
        odds,
        sourceConfidence: 'Strong',
        sourceWinProb: null,
      },
    ],
    odds,
    impliedProbability: Number((1 / odds).toFixed(4)),
    estimatedProbability: prob,
    expectedValue: Number((prob * odds - 1).toFixed(4)),
    valueClassification: 'HIGH_PROBABILITY',
    confidence: tier === 'TIER_A' ? 'VERY STRONG' : 'STRONG',
    decision: 'PUBLISHED',
    decisionReason: 'Qualified',
    supportingEvidence: ['Strong xG differential'],
    riskFactors: [],
    analyticalExplanation: 'Poisson model edge.',
    mainRiskWarning: 'Standard match variance.',
    status: 'PENDING',
    actualScore: null,
    settledAt: null,
    settlementNotes: null,
    modelVersion: ACTIVE_MODEL_VERSION,
    createdAt: '2099-12-18T06:00:00.000Z',
    sourceAgreement: 'AGREE_ALL',
    methodology: 'Quant-v3 Poisson matrix.',
    evidenceLevel: tier === 'TIER_A' ? 'L2' : 'L1',
    tier,
    pCons: prob - 0.04,
    evCons: Number(((prob - 0.04) * odds - 1).toFixed(4)),
  };
}

function makeSnapshot(pred: AnalyzedPrediction): OddsSnapshotRecord {
  return {
    id: `snap_${pred.id}`,
    dateKey: pred.dateKey,
    predictionId: pred.id,
    sportybetEventId: `sb_${pred.id}`,
    sportybetMarketId: '1',
    sportybetSpecifier: '',
    sportybetOutcomeId: '1',
    sportybetMarketDesc: '1X2',
    sportybetOutcomeDesc: 'Home',
    sportybetOdds: pred.odds ?? 1.6,
    sourceOdds: pred.odds ?? 1.6,
    availabilityStatus: 'VERIFIED',
    fetchedAt: '2099-12-18T10:00:00.000Z',
    expiresAt: '2099-12-18T14:00:00.000Z',
  };
}

function makeParentTicket(preds: AnalyzedPrediction[]): Stage4Ticket {
  const legs = preds.map((p, idx) => ({
    id: `pt_l${idx + 1}`,
    ticketId: 'parent_1',
    legOrder: idx + 1,
    predictionId: p.id,
    predictionRevision: 1,
    sport: p.sport,
    competition: p.competition,
    fixture: p.fixture,
    startTime: p.startTime,
    market: p.market,
    selection: p.ourSelection,
    pRaw: p.estimatedProbability,
    pCons: p.pCons ?? p.estimatedProbability,
    odds: p.odds ?? 1.5,
    oddsSnapshotId: `snap_${p.id}`,
    sportybetEventId: `sb_${p.id}`,
    sportybetMarketId: '1',
    sportybetSpecifier: '',
    sportybetOutcomeId: '1',
    correlationGroup: `${p.sport.toLowerCase()}:${p.competition.toLowerCase()}`,
    legExplanation: 'Qualified',
  }));

  return {
    id: 'parent_1',
    dateKey: '2099-12-18',
    riskProfile: 'LOW_RISK',
    targetTier: 'TWO_ODDS',
    version: 1,
    isActive: true,
    status: 'READY',
    combinedOdds: Number(legs.reduce((a, b) => a * b.odds, 1).toFixed(2)),
    pNaive: 0.65,
    pJoint: 0.65,
    pCons: 0.6,
    pAllLose: 0.04,
    uncertaintyLow: 0.55,
    uncertaintyHigh: 0.65,
    correlationHaircut: 1,
    expectedValue: 0.25,
    evCons: 0.2,
    evidenceQuality: 'L2_L3_VERIFIED',
    expiresAt: '2099-12-18T19:00:00.000Z',
    lastRefreshedAt: '2099-12-18T10:00:00.000Z',
    refreshCadenceMinutes: 180,
    driftStatus: 'OK',
    legSetHash: computeLegSetHash(legs),
    shortfallReason: null,
    explanation: 'Parent ticket',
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
  };
}

test('P4: HMAC-SHA256 anonymous session tokens validate cleanly and reject tampered strings', () => {
  const token = issueSignedAnonSessionToken();
  const valid = verifySignedAnonSessionToken(token);
  assert.equal(valid.valid, true);
  assert.ok(valid.sessionId && valid.tokenHash);
  assert.equal(valid.tokenHash, hashSessionToken(token));

  // Tamper signature
  const tampered = `${token.slice(0, -4)}XXXX`;
  assert.equal(verifySignedAnonSessionToken(tampered).valid, false);
  assert.equal(verifySignedAnonSessionToken('invalid.token').valid, false);
});

test('P4: custom ticket cloning preserves parent immutability, handles remove/restore/swap, optimistic 409 conflict, single-pick fallback, and <300ms latency', async () => {
  resetMemorySafetyStateForTests();
  resetCustomTicketsMemoryForTests();

  const p1 = makePred('p1', 'Arsenal', 'Chelsea', 1.65, 0.82, 'TIER_A');
  const p2 = makePred('p2', 'Liverpool', 'Everton', 1.55, 0.84, 'TIER_A');
  const p3 = makePred('p3', 'Man City', 'Wolves', 1.48, 0.86, 'TIER_A');
  // Same fixture as p1 (forbidden swap!)
  const p1SameFixture = {
    ...makePred('p1_dup', 'Arsenal', 'Chelsea', 1.9, 0.82, 'TIER_A'),
    market: 'Over/Under Goals',
    ourSelection: 'Over 2.5 Goals',
  };
  // Tier B candidate (forbidden in LOW_RISK parent!)
  const pTierB = makePred('p4_tierb', 'Newcastle', 'Fulham', 1.78, 0.72, 'TIER_B');

  const parent = makeParentTicket([p1, p2]);
  const parentSnapshotLegs = JSON.stringify(parent.legs);
  const allPreds = [p1, p2, p3, p1SameFixture, pTierB];
  const snapMap = new Map(allPreds.map((p) => [p.id, makeSnapshot(p)]));

  const deps = {
    now: () => new Date('2099-12-18T11:00:00.000Z'),
    getStage4TicketById: async (id: string) => (id === parent.id ? parent : null),
    getActiveStage4TicketsByDate: async () => [parent],
    getAnalyzedPredictionsByDate: async () => allPreds,
    getLatestOddsSnapshotsByDate: async () => snapMap,
    getSportyBetVerificationsByDate: async () => [],
  };

  const token = issueSignedAnonSessionToken();
  const tokenHash = hashSessionToken(token);

  // Clone parent
  const t0 = performance.now();
  const created = await createCustomTicketFromParent({ tokenHash, parentTicketId: parent.id }, deps);
  assert.equal(created.ok, true);
  assert.equal(created.statusCode, 201);
  assert.equal(created.ticket?.legs.length, 2);
  assert.equal(created.ticket?.version, 1);

  const customId = created.ticket!.id;

  // Verify suggestions exclude same fixture (p1_dup) and TIER_B (p4_tierb), keeping p3!
  const fetched = await getCustomTicketWithSuggestions({ customTicketId: customId, tokenHash }, deps);
  assert.equal(fetched.ok, true);
  assert.deepEqual(
    fetched.replacements.map((r) => r.predictionId),
    ['p3']
  );

  // Remove leg -> triggers SINGLE_FALLBACK & version=2
  const removedRes = await mutateCustomTicket(
    { customTicketId: customId, tokenHash, expectedVersion: 1, action: 'REMOVE_LEG', legId: 'pt_l2' },
    deps
  );
  assert.equal(removedRes.ok, true);
  assert.equal(removedRes.ticket?.version, 2);
  assert.equal(removedRes.ticket?.status, 'SINGLE_FALLBACK');
  assert.equal(removedRes.ticket?.legs.length, 1);
  assert.equal(removedRes.ticket?.metrics.riskLabel, 'SINGLE_PICK');

  // Cannot remove the last remaining leg
  const emptyTry = await mutateCustomTicket(
    { customTicketId: customId, tokenHash, expectedVersion: 2, action: 'REMOVE_LEG', legId: 'pt_l1' },
    deps
  );
  assert.equal(emptyTry.ok, false);
  assert.equal(emptyTry.statusCode, 400);

  // Optimistic concurrency conflict with stale version=1 -> 409 Conflict
  const conflictRes = await mutateCustomTicket(
    { customTicketId: customId, tokenHash, expectedVersion: 1, action: 'RESTORE_LEG', legId: 'pt_l2' },
    deps
  );
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.statusCode, 409);

  // Restore leg cleanly at version=2 -> version=3, status='ACTIVE'
  const restoreRes = await mutateCustomTicket(
    { customTicketId: customId, tokenHash, expectedVersion: 2, action: 'RESTORE_LEG', legId: 'pt_l2' },
    deps
  );
  assert.equal(restoreRes.ok, true);
  assert.equal(restoreRes.ticket?.version, 3);
  assert.equal(restoreRes.ticket?.status, 'ACTIVE');
  assert.equal(restoreRes.ticket?.legs.length, 2);

  // Swap pt_l2 with same-fixture p1_dup -> 400 Bad Request
  const badSameFixtureSwap = await mutateCustomTicket(
    {
      customTicketId: customId,
      tokenHash,
      expectedVersion: 3,
      action: 'SWAP_LEG',
      legId: 'pt_l2',
      replacementPredictionId: 'p1_dup',
    },
    deps
  );
  assert.equal(badSameFixtureSwap.ok, false);
  assert.equal(badSameFixtureSwap.statusCode, 400);

  // Swap pt_l2 with TIER_B p4_tierb inside LOW_RISK ticket -> 400 Bad Request
  const badTierBSwap = await mutateCustomTicket(
    {
      customTicketId: customId,
      tokenHash,
      expectedVersion: 3,
      action: 'SWAP_LEG',
      legId: 'pt_l2',
      replacementPredictionId: 'p4_tierb',
    },
    deps
  );
  assert.equal(badTierBSwap.ok, false);
  assert.equal(badTierBSwap.statusCode, 400);

  // Swap pt_l2 with valid p3 -> succeeds at version=4
  const goodSwap = await mutateCustomTicket(
    {
      customTicketId: customId,
      tokenHash,
      expectedVersion: 3,
      action: 'SWAP_LEG',
      legId: 'pt_l2',
      replacementPredictionId: 'p3',
    },
    deps
  );
  const elapsedMs = performance.now() - t0;
  assert.equal(goodSwap.ok, true);
  assert.equal(goodSwap.ticket?.version, 4);
  assert.equal(goodSwap.ticket?.legs.some((l) => l.predictionId === 'p3'), true);
  assert.ok(elapsedMs < 300, `Expected custom ticket create+mutate cycle < 300ms, got ${elapsedMs.toFixed(1)}ms`);

  // Parent Stage 4 ticket MUST remain completely unmodified
  assert.equal(JSON.stringify(parent.legs), parentSnapshotLegs);

  // Other anonymous session cannot read/modify this custom ticket
  const otherTokenHash = hashSessionToken(issueSignedAnonSessionToken());
  const otherGet = await getCustomTicketWithSuggestions({ customTicketId: customId, tokenHash: otherTokenHash }, deps);
  assert.equal(otherGet.ok, false);
  assert.equal(otherGet.statusCode, 404);
});

test('P4: enforces <=10 active custom tickets per session and expires tickets past expiresAt', async () => {
  resetMemorySafetyStateForTests();
  resetCustomTicketsMemoryForTests();

  const p1 = makePred('p1', 'Arsenal', 'Chelsea', 1.65, 0.82, 'TIER_A');
  const p2 = makePred('p2', 'Liverpool', 'Everton', 1.55, 0.84, 'TIER_A');
  const parent = makeParentTicket([p1, p2]);
  const allPreds = [p1, p2];
  const snapMap = new Map(allPreds.map((p) => [p.id, makeSnapshot(p)]));
  const tokenHash = hashSessionToken(issueSignedAnonSessionToken());

  let currentTime = new Date('2099-12-18T11:00:00.000Z');
  const deps = {
    now: () => currentTime,
    getStage4TicketById: async () => parent,
    getAnalyzedPredictionsByDate: async () => allPreds,
    getLatestOddsSnapshotsByDate: async () => snapMap,
    getSportyBetVerificationsByDate: async () => [],
  };

  let lastId = '';
  for (let i = 0; i < 10; i++) {
    const r = await createCustomTicketFromParent({ tokenHash, parentTicketId: parent.id }, deps);
    assert.equal(r.ok, true);
    lastId = r.ticket!.id;
  }
  const eleventh = await createCustomTicketFromParent({ tokenHash, parentTicketId: parent.id }, deps);
  assert.equal(eleventh.ok, false);
  assert.equal(eleventh.statusCode, 429);

  // Advance clock past expiresAt -> mutation transitions status to EXPIRED (410 Gone)
  currentTime = new Date('2099-12-18T20:00:00.000Z');
  const expiredRes = await mutateCustomTicket(
    { customTicketId: lastId, tokenHash, expectedVersion: 1, action: 'REMOVE_LEG', legId: 'pt_l2' },
    deps
  );
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.statusCode, 410);
  assert.equal(expiredRes.ticket?.status, 'EXPIRED');
});
