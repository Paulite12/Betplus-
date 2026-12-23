import type {
  AnalyzedPrediction,
  CandidateEvaluationRecord,
  SportyBetApprovalStatus,
  SportyBetVerificationRecord,
  Stage4TargetTier,
  Stage4Ticket,
} from '../types/prediction';

const TIME_HHMM_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parses a Lagos (WAT, UTC+1) HH:mm start time or ISO timestamp into epoch ms.
 * Returns null when the input cannot be parsed reliably.
 */
export function parseLagosKickoffMs(dateKey: string, startTime: string | null | undefined): number | null {
  const raw = (startTime ?? '').trim();
  if (!raw) return null;

  const hhmm = TIME_HHMM_RE.exec(raw);
  if (hhmm && DATE_KEY_RE.test(dateKey)) {
    const hours = Number(hhmm[1]);
    const minutes = Number(hhmm[2]);
    const seconds = hhmm[3] ? Number(hhmm[3]) : 0;
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) {
      return null;
    }
    const hh = String(hours).padStart(2, '0');
    const mm = String(minutes).padStart(2, '0');
    const ss = String(seconds).padStart(2, '0');
    const parsed = Date.parse(`${dateKey}T${hh}:${mm}:${ss}+01:00`);
    return Number.isFinite(parsed) ? parsed : null;
  }

  const isoMs = Date.parse(raw);
  return Number.isFinite(isoMs) ? isoMs : null;
}

export function isKickoffPassed(
  dateKey: string,
  startTime: string | null | undefined,
  now: Date = new Date()
): boolean {
  const ms = parseLagosKickoffMs(dateKey, startTime);
  if (ms === null) return false;
  return ms <= now.getTime();
}

export interface TicketKickoffStatus {
  hasStartedLeg: boolean;
  isExpiredCode: boolean;
  earliestStartedTime: string | null;
  startedLegCount: number;
  reason: string | null;
}

/**
 * Evaluates whether a Stage 4 ticket has any leg whose kickoff has passed
 * or an already-expired booking code.
 */
export function getTicketKickoffStatus(
  ticket: Pick<Stage4Ticket, 'dateKey' | 'bookingCodeStatus' | 'legs'>,
  fallbackDateKey: string,
  now: Date = new Date()
): TicketKickoffStatus {
  const dateKey = DATE_KEY_RE.test(ticket.dateKey) ? ticket.dateKey : fallbackDateKey;
  const isExpiredCode = ticket.bookingCodeStatus === 'EXPIRED';

  let startedLegCount = 0;
  let earliestMs = Number.POSITIVE_INFINITY;
  let earliestLabel: string | null = null;

  for (const leg of ticket.legs) {
    const ms = parseLagosKickoffMs(dateKey, leg.startTime);
    if (ms !== null && ms <= now.getTime()) {
      startedLegCount += 1;
      if (ms < earliestMs) {
        earliestMs = ms;
        earliestLabel = leg.startTime;
      }
    }
  }

  const hasStartedLeg = startedLegCount > 0;
  let reason: string | null = null;
  if (hasStartedLeg) {
    reason =
      startedLegCount === ticket.legs.length
        ? `All ${startedLegCount} leg(s) have already kicked off (earliest ${earliestLabel} WAT) — approval closed.`
        : `${startedLegCount} of ${ticket.legs.length} leg(s) have already kicked off (earliest ${earliestLabel} WAT) — approval closed.`;
  } else if (isExpiredCode) {
    reason = 'Booking code expired after kickoff — rebuild matrix for upcoming matches.';
  }

  return {
    hasStartedLeg,
    isExpiredCode,
    earliestStartedTime: earliestLabel,
    startedLegCount,
    reason,
  };
}

export type CandidateApprovalBucket =
  | 'APPROVABLE'
  | 'ALREADY_APPROVED'
  | 'KICKED_OFF'
  | 'NEGATIVE_EV'
  | 'INELIGIBLE';

export interface CandidateApprovalBreakdown {
  bucket: CandidateApprovalBucket;
  reason: string;
}

