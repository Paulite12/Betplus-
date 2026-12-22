import crypto from 'node:crypto';
import type {
  AnalyzedPrediction,
  BoundSelectionApproval,
  CandidateEvaluationRecord,
  EligibilityDisposition,
  EligibilityReasonCode,
  EvidenceLevel,
  ModelValidationStatus,
  OddsSnapshotRecord,
  QualificationTier,
  SportyBetApprovalStatus,
  SportyBetAvailabilityStatus,
} from '../../src/types/prediction';
import {
  hasKnownFutureKickoff,
  minNormalizedConfidenceTier,
  normalizeConfidenceTier,
  recalculateConfidenceTierFromProbability,
  type NormalizedConfidenceTier,
} from '../logic/marketMath';
import { ACTIVE_POLICY_VERSION, ACTIVE_POLICY_RULES } from '../migrations/stage4BetBuilder';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import { canonicalizeMarketFamily, resolveMarketRegistryEntry } from './marketRegistry';
import type { Stage4QuantitativeMetrics } from './quantModels';
import {
  MIN_SOURCE_CALIBRATION_SAMPLE,
  SOURCE_CALIBRATED_LABEL,
  type SourceCalibrationEstimate,
} from './sourceCalibration';
import { evaluateValidationRecord } from './validationRegistry';
import { lookupMarketBlendRow, resolveBlendedProbability } from './marketBlend';

export { ACTIVE_POLICY_VERSION, ACTIVE_POLICY_RULES };

export const ODDS_SNAPSHOT_TTL_MS = ACTIVE_POLICY_RULES.oddsSnapshotTtlMs;

export function isOddsSnapshotFresh(
  snapshot: Pick<OddsSnapshotRecord, 'fetchedAt' | 'expiresAt'> | null | undefined,
  now: Date = new Date()
): boolean {
  if (!snapshot) return false;
  const fetchedMs = Date.parse(snapshot.fetchedAt);
  const expiresMs = Date.parse(snapshot.expiresAt);
  const nowMs = now.getTime();
  if (!Number.isFinite(fetchedMs) || !Number.isFinite(expiresMs)) return false;
  return nowMs >= fetchedMs - 60_000 && nowMs <= expiresMs;
}

export function buildSnapshotBundleHash(
  items: Array<{ predictionId: string; predictionRevision?: number; oddsSnapshotId?: string | null }>
): string {
  const canonical = [...items]
    .sort((a, b) => a.predictionId.localeCompare(b.predictionId))
    .map((x) => `${x.predictionId}:r${x.predictionRevision ?? 1}:${x.oddsSnapshotId ?? ''}`)
    .join('|');
  return crypto.createHash('sha256').update(`${ACTIVE_POLICY_VERSION}::${canonical}`).digest('hex').slice(0, 24);
}

export interface EvaluateEligibilityInput {
  prediction: AnalyzedPrediction | null | undefined;
  liveOdds?: number | null;
  availabilityStatus?: SportyBetAvailabilityStatus | null;
  oddsSnapshot?: OddsSnapshotRecord | null;
  oddsSnapshotId?: string | null;
  approvalStatus?: SportyBetApprovalStatus | null;
  boundApproval?: BoundSelectionApproval | null;
  stage4Quant?: Stage4QuantitativeMetrics | null;
  sourceCalibration?: SourceCalibrationEstimate | null;
  requireLiveOdds?: boolean;
  requireUserApproval?: boolean;
  requireFutureKickoff?: boolean;
  minKickoffBufferMinutes?: number;
  policyVersion?: string;
  now?: Date;
}

export interface EligibilityEvaluationResult {
  ok: boolean;
  disposition: EligibilityDisposition;
  reasonCodes: EligibilityReasonCode[];
  primaryReasonCode: EligibilityReasonCode;
  reason: string;
  tier: NormalizedConfidenceTier;
  qualificationTier: QualificationTier;
  evidenceLevel: EvidenceLevel;
  validationStatus: ModelValidationStatus;
  marketFamily: string;
  lineType: string;
  pRaw: number | null;
  pCons: number | null;
  pPrior: number;
  shrinkageWeight: number;
  dataQualityScore: number;
  modelReliability: number;
  evRaw: number | null;
  evCons: number | null;
  liveEv: number | null;
  calibrationLabel?: 'source-calibrated' | 'model-validated';
  policyVersion: string;
}

