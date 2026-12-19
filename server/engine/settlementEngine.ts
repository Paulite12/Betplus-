import crypto from 'node:crypto';
import type {
  AnalyzedPrediction,
  PredictionStatus,
  Stage4Ticket,
} from '../../src/types/prediction';
import { canonicalTeamKey } from '../logic/teamIdentity';
import { settlePredictionMarket } from '../logic/marketMath';
import { isPostgresConfigured, postgresDb as db } from '../postgresDb';
import { recordAuditEvent } from '../safety/controlPlane';
import { isFinalPredictionStatus, type VerifiedOutcome } from './resultStatus';

export type FiveWayOutcome = 'WIN' | 'HALF_WIN' | 'PUSH' | 'HALF_LOSS' | 'LOSS';
export type ExtendedLegSettlementStatus = FiveWayOutcome | 'VOID' | 'PENDING' | 'UNCONFIRMED';

export type MatchVerificationState =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'FINISHED'
  | 'VERIFIED'
  | 'UNVERIFIED'
  | 'POSTPONED'
  | 'RESCHEDULED'
  | 'ABANDONED'
  | 'CANCELLED'
  | 'VOID'
  | 'CONFLICT';

export interface AsianLegSettlementResult {
  outcome: ExtendedLegSettlementStatus;
  effectiveFactor: number;
  pnlUnit: number;
  notes: string;
}

function settleHalfOrWholeDiff(diff: number): 'WIN' | 'PUSH' | 'LOSS' {
  if (Math.abs(diff) < 1e-9) return 'PUSH';
  return diff > 0 ? 'WIN' : 'LOSS';
}

function singlePartFactor(outcome: 'WIN' | 'PUSH' | 'LOSS', odds: number): number {
  if (outcome === 'WIN') return odds;
  if (outcome === 'PUSH') return 1;
  return 0;
}

/**
 * 5-outcome discrete Asian Handicap & Goal/Point Total settlement:
 * - Supports whole lines (-1, 2.0), half lines (-0.5, 2.5), and quarter lines (-0.25, +0.75, 2.25, 2.75).
 * - Quarter lines split 50/50 across (line - 0.25) and (line + 0.25) producing WIN, HALF_WIN, PUSH, HALF_LOSS, or LOSS.
 */
export function settleAsianLineLeg(params: {
  kind: 'HANDICAP' | 'TOTAL';
  side: 'home' | 'away' | 'over' | 'under';
  line: number;
  homeScore: number;
  awayScore: number;
  odds: number;
}): AsianLegSettlementResult {
  const { kind, side, line, homeScore, awayScore, odds } = params;
  const safeOdds = Number.isFinite(odds) && odds > 1 ? odds : 1;

  const evalSingleLine = (singleLine: number): 'WIN' | 'PUSH' | 'LOSS' => {
    if (kind === 'HANDICAP') {
      const diff =
        side === 'home'
          ? homeScore + singleLine - awayScore
          : awayScore + singleLine - homeScore;
      return settleHalfOrWholeDiff(diff);
    }
    const total = homeScore + awayScore;
    const diff = side === 'over' ? total - singleLine : singleLine - total;
    return settleHalfOrWholeDiff(diff);
  };

  // Detect quarter line: e.g., |line * 4| % 2 === 1
  const scaledQuarter = Math.round(line * 4);
  const isQuarter = Math.abs(scaledQuarter % 2) === 1;

  if (!isQuarter) {
    const res = evalSingleLine(line);
    const factor = singlePartFactor(res, safeOdds);
    return {
      outcome: res,
      effectiveFactor: Number(factor.toFixed(6)),
      pnlUnit: Number((factor - 1).toFixed(4)),
      notes: `Asian ${kind} (${side} ${line}) settled ${res} on score ${homeScore}-${awayScore}.`,
    };
  }

  const lineLow = Number((line - 0.25).toFixed(2));
  const lineHigh = Number((line + 0.25).toFixed(2));
  const r1 = evalSingleLine(lineLow);
  const r2 = evalSingleLine(lineHigh);
  const factor = (singlePartFactor(r1, safeOdds) + singlePartFactor(r2, safeOdds)) / 2;

  let outcome: FiveWayOutcome;
  if (r1 === 'WIN' && r2 === 'WIN') outcome = 'WIN';
  else if (r1 === 'LOSS' && r2 === 'LOSS') outcome = 'LOSS';
  else if ((r1 === 'WIN' && r2 === 'PUSH') || (r1 === 'PUSH' && r2 === 'WIN')) outcome = 'HALF_WIN';
  else if ((r1 === 'LOSS' && r2 === 'PUSH') || (r1 === 'PUSH' && r2 === 'LOSS')) outcome = 'HALF_LOSS';
  else if (r1 === 'PUSH' && r2 === 'PUSH') outcome = 'PUSH';
  else outcome = factor >= 1 ? 'HALF_WIN' : 'HALF_LOSS';

  return {
    outcome,
    effectiveFactor: Number(factor.toFixed(6)),
    pnlUnit: Number((factor - 1).toFixed(4)),
    notes: `Quarter-line Asian ${kind} (${side} ${line}: split ${lineLow} & ${lineHigh}) settled ${outcome} (${r1}/${r2}) on score ${homeScore}-${awayScore}.`,
  };
}

