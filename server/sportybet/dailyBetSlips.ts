import crypto from 'node:crypto';
import type {
  AnalyzedPrediction,
  OddsSnapshotRecord,
  SportyBetVerificationRecord,
  Stage4RiskProfile,
  Stage4TargetTier,
  Stage4Ticket,
  Stage4TicketLeg,
} from '../../src/types/prediction';
import {
  getLagosDateKey,
  getLagosTimeMinutes,
  isFixtureAlreadyStarted,
} from '../logic/marketMath';
import { hasConfirmedResultTracking } from '../engine/supportedLane';
import { ACTIVE_POLICY_VERSION } from '../engine/eligibilityService';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import { computeLegSetHash } from './ticketEngine';

export const MAX_DAILY_SLIP_EVENT_EXPOSURE = 2;
export const MIN_DAILY_SLIP_ODDS = 1.05;
export const JACKPOT_STAKE_NGN = 100;
export const BIG_ODDS_MAX_LEGS_CAP = 35;

export type DailySlipTierKey =
  | 'DAILY_BEST_SELECTION'
  | 'DAILY_TWO_ODDS'
  | 'DAILY_THREE_TO_FIVE_ODDS'
  | 'DAILY_TEN_ODDS'
  | 'DAILY_MAXIMUM_ODDS'
  | 'DAILY_HUNDRED_ODDS'
  | 'DAILY_JACKPOT';

export interface BigOddsReleaseGate {
  /** Minimum number of distinct qualifying legs required before releasing the ticket. */
  minLegs: number;
  /** Minimum average per-leg win probability required across the ticket. */
  minAvgProb: number;
  /** Maximum average bookmaker margin allowed across legs with known margin. */
  maxAvgMargin: number;
  /** Require combinedOdds >= spec.minOdds so fake tiny-odds "100x / Jackpot" slips never emit. */
  requireTargetOdds: boolean;
}

export interface DailySlipSpec {
  tierKey: DailySlipTierKey;
  label: string;
  riskProfile: Stage4RiskProfile;
  minOdds: number;
  maxOdds: number;
  maxLegs: number;
  preferredMinProb: number;
  fallbackMinProb: number;
  /** Preferred per-leg bookmaker margin ceiling for Pass 1 (quality-first). */
  preferredMaxMargin: number;
  /** Hard per-leg bookmaker margin ceiling even during Pass 2 fallback (keeps out high-vig traps). */
  hardMaxMargin: number;
  /** Optional probability floor used only when extending Maximum Odds past minOdds. */
  extensionMinProb?: number;
  /** Optional margin ceiling used only when extending Maximum Odds past minOdds. */
  extensionMaxMargin?: number;
  minLegOdds: number;
  maxLegOdds: number;
  description: string;
  /** True for big-odds / ₦100 jackpot slips built on their own distinct-match lane. */
  isBigOddsLane?: boolean;
  /** Optional evidence-based release gate; when not met, ticket stands down as UNAVAILABLE. */
  releaseGate?: BigOddsReleaseGate;
}