function defaultPriorForMarket(market: string, selection: string): number {
  const mLow = market.toLowerCase();
  const sLow = selection.toLowerCase();
  if (mLow.includes('1x2') || mLow === 'match result') {
    return sLow.includes('draw') ? 0.26 : 0.37;
  }
  if (mLow.includes('double chance')) return 0.6667;
  if (mLow.includes('correct score')) return 0.08;
  if (mLow.includes('result & total') || mLow.includes('btts & result')) return 0.25;
  return 0.5;
}

function failResult(params: {
  disposition: EligibilityDisposition;
  reasonCodes: EligibilityReasonCode[];
  reason: string;
  tier?: NormalizedConfidenceTier;
  validationStatus?: ModelValidationStatus;
  marketFamily?: string;
  lineType?: string;
  pRaw?: number | null;
  pCons?: number | null;
  pPrior?: number;
  shrinkageWeight?: number;
  dataQualityScore?: number;
  modelReliability?: number;
  evRaw?: number | null;
  evCons?: number | null;
  policyVersion: string;
}): EligibilityEvaluationResult {
  const evCons = params.evCons ?? null;
  return {
    ok: false,
    disposition: params.disposition,
    reasonCodes: params.reasonCodes,
    primaryReasonCode: params.reasonCodes[0] ?? 'REJECTED',
    reason: params.reason,
    tier: params.tier ?? 'REJECTED',
    qualificationTier: 'TIER_C',
    evidenceLevel: 'L0',
    validationStatus: params.validationStatus ?? 'TESTED',
    marketFamily: params.marketFamily ?? 'Unknown',
    lineType: params.lineType ?? 'NONE',
    pRaw: params.pRaw ?? null,
    pCons: params.pCons ?? null,
    pPrior: params.pPrior ?? 0.5,
    shrinkageWeight: params.shrinkageWeight ?? 0.04,
    dataQualityScore: params.dataQualityScore ?? 0,
    modelReliability: params.modelReliability ?? 0,
    evRaw: params.evRaw ?? null,
    evCons,
    liveEv: evCons,
    policyVersion: params.policyVersion,
  };
}

/**
 * Single Fail-Closed Stage 4 Eligibility Gate.
 * Every selection path (evaluation, ticket building, refresh, retry, code minting)
 * MUST flow through this gate. Never trusts stored labels or free-text fields.
 */
