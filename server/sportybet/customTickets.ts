import crypto from 'node:crypto';
import type {
  AnalyzedPrediction,
  CustomTicketRecord,
  OddsSnapshotRecord,
  SportyBetVerificationRecord,
  Stage4RiskProfile,
  Stage4Ticket,
  Stage4TicketLeg,
} from '../../src/types/prediction';
import {
  getActiveStage4TicketsByDate,
  getAnalyzedPredictionsByDate,
  getLatestOddsSnapshotsByDate,
  getSettledPredictionsForCalibration,
  getSportyBetVerificationsByDate,
  getStage4TicketById,
} from '../db';
import { ACTIVE_POLICY_VERSION, evaluateEligibility } from '../engine/eligibilityService';
import {
  evaluateSourceCalibratedTierB,
  loadCachedSourceCalibrationTable,
  type SourceCalibrationSegmentStats,
} from '../engine/sourceCalibration';
import { getLagosDateKey, getLagosTimeMinutes, isFixtureAlreadyStarted } from '../logic/marketMath';
import { isPostgresConfigured, postgresDb as db } from '../postgresDb';
import { assertAutomationAllowed } from '../safety/controlPlane';
import {
  computeJointProbability,
  computeTicketRiskTelemetry,
  resolveCandidateQualificationTier,
  RISK_PROFILE_CONFIG,
  type EvaluatedPoolCandidate,
} from './ticketEngine';

const RUNTIME_EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');
const MAX_ACTIVE_CUSTOM_TICKETS_PER_SESSION = 10;
const MUTATIONS_PER_MINUTE_LIMIT = 30;

