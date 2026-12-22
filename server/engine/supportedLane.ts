import type {
  AnalyzedPrediction,
  OddsSnapshotRecord,
  SportyBetAvailabilityStatus,
  Stage4RiskProfile,
  TicketLane,
} from '../../src/types/prediction';
import type { EligibilityEvaluationResult } from './eligibilityService';
import { evaluateValidationRecord } from './validationRegistry';
import { isFixtureAlreadyStarted } from '../logic/marketMath';

export const SUPPORTED_LEG_LABEL = 'Supported (slightly below fair price)' as const;

export interface SupportedLaneConfig {
  enabled: boolean;
  /** Minimum conservative probability for Low Risk Supported legs (Step 0 confirmed >= 0.70 fits Sporting/Benfica/Trabzonspor: 0.85–0.87). */
  minPConsLowRisk: number;
  /** Minimum conservative probability for Moderate Risk Supported legs. */
  minPConsModerateRisk: number;
  /**
   * Minimum POINT expected value (pRaw * liveOdds - 1).
   * Using point EV (rather than evCons) is justified by Step 0 baseline data:
   * the conservative shrinkage offset averages 2.11%–2.48% (up to 4.77%), which alone
   * blocked Sporting CP Win (evRaw=+3.15%, evCons=-0.15%) and pushed Benfica (-1.44% -> -4.62%)
   * and Trabzonspor (-2.35% -> -3.97%) below a -3% evCons floor.
   */
  minPointEv: number;
  /** Hard cap on Supported legs inside any single ticket. */
  maxSupportedLegsPerTicket: number;
  /** Minimum ticket-level expected value (point-based joint EV) when Supported legs are present. */
  minTicketEvLowRisk: number;
  minTicketEvModerateRisk: number;
  /** Profiles allowed to include Supported legs (Calculated Risk strictly excluded). */
  allowedRiskProfiles: ReadonlyArray<Stage4RiskProfile>;
  /** Auto-disable guard thresholds. */
  minSettledForAutoDisable: number;
  maxBrierScore: number;
  minRoi: number;
  maxCalibrationGap: number;
}

export function getSupportedLaneConfig(
  env: Record<string, string | undefined> = process.env,
  autoDisabledOverride = false
): SupportedLaneConfig {
  const numEnv = (key: string, fallback: number, min: number, max: number): number => {
    const raw = env[key];
    if (raw === undefined || raw.trim() === '') return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };

  const flagOn = String(env.SUPPORTED_LANE_ENABLED ?? 'false').trim().toLowerCase() === 'true';

  return {
    enabled: flagOn && !autoDisabledOverride,
    minPConsLowRisk: numEnv('SUPPORTED_LANE_MIN_PCONS_LOW', 0.70, 0.50, 0.95),
    minPConsModerateRisk: numEnv('SUPPORTED_LANE_MIN_PCONS_MODERATE', 0.62, 0.50, 0.95),
    minPointEv: numEnv('SUPPORTED_LANE_MIN_POINT_EV', -0.03, -0.10, 0.0),
    maxSupportedLegsPerTicket: Math.round(
      numEnv('SUPPORTED_LANE_MAX_LEGS_PER_TICKET', 3, 0, 5)
    ),
    minTicketEvLowRisk: numEnv('SUPPORTED_LANE_MIN_TICKET_EV_LOW', -0.06, -0.20, 0.0),
    minTicketEvModerateRisk: numEnv('SUPPORTED_LANE_MIN_TICKET_EV_MODERATE', -0.10, -0.25, 0.0),
    allowedRiskProfiles: ['LOW_RISK', 'MODERATE_RISK'],
    minSettledForAutoDisable: Math.round(
      numEnv('SUPPORTED_LANE_MIN_SETTLED', 25, 5, 500)
    ),
    maxBrierScore: numEnv('SUPPORTED_LANE_MAX_BRIER', 0.24, 0.10, 0.35),
    minRoi: numEnv('SUPPORTED_LANE_MIN_ROI', -0.10, -0.50, 0.10),
    maxCalibrationGap: numEnv('SUPPORTED_LANE_MAX_CALIBRATION_GAP', 0.08, 0.01, 0.25),
  };
}

export interface SupportedLaneCheckResult {
  eligible: boolean;
  lane: TicketLane;
  label: string | null;
  pRaw: number;
  pCons: number;
  liveOdds: number;
  evRaw: number;
  evCons: number;
  expectedLossRate: number;
  reason: string;
}

