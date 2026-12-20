import type {
  AnalyzedPrediction,
  DataQualityLevel,
  EvidenceLevel,
  QualificationTier,
  RankedSingleCandidate,
} from '../../src/types/prediction';
import type { Stage4QuantitativeMetrics } from './quantModels';
import type { SourceCalibrationEstimate } from './sourceCalibration';

export interface EvidenceClassificationInput {
  isModelValidated: boolean;
  hasMarketModelCoverage: boolean;
  hasCompleteStatisticalData: boolean;
  hasEmpiricalTeamStats: boolean;
  dataQuality: DataQualityLevel;
  dataFreshnessIsFresh: boolean;
  hasClaimContradiction: boolean;
  marketConflictDetected: boolean;
  hasAnalyticalConflict?: boolean;
  stage4Quant?: Stage4QuantitativeMetrics;
  sourceCalibration?: SourceCalibrationEstimate | null;
}

export interface EvidenceClassificationResult {
  evidenceLevel: EvidenceLevel;
  qualificationTier: QualificationTier;
  calibrationLabel?: 'source-calibrated' | 'model-validated';
  reason: string;
}

export function classifyEvidenceAndTier(
  input: EvidenceClassificationInput
): EvidenceClassificationResult {
  const {
    isModelValidated,
    hasMarketModelCoverage,
    hasCompleteStatisticalData,
    hasEmpiricalTeamStats,
    dataQuality,
    dataFreshnessIsFresh,
    hasClaimContradiction,
    marketConflictDetected,
    hasAnalyticalConflict = false,
    stage4Quant,
    sourceCalibration,
  } = input;

  const pRaw = stage4Quant?.pRaw ?? null;
  const evCons = stage4Quant?.evCons ?? null;
  const dqScore = stage4Quant?.dataQualityScore ?? 0;
  const divergenceFlagged = Boolean(stage4Quant?.divergenceFlagged);

  // Source-calibrated Tier B path: when no validated quantitative model covers this
  // sport/market/league, allow Tier B ONLY from BetPulse's own settled history with
  // confirmed settlement rule, minimum sample, shrinkage toward de-vigged SportyBet odds,
  // and non-negative lower-bound EV.
  if (
    (!isModelValidated || !hasMarketModelCoverage) &&
    !hasClaimContradiction &&
    sourceCalibration?.eligible &&
    sourceCalibration.settlementConfirmed &&
    sourceCalibration.sportybetMappingAvailable
  ) {
    return {
      evidenceLevel: 'L1',
      qualificationTier: 'TIER_B',
      calibrationLabel: 'source-calibrated',
      reason: sourceCalibration.reason,
    };
  }

  if (
    !isModelValidated ||
    !hasMarketModelCoverage ||
    pRaw === null ||
    !dataFreshnessIsFresh ||
    dataQuality === 'MISSING' ||
    dataQuality === 'SYNTHETIC_BLOCKED' ||
    dataQuality === 'STALE' ||
    hasClaimContradiction
  ) {
    const reason = hasClaimContradiction
      ? 'L0 / TIER_C: Independent data contradicts scraped source claim.'
      : !isModelValidated || !hasMarketModelCoverage
        ? 'L0 / TIER_C: Sport or market lacks validated quantitative model coverage.'
        : 'L0 / TIER_C: Independent statistical evidence is missing or stale.';
    return {
      evidenceLevel: 'L0',
      qualificationTier: 'TIER_C',
      reason,
    };
  }

  let evidenceLevel: EvidenceLevel = 'L1';
  if (
    hasCompleteStatisticalData &&
    hasEmpiricalTeamStats &&
    dqScore >= 0.72 &&
    !marketConflictDetected &&
    !hasAnalyticalConflict
  ) {
    evidenceLevel = 'L3';
  } else if (
    hasEmpiricalTeamStats &&
    dqScore >= 0.52 &&
    !marketConflictDetected &&
    !hasAnalyticalConflict
  ) {
    evidenceLevel = 'L2';
  }

  if (evCons !== null && evCons < 0) {
    return {
      evidenceLevel,
      qualificationTier: 'TIER_C',
      reason: `${evidenceLevel} / TIER_C: Negative conservative EV (${(evCons * 100).toFixed(1)}%) excluded from desk.`,
    };
  }

  if (
    (evidenceLevel === 'L3' || evidenceLevel === 'L2') &&
    (!divergenceFlagged || dqScore >= 0.72) &&
    !hasAnalyticalConflict &&
    !marketConflictDetected
  ) {
    return {
      evidenceLevel,
      qualificationTier: 'TIER_A',
      reason: `${evidenceLevel} / TIER_A: Verified independent statistical backing (${Math.round(dqScore * 100)}% data quality), eligible across all risk profiles including LOW_RISK.`,
    };
  }

  return {
    evidenceLevel,
    qualificationTier: 'TIER_B',
    reason: `${evidenceLevel} / TIER_B: Partial statistical coverage or elevated variance; admitted with Tier B exposure caps outside LOW_RISK.`,
  };
}

export function rankQualifiedSingles(
  predictions: AnalyzedPrediction[],
  limit = 25
): RankedSingleCandidate[] {
  const candidates: RankedSingleCandidate[] = [];

  for (const pred of predictions) {
    if (pred.decision !== 'PUBLISHED' || pred.status !== 'PENDING') continue;
    const tier = pred.tier ?? 'TIER_B';
    if (tier === 'TIER_C') continue;
    if (pred.odds === null || !Number.isFinite(pred.odds) || pred.odds <= 1.0) continue;
    const evidenceLevel = pred.evidenceLevel ?? 'L1';
    const pRaw = pred.modelEvaluation?.modelProbability ?? pred.estimatedProbability;
    const pCons = pred.pCons ?? pred.estimatedProbability;
    const evRaw = pred.expectedValue ?? Number((pRaw * pred.odds - 1).toFixed(4));
    const evCons = pred.evCons ?? Number((pCons * pred.odds - 1).toFixed(4));
    if (evCons < 0) continue;

    const dqBonus =
      evidenceLevel === 'L3' ? 0.14 : evidenceLevel === 'L2' ? 0.09 : 0.03;
    const tierBonus = tier === 'TIER_A' ? 0.12 : 0.02;
    const evComponent = Math.min(0.45, Math.max(0, evCons) * 1.4);
    const compositeScore = Number(
      (pCons * 0.48 + evComponent + dqBonus + tierBonus).toFixed(4)
    );

    candidates.push({
      predictionId: pred.id,
      sport: pred.sport,
      competition: pred.competition,
      fixture: pred.fixture,
      startTime: pred.startTime,
      market: pred.market,
      selection: pred.ourSelection,
      odds: pred.odds,
      pRaw,
      pCons,
      evRaw,
      evCons,
      evidenceLevel,
      tier,
      compositeScore,
      explanation: `${tier} (${evidenceLevel}) · pCons ${(pCons * 100).toFixed(1)}% · EV ${(evCons * 100).toFixed(1)}%`,
      mainRiskWarning: pred.mainRiskWarning || 'Pre-match variance remains active.',
    });
  }

  candidates.sort((a, b) => b.compositeScore - a.compositeScore || b.pCons - a.pCons);
  return candidates.slice(0, limit);
}