export function evaluateEligibility(input: EvaluateEligibilityInput): EligibilityEvaluationResult {
  const {
    prediction,
    liveOdds: rawLiveOdds,
    availabilityStatus: rawAvailStatus,
    oddsSnapshot,
    oddsSnapshotId,
    approvalStatus,
    boundApproval,
    stage4Quant,
    sourceCalibration,
    requireLiveOdds = true,
    requireUserApproval = Boolean(boundApproval),
    requireFutureKickoff = true,
    minKickoffBufferMinutes = 0,
    policyVersion = ACTIVE_POLICY_VERSION,
    now = new Date(),
  } = input;

  if (!prediction) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['MISSING_PREDICTION'],
      reason: 'Prediction record is missing.',
      policyVersion,
    });
  }

  if (policyVersion !== ACTIVE_POLICY_VERSION) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['APPROVAL_BINDING_MISMATCH'],
      reason: `Policy version "${policyVersion}" does not match active policy "${ACTIVE_POLICY_VERSION}".`,
      policyVersion,
    });
  }

  const storedTier = normalizeConfidenceTier(prediction.confidence);
  const marketFamily = canonicalizeMarketFamily(
    prediction.sport || '',
    prediction.market || '',
    prediction.ourSelection || ''
  );
  const regEntry = resolveMarketRegistryEntry(
    prediction.sport || '',
    prediction.market || '',
    prediction.ourSelection || ''
  );

  // 1. Structural & Model Version Guards
  if (!prediction.modelVersion || prediction.modelVersion !== ACTIVE_MODEL_VERSION) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['MODEL_VERSION_MISMATCH'],
      reason: `Model version "${prediction.modelVersion || 'missing'}" does not match active version "${ACTIVE_MODEL_VERSION}".`,
      tier: storedTier,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      policyVersion,
    });
  }

  const hasValidSourceCalibration = Boolean(
    sourceCalibration?.eligible &&
      sourceCalibration.label === SOURCE_CALIBRATED_LABEL &&
      sourceCalibration.sampleSize >= MIN_SOURCE_CALIBRATION_SAMPLE &&
      sourceCalibration.settlementConfirmed &&
      sourceCalibration.sportybetMappingAvailable
  );

  // Evidence-tier decision pre-gate (replaces the old decision === 'PUBLISHED' string check).
  // Never trusts a bare decision label: TIER_C fails closed even if decision says 'PUBLISHED',
  // while TIER_A / TIER_B (or qualifying source-calibrated Tier B) proceed to full raw evidence checks.
  const declaredTier = prediction.tier ?? null;
  if (declaredTier === 'TIER_C' && !hasValidSourceCalibration) {
    return failResult({
      disposition: prediction.decision === 'SOURCE_ONLY' ? 'SOURCE_ONLY' : 'REJECTED',
      reasonCodes: ['DECISION_NOT_PUBLISHED'],
      reason: `Evidence tier "TIER_C" is excluded from SportyBet slips (decision="${prediction.decision}", ${storedTier}).`,
      tier: storedTier,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      policyVersion,
    });
  }

  if (
    !declaredTier &&
    prediction.decision !== 'PUBLISHED' &&
    !hasValidSourceCalibration
  ) {
    return failResult({
      disposition: prediction.decision === 'SOURCE_ONLY' ? 'SOURCE_ONLY' : 'REJECTED',
      reasonCodes: ['DECISION_NOT_PUBLISHED'],
      reason: `No qualifying evidence tier (${prediction.decision}, ${storedTier}) for SportyBet slips.`,
      tier: storedTier,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      policyVersion,
    });
  }

  if (prediction.status !== 'PENDING') {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['STATUS_NOT_PENDING'],
      reason: `Prediction status "${prediction.status}" is no longer PENDING.`,
      tier: storedTier,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      policyVersion,
    });
  }

  if (
    !hasValidSourceCalibration &&
    (!prediction.methodology ||
      !prediction.methodology.trim() ||
      /Not Yet Validated|Unvalidated|Source[- ]Only|Placeholder/i.test(prediction.methodology))
  ) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['FORGED_OR_MISSING_METHODOLOGY'],
      reason: 'Valid quantitative methodology is missing or unvalidated.',
      tier: storedTier,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      policyVersion,
    });
  }

  if (
    !hasValidSourceCalibration &&
    prediction.decisionReason &&
    /not model-qualified|SOURCE-ONLY|Not Yet Validated|Unvalidated/i.test(prediction.decisionReason)
  ) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['FORGED_OR_MISSING_METHODOLOGY'],
      reason: `Prediction decision reason disqualifies slip entry (${prediction.decisionReason}).`,
      tier: storedTier,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      policyVersion,
    });
  }

  if (!prediction.sport?.trim() || !prediction.competition?.trim() || !prediction.market?.trim()) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['UNSUPPORTED_COMPETITION'],
      reason: 'Structured sport, competition, and market fields are required.',
      tier: storedTier,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      policyVersion,
    });
  }

  // 2. Market Settlement & SportyBet Mapping Guards (Market Registry)
  if (!regEntry.settlementConfirmed) {
    const code: EligibilityReasonCode =
      regEntry.settlementRuleId === 'UNCONFIRMED_PERIOD_MARKET'
        ? 'PERIOD_MARKET_EXCLUDED'
        : 'UNCONFIRMED_SETTLEMENT';
    return failResult({
      disposition: regEntry.settlementStatus === 'UNSUPPORTED' ? 'SOURCE_ONLY' : 'REJECTED',
      reasonCodes: [code],
      reason: regEntry.settlementReason,
      tier: storedTier,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      policyVersion,
    });
  }

  if (!regEntry.sportybetMappingAvailable) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['MISSING_SPORTYBET_MAPPING'],
      reason: `Market "${prediction.market}" lacks an audited SportyBet mapping.`,
      tier: storedTier,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      policyVersion,
    });
  }

  // 3. Per-(Sport, CompetitionGroup, CanonicalMarketFamily, ModelVersion) Empirical Evidence Guard
  const valRecord = evaluateValidationRecord({
    sport: prediction.sport,
    competition: prediction.competition,
    market: prediction.market,
    selection: prediction.ourSelection,
    modelVersion: prediction.modelVersion,
  });

  const useSourceCalibratedTierB = !valRecord.deskPublishAllowed && hasValidSourceCalibration;

  if (!valRecord.deskPublishAllowed && !useSourceCalibratedTierB) {
    const disposition: EligibilityDisposition =
      valRecord.status === 'SOURCE_ONLY' || valRecord.status === 'UNSUPPORTED'
        ? 'SOURCE_ONLY'
        : 'REJECTED';
    const reasonCodes: EligibilityReasonCode[] = !valRecord.settlementConfirmed
      ? ['UNCONFIRMED_SETTLEMENT']
      : !valRecord.evidence
        ? ['UNVALIDATED_MODEL_OR_MARKET', 'MISSING_OR_STALE_MODEL_EVIDENCE']
        : ['UNVALIDATED_MODEL_OR_MARKET'];
    return failResult({
      disposition,
      reasonCodes,
      reason: `${prediction.sport} (${prediction.competition} · ${marketFamily}) status is ${valRecord.status}: ${valRecord.missingEvidenceSummary}`,
      tier: storedTier,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      policyVersion,
    });
  }

  // 4. Data Quality & Probability / Tier Recalculation (Zero Trust on Stored Labels)
  const evalMeta = prediction.modelEvaluation;
  if (evalMeta && !useSourceCalibratedTierB) {
    if (
      evalMeta.dataQuality === 'MISSING' ||
      evalMeta.dataQuality === 'SYNTHETIC_BLOCKED' ||
      evalMeta.dataQuality === 'STALE' ||
      !evalMeta.dataFreshness.isFresh ||
      evalMeta.modelProbability === null
    ) {
      return failResult({
        disposition: 'REJECTED',
        reasonCodes: ['LOW_DATA_QUALITY', 'MISSING_OR_STALE_MODEL_EVIDENCE'],
        reason: `Model data quality (${evalMeta.dataQuality}) or freshness check failed: ${evalMeta.eligibilityOrRestrictionReason}`,
        tier: storedTier,
        validationStatus: valRecord.status,
        marketFamily,
        lineType: regEntry.resolvedLineType,
        policyVersion,
      });
    }
  }

  const rawProbCandidate = useSourceCalibratedTierB
    ? sourceCalibration!.posteriorMean
    : stage4Quant?.pRaw ?? evalMeta?.modelProbability ?? prediction.estimatedProbability;

  if (
    rawProbCandidate === null ||
    rawProbCandidate === undefined ||
    !Number.isFinite(rawProbCandidate) ||
    rawProbCandidate < 0.05 ||
    rawProbCandidate > 0.95
  ) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['INVALID_PROBABILITY'],
      reason: `Estimated probability (${rawProbCandidate}) is invalid or outside [0.05, 0.95].`,
      tier: 'REJECTED',
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      policyVersion,
    });
  }

  const pPrior = useSourceCalibratedTierB
    ? sourceCalibration!.priorDeVigProbability
    : stage4Quant?.pPrior ?? defaultPriorForMarket(prediction.market, prediction.ourSelection);
  const dataQualityScore = useSourceCalibratedTierB
    ? 0.56
    : stage4Quant?.dataQualityScore ??
      (evalMeta?.dataQuality === 'PARTIAL' ? 0.65 : 0.88);
  const shrinkageWeight = useSourceCalibratedTierB
    ? Number((sourceCalibration!.shrinkageK / (sourceCalibration!.sampleSize + sourceCalibration!.shrinkageK)).toFixed(4))
    : stage4Quant?.shrinkageWeight ??
      (evalMeta?.dataQuality === 'PARTIAL' ? 0.10 : 0.04);
  const pRaw = Number(rawProbCandidate.toFixed(4));
  const pCons = useSourceCalibratedTierB
    ? sourceCalibration!.ciLow
    : stage4Quant?.pCons ??
      Number(
        Math.min(
          0.95,
          Math.max(0.05, (1 - shrinkageWeight) * pRaw + shrinkageWeight * pPrior)
        ).toFixed(4)
      );
  const modelReliability = useSourceCalibratedTierB
    ? Number(Math.min(0.85, 0.5 + sourceCalibration!.sampleSize / 200).toFixed(4))
    : stage4Quant?.modelReliability ??
      Number((0.55 + dataQualityScore * 0.45).toFixed(4));

  const divergenceDelta = useSourceCalibratedTierB
    ? Number(Math.abs(pCons - pPrior).toFixed(4))
    : stage4Quant?.divergenceDelta ??
      (evalMeta?.bookmakerImpliedProbability !== null &&
      evalMeta?.bookmakerImpliedProbability !== undefined
        ? Number(Math.abs(pRaw - evalMeta.bookmakerImpliedProbability).toFixed(4))
        : null);

  if (
    divergenceDelta !== null &&
    divergenceDelta > ACTIVE_POLICY_RULES.maxAllowedBookmakerDivergence &&
    dataQualityScore < 0.70
  ) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['HIGH_DIVERGENCE', 'LOW_DATA_QUALITY'],
      reason: `Unexplained divergence (${(divergenceDelta * 100).toFixed(1)}%) exceeds threshold with partial data quality (${(dataQualityScore * 100).toFixed(0)}%).`,
      tier: storedTier,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw,
      pCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      policyVersion,
    });
  }

  if (
    !useSourceCalibratedTierB &&
    (storedTier === 'HIGH RISK' || storedTier === 'SOURCE ONLY' || storedTier === 'REJECTED')
  ) {
    return failResult({
      disposition: storedTier === 'SOURCE ONLY' ? 'SOURCE_ONLY' : 'REJECTED',
      reasonCodes: ['CONFIDENCE_FLOOR_FAILED'],
      reason: `Stored confidence tier "${storedTier}" is excluded from SportyBet slips.`,
      tier: storedTier,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw,
      pCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      policyVersion,
    });
  }

  const recalculatedRawTier = recalculateConfidenceTierFromProbability(pRaw);
  const recalculatedConsTier = recalculateConfidenceTierFromProbability(pCons);
  if (!recalculatedRawTier || !recalculatedConsTier) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['INVALID_PROBABILITY'],
      reason: `Recalculated probability tier invalid (pRaw=${pRaw}, pCons=${pCons}).`,
      tier: 'REJECTED',
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw,
      pCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      policyVersion,
    });
  }

  // Check verified source claim contradictions (L0 / fail closed)
  if ((prediction.claimVerification?.contradictedCount ?? 0) > 0) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['DISAGREEING_SOURCES'],
      reason: `Source factual claim was contradicted by independent provider data (${prediction.claimVerification?.contradictedCount} contradiction(s)).`,
      tier: storedTier,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw,
      pCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      policyVersion,
    });
  }

  // Catch materially forged VERY STRONG / STRONG stored labels (e.g. VERY STRONG at 0.50),
  // while permitting minNormalizedConfidenceTier to clamp borderline picks cleanly and permitting calibrated positive-EV < 56%.
  const isForgedStoredTier =
    !useSourceCalibratedTierB &&
    ((storedTier === 'VERY STRONG' && pRaw < ACTIVE_POLICY_RULES.strongProbFloor) ||
      (storedTier === 'STRONG' && pRaw < ACTIVE_POLICY_RULES.moderateProbFloor));
  if (isForgedStoredTier) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['CONFIDENCE_FLOOR_FAILED'],
      reason: `Stored label "${storedTier}" is inconsistent with model pRaw ${(pRaw * 100).toFixed(1)}%.`,
      tier: recalculatedRawTier,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw,
      pCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      policyVersion,
    });
  }

  const tier: NormalizedConfidenceTier = useSourceCalibratedTierB
    ? 'MODERATE'
    : minNormalizedConfidenceTier(storedTier, recalculatedRawTier);
  const liveOrKnownOdds = rawLiveOdds ?? oddsSnapshot?.sportybetOdds ?? prediction.odds ?? null;
  const approxEvCons =
    liveOrKnownOdds !== null && Number.isFinite(liveOrKnownOdds) && liveOrKnownOdds > 1.0
      ? pCons * liveOrKnownOdds - 1
      : null;
  const lowerProbPositiveEdge =
    pCons >= 0.22 &&
    approxEvCons !== null &&
    approxEvCons >= 0 &&
    dataQualityScore >= 0.55;

  if (
    ((tier !== 'VERY STRONG' && tier !== 'STRONG' && tier !== 'MODERATE') ||
      pCons < ACTIVE_POLICY_RULES.minProbConsFloor) &&
    !lowerProbPositiveEdge
  ) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['CONFIDENCE_FLOOR_FAILED'],
      reason: `Conservative probability ${(pCons * 100).toFixed(1)}% (${tier}) requires non-negative EV edge when below ${Math.round(ACTIVE_POLICY_RULES.minProbConsFloor * 100)}%.`,
      tier,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw,
      pCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      policyVersion,
    });
  }

  if (
    tier === 'MODERATE' &&
    (prediction.sourceAgreement === 'DISAGREE_SOURCES' ||
      prediction.riskFactors.some((r) => /conflict/i.test(r)))
  ) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['DISAGREEING_SOURCES'],
      reason: 'MODERATE pick excluded due to disagreeing sources or unresolved market conflict.',
      tier,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw,
      pCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      policyVersion,
    });
  }

  const evidenceLevel: EvidenceLevel = useSourceCalibratedTierB
    ? 'L1'
    : prediction.evidenceLevel ??
      (dataQualityScore >= 0.72 && (evalMeta?.dataQuality ?? 'COMPLETE') === 'COMPLETE'
        ? 'L3'
        : dataQualityScore >= 0.55
          ? 'L2'
          : 'L1');
  const qualificationTier: QualificationTier = useSourceCalibratedTierB
    ? 'TIER_B'
    : prediction.tier && prediction.tier !== 'TIER_C'
      ? prediction.tier
      : evidenceLevel === 'L3' || evidenceLevel === 'L2'
        ? 'TIER_A'
        : 'TIER_B';
  const calibrationLabel: 'source-calibrated' | 'model-validated' = useSourceCalibratedTierB
    ? SOURCE_CALIBRATED_LABEL
    : 'model-validated';

  // 5. Kickoff Time & Buffer Guard
  if (requireFutureKickoff) {
    const checkDate =
      minKickoffBufferMinutes > 0
        ? new Date(now.getTime() + minKickoffBufferMinutes * 60_000)
        : now;
    const kickoffCheck = hasKnownFutureKickoff(prediction.dateKey, prediction.startTime, checkDate);
    if (!kickoffCheck.valid) {
      return failResult({
        disposition: 'REJECTED',
        reasonCodes: ['UNKNOWN_OR_STARTED_KICKOFF'],
        reason: kickoffCheck.reason ?? 'Fixture kickoff time must be known and clear pre-match buffer.',
        tier,
        validationStatus: valRecord.status,
        marketFamily,
        lineType: regEntry.resolvedLineType,
        pRaw,
        pCons,
        pPrior,
        shrinkageWeight,
        dataQualityScore,
        modelReliability,
        policyVersion,
      });
    }
  }

  // 6. Live SportyBet Snapshot & Availability Guard
  const effectiveLiveOdds = rawLiveOdds ?? oddsSnapshot?.sportybetOdds ?? null;
  const effectiveAvailStatus = rawAvailStatus ?? oddsSnapshot?.availabilityStatus ?? null;

  if (!requireLiveOdds) {
    // Still check user approval if requested
    if (requireUserApproval) {
      const appCheck = checkUserApprovalBinding({
        prediction,
        approvalStatus,
        boundApproval,
        oddsSnapshot,
        oddsSnapshotId,
        policyVersion,
      });
      if (!appCheck.ok) {
        return failResult({
          disposition: appCheck.disposition,
          reasonCodes: [appCheck.reasonCode],
          reason: appCheck.reason,
          tier,
          validationStatus: valRecord.status,
          marketFamily,
          lineType: regEntry.resolvedLineType,
          pRaw,
          pCons,
          pPrior,
          shrinkageWeight,
          dataQualityScore,
          modelReliability,
          policyVersion,
        });
      }
    }

    return {
      ok: true,
      disposition: 'RETAINED',
      reasonCodes: ['ELIGIBLE'],
      primaryReasonCode: 'ELIGIBLE',
      reason: `Pre-verification checks passed (${tier}, ${qualificationTier}/${evidenceLevel}, pCons=${(pCons * 100).toFixed(1)}%).`,
      tier,
      qualificationTier,
      evidenceLevel,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw,
      pCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      evRaw: null,
      evCons: null,
      liveEv: null,
      calibrationLabel,
      policyVersion,
    };
  }

  if (oddsSnapshot && !isOddsSnapshotFresh(oddsSnapshot, now)) {
    return failResult({
      disposition: 'AWAITING_VERIFICATION',
      reasonCodes: ['ODDS_SNAPSHOT_EXPIRED'],
      reason: `Live SportyBet odds snapshot ${oddsSnapshot.id} expired at ${oddsSnapshot.expiresAt}. Re-fetch required.`,
      tier,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw,
      pCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      policyVersion,
    });
  }

  if (!effectiveAvailStatus) {
    return failResult({
      disposition: 'AWAITING_VERIFICATION',
      reasonCodes: ['ODDS_SNAPSHOT_MISSING'],
      reason: 'Live SportyBet verification is missing.',
      tier,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw,
      pCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      policyVersion,
    });
  }

  if (effectiveAvailStatus !== 'VERIFIED' && effectiveAvailStatus !== 'ODDS_CHANGED') {
    return failResult({
      disposition: effectiveAvailStatus === 'UNVERIFIED' ? 'AWAITING_VERIFICATION' : 'REJECTED',
      reasonCodes: ['MARKET_UNAVAILABLE_OR_SUSPENDED'],
      reason: `Live SportyBet verification required (status: ${effectiveAvailStatus}).`,
      tier,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw,
      pCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      policyVersion,
    });
  }

  if (
    effectiveLiveOdds === null ||
    effectiveLiveOdds === undefined ||
    !Number.isFinite(effectiveLiveOdds) ||
    effectiveLiveOdds < 1.05
  ) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['NEGATIVE_EV_AT_LIVE_ODDS'],
      reason: `Live SportyBet odds (${effectiveLiveOdds}) are missing or below minimum acceptable 1.05 threshold.`,
      tier,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw,
      pCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      evRaw: -1,
      evCons: -1,
      policyVersion,
    });
  }

  // 7. Zero Negative-EV Tolerance + Stage 4.4 Market-Blend Gate
  // Pure 'market-based' (w = 0, blend failed to beat closing market) picks cannot enter Value.
  const selSideLow = (prediction.ourSelection ?? '').toLowerCase();
  const blendSide = /\bdraw\b|\(x\)/i.test(selSideLow)
    ? 'DRAW'
    : /\bover\b/i.test(selSideLow)
      ? 'OVER'
      : /\bunder\b/i.test(selSideLow)
        ? 'UNDER'
        : selSideLow.includes('(1)') || /\bhome\b/i.test(selSideLow)
          ? 'HOME'
          : selSideLow.includes('(2)') || /\baway\b/i.test(selSideLow)
            ? 'AWAY'
            : 'ALL';
  const blendRow = lookupMarketBlendRow({
    sport: prediction.sport,
    marketFamily,
    selectionSide: blendSide,
    lineBucket: regEntry.resolvedLineType ?? 'ALL',
  });
  if (
    !useSourceCalibratedTierB &&
    blendRow &&
    blendRow.deViggedBaselineAvailable &&
    (!blendRow.useBlend || blendRow.activeWeight <= 0)
  ) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['NEGATIVE_EV_AT_LIVE_ODDS'],
      reason: `Value lane requires a closing-odds blend that beats/matches the market (w=0 for ${prediction.sport} ${marketFamily}; use 'market-based' Supported lane instead).`,
      tier,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw,
      pCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      evRaw: Number((pRaw * effectiveLiveOdds - 1).toFixed(4)),
      evCons: Number((pCons * effectiveLiveOdds - 1).toFixed(4)),
      policyVersion,
    });
  }

  let effectivePRaw = pRaw;
  let effectivePCons = pCons;
  if (
    !useSourceCalibratedTierB &&
    blendRow &&
    blendRow.useBlend &&
    blendRow.activeWeight > 0 &&
    typeof oddsSnapshot?.marketProbability === 'number' &&
    Number.isFinite(oddsSnapshot.marketProbability)
  ) {
    const blended = resolveBlendedProbability({
      sport: prediction.sport,
      marketFamily,
      selectionSide: blendSide,
      lineBucket: regEntry.resolvedLineType ?? 'ALL',
      pModel: pRaw,
      modelUncertainty: Math.max(0.02, Math.abs(pRaw - pCons)),
      pMarket: oddsSnapshot.marketProbability,
      marketUncertainty: oddsSnapshot.marketUncertainty ?? 0.03,
    });
    effectivePRaw = blended.pRaw;
    effectivePCons = blended.pCons;
  }

  const evRaw = Number((effectivePRaw * effectiveLiveOdds - 1).toFixed(4));
  const evCons = Number((effectivePCons * effectiveLiveOdds - 1).toFixed(4));

  if (evCons < ACTIVE_POLICY_RULES.minEvCons) {
    return failResult({
      disposition: 'REJECTED',
      reasonCodes: ['NEGATIVE_EV_AT_LIVE_ODDS'],
      reason: `${tier} failed live EV re-check (conservative EV ${(evCons * 100).toFixed(1)}% < 0.0% minimum at SportyBet ${effectiveLiveOdds.toFixed(2)}).`,
      tier,
      validationStatus: valRecord.status,
      marketFamily,
      lineType: regEntry.resolvedLineType,
      pRaw: effectivePRaw,
      pCons: effectivePCons,
      pPrior,
      shrinkageWeight,
      dataQualityScore,
      modelReliability,
      evRaw,
      evCons,
      policyVersion,
    });
  }

  // 8. Snapshot-Bound User Approval Check
  if (requireUserApproval) {
    const appCheck = checkUserApprovalBinding({
      prediction,
      approvalStatus,
      boundApproval,
      oddsSnapshot,
      oddsSnapshotId,
      policyVersion,
    });
    if (!appCheck.ok) {
      return failResult({
        disposition: appCheck.disposition,
        reasonCodes: [appCheck.reasonCode],
        reason: appCheck.reason,
        tier,
        validationStatus: valRecord.status,
        marketFamily,
        lineType: regEntry.resolvedLineType,
        pRaw: effectivePRaw,
        pCons: effectivePCons,
        pPrior,
        shrinkageWeight,
        dataQualityScore,
        modelReliability,
        evRaw,
        evCons,
        policyVersion,
      });
    }
  }

  return {
    ok: true,
    disposition: 'RETAINED',
    reasonCodes: ['ELIGIBLE'],
    primaryReasonCode: 'ELIGIBLE',
    reason: `${tier} (${qualificationTier}/${evidenceLevel}) passed fail-closed checks (${(effectivePCons * 100).toFixed(1)}% pCons, +${(evCons * 100).toFixed(1)}% EV at SportyBet ${effectiveLiveOdds.toFixed(2)}).`,
    tier,
    qualificationTier,
    evidenceLevel,
    validationStatus: valRecord.status,
    marketFamily,
    lineType: regEntry.resolvedLineType,
    pRaw: effectivePRaw,
    pCons: effectivePCons,
    pPrior,
    shrinkageWeight,
    dataQualityScore,
    modelReliability,
    evRaw,
    evCons,
    liveEv: evCons,
    calibrationLabel,
    policyVersion,
  };
}

