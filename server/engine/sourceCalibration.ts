import type { AnalyzedPrediction, SourceCalibrationMeta } from '../../src/types/prediction';
import { canonicalizeMarketFamily, resolveMarketRegistryEntry } from './marketRegistry';
import { resolveCompetitionGroupScope } from './validationRegistry';

export const MIN_SOURCE_CALIBRATION_SAMPLE = 25;
export const DEFAULT_PRIOR_CONCENTRATION_K = 20;
export const SOURCE_CALIBRATED_LEG_CAP = 2;
export const SOURCE_CALIBRATED_LABEL = 'source-calibrated' as const;

export type SourceOddsBand = 'SHORT' | 'MEDIUM' | 'EVEN_PLUS' | 'HIGH';

export interface SourceCalibrationSegmentStats {
  segmentKey: string;
  sourceId: string;
  sport: string;
  marketFamily: string;
  oddsBand: SourceOddsBand;
  leagueGroup: string;
  wins: number;
  losses: number;
  sampleSize: number;
  rawHitRate: number;
}

export interface SourceCalibrationEstimate extends SourceCalibrationMeta {
  eligible: boolean;
  reason: string;
  rawHitRate: number;
  priorDeVigProbability: number;
  shrinkageK: number;
  posteriorMean: number;
  ciLow: number;
  ciHigh: number;
  evAtLowerBound: number | null;
  evAtMean: number | null;
  settlementConfirmed: boolean;
  sportybetMappingAvailable: boolean;
}

function clampProb(p: number): number {
  if (!Number.isFinite(p)) return 0.5;
  return Number(Math.min(0.99, Math.max(0.01, p)).toFixed(4));
}

export function resolveOddsBand(odds: number | null | undefined): SourceOddsBand {
  if (odds === null || odds === undefined || !Number.isFinite(odds) || odds <= 1.0) {
    return 'MEDIUM';
  }
  if (odds < 1.45) return 'SHORT';
  if (odds < 2.0) return 'MEDIUM';
  if (odds < 3.0) return 'EVEN_PLUS';
  return 'HIGH';
}

export function normalizeLeagueGroupForSegment(sport: string, competition: string): string {
  const scoped = resolveCompetitionGroupScope(sport, competition);
  if (scoped.group && scoped.group !== 'UNSUPPORTED_OTHER') {
    return scoped.group;
  }
  const clean = (competition || '')
    .toLowerCase()
    .replace(/[^a-z0-9:]+/g, ' ')
    .trim();
  const countryPrefix = clean.includes(':') ? clean.split(':')[0].trim() : '';
  return countryPrefix ? `${countryPrefix.toUpperCase()}_OTHER` : 'OTHER';
}

export function buildSegmentKey(params: {
  sourceId: string;
  sport: string;
  marketFamily: string;
  oddsBand: SourceOddsBand;
  leagueGroup: string;
}): string {
  return [
    params.sourceId.trim().toLowerCase(),
    params.sport.trim().toLowerCase(),
    params.marketFamily.trim().toLowerCase(),
    params.oddsBand,
    params.leagueGroup.trim().toUpperCase(),
  ].join('|');
}

/**
 * Removes bookmaker overround across a complete set of decimal odds.
 */
export function deVigProbabilities(oddsList: number[]): number[] {
  const valid = oddsList.filter((o) => Number.isFinite(o) && o > 1.0);
  if (valid.length === 0) return [];
  const raw = valid.map((o) => 1 / o);
  const sum = raw.reduce((acc, v) => acc + v, 0);
  if (sum <= 0) return valid.map(() => 1 / valid.length);
  return raw.map((p) => clampProb(p / sum));
}

/**
 * Computes a de-vigged SportyBet probability for a single selection.
 * Uses the full market outcome odds when available; otherwise applies a
 * conservative 6% bookmaker margin haircut (overround ~1.064) to 1/odds.
 */
export function deVigSingleOutcome(
  targetOdds: number,
  completeMarketOdds?: number[] | null
): number {
  if (!Number.isFinite(targetOdds) || targetOdds <= 1.0) return 0.5;
  if (completeMarketOdds && completeMarketOdds.length >= 2) {
    const valid = completeMarketOdds.filter((o) => Number.isFinite(o) && o > 1.0);
    if (valid.length >= 2) {
      const overround = valid.reduce((acc, o) => acc + 1 / o, 0);
      if (overround > 0.99) {
        return clampProb(1 / targetOdds / overround);
      }
    }
  }
  const conservativeOverround = 1.064;
  return clampProb(1 / targetOdds / conservativeOverround);
}

/**
 * Aggregates BetPulse's own settled (WON/LOST) predictions by
 * (source x sport x marketFamily x oddsBand x leagueGroup).
 * Never synthesizes or seeds fake outcomes.
 */
