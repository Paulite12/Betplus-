import type {
  AnalyzedPrediction,
  DeVigMethod,
  OddsSnapshotRecord,
  SportyBetAvailabilityStatus,
  Stage4RiskProfile,
  TicketLane,
} from '../../src/types/prediction';
import type { EligibilityEvaluationResult } from './eligibilityService';
import { evaluateValidationRecord } from './validationRegistry';
import { isFixtureAlreadyStarted } from '../logic/marketMath';
import { computeMarketBasedEstimate, resolveBlendedProbability } from './marketBlend';
import { resolveMarketRegistryEntry } from './marketRegistry';
import { hasFreeSettlementProvider } from './sourceCalibration';

export const SUPPORTED_LEG_LABEL = 'Supported (slightly below fair price)' as const;
export const MARKET_BASED_LABEL = 'market-based (not independent)' as const;
export const RESULTS_TRACKING_UNAVAILABLE_LABEL = 'results tracking not yet available' as const;
export const MAX_UNTRACKED_MARKET_LEGS_PER_TICKET = 1;

/**
 * Single source of truth for whether a leg's sport & market currently have
 * confirmed automated result tracking and settlement rules.
 */
export function hasConfirmedResultTracking(
  sport: string,
  market?: string | null,
  selection?: string | null
): boolean {
  if (!hasFreeSettlementProvider(sport)) return false;
  if (!market) return true;
  return resolveMarketRegistryEntry(sport, market, selection ?? '').settlementConfirmed;
}

export interface SupportedLaneConfig {
  enabled: boolean;
  /** Minimum conservative probability for Low Risk Supported legs. */
  minPConsLowRisk: number;
  /** Minimum conservative probability for Moderate Risk Supported legs. */
  minPConsModerateRisk: number;
  /** Minimum POINT expected value (pRaw * liveOdds - 1) for model-backed Supported legs. */
  minPointEv: number;
  /** Maximum bookmaker vig haircut allowed per 'market-based' leg (e.g. -0.10 = <= 10% margin). */
  minMarketPointEv: number;
  /** Margin-aware max Supported legs per risk profile (Low: 2, Moderate: 3). */
  maxSupportedLegsLowRisk: number;
  maxSupportedLegsModerateRisk: number;
  /** Backwards-compatible alias (largest profile cap). */
  maxSupportedLegsPerTicket: number;
  /** Margin-aware expected return floor per 100 staked (Low >= 86, Moderate >= 80). */
  minExpectedReturnLowRisk: number;
  minExpectedReturnModerateRisk: number;
  /** Derived ticket EV floors (-0.14 Low, -0.20 Moderate). */
  minTicketEvLowRisk: number;
  minTicketEvModerateRisk: number;
  /** Profiles allowed to include Supported / market-based legs (Calculated Risk strictly excluded). */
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
  const maxSupportedLegsLowRisk = Math.round(
    numEnv('SUPPORTED_LANE_MAX_LEGS_LOW', 2, 0, 5)
  );
  const maxSupportedLegsModerateRisk = Math.round(
    numEnv('SUPPORTED_LANE_MAX_LEGS_MODERATE', 3, 0, 5)
  );
  const minExpectedReturnLowRisk = numEnv('SUPPORTED_LANE_MIN_RETURN_LOW', 86, 60, 100);
  const minExpectedReturnModerateRisk = numEnv('SUPPORTED_LANE_MIN_RETURN_MODERATE', 80, 55, 100);

  return {
    enabled: flagOn && !autoDisabledOverride,
    minPConsLowRisk: numEnv('SUPPORTED_LANE_MIN_PCONS_LOW', 0.65, 0.45, 0.95),
    minPConsModerateRisk: numEnv('SUPPORTED_LANE_MIN_PCONS_MODERATE', 0.46, 0.40, 0.95),
    minPointEv: numEnv('SUPPORTED_LANE_MIN_POINT_EV', -0.03, -0.10, 0.0),
    minMarketPointEv: numEnv('SUPPORTED_LANE_MIN_MARKET_POINT_EV', -0.10, -0.20, 0.0),
    maxSupportedLegsLowRisk,
    maxSupportedLegsModerateRisk,
    maxSupportedLegsPerTicket: Math.max(maxSupportedLegsLowRisk, maxSupportedLegsModerateRisk),
    minExpectedReturnLowRisk,
    minExpectedReturnModerateRisk,
    minTicketEvLowRisk: Number((minExpectedReturnLowRisk / 100 - 1).toFixed(4)),
    minTicketEvModerateRisk: Number((minExpectedReturnModerateRisk / 100 - 1).toFixed(4)),
    allowedRiskProfiles: ['LOW_RISK', 'MODERATE_RISK'],
    minSettledForAutoDisable: Math.round(
      numEnv('SUPPORTED_LANE_MIN_SETTLED', 25, 5, 500)
    ),
    maxBrierScore: numEnv('SUPPORTED_LANE_MAX_BRIER', 0.24, 0.10, 0.35),
    minRoi: numEnv('SUPPORTED_LANE_MIN_ROI', -0.10, -0.50, 0.10),
    maxCalibrationGap: numEnv('SUPPORTED_LANE_MAX_CALIBRATION_GAP', 0.08, 0.01, 0.25),
  };
}