export const DAILY_SLIP_SPECS: DailySlipSpec[] = [
  {
    tierKey: 'DAILY_BEST_SELECTION',
    label: 'Best Selection',
    riskProfile: 'LOW_RISK',
    minOdds: 1.12,
    maxOdds: 2.0,
    maxLegs: 2,
    preferredMinProb: 0.65,
    fallbackMinProb: 0.55,
    preferredMaxMargin: 0.075,
    hardMaxMargin: 0.09,
    minLegOdds: 1.12,
    maxLegOdds: 1.85,
    description: 'Strongest high-probability, low-margin pick (or tight pair) for the day.',
  },
  {
    tierKey: 'DAILY_TWO_ODDS',
    label: '2 Odds',
    riskProfile: 'LOW_RISK',
    minOdds: 1.75,
    maxOdds: 2.5,
    maxLegs: 3,
    preferredMinProb: 0.58,
    fallbackMinProb: 0.48,
    preferredMaxMargin: 0.075,
    hardMaxMargin: 0.09,
    minLegOdds: 1.12,
    maxLegOdds: 2.1,
    description: 'Balanced 2-odds target built from distinct low-margin verified fixtures.',
  },
  {
    tierKey: 'DAILY_THREE_TO_FIVE_ODDS',
    label: '3–5 Odds',
    riskProfile: 'MODERATE_RISK',
    minOdds: 3.0,
    maxOdds: 5.5,
    maxLegs: 4,
    preferredMinProb: 0.52,
    fallbackMinProb: 0.42,
    preferredMaxMargin: 0.075,
    hardMaxMargin: 0.09,
    minLegOdds: 1.14,
    maxLegOdds: 2.4,
    description: 'Moderate-risk 3–5 odds accumulator shuffled across unused low-margin games first.',
  },
  {
    tierKey: 'DAILY_TEN_ODDS',
    label: '10 Odds',
    riskProfile: 'MODERATE_RISK',
    minOdds: 8.5,
    maxOdds: 13.5,
    maxLegs: 7,
    preferredMinProb: 0.46,
    fallbackMinProb: 0.36,
    preferredMaxMargin: 0.075,
    hardMaxMargin: 0.088,
    minLegOdds: 1.15,
    maxLegOdds: 2.8,
    description: 'Diversified 10-odds accumulator capped at 2 cashout appearances per fixture, excluding high-vig markets.',
  },
  {
    tierKey: 'DAILY_MAXIMUM_ODDS',
    label: 'Maximum Odds',
    riskProfile: 'MODERATE_RISK',
    minOdds: 10.0,
    maxOdds: 100000.0,
    maxLegs: BIG_ODDS_MAX_LEGS_CAP,
    preferredMinProb: 0.56,
    fallbackMinProb: 0.3,
    preferredMaxMargin: 0.075,
    hardMaxMargin: 0.085,
    extensionMinProb: 0.55,
    extensionMaxMargin: 0.078,
    minLegOdds: 1.15,
    maxLegOdds: 3.0,
    description: 'High-probability accumulator that prioritizes the strongest low-margin picks first and only extends beyond 10x with high-probability (≥55%) matches.',
  },
  {
    tierKey: 'DAILY_HUNDRED_ODDS',
    label: '100 Odds',
    riskProfile: 'CALCULATED_RISK',
    minOdds: 75.0,
    maxOdds: 180.0,
    maxLegs: 18,
    preferredMinProb: 0.48,
    fallbackMinProb: 0.3,
    preferredMaxMargin: 0.075,
    hardMaxMargin: 0.085,
    minLegOdds: 1.2,
    maxLegOdds: 3.0,
    isBigOddsLane: true,
    releaseGate: {
      minLegs: 8,
      minAvgProb: 0.5,
      maxAvgMargin: 0.076,
      requireTargetOdds: true,
    },
    description: 'Released only when enough high-probability, low-margin verified matches exist to genuinely build ~100 odds without forcing weak picks.',
  },
  {
    tierKey: 'DAILY_JACKPOT',
    label: '₦100 Jackpot',
    riskProfile: 'CALCULATED_RISK',
    minOdds: 10000.0,
    maxOdds: 500000.0,
    maxLegs: BIG_ODDS_MAX_LEGS_CAP,
    preferredMinProb: 0.44,
    fallbackMinProb: 0.3,
    preferredMaxMargin: 0.075,
    hardMaxMargin: 0.085,
    minLegOdds: 1.25,
    maxLegOdds: 3.2,
    isBigOddsLane: true,
    releaseGate: {
      minLegs: 16,
      minAvgProb: 0.48,
      maxAvgMargin: 0.076,
      requireTargetOdds: true,
    },
    description: 'Small-stake ₦100 jackpot released only when the day offers a deep slate of qualified, low-margin matches (never forced to ₦1M+ or released on weak slates).',
  },
];

export const DAILY_BIG_ODDS_TIER_KEYS: ReadonlySet<string> = new Set(
  DAILY_SLIP_SPECS.filter((s) => s.isBigOddsLane).map((s) => s.tierKey)
);

export function formatNgnCompact(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '₦0';
  if (amount >= 1_000_000) return `₦${(amount / 1_000_000).toFixed(2)}M`;
  return `₦${Math.round(amount).toLocaleString('en-NG')}`;
}

export const DAILY_SLIP_TIER_KEYS: ReadonlySet<string> = new Set(
  DAILY_SLIP_SPECS.map((s) => s.tierKey)
);

export function isDailyAutoSlipTicket(ticket: Pick<Stage4Ticket, 'targetTier' | 'id'>): boolean {
  return (
    DAILY_SLIP_TIER_KEYS.has(String(ticket.targetTier)) ||
    ticket.id.startsWith('daily_')
  );
}

interface PoolCandidate {
  prediction: AnalyzedPrediction;
  verification: SportyBetVerificationRecord;
  snapshotId: string;
  eventKey: string;
  odds: number;
  pRaw: number;
  pCons: number;
  marketMargin: number | null;
  expectedReturnPer100: number;
  resultsTrackingAvailable: boolean;
  isMarketBased: boolean;
}

export function getNormalizedDailyEventKey(
  v: { sportybetEventId?: string | null; fixture?: string | null },
  p?: Pick<AnalyzedPrediction, 'homeTeam' | 'awayTeam'>
): string {
  if (v.sportybetEventId && v.sportybetEventId.trim().length > 0) {
    return v.sportybetEventId.trim();
  }
  const raw = (v.fixture || `${p?.homeTeam ?? ''} vs ${p?.awayTeam ?? ''}`)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return `fixture:${raw}`;
}

function getNormalizedEventKey(
  v: SportyBetVerificationRecord,
  p?: AnalyzedPrediction
): string {
  return getNormalizedDailyEventKey(v, p);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/** Keeps tiny jackpot probabilities accurate instead of rounding to 0. */
function roundProb(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n >= 0.005) return round4(n);
  return Math.round(n * 1_000_000) / 1_000_000;
}