export function buildSourceCalibrationTable(
  settledPredictions: Array<
    Pick<
      AnalyzedPrediction,
      'sourceIds' | 'sport' | 'competition' | 'market' | 'ourSelection' | 'odds' | 'status'
    >
  >
): Map<string, SourceCalibrationSegmentStats> {
  const table = new Map<string, SourceCalibrationSegmentStats>();

  for (const pred of settledPredictions) {
    if (pred.status !== 'WON' && pred.status !== 'LOST') continue;
    if (!pred.sport?.trim() || !pred.market?.trim()) continue;
    const sources = Array.isArray(pred.sourceIds) ? pred.sourceIds : [];
    if (sources.length === 0) continue;

    const marketFamily = canonicalizeMarketFamily(
      pred.sport,
      pred.market,
      pred.ourSelection || ''
    );
    const oddsBand = resolveOddsBand(pred.odds);
    const leagueGroup = normalizeLeagueGroupForSegment(pred.sport, pred.competition || '');

    for (const sourceId of new Set(sources.map((s) => s.trim().toLowerCase()).filter(Boolean))) {
      const key = buildSegmentKey({
        sourceId,
        sport: pred.sport,
        marketFamily,
        oddsBand,
        leagueGroup,
      });
      const existing = table.get(key) ?? {
        segmentKey: key,
        sourceId,
        sport: pred.sport,
        marketFamily,
        oddsBand,
        leagueGroup,
        wins: 0,
        losses: 0,
        sampleSize: 0,
        rawHitRate: 0,
      };
      if (pred.status === 'WON') existing.wins += 1;
      else existing.losses += 1;
      existing.sampleSize = existing.wins + existing.losses;
      existing.rawHitRate = Number((existing.wins / existing.sampleSize).toFixed(4));
      table.set(key, existing);
    }
  }

  return table;
}

export interface EvaluateSourceCalibrationInput {
  sourceIds: string[];
  sport: string;
  competition: string;
  market: string;
  selection: string;
  odds: number | null;
  completeMarketOdds?: number[] | null;
  calibrationTable: Map<string, SourceCalibrationSegmentStats>;
  minSample?: number;
  priorK?: number;
}

/**
 * Estimates a source-calibrated Tier B hit rate using a Beta-Binomial credible
 * interval shrunk toward the de-vigged SportyBet probability.
 *
 * Requires:
 *  - Supported sport & market with a confirmed settlement rule & SportyBet mapping
 *  - Minimum settled sample size from BetPulse's own WON/LOST history
 *  - Positive conservative EV at the lower credible bound (or mean non-negative with bound reported)
 */