/**
 * Full Stage 4/5 single-leg settlement handling FT vs OT scope, 5-way Asian lines,
 * and standard markets via marketMath.settlePredictionMarket.
 */
export function settleStage4SingleLeg(params: {
  market: string;
  selection: string;
  homeTeam: string;
  awayTeam: string;
  sport: string;
  odds: number;
  homeScore: number | null;
  awayScore: number | null;
  eventState?: 'FINISHED' | 'POSTPONED' | 'ABANDONED' | 'CANCELLED' | 'RETIRED' | 'WALKOVER' | 'UNCONFIRMED' | 'RESCHEDULED';
  scoreUnit?: 'goals' | 'points' | 'runs' | 'sets' | 'games' | 'maps';
  scoreScope?: 'REGULATION' | 'FINAL_INCL_OVERTIME';
  wentToOvertime?: boolean;
}): AsianLegSettlementResult {
  const { market, selection, homeTeam, awayTeam, sport, odds, homeScore, awayScore, eventState } = params;
  const safeOdds = Number.isFinite(odds) && odds > 1 ? odds : 1;

  if (eventState === 'RESCHEDULED' || eventState === 'POSTPONED') {
    return {
      outcome: 'PENDING',
      effectiveFactor: 1,
      pnlUnit: 0,
      notes: `Event ${eventState.toLowerCase()}; settlement remains pending until played or cancelled.`,
    };
  }
  if (eventState === 'CANCELLED') {
    return {
      outcome: 'VOID',
      effectiveFactor: 1,
      pnlUnit: 0,
      notes: 'Event cancelled; selection voided (stake returned).',
    };
  }
  if (eventState === 'ABANDONED' || eventState === 'RETIRED' || eventState === 'WALKOVER') {
    return {
      outcome: 'UNCONFIRMED',
      effectiveFactor: 1,
      pnlUnit: 0,
      notes: `Event ${eventState.toLowerCase()}; requires bookmaker rule confirmation.`,
    };
  }

  if (
    eventState === 'UNCONFIRMED' ||
    homeScore === null ||
    awayScore === null ||
    !Number.isFinite(homeScore) ||
    !Number.isFinite(awayScore)
  ) {
    return {
      outcome: 'UNCONFIRMED',
      effectiveFactor: 1,
      pnlUnit: 0,
      notes: 'Verified score unavailable.',
    };
  }

  const mLow = market.toLowerCase().trim();
  const sLow = selection.toLowerCase().trim();

  // Strict FT vs OT enforcement before settling Asian lines
  const sSport = sport.toLowerCase().trim();
  const isRegOnlySport = sSport === 'football' || sSport === 'soccer' || sSport === 'handball';
  const isExplicitOtMarket = mLow.includes('incl. ot') || mLow.includes('overtime') || mLow.includes('moneyline');
  if (isRegOnlySport && params.wentToOvertime && params.scoreScope !== 'REGULATION' && !isExplicitOtMarket) {
    return {
      outcome: 'UNCONFIRMED',
      effectiveFactor: 1,
      pnlUnit: 0,
      notes: `${sport} market "${market}" strictly tracks 90m/regulation; received overtime-inclusive score.`,
    };
  }
  if (sSport === 'ice hockey' && !isExplicitOtMarket && params.wentToOvertime && params.scoreScope !== 'REGULATION') {
    return {
      outcome: 'UNCONFIRMED',
      effectiveFactor: 1,
      pnlUnit: 0,
      notes: 'Ice Hockey regulation 1X2 strictly tracks 60m regular time; received OT/SO score.',
    };
  }

  // Handle Asian Handicap / Quarter / Whole handicaps explicitly with 5-outcome discrete math
  const hcapMatch = sLow.match(/([+-]\d+(?:\.\d+)?)/);
  if ((mLow.includes('asian handicap') || mLow.includes('handicap') || mLow.includes('spread') || mLow.includes('puck line') || mLow.includes('run line')) && hcapMatch) {
    const line = Number(hcapMatch[1]);
    const cleanSelTeam = canonicalTeamKey(selection.replace(/[+-]?\d+(?:\.\d+)?/g, ' '));
    const canonHome = canonicalTeamKey(homeTeam);
    const canonAway = canonicalTeamKey(awayTeam);
    const isAway =
      /\(2\)|\baway\b/.test(sLow) ||
      (awayTeam.trim().length > 0 &&
        (sLow.includes(awayTeam.toLowerCase().trim()) ||
          (cleanSelTeam.length >= 2 && canonAway.includes(cleanSelTeam))));
    const isHome =
      /\(1\)|\bhome\b/.test(sLow) ||
      (homeTeam.trim().length > 0 &&
        (sLow.includes(homeTeam.toLowerCase().trim()) ||
          (cleanSelTeam.length >= 2 && canonHome.includes(cleanSelTeam))));
    if (isHome !== isAway) {
      return settleAsianLineLeg({
        kind: 'HANDICAP',
        side: isHome ? 'home' : 'away',
        line,
        homeScore,
        awayScore,
        odds: safeOdds,
      });
    }
  }

  // Handle Asian / Whole / Quarter Goal & Point Totals (e.g. Over 2.0, Over 2.25, Under 2.75)
  const ouMatch = sLow.match(/\b(over|under)\s*(\d+(?:\.\d+)?)\b/);
  if (ouMatch && !mLow.includes('team total') && !mLow.includes('result &')) {
    const dir = ouMatch[1] as 'over' | 'under';
    const line = Number(ouMatch[2]);
    return settleAsianLineLeg({
      kind: 'TOTAL',
      side: dir,
      line,
      homeScore,
      awayScore,
      odds: safeOdds,
    });
  }

  // Delegate standard markets to core settlement function
  const std = settlePredictionMarket({
    market,
    selection,
    homeTeam,
    awayTeam,
    homeScore,
    awayScore,
    eventState: eventState ?? 'FINISHED',
    sport,
    scoreUnit: params.scoreUnit,
    scoreScope: params.scoreScope,
    wentToOvertime: params.wentToOvertime,
  });

  if (std.status === 'WON') {
    return {
      outcome: 'WIN',
      effectiveFactor: safeOdds,
      pnlUnit: Number((safeOdds - 1).toFixed(4)),
      notes: std.notes,
    };
  }
  if (std.status === 'LOST') {
    return {
      outcome: 'LOSS',
      effectiveFactor: 0,
      pnlUnit: -1,
      notes: std.notes,
    };
  }
  if (std.status === 'VOID') {
    return {
      outcome: 'VOID',
      effectiveFactor: 1,
      pnlUnit: 0,
      notes: std.notes,
    };
  }
  if (std.status === 'PENDING' || std.status === 'POSTPONED') {
    return {
      outcome: 'PENDING',
      effectiveFactor: 1,
      pnlUnit: 0,
      notes: std.notes,
    };
  }
  return {
    outcome: 'UNCONFIRMED',
    effectiveFactor: 1,
    pnlUnit: 0,
    notes: std.notes,
  };
}