function buildDeterministicTicketId(dateKey: string, tierKey: DailySlipTierKey): string {
  const hash = crypto
    .createHash('sha256')
    .update(`daily_auto::${dateKey}::${tierKey}`)
    .digest('hex')
    .slice(0, 12);
  return `daily_${hash}`;
}

/**
 * Deterministic shuffle jitter in [-6, +6] per (dateKey, tierKey, eventKey)
 * so equally strong fixtures rotate cleanly across tickets instead of clustering.
 */
function deterministicShuffleJitter(dateKey: string, tierKey: string, eventKey: string): number {
  const hash = crypto
    .createHash('sha256')
    .update(`${dateKey}::${tierKey}::${eventKey}`)
    .digest();
  // Map first 2 bytes (0..65535) linearly to [-6, +6]
  const u = hash.readUInt16BE(0) / 65535;
  return (u * 2 - 1) * 6;
}

function scoreCandidateForSlip(
  cand: PoolCandidate,
  spec: DailySlipSpec,
  cashoutExposure: number,
  currentOdds: number,
  context: {
    dateKey: string;
    totalExposure: number;
    chosenSports: Map<string, number>;
    chosenCompetitions: Map<string, number>;
  }
): number {
  const isBig = Boolean(spec.isBigOddsLane);
  // Share games evenly across ALL 7 tickets: strictly prefer unused games first
  // (exposure 0 >> 1 >> 2 >> ...) so one upset cannot wipe out many tickets.
  let score = -context.totalExposure * 120 - cashoutExposure * 60;
  // Reward expected return per 100 staked (less bookmaker vigorish = better)
  score += (cand.expectedReturnPer100 - 80) * 1.2;
  // Reward lower market margin directly
  if (cand.marketMargin !== null) {
    score -= cand.marketMargin * 90;
  }
  // Apply serious probability-first discipline across ALL slips, including 100 Odds & Jackpot.
  // Never inflate raw long-shot odds blindly; allow only a modest efficiency-weighted tie-breaker
  // inside reasonable odds when hit probability and bookmaker margin are solid.
  if (isBig) {
    score += cand.pRaw * 28;
    const qualityBand =
      cand.pRaw >= 0.45 &&
      (cand.marketMargin === null || cand.marketMargin <= 0.08) &&
      cand.odds >= 1.3 &&
      cand.odds <= 2.6;
    if (qualityBand) {
      score += Math.min(cand.odds - 1.2, 1.0) * 4;
    }
  } else if (spec.tierKey === 'DAILY_BEST_SELECTION' || spec.tierKey === 'DAILY_TWO_ODDS') {
    score += cand.pRaw * 30;
  } else if (spec.tierKey === 'DAILY_MAXIMUM_ODDS') {
    // Strongly prioritize high-probability picks on Maximum Odds rather than chasing higher odds
    score += cand.pRaw * 34;
    if (cand.marketMargin === null || cand.marketMargin <= 0.08) {
      if (cand.pRaw >= 0.62) score += 10;
      else if (cand.pRaw >= 0.55) score += 5;
    }
  } else {
    score += cand.pRaw * 16;
  }
  // Mild sport balance nudge once a slip already has multiple legs
  if (context.chosenSports.size > 0) {
    const sportKey = cand.prediction.sport.toLowerCase().trim();
    const existingForSport = context.chosenSports.get(sportKey) ?? 0;
    if (existingForSport === 0) score += 4;
  }
  // Correlation check: avoid stacking too many fixtures from the same league into one slip
  const compKey = (cand.prediction.competition || cand.verification.competition || '').toLowerCase().trim();
  if (compKey.length > 0 && compKey !== 'general') {
    const existingForComp = context.chosenCompetitions.get(compKey) ?? 0;
    if (existingForComp >= 2) {
      score -= 22 * (existingForComp - 1);
    }
  }
  // Smart accuracy-odds sweet spot: 1.25–1.95 odds, margin <= 8%, hit prob >= 50%.
  const inSweetSpot =
    cand.odds >= 1.25 &&
    cand.odds <= 1.95 &&
    cand.pRaw >= 0.5 &&
    (cand.marketMargin === null || cand.marketMargin <= 0.08);
  if (inSweetSpot) {
    score += isBig ? 8 : spec.tierKey === 'DAILY_BEST_SELECTION' ? 3 : 8;
  }
  // Slight nudge toward picks that help hit the slip target cleanly without over-shooting
  const remainingRatio = spec.minOdds / Math.max(1, currentOdds);
  if (remainingRatio > 1.0 && cand.odds >= 1.18 && cand.odds <= Math.max(2.2, remainingRatio * 1.15)) {
    score += 4;
  }
  // Slightly prefer games with confirmed automated result settlement
  if (cand.resultsTrackingAvailable) {
    score += 3;
  }
  // Deterministic shuffling among comparable games (never shuffles Best Selection)
  if (spec.tierKey !== 'DAILY_BEST_SELECTION') {
    score += deterministicShuffleJitter(context.dateKey, spec.tierKey, cand.eventKey);
  }
  return score;
}

