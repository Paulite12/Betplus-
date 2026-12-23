import crypto from 'node:crypto';
import type {
  AnalyzedPrediction,
  BoundSelectionApproval,
  CandidateEvaluationRecord,
  EvidenceLevel,
  OddsSnapshotRecord,
  QualificationTier,
  RankedSingleCandidate,
  RejectedAlternativeRecord,
  SportyBetApprovalStatus,
  SportyBetAvailabilityStatus,
  Stage4RiskProfile,
  Stage4TargetTier,
  Stage4Ticket,
  Stage4TicketLeg,
} from '../../src/types/prediction';
import {
  ACTIVE_POLICY_RULES,
  ACTIVE_POLICY_VERSION,
  buildSnapshotBundleHash,
  evaluateEligibility,
  toCandidateEvaluationRecord,
  type EligibilityEvaluationResult,
} from '../engine/eligibilityService';
import { rankQualifiedSingles } from '../engine/evidenceClassifier';
import type { PoissonMarketMatrix, Stage4QuantitativeMetrics } from '../engine/quantModels';
import {
  computeSourceReturnAdjustment,
  resolvePredictionSourceTrackRecord,
  type SourceTrackRecord,
} from '../engine/measuredLift';
import {
  evaluateSourceCalibratedTierB,
  type SourceCalibrationSegmentStats,
} from '../engine/sourceCalibration';
import {
  evaluateSupportedLaneEligibility,
  formatSupportedLegExplanation,
  getMaxSupportedLegsForProfile,
  getMinExpectedReturnForProfile,
  getSupportedLaneConfig,
  hasConfirmedResultTracking,
  isSupportedTicketEvAcceptable,
  MARKET_BASED_LABEL,
  MAX_UNTRACKED_MARKET_LEGS_PER_TICKET,
  RESULTS_TRACKING_UNAVAILABLE_LABEL,
  SUPPORTED_LEG_LABEL,
  type SupportedLaneConfig,
} from '../engine/supportedLane';
import { resolveSelectionSide } from '../logic/marketMath';
import { parseClockTime, zonedWallClockToUtcDate } from '../logic/timeWindow';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import type { MatchedCandidate } from './slipBuilder';

export const STAGE4_RISK_PROFILES: Stage4RiskProfile[] = [
  'LOW_RISK',
  'MODERATE_RISK',
  'CALCULATED_RISK',
];

export const STAGE4_TARGET_TIERS: Stage4TargetTier[] = [
  'TWO_ODDS',
  'THREE_TO_SEVEN_ODDS',
  'TEN_ODDS',
  'MAX_REASONABLE',
];

export interface RiskProfileRule {
  profile: Stage4RiskProfile;
  label: string;
  description: string;
  minPCons: number;
  maxLegs: number;
  minEvCons: number;
  minDataQualityScore: number;
  maxDivergenceDelta: number;
  allowedTiers: QualificationTier[];
  maxTierBLegs: number;
  maxTierBShare: number;
}

export const RISK_PROFILE_CONFIG: Record<Stage4RiskProfile, RiskProfileRule> = {
  LOW_RISK: {
    profile: 'LOW_RISK',
    label: 'Low Risk',
    description: 'Tier A only (pCons >= 72%, L2/L3 verified evidence), up to 5 legs, tight divergence cap.',
    minPCons: 0.72,
    maxLegs: 5,
    minEvCons: 0.0,
    minDataQualityScore: 0.65,
    maxDivergenceDelta: 0.16,
    allowedTiers: ['TIER_A'],
    maxTierBLegs: 0,
    maxTierBShare: 0,
  },
  MODERATE_RISK: {
    profile: 'MODERATE_RISK',
    label: 'Moderate Risk',
    description: 'Tier A primary with capped Tier B exposure (max 2 / <=40%), pCons >= 62%, up to 8 legs.',
    minPCons: 0.62,
    maxLegs: 8,
    minEvCons: 0.0,
    minDataQualityScore: 0.55,
    maxDivergenceDelta: 0.22,
    allowedTiers: ['TIER_A', 'TIER_B'],
    maxTierBLegs: 2,
    maxTierBShare: 0.4,
  },
  CALCULATED_RISK: {
    profile: 'CALCULATED_RISK',
    label: 'Calculated Risk',
    description: 'Broader calibrated positive-EV portfolio (Tier A + capped Tier B, calibrated +EV value legs >= 22% pCons), up to 12 legs.',
    minPCons: 0.22,
    maxLegs: 12,
    minEvCons: 0.0,
    minDataQualityScore: 0.5,
    maxDivergenceDelta: 0.25,
    allowedTiers: ['TIER_A', 'TIER_B'],
    maxTierBLegs: 2,
    maxTierBShare: 0.45,
  },
};

export interface TargetTierRule {
  tier: Stage4TargetTier;
  label: string;
  minOdds: number;
  maxOdds: number;
  targetMidOdds: number;
  minJointProb: number;
}

export const TARGET_TIER_CONFIG: Record<Stage4TargetTier, TargetTierRule> = {
  TWO_ODDS: {
    tier: 'TWO_ODDS',
    label: '2 Odds Target',
    minOdds: 1.75,
    maxOdds: 2.60,
    targetMidOdds: 2.08,
    minJointProb: 0.28,
  },
  THREE_TO_SEVEN_ODDS: {
    tier: 'THREE_TO_SEVEN_ODDS',
    label: '3–7 Odds Target',
    minOdds: 3.00,
    maxOdds: 7.00,
    targetMidOdds: 4.50,
    minJointProb: 0.11,
  },
  TEN_ODDS: {
    tier: 'TEN_ODDS',
    label: '10 Odds Target',
    minOdds: 8.50,
    maxOdds: 13.00,
    targetMidOdds: 10.20,
    minJointProb: 0.05,
  },
  MAX_REASONABLE: {
    tier: 'MAX_REASONABLE',
    label: 'Max Reasonable',
    minOdds: 1.05,
    maxOdds: 120.0,
    targetMidOdds: 18.0,
    minJointProb: 0.03,
  },
};

export interface TicketCandidateInput {
  candidate: MatchedCandidate;
  oddsSnapshot?: OddsSnapshotRecord | null;
  approvalStatus?: SportyBetApprovalStatus | null;
  boundApproval?: BoundSelectionApproval | null;
  stage4Quant?: Stage4QuantitativeMetrics | null;
  poissonMatrix?: PoissonMarketMatrix | null;
}

export interface EvaluatedPoolCandidate {
  input: TicketCandidateInput;
  prediction: AnalyzedPrediction;
  evalResult: EligibilityEvaluationResult;
  evalRecord: CandidateEvaluationRecord;
  snapshotId: string;
  liveOdds: number;
  pRaw: number;
  pCons: number;
  evCons: number;
  qualificationTier: QualificationTier;
  evidenceLevel: EvidenceLevel;
  compositeScore: number;
  homeTeam: string;
  awayTeam: string;
  lane?: 'VALUE' | 'SUPPORTED';
  laneLabel?: string | null;
  expectedLossRate?: number | null;
  evRaw?: number;
  probabilitySource?: 'MODEL_BLEND' | 'MARKET_BASED' | 'MODEL_ONLY';
  probabilityLabel?: string | null;
  marketProbability?: number | null;
  marketUncertainty?: number | null;
  marketMargin?: number | null;
  expectedReturnPer100?: number | null;
  pushProbability?: number | null;
  deVigMethod?: Stage4TicketLeg['deVigMethod'];
  blendWeight?: number | null;
  resultsTrackingAvailable?: boolean;
  resultsTrackingNote?: string | null;
}

export function resolveCandidateQualificationTier(
  prediction: AnalyzedPrediction,
  evalResult: EligibilityEvaluationResult
): { qualificationTier: QualificationTier; evidenceLevel: EvidenceLevel } {
  const evidenceLevel: EvidenceLevel =
    prediction.evidenceLevel ??
    (evalResult.dataQualityScore >= 0.75
      ? 'L3'
      : evalResult.dataQualityScore >= 0.58
        ? 'L2'
        : evalResult.dataQualityScore >= 0.45
          ? 'L1'
          : 'L0');

  if (!evalResult.ok || (evalResult.evCons ?? -1) < 0) {
    return { qualificationTier: 'TIER_C', evidenceLevel };
  }
  if (evalResult.calibrationLabel === 'source-calibrated') {
    return { qualificationTier: 'TIER_B', evidenceLevel: 'L1' };
  }
  if (prediction.tier === 'TIER_C') {
    return { qualificationTier: 'TIER_C', evidenceLevel };
  }
  if (prediction.tier === 'TIER_A') {
    return { qualificationTier: 'TIER_A', evidenceLevel };
  }
  if (prediction.tier === 'TIER_B') {
    return { qualificationTier: 'TIER_B', evidenceLevel };
  }
  const pCons = evalResult.pCons ?? 0;
  if (pCons >= 0.72 && evalResult.dataQualityScore >= 0.65 && evalResult.validationStatus === 'VALIDATED') {
    return { qualificationTier: 'TIER_A', evidenceLevel };
  }
  return { qualificationTier: 'TIER_B', evidenceLevel };
}