export function getMaxSupportedLegsForProfile(
  riskProfile: Stage4RiskProfile,
  config?: SupportedLaneConfig
): number {
  const cfg = config ?? getSupportedLaneConfig();
  if (riskProfile === 'LOW_RISK') return cfg.maxSupportedLegsLowRisk;
  if (riskProfile === 'MODERATE_RISK') return cfg.maxSupportedLegsModerateRisk;
  return 0;
}

export function getMinExpectedReturnForProfile(
  riskProfile: Stage4RiskProfile,
  config?: SupportedLaneConfig
): number {
  const cfg = config ?? getSupportedLaneConfig();
  if (riskProfile === 'LOW_RISK') return cfg.minExpectedReturnLowRisk;
  if (riskProfile === 'MODERATE_RISK') return cfg.minExpectedReturnModerateRisk;
  return 100;
}

/**
 * Determines whether the post-scan automatic SportyBet Desk build should execute.
 * Previously gated solely on `totalPublished > 0`, which left the Desk completely empty
 * on days where 0 strict VALUE picks existed even when the Supported lane was enabled.
 */
export function shouldAutoBuildDeskAfterScan(params: {
  totalPublished: number;
  totalAnalyzed: number;
  supportedLaneEnabled: boolean;
}): boolean {
  if (params.totalPublished > 0) return true;
  return params.supportedLaneEnabled && params.totalAnalyzed > 0;
}

export interface SupportedLaneCheckResult {
  eligible: boolean;
  lane: TicketLane;
  label: string | null;
  probabilitySource: 'MODEL_BLEND' | 'MARKET_BASED' | 'MODEL_ONLY';
  probabilityLabel: 'model-blend' | 'market-based' | 'model-only';
  pRaw: number;
  pCons: number;
  marketProbability: number | null;
  marketUncertainty: number | null;
  marketMargin: number | null;
  expectedReturnPer100: number;
  pushProbability: number | null;
  deVigMethod: DeVigMethod | null;
  blendWeight: number;
  liveOdds: number;
  evRaw: number;
  evCons: number;
  expectedLossRate: number;
  resultsTrackingAvailable: boolean;
  resultsTrackingNote: string | null;
  reason: string;
}