function buildLegsFromCandidates(
  ticketId: string,
  chosen: PoolCandidate[]
): Stage4TicketLeg[] {
  return chosen.map((c, idx) => {
    const legId = crypto
      .createHash('sha256')
      .update(`${ticketId}::${c.prediction.id}::${idx + 1}`)
      .digest('hex')
      .slice(0, 16);
    const trackingAvailable = c.resultsTrackingAvailable;
    const lossRate = round4(Math.max(0, 1 - c.pCons));
    return {
      id: legId,
      ticketId,
      legOrder: idx + 1,
      predictionId: c.prediction.id,
      predictionRevision: c.prediction.revision ?? 1,
      sport: c.prediction.sport,
      competition: c.prediction.competition,
      fixture: c.verification.fixture || `${c.prediction.homeTeam} vs ${c.prediction.awayTeam}`,
      startTime: c.verification.startTime || c.prediction.startTime,
      market: c.prediction.market,
      selection: c.prediction.ourSelection,
      pRaw: round4(c.pRaw),
      pCons: round4(c.pCons),
      odds: round2(c.odds),
      oddsSnapshotId: c.snapshotId,
      sportybetEventId: c.verification.sportybetEventId ?? '',
      sportybetMarketId: c.verification.sportybetMarketId ?? '',
      sportybetSpecifier: c.verification.sportybetSpecifier ?? '',
      sportybetOutcomeId: c.verification.sportybetOutcomeId ?? '',
      correlationGroup: `${c.eventKey}`,
      legExplanation: c.isMarketBased
        ? `Market-based verified SportyBet price @ ${c.odds.toFixed(2)} (E[Return] ${c.expectedReturnPer100.toFixed(1)}/100${c.marketMargin !== null ? `, margin ${(c.marketMargin * 100).toFixed(2)}%` : ''}).`
        : `Verified SportyBet pick @ ${c.odds.toFixed(2)} (E[Return] ${c.expectedReturnPer100.toFixed(1)}/100).`,
      lane: c.isMarketBased ? 'SUPPORTED' : 'VALUE',
      laneLabel: c.isMarketBased
        ? 'Supported (market-based, not independent)'
        : 'Value',
      probabilitySource: c.isMarketBased ? 'MARKET_BASED' : 'MODEL_ONLY',
      expectedLossRate: lossRate,
      marketMargin: c.marketMargin,
      expectedReturnPer100: round2(c.expectedReturnPer100),
      deVigMethod: c.verification.deVigMethod ?? null,
      resultsTrackingAvailable: trackingAvailable,
      resultsTrackingNote: trackingAvailable ? null : 'results tracking not yet available',
    };
  });
}

export interface EventExposureEntry {
  eventKey: string;
  fixture: string;
  count: number;
  slipTiers: string[];
}

export interface BuildDailyFiveSlipsResult {
  tickets: Stage4Ticket[];
  eventExposure: EventExposureEntry[];
  maxExposureObserved: number;
  maxTotalExposureObserved: number;
  eligibleUniqueEvents: number;
}

/**
 * Automatically builds the 5 daily SportyBet Bet Slips from verified Desk predictions,
 * enforcing a hard cap so no single match appears in more than `maxEventExposure` slips
 * (default: 2) and preferring unused games first so one upset cannot wipe out multiple slips.
 */