export function computeLegSetHash(
  legs: Array<
    Pick<
      Stage4TicketLeg,
      'predictionId' | 'predictionRevision' | 'sportybetMarketId' | 'sportybetSpecifier' | 'sportybetOutcomeId'
    >
  >
): string {
  const canonical = [...legs]
    .sort((a, b) => a.predictionId.localeCompare(b.predictionId))
    .map(
      (l) =>
        `${l.predictionId}:r${l.predictionRevision}:${l.sportybetMarketId}:${l.sportybetSpecifier}:${l.sportybetOutcomeId}`
    )
    .join('|');
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function computeAdaptiveRefreshSchedule(
  legs: Array<Pick<Stage4TicketLeg, 'startTime'>>,
  dateKey: string,
  now: Date
): {
  refreshCadenceMinutes: number;
  lastRefreshedAt: string;
  expiresAt: string;
} {
  let minMinutesToKickoff: number | null = null;
  for (const leg of legs) {
    const parsed = parseClockTime(leg.startTime);
    if (!parsed) continue;
    const kickoffDate = zonedWallClockToUtcDate(dateKey, parsed.hour, parsed.minute, 'Africa/Lagos');
    if (!kickoffDate) continue;
    const mins = (kickoffDate.getTime() - now.getTime()) / 60_000;
    if (minMinutesToKickoff === null || mins < minMinutesToKickoff) {
      minMinutesToKickoff = mins;
    }
  }

  let refreshCadenceMinutes = 180;
  if (minMinutesToKickoff !== null) {
    if (minMinutesToKickoff <= 60) {
      refreshCadenceMinutes = 10;
    } else if (minMinutesToKickoff <= 180) {
      refreshCadenceMinutes = 30;
    }
  }

  const lastRefreshedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + refreshCadenceMinutes * 60_000).toISOString();
  return { refreshCadenceMinutes, lastRefreshedAt, expiresAt };
}

export function computeTicketRiskTelemetry(
  legs: Array<Pick<Stage4TicketLeg, 'predictionId' | 'pCons'>>,
  pJoint: number,
  evJoint: number,
  poolByPredId: Map<string, EvaluatedPoolCandidate>
): {
  pCons: number;
  evCons: number;
  pAllLose: number;
  uncertaintyLow: number;
  uncertaintyHigh: number;
  evidenceQuality: string;
} {
  if (legs.length === 0) {
    return {
      pCons: 0,
      evCons: 0,
      pAllLose: 0,
      uncertaintyLow: 0,
      uncertaintyHigh: 0,
      evidenceQuality: 'NONE',
    };
  }
  const pAllLoseRaw = legs.reduce(
    (acc, l) => acc * (1 - Math.min(0.95, Math.max(0.01, l.pCons))),
    1
  );
  const pAllLose = Number(Math.min(0.9999, Math.max(0.0001, pAllLoseRaw)).toFixed(4));

  // Propagate per-leg uncertainty radius conservatively in log-probability space
  let relVariance = 0;
  const levels = new Set<EvidenceLevel>();
  let hasTierB = false;
  for (const leg of legs) {
    const item = poolByPredId.get(leg.predictionId);
    if (item) {
      levels.add(item.evidenceLevel);
      if (item.qualificationTier === 'TIER_B') hasTierB = true;
    }
    const unc = item?.prediction.modelEvaluation?.estimatedUncertainty ?? 0.04;
    const rel = unc / Math.max(0.15, leg.pCons);
    relVariance += rel * rel;
  }
  const halfWidth = Math.min(0.28, Math.max(0.015, pJoint * Math.sqrt(relVariance)));
  const uncertaintyLow = Number(Math.max(0.0001, pJoint - halfWidth).toFixed(4));
  const uncertaintyHigh = Number(Math.min(0.95, pJoint + halfWidth).toFixed(4));

  const evidenceQuality =
    levels.size === 1 && levels.has('L3') && !hasTierB
      ? 'L3_VERIFIED'
      : levels.has('L1') || hasTierB
        ? 'MIXED_TIER_B'
        : 'L2_L3_VERIFIED';

  return {
    pCons: pJoint,
    evCons: evJoint,
    pAllLose,
    uncertaintyLow,
    uncertaintyHigh,
    evidenceQuality,
  };
}

export interface JointProbabilityOutcome {
  pNaive: number;
  pJoint: number;
  correlationHaircut: number;
  isCorrelated: boolean;
  sameFixtureDisallowed: boolean;
  notes: string;
}

function doesScorelineSatisfyMarket(params: {
  h: number;
  a: number;
  market: string;
  selection: string;
  homeTeam: string;
  awayTeam: string;
}): boolean | null {
  const { h, a, market, selection, homeTeam, awayTeam } = params;
  const mLow = market.trim().toLowerCase();
  const sLow = selection.trim().toLowerCase();
  const total = h + a;

  if (mLow.includes('correct score')) {
    const m = sLow.match(/\b(\d{1,2})\s*[-:]\s*(\d{1,2})\b/);
    if (!m) return null;
    return h === Number(m[1]) && a === Number(m[2]);
  }

  if (mLow.includes('btts') || mLow.includes('both teams')) {
    const wantNo = /\bno\b|\bng\b/.test(sLow) && !/\byes\b|\bgg\b/.test(sLow);
    return wantNo ? h === 0 || a === 0 : h >= 1 && a >= 1;
  }

  const ouMatch = sLow.match(/\b(over|under)\s*(\d+(?:\.\d+)?)\b/);
  if ((mLow.includes('over') || mLow.includes('under') || mLow.includes('total')) && ouMatch) {
    const dir = ouMatch[1];
    const line = Number(ouMatch[2]);
    if (!Number.isFinite(line) || Math.abs(Math.abs(line % 1) - 0.5) >= 1e-6) return null;
    return dir === 'over' ? total > line : total < line;
  }

  if (mLow.includes('double chance')) {
    if (sLow.includes('1x') || sLow.includes('home or draw')) return h >= a;
    if (sLow.includes('x2') || sLow.includes('draw or away')) return a >= h;
    if (sLow.includes('12') || sLow.includes('home or away')) return h !== a;
  }

  if (mLow.includes('1x2') || mLow === 'match result') {
    if (/\bdraw\b|^x$/.test(sLow)) return h === a;
    const side = resolveSelectionSide(selection, homeTeam, awayTeam);
    if (side === 'home') return h > a;
    if (side === 'away') return a > h;
  }

  return null;
}

/**
 * Joint probability evaluator:
 * - Forbids naive P(A)*P(B) when legs share the same fixture: uses exact Football
 *   0..9x0..9 Dixon-Coles matrix if provided and resolves cleanly; otherwise marks
 *   `sameFixtureDisallowed = true`.
 * - Applies explicit deterministic monotonic competition & sport clustering haircuts.
 */