export interface AccumulatorSettlementInputLeg {
  legId: string;
  odds: number;
  outcome: ExtendedLegSettlementStatus;
}

export interface AccumulatorSettlementResult {
  ticketStatus: 'WON' | 'LOST' | 'VOID' | 'PENDING';
  payoutMultiplier: number | null;
  effectiveOdds: number | null;
  pnlUnit: number | null;
  settledLegCount: number;
  pendingLegCount: number;
  breakdown: Record<ExtendedLegSettlementStatus, number>;
}

/**
 * Exact multi-leg accumulator payout calculation under 5-outcome discrete rules.
 * - Any LOSS immediately settles the accumulator to LOST (multiplier 0, pnl -1u).
 * - Any UNCONFIRMED/PENDING keeps the accumulator PENDING until resolved.
 * - All settled legs multiply discrete effective factors cleanly:
 *     WIN -> odds, HALF_WIN -> (odds + 1)/2, PUSH/VOID -> 1.0, HALF_LOSS -> 0.5, LOSS -> 0.
 */
export function settleMultiLegAccumulator(
  legs: AccumulatorSettlementInputLeg[],
  stakeUnit: number = 1
): AccumulatorSettlementResult {
  const breakdown: Record<ExtendedLegSettlementStatus, number> = {
    WIN: 0,
    HALF_WIN: 0,
    PUSH: 0,
    HALF_LOSS: 0,
    LOSS: 0,
    VOID: 0,
    PENDING: 0,
    UNCONFIRMED: 0,
  };

  for (const l of legs) {
    breakdown[l.outcome]++;
  }

  if (legs.length === 0) {
    return {
      ticketStatus: 'PENDING',
      payoutMultiplier: null,
      effectiveOdds: null,
      pnlUnit: null,
      settledLegCount: 0,
      pendingLegCount: 0,
      breakdown,
    };
  }

  const pendingLegCount = breakdown.PENDING + breakdown.UNCONFIRMED;
  const settledLegCount = legs.length - pendingLegCount;

  if (breakdown.LOSS > 0) {
    return {
      ticketStatus: 'LOST',
      payoutMultiplier: 0,
      effectiveOdds: 0,
      pnlUnit: Number((-stakeUnit).toFixed(4)),
      settledLegCount,
      pendingLegCount,
      breakdown,
    };
  }

  if (pendingLegCount > 0) {
    return {
      ticketStatus: 'PENDING',
      payoutMultiplier: null,
      effectiveOdds: null,
      pnlUnit: null,
      settledLegCount,
      pendingLegCount,
      breakdown,
    };
  }

  let mult = 1;
  for (const l of legs) {
    const o = Number.isFinite(l.odds) && l.odds > 1 ? l.odds : 1;
    switch (l.outcome) {
      case 'WIN':
        mult *= o;
        break;
      case 'HALF_WIN':
        mult *= (o + 1) / 2;
        break;
      case 'PUSH':
      case 'VOID':
        mult *= 1;
        break;
      case 'HALF_LOSS':
        mult *= 0.5;
        break;
      case 'LOSS':
        mult = 0;
        break;
      default:
        break;
    }
  }

  const roundedMult = Number(mult.toFixed(4));
  const pnl = Number(((roundedMult - 1) * stakeUnit).toFixed(4));
  const allVoidOrPush = breakdown.WIN === 0 && breakdown.HALF_WIN === 0 && breakdown.HALF_LOSS === 0;

  let ticketStatus: 'WON' | 'LOST' | 'VOID' = 'WON';
  if (allVoidOrPush || roundedMult === 1) {
    ticketStatus = 'VOID';
  } else if (roundedMult < 1) {
    ticketStatus = 'LOST';
  }

  return {
    ticketStatus,
    payoutMultiplier: roundedMult,
    effectiveOdds: roundedMult,
    pnlUnit: pnl,
    settledLegCount,
    pendingLegCount: 0,
    breakdown,
  };
}