export function classifyCandidateForBulkApproval(params: {
  verification: SportyBetVerificationRecord;
  prediction?: AnalyzedPrediction;
  evaluation?: CandidateEvaluationRecord;
  approvalStatus: SportyBetApprovalStatus;
  dateKey: string;
  now?: Date;
}): CandidateApprovalBreakdown {
  const { verification, prediction, evaluation, approvalStatus, dateKey } = params;
  const now = params.now ?? new Date();

  if (approvalStatus === 'APPROVED') {
    return { bucket: 'ALREADY_APPROVED', reason: 'Already approved.' };
  }

  const startTime = verification.sportybetStartTime ?? verification.startTime;
  const kickedOff = isKickoffPassed(dateKey, startTime, now);

  if (evaluation) {
    if (evaluation.disposition !== 'RETAINED') {
      const ev = evaluation.evCons;
      if (ev !== null && ev < 0) {
        return {
          bucket: 'NEGATIVE_EV',
          reason: `Negative live EV (${(ev * 100).toFixed(1)}%).`,
        };
      }
      return {
        bucket: 'INELIGIBLE',
        reason: evaluation.explanation || evaluation.disposition,
      };
    }
    if ((evaluation.evCons ?? -1) < 0) {
      return {
        bucket: 'NEGATIVE_EV',
        reason: `Negative live EV (${((evaluation.evCons ?? 0) * 100).toFixed(1)}%).`,
      };
    }
    if (kickedOff) {
      return {
        bucket: 'KICKED_OFF',
        reason: `Kickoff passed (${startTime} WAT).`,
      };
    }
    return { bucket: 'APPROVABLE', reason: 'Retained with positive live EV.' };
  }

  if (!prediction || verification.sportybetOdds === null) {
    return { bucket: 'INELIGIBLE', reason: 'Missing prediction or live SportyBet odds.' };
  }
  const liveEv = prediction.estimatedProbability * verification.sportybetOdds - 1;
  if (liveEv < 0) {
    return { bucket: 'NEGATIVE_EV', reason: `Negative live EV (${(liveEv * 100).toFixed(1)}%).` };
  }
  if (prediction.estimatedProbability < 0.56) {
    return { bucket: 'INELIGIBLE', reason: 'Below minimum probability floor (56%).' };
  }
  if (kickedOff) {
    return { bucket: 'KICKED_OFF', reason: `Kickoff passed (${startTime} WAT).` };
  }
  return { bucket: 'APPROVABLE', reason: 'Positive live EV.' };
}

export interface ApprovableQueueSummary {
  approvable: SportyBetVerificationRecord[];
  alreadyApprovedCount: number;
  kickedOffCount: number;
  negativeEvCount: number;
  ineligibleCount: number;
  emptyMessage: string;
}

export function summarizeApprovableCandidates(params: {
  verifiedCandidates: SportyBetVerificationRecord[];
  predById: Map<string, AnalyzedPrediction>;
  evalByPredId: Map<string, CandidateEvaluationRecord>;
  getApprovalStatus: (predictionId: string) => SportyBetApprovalStatus;
  dateKey: string;
  now?: Date;
}): ApprovableQueueSummary {
  const approvable: SportyBetVerificationRecord[] = [];
  let alreadyApprovedCount = 0;
  let kickedOffCount = 0;
  let negativeEvCount = 0;
  let ineligibleCount = 0;

  for (const v of params.verifiedCandidates) {
    const info = classifyCandidateForBulkApproval({
      verification: v,
      prediction: params.predById.get(v.predictionId),
      evaluation: params.evalByPredId.get(v.predictionId),
      approvalStatus: params.getApprovalStatus(v.predictionId),
      dateKey: params.dateKey,
      now: params.now,
    });
    if (info.bucket === 'APPROVABLE') approvable.push(v);
    else if (info.bucket === 'ALREADY_APPROVED') alreadyApprovedCount += 1;
    else if (info.bucket === 'KICKED_OFF') kickedOffCount += 1;
    else if (info.bucket === 'NEGATIVE_EV') negativeEvCount += 1;
    else ineligibleCount += 1;
  }

  const parts: string[] = [];
  if (alreadyApprovedCount > 0) parts.push(`${alreadyApprovedCount} already approved`);
  if (kickedOffCount > 0) parts.push(`${kickedOffCount} already kicked off`);
  if (negativeEvCount > 0) parts.push(`${negativeEvCount} negative EV`);
  if (ineligibleCount > 0) parts.push(`${ineligibleCount} ineligible`);

  const emptyMessage =
    parts.length > 0
      ? `No new positive-EV picks can be approved right now (${parts.join(' · ')}).`
      : 'No verified positive-EV picks available to approve for this date.';

  return {
    approvable,
    alreadyApprovedCount,
    kickedOffCount,
    negativeEvCount,
    ineligibleCount,
    emptyMessage,
  };
}

/**
 * Single source of truth: Bet Slips shows strictly APPROVED Stage 4 tickets.
 */
export function selectApprovedBetSlipTickets(
  stage4Tickets: Stage4Ticket[],
  activeTier: 'ALL' | Stage4TargetTier = 'ALL'
): Stage4Ticket[] {
  const approved = stage4Tickets.filter(
    (t) => t.approvalStatus === 'APPROVED' && t.legs.length > 0
  );
  if (activeTier === 'ALL') return approved;
  return approved.filter((t) => t.targetTier === activeTier);
}

export interface DeskBetSlipItem {
  ticket: Stage4Ticket;
  isAutoBuilt: boolean;
  alsoCovers: string[];
}