export function computeJointProbability(
  legs: Array<{
    fixtureKey: string;
    sport: string;
    competition: string;
    market: string;
    selection: string;
    homeTeam?: string;
    awayTeam?: string;
    pCons: number;
  }>,
  poissonMatricesByFixture?: Map<string, PoissonMarketMatrix>
): JointProbabilityOutcome {
  if (legs.length === 0) {
    return {
      pNaive: 0,
      pJoint: 0,
      correlationHaircut: 1,
      isCorrelated: false,
      sameFixtureDisallowed: false,
      notes: 'No selections in ticket.',
    };
  }

  const pNaiveRaw = legs.reduce((acc, l) => acc * Math.min(0.95, Math.max(0.01, l.pCons)), 1);
  const pNaive = Number(Math.min(0.95, Math.max(0.0001, pNaiveRaw)).toFixed(4));

  // Group by fixtureKey to detect same-event overlap
  const byFixture = new Map<string, typeof legs>();
  for (const leg of legs) {
    const arr = byFixture.get(leg.fixtureKey) ?? [];
    arr.push(leg);
    byFixture.set(leg.fixtureKey, arr);
  }

  let exactFixtureAdjustedProduct = 1;
  let usedExactMatrix = false;
  let sameFixtureDisallowed = false;

  for (const [fixtureKey, fixtureLegs] of byFixture.entries()) {
    if (fixtureLegs.length === 1) {
      exactFixtureAdjustedProduct *= Math.min(0.95, Math.max(0.01, fixtureLegs[0].pCons));
      continue;
    }

    const matrix = poissonMatricesByFixture?.get(fixtureKey);
    if (!matrix || fixtureLegs.some((l) => l.sport.toLowerCase() !== 'football')) {
      sameFixtureDisallowed = true;
      return {
        pNaive,
        pJoint: 0,
        correlationHaircut: 0,
        isCorrelated: true,
        sameFixtureDisallowed: true,
        notes: `Same-event legs on "${fixtureKey}" cannot be priced with naive P(A)*P(B) without an exact joint distribution matrix.`,
      };
    }

    // Sum exact grid cells satisfying every leg on the same fixture, then conservatively cap/scale to pCons ratios
    let jointFixtureMass = 0;
    const entries = Object.entries(matrix.scorelineProbabilities);
    if (entries.length === 0) {
      sameFixtureDisallowed = true;
      return {
        pNaive,
        pJoint: 0,
        correlationHaircut: 0,
        isCorrelated: true,
        sameFixtureDisallowed: true,
        notes: `Scoreline matrix empty for same-event legs on "${fixtureKey}".`,
      };
    }

    for (const [scoreKey, cellProb] of entries) {
      const [hStr, aStr] = scoreKey.split('-');
      const h = Number(hStr);
      const a = Number(aStr);
      let allMatch = true;
      for (const leg of fixtureLegs) {
        const pass = doesScorelineSatisfyMarket({
          h,
          a,
          market: leg.market,
          selection: leg.selection,
          homeTeam: leg.homeTeam ?? '',
          awayTeam: leg.awayTeam ?? '',
        });
        if (pass === null) {
          sameFixtureDisallowed = true;
          return {
            pNaive,
            pJoint: 0,
            correlationHaircut: 0,
            isCorrelated: true,
            sameFixtureDisallowed: true,
            notes: `Market "${leg.market}: ${leg.selection}" cannot be mapped cleanly onto exact scoreline matrix for "${fixtureKey}".`,
          };
        }
        if (!pass) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) jointFixtureMass += cellProb;
    }

    // Apply proportional shrinkage adjustment from pCons vs independent product inside fixture
    const indFixture = fixtureLegs.reduce((acc, l) => acc * l.pCons, 1);
    const ratio = indFixture > 0 ? Math.min(1.0, Math.max(0.05, jointFixtureMass / indFixture)) : 1.0;
    exactFixtureAdjustedProduct *= Math.min(0.95, Math.max(0.0001, Math.min(jointFixtureMass, indFixture * ratio)));
    usedExactMatrix = true;
  }

  // Cross-fixture deterministic monotonic competition & sport clustering haircuts
  const compCounts = new Map<string, number>();
  const sportCounts = new Map<string, number>();
  for (const leg of legs) {
    const compKey = `${leg.sport.toLowerCase()}::${leg.competition.toLowerCase()}`;
    compCounts.set(compKey, (compCounts.get(compKey) ?? 0) + 1);
    const spKey = leg.sport.toLowerCase();
    sportCounts.set(spKey, (sportCounts.get(spKey) ?? 0) + 1);
  }

  const sameCompExtra = Array.from(compCounts.values()).reduce((sum, c) => sum + Math.max(0, c - 1), 0);
  const sameSportExtra = Array.from(sportCounts.values()).reduce((sum, c) => sum + Math.max(0, c - 2), 0);

  const cfg = ACTIVE_POLICY_RULES.correlationHaircuts;
  const rawHaircut =
    Math.pow(cfg.sameCompetitionPerExtraLeg, sameCompExtra) *
    Math.pow(cfg.sameSportClusterBeyondTwo, sameSportExtra);
  const boundedClusterHaircut = Math.max(cfg.minJointFactor, Math.min(1.0, rawHaircut));

  const adjustedProb = exactFixtureAdjustedProduct * boundedClusterHaircut;
  const pJoint = Number(Math.min(0.95, Math.max(0.0001, adjustedProb)).toFixed(4));
  const totalHaircut = pNaive > 0 ? Number(Math.min(1.0, Math.max(0.1, pJoint / pNaive)).toFixed(4)) : 1;
  const isCorrelated = usedExactMatrix || sameCompExtra > 0 || sameSportExtra > 0;

  const noteParts: string[] = [];
  if (usedExactMatrix) noteParts.push('Exact Dixon-Coles scoreline joint matrix applied to same-fixture legs.');
  if (sameCompExtra > 0) noteParts.push(`${sameCompExtra} same-competition leg(s) (${cfg.sameCompetitionPerExtraLeg}x each).`);
  if (sameSportExtra > 0) noteParts.push(`${sameSportExtra} same-sport cluster leg(s) beyond 2 (${cfg.sameSportClusterBeyondTwo}x each).`);

  return {
    pNaive,
    pJoint,
    correlationHaircut: totalHaircut,
    isCorrelated,
    sameFixtureDisallowed: false,
    notes:
      noteParts.length > 0
        ? `${noteParts.join(' ')} pNaive=${(pNaive * 100).toFixed(2)}% -> pJoint=${(pJoint * 100).toFixed(2)}%.`
        : `Independent across distinct sports/competitions (${(pJoint * 100).toFixed(2)}%).`,
  };
}

export function buildTicketSnapshotBundleHash(
  legs: Array<Pick<Stage4TicketLeg, 'predictionId' | 'predictionRevision' | 'oddsSnapshotId'>>
): string {
  return buildSnapshotBundleHash(legs);
}

function makeFallbackSnapshotId(m: MatchedCandidate, fetchedAtIso: string): string {
  return crypto
    .createHash('sha1')
    .update(
      `${m.prediction.dateKey}|${m.prediction.id}|${m.sportybetEventId}|${m.sportybetMarketId}|${m.sportybetSpecifier}|${m.sportybetOutcomeId}|${m.sportybetOdds}|${fetchedAtIso}`
    )
    .digest('hex')
    .slice(0, 16);
}

function makeTicketId(
  dateKey: string,
  riskProfile: Stage4RiskProfile,
  targetTier: Stage4TargetTier,
  version: number
): string {
  return crypto
    .createHash('sha1')
    .update(`stage4|${dateKey}|${riskProfile}|${targetTier}|v${version}|${Date.now()}`)
    .digest('hex')
    .slice(0, 16);
}

interface BeamState {
  indices: number[];
  usedFixtures: Set<string>;
  sportCounts: Map<string, number>;
  tierBCount: number;
  supportedCount: number;
  untrackedMarketCount: number;
  combinedOdds: number;
  pNaive: number;
  pJoint: number;
  correlationHaircut: number;
  correlationNotes: string;
  evJoint: number;
  evJointPoint: number;
  avgDataQuality: number;
  diversityScore: number;
  usagePenalty: number;
  beamScore: number;
}

function scoreBeamForTier(params: {
  state: Omit<BeamState, 'beamScore'>;
  tierCfg: TargetTierRule;
  maxLegs: number;
}): number {
  const { state, tierCfg, maxLegs } = params;
  const n = state.indices.length;
  if (n === 0) return -999;

  const inBand =
    state.combinedOdds >= tierCfg.minOdds &&
    state.combinedOdds <= tierCfg.maxOdds &&
    state.pJoint >= tierCfg.minJointProb;

  if (tierCfg.tier === 'MAX_REASONABLE') {
    const legRatio = n / Math.max(1, maxLegs);
    const logOddsScore = Math.log(Math.max(1.01, state.combinedOdds)) * 0.65;
    const evComp = Math.max(-0.5, Math.min(2.5, state.evJoint)) * 1.1;
    const qualComp = state.avgDataQuality * 0.6 + state.diversityScore * 0.35;
    const probFloorPen =
      state.pJoint < tierCfg.minJointProb ? (tierCfg.minJointProb - state.pJoint) * 6.0 : 0;
    return (
      (inBand ? 2.0 : 0) +
      legRatio * 2.4 +
      logOddsScore +
      evComp +
      qualComp -
      probFloorPen -
      state.usagePenalty
    );
  }

  const oddsDistancePenalty =
    state.combinedOdds < tierCfg.minOdds
      ? (tierCfg.minOdds - state.combinedOdds) * 0.45
      : state.combinedOdds > tierCfg.maxOdds
        ? (state.combinedOdds - tierCfg.maxOdds) * 0.25
        : Math.abs(Math.log(Math.max(1.01, state.combinedOdds) / tierCfg.targetMidOdds)) * 0.12;

  const jointProbFloorPenalty =
    state.pJoint < tierCfg.minJointProb ? (tierCfg.minJointProb - state.pJoint) * 4.5 : 0;

  const evComponent = Math.max(-0.5, Math.min(2.5, state.evJoint)) * 1.4;
  const qualityComponent = state.avgDataQuality * 0.8 + state.pJoint * 1.1;
  const diversityComponent = state.diversityScore * 0.22;
  const sizePenalty = -n * 0.015;

  return (
    (inBand ? 3.5 : 0) +
    evComponent +
    qualityComponent +
    diversityComponent +
    sizePenalty -
    oddsDistancePenalty -
    jointProbFloorPenalty -
    state.usagePenalty
  );
}