export function computeUnitStakeLedger(
  entries: Array<{ outcome: ExtendedLegSettlementStatus; odds: number | null; stakeUnit?: number }>
): {
  settledCount: number;
  pendingCount: number;
  voidedCount: number;
  stakedUnits: number;
  returnedUnits: number;
  netPnlUnits: number;
  roiPercent: number | null;
} {
  let settledCount = 0;
  let pendingCount = 0;
  let voidedCount = 0;
  let stakedUnits = 0;
  let returnedUnits = 0;

  for (const item of entries) {
    const stake = item.stakeUnit ?? 1;
    if (item.outcome === 'PENDING' || item.outcome === 'UNCONFIRMED') {
      pendingCount++;
      continue;
    }
    if (item.outcome === 'VOID' || item.outcome === 'PUSH') {
      voidedCount++;
      // Stake returned cleanly (0 net P&L, excluded from settled ROI denominator)
      continue;
    }
    settledCount++;
    stakedUnits += stake;
    const o = item.odds && item.odds > 1 ? item.odds : 1;
    if (item.outcome === 'WIN') returnedUnits += stake * o;
    else if (item.outcome === 'HALF_WIN') returnedUnits += stake * ((o + 1) / 2);
    else if (item.outcome === 'HALF_LOSS') returnedUnits += stake * 0.5;
    // LOSS adds 0 returnedUnits (full -stake loss included!)
  }

  const netPnlUnits = Number((returnedUnits - stakedUnits).toFixed(4));
  const roiPercent =
    stakedUnits > 0 ? Number(((netPnlUnits / stakedUnits) * 100).toFixed(2)) : null;

  return {
    settledCount,
    pendingCount,
    voidedCount,
    stakedUnits: Number(stakedUnits.toFixed(4)),
    returnedUnits: Number(returnedUnits.toFixed(4)),
    netPnlUnits,
    roiPercent,
  };
}

export interface MultiSourceResolution {
  verificationStatus: MatchVerificationState;
  agreedOutcome: VerifiedOutcome | null;
  sourceCount: number;
  hasConflict: boolean;
  conflictDetails: {
    providers: string[];
    reports: Array<{
      provider: string;
      eventState: string;
      homeScore: number | null;
      awayScore: number | null;
      scoreScope?: string;
    }>;
  } | null;
}