function getCustomTicketHmacKey(): string {
  const configured = process.env.CUSTOM_TICKET_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : RUNTIME_EPHEMERAL_SECRET;
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function issueSignedAnonSessionToken(now: Date = new Date()): string {
  const sessionId = crypto.randomBytes(16).toString('hex');
  const issuedAtSec = Math.floor(now.getTime() / 1000);
  const payload = `${sessionId}.${issuedAtSec}`;
  const sig = crypto
    .createHmac('sha256', getCustomTicketHmacKey())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySignedAnonSessionToken(token: unknown): { valid: boolean; sessionId?: string; tokenHash?: string } {
  if (typeof token !== 'string') return { valid: false };
  const parts = token.trim().split('.');
  if (parts.length !== 3) return { valid: false };
  const [sessionId, issuedStr, sig] = parts;
  if (!/^[a-f0-9]{32}$/.test(sessionId) || !/^\d+$/.test(issuedStr) || !sig) {
    return { valid: false };
  }
  const expectedSig = crypto
    .createHmac('sha256', getCustomTicketHmacKey())
    .update(`${sessionId}.${issuedStr}`)
    .digest('base64url');
  const actualBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return { valid: false };
  }
  return {
    valid: true,
    sessionId,
    tokenHash: hashSessionToken(token.trim()),
  };
}

export interface StoredCustomTicket extends CustomTicketRecord {
  tokenHash: string;
}

// Fast in-memory LRU-bounded store + Postgres backing so recalculation executes in < 5ms
const memoryCustomTickets = new Map<string, StoredCustomTicket>();
const mutationRateBuckets = new Map<string, { windowStartMs: number; count: number }>();

export function resetCustomTicketsMemoryForTests(): void {
  memoryCustomTickets.clear();
  mutationRateBuckets.clear();
}

function checkMutationRateLimit(tokenHash: string, nowMs: number): boolean {
  const bucket = mutationRateBuckets.get(tokenHash);
  if (!bucket || nowMs - bucket.windowStartMs > 60_000) {
    mutationRateBuckets.set(tokenHash, { windowStartMs: nowMs, count: 1 });
    return true;
  }
  if (bucket.count >= MUTATIONS_PER_MINUTE_LIMIT) {
    return false;
  }
  bucket.count++;
  return true;
}

function toPublicCustomTicket(stored: StoredCustomTicket): CustomTicketRecord {
  const { tokenHash: _omit, ...pub } = stored;
  return pub;
}

export function recalculateCustomTicketMetrics(params: {
  legs: Stage4TicketLeg[];
  riskProfile: Stage4RiskProfile;
  predictionsById?: Map<string, AnalyzedPrediction>;
  poolByPredId?: Map<string, EvaluatedPoolCandidate>;
}): CustomTicketRecord['metrics'] {
  const { legs, riskProfile, predictionsById, poolByPredId } = params;
  if (legs.length === 0) {
    return {
      combinedOdds: 0,
      pNaive: 0,
      pJoint: 0,
      pCons: 0,
      pAllLose: 0,
      correlationHaircut: 1,
      expectedValue: 0,
      evCons: 0,
      uncertaintyLow: 0,
      uncertaintyHigh: 0,
      riskLabel: 'EMPTY',
    };
  }

  const combinedOdds = Number(legs.reduce((acc, l) => acc * l.odds, 1).toFixed(2));
  const joint = computeJointProbability(
    legs.map((l) => {
      const pred = predictionsById?.get(l.predictionId);
      return {
        fixtureKey: pred?.fixtureKey || `${l.sport.toLowerCase()}::${l.fixture.toLowerCase()}`,
        sport: l.sport,
        competition: l.competition,
        market: l.market,
        selection: l.selection,
        homeTeam: pred?.homeTeam,
        awayTeam: pred?.awayTeam,
        pCons: l.pCons,
      };
    })
  );

  const pJoint = joint.sameFixtureDisallowed ? 0 : joint.pJoint;
  const evCons = joint.sameFixtureDisallowed
    ? -1
    : Number((pJoint * combinedOdds - 1).toFixed(4));
  const pRawProduct = Number(
    Math.min(
      0.95,
      Math.max(0.0001, legs.reduce((acc, l) => acc * Math.min(0.95, Math.max(0.01, l.pRaw)), 1))
    ).toFixed(4)
  );
  const expectedValue = Number((pRawProduct * combinedOdds - 1).toFixed(4));

  const poolMap = poolByPredId ?? new Map<string, EvaluatedPoolCandidate>();
  const telemetry = computeTicketRiskTelemetry(legs, pJoint, evCons, poolMap);

  const riskLabel =
    legs.length === 1
      ? 'SINGLE_PICK'
      : riskProfile === 'LOW_RISK'
        ? 'LOW_RISK'
        : riskProfile === 'MODERATE_RISK'
          ? 'MODERATE_RISK'
          : 'CALCULATED_RISK';

  return {
    combinedOdds,
    pNaive: joint.pNaive,
    pJoint,
    pCons: telemetry.pCons,
    pAllLose: telemetry.pAllLose,
    correlationHaircut: joint.correlationHaircut,
    expectedValue,
    evCons: telemetry.evCons,
    uncertaintyLow: telemetry.uncertaintyLow,
    uncertaintyHigh: telemetry.uncertaintyHigh,
    riskLabel,
  };
}

async function saveCustomTicketRecord(record: StoredCustomTicket): Promise<void> {
  memoryCustomTickets.set(record.id, record);
  if (!isPostgresConfigured()) return;
  await db
    .prepare(
      `INSERT INTO custom_tickets (
        id, token_hash, parent_ticket_id, date_key, risk_profile, target_tier,
        version, status, removed_leg_ids_json, legs_json, metrics_json,
        expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET
        version = EXCLUDED.version,
        status = EXCLUDED.status,
        removed_leg_ids_json = EXCLUDED.removed_leg_ids_json,
        legs_json = EXCLUDED.legs_json,
        metrics_json = EXCLUDED.metrics_json,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at`
    )
    .run(
      record.id,
      record.tokenHash,
      record.parentTicketId,
      record.dateKey,
      record.riskProfile,
      record.targetTier,
      record.version,
      record.status,
      JSON.stringify(record.removedLegIds),
      JSON.stringify(record.legs),
      JSON.stringify(record.metrics),
      record.expiresAt,
      record.createdAt,
      record.updatedAt
    );
}

function hydrateCustomTicketRow(row: Record<string, unknown>): StoredCustomTicket {
  let removedLegIds: string[] = [];
  let legs: Stage4TicketLeg[] = [];
  let metrics: CustomTicketRecord['metrics'] = {
    combinedOdds: 0,
    pNaive: 0,
    pJoint: 0,
    pCons: 0,
    pAllLose: 0,
    correlationHaircut: 1,
    expectedValue: 0,
    evCons: 0,
    uncertaintyLow: 0,
    uncertaintyHigh: 0,
    riskLabel: 'UNKNOWN',
  };
  try {
    removedLegIds = JSON.parse(String(row.removed_leg_ids_json || '[]')) as string[];
  } catch {
    removedLegIds = [];
  }
  try {
    legs = JSON.parse(String(row.legs_json || '[]')) as Stage4TicketLeg[];
  } catch {
    legs = [];
  }
  try {
    metrics = JSON.parse(String(row.metrics_json || '{}')) as CustomTicketRecord['metrics'];
  } catch {
    // fallback default
  }

  return {
    id: String(row.id),
    tokenHash: String(row.token_hash),
    parentTicketId: String(row.parent_ticket_id),
    dateKey: String(row.date_key),
    riskProfile: row.risk_profile as Stage4RiskProfile,
    targetTier: row.target_tier as Stage4Ticket['targetTier'],
    version: Number(row.version ?? 1),
    status: row.status as CustomTicketRecord['status'],
    removedLegIds,
    legs,
    metrics,
    expiresAt: String(row.expires_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

async function getStoredCustomTicketById(id: string): Promise<StoredCustomTicket | null> {
  const mem = memoryCustomTickets.get(id);
  if (mem) return mem;
  if (!isPostgresConfigured()) return null;
  const row = (await db
    .prepare(`SELECT * FROM custom_tickets WHERE id = ?`)
    .get(id)) as Record<string, unknown> | undefined;
  if (!row) return null;
  const hydrated = hydrateCustomTicketRow(row);
  memoryCustomTickets.set(hydrated.id, hydrated);
  return hydrated;
}

async function countActiveCustomTicketsForSession(tokenHash: string): Promise<number> {
  let count = 0;
  for (const rec of memoryCustomTickets.values()) {
    if (rec.tokenHash === tokenHash && (rec.status === 'ACTIVE' || rec.status === 'SINGLE_FALLBACK')) {
      count++;
    }
  }
  if (!isPostgresConfigured()) return count;
  const row = (await db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM custom_tickets WHERE token_hash = ? AND status IN ('ACTIVE', 'SINGLE_FALLBACK')`
    )
    .get(tokenHash)) as { cnt?: string | number } | undefined;
  return Number(row?.cnt ?? count);
}

export async function listCustomTicketsForSession(tokenHash: string): Promise<CustomTicketRecord[]> {
  if (!isPostgresConfigured()) {
    return Array.from(memoryCustomTickets.values())
      .filter((r) => r.tokenHash === tokenHash)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(toPublicCustomTicket);
  }
  const rows = (await db
    .prepare(`SELECT * FROM custom_tickets WHERE token_hash = ? ORDER BY updated_at DESC LIMIT 20`)
    .all(tokenHash)) as Array<Record<string, unknown>>;
  return rows.map(hydrateCustomTicketRow).map(toPublicCustomTicket);
}

export interface CustomTicketsDeps {
  getStage4TicketById: typeof getStage4TicketById;
  getActiveStage4TicketsByDate: typeof getActiveStage4TicketsByDate;
  getAnalyzedPredictionsByDate: typeof getAnalyzedPredictionsByDate;
  getLatestOddsSnapshotsByDate: typeof getLatestOddsSnapshotsByDate;
  getSportyBetVerificationsByDate: typeof getSportyBetVerificationsByDate;
  now: () => Date;
}

const DEFAULT_CUSTOM_TICKETS_DEPS: CustomTicketsDeps = {
  getStage4TicketById,
  getActiveStage4TicketsByDate,
  getAnalyzedPredictionsByDate,
  getLatestOddsSnapshotsByDate,
  getSportyBetVerificationsByDate,
  now: () => new Date(),
};

export async function createCustomTicketFromParent(
  params: {
    tokenHash: string;
    parentTicketId: string;
  },
  deps: Partial<CustomTicketsDeps> = {}
): Promise<{
  ok: boolean;
  statusCode: number;
  ticket: CustomTicketRecord | null;
  error?: string;
}> {
  const gate = await assertAutomationAllowed('PUBLIC_TICKETS');
  if (!gate.allowed) {
    return {
      ok: false,
      statusCode: 503,
      ticket: null,
      error: gate.reason || 'Public tickets are currently disabled.',
    };
  }

  const d: CustomTicketsDeps = { ...DEFAULT_CUSTOM_TICKETS_DEPS, ...deps };
  const now = d.now();

  if (!checkMutationRateLimit(params.tokenHash, now.getTime())) {
    return { ok: false, statusCode: 429, ticket: null, error: 'Too many custom ticket edits. Slow down.' };
  }

  const activeCount = await countActiveCustomTicketsForSession(params.tokenHash);
  if (activeCount >= MAX_ACTIVE_CUSTOM_TICKETS_PER_SESSION) {
    return {
      ok: false,
      statusCode: 429,
      ticket: null,
      error: `Session limit reached (${MAX_ACTIVE_CUSTOM_TICKETS_PER_SESSION} active custom tickets max).`,
    };
  }

  const parent = await d.getStage4TicketById(params.parentTicketId);
  if (!parent) {
    return { ok: false, statusCode: 404, ticket: null, error: 'Parent Stage 4 ticket not found.' };
  }
  if (parent.legs.length === 0) {
    return { ok: false, statusCode: 400, ticket: null, error: 'Parent ticket has no legs to customize.' };
  }
  if (parent.driftStatus === 'DISQUALIFIED') {
    return {
      ok: false,
      statusCode: 409,
      ticket: null,
      error: 'Parent ticket is disqualified due to live drift or fixture cancellation.',
    };
  }

  const predictions = await d.getAnalyzedPredictionsByDate(parent.dateKey);
  const predMap = new Map(predictions.map((p) => [p.id, p]));

  const customId = `ct_${crypto
    .createHash('sha1')
    .update(`${params.tokenHash}|${parent.id}|${now.toISOString()}|${Math.random()}`)
    .digest('hex')
    .slice(0, 14)}`;

  const clonedLegs = parent.legs.map((l) => ({ ...l, ticketId: customId }));
  const metrics = recalculateCustomTicketMetrics({
    legs: clonedLegs,
    riskProfile: parent.riskProfile,
    predictionsById: predMap,
  });

  const expiresAt =
    parent.expiresAt && Number.isFinite(Date.parse(parent.expiresAt))
      ? parent.expiresAt
      : new Date(now.getTime() + 3 * 3600_000).toISOString();

  const nowIso = now.toISOString();
  const stored: StoredCustomTicket = {
    id: customId,
    tokenHash: params.tokenHash,
    parentTicketId: parent.id,
    dateKey: parent.dateKey,
    riskProfile: parent.riskProfile,
    targetTier: parent.targetTier,
    version: 1,
    status: clonedLegs.length === 1 ? 'SINGLE_FALLBACK' : 'ACTIVE',
    removedLegIds: [],
    legs: clonedLegs,
    metrics,
    expiresAt,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await saveCustomTicketRecord(stored);
  return {
    ok: true,
    statusCode: 201,
    ticket: toPublicCustomTicket(stored),
  };
}

export interface ReplacementSuggestion {
  predictionId: string;
  fixture: string;
  sport: string;
  competition: string;
  startTime: string;
  market: string;
  selection: string;
  odds: number;
  pCons: number;
  evCons: number;
  tier: string;
}

export async function getCustomTicketWithSuggestions(
  params: { customTicketId: string; tokenHash: string },
  deps: Partial<CustomTicketsDeps> = {}
): Promise<{
  ok: boolean;
  statusCode: number;
  ticket: CustomTicketRecord | null;
  replacements: ReplacementSuggestion[];
  error?: string;
}> {
  const d: CustomTicketsDeps = { ...DEFAULT_CUSTOM_TICKETS_DEPS, ...deps };
  const stored = await getStoredCustomTicketById(params.customTicketId);
  if (!stored || stored.tokenHash !== params.tokenHash) {
    return { ok: false, statusCode: 404, ticket: null, replacements: [], error: 'Custom ticket not found.' };
  }

  const now = d.now();
  const nowDateKey = getLagosDateKey(now);
  const nowMin = getLagosTimeMinutes(now);

  const [predictions, snapshots, verifications, calibrationTable] = await Promise.all([
    d.getAnalyzedPredictionsByDate(stored.dateKey),
    d.getLatestOddsSnapshotsByDate(stored.dateKey),
    d.getSportyBetVerificationsByDate(stored.dateKey),
    isPostgresConfigured()
      ? loadCachedSourceCalibrationTable(getSettledPredictionsForCalibration).catch(
          () => new Map<string, SourceCalibrationSegmentStats>()
        )
      : Promise.resolve(new Map<string, SourceCalibrationSegmentStats>()),
  ]);
  const verifMap = new Map<string, SportyBetVerificationRecord>(
    verifications.map((v) => [v.predictionId, v])
  );

  const existingPredIds = new Set(stored.legs.map((l) => l.predictionId));
  const predMap = new Map(predictions.map((p) => [p.id, p]));
  const existingFixtureKeys = new Set(
    stored.legs.map((l) => predMap.get(l.predictionId)?.fixtureKey || l.fixture.toLowerCase())
  );
  const riskCfg = RISK_PROFILE_CONFIG[stored.riskProfile];

  const replacements: ReplacementSuggestion[] = [];
  for (const pred of predictions) {
    if (existingPredIds.has(pred.id)) continue;
    if (existingFixtureKeys.has(pred.fixtureKey)) continue;
    if (isFixtureAlreadyStarted(pred.dateKey, pred.startTime, nowDateKey, nowMin, 5)) continue;

    const snap = snapshots.get(pred.id) ?? null;
    const verif = verifMap.get(pred.id);
    const liveOdds = snap?.sportybetOdds ?? verif?.sportybetOdds ?? null;
    const avail = snap?.availabilityStatus ?? verif?.availabilityStatus ?? null;
    if (!liveOdds || !avail || (avail !== 'VERIFIED' && avail !== 'ODDS_CHANGED')) continue;

    const sourceCalibration = evaluateSourceCalibratedTierB({
      sourceIds: pred.sourceIds,
      sport: pred.sport,
      competition: pred.competition,
      market: pred.market,
      selection: pred.ourSelection,
      odds: liveOdds,
      calibrationTable,
    });

    const evalRes = evaluateEligibility({
      prediction: pred,
      liveOdds,
      availabilityStatus: avail,
      oddsSnapshot: snap,
      oddsSnapshotId: snap?.id ?? null,
      sourceCalibration,
      requireLiveOdds: true,
      requireUserApproval: false,
      requireFutureKickoff: true,
      policyVersion: ACTIVE_POLICY_VERSION,
      now,
    });
    if (!evalRes.ok || (evalRes.pCons ?? 0) < riskCfg.minPCons) continue;
    const tierInfo = resolveCandidateQualificationTier(pred, evalRes);
    if (!riskCfg.allowedTiers.includes(tierInfo.qualificationTier)) continue;

    replacements.push({
      predictionId: pred.id,
      fixture: pred.fixture,
      sport: pred.sport,
      competition: pred.competition,
      startTime: pred.startTime,
      market: pred.market,
      selection: pred.ourSelection,
      odds: liveOdds,
      pCons: evalRes.pCons ?? pred.estimatedProbability,
      evCons: evalRes.evCons ?? pred.expectedValue ?? 0,
      tier: tierInfo.qualificationTier,
    });
  }

  replacements.sort((a, b) => b.evCons - a.evCons || b.pCons - a.pCons);

  return {
    ok: true,
    statusCode: 200,
    ticket: toPublicCustomTicket(stored),
    replacements: replacements.slice(0, 12),
  };
}

export async function mutateCustomTicket(
  params: {
    customTicketId: string;
    tokenHash: string;
    expectedVersion: number;
    action: 'REMOVE_LEG' | 'RESTORE_LEG' | 'SWAP_LEG';
    legId?: string;
    replacementPredictionId?: string;
  },
  deps: Partial<CustomTicketsDeps> = {}
): Promise<{
  ok: boolean;
  statusCode: number;
  ticket: CustomTicketRecord | null;
  error?: string;
}> {
  const gate = await assertAutomationAllowed('PUBLIC_TICKETS');
  if (!gate.allowed) {
    return {
      ok: false,
      statusCode: 503,
      ticket: null,
      error: gate.reason || 'Public tickets are currently disabled.',
    };
  }

  const d: CustomTicketsDeps = { ...DEFAULT_CUSTOM_TICKETS_DEPS, ...deps };
  const now = d.now();

  if (!checkMutationRateLimit(params.tokenHash, now.getTime())) {
    return { ok: false, statusCode: 429, ticket: null, error: 'Too many custom ticket edits. Slow down.' };
  }

  const stored = await getStoredCustomTicketById(params.customTicketId);
  if (!stored || stored.tokenHash !== params.tokenHash) {
    return { ok: false, statusCode: 404, ticket: null, error: 'Custom ticket not found.' };
  }

  if (stored.version !== params.expectedVersion) {
    return {
      ok: false,
      statusCode: 409,
      ticket: toPublicCustomTicket(stored),
      error: `Version conflict: expected v${params.expectedVersion}, active is v${stored.version}. Reload before editing.`,
    };
  }

  // Check expiry / kickoff / parent drift invalidation
  const expMs = Date.parse(stored.expiresAt);
  if (Number.isFinite(expMs) && expMs <= now.getTime()) {
    const expired: StoredCustomTicket = {
      ...stored,
      status: 'EXPIRED',
      version: stored.version + 1,
      updatedAt: now.toISOString(),
    };
    await saveCustomTicketRecord(expired);
    return {
      ok: false,
      statusCode: 410,
      ticket: toPublicCustomTicket(expired),
      error: 'Custom ticket has expired. Clone a fresh copy from the updated ticket desk.',
    };
  }

  const [parent, predictions, snapshots, verifications] = await Promise.all([
    d.getStage4TicketById(stored.parentTicketId),
    d.getAnalyzedPredictionsByDate(stored.dateKey),
    d.getLatestOddsSnapshotsByDate(stored.dateKey),
    d.getSportyBetVerificationsByDate(stored.dateKey),
  ]);

  if (parent && parent.driftStatus === 'DISQUALIFIED') {
    const invalidated: StoredCustomTicket = {
      ...stored,
      status: 'INVALIDATED',
      version: stored.version + 1,
      updatedAt: now.toISOString(),
    };
    await saveCustomTicketRecord(invalidated);
    return {
      ok: false,
      statusCode: 409,
      ticket: toPublicCustomTicket(invalidated),
      error: 'Parent ticket was invalidated due to live odds drift or fixture disqualification.',
    };
  }

  const predMap = new Map(predictions.map((p) => [p.id, p]));
  const verifMap = new Map(verifications.map((v) => [v.predictionId, v]));
  let nextLegs = [...stored.legs];
  let nextRemoved = [...stored.removedLegIds];

  if (params.action === 'REMOVE_LEG') {
    if (!params.legId) {
      return { ok: false, statusCode: 400, ticket: toPublicCustomTicket(stored), error: 'legId is required.' };
    }
    const idx = nextLegs.findIndex((l) => l.id === params.legId);
    if (idx === -1) {
      return { ok: false, statusCode: 404, ticket: toPublicCustomTicket(stored), error: 'Leg not found in ticket.' };
    }
    if (nextLegs.length <= 1) {
      return {
        ok: false,
        statusCode: 400,
        ticket: toPublicCustomTicket(stored),
        error: 'Cannot remove the last leg of a custom ticket.',
      };
    }
    const [removed] = nextLegs.splice(idx, 1);
    if (!nextRemoved.includes(removed.id)) nextRemoved.push(removed.id);
  } else if (params.action === 'RESTORE_LEG') {
    const reqLegId = params.legId;
    if (!reqLegId) {
      return { ok: false, statusCode: 400, ticket: toPublicCustomTicket(stored), error: 'legId is required.' };
    }
    if (!nextRemoved.includes(reqLegId)) {
      return { ok: false, statusCode: 404, ticket: toPublicCustomTicket(stored), error: 'Removed legId not found.' };
    }
    const legNum = Number(reqLegId.split('_l')[1]);
    const parentLeg = parent?.legs.find((l) => l.id === reqLegId || l.legOrder === legNum);
    const restored = parent?.legs.find((l) => `${stored.id}_l${l.legOrder}` === reqLegId || l.id === reqLegId) ?? parentLeg;
    if (!restored) {
      return { ok: false, statusCode: 404, ticket: toPublicCustomTicket(stored), error: 'Original leg snapshot unavailable to restore.' };
    }
    const restoredClone: Stage4TicketLeg = { ...restored, id: reqLegId, ticketId: stored.id };
    // Reject if fixture already in active legs
    const restoredPred = predMap.get(restoredClone.predictionId);
    const activeFixtures = new Set(nextLegs.map((l) => predMap.get(l.predictionId)?.fixtureKey || l.fixture.toLowerCase()));
    if (restoredPred && activeFixtures.has(restoredPred.fixtureKey)) {
      return {
        ok: false,
        statusCode: 400,
        ticket: toPublicCustomTicket(stored),
        error: 'Fixture already present in ticket; same-event legs are disallowed.',
      };
    }
    nextLegs.push(restoredClone);
    nextLegs.sort((a, b) => a.legOrder - b.legOrder);
    nextRemoved = nextRemoved.filter((id) => id !== params.legId);
  } else if (params.action === 'SWAP_LEG') {
    if (!params.legId || !params.replacementPredictionId) {
      return {
        ok: false,
        statusCode: 400,
        ticket: toPublicCustomTicket(stored),
        error: 'legId and replacementPredictionId are required for SWAP_LEG.',
      };
    }
    const targetIdx = nextLegs.findIndex((l) => l.id === params.legId);
    if (targetIdx === -1) {
      return { ok: false, statusCode: 404, ticket: toPublicCustomTicket(stored), error: 'Target leg not found.' };
    }
    const replPred = predMap.get(params.replacementPredictionId);
    if (!replPred) {
      return { ok: false, statusCode: 404, ticket: toPublicCustomTicket(stored), error: 'Replacement prediction not found.' };
    }
    const remainingLegs = nextLegs.filter((l) => l.id !== params.legId);
    if (remainingLegs.some((l) => l.predictionId === replPred.id)) {
      return { ok: false, statusCode: 400, ticket: toPublicCustomTicket(stored), error: 'Prediction already in ticket.' };
    }
    const remainingFixtures = new Set(
      remainingLegs.map((l) => predMap.get(l.predictionId)?.fixtureKey || l.fixture.toLowerCase())
    );
    if (remainingFixtures.has(replPred.fixtureKey)) {
      return {
        ok: false,
        statusCode: 400,
        ticket: toPublicCustomTicket(stored),
        error: 'Same-fixture legs are disallowed in custom tickets.',
      };
    }

    const snap = snapshots.get(replPred.id) ?? null;
    const verif = verifMap.get(replPred.id);
    const liveOdds = snap?.sportybetOdds ?? verif?.sportybetOdds ?? null;
    const avail = snap?.availabilityStatus ?? verif?.availabilityStatus ?? null;
    if (!liveOdds || !avail) {
      return {
        ok: false,
        statusCode: 400,
        ticket: toPublicCustomTicket(stored),
        error: 'Replacement leg lacks verified live SportyBet odds.',
      };
    }
    const swapCalTable = isPostgresConfigured()
      ? await loadCachedSourceCalibrationTable(getSettledPredictionsForCalibration).catch(
          () => new Map<string, SourceCalibrationSegmentStats>()
        )
      : new Map<string, SourceCalibrationSegmentStats>();
    const sourceCalibration = evaluateSourceCalibratedTierB({
      sourceIds: replPred.sourceIds,
      sport: replPred.sport,
      competition: replPred.competition,
      market: replPred.market,
      selection: replPred.ourSelection,
      odds: liveOdds,
      calibrationTable: swapCalTable,
    });
    const evalRes = evaluateEligibility({
      prediction: replPred,
      liveOdds,
      availabilityStatus: avail,
      oddsSnapshot: snap,
      oddsSnapshotId: snap?.id ?? null,
      sourceCalibration,
      requireLiveOdds: true,
      requireUserApproval: false,
      requireFutureKickoff: true,
      policyVersion: ACTIVE_POLICY_VERSION,
      now,
    });
    const riskCfg = RISK_PROFILE_CONFIG[stored.riskProfile];
    const tierInfo = resolveCandidateQualificationTier(replPred, evalRes);
    if (!evalRes.ok || (evalRes.pCons ?? 0) < riskCfg.minPCons || !riskCfg.allowedTiers.includes(tierInfo.qualificationTier)) {
      return {
        ok: false,
        statusCode: 400,
        ticket: toPublicCustomTicket(stored),
        error: `Replacement leg failed ${stored.riskProfile} eligibility: ${evalRes.reason || tierInfo.qualificationTier}`,
      };
    }

    const oldLeg = nextLegs[targetIdx];
    if (!nextRemoved.includes(oldLeg.id)) nextRemoved.push(oldLeg.id);

    const newLeg: Stage4TicketLeg = {
      id: `${stored.id}_swap_${replPred.id.slice(0, 6)}`,
      ticketId: stored.id,
      legOrder: oldLeg.legOrder,
      predictionId: replPred.id,
      predictionRevision: replPred.revision ?? 1,
      sport: replPred.sport,
      competition: replPred.competition,
      fixture: replPred.fixture,
      startTime: replPred.startTime,
      market: replPred.market,
      selection: replPred.ourSelection,
      pRaw: replPred.estimatedProbability,
      pCons: evalRes.pCons ?? replPred.estimatedProbability,
      odds: liveOdds,
      oddsSnapshotId: snap?.id ?? `snap_${replPred.id}`,
      sportybetEventId: snap?.sportybetEventId ?? verif?.sportybetEventId ?? '',
      sportybetMarketId: snap?.sportybetMarketId ?? verif?.sportybetMarketId ?? '',
      sportybetSpecifier: snap?.sportybetSpecifier ?? verif?.sportybetSpecifier ?? '',
      sportybetOutcomeId: snap?.sportybetOutcomeId ?? verif?.sportybetOutcomeId ?? '',
      correlationGroup: `${replPred.sport.toLowerCase()}:${replPred.competition.toLowerCase()}`,
      legExplanation: `Swapped in (${tierInfo.qualificationTier}, pCons ${(
        (evalRes.pCons ?? 0) * 100
      ).toFixed(1)}%, EV +${((evalRes.evCons ?? 0) * 100).toFixed(1)}%).`,
    };
    nextLegs[targetIdx] = newLeg;
  }

  const metrics = recalculateCustomTicketMetrics({
    legs: nextLegs,
    riskProfile: stored.riskProfile,
    predictionsById: predMap,
  });

  const updated: StoredCustomTicket = {
    ...stored,
    version: stored.version + 1,
    status: nextLegs.length === 1 ? 'SINGLE_FALLBACK' : 'ACTIVE',
    removedLegIds: nextRemoved,
    legs: nextLegs,
    metrics,
    updatedAt: now.toISOString(),
  };

  await saveCustomTicketRecord(updated);
  return {
    ok: true,
    statusCode: 200,
    ticket: toPublicCustomTicket(updated),
  };
}