function buildSingleTicketForProfileAndTier(params: {
  dateKey: string;
  riskProfile: Stage4RiskProfile;
  targetTier: Stage4TargetTier;
  evaluatedPool: EvaluatedPoolCandidate[];
  poissonMatricesByFixture?: Map<string, PoissonMarketMatrix>;
  maxSelectionsCap: number;
  version: number;
  now: Date;
  legUsageCounts?: Map<string, number>;
  maxUsagePerLeg?: number;
  enforceConcentrationCap?: boolean;
  supportedLaneConfig?: SupportedLaneConfig;
  sourceTrackRecords?: Map<string, SourceTrackRecord>;
}): Stage4Ticket {
  const {
    dateKey,
    riskProfile,
    targetTier,
    evaluatedPool,
    poissonMatricesByFixture,
    maxSelectionsCap,
    version,
    now,
    legUsageCounts,
    maxUsagePerLeg = Number.MAX_SAFE_INTEGER,
    enforceConcentrationCap = false,
    supportedLaneConfig,
    sourceTrackRecords,
  } = params;
  const nowIso = now.toISOString();

  const riskCfg = RISK_PROFILE_CONFIG[riskProfile];
  const tierCfg = TARGET_TIER_CONFIG[targetTier];
  const maxLegs = Math.max(1, Math.min(riskCfg.maxLegs, Math.min(25, maxSelectionsCap)));
  const suppCfg = supportedLaneConfig ?? getSupportedLaneConfig();

  // Split RETAINED candidates meeting risk profile & Tier A/B rules (plus optional flag-gated Supported legs) vs excluded candidates
  const eligibleForProfile: EvaluatedPoolCandidate[] = [];
  const rejectedForTicket: Array<{
    cand: EvaluatedPoolCandidate;
    reasonText: string;
    reasonCodes: CandidateEvaluationRecord['reasonCodes'];
    disposition: CandidateEvaluationRecord['disposition'];
  }> = [];

  for (const item of evaluatedPool) {
    if (!item.evalResult.ok) {
      // Check opt-in Supported lane ONLY when flag is active & profile permits (never CALCULATED_RISK)
      if (suppCfg.enabled && suppCfg.allowedRiskProfiles.includes(riskProfile)) {
        const snap = item.input.oddsSnapshot;
        const avail = snap?.availabilityStatus ?? item.input.candidate.availabilityStatus;
        const supp = evaluateSupportedLaneEligibility({
          prediction: item.prediction,
          evalResult: item.evalResult,
          riskProfile,
          liveOdds: item.liveOdds,
          availabilityStatus: avail,
          oddsSnapshot: snap ?? null,
          config: suppCfg,
          now,
        });
        if (supp.eligible) {
          const usage = legUsageCounts?.get(item.prediction.id) ?? 0;
          if (!(enforceConcentrationCap && usage >= maxUsagePerLeg)) {
            // Prefer lower-margin markets ahead of higher-margin markets (e.g. 3.5% beats 8%),
            // nudged gently by each source's real Bayesian-shrunk settled ROI.
            const marginPenalty = (supp.marketMargin ?? 0.06) * 3.0;
            const srcTrack = resolvePredictionSourceTrackRecord(
              item.prediction.sourceIds,
              sourceTrackRecords
            );
            const srcAdj = computeSourceReturnAdjustment(srcTrack) * 0.025;
            eligibleForProfile.push({
              ...item,
              pRaw: supp.pRaw,
              pCons: supp.pCons,
              evCons: supp.evCons,
              lane: 'SUPPORTED',
              laneLabel: supp.label,
              expectedLossRate: supp.expectedLossRate,
              evRaw: supp.evRaw,
              probabilitySource: supp.probabilitySource,
              probabilityLabel: supp.probabilityLabel === 'market-based' ? MARKET_BASED_LABEL : supp.probabilityLabel,
              marketProbability: supp.marketProbability,
              marketUncertainty: supp.marketUncertainty,
              marketMargin: supp.marketMargin,
              expectedReturnPer100: supp.expectedReturnPer100,
              pushProbability: supp.pushProbability,
              deVigMethod: supp.deVigMethod,
              blendWeight: supp.blendWeight,
              resultsTrackingAvailable: supp.resultsTrackingAvailable,
              resultsTrackingNote: supp.resultsTrackingNote,
              // Slight ranking priority behind Value legs, strongly favoring lower-margin markets & stronger real track record
              compositeScore: Number((item.compositeScore - 0.35 - marginPenalty + srcAdj).toFixed(5)),
            });
            continue;
          }
        }
      }
      rejectedForTicket.push({
        cand: item,
        reasonText: item.evalResult.reason,
        reasonCodes: item.evalResult.reasonCodes,
        disposition: item.evalResult.disposition,
      });
      continue;
    }
    if (!riskCfg.allowedTiers.includes(item.qualificationTier)) {
      rejectedForTicket.push({
        cand: item,
        reasonText: `${item.qualificationTier} selection is excluded from ${riskCfg.label} (${riskCfg.allowedTiers.join('/')} required).`,
        reasonCodes: ['CONFIDENCE_FLOOR_FAILED'],
        disposition: item.qualificationTier === 'TIER_C' ? 'REJECTED' : 'DOWNGRADED',
      });
      continue;
    }
    if (item.pCons < riskCfg.minPCons) {
      rejectedForTicket.push({
        cand: item,
        reasonText: `Conservative probability ${(item.pCons * 100).toFixed(1)}% is below ${riskCfg.label} floor (${Math.round(riskCfg.minPCons * 100)}%).`,
        reasonCodes: ['CONFIDENCE_FLOOR_FAILED'],
        disposition: 'DOWNGRADED',
      });
      continue;
    }
    if (item.evalResult.dataQualityScore < riskCfg.minDataQualityScore) {
      rejectedForTicket.push({
        cand: item,
        reasonText: `Data quality score ${(item.evalResult.dataQualityScore * 100).toFixed(0)}% is below ${riskCfg.label} threshold (${Math.round(riskCfg.minDataQualityScore * 100)}%).`,
        reasonCodes: ['LOW_DATA_QUALITY'],
        disposition: 'DOWNGRADED',
      });
      continue;
    }
    const div = item.input.stage4Quant?.divergenceDelta ?? null;
    if (div !== null && div > riskCfg.maxDivergenceDelta) {
      rejectedForTicket.push({
        cand: item,
        reasonText: `Bookmaker probability divergence ${(div * 100).toFixed(1)}% exceeds ${riskCfg.label} cap (${Math.round(riskCfg.maxDivergenceDelta * 100)}%).`,
        reasonCodes: ['HIGH_DIVERGENCE'],
        disposition: 'DOWNGRADED',
      });
      continue;
    }
    const usage = legUsageCounts?.get(item.prediction.id) ?? 0;
    if (enforceConcentrationCap && usage >= maxUsagePerLeg) {
      rejectedForTicket.push({
        cand: item,
        reasonText: `Selection reached cross-ticket concentration cap (${usage}/${maxUsagePerLeg} active tickets).`,
        reasonCodes: ['ELIGIBLE'],
        disposition: 'RETAINED',
      });
      continue;
    }

    eligibleForProfile.push(item);
  }

  // Sort strictly by quantitative quality + positive EV + diversification priority
  eligibleForProfile.sort((a, b) => {
    const usageDiff =
      (legUsageCounts?.get(a.prediction.id) ?? 0) - (legUsageCounts?.get(b.prediction.id) ?? 0);
    if (Math.abs(b.compositeScore - a.compositeScore) < 0.08 && usageDiff !== 0) {
      return usageDiff;
    }
    return b.compositeScore - a.compositeScore;
  });

  const ticketId = makeTicketId(dateKey, riskProfile, targetTier, version);
  const beamCandidates = eligibleForProfile.slice(0, 48);

  if (beamCandidates.length === 0) {
    const rejectedAlternatives: RejectedAlternativeRecord[] = rejectedForTicket
      .slice(0, 15)
      .map((r, idx) => ({
        id: `${ticketId}_rej_${idx}`,
        ticketId,
        predictionId: r.cand.prediction.id,
        fixture: r.cand.prediction.fixture,
        sport: r.cand.prediction.sport,
        market: r.cand.prediction.market,
        selection: r.cand.prediction.ourSelection,
        disposition: r.disposition,
        reasonCodes: r.reasonCodes,
        reasonText: r.reasonText,
        scoreDelta: null,
      }));

    return {
      id: ticketId,
      dateKey,
      riskProfile,
      targetTier,
      version,
      isActive: true,
      status: 'UNAVAILABLE',
      combinedOdds: 0,
      pNaive: 0,
      pJoint: 0,
      pCons: 0,
      pAllLose: 0,
      uncertaintyLow: 0,
      uncertaintyHigh: 0,
      correlationHaircut: 1,
      expectedValue: 0,
      evCons: 0,
      evidenceQuality: 'NONE',
      expiresAt: nowIso,
      lastRefreshedAt: nowIso,
      refreshCadenceMinutes: 180,
      driftStatus: 'OK',
      legSetHash: computeLegSetHash([]),
      shortfallReason: `No verified multi-sport legs met ${riskCfg.label} standards (${riskCfg.allowedTiers.join('/')} only, pCons >= ${Math.round(riskCfg.minPCons * 100)}%, non-negative EV, live SportyBet snapshot).`,
      explanation: `No qualifying selections available for ${riskCfg.label} · ${tierCfg.label}. Weak-leg padding is disabled.`,
      policyVersion: ACTIVE_POLICY_VERSION,
      modelVersion: ACTIVE_MODEL_VERSION,
      bookingCode: null,
      shareUrl: null,
      bookingCodeStatus: 'NONE',
      bookingCodeVerifiedAt: null,
      bookingCodeError: null,
      settlementStatus: 'PENDING',
      approvalStatus: 'PENDING',
      snapshotBundleHash: buildTicketSnapshotBundleHash([]),
      legs: [],
      rejectedAlternatives,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  // Deterministic Beam Search (width = 40) across multi-sport candidates
  const BEAM_WIDTH = 40;
  let beam: BeamState[] = [];

  for (let i = 0; i < beamCandidates.length; i++) {
    const c = beamCandidates[i];
    const jp = computeJointProbability(
      [
        {
          fixtureKey: c.prediction.fixtureKey,
          sport: c.prediction.sport,
          competition: c.prediction.competition,
          market: c.prediction.market,
          selection: c.prediction.ourSelection,
          homeTeam: c.homeTeam,
          awayTeam: c.awayTeam,
          pCons: c.pCons,
        },
      ],
      poissonMatricesByFixture
    );
    const evJoint = Number((jp.pJoint * c.liveOdds - 1).toFixed(4));
    const legPush = c.pushProbability ?? 0;
    const singleReturn100 =
      legPush > 0
        ? Number((100 * (c.pRaw * (1 - legPush) * c.liveOdds + legPush)).toFixed(2))
        : Number((100 * Math.min(0.95, Math.max(0.01, c.pRaw)) * jp.correlationHaircut * c.liveOdds).toFixed(2));
    const evJointPoint = Number((singleReturn100 / 100 - 1).toFixed(4));
    const tierBCount = c.qualificationTier === 'TIER_B' ? 1 : 0;
    const supportedCount = c.lane === 'SUPPORTED' ? 1 : 0;
    const isUntrackedMarketLeg =
      c.probabilitySource === 'MARKET_BASED' && c.resultsTrackingAvailable === false;
    const untrackedMarketCount = isUntrackedMarketLeg ? 1 : 0;
    if (supportedCount > 0) {
      const check = isSupportedTicketEvAcceptable({
        riskProfile,
        supportedLegCount: supportedCount,
        ticketEvPoint: evJointPoint,
        expectedReturnPer100: singleReturn100,
        config: suppCfg,
      });
      if (!check.ok) continue;
    }
    const usage = legUsageCounts?.get(c.prediction.id) ?? 0;
    const baseState = {
      indices: [i],
      usedFixtures: new Set([c.prediction.fixtureKey]),
      sportCounts: new Map([[c.prediction.sport.toLowerCase(), 1]]),
      tierBCount,
      supportedCount,
      untrackedMarketCount,
      combinedOdds: Number(c.liveOdds.toFixed(2)),
      pNaive: jp.pNaive,
      pJoint: jp.pJoint,
      correlationHaircut: jp.correlationHaircut,
      correlationNotes: jp.notes,
      evJoint,
      evJointPoint,
      avgDataQuality: c.evalResult.dataQualityScore,
      diversityScore: 1,
      usagePenalty: enforceConcentrationCap ? usage * 0.02 : 0,
    };
    beam.push({
      ...baseState,
      beamScore: scoreBeamForTier({ state: baseState, tierCfg, maxLegs }),
    });
  }
  if (beam.length === 0) {
    return {
      id: ticketId,
      dateKey,
      riskProfile,
      targetTier,
      version,
      isActive: true,
      status: 'UNAVAILABLE',
      combinedOdds: 0,
      pNaive: 0,
      pJoint: 0,
      pCons: 0,
      pAllLose: 0,
      uncertaintyLow: 0,
      uncertaintyHigh: 0,
      correlationHaircut: 1,
      expectedValue: 0,
      evCons: 0,
      evidenceQuality: 'NONE',
      supportedLegCount: 0,
      expiresAt: nowIso,
      lastRefreshedAt: nowIso,
      refreshCadenceMinutes: 180,
      driftStatus: 'OK',
      legSetHash: computeLegSetHash([]),
      shortfallReason: `No verified legs passed ${riskCfg.label} ticket-level EV checks.`,
      explanation: `No qualifying selections available for ${riskCfg.label} · ${tierCfg.label}.`,
      policyVersion: ACTIVE_POLICY_VERSION,
      modelVersion: ACTIVE_MODEL_VERSION,
      bookingCode: null,
      shareUrl: null,
      bookingCodeStatus: 'NONE',
      bookingCodeVerifiedAt: null,
      bookingCodeError: null,
      settlementStatus: 'PENDING',
      approvalStatus: 'PENDING',
      snapshotBundleHash: buildTicketSnapshotBundleHash([]),
      legs: [],
      rejectedAlternatives: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }
  beam.sort((a, b) => b.beamScore - a.beamScore);
  beam = beam.slice(0, BEAM_WIDTH);

  let bestOverall = beam[0];
  let bestInBand: BeamState | null =
    bestOverall.combinedOdds >= tierCfg.minOdds &&
    bestOverall.combinedOdds <= tierCfg.maxOdds &&
    bestOverall.pJoint >= tierCfg.minJointProb
      ? bestOverall
      : null;

  for (let depth = 2; depth <= maxLegs; depth++) {
    const nextBeamMap = new Map<string, BeamState>();

    for (const parent of beam) {
      const lastIdx = parent.indices[parent.indices.length - 1];
      // Do not expand beyond maxOdds when already comfortably inside or above non-MAX_REASONABLE target
      if (targetTier !== 'MAX_REASONABLE' && parent.combinedOdds >= tierCfg.maxOdds * 0.92) {
        continue;
      }

      for (let j = lastIdx + 1; j < beamCandidates.length; j++) {
        const cand = beamCandidates[j];
        if (parent.usedFixtures.has(cand.prediction.fixtureKey)) continue;

        const nextIndices = [...parent.indices, j];
        const nextTierBCount = parent.tierBCount + (cand.qualificationTier === 'TIER_B' ? 1 : 0);
        if (nextTierBCount > riskCfg.maxTierBLegs) continue;
        if (nextIndices.length >= 3 && nextTierBCount / nextIndices.length > riskCfg.maxTierBShare + 1e-6) {
          continue;
        }
        const nextSupportedCount = parent.supportedCount + (cand.lane === 'SUPPORTED' ? 1 : 0);
        const maxSupportedForProfile = getMaxSupportedLegsForProfile(riskProfile, suppCfg);
        if (nextSupportedCount > maxSupportedForProfile) continue;
        const candUntrackedMarket =
          cand.probabilitySource === 'MARKET_BASED' && cand.resultsTrackingAvailable === false;
        const nextUntrackedCount = parent.untrackedMarketCount + (candUntrackedMarket ? 1 : 0);
        if (nextUntrackedCount > MAX_UNTRACKED_MARKET_LEGS_PER_TICKET) continue;

        const nextOdds = Number((parent.combinedOdds * cand.liveOdds).toFixed(2));
        if (targetTier !== 'MAX_REASONABLE' && nextOdds > tierCfg.maxOdds * 1.18) {
          continue;
        }

        const legsForJoint = nextIndices.map((idx) => {
          const item = beamCandidates[idx];
          return {
            fixtureKey: item.prediction.fixtureKey,
            sport: item.prediction.sport,
            competition: item.prediction.competition,
            market: item.prediction.market,
            selection: item.prediction.ourSelection,
            homeTeam: item.homeTeam,
            awayTeam: item.awayTeam,
            pCons: item.pCons,
          };
        });

        const jp = computeJointProbability(legsForJoint, poissonMatricesByFixture);
        if (jp.sameFixtureDisallowed || jp.pJoint < tierCfg.minJointProb) {
          continue;
        }

        const evJoint = Number((jp.pJoint * nextOdds - 1).toFixed(4));
        const pNaivePoint = nextIndices.reduce(
          (acc, idx) => acc * Math.min(0.95, Math.max(0.01, beamCandidates[idx].pRaw)),
          1
        );
        const pJointPoint = Math.min(0.95, Math.max(0.0001, pNaivePoint * jp.correlationHaircut));
        // Exact multiplicative expected return per 100 staked (refunding push stakes on DNB legs)
        const expectedReturnRatio = nextIndices.reduce((acc, idx) => {
          const item = beamCandidates[idx];
          const pPush = item.pushProbability ?? 0;
          const legRet =
            pPush > 0
              ? item.pRaw * (1 - pPush) * item.liveOdds + pPush
              : Math.min(0.95, Math.max(0.01, item.pRaw)) * item.liveOdds;
          return acc * legRet;
        }, 1);
        const ticketReturn100 = Number((100 * expectedReturnRatio * jp.correlationHaircut).toFixed(2));
        const evJointPoint = Number((ticketReturn100 / 100 - 1).toFixed(4));
        if (nextSupportedCount === 0) {
          if (evJoint < 0) continue;
        } else {
          const suppCheck = isSupportedTicketEvAcceptable({
            riskProfile,
            supportedLegCount: nextSupportedCount,
            ticketEvPoint: evJointPoint,
            expectedReturnPer100: ticketReturn100,
            config: suppCfg,
          });
          if (!suppCheck.ok) continue;
        }

        const sportCounts = new Map(parent.sportCounts);
        const spLow = cand.prediction.sport.toLowerCase();
        sportCounts.set(spLow, (sportCounts.get(spLow) ?? 0) + 1);
        const uniqueSports = sportCounts.size;
        const diversityScore = uniqueSports / nextIndices.length;

        const avgDataQuality =
          nextIndices.reduce((acc, idx) => acc + beamCandidates[idx].evalResult.dataQualityScore, 0) /
          nextIndices.length;
        const usagePenalty =
          enforceConcentrationCap
            ? parent.usagePenalty + (legUsageCounts?.get(cand.prediction.id) ?? 0) * 0.02
            : 0;

        const stateNoScore = {
          indices: nextIndices,
          usedFixtures: new Set([...parent.usedFixtures, cand.prediction.fixtureKey]),
          sportCounts,
          tierBCount: nextTierBCount,
          supportedCount: nextSupportedCount,
          untrackedMarketCount: nextUntrackedCount,
          combinedOdds: nextOdds,
          pNaive: jp.pNaive,
          pJoint: jp.pJoint,
          correlationHaircut: jp.correlationHaircut,
          correlationNotes: jp.notes,
          evJoint,
          evJointPoint,
          avgDataQuality,
          diversityScore,
          usagePenalty,
        };
        const candidateState: BeamState = {
          ...stateNoScore,
          beamScore: scoreBeamForTier({ state: stateNoScore, tierCfg, maxLegs }),
        };

        const sig = nextIndices.join(',');
        const existing = nextBeamMap.get(sig);
        if (!existing || candidateState.beamScore > existing.beamScore) {
          nextBeamMap.set(sig, candidateState);
        }

        if (candidateState.beamScore > bestOverall.beamScore) {
          bestOverall = candidateState;
        }
        if (
          candidateState.combinedOdds >= tierCfg.minOdds &&
          candidateState.combinedOdds <= tierCfg.maxOdds &&
          candidateState.pJoint >= tierCfg.minJointProb
        ) {
          if (!bestInBand || candidateState.beamScore > bestInBand.beamScore) {
            bestInBand = candidateState;
          }
        }
      }
    }

    if (nextBeamMap.size === 0) break;
    beam = Array.from(nextBeamMap.values())
      .sort((a, b) => b.beamScore - a.beamScore)
      .slice(0, BEAM_WIDTH);
  }

  const chosenState = bestInBand ?? bestOverall;
  const chosenSet = new Set(chosenState.indices);

  const legs: Stage4TicketLeg[] = chosenState.indices.map((candIdx, pos) => {
    const c = beamCandidates[candIdx];
    const p = c.prediction;
    const snap = c.input.oddsSnapshot;
    const correlationGroup = `${p.sport.toLowerCase()}::${p.competition.toLowerCase()}`;
    const isSupported = c.lane === 'SUPPORTED';
    const pushProb = c.pushProbability ?? snap?.pushProbability ?? c.input.candidate.pushProbability ?? null;
    const marketMargin = c.marketMargin ?? snap?.marketMargin ?? c.input.candidate.marketMargin ?? null;
    const deVigMethod = c.deVigMethod ?? snap?.deVigMethod ?? c.input.candidate.deVigMethod ?? null;
    const expectedReturnPer100 =
      typeof c.expectedReturnPer100 === 'number'
        ? c.expectedReturnPer100
        : pushProb !== null
          ? Number((100 * (c.pRaw * (1 - pushProb) * c.liveOdds + pushProb)).toFixed(2))
          : Number((100 * c.pRaw * c.liveOdds).toFixed(2));
    const legEvRaw = Number((expectedReturnPer100 / 100 - 1).toFixed(4));
    const legEvCons =
      pushProb !== null
        ? Number((c.pCons * (1 - pushProb) * c.liveOdds + pushProb - 1).toFixed(4))
        : Number((c.pCons * c.liveOdds - 1).toFixed(4));
    const expectedLossRate = Number(
      Math.max(0, Math.min(1, 1 - c.pCons - (pushProb ?? 0))).toFixed(4)
    );
    const probSource = c.probabilitySource ?? (isSupported ? 'MARKET_BASED' : 'MODEL_BLEND');
    const probLabel =
      probSource === 'MARKET_BASED'
        ? MARKET_BASED_LABEL
        : c.probabilityLabel ?? 'model-blend';
    const trackingAvailable =
      c.resultsTrackingAvailable ??
      hasConfirmedResultTracking(p.sport, p.market, p.ourSelection);
    const trackingNote = trackingAvailable ? null : RESULTS_TRACKING_UNAVAILABLE_LABEL;
    return {
      id: `${ticketId}_leg_${pos + 1}`,
      ticketId,
      legOrder: pos + 1,
      predictionId: p.id,
      predictionRevision: p.revision ?? 1,
      sport: p.sport,
      competition: p.competition,
      fixture: p.fixture,
      startTime: p.startTime,
      market: p.market,
      selection: p.ourSelection,
      pRaw: c.pRaw,
      pCons: c.pCons,
      odds: c.liveOdds,
      oddsSnapshotId: c.snapshotId,
      sportybetEventId: c.input.candidate.sportybetEventId,
      sportybetMarketId: snap?.sportybetMarketId ?? c.input.candidate.sportybetMarketId,
      sportybetSpecifier: snap?.sportybetSpecifier ?? c.input.candidate.sportybetSpecifier,
      sportybetOutcomeId: snap?.sportybetOutcomeId ?? c.input.candidate.sportybetOutcomeId,
      correlationGroup,
      lane: isSupported ? 'SUPPORTED' : 'VALUE',
      laneLabel: isSupported ? c.laneLabel ?? SUPPORTED_LEG_LABEL : null,
      expectedLossRate,
      legEvRaw,
      legEvCons,
      probabilitySource: probSource,
      probabilityLabel: probLabel,
      marketProbability: c.marketProbability ?? snap?.marketProbability ?? c.input.candidate.marketProbability ?? null,
      marketUncertainty: c.marketUncertainty ?? snap?.marketUncertainty ?? c.input.candidate.marketUncertainty ?? null,
      marketMargin,
      expectedReturnPer100,
      pushProbability: pushProb,
      deVigMethod,
      blendWeight: c.blendWeight ?? null,
      resultsTrackingAvailable: trackingAvailable,
      resultsTrackingNote: trackingNote,
      legExplanation: isSupported
        ? `${formatSupportedLegExplanation({
            pRaw: c.pRaw,
            pCons: c.pCons,
            liveOdds: c.liveOdds,
            evRaw: legEvRaw,
            evCons: legEvCons,
            expectedLossRate,
            marketMargin,
            expectedReturnPer100,
          })}${probSource === 'MARKET_BASED' ? ` [${MARKET_BASED_LABEL}]` : ''}${!trackingAvailable ? ` [${RESULTS_TRACKING_UNAVAILABLE_LABEL}]` : ''}`
        : `Blended hit=${(c.pRaw * 100).toFixed(1)}% -> conservative pCons=${(c.pCons * 100).toFixed(1)}% (${(c.evalResult.dataQualityScore * 100).toFixed(0)}% data quality) vs SportyBet ${c.liveOdds.toFixed(2)} (E[return]=${expectedReturnPer100.toFixed(1)}/100, EV +${(c.evCons * 100).toFixed(1)}%).`,
    };
  });
  const supportedLegCount = legs.filter((l) => l.lane === 'SUPPORTED').length;
  const ticketMargins = legs
    .map((l) => l.marketMargin)
    .filter((m): m is number => typeof m === 'number' && Number.isFinite(m));
  const avgMarketMargin =
    ticketMargins.length > 0
      ? Number((ticketMargins.reduce((s, m) => s + m, 0) / ticketMargins.length).toFixed(4))
      : null;
  const maxMarketMargin =
    ticketMargins.length > 0 ? Number(Math.max(...ticketMargins).toFixed(4)) : null;
  const ticketExpectedReturnRatio = legs.reduce((acc, l) => {
    const pPush = l.pushProbability ?? 0;
    const legRet =
      pPush > 0
        ? l.pRaw * (1 - pPush) * l.odds + pPush
        : Math.min(0.95, Math.max(0.01, l.pRaw)) * l.odds;
    return acc * legRet;
  }, 1);
  const ticketExpectedReturnPer100 = Number(
    (100 * ticketExpectedReturnRatio * chosenState.correlationHaircut).toFixed(2)
  );
  const ticketHitProbability = Number(
    Math.min(
      0.95,
      Math.max(
        0.0001,
        legs.reduce((acc, l) => acc * Math.min(0.95, Math.max(0.01, l.pRaw)), 1) *
          chosenState.correlationHaircut
      )
    ).toFixed(4)
  );

  // Determine honest SHORTFALL vs READY status (NEVER pad weak legs)
  let status: Stage4Ticket['status'] = 'READY';
  let shortfallReason: string | null = null;
  if (targetTier !== 'MAX_REASONABLE' && chosenState.combinedOdds < tierCfg.minOdds) {
    status = 'SHORTFALL';
    shortfallReason = `Reached ${chosenState.combinedOdds.toFixed(2)}x across ${legs.length} qualified ${riskCfg.label} leg(s), below ${tierCfg.minOdds.toFixed(2)}x target floor (${tierCfg.label}). Refusing weak-leg padding to preserve positive EV and ${(tierCfg.minJointProb * 100).toFixed(0)}% minimum joint probability.`;
  } else if (chosenState.combinedOdds > tierCfg.maxOdds && targetTier !== 'MAX_REASONABLE') {
    status = 'PARTIAL';
    shortfallReason = `Available leg pricing resulted in ${chosenState.combinedOdds.toFixed(2)}x (above ${tierCfg.maxOdds.toFixed(2)}x band ceiling) while keeping positive EV.`;
  } else if (targetTier === 'MAX_REASONABLE' && legs.length < 2) {
    status = 'PARTIAL';
    shortfallReason = `Only ${legs.length} qualifying leg met ${riskCfg.label} thresholds and ${Math.round(tierCfg.minJointProb * 100)}% joint probability floor.`;
  }

  const lowestChosenScore = chosenState.indices.reduce(
    (min, idx) => Math.min(min, beamCandidates[idx].compositeScore),
    999
  );

  const rejectedAlternatives: RejectedAlternativeRecord[] = [];
  // Outscored eligible alternatives first
  for (let idx = 0; idx < beamCandidates.length && rejectedAlternatives.length < 8; idx++) {
    if (chosenSet.has(idx)) continue;
    const alt = beamCandidates[idx];
    const delta = Number((alt.compositeScore - lowestChosenScore).toFixed(4));
    rejectedAlternatives.push({
      id: `${ticketId}_alt_${rejectedAlternatives.length + 1}`,
      ticketId,
      predictionId: alt.prediction.id,
      fixture: alt.prediction.fixture,
      sport: alt.prediction.sport,
      market: alt.prediction.market,
      selection: alt.prediction.ourSelection,
      disposition: 'RETAINED',
      reasonCodes: ['ELIGIBLE'],
      reasonText: `Outscored or excluded by ${tierCfg.label} / correlation diversification constraints (pCons=${(alt.pCons * 100).toFixed(1)}%, EV=+${(alt.evCons * 100).toFixed(1)}% @ ${alt.liveOdds.toFixed(2)}).`,
      scoreDelta: delta,
    });
  }
  // Failed / ineligible candidates
  for (const r of rejectedForTicket) {
    if (rejectedAlternatives.length >= 15) break;
    rejectedAlternatives.push({
      id: `${ticketId}_alt_${rejectedAlternatives.length + 1}`,
      ticketId,
      predictionId: r.cand.prediction.id,
      fixture: r.cand.prediction.fixture,
      sport: r.cand.prediction.sport,
      market: r.cand.prediction.market,
      selection: r.cand.prediction.ourSelection,
      disposition: r.disposition,
      reasonCodes: r.reasonCodes,
      reasonText: r.reasonText,
      scoreDelta: Number((r.cand.compositeScore - lowestChosenScore).toFixed(4)),
    });
  }

  const distinctSports = Array.from(new Set(legs.map((l) => l.sport)));
  const minRetLabel =
    supportedLegCount > 0 ? getMinExpectedReturnForProfile(riskProfile, suppCfg) : null;
  const explanation =
    `${riskCfg.label} · ${tierCfg.label}: Selected ${legs.length} leg(s) across ${distinctSports.join(', ')} ` +
    `at ${chosenState.combinedOdds.toFixed(2)}x combined odds. ` +
    `Hit prob=${(ticketHitProbability * 100).toFixed(1)}% (pCons=${(chosenState.pJoint * 100).toFixed(1)}%), ` +
    `E[return]=${ticketExpectedReturnPer100.toFixed(1)}/100` +
    (avgMarketMargin !== null ? `, avg margin=${(avgMarketMargin * 100).toFixed(2)}%` : '') +
    '.' +
    (supportedLegCount > 0
      ? ` Includes ${supportedLegCount} Supported leg(s) (floor ≥ ${minRetLabel}/100 staked).`
      : '');

  const poolByPredId = new Map(evaluatedPool.map((item) => [item.prediction.id, item]));
  const telemetry = computeTicketRiskTelemetry(legs, chosenState.pJoint, chosenState.evJoint, poolByPredId);
  const refreshSchedule = computeAdaptiveRefreshSchedule(legs, dateKey, now);
  const legSetHash = computeLegSetHash(legs);

  const allLegsApproved = legs.every((l) => {
    const item = poolByPredId.get(l.predictionId);
    const st = item?.input.boundApproval?.approvalStatus ?? item?.input.approvalStatus ?? 'PENDING';
    return st === 'APPROVED';
  });

  return {
    id: ticketId,
    dateKey,
    riskProfile,
    targetTier,
    version,
    isActive: true,
    status,
    combinedOdds: chosenState.combinedOdds,
    pNaive: chosenState.pNaive,
    pJoint: chosenState.pJoint,
    pCons: telemetry.pCons,
    pAllLose: telemetry.pAllLose,
    uncertaintyLow: telemetry.uncertaintyLow,
    uncertaintyHigh: telemetry.uncertaintyHigh,
    correlationHaircut: chosenState.correlationHaircut,
    expectedValue: chosenState.evJoint,
    evCons: telemetry.evCons,
    evidenceQuality: telemetry.evidenceQuality,
    supportedLegCount,
    expectedReturnPer100: ticketExpectedReturnPer100,
    avgMarketMargin,
    maxMarketMargin,
    hitProbability: ticketHitProbability,
    expiresAt: refreshSchedule.expiresAt,
    lastRefreshedAt: refreshSchedule.lastRefreshedAt,
    refreshCadenceMinutes: refreshSchedule.refreshCadenceMinutes,
    driftStatus: 'OK',
    legSetHash,
    shortfallReason,
    explanation,
    policyVersion: ACTIVE_POLICY_VERSION,
    modelVersion: ACTIVE_MODEL_VERSION,
    bookingCode: null,
    shareUrl: null,
    bookingCodeStatus: legs.length > 0 ? 'NONE' : 'UNAVAILABLE',
    bookingCodeVerifiedAt: null,
    bookingCodeError: null,
    settlementStatus: 'PENDING',
    approvalStatus: legs.length > 0 && allLegsApproved ? 'APPROVED' : 'PENDING',
    snapshotBundleHash: buildTicketSnapshotBundleHash(legs),
    legs,
    rejectedAlternatives,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function buildStage4Tickets(params: {
  dateKey: string;
  candidates: TicketCandidateInput[];
  poissonMatricesByFixture?: Map<string, PoissonMarketMatrix>;
  calibrationTable?: Map<string, SourceCalibrationSegmentStats>;
  maxSelectionsCap?: number;
  requireUserApproval?: boolean;
  nextVersions?: Partial<Record<`${Stage4RiskProfile}:${Stage4TargetTier}`, number>>;
  onlyRiskProfiles?: Stage4RiskProfile[];
  onlyTargetTiers?: Stage4TargetTier[];
  supportedLaneConfig?: SupportedLaneConfig;
  sourceTrackRecords?: Map<string, SourceTrackRecord>;
  now?: Date;
}): {
  candidateEvaluations: CandidateEvaluationRecord[];
  tickets: Stage4Ticket[];
  rankedSingles: RankedSingleCandidate[];
  retainedCount: number;
  rejectedCount: number;
} {
  const {
    dateKey,
    candidates,
    poissonMatricesByFixture,
    calibrationTable,
    maxSelectionsCap = 12,
    requireUserApproval = false,
    nextVersions = {},
    onlyRiskProfiles = STAGE4_RISK_PROFILES,
    onlyTargetTiers = STAGE4_TARGET_TIERS,
    supportedLaneConfig,
    sourceTrackRecords,
    now = new Date(),
  } = params;

  const nowIso = now.toISOString();
  const candidateEvaluations: CandidateEvaluationRecord[] = [];
  const evaluatedPool: EvaluatedPoolCandidate[] = [];

  for (const item of candidates) {
    const m = item.candidate;
    const p = m.prediction;
    const snapshotId = item.oddsSnapshot?.id ?? makeFallbackSnapshotId(m, nowIso);
    const liveOdds = item.oddsSnapshot?.sportybetOdds ?? m.sportybetOdds;
    const availabilityStatus: SportyBetAvailabilityStatus =
      item.oddsSnapshot?.availabilityStatus ?? m.availabilityStatus;

    const sourceCalibration = calibrationTable
      ? evaluateSourceCalibratedTierB({
          sourceIds: p.sourceIds,
          sport: p.sport,
          competition: p.competition,
          market: p.market,
          selection: p.ourSelection,
          odds: Number.isFinite(liveOdds) && liveOdds > 1 ? liveOdds : p.odds,
          calibrationTable,
        })
      : null;

    const evalResult = evaluateEligibility({
      prediction: p,
      liveOdds,
      availabilityStatus,
      oddsSnapshot: item.oddsSnapshot ?? null,
      oddsSnapshotId: snapshotId,
      approvalStatus: item.approvalStatus ?? item.boundApproval?.approvalStatus ?? null,
      boundApproval: item.boundApproval ?? null,
      stage4Quant: item.stage4Quant ?? null,
      sourceCalibration,
      requireLiveOdds: true,
      requireUserApproval,
      requireFutureKickoff: true,
      policyVersion: ACTIVE_POLICY_VERSION,
      now,
    });

    candidateEvaluations.push(
      toCandidateEvaluationRecord({
        prediction: p,
        evaluation: evalResult,
        oddsSnapshotId: snapshotId,
        createdAt: nowIso,
      })
    );

    const pRaw = evalResult.pRaw ?? p.estimatedProbability ?? 0;
    const pCons = evalResult.pCons ?? pRaw;
    const evCons =
      evalResult.evCons ?? (Number.isFinite(liveOdds) && liveOdds > 1 ? pCons * liveOdds - 1 : -1);
    const { qualificationTier, evidenceLevel } = resolveCandidateQualificationTier(p, evalResult);
    const compositeScore = Number(
      (
        Math.max(-0.5, Math.min(1.0, evCons)) * 1.8 +
        pCons * 1.15 +
        evalResult.dataQualityScore * 0.45 +
        evalResult.modelReliability * 0.35 +
        (qualificationTier === 'TIER_A' ? 0.12 : 0)
      ).toFixed(5)
    );

    evaluatedPool.push({
      input: item,
      prediction: p,
      evalResult,
      evalRecord: candidateEvaluations[candidateEvaluations.length - 1],
      snapshotId,
      liveOdds,
      pRaw,
      pCons,
      evCons,
      qualificationTier,
      evidenceLevel,
      compositeScore,
      homeTeam: m.sportybetHomeTeam || p.homeTeam,
      awayTeam: m.sportybetAwayTeam || p.awayTeam,
    });
  }

  const distinctTierAFixtures = new Set(
    evaluatedPool
      .filter((e) => e.evalResult.ok && e.qualificationTier === 'TIER_A')
      .map((e) => e.prediction.fixtureKey)
  ).size;
  const distinctEligibleFixtures = new Set(
    evaluatedPool
      .filter((e) => e.evalResult.ok && e.qualificationTier !== 'TIER_C')
      .map((e) => e.prediction.fixtureKey)
  ).size;
  const totalSlots = onlyRiskProfiles.length * onlyTargetTiers.length;
  const maxUsagePerLeg = Math.max(2, Math.floor(totalSlots * 0.4));
  const legUsageCounts = new Map<string, number>();

  const tickets: Stage4Ticket[] = [];
  for (const riskProfile of onlyRiskProfiles) {
    const canDiversifyProfile =
      riskProfile === 'LOW_RISK'
        ? distinctTierAFixtures >= 8 && totalSlots >= 4
        : distinctEligibleFixtures >= 8 && totalSlots >= 4;

    for (const targetTier of onlyTargetTiers) {
      const key = `${riskProfile}:${targetTier}` as const;
      const version = nextVersions[key] ?? 1;
      let built = buildSingleTicketForProfileAndTier({
        dateKey,
        riskProfile,
        targetTier,
        evaluatedPool,
        poissonMatricesByFixture,
        maxSelectionsCap,
        version,
        now,
        legUsageCounts,
        maxUsagePerLeg,
        enforceConcentrationCap: canDiversifyProfile,
        supportedLaneConfig,
        sourceTrackRecords,
      });

      if (canDiversifyProfile && built.legs.length === 0) {
        built = buildSingleTicketForProfileAndTier({
          dateKey,
          riskProfile,
          targetTier,
          evaluatedPool,
          poissonMatricesByFixture,
          maxSelectionsCap,
          version,
          now,
          legUsageCounts,
          maxUsagePerLeg,
          enforceConcentrationCap: false,
          supportedLaneConfig,
          sourceTrackRecords,
        });
      }

      for (const leg of built.legs) {
        legUsageCounts.set(leg.predictionId, (legUsageCounts.get(leg.predictionId) ?? 0) + 1);
      }
      tickets.push(built);
    }
  }

  const valueSinglesPredictions = evaluatedPool
    .filter((e) => e.evalResult.ok && e.qualificationTier !== 'TIER_C')
    .map((e) => ({
      ...e.prediction,
      decision: e.evalResult.calibrationLabel === 'source-calibrated' ? ('PUBLISHED' as const) : e.prediction.decision,
      odds: e.liveOdds,
      pCons: e.pCons,
      evCons: e.evCons,
      evidenceLevel: e.evidenceLevel,
      tier: e.qualificationTier,
      calibrationLabel: e.evalResult.calibrationLabel ?? e.prediction.calibrationLabel,
    }));
  const valueSingles: RankedSingleCandidate[] = rankQualifiedSingles(valueSinglesPredictions, 30).map((s) => {
    const matched = evaluatedPool.find((e) => e.prediction.id === s.predictionId);
    const mktMargin = matched?.input.oddsSnapshot?.marketMargin ?? matched?.input.candidate.marketMargin ?? null;
    const pushProb = matched?.input.oddsSnapshot?.pushProbability ?? matched?.input.candidate.pushProbability ?? null;
    const ret100 =
      pushProb !== null
        ? Number((100 * (s.pCons * (1 - pushProb) * s.odds + pushProb)).toFixed(2))
        : Number((100 * s.pCons * s.odds).toFixed(2));
    const srcTrack = matched
      ? resolvePredictionSourceTrackRecord(matched.prediction.sourceIds, sourceTrackRecords)
      : null;
    return {
      ...s,
      expectedReturnPer100: ret100,
      marketMargin: mktMargin,
      marketUncertainty: matched?.input.oddsSnapshot?.marketUncertainty ?? matched?.input.candidate.marketUncertainty ?? null,
      pushProbability: pushProb,
      deVigMethod: matched?.input.oddsSnapshot?.deVigMethod ?? matched?.input.candidate.deVigMethod ?? null,
      probabilitySource: 'MODEL_BLEND' as const,
      probabilityLabel: 'model-blend',
      lane: 'VALUE' as const,
      sourceIds: matched?.prediction.sourceIds,
      sourceTrackRecord: srcTrack
        ? {
            sourceId: srcTrack.sourceId,
            sampleSize: srcTrack.sampleSize,
            hitRate: srcTrack.hitRate,
            roi: srcTrack.roi,
            shrunkRoi: srcTrack.shrunkRoi,
          }
        : null,
    };
  });

  // Best Singles also lists live SportyBet-matched market-based singles ranked by E[return]/100 & lowest margin
  const valueIds = new Set(valueSingles.map((v) => v.predictionId));
  const marketSingles: RankedSingleCandidate[] = evaluatedPool
    .filter((e) => {
      if (valueIds.has(e.prediction.id)) return false;
      if (e.prediction.status !== 'PENDING' || e.prediction.decision === 'REJECTED') return false;
      const avail = e.input.oddsSnapshot?.availabilityStatus ?? e.input.candidate.availabilityStatus;
      if (avail !== 'VERIFIED' && avail !== 'ODDS_CHANGED') return false;
      const mp = e.input.oddsSnapshot?.marketProbability ?? e.input.candidate.marketProbability;
      return typeof mp === 'number' && Number.isFinite(mp) && e.liveOdds >= 1.05;
    })
    .map((e) => {
      const snap = e.input.oddsSnapshot;
      const mp = snap?.marketProbability ?? e.input.candidate.marketProbability ?? 0.5;
      const unc = snap?.marketUncertainty ?? e.input.candidate.marketUncertainty ?? 0.035;
      const margin = snap?.marketMargin ?? e.input.candidate.marketMargin ?? null;
      const pushProb = snap?.pushProbability ?? e.input.candidate.pushProbability ?? null;
      const deVigMethod = snap?.deVigMethod ?? e.input.candidate.deVigMethod ?? null;
      const ret100 =
        snap?.expectedReturnPer100 ??
        e.input.candidate.expectedReturnPer100 ??
        (pushProb !== null
          ? Number((100 * (mp * (1 - pushProb) * e.liveOdds + pushProb)).toFixed(2))
          : Number((100 * mp * e.liveOdds).toFixed(2)));
      const pCons = Number(Math.max(0.01, Math.min(0.98, mp - unc)).toFixed(4));
      const evRaw = Number((ret100 / 100 - 1).toFixed(4));
      const evCons =
        pushProb !== null
          ? Number((pCons * (1 - pushProb) * e.liveOdds + pushProb - 1).toFixed(4))
          : Number((pCons * e.liveOdds - 1).toFixed(4));
      const trackingAvailable = hasConfirmedResultTracking(
        e.prediction.sport,
        e.prediction.market,
        e.prediction.ourSelection
      );
      const trackingNote = trackingAvailable ? null : RESULTS_TRACKING_UNAVAILABLE_LABEL;
      const srcTrack = resolvePredictionSourceTrackRecord(
        e.prediction.sourceIds,
        sourceTrackRecords
      );
      const srcAdj = computeSourceReturnAdjustment(srcTrack);
      return {
        predictionId: e.prediction.id,
        fixture: e.prediction.fixture,
        sport: e.prediction.sport,
        competition: e.prediction.competition,
        startTime: e.prediction.startTime,
        market: e.prediction.market,
        selection: e.prediction.ourSelection,
        odds: e.liveOdds,
        pRaw: mp,
        pCons,
        evRaw,
        evCons,
        expectedReturnPer100: ret100,
        marketMargin: margin,
        marketUncertainty: unc,
        pushProbability: pushProb,
        deVigMethod,
        probabilitySource: 'MARKET_BASED' as const,
        probabilityLabel: MARKET_BASED_LABEL,
        lane: 'SUPPORTED' as const,
        evidenceLevel: e.evidenceLevel,
        tier: e.qualificationTier,
        calibrationLabel: MARKET_BASED_LABEL,
        resultsTrackingAvailable: trackingAvailable,
        resultsTrackingNote: trackingNote,
        sourceIds: e.prediction.sourceIds,
        sourceTrackRecord: srcTrack
          ? {
              sourceId: srcTrack.sourceId,
              sampleSize: srcTrack.sampleSize,
              hitRate: srcTrack.hitRate,
              roi: srcTrack.roi,
              shrunkRoi: srcTrack.shrunkRoi,
            }
          : null,
        compositeScore: Number((ret100 + srcAdj - (margin ?? 0.06) * 200 + evRaw * 10).toFixed(4)),
        explanation: `${MARKET_BASED_LABEL} · E[return]=${ret100.toFixed(1)}/100${margin !== null ? `, margin=${(margin * 100).toFixed(2)}%` : ''}, hit ${(mp * 100).toFixed(1)}% (±${(unc * 100).toFixed(1)}%).${!trackingAvailable ? ` [${RESULTS_TRACKING_UNAVAILABLE_LABEL}]` : ''}`,
        mainRiskWarning: !trackingAvailable
          ? `Derived from SportyBet bookmaker odds (not independent model edge). ${RESULTS_TRACKING_UNAVAILABLE_LABEL}; excluded from Supported lane scorecard.`
          : 'Derived from SportyBet bookmaker odds (not independent model edge). Expected return is below 100/100 due to margin.',
      };
    })
    .sort((a, b) => {
      const scoreDiff = (b.compositeScore ?? 0) - (a.compositeScore ?? 0);
      if (Math.abs(scoreDiff) >= 0.25) return scoreDiff;
      const retDiff = (b.expectedReturnPer100 ?? 0) - (a.expectedReturnPer100 ?? 0);
      if (Math.abs(retDiff) >= 0.25) return retDiff;
      return (a.marketMargin ?? 1) - (b.marketMargin ?? 1);
    })
    .slice(0, 30);

  const rankedSingles = [...valueSingles, ...marketSingles].slice(0, 30);

  const retainedCount = evaluatedPool.filter((e) => e.evalResult.ok && e.qualificationTier !== 'TIER_C').length;
  return {
    candidateEvaluations,
    tickets,
    rankedSingles,
    retainedCount,
    rejectedCount: evaluatedPool.length - retainedCount,
  };
}