export function resolveMultiSourceVerification(
  outcomes: VerifiedOutcome[]
): MultiSourceResolution {
  if (outcomes.length === 0) {
    return {
      verificationStatus: 'UNVERIFIED',
      agreedOutcome: null,
      sourceCount: 0,
      hasConflict: false,
      conflictDetails: null,
    };
  }

  if (outcomes.length === 1) {
    const only = outcomes[0];
    const st: MatchVerificationState =
      only.eventState === 'FINISHED'
        ? 'FINISHED'
        : only.eventState === 'POSTPONED'
          ? 'POSTPONED'
          : only.eventState === 'CANCELLED'
            ? 'CANCELLED'
            : only.eventState === 'ABANDONED'
              ? 'ABANDONED'
              : 'UNVERIFIED';
    return {
      verificationStatus: st,
      agreedOutcome: only,
      sourceCount: 1,
      hasConflict: false,
      conflictDetails: null,
    };
  }

  const first = outcomes[0];
  const agrees = outcomes.every(
    (o) =>
      o.eventState === first.eventState &&
      o.homeScore === first.homeScore &&
      o.awayScore === first.awayScore &&
      (o.scoreUnit ?? 'goals') === (first.scoreUnit ?? 'goals') &&
      (o.scoreScope ?? 'REGULATION') === (first.scoreScope ?? 'REGULATION') &&
      (o.wentToOvertime ?? false) === (first.wentToOvertime ?? false)
  );

  if (!agrees) {
    return {
      verificationStatus: 'CONFLICT',
      agreedOutcome: null,
      sourceCount: outcomes.length,
      hasConflict: true,
      conflictDetails: {
        providers: outcomes.map((o) => o.provider),
        reports: outcomes.map((o) => ({
          provider: o.provider,
          eventState: o.eventState,
          homeScore: o.homeScore,
          awayScore: o.awayScore,
          scoreScope: o.scoreScope,
        })),
      },
    };
  }

  const mergedProviders = [...new Set(outcomes.map((o) => o.provider))].join(' + ');
  const verificationStatus: MatchVerificationState =
    first.eventState === 'FINISHED'
      ? 'VERIFIED'
      : first.eventState === 'POSTPONED'
        ? 'POSTPONED'
        : first.eventState === 'CANCELLED'
          ? 'CANCELLED'
          : first.eventState === 'ABANDONED'
            ? 'ABANDONED'
            : 'UNVERIFIED';

  return {
    verificationStatus,
    agreedOutcome: {
      ...first,
      provider: mergedProviders,
      notes: `VERIFIED across ${outcomes.length} independent sources (${mergedProviders}). ${first.notes}`,
    },
    sourceCount: outcomes.length,
    hasConflict: false,
    conflictDetails: null,
  };
}

// ============================================================
// RESULT RETRY QUEUE & SETTLEMENT CORRECTIONS & IMMUTABLE REPORTS
// ============================================================

export interface ResultRetryItem {
  id: string;
  predictionId: string;
  dateKey: string;
  fixture: string;
  attemptCount: number;
  nextRetryAt: string;
  lastError: string | null;
  conflictDetails: Record<string, unknown>;
  status: 'PENDING' | 'RESOLVED' | 'EXHAUSTED';
  updatedAt: string;
}

const memoryRetryQueue = new Map<string, ResultRetryItem>();
const memoryCorrections: Array<{
  id: string;
  predictionId: string;
  ticketId: string | null;
  previousStatus: string;
  newStatus: string;
  previousScore: string | null;
  newScore: string | null;
  reason: string;
  actor: string;
  createdAt: string;
}> = [];
const memoryImmutableReports = new Map<
  string,
  { dateKey: string; reportHash: string; payload: Record<string, unknown>; finalizedAt: string }
>();

export function resetP5SettlementMemoryForTests(): void {
  memoryRetryQueue.clear();
  memoryCorrections.length = 0;
  memoryImmutableReports.clear();
}