function checkUserApprovalBinding(params: {
  prediction: AnalyzedPrediction;
  approvalStatus?: SportyBetApprovalStatus | null;
  boundApproval?: BoundSelectionApproval | null;
  oddsSnapshot?: OddsSnapshotRecord | null;
  oddsSnapshotId?: string | null;
  policyVersion: string;
}):
  | { ok: true }
  | { ok: false; disposition: EligibilityDisposition; reasonCode: EligibilityReasonCode; reason: string } {
  const { prediction, approvalStatus, boundApproval, oddsSnapshot, oddsSnapshotId, policyVersion } = params;
  const effectiveStatus = boundApproval?.approvalStatus ?? approvalStatus ?? 'PENDING';
  if (effectiveStatus !== 'APPROVED') {
    return {
      ok: false,
      disposition: 'AWAITING_VERIFICATION',
      reasonCode: 'AWAITING_USER_APPROVAL',
      reason: `Explicit user approval required (current status: ${effectiveStatus}).`,
    };
  }

  if (boundApproval) {
    const predRev = prediction.revision ?? 1;
    if (boundApproval.predictionRevision !== predRev) {
      return {
        ok: false,
        disposition: 'REJECTED',
        reasonCode: 'APPROVAL_BINDING_MISMATCH',
        reason: `Approval bound to prediction revision r${boundApproval.predictionRevision}, but active revision is r${predRev}.`,
      };
    }
    if (boundApproval.policyVersion !== policyVersion) {
      return {
        ok: false,
        disposition: 'REJECTED',
        reasonCode: 'APPROVAL_BINDING_MISMATCH',
        reason: `Approval bound to policy "${boundApproval.policyVersion}", expected "${policyVersion}".`,
      };
    }
    const targetSnapId = oddsSnapshot?.id ?? oddsSnapshotId ?? null;
    if (targetSnapId && boundApproval.oddsSnapshotId !== targetSnapId) {
      return {
        ok: false,
        disposition: 'REJECTED',
        reasonCode: 'APPROVAL_BINDING_MISMATCH',
        reason: `Approval bound to odds snapshot "${boundApproval.oddsSnapshotId ?? 'none'}", but live snapshot is "${targetSnapId}". Re-approve at current price.`,
      };
    }
  }

  return { ok: true };
}