/**
 * Checks whether a candidate qualifies for the flag-gated 'Supported' lane.
 *
 * Rules:
 * - Config flag must be enabled and not auto-disabled
 * - Risk profile must be LOW_RISK or MODERATE_RISK (strictly excluded from CALCULATED_RISK)
 * - Tier A underlying evidence quality only (rejects Tier B / source-calibrated, MISSING data, low DQ)
 * - Validated or Production Ready market with confirmed settlement
 * - Matched and available on SportyBet Nigeria (VERIFIED or ODDS_CHANGED, liveOdds >= 1.05)
 * - Future kickoff (not already started)
 * - pCons >= 0.70 (Low) or >= 0.62 (Moderate)
 * - Point EV (pRaw * liveOdds - 1) >= -0.03 (-3%)
 *
 * Note: 'VALUE' legs (evCons >= 0) are handled strictly by evaluateEligibility and never downgraded.
 */
export function evaluateSupportedLaneEligibility(params: {
  prediction: AnalyzedPrediction;
  evalResult: EligibilityEvaluationResult;
  riskProfile: Stage4RiskProfile;
  liveOdds: number | null | undefined;
  availabilityStatus: SportyBetAvailabilityStatus | null | undefined;
  oddsSnapshot?: OddsSnapshotRecord | null;
  config?: SupportedLaneConfig;
  now?: Date;
}): SupportedLaneCheckResult {
  const cfg = params.config ?? getSupportedLaneConfig();
  const { prediction, evalResult, riskProfile, availabilityStatus } = params;
  const odds =
    typeof params.liveOdds === 'number' && Number.isFinite(params.liveOdds)
      ? params.liveOdds
      : 0;
  const pRaw =
    evalResult.pRaw ??
    prediction.modelEvaluation?.modelProbability ??
    prediction.estimatedProbability ??
    0;
  const pCons = evalResult.pCons ?? prediction.pCons ?? pRaw;
  const evRaw = odds > 1 ? Number((pRaw * odds - 1).toFixed(4)) : -1;
  const evCons = odds > 1 ? Number((pCons * odds - 1).toFixed(4)) : -1;
  const expectedLossRate = Number(Math.max(0, Math.min(1, 1 - pCons)).toFixed(4));

  const fail = (reason: string): SupportedLaneCheckResult => ({
    eligible: false,
    lane: 'VALUE',
    label: null,
    pRaw,
    pCons,
    liveOdds: odds,
    evRaw,
    evCons,
    expectedLossRate,
    reason,
  });

  if (!cfg.enabled) {
    return fail('Supported lane is disabled.');
  }
  if (!cfg.allowedRiskProfiles.includes(riskProfile)) {
    return fail(`Supported lane is excluded from ${riskProfile}.`);
  }
  if (prediction.status !== 'PENDING') {
    return fail(`Prediction status is ${prediction.status} (must be PENDING).`);
  }
  if (
    availabilityStatus !== 'VERIFIED' &&
    availabilityStatus !== 'ODDS_CHANGED'
  ) {
    return fail(`Not matched/available on SportyBet (${availabilityStatus ?? 'UNVERIFIED'}).`);
  }
  if (!Number.isFinite(odds) || odds < 1.05) {
    return fail('Live SportyBet odds missing or below 1.05.');
  }

  // Kickoff guard
  const now = params.now ?? new Date();
  const nowDateKey = now.toISOString().slice(0, 10);
  const nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes() + 60; // Africa/Lagos (UTC+1)
  if (
    prediction.startTime &&
    isFixtureAlreadyStarted(prediction.dateKey, prediction.startTime, nowDateKey, nowMinutes, 0)
  ) {
    return fail('Fixture has already started or passed kickoff cutoff.');
  }

  // Reject Tier B / source-calibrated picks (Tier A evidence quality only)
  if (
    prediction.tier === 'TIER_B' ||
    prediction.calibrationLabel === 'source-calibrated' ||
    evalResult.calibrationLabel === 'source-calibrated'
  ) {
    return fail('Supported lane requires Tier A model-backed evidence (Tier B excluded).');
  }

  // Reject explicitly rejected or source-only picks (only PUBLISHED or RISKY Tier A picks qualify)
  if (prediction.decision !== 'PUBLISHED' && prediction.decision !== 'RISKY') {
    return fail(`Decision is ${prediction.decision} (must be PUBLISHED or RISKY for Supported lane).`);
  }

  // Require complete/strong underlying statistical data (not MISSING / default 50%)
  const dq = prediction.modelEvaluation?.dataQuality;
  const hasCompleteModelData = dq === 'COMPLETE';
  if (
    !hasCompleteModelData &&
    (dq === 'MISSING' || !dq || evalResult.dataQualityScore < 0.65)
  ) {
    return fail(
      `Data quality (${(evalResult.dataQualityScore * 100).toFixed(0)}%, ${dq ?? 'UNKNOWN'}) below Tier A floor (COMPLETE / >=65%).`
    );
  }

  // Require validated / production-ready market with confirmed settlement
  const valCheck = evaluateValidationRecord({
    sport: prediction.sport,
    competition: prediction.competition,
    market: prediction.market,
    selection: prediction.ourSelection,
    modelVersion: prediction.modelVersion,
  });
  if (
    !valCheck.deskPublishAllowed ||
    (valCheck.status !== 'VALIDATED' && valCheck.status !== 'PRODUCTION_READY')
  ) {
    return fail(
      `Market validation status is ${valCheck.status} (VALIDATED or PRODUCTION_READY required).`
    );
  }

  const pFloor =
    riskProfile === 'LOW_RISK' ? cfg.minPConsLowRisk : cfg.minPConsModerateRisk;
  if (pCons < pFloor) {
    return fail(
      `Conservative probability ${(pCons * 100).toFixed(1)}% below Supported floor (${Math.round(pFloor * 100)}%).`
    );
  }

  if (evRaw < cfg.minPointEv) {
    return fail(
      `Point EV ${(evRaw * 100).toFixed(2)}% below Supported floor (${(cfg.minPointEv * 100).toFixed(1)}%).`
    );
  }

  return {
    eligible: true,
    lane: 'SUPPORTED',
    label: SUPPORTED_LEG_LABEL,
    pRaw,
    pCons,
    liveOdds: odds,
    evRaw,
    evCons,
    expectedLossRate,
    reason: `${SUPPORTED_LEG_LABEL} — loss rate ${(expectedLossRate * 100).toFixed(1)}%, point EV ${(evRaw * 100).toFixed(1)}% (conservative EV ${(evCons * 100).toFixed(1)}%).`,
  };
}