export async function enqueueResultRetry(params: {
  predictionId: string;
  dateKey: string;
  fixture: string;
  error: string;
  conflictDetails?: Record<string, unknown>;
  now?: Date;
}): Promise<ResultRetryItem> {
  const now = params.now ?? new Date();
  const prev = memoryRetryQueue.get(params.predictionId);
  const nextAttempt = (prev?.attemptCount ?? 0) + 1;
  const backoffMin = Math.min(240, 5 * Math.pow(3, nextAttempt - 1)); // 5m, 15m, 45m, 135m
  const status: ResultRetryItem['status'] = nextAttempt > 5 ? 'EXHAUSTED' : 'PENDING';
  const item: ResultRetryItem = {
    id: prev?.id ?? `retry_${crypto.createHash('sha1').update(params.predictionId).digest('hex').slice(0, 12)}`,
    predictionId: params.predictionId,
    dateKey: params.dateKey,
    fixture: params.fixture,
    attemptCount: nextAttempt,
    nextRetryAt: new Date(now.getTime() + backoffMin * 60_000).toISOString(),
    lastError: params.error,
    conflictDetails: params.conflictDetails ?? {},
    status,
    updatedAt: now.toISOString(),
  };

  memoryRetryQueue.set(params.predictionId, item);
  if (isPostgresConfigured()) {
    await db
      .prepare(
        `INSERT INTO result_retry_queue (
          id, prediction_id, date_key, fixture, attempt_count, next_retry_at,
          last_error, conflict_details_json, status, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (prediction_id) DO UPDATE SET
          attempt_count = EXCLUDED.attempt_count,
          next_retry_at = EXCLUDED.next_retry_at,
          last_error = EXCLUDED.last_error,
          conflict_details_json = EXCLUDED.conflict_details_json,
          status = EXCLUDED.status,
          updated_at = EXCLUDED.updated_at`
      )
      .run(
        item.id,
        item.predictionId,
        item.dateKey,
        item.fixture,
        item.attemptCount,
        item.nextRetryAt,
        item.lastError,
        JSON.stringify(item.conflictDetails),
        item.status,
        item.updatedAt
      );
  }
  return item;
}

export async function resolveResultRetry(predictionId: string): Promise<void> {
  const existing = memoryRetryQueue.get(predictionId);
  if (existing) {
    existing.status = 'RESOLVED';
    existing.updatedAt = new Date().toISOString();
  }
  if (!isPostgresConfigured()) return;
  await db
    .prepare(`UPDATE result_retry_queue SET status = 'RESOLVED', updated_at = ? WHERE prediction_id = ?`)
    .run(new Date().toISOString(), predictionId);
}

export async function listPendingResultRetries(limit: number = 50): Promise<ResultRetryItem[]> {
  if (!isPostgresConfigured()) {
    return Array.from(memoryRetryQueue.values())
      .filter((r) => r.status === 'PENDING')
      .slice(0, limit);
  }
  const rows = (await db
    .prepare(`SELECT * FROM result_retry_queue WHERE status = 'PENDING' ORDER BY next_retry_at ASC LIMIT ?`)
    .all(limit)) as Array<Record<string, unknown>>;
  return rows.map((r) => {
    let details: Record<string, unknown> = {};
    try {
      details = JSON.parse(String(r.conflict_details_json || '{}')) as Record<string, unknown>;
    } catch {
      details = {};
    }
    return {
      id: String(r.id),
      predictionId: String(r.prediction_id),
      dateKey: String(r.date_key),
      fixture: String(r.fixture),
      attemptCount: Number(r.attempt_count ?? 0),
      nextRetryAt: String(r.next_retry_at),
      lastError: r.last_error ? String(r.last_error) : null,
      conflictDetails: details,
      status: (r.status as ResultRetryItem['status']) ?? 'PENDING',
      updatedAt: String(r.updated_at),
    };
  });
}

