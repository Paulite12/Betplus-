import crypto from 'node:crypto';
import type {
  AnalyzedPrediction,
  BoundSelectionApproval,
  CandidateEvaluationRecord,
  OddsSnapshotRecord,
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
import type { PoissonMarketMatrix, Stage4QuantitativeMetrics } from '../engine/quantModels';
import { resolveSelectionSide } from '../logic/marketMath';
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
}

export const RISK_PROFILE_CONFIG: Record<Stage4RiskProfile, RiskProfileRule> = {
  LOW_RISK: {
    profile: 'LOW_RISK',
    label: 'Low Risk',
    description: 'High conservative floor (pCons >= 72%), up to 5 legs, tight model-data quality.',
    minPCons: 0.72,
    maxLegs: 5,
    minEvCons: 0.0,
    minDataQualityScore: 0.65,
    maxDivergenceDelta: 0.16,
  },
  MODERATE_RISK: {
    profile: 'MODERATE_RISK',
    label: 'Moderate Risk',
    description: 'Balanced multi-sport value (pCons >= 62%), up to 8 legs, positive conservative EV.',
    minPCons: 0.62,
    maxLegs: 8,
    minEvCons: 0.0,
    minDataQualityScore: 0.55,
    maxDivergenceDelta: 0.22,
  },
  CALCULATED_RISK: {
    profile: 'CALCULATED_RISK',
    label: 'Calculated Risk',
    description: 'Broader positive-EV multi-sport portfolio (pCons >= 56%), up to 12 legs.',
    minPCons: 0.56,
    maxLegs: 12,
    minEvCons: 0.0,
    minDataQualityScore: 0.50,
    maxDivergenceDelta: 0.25,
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
  compositeScore: number;
  homeTeam: string;
  awayTeam: string;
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
  combinedOdds: number;
  pNaive: number;
  pJoint: number;
  correlationHaircut: number;
  correlationNotes: string;
  evJoint: number;
  avgDataQuality: number;
  diversityScore: number;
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
    return (inBand ? 2.0 : 0) + legRatio * 2.4 + logOddsScore + evComp + qualComp - probFloorPen;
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
    jointProbFloorPenalty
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
  nowIso: string;
}): Stage4Ticket {
  const {
    dateKey,
    riskProfile,
    targetTier,
    evaluatedPool,
    poissonMatricesByFixture,
    maxSelectionsCap,
    version,
    nowIso,
  } = params;

  const riskCfg = RISK_PROFILE_CONFIG[riskProfile];
  const tierCfg = TARGET_TIER_CONFIG[targetTier];
  const maxLegs = Math.max(1, Math.min(riskCfg.maxLegs, Math.min(25, maxSelectionsCap)));

  // Split RETAINED candidates meeting risk profile floors vs out-of-profile / failed candidates
  const eligibleForProfile: EvaluatedPoolCandidate[] = [];
  const rejectedForTicket: Array<{
    cand: EvaluatedPoolCandidate;
    reasonText: string;
    reasonCodes: CandidateEvaluationRecord['reasonCodes'];
    disposition: CandidateEvaluationRecord['disposition'];
  }> = [];

  for (const item of evaluatedPool) {
    if (!item.evalResult.ok) {
      rejectedForTicket.push({
        cand: item,
        reasonText: item.evalResult.reason,
        reasonCodes: item.evalResult.reasonCodes,
        disposition: item.evalResult.disposition,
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

    eligibleForProfile.push(item);
  }

  // Sort strictly by quantitative quality + positive EV (zero Football preference!)
  eligibleForProfile.sort((a, b) => b.compositeScore - a.compositeScore);

  const ticketId = makeTicketId(dateKey, riskProfile, targetTier, version);

  // Deduplicate candidate list per fixture keeping top market per fixture to bound search width cleanly
  // while remaining fair across all sports (beam operates on top 48 quantitative picks).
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
      correlationHaircut: 1,
      expectedValue: 0,
      shortfallReason: `No verified, user-approved multi-sport legs met ${riskCfg.label} standards (pCons >= ${Math.round(riskCfg.minPCons * 100)}%, non-negative EV, live SportyBet snapshot).`,
      explanation: `No qualifying selections available for ${riskCfg.label} · ${tierCfg.label}. Weak-leg padding is disabled.`,
      policyVersion: ACTIVE_POLICY_VERSION,
      modelVersion: ACTIVE_MODEL_VERSION,
      bookingCode: null,
      shareUrl: null,
      bookingCodeStatus: 'UNAVAILABLE',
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
    const baseState = {
      indices: [i],
      usedFixtures: new Set([c.prediction.fixtureKey]),
      sportCounts: new Map([[c.prediction.sport.toLowerCase(), 1]]),
      combinedOdds: Number(c.liveOdds.toFixed(2)),
      pNaive: jp.pNaive,
      pJoint: jp.pJoint,
      correlationHaircut: jp.correlationHaircut,
      correlationNotes: jp.notes,
      evJoint,
      avgDataQuality: c.evalResult.dataQualityScore,
      diversityScore: 1,
    };
    beam.push({
      ...baseState,
      beamScore: scoreBeamForTier({ state: baseState, tierCfg, maxLegs }),
    });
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

        const nextOdds = Number((parent.combinedOdds * cand.liveOdds).toFixed(2));
        if (targetTier !== 'MAX_REASONABLE' && nextOdds > tierCfg.maxOdds * 1.18) {
          continue;
        }

        const nextIndices = [...parent.indices, j];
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
        if (evJoint < 0) continue;

        const sportCounts = new Map(parent.sportCounts);
        const spLow = cand.prediction.sport.toLowerCase();
        sportCounts.set(spLow, (sportCounts.get(spLow) ?? 0) + 1);
        const uniqueSports = sportCounts.size;
        const diversityScore = uniqueSports / nextIndices.length;

        const avgDataQuality =
          nextIndices.reduce((acc, idx) => acc + beamCandidates[idx].evalResult.dataQualityScore, 0) /
          nextIndices.length;

        const stateNoScore = {
          indices: nextIndices,
          usedFixtures: new Set([...parent.usedFixtures, cand.prediction.fixtureKey]),
          sportCounts,
          combinedOdds: nextOdds,
          pNaive: jp.pNaive,
          pJoint: jp.pJoint,
          correlationHaircut: jp.correlationHaircut,
          correlationNotes: jp.notes,
          evJoint,
          avgDataQuality,
          diversityScore,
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
      legExplanation: `Model pRaw=${(c.pRaw * 100).toFixed(1)}% -> conservative pCons=${(c.pCons * 100).toFixed(1)}% (${(c.evalResult.dataQualityScore * 100).toFixed(0)}% data quality) vs SportyBet ${c.liveOdds.toFixed(2)} (+${(c.evCons * 100).toFixed(1)}% EV).`,
    };
  });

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
  const explanation =
    `${riskCfg.label} · ${tierCfg.label}: Selected ${legs.length} leg(s) across ${distinctSports.join(', ')} ` +
    `at ${chosenState.combinedOdds.toFixed(2)}x combined odds. ` +
    `pNaive=${(chosenState.pNaive * 100).toFixed(2)}% adjusted by ${chosenState.correlationHaircut.toFixed(3)}x haircut ` +
    `-> pJoint=${(chosenState.pJoint * 100).toFixed(2)}% (EV ${chosenState.evJoint >= 0 ? '+' : ''}${(chosenState.evJoint * 100).toFixed(1)}%).`;

  const allLegsApproved = legs.every((l) => {
    const item = evaluatedPool.find((x) => x.prediction.id === l.predictionId);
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
    correlationHaircut: chosenState.correlationHaircut,
    expectedValue: chosenState.evJoint,
    shortfallReason,
    explanation,
    policyVersion: ACTIVE_POLICY_VERSION,
    modelVersion: ACTIVE_MODEL_VERSION,
    bookingCode: null,
    shareUrl: null,
    bookingCodeStatus: legs.length > 0 ? 'PENDING' : 'UNAVAILABLE',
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
  maxSelectionsCap?: number;
  requireUserApproval?: boolean;
  nextVersions?: Partial<Record<`${Stage4RiskProfile}:${Stage4TargetTier}`, number>>;
  onlyRiskProfiles?: Stage4RiskProfile[];
  onlyTargetTiers?: Stage4TargetTier[];
  now?: Date;
}): {
  candidateEvaluations: CandidateEvaluationRecord[];
  tickets: Stage4Ticket[];
  retainedCount: number;
  rejectedCount: number;
} {
  const {
    dateKey,
    candidates,
    poissonMatricesByFixture,
    maxSelectionsCap = 12,
    requireUserApproval = false,
    nextVersions = {},
    onlyRiskProfiles = STAGE4_RISK_PROFILES,
    onlyTargetTiers = STAGE4_TARGET_TIERS,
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

    const evalResult = evaluateEligibility({
      prediction: p,
      liveOdds,
      availabilityStatus,
      oddsSnapshot: item.oddsSnapshot ?? null,
      oddsSnapshotId: snapshotId,
      approvalStatus: item.approvalStatus ?? item.boundApproval?.approvalStatus ?? null,
      boundApproval: item.boundApproval ?? null,
      stage4Quant: item.stage4Quant ?? null,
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
    const evCons = evalResult.evCons ?? (Number.isFinite(liveOdds) && liveOdds > 1 ? pCons * liveOdds - 1 : -1);
    const compositeScore = Number(
      (
        Math.max(-0.5, Math.min(1.0, evCons)) * 1.8 +
        pCons * 1.15 +
        evalResult.dataQualityScore * 0.45 +
        evalResult.modelReliability * 0.35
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
      compositeScore,
      homeTeam: m.sportybetHomeTeam || p.homeTeam,
      awayTeam: m.sportybetAwayTeam || p.awayTeam,
    });
  }

  const tickets: Stage4Ticket[] = [];
  for (const riskProfile of onlyRiskProfiles) {
    for (const targetTier of onlyTargetTiers) {
      const key = `${riskProfile}:${targetTier}` as const;
      const version = nextVersions[key] ?? 1;
      tickets.push(
        buildSingleTicketForProfileAndTier({
          dateKey,
          riskProfile,
          targetTier,
          evaluatedPool,
          poissonMatricesByFixture,
          maxSelectionsCap,
          version,
          nowIso,
        })
      );
    }
  }

  const retainedCount = evaluatedPool.filter((e) => e.evalResult.ok).length;
  return {
    candidateEvaluations,
    tickets,
    retainedCount,
    rejectedCount: evaluatedPool.length - retainedCount,
  };
}