export function isSupportedTicketEvAcceptable(params: {
  riskProfile: Stage4RiskProfile;
  supportedLegCount: number;
  ticketEvPoint: number;
  config?: SupportedLaneConfig;
}): { ok: boolean; reason: string } {
  const cfg = params.config ?? getSupportedLaneConfig();
  if (params.supportedLegCount === 0) {
    return { ok: true, reason: 'No Supported legs in ticket.' };
  }
  if (!cfg.allowedRiskProfiles.includes(params.riskProfile)) {
    return { ok: false, reason: `Supported legs are excluded from ${params.riskProfile}.` };
  }
  if (params.supportedLegCount > cfg.maxSupportedLegsPerTicket) {
    return {
      ok: false,
      reason: `Supported leg count ${params.supportedLegCount} exceeds cap (${cfg.maxSupportedLegsPerTicket}).`,
    };
  }
  const minEv =
    params.riskProfile === 'LOW_RISK'
      ? cfg.minTicketEvLowRisk
      : cfg.minTicketEvModerateRisk;
  if (params.ticketEvPoint < minEv) {
    return {
      ok: false,
      reason: `Ticket EV ${(params.ticketEvPoint * 100).toFixed(2)}% below ${params.riskProfile} Supported floor (${(minEv * 100).toFixed(1)}%).`,
    };
  }
  return { ok: true, reason: 'Ticket EV within Supported lane bounds.' };
}

export function formatSupportedLegExplanation(params: {
  pRaw: number;
  pCons: number;
  liveOdds: number;
  evRaw: number;
  evCons: number;
  expectedLossRate: number;
}): string {
  const evRawStr = `${params.evRaw >= 0 ? '+' : ''}${(params.evRaw * 100).toFixed(1)}%`;
  const evConsStr = `${params.evCons >= 0 ? '+' : ''}${(params.evCons * 100).toFixed(1)}%`;
  return (
    `${SUPPORTED_LEG_LABEL} · pRaw=${(params.pRaw * 100).toFixed(1)}%, pCons=${(params.pCons * 100).toFixed(1)}%, ` +
    `expected loss rate=${(params.expectedLossRate * 100).toFixed(1)}% vs SportyBet ${params.liveOdds.toFixed(2)} ` +
    `(point EV ${evRawStr}, conservative EV ${evConsStr}).`
  );
}