/**
 * Checks whether a candidate qualifies for the margin-aware 'Supported' lane.
 *
 * Rules:
 * - Config flag must be enabled and not auto-disabled
 * - Risk profile must be LOW_RISK or MODERATE_RISK (no market-based legs in CALCULATED_RISK)
 * - Model-backed path requires Tier A + VALIDATED/PRODUCTION_READY; market-based path requires live SportyBet match
 * - pCons >= 0.65 (Low) or >= 0.46 (Moderate, ~50%+ raw hit probability)
 * - Single-leg expected return per 100 staked meets profile/vig ceiling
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
  const hasLiveOdds = Number.isFinite(odds) && odds >= 1.05;
  const snap = params.oddsSnapshot;
  const isDoubleChance = prediction.market.toLowerCase().includes('double chance');
  const hasRealMarketBook =
    Boolean(snap?.marketProbability) ||
    Boolean(snap?.marketOutcomeOdds && snap.marketOutcomeOdds.length >= 2);
  const marketEst = hasLiveOdds
    ? computeMarketBasedEstimate({
        liveOdds: odds,
        marketOutcomeOdds: snap?.marketOutcomeOdds,
        totalProbability: isDoubleChance && snap?.marketOutcomeOdds?.length === 3 ? 2 : 1,
        overrideProbability: snap?.marketProbability ?? null,
        overrideMargin: snap?.marketMargin ?? null,
        overrideMethod: snap?.deVigMethod ?? null,
        pushProbability: snap?.pushProbability ?? null,
      })
    : null;
  const modelProb =
    evalResult.pRaw ??
    prediction.modelEvaluation?.modelProbability ??
    (prediction.modelEvaluation?.dataQuality === 'COMPLETE'
      ? prediction.estimatedProbability
      : null);
  const resolvedProb = resolveBlendedProbability({
    sport: prediction.sport,
    market: prediction.market,
    pModel: modelProb,
    pMarket:
      hasRealMarketBook || modelProb === null
        ? snap?.marketProbability ?? marketEst?.probability ?? null
        : null,
    marketUncertainty: snap?.marketUncertainty ?? marketEst?.uncertainty ?? null,
  });

  const pRaw =
    resolvedProb.probabilitySource === 'MARKET_BASED'
      ? resolvedProb.pRaw
      : evalResult.pRaw ?? resolvedProb.pRaw;
  const pCons =
    resolvedProb.probabilitySource === 'MARKET_BASED'
      ? resolvedProb.pCons
      : evalResult.pCons ?? resolvedProb.pCons;
  const pushProbability = snap?.pushProbability ?? marketEst?.pushProbability ?? null;
  const marketMargin = snap?.marketMargin ?? marketEst?.marketMargin ?? null;
  const deVigMethod = snap?.deVigMethod ?? marketEst?.deVigMethod ?? null;
  const expectedReturnPer100 =
    odds > 1
      ? pushProbability !== null
        ? Number((100 * (pRaw * (1 - pushProbability) * odds + pushProbability)).toFixed(2))
        : Number((100 * pRaw * odds).toFixed(2))
      : 0;
  const evRaw = odds > 1 ? Number((expectedReturnPer100 / 100 - 1).toFixed(4)) : -1;
  const evCons =
    odds > 1
      ? pushProbability !== null
        ? Number((pCons * (1 - pushProbability) * odds + pushProbability - 1).toFixed(4))
        : Number((pCons * odds - 1).toFixed(4))
      : -1;
  const expectedLossRate = Number(
    Math.max(0, Math.min(1, 1 - pCons - (pushProbability ?? 0))).toFixed(4)
  );

  const resultsTrackingAvailable = hasConfirmedResultTracking(
    prediction.sport,
    prediction.market,
    prediction.ourSelection
  );
  const resultsTrackingNote = resultsTrackingAvailable
    ? null
    : RESULTS_TRACKING_UNAVAILABLE_LABEL;

  const fail = (reason: string): SupportedLaneCheckResult => ({
    eligible: false,
    lane: 'VALUE',
    label: null,
    probabilitySource: resolvedProb.probabilitySource,
    probabilityLabel: resolvedProb.label,
    pRaw,
    pCons,
    marketProbability: resolvedProb.pMarket,
    marketUncertainty: resolvedProb.uncertainty,
    marketMargin,
    expectedReturnPer100,
    pushProbability,
    deVigMethod,
    blendWeight: resolvedProb.blendWeight,
    liveOdds: odds,
    evRaw,
    evCons,
    expectedLossRate,
    resultsTrackingAvailable,
    resultsTrackingNote,
    reason,
  });

  if (!cfg.enabled) {
    return fail('Supported lane is disabled.');
  }
  if (!cfg.allowedRiskProfiles.includes(riskProfile)) {
    return fail(`Supported / market-based legs are excluded from ${riskProfile}.`);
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
  if (!hasLiveOdds) {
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

  const isMarketBased = resolvedProb.probabilitySource === 'MARKET_BASED';
  if (!isMarketBased) {
    if (
      prediction.tier === 'TIER_B' ||
      prediction.calibrationLabel === 'source-calibrated' ||
      evalResult.calibrationLabel === 'source-calibrated'
    ) {
      return fail('Supported lane model path requires Tier A evidence (Tier B excluded).');
    }
    if (prediction.decision !== 'PUBLISHED' && prediction.decision !== 'RISKY') {
      return fail(`Decision is ${prediction.decision} (must be PUBLISHED or RISKY for model-backed Supported lane).`);
    }
    const dq = prediction.modelEvaluation?.dataQuality;
    if (dq !== 'COMPLETE' && (dq === 'MISSING' || !dq || evalResult.dataQualityScore < 0.65)) {
      return fail(
        `Data quality (${(evalResult.dataQualityScore * 100).toFixed(0)}%, ${dq ?? 'UNKNOWN'}) below Tier A floor (COMPLETE / >=65%).`
      );
    }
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
        `Market validation status is ${valCheck.status} (VALIDATED or PRODUCTION_READY required for model-backed Supported lane).`
      );
    }
  } else {
    if (prediction.decision === 'REJECTED') {
      return fail('Prediction was explicitly rejected by safety checks.');
    }
  }

  const pFloor =
    riskProfile === 'LOW_RISK' ? cfg.minPConsLowRisk : cfg.minPConsModerateRisk;
  if (pCons < pFloor) {
    return fail(
      `Conservative probability ${(pCons * 100).toFixed(1)}% (${resolvedProb.label}) below Supported floor (${Math.round(pFloor * 100)}%).`
    );
  }

  const evFloor = isMarketBased ? cfg.minMarketPointEv : cfg.minPointEv;
  if (evRaw < evFloor) {
    return fail(
      `Expected return ${expectedReturnPer100.toFixed(1)}/100 (EV ${(evRaw * 100).toFixed(2)}%, ${resolvedProb.label}) below Supported leg floor (${((1 + evFloor) * 100).toFixed(1)}/100).`
    );
  }

  const marginNote =
    marketMargin !== null ? `, margin ${(marketMargin * 100).toFixed(2)}%` : '';
  const trackingNote = !resultsTrackingAvailable
    ? ` · ${RESULTS_TRACKING_UNAVAILABLE_LABEL}`
    : '';
  const combinedLabel = isMarketBased
    ? `${SUPPORTED_LEG_LABEL} · ${MARKET_BASED_LABEL}${trackingNote}`
    : `${SUPPORTED_LEG_LABEL}${trackingNote}`;

  return {
    eligible: true,
    lane: 'SUPPORTED',
    label: combinedLabel,
    probabilitySource: resolvedProb.probabilitySource,
    probabilityLabel: resolvedProb.label,
    pRaw,
    pCons,
    marketProbability: resolvedProb.pMarket,
    marketUncertainty: resolvedProb.uncertainty,
    marketMargin,
    expectedReturnPer100,
    pushProbability,
    deVigMethod,
    blendWeight: resolvedProb.blendWeight,
    liveOdds: odds,
    evRaw,
    evCons,
    expectedLossRate,
    resultsTrackingAvailable,
    resultsTrackingNote,
    reason: `${combinedLabel} — expected return ${expectedReturnPer100.toFixed(1)}/100${marginNote}, hit prob ${(pRaw * 100).toFixed(1)}% (pCons ${(pCons * 100).toFixed(1)}%, ±${(resolvedProb.uncertainty * 100).toFixed(1)}%).${!resultsTrackingAvailable ? ` Excluded from Supported lane scorecard (${RESULTS_TRACKING_UNAVAILABLE_LABEL}).` : ''}`,
  };
}

export function isSupportedTicketEvAcceptable(params: {
  riskProfile: Stage4RiskProfile;
  supportedLegCount: number;
  ticketEvPoint: number;
  expectedReturnPer100?: number;
  config?: SupportedLaneConfig;
}): { ok: boolean; reason: string } {
  const cfg = params.config ?? getSupportedLaneConfig();
  if (params.supportedLegCount === 0) {
    return { ok: true, reason: 'No Supported legs in ticket.' };
  }
  if (!cfg.allowedRiskProfiles.includes(params.riskProfile)) {
    return {
      ok: false,
      reason: `Market-based / Supported legs are excluded from ${params.riskProfile}.`,
    };
  }
  const maxLegs = getMaxSupportedLegsForProfile(params.riskProfile, cfg);
  if (params.supportedLegCount > maxLegs) {
    return {
      ok: false,
      reason: `Supported leg count ${params.supportedLegCount} exceeds ${params.riskProfile} cap (${maxLegs}).`,
    };
  }
  const minReturn = getMinExpectedReturnForProfile(params.riskProfile, cfg);
  const actualReturn =
    typeof params.expectedReturnPer100 === 'number' && Number.isFinite(params.expectedReturnPer100)
      ? params.expectedReturnPer100
      : Number(((1 + params.ticketEvPoint) * 100).toFixed(2));
  if (actualReturn + 1e-6 < minReturn) {
    return {
      ok: false,
      reason: `Expected return ${actualReturn.toFixed(1)}/100 below ${params.riskProfile} floor (${minReturn.toFixed(0)}/100).`,
    };
  }
  return { ok: true, reason: 'Ticket expected return within margin-aware Supported lane bounds.' };
}

export function formatSupportedLegExplanation(params: {
  pRaw: number;
  pCons: number;
  liveOdds: number;
  evRaw: number;
  evCons: number;
  expectedLossRate: number;
  marketMargin?: number | null;
  expectedReturnPer100?: number | null;
}): string {
  const ret100 =
    typeof params.expectedReturnPer100 === 'number'
      ? params.expectedReturnPer100
      : Number(((1 + params.evRaw) * 100).toFixed(1));
  const marginPart =
    typeof params.marketMargin === 'number'
      ? `, margin=${(params.marketMargin * 100).toFixed(2)}%`
      : '';
  const evRawStr = `${params.evRaw >= 0 ? '+' : ''}${(params.evRaw * 100).toFixed(1)}%`;
  const evConsStr = `${params.evCons >= 0 ? '+' : ''}${(params.evCons * 100).toFixed(1)}%`;
  return (
    `${SUPPORTED_LEG_LABEL} · E[return]=${ret100.toFixed(1)}/100${marginPart}, ` +
    `hit=${(params.pRaw * 100).toFixed(1)}% (pCons=${(params.pCons * 100).toFixed(1)}%, loss=${(params.expectedLossRate * 100).toFixed(1)}%) ` +
    `vs SportyBet ${params.liveOdds.toFixed(2)} (EV ${evRawStr}, cons ${evConsStr}).`
  );
}