export async function recordSettlementCorrection(params: {
  predictionId: string;
  ticketId?: string | null;
  previousStatus: PredictionStatus;
  newStatus: PredictionStatus;
  previousScore: string | null;
  newScore: string | null;
  reason: string;
  actor: string;
  persistPredictionUpdate?: boolean;
}): Promise<{
  id: string;
  predictionId: string;
  ticketId: string | null;
  previousStatus: PredictionStatus;
  newStatus: PredictionStatus;
  previousScore: string | null;
  newScore: string | null;
  reason: string;
  actor: string;
  createdAt: string;
}> {
  const createdAt = new Date().toISOString();
  const id = `sc_${crypto
    .createHash('sha1')
    .update(`${params.predictionId}|${createdAt}|${Math.random()}`)
    .digest('hex')
    .slice(0, 14)}`;

  const entry = {
    id,
    predictionId: params.predictionId,
    ticketId: params.ticketId ?? null,
    previousStatus: params.previousStatus,
    newStatus: params.newStatus,
    previousScore: params.previousScore,
    newScore: params.newScore,
    reason: params.reason.trim(),
    actor: params.actor.trim(),
    createdAt,
  };
  memoryCorrections.unshift(entry);

  if (isPostgresConfigured()) {
    await db
      .prepare(
        `INSERT INTO settlement_corrections (
          id, prediction_id, ticket_id, previous_status, new_status,
          previous_score, new_score, reason, actor, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.id,
        entry.predictionId,
        entry.ticketId,
        entry.previousStatus,
        entry.newStatus,
        entry.previousScore,
        entry.newScore,
        entry.reason,
        entry.actor,
        entry.createdAt
      );

    if (params.persistPredictionUpdate !== false) {
      await db
        .prepare(
          `UPDATE analyzed_predictions
           SET status = ?, actual_score = COALESCE(?, actual_score),
               settled_at = COALESCE(settled_at, ?),
               settlement_notes = ?
           WHERE id = ?`
        )
        .run(
          params.newStatus,
          params.newScore,
          createdAt,
          `Admin correction (${params.actor}): ${params.reason}`,
          params.predictionId
        );
    }
  }

  await recordAuditEvent({
    eventType: 'SETTLEMENT_CORRECTION_APPLIED',
    actor: params.actor,
    reason: params.reason,
    details: {
      predictionId: params.predictionId,
      ticketId: params.ticketId ?? null,
      from: params.previousStatus,
      to: params.newStatus,
    },
  });

  return entry;
}

export async function listSettlementCorrections(predictionId?: string): Promise<typeof memoryCorrections> {
  if (!isPostgresConfigured()) {
    return predictionId
      ? memoryCorrections.filter((c) => c.predictionId === predictionId)
      : [...memoryCorrections];
  }
  const rows = (predictionId
    ? await db
        .prepare(`SELECT * FROM settlement_corrections WHERE prediction_id = ? ORDER BY created_at DESC LIMIT 100`)
        .all(predictionId)
    : await db
        .prepare(`SELECT * FROM settlement_corrections ORDER BY created_at DESC LIMIT 100`)
        .all()) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    predictionId: String(r.prediction_id),
    ticketId: r.ticket_id ? String(r.ticket_id) : null,
    previousStatus: String(r.previous_status),
    newStatus: String(r.new_status),
    previousScore: r.previous_score ? String(r.previous_score) : null,
    newScore: r.new_score ? String(r.new_score) : null,
    reason: String(r.reason),
    actor: String(r.actor),
    createdAt: String(r.created_at),
  }));
}

function stableCanonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableCanonicalStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableCanonicalStringify(obj[k])}`).join(',')}}`;
}

export async function buildAndFreezeDailyImmutableReport(params: {
  dateKey: string;
  predictions: AnalyzedPrediction[];
  tickets: Stage4Ticket[];
  now?: Date;
}): Promise<{
  dateKey: string;
  reportHash: string;
  alreadyFinalized: boolean;
  finalizedAt: string;
  payload: Record<string, unknown>;
}> {
  const existingMem = memoryImmutableReports.get(params.dateKey);
  if (existingMem) {
    return {
      ...existingMem,
      alreadyFinalized: true,
    };
  }
  if (isPostgresConfigured()) {
    const row = (await db
      .prepare(`SELECT * FROM daily_immutable_reports WHERE date_key = ?`)
      .get(params.dateKey)) as Record<string, unknown> | undefined;
    if (row) {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(String(row.payload_json || '{}')) as Record<string, unknown>;
      } catch {
        payload = {};
      }
      const hydrated = {
        dateKey: String(row.date_key),
        reportHash: String(row.report_hash),
        finalizedAt: String(row.finalized_at),
        payload,
      };
      memoryImmutableReports.set(params.dateKey, hydrated);
      return { ...hydrated, alreadyFinalized: true };
    }
  }

  const published = params.predictions.filter((p) => p.decision === 'PUBLISHED');
  const ledger = computeUnitStakeLedger(
    published.map((p) => ({
      outcome:
        p.status === 'WON'
          ? 'WIN'
          : p.status === 'LOST'
            ? 'LOSS'
            : p.status === 'VOID'
              ? 'VOID'
              : p.status === 'PENDING'
                ? 'PENDING'
                : 'UNCONFIRMED',
      odds: p.odds,
    }))
  );

  const finalizedAt = (params.now ?? new Date()).toISOString();
  const payload: Record<string, unknown> = {
    dateKey: params.dateKey,
    timezone: 'Africa/Lagos',
    totalPredictions: params.predictions.length,
    totalPublished: published.length,
    ledger,
    ticketsSummary: params.tickets.map((t) => ({
      id: t.id,
      riskProfile: t.riskProfile,
      targetTier: t.targetTier,
      version: t.version,
      combinedOdds: t.combinedOdds,
      pCons: t.pCons ?? t.pJoint,
      evCons: t.evCons ?? t.expectedValue,
      bookingCode: t.bookingCode,
      bookingCodeStatus: t.bookingCodeStatus,
      settlementStatus: t.settlementStatus,
      legSetHash: t.legSetHash,
    })),
    predictionOutcomes: published.map((p) => ({
      id: p.id,
      fixture: p.fixture,
      market: p.market,
      selection: p.ourSelection,
      odds: p.odds,
      pCons: p.pCons ?? p.estimatedProbability,
      status: p.status,
      actualScore: p.actualScore,
    })),
  };

  const canonical = stableCanonicalStringify(payload);
  const reportHash = crypto.createHash('sha256').update(canonical).digest('hex');

  const record = { dateKey: params.dateKey, reportHash, payload, finalizedAt };
  memoryImmutableReports.set(params.dateKey, record);

  if (isPostgresConfigured()) {
    await db
      .prepare(
        `INSERT INTO daily_immutable_reports (date_key, report_hash, payload_json, finalized_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (date_key) DO NOTHING`
      )
      .run(params.dateKey, reportHash, canonical, finalizedAt);
  }

  await recordAuditEvent({
    eventType: 'DAILY_IMMUTABLE_REPORT_FROZEN',
    actor: 'system:reporter',
    reason: `Frozen daily Africa/Lagos immutable report for ${params.dateKey}.`,
    details: { dateKey: params.dateKey, reportHash },
  });

  return {
    ...record,
    alreadyFinalized: false,
  };
}

export async function getDailyImmutableReport(dateKey: string): Promise<{
  dateKey: string;
  reportHash: string;
  finalizedAt: string;
  payload: Record<string, unknown>;
} | null> {
  const mem = memoryImmutableReports.get(dateKey);
  if (mem) return mem;
  if (!isPostgresConfigured()) return null;
  const row = (await db
    .prepare(`SELECT * FROM daily_immutable_reports WHERE date_key = ?`)
    .get(dateKey)) as Record<string, unknown> | undefined;
  if (!row) return null;
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(String(row.payload_json || '{}')) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  const hydrated = {
    dateKey: String(row.date_key),
    reportHash: String(row.report_hash),
    finalizedAt: String(row.finalized_at),
    payload,
  };
  memoryImmutableReports.set(dateKey, hydrated);
  return hydrated;
}

export function mapOutcomeToPredictionStatus(outcome: ExtendedLegSettlementStatus): PredictionStatus {
  if (outcome === 'WIN' || outcome === 'HALF_WIN') return 'WON';
  if (outcome === 'LOSS' || outcome === 'HALF_LOSS') return 'LOST';
  if (outcome === 'VOID' || outcome === 'PUSH') return 'VOID';
  if (outcome === 'PENDING') return 'PENDING';
  return 'RESULT UNCONFIRMED';
}

export function extractLegOutcomeFromNotes(
  status: PredictionStatus,
  notes: string | null | undefined
): ExtendedLegSettlementStatus {
  const n = String(notes || '');
  const tag = n.match(/\[(WIN|HALF_WIN|PUSH|HALF_LOSS|LOSS|VOID)\]/);
  if (tag) {
    return tag[1] as ExtendedLegSettlementStatus;
  }
  if (status === 'WON') return 'WIN';
  if (status === 'LOST') return 'LOSS';
  if (status === 'VOID') return 'VOID';
  if (status === 'PENDING' || status === 'POSTPONED') return 'PENDING';
  return 'UNCONFIRMED';
}

export function settleStage4TicketsFromPredictionsInMemory(params: {
  tickets: Stage4Ticket[];
  predictionsById: Map<string, AnalyzedPrediction>;
  forceRecalculate?: boolean;
}): Array<{ ticketId: string; previousStatus: PredictionStatus; nextStatus: PredictionStatus; accResult: AccumulatorSettlementResult }> {
  const updates: Array<{
    ticketId: string;
    previousStatus: PredictionStatus;
    nextStatus: PredictionStatus;
    accResult: AccumulatorSettlementResult;
  }> = [];

  for (const ticket of params.tickets) {
    // Idempotency: once settled to terminal status (WON/LOST/VOID), do not alter unless explicitly forced
    if (!params.forceRecalculate && isFinalPredictionStatus(ticket.settlementStatus)) {
      continue;
    }
    const legInputs: AccumulatorSettlementInputLeg[] = ticket.legs.map((leg) => {
      const pred = params.predictionsById.get(leg.predictionId);
      const outcome: ExtendedLegSettlementStatus = pred
        ? extractLegOutcomeFromNotes(pred.status, pred.settlementNotes)
        : 'PENDING';
      return {
        legId: leg.id,
        odds: leg.odds,
        outcome,
      };
    });
    const accResult = settleMultiLegAccumulator(legInputs, 1);
    const nextStatus: PredictionStatus =
      accResult.ticketStatus === 'WON'
        ? 'WON'
        : accResult.ticketStatus === 'LOST'
          ? 'LOST'
          : accResult.ticketStatus === 'VOID'
            ? 'VOID'
            : 'PENDING';

    if (nextStatus !== ticket.settlementStatus) {
      updates.push({
        ticketId: ticket.id,
        previousStatus: ticket.settlementStatus,
        nextStatus,
        accResult,
      });
    }
  }
  return updates;
}