function getTicketLegDedupKey(t: Stage4Ticket): string {
  if (t.legSetHash && t.legSetHash.trim().length > 0) return t.legSetHash;
  return t.legs
    .map((l) => `${l.predictionId}:${l.selection}`)
    .sort()
    .join('|');
}

function rankTicketForSlipDedup(t: Stage4Ticket): number {
  let score = 0;
  if (t.approvalStatus === 'APPROVED') score += 1000;
  if (t.status === 'READY') score += 200;
  else if (t.status === 'SHORTFALL') score += 100;
  if (t.bookingCode && (t.bookingCodeStatus === 'VERIFIED' || t.bookingCodeStatus === 'GENERATED')) {
    score += 40;
  }
  if (t.targetTier === 'MAX_REASONABLE') score += 15;
  else if (t.targetTier === 'TWO_ODDS') score += 12;
  else if (t.targetTier === 'THREE_TO_SEVEN_ODDS') score += 9;
  else score += 6;
  if (t.riskProfile === 'LOW_RISK') score += 3;
  else if (t.riskProfile === 'MODERATE_RISK') score += 2;
  else score += 1;
  return score;
}

function formatDeskTicketShortLabel(t: Stage4Ticket): string {
  const tierShort: Record<Stage4TargetTier, string> = {
    TWO_ODDS: '2 Odds',
    THREE_TO_SEVEN_ODDS: '3–7 Odds',
    TEN_ODDS: '10 Odds',
    MAX_REASONABLE: 'Max Reasonable',
  };
  return `${formatRiskProfileLabel(t.riskProfile)} · ${tierShort[t.targetTier]}`;
}

/**
 * Automatically turns every non-empty built Desk ticket (READY or SHORTFALL,
 * excluding REJECTED/UNAVAILABLE) into a ready-to-use Bet Slip without faking
 * explicit human approval. In the ALL view, identical leg sets are collapsed
 * into a single slip with `alsoCovers` showing any duplicate risk/tier slots.
 */
export function selectAutoBuiltDeskBetSlips(
  stage4Tickets: Stage4Ticket[],
  activeTier: 'ALL' | Stage4TargetTier = 'ALL'
): DeskBetSlipItem[] {
  const eligible = stage4Tickets.filter(
    (t) =>
      t.legs.length > 0 &&
      t.approvalStatus !== 'REJECTED' &&
      (t.status === 'READY' || t.status === 'SHORTFALL')
  );
  const scoped =
    activeTier === 'ALL' ? eligible : eligible.filter((t) => t.targetTier === activeTier);

  const grouped = new Map<string, Stage4Ticket[]>();
  for (const t of scoped) {
    const key = getTicketLegDedupKey(t);
    const list = grouped.get(key) ?? [];
    list.push(t);
    grouped.set(key, list);
  }

  const items: DeskBetSlipItem[] = [];
  for (const group of grouped.values()) {
    const ordered = [...group].sort(
      (a, b) => rankTicketForSlipDedup(b) - rankTicketForSlipDedup(a)
    );
    const primary = ordered[0];
    const alsoCovers = Array.from(
      new Set(ordered.slice(1).map((t) => formatDeskTicketShortLabel(t)))
    );
    items.push({
      ticket: primary,
      isAutoBuilt: primary.approvalStatus !== 'APPROVED',
      alsoCovers,
    });
  }

  return items.sort((a, b) => {
    const approvedDelta =
      (b.ticket.approvalStatus === 'APPROVED' ? 1 : 0) -
      (a.ticket.approvalStatus === 'APPROVED' ? 1 : 0);
    if (approvedDelta !== 0) return approvedDelta;

    const readyDelta =
      (b.ticket.status === 'READY' ? 1 : 0) - (a.ticket.status === 'READY' ? 1 : 0);
    if (readyDelta !== 0) return readyDelta;

    const hasCodeA =
      a.ticket.bookingCode &&
      (a.ticket.bookingCodeStatus === 'VERIFIED' || a.ticket.bookingCodeStatus === 'GENERATED')
        ? 1
        : 0;
    const hasCodeB =
      b.ticket.bookingCode &&
      (b.ticket.bookingCodeStatus === 'VERIFIED' || b.ticket.bookingCodeStatus === 'GENERATED')
        ? 1
        : 0;
    if (hasCodeB !== hasCodeA) return hasCodeB - hasCodeA;

    const retA = a.ticket.expectedReturnPer100 ?? (1 + a.ticket.expectedValue) * 100;
    const retB = b.ticket.expectedReturnPer100 ?? (1 + b.ticket.expectedValue) * 100;
    if (retB !== retA) return retB - retA;

    return b.ticket.combinedOdds - a.ticket.combinedOdds;
  });
}

export function formatRiskProfileLabel(profile: Stage4Ticket['riskProfile']): string {
  if (profile === 'LOW_RISK') return 'Low Risk';
  if (profile === 'MODERATE_RISK') return 'Moderate Risk';
  return 'Calculated Risk';
}