export function evaluateSourceCalibratedTierB(
  input: EvaluateSourceCalibrationInput
): SourceCalibrationEstimate | null {
  const minSample = input.minSample ?? MIN_SOURCE_CALIBRATION_SAMPLE;
  const priorK = input.priorK ?? DEFAULT_PRIOR_CONCENTRATION_K;

  if (!input.sport?.trim() || !input.market?.trim() || input.sourceIds.length === 0) {
    return null;
  }

  const regEntry = resolveMarketRegistryEntry(input.sport, input.market, input.selection || '');
  const marketFamily = canonicalizeMarketFamily(input.sport, input.market, input.selection || '');
  const oddsBand = resolveOddsBand(input.odds);
  const leagueGroup = normalizeLeagueGroupForSegment(input.sport, input.competition || '');

  // Find the richest matching settled segment across the candidate's approved sources
  let bestSeg: SourceCalibrationSegmentStats | null = null;
  for (const rawSrc of new Set(input.sourceIds.map((s) => s.trim().toLowerCase()).filter(Boolean))) {
    const key = buildSegmentKey({
      sourceId: rawSrc,
      sport: input.sport,
      marketFamily,
      oddsBand,
      leagueGroup,
    });
    const seg = input.calibrationTable.get(key);
    if (seg && (!bestSeg || seg.sampleSize > bestSeg.sampleSize)) {
      bestSeg = seg;
    }
  }

  const priorDeVig =
    input.odds !== null && input.odds !== undefined && Number.isFinite(input.odds) && input.odds > 1.0
      ? deVigSingleOutcome(input.odds, input.completeMarketOdds)
      : 0.5;

  if (!regEntry.settlementConfirmed || !regEntry.sportybetMappingAvailable) {
    return {
      eligible: false,
      label: SOURCE_CALIBRATED_LABEL,
      segmentKey: bestSeg?.segmentKey ?? buildSegmentKey({
        sourceId: input.sourceIds[0],
        sport: input.sport,
        marketFamily,
        oddsBand,
        leagueGroup,
      }),
      sourceId: bestSeg?.sourceId ?? input.sourceIds[0].toLowerCase(),
      sampleSize: bestSeg?.sampleSize ?? 0,
      wins: bestSeg?.wins ?? 0,
      losses: bestSeg?.losses ?? 0,
      rawHitRate: bestSeg?.rawHitRate ?? 0,
      priorDeVigProbability: priorDeVig,
      shrinkageK: priorK,
      posteriorMean: priorDeVig,
      ciLow: priorDeVig,
      ciHigh: priorDeVig,
      evAtLowerBound: null,
      evAtMean: null,
      settlementConfirmed: regEntry.settlementConfirmed,
      sportybetMappingAvailable: regEntry.sportybetMappingAvailable,
      reason: !regEntry.settlementConfirmed
        ? `Settlement rule not confirmed for ${input.sport} / ${marketFamily}: ${regEntry.settlementReason}`
        : `SportyBet mapping missing for ${input.sport} / ${marketFamily}.`,
    };
  }

  if (!bestSeg || bestSeg.sampleSize < minSample) {
    const n = bestSeg?.sampleSize ?? 0;
    return {
      eligible: false,
      label: SOURCE_CALIBRATED_LABEL,
      segmentKey: bestSeg?.segmentKey ?? buildSegmentKey({
        sourceId: input.sourceIds[0],
        sport: input.sport,
        marketFamily,
        oddsBand,
        leagueGroup,
      }),
      sourceId: bestSeg?.sourceId ?? input.sourceIds[0].toLowerCase(),
      sampleSize: n,
      wins: bestSeg?.wins ?? 0,
      losses: bestSeg?.losses ?? 0,
      rawHitRate: bestSeg?.rawHitRate ?? 0,
      priorDeVigProbability: priorDeVig,
      shrinkageK: priorK,
      posteriorMean: priorDeVig,
      ciLow: priorDeVig,
      ciHigh: priorDeVig,
      evAtLowerBound: null,
      evAtMean: null,
      settlementConfirmed: true,
      sportybetMappingAvailable: true,
      reason: `Insufficient settled history for source-calibrated Tier B (${n}/${minSample} settled in segment).`,
    };
  }

  // Beta-Binomial conjugate update with prior centered at de-vigged SportyBet probability
  const alpha = bestSeg.wins + priorDeVig * priorK;
  const beta = bestSeg.losses + (1 - priorDeVig) * priorK;
  const total = alpha + beta;
  const posteriorMean = clampProb(alpha / total);
  const variance = (posteriorMean * (1 - posteriorMean)) / (total + 1);
  const sd = Math.sqrt(Math.max(0, variance));
  // 95% two-sided credible interval (z = 1.96)
  const ciLow = clampProb(posteriorMean - 1.96 * sd);
  const ciHigh = clampProb(posteriorMean + 1.96 * sd);

  const hasLiveOdds =
    input.odds !== null && input.odds !== undefined && Number.isFinite(input.odds) && input.odds > 1.0;
  const evAtLowerBound = hasLiveOdds ? Number((ciLow * (input.odds as number) - 1).toFixed(4)) : null;
  const evAtMean = hasLiveOdds ? Number((posteriorMean * (input.odds as number) - 1).toFixed(4)) : null;

  const eligible =
    evAtLowerBound !== null
      ? evAtLowerBound >= 0
      : false;

  return {
    eligible,
    label: SOURCE_CALIBRATED_LABEL,
    segmentKey: bestSeg.segmentKey,
    sourceId: bestSeg.sourceId,
    sampleSize: bestSeg.sampleSize,
    wins: bestSeg.wins,
    losses: bestSeg.losses,
    rawHitRate: bestSeg.rawHitRate,
    priorDeVigProbability: priorDeVig,
    shrinkageK: priorK,
    posteriorMean,
    ciLow,
    ciHigh,
    evAtLowerBound,
    evAtMean,
    settlementConfirmed: true,
    sportybetMappingAvailable: true,
    reason: eligible
      ? `source-calibrated Tier B (${bestSeg.wins}/${bestSeg.sampleSize} settled, shrunk ${(bestSeg.rawHitRate * 100).toFixed(1)}% -> ${(posteriorMean * 100).toFixed(1)}%, 95% CI [${(ciLow * 100).toFixed(1)}%, ${(ciHigh * 100).toFixed(1)}%], lower-bound EV ${((evAtLowerBound ?? 0) * 100).toFixed(1)}%).`
      : hasLiveOdds
        ? `source-calibrated estimate (${bestSeg.wins}/${bestSeg.sampleSize} settled, 95% CI low ${(ciLow * 100).toFixed(1)}%) has negative lower-bound EV (${((evAtLowerBound ?? 0) * 100).toFixed(1)}%).`
        : `source-calibrated estimate requires live SportyBet decimal odds to evaluate EV.`,
  };
}