export function toCandidateEvaluationRecord(params: {
  prediction: AnalyzedPrediction;
  evaluation: EligibilityEvaluationResult;
  oddsSnapshotId?: string | null;
  createdAt?: string;
}): CandidateEvaluationRecord {
  const { prediction, evaluation, oddsSnapshotId = null, createdAt = new Date().toISOString() } = params;
  const rev = prediction.revision ?? 1;
  const id = crypto
    .createHash('sha1')
    .update(`${prediction.dateKey}|${prediction.id}|r${rev}|${evaluation.policyVersion}`)
    .digest('hex')
    .slice(0, 16);

  return {
    id,
    dateKey: prediction.dateKey,
    predictionId: prediction.id,
    predictionRevision: rev,
    sport: prediction.sport,
    competition: prediction.competition,
    fixture: prediction.fixture,
    marketFamily: evaluation.marketFamily,
    lineType: evaluation.lineType,
    selection: prediction.ourSelection,
    pRaw: evaluation.pRaw,
    pCons: evaluation.pCons,
    pPrior: evaluation.pPrior,
    shrinkageWeight: evaluation.shrinkageWeight,
    dataQualityScore: evaluation.dataQualityScore,
    modelReliability: evaluation.modelReliability,
    evRaw: evaluation.evRaw,
    evCons: evaluation.evCons,
    validationStatus: evaluation.validationStatus,
    disposition: evaluation.disposition,
    reasonCodes: evaluation.reasonCodes,
    explanation: evaluation.reason,
    policyVersion: evaluation.policyVersion,
    oddsSnapshotId,
    createdAt,
  };
}