export function buildDailyFiveSlips(params: {
  dateKey: string;
  verifications: SportyBetVerificationRecord[];
  predictions: AnalyzedPrediction[];
  snapshots?: Map<string, OddsSnapshotRecord>;
  maxSelectionsCap?: number;
  maxEventExposure?: number;
  /** Exposure already locked inside protected/booked cashout daily slips for this date. */
  seedCashoutExposure?: Map<string, number>;
  /** Exposure already locked inside ALL protected/booked daily slips (including big-odds) for this date. */
  seedAllSlipExposure?: Map<string, number>;
  /** Daily tier keys that already have protected booked/settled tickets and should not be regenerated. */
  protectedTierKeys?: ReadonlySet<string>;
  now?: Date;
}): BuildDailyFiveSlipsResult {
  const now = params.now ?? new Date();
  const nowDateKey = getLagosDateKey(now);
  const nowMinutes = getLagosTimeMinutes(now);
  const maxExposure = Math.max(1, params.maxEventExposure ?? MAX_DAILY_SLIP_EVENT_EXPOSURE);
  const cap = Math.max(1, params.maxSelectionsCap ?? 12);

  const predMap = new Map(params.predictions.map((p) => [p.id, p]));
  const bestByEvent = new Map<string, PoolCandidate>();
  const bestBigOddsByEvent = new Map<string, PoolCandidate>();

  for (const v of params.verifications) {
    if (v.availabilityStatus !== 'VERIFIED' && v.availabilityStatus !== 'ODDS_CHANGED') {
      continue;
    }
    if (!v.sportybetEventId || !v.sportybetMarketId || !v.sportybetOutcomeId) {
      continue;
    }
    const odds = Number(v.sportybetOdds ?? 0);
    if (!Number.isFinite(odds) || odds < MIN_DAILY_SLIP_ODDS) {
      continue;
    }
    const pred = predMap.get(v.predictionId);
    if (!pred) continue;
    if (pred.decision === 'REJECTED' || pred.confidence === 'REJECTED' || pred.confidence === 'HIGH RISK') {
      continue;
    }
    const startTime = v.startTime || pred.startTime;
    if (isFixtureAlreadyStarted(params.dateKey, startTime, nowDateKey, nowMinutes, 0)) {
      continue;
    }

    const pRaw =
      typeof v.marketProbability === 'number' && v.marketProbability > 0 && v.marketProbability < 1
        ? v.marketProbability
        : Math.min(0.95, Math.max(0.05, 1 / odds * 0.93));
    const pCons =
      typeof v.marketPCons === 'number' && v.marketPCons > 0 && v.marketPCons < 1
        ? v.marketPCons
        : Math.max(0.01, pRaw - 0.04);
    const margin =
      typeof v.marketMargin === 'number' && Number.isFinite(v.marketMargin)
        ? v.marketMargin
        : null;
    const expectedReturnPer100 =
      typeof v.expectedReturnPer100 === 'number' && Number.isFinite(v.expectedReturnPer100)
        ? v.expectedReturnPer100
        : round2(pRaw * odds * 100);
    const snap = params.snapshots?.get(pred.id);
    const isMarketBased = pred.decision !== 'PUBLISHED';
    const trackingAvailable = hasConfirmedResultTracking(
      pred.sport,
      pred.market,
      pred.ourSelection
    );
    const eventKey = getNormalizedEventKey(v, pred);

    const cand: PoolCandidate = {
      prediction: pred,
      verification: v,
      snapshotId: snap?.id ?? v.id ?? '',
      eventKey,
      odds,
      pRaw,
      pCons,
      marketMargin: margin,
      expectedReturnPer100,
      resultsTrackingAvailable: trackingAvailable,
      isMarketBased,
    };

    const existing = bestByEvent.get(eventKey);
    if (!existing) {
      bestByEvent.set(eventKey, cand);
    } else {
      // Keep the single strongest, highest-probability verified pick per match
      const scoreSafe = (c: PoolCandidate) => c.expectedReturnPer100 + c.pRaw * 20;
      if (scoreSafe(cand) > scoreSafe(existing)) {
        bestByEvent.set(eventKey, cand);
      }
    }

    // For Big Odds & ₦100 Jackpot, prefer the strongest *higher-odds* verified pick
    // per match that still keeps reasonable accuracy and controlled margin.
    const existingBig = bestBigOddsByEvent.get(eventKey);
    if (!existingBig) {
      bestBigOddsByEvent.set(eventKey, cand);
    } else {
      const scoreBig = (c: PoolCandidate) => {
        const marginPenalty = c.marketMargin !== null ? c.marketMargin * 90 : 5;
        const probScore =
          c.pRaw >= 0.45 ? c.pRaw * 30 : c.pRaw >= 0.36 ? c.pRaw * 18 : c.pRaw * 6;
        // Modest efficiency-weighted nudge only inside solid probability & margin bounds
        // (replaces the old raw long-shot bonus that rewarded up to +39 pts solely for higher odds).
        const efficiencyMultiplier =
          c.odds >= 1.3 &&
          c.odds <= 2.6 &&
          c.pRaw >= 0.45 &&
          (c.marketMargin === null || c.marketMargin <= 0.08)
            ? Math.min(c.odds - 1.2, 1.0) * 6
            : 0;
        const sweetSpot =
          c.odds >= 1.25 &&
          c.odds <= 1.95 &&
          c.pRaw >= 0.5 &&
          (c.marketMargin === null || c.marketMargin <= 0.08)
            ? 8
            : 0;
        return (
          (c.expectedReturnPer100 - 80) * 1.2 +
          probScore +
          efficiencyMultiplier +
          sweetSpot -
          marginPenalty
        );
      };
      if (scoreBig(cand) > scoreBig(existingBig)) {
        bestBigOddsByEvent.set(eventKey, cand);
      }
    }
  }

  const pool = Array.from(bestByEvent.values());
  const bigOddsPool = Array.from(bestBigOddsByEvent.values());
  const eventExposureCount = new Map<string, number>(params.seedCashoutExposure ?? []);
  const allSlipExposureCount = new Map<string, number>(params.seedAllSlipExposure ?? []);
  const eventExposureTiers = new Map<string, string[]>();
  const eventFixtureName = new Map<string, string>();
  const usedLegSets = new Set<string>();
  const tickets: Stage4Ticket[] = [];

  for (const spec of DAILY_SLIP_SPECS) {
    if (params.protectedTierKeys?.has(spec.tierKey)) {
      continue;
    }
    const isBigOdds = Boolean(spec.isBigOddsLane);
    const activePool = isBigOdds ? bigOddsPool : pool;
    const ticketId = buildDeterministicTicketId(params.dateKey, spec.tierKey);
    const isExtendedMax = spec.tierKey === 'DAILY_MAXIMUM_ODDS';
    const maxLegs =
      isBigOdds || isExtendedMax
        ? Math.min(spec.maxLegs, BIG_ODDS_MAX_LEGS_CAP)
        : Math.min(spec.maxLegs, cap);
    const chosen: PoolCandidate[] = [];
    const chosenEvents = new Set<string>();
    const chosenSports = new Map<string, number>();
    const chosenCompetitions = new Map<string, number>();
    let combinedOdds = 1;
    let untrackedCount = 0;

    // Pass 1: preferred probability & low bookmaker margin; Pass 2: fallback probability & hard margin cap
    const selectionPasses: Array<{ minProb: number; maxMargin: number }> = [
      { minProb: spec.preferredMinProb, maxMargin: spec.preferredMaxMargin },
      { minProb: spec.fallbackMinProb, maxMargin: spec.hardMaxMargin },
    ];
    for (const pass of selectionPasses) {
      while (chosen.length < maxLegs && combinedOdds < spec.minOdds) {
        const eligible = activePool.filter((c) => {
          if (chosenEvents.has(c.eventKey)) return false;
          if (!isBigOdds && (eventExposureCount.get(c.eventKey) ?? 0) >= maxExposure) return false;
          if (c.odds < spec.minLegOdds || c.odds > spec.maxLegOdds) return false;
          if (c.pRaw < pass.minProb) return false;
          if (c.marketMargin !== null && c.marketMargin > pass.maxMargin) return false;
          if (!c.resultsTrackingAvailable && untrackedCount >= 1) return false;
          if (chosen.length > 0 && combinedOdds * c.odds > spec.maxOdds * 1.15) return false;
          return true;
        });

        if (eligible.length === 0) break;

        eligible.sort((a, b) => {
          const expA = isBigOdds ? 0 : (eventExposureCount.get(a.eventKey) ?? 0);
          const expB = isBigOdds ? 0 : (eventExposureCount.get(b.eventKey) ?? 0);
          const sa = scoreCandidateForSlip(a, spec, expA, combinedOdds, {
            dateKey: params.dateKey,
            totalExposure: allSlipExposureCount.get(a.eventKey) ?? 0,
            chosenSports,
            chosenCompetitions,
          });
          const sb = scoreCandidateForSlip(b, spec, expB, combinedOdds, {
            dateKey: params.dateKey,
            totalExposure: allSlipExposureCount.get(b.eventKey) ?? 0,
            chosenSports,
            chosenCompetitions,
          });
          return sb - sa;
        });

        const pick = eligible[0];
        chosen.push(pick);
        chosenEvents.add(pick.eventKey);
        const sKey = pick.prediction.sport.toLowerCase().trim();
        chosenSports.set(sKey, (chosenSports.get(sKey) ?? 0) + 1);
        const cKey = (pick.prediction.competition || pick.verification.competition || '').toLowerCase().trim();
        if (cKey && cKey !== 'general') {
          chosenCompetitions.set(cKey, (chosenCompetitions.get(cKey) ?? 0) + 1);
        }
        combinedOdds *= pick.odds;
        if (!pick.resultsTrackingAvailable) untrackedCount++;

        // Best Selection stays a single if odds already look solid (>= 1.25)
        if (spec.tierKey === 'DAILY_BEST_SELECTION' && combinedOdds >= 1.25) {
          break;
        }
        // Maximum Odds transitions to the stricter extension quality bar once past minOdds
        if (spec.tierKey === 'DAILY_MAXIMUM_ODDS' && combinedOdds >= spec.minOdds) {
          break;
        }
      }
      if (combinedOdds >= spec.minOdds || spec.tierKey === 'DAILY_BEST_SELECTION') {
        break;
      }
    }

    // For Maximum Odds, only extend beyond 10x using genuinely strong, low-margin
    // matches (never padding with high-vig long shots just to inflate combined odds).
    if (spec.tierKey === 'DAILY_MAXIMUM_ODDS' && chosen.length > 0 && combinedOdds >= spec.minOdds) {
      const extMinProb = spec.extensionMinProb ?? spec.preferredMinProb;
      const extMaxMargin = spec.extensionMaxMargin ?? spec.preferredMaxMargin;
      while (chosen.length < maxLegs && combinedOdds < spec.maxOdds) {
        const eligible = activePool.filter((c) => {
          if (chosenEvents.has(c.eventKey)) return false;
          if ((eventExposureCount.get(c.eventKey) ?? 0) >= maxExposure) return false;
          if (c.odds < spec.minLegOdds || c.odds > spec.maxLegOdds) return false;
          if (c.pRaw < extMinProb) return false;
          if (c.marketMargin !== null && c.marketMargin > extMaxMargin) return false;
          if (!c.resultsTrackingAvailable && untrackedCount >= 1) return false;
          if (combinedOdds * c.odds > spec.maxOdds) return false;
          return true;
        });
        if (eligible.length === 0) break;
        eligible.sort((a, b) => {
          const expA = eventExposureCount.get(a.eventKey) ?? 0;
          const expB = eventExposureCount.get(b.eventKey) ?? 0;
          return (
            scoreCandidateForSlip(b, spec, expB, combinedOdds, {
              dateKey: params.dateKey,
              totalExposure: allSlipExposureCount.get(b.eventKey) ?? 0,
              chosenSports,
              chosenCompetitions,
            }) -
            scoreCandidateForSlip(a, spec, expA, combinedOdds, {
              dateKey: params.dateKey,
              totalExposure: allSlipExposureCount.get(a.eventKey) ?? 0,
              chosenSports,
              chosenCompetitions,
            })
          );
        });
        const pick = eligible[0];
        chosen.push(pick);
        chosenEvents.add(pick.eventKey);
        const sKey = pick.prediction.sport.toLowerCase().trim();
        chosenSports.set(sKey, (chosenSports.get(sKey) ?? 0) + 1);
        const cKey = (pick.prediction.competition || pick.verification.competition || '').toLowerCase().trim();
        if (cKey && cKey !== 'general') {
          chosenCompetitions.set(cKey, (chosenCompetitions.get(cKey) ?? 0) + 1);
        }
        combinedOdds *= pick.odds;
        if (!pick.resultsTrackingAvailable) untrackedCount++;
      }
    }

    // Prevent identical leg sets across two cashout slips; big-odds slips must also
    // pass their evidence-based releaseGate so weak/small/high-vig slates stand down.
    const legs = buildLegsFromCandidates(ticketId, chosen);
    const legHash = computeLegSetHash(legs);
    const isDuplicateSet = !isBigOdds && chosen.length > 0 && usedLegSets.has(legHash);

    let heldBackReason: string | null = null;
    if (spec.releaseGate && chosen.length > 0) {
      const gate = spec.releaseGate;
      const draftOdds = round2(chosen.reduce((acc, c) => acc * c.odds, 1));
      const draftAvgProb = chosen.reduce((acc, c) => acc + c.pRaw, 0) / chosen.length;
      const draftMargins = chosen
        .map((c) => c.marketMargin)
        .filter((m): m is number => typeof m === 'number' && Number.isFinite(m));
      const draftAvgMargin =
        draftMargins.length > 0
          ? draftMargins.reduce((a, b) => a + b, 0) / draftMargins.length
          : null;

      const failedReasons: string[] = [];
      if (gate.requireTargetOdds && draftOdds < spec.minOdds) {
        failedReasons.push(
          `only reached ${draftOdds.toFixed(2)}x (needs ${spec.minOdds.toLocaleString('en-US')}x+)`
        );
      }
      if (chosen.length < gate.minLegs) {
        failedReasons.push(`only ${chosen.length} qualified leg(s) (needs ${gate.minLegs}+)`);
      }
      if (draftAvgProb < gate.minAvgProb) {
        failedReasons.push(
          `avg hit prob ${(draftAvgProb * 100).toFixed(1)}% (needs ≥${Math.round(gate.minAvgProb * 100)}%)`
        );
      }
      if (draftAvgMargin !== null && draftAvgMargin > gate.maxAvgMargin) {
        failedReasons.push(
          `avg margin ${(draftAvgMargin * 100).toFixed(2)}% (needs ≤${(gate.maxAvgMargin * 100).toFixed(1)}%)`
        );
      }
      if (failedReasons.length > 0) {
        heldBackReason = `Standby — held back to protect win/loss ratio: ${failedReasons.join(', ')}. Waiting for a stronger slate before releasing ${spec.label}.`;
      }
    }

    const finalChosen = isDuplicateSet || heldBackReason ? [] : chosen;
    const finalLegs = isDuplicateSet || heldBackReason ? [] : legs;

    if (finalChosen.length > 0) {
      for (const c of finalChosen) {
        allSlipExposureCount.set(c.eventKey, (allSlipExposureCount.get(c.eventKey) ?? 0) + 1);
      }
      if (!isBigOdds) {
        usedLegSets.add(legHash);
        for (const c of finalChosen) {
          eventExposureCount.set(c.eventKey, (eventExposureCount.get(c.eventKey) ?? 0) + 1);
          const list = eventExposureTiers.get(c.eventKey) ?? [];
          list.push(spec.label);
          eventExposureTiers.set(c.eventKey, list);
          eventFixtureName.set(
            c.eventKey,
            c.verification.fixture || `${c.prediction.homeTeam} vs ${c.prediction.awayTeam}`
          );
        }
      }
    }

    const finalCombinedOdds =
      finalLegs.length > 0
        ? round2(finalLegs.reduce((acc, l) => acc * l.odds, 1))
        : 0;
    const pNaive =
      finalLegs.length > 0
        ? roundProb(finalLegs.reduce((acc, l) => acc * l.pRaw, 1))
        : 0;
    const pCons =
      finalLegs.length > 0
        ? roundProb(finalLegs.reduce((acc, l) => acc * l.pCons, 1))
        : 0;
    const marginVals = finalLegs
      .map((l) => l.marketMargin)
      .filter((m): m is number => typeof m === 'number' && Number.isFinite(m));
    const avgMarketMargin =
      marginVals.length > 0
        ? round4(marginVals.reduce((a, b) => a + b, 0) / marginVals.length)
        : null;
    const maxMarketMargin =
      marginVals.length > 0 ? round4(Math.max(...marginVals)) : null;
    const expectedReturnPer100 =
      finalLegs.length > 0 ? round2(pNaive * finalCombinedOdds * 100) : null;
    const expectedValue =
      finalLegs.length > 0 ? round4(pNaive * finalCombinedOdds - 1) : 0;
    const evCons =
      finalLegs.length > 0 ? round4(pCons * finalCombinedOdds - 1) : 0;

    let status: Stage4Ticket['status'] = 'UNAVAILABLE';
    let shortfallReason: string | null = null;
    const potentialPayout = formatNgnCompact(JACKPOT_STAKE_NGN * finalCombinedOdds);
    if (finalLegs.length === 0) {
      status = 'UNAVAILABLE';
      shortfallReason = heldBackReason
        ? heldBackReason
        : isDuplicateSet
          ? `Skipped duplicate combination to keep slips distinct (max ${maxExposure} slips per match).`
          : activePool.length === 0
            ? 'No upcoming verified SportyBet matches left for this date (matches may already have kicked off or are still scanning).'
            : isBigOdds
              ? `Standby — no qualified low-margin verified matches (odds ${spec.minLegOdds.toFixed(2)}–${spec.maxLegOdds.toFixed(2)}, margin ≤${(spec.hardMaxMargin * 100).toFixed(1)}%) available today.`
              : `Not enough remaining quality verified fixtures (margin ≤${(spec.hardMaxMargin * 100).toFixed(1)}%) under the max-${maxExposure}-slips-per-match rule.`;
    } else if (finalCombinedOdds >= spec.minOdds) {
      status = 'READY';
    } else {
      status = 'SHORTFALL';
      shortfallReason = isBigOdds
        ? `Built ${finalLegs.length} distinct leg(s) at ${finalCombinedOdds.toFixed(2)}x (₦100 → ${potentialPayout}) — below ${spec.minOdds.toLocaleString('en-US')}x target with ${activePool.length} verified match(es) available today.`
        : `Stopped at ${finalLegs.length} quality leg(s) (${finalCombinedOdds.toFixed(2)}x, below ${spec.minOdds.toFixed(2)}x target) rather than adding high-margin filler picks or exceeding ${maxExposure} slips per match.`;
    }

    const isoNow = now.toISOString();
    tickets.push({
      id: ticketId,
      dateKey: params.dateKey,
      riskProfile: spec.riskProfile,
      targetTier: spec.tierKey as unknown as Stage4TargetTier,
      version: 1,
      isActive: true,
      status,
      combinedOdds: finalCombinedOdds,
      pNaive,
      pJoint: pNaive,
      pCons,
      pAllLose: finalLegs.length > 0 ? round4(finalLegs.reduce((acc, l) => acc * (1 - l.pRaw), 1)) : 0,
      uncertaintyLow: roundProb(Math.max(0, pCons * 0.9)),
      uncertaintyHigh: roundProb(Math.min(1, pNaive * 1.05)),
      correlationHaircut: 1,
      expectedValue,
      evCons,
      evidenceQuality: finalLegs.some((l) => l.lane === 'SUPPORTED') ? 'MARKET_BASED' : 'LIVE_VERIFIED',
      expectedReturnPer100,
      avgMarketMargin,
      maxMarketMargin,
      hitProbability: pNaive,
      expiresAt: new Date(now.getTime() + 3 * 3600_000).toISOString(),
      lastRefreshedAt: isoNow,
      refreshCadenceMinutes: 120,
      driftStatus: 'OK',
      legSetHash: finalLegs.length > 0 ? legHash : 'e3b0c44298fc1c14',
      shortfallReason,
      explanation: isBigOdds
        ? `${spec.description} Separate from cashout slips (max 1 pick per match).`
        : `${spec.description} Max ${maxExposure} slips per match enforced.`,
      policyVersion: ACTIVE_POLICY_VERSION,
      modelVersion: ACTIVE_MODEL_VERSION,
      bookingCode: null,
      shareUrl: null,
      bookingCodeStatus: 'NONE',
      bookingCodeVerifiedAt: null,
      bookingCodeError: null,
      approvalStatus: 'PENDING',
      settlementStatus: 'PENDING',
      legs: finalLegs,
      rejectedAlternatives: [],
      createdAt: isoNow,
      updatedAt: isoNow,
    });
  }

  const eventExposure: EventExposureEntry[] = Array.from(eventExposureCount.entries())
    .map(([eventKey, count]) => ({
      eventKey,
      fixture: eventFixtureName.get(eventKey) ?? eventKey,
      count,
      slipTiers: eventExposureTiers.get(eventKey) ?? [],
    }))
    .sort((a, b) => b.count - a.count || a.fixture.localeCompare(b.fixture));

  const maxExposureObserved = eventExposure.reduce((m, e) => Math.max(m, e.count), 0);
  const maxTotalExposureObserved = Array.from(allSlipExposureCount.values()).reduce(
    (m, c) => Math.max(m, c),
    0
  );

  return {
    tickets,
    eventExposure,
    maxExposureObserved,
    maxTotalExposureObserved,
    eligibleUniqueEvents: pool.length,
  };
}
