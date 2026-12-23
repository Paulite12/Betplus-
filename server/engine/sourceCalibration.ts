import type {
  AnalyzedPrediction,
  BlockedSportMarketReadiness,
  SourceCalibrationMeta,
} from '../../src/types/prediction';
import { canonicalizeMarketFamily, resolveMarketRegistryEntry } from './marketRegistry';
import { evaluateValidationRecord, resolveCompetitionGroupScope } from './validationRegistry';

export const MIN_SOURCE_CALIBRATION_SAMPLE = 25;
export const DEFAULT_PRIOR_CONCENTRATION_K = 20;
export const SOURCE_CALIBRATED_LEG_CAP = 2;
export const SOURCE_CALIBRATED_LABEL = 'source-calibrated' as const;

export type SourceOddsBand = 'SHORT' | 'MEDIUM' | 'EVEN_PLUS' | 'HIGH';

export interface CalibrationOutcomePoint {
  won: boolean;
  odds: number | null;
  settledAt: string;
  isBackfilled: boolean;
}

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
  oddsSum?: number;
  oddsCount?: number;
  avgOdds?: number | null;
  backfilledCount?: number;
  outcomes?: CalibrationOutcomePoint[];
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
  ciLow95: number;
  ciHigh95: number;
  adjustedCiLow: number;
  multipleComparisonsM: number;
  zCritical: number;
  parentPoolRate: number | null;
  parentSampleSize: number;
  evAtLowerBound: number | null;
  evAtLowerBound95: number | null;
  evAtAdjustedLowerBound: number | null;
  evAtMean: number | null;
  forwardSampleSize: number;
  forwardHitRate: number | null;
  demoted: boolean;
  demotionReason: string | null;
  splitSamplePassed: boolean;
  backfilledCount: number;
  settlementConfirmed: boolean;
  sportybetMappingAvailable: boolean;
}

export interface TopCalibrationSegmentRow {
  segmentKey: string;
  sourceId: string;
  sport: string;
  marketFamily: string;
  oddsBand: SourceOddsBand;
  leagueGroup: string;
  sampleSize: number;
  wins: number;
  losses: number;
  rawHitRate: number;
  avgOdds: number | null;
  breakEvenProb: number | null;
  priorDeVigProbability: number;
  parentPoolRate: number | null;
  parentSampleSize: number;
  posteriorMean: number;
  ciLow95: number;
  ciHigh95: number;
  adjustedCiLow: number;
  zCritical: number;
  multipleComparisonsM: number;
  evAtLowerBound95: number | null;
  evAtAdjustedLowerBound: number | null;
  forwardSampleSize: number;
  forwardHitRate: number | null;
  demoted: boolean;
  demotionReason: string | null;
  backfilledCount: number;
  eligible: boolean;
  settlementConfirmed: boolean;
  sportybetMappingAvailable: boolean;
}

function clampProb(p: number): number {
  if (!Number.isFinite(p)) return 0.5;
  return Number(Math.min(0.99, Math.max(0.01, p)).toFixed(4));
}

/**
 * Peter J. Acklam's rational approximation for the inverse standard normal CDF.
 * Accurate to < 1.15e-9 across (0, 1); used for Bonferroni multiple-comparison z-scores.
 */
export function normalQuantile(p: number): number {
  if (!Number.isFinite(p) || p <= 0) return -3.6;
  if (p >= 1) return 3.6;
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
    1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
    6.680131188771972e1, -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
    3.754408661907416,
  ];
  const plow = 0.02425;
  const phigh = 1 - plow;
  let q: number;
  if (p < plow) {
    q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    );
  }
  if (p <= phigh) {
    q = p - 0.5;
    const r = q * q;
    return (
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
    );
  }
  q = Math.sqrt(-2 * Math.log(1 - p));
  return (
    -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  );
}

export function resolveMultipleComparisonZ(effectiveComparisonsM: number): number {
  const m = Math.max(1, Math.floor(effectiveComparisonsM));
  if (m <= 1) return 1.96;
  // Two-sided Bonferroni tail alpha / (2 * M) with family-wise alpha = 0.05
  const upperProb = 1 - 0.025 / m;
  return Number(Math.min(3.6, Math.max(1.96, normalQuantile(upperProb))).toFixed(4));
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
 * For overlapping markets whose true probabilities sum to > 1 (e.g. Double Chance = 2.0),
 * pass `totalProbability: 2`.
 */
export function deVigProbabilities(
  oddsList: number[],
  options?: { totalProbability?: number }
): number[] {
  const totalProb =
    options?.totalProbability && Number.isFinite(options.totalProbability) && options.totalProbability > 0
      ? options.totalProbability
      : 1;
  const valid = oddsList.filter((o) => Number.isFinite(o) && o > 1.0);
  if (valid.length === 0) return [];
  const raw = valid.map((o) => 1 / o);
  const sum = raw.reduce((acc, v) => acc + v, 0);
  if (sum <= 0) return valid.map(() => clampProb(totalProb / valid.length));
  return raw.map((p) => clampProb((p / sum) * totalProb));
}

/**
 * True proportional bookmaker margin: (sum(1 / odds_i) / totalProbability) - 1.
 * Examples:
 * - Standard 1X2 or 2-way total/handicap (totalProbability = 1): 1/1.9 + 1/1.9 - 1 = 0.0526 (5.26%).
 * - Double Chance (totalProbability = 2): (1/1.18 + 1/1.25 + 1/2.15) / 2 - 1 = 0.0563 (5.63%).
 */
export function computeMarketMargin(
  oddsList: number[] | null | undefined,
  totalProbability = 1
): number | null {
  if (!oddsList || oddsList.length < 2) return null;
  const valid = oddsList.filter((o) => Number.isFinite(o) && o > 1.0);
  if (valid.length < 2) return null;
  const trueTotal = Number.isFinite(totalProbability) && totalProbability > 0 ? totalProbability : 1;
  const sumImplied = valid.reduce((acc, o) => acc + 1 / o, 0);
  if (sumImplied <= 0) return null;
  return Number((sumImplied / trueTotal - 1).toFixed(4));
}

/**
 * Computes a de-vigged SportyBet probability for a single selection.
 * Uses the full market outcome odds when available (respecting `totalProbability`, e.g. 2 for Double Chance);
 * otherwise applies a conservative 6% bookmaker margin haircut (overround ~1.064) to 1/odds.
 */
export function deVigSingleOutcome(
  targetOdds: number,
  completeMarketOdds?: number[] | null,
  options?: { totalProbability?: number }
): number {
  if (!Number.isFinite(targetOdds) || targetOdds <= 1.0) return 0.5;
  const totalProb =
    options?.totalProbability && Number.isFinite(options.totalProbability) && options.totalProbability > 0
      ? options.totalProbability
      : 1;
  if (completeMarketOdds && completeMarketOdds.length >= 2) {
    const valid = completeMarketOdds.filter((o) => Number.isFinite(o) && o > 1.0);
    if (valid.length >= 2) {
      const overround = valid.reduce((acc, o) => acc + 1 / o, 0);
      if (overround > 0.99 * totalProb) {
        return clampProb(((1 / targetOdds) / overround) * totalProb);
      }
    }
  }
  const conservativeOverround = 1.064;
  return clampProb(1 / targetOdds / conservativeOverround);
}

/**
 * Accurate de-vigging for Football Double Chance (`1X`, `12`, `X2`).
 * Double Chance outcomes overlap and sum to **2.0** (every 1X2 outcome appears twice).
 * 1. Preferred: derive from the de-vigged 1X2 book (`p(1X) = p(1) + p(X)`, etc.).
 * 2. Fallback: normalise the 3-way Double Chance book to its true total of 2.0.
 * Margin is always reported from the actual Double Chance book (`sum/2 - 1`) when available.
 */
export function deVigDoubleChance(params: {
  targetOutcome: '1X' | '12' | 'X2';
  dcOdds: number;
  dcBookOdds?: number[] | null;
  odds1X2?: { home: number; draw: number; away: number } | null;
}): {
  probability: number;
  marketMargin: number | null;
  deVigMethod: '1X2_DERIVED' | 'TOTAL_2_NORM' | 'FALLBACK_OVERROUND';
  exactBookDeVig: boolean;
} {
  const dcMargin = computeMarketMargin(params.dcBookOdds, 2);
  const o1 = params.odds1X2;
  if (
    o1 &&
    Number.isFinite(o1.home) && o1.home > 1 &&
    Number.isFinite(o1.draw) && o1.draw > 1 &&
    Number.isFinite(o1.away) && o1.away > 1
  ) {
    const [p1, pX, p2] = deVigProbabilities([o1.home, o1.draw, o1.away], { totalProbability: 1 });
    const raw =
      params.targetOutcome === '1X'
        ? p1 + pX
        : params.targetOutcome === '12'
          ? p1 + p2
          : pX + p2;
    const margin1X2 = computeMarketMargin([o1.home, o1.draw, o1.away], 1);
    return {
      probability: clampProb(raw),
      marketMargin: dcMargin ?? margin1X2,
      deVigMethod: '1X2_DERIVED',
      exactBookDeVig: true,
    };
  }

  const validDc = (params.dcBookOdds ?? []).filter((o) => Number.isFinite(o) && o > 1.0);
  if (validDc.length === 3) {
    return {
      probability: deVigSingleOutcome(params.dcOdds, validDc, { totalProbability: 2 }),
      marketMargin: dcMargin,
      deVigMethod: 'TOTAL_2_NORM',
      exactBookDeVig: true,
    };
  }

  return {
    probability: deVigSingleOutcome(params.dcOdds, null, { totalProbability: 1 }),
    marketMargin: null,
    deVigMethod: 'FALLBACK_OVERROUND',
    exactBookDeVig: false,
  };
}

/**
 * Accurate de-vigging for Draw No Bet (2-way conditional market, push on draw).
 * - Conditional win probability `p(win | non-draw)` sums to 1.0 across [Home, Away].
 * - If 1X2 odds are available, extracts `pDraw` (push probability) so expected return per 100 staked
 *   accurately credits the stake refund on a draw: `100 * (pWin * odds + pDraw * 1)`.
 */
export function deVigDrawNoBet(params: {
  targetSide: 'HOME' | 'AWAY';
  dnbOdds: number;
  dnbBookOdds?: number[] | null;
  odds1X2?: { home: number; draw: number; away: number } | null;
}): {
  conditionalWinProbability: number;
  unconditionalWinProbability: number;
  pushProbability: number | null;
  expectedReturnPer100: number;
  marketMargin: number | null;
  deVigMethod: 'DNB_CONDITIONAL' | '1X2_DERIVED' | 'FALLBACK_OVERROUND';
  exactBookDeVig: boolean;
} {
  const validDnb = (params.dnbBookOdds ?? []).filter((o) => Number.isFinite(o) && o > 1.0);
  const exactDnb = validDnb.length >= 2;
  const dnbMargin = exactDnb ? computeMarketMargin(validDnb, 1) : null;

  let pCond: number;
  let method: 'DNB_CONDITIONAL' | '1X2_DERIVED' | 'FALLBACK_OVERROUND';
  if (exactDnb) {
    pCond = deVigSingleOutcome(params.dnbOdds, validDnb, { totalProbability: 1 });
    method = 'DNB_CONDITIONAL';
  } else if (
    params.odds1X2 &&
    params.odds1X2.home > 1 &&
    params.odds1X2.draw > 1 &&
    params.odds1X2.away > 1
  ) {
    const [p1, , p2] = deVigProbabilities([params.odds1X2.home, params.odds1X2.draw, params.odds1X2.away]);
    const nonDraw = p1 + p2;
    pCond = nonDraw > 0 ? clampProb((params.targetSide === 'HOME' ? p1 : p2) / nonDraw) : 0.5;
    method = '1X2_DERIVED';
  } else {
    pCond = deVigSingleOutcome(params.dnbOdds, null);
    method = 'FALLBACK_OVERROUND';
  }

  let pushProb: number | null = null;
  if (
    params.odds1X2 &&
    params.odds1X2.home > 1 &&
    params.odds1X2.draw > 1 &&
    params.odds1X2.away > 1
  ) {
    const [, pDraw] = deVigProbabilities([params.odds1X2.home, params.odds1X2.draw, params.odds1X2.away]);
    pushProb = clampProb(pDraw);
  }

  const pUncond = pushProb !== null ? clampProb(pCond * (1 - pushProb)) : pCond;
  const expectedReturnPer100 =
    pushProb !== null
      ? Number((100 * (pUncond * params.dnbOdds + pushProb * 1)).toFixed(2))
      : Number((100 * pCond * params.dnbOdds).toFixed(2));

  return {
    conditionalWinProbability: pCond,
    unconditionalWinProbability: pUncond,
    pushProbability: pushProb,
    expectedReturnPer100,
    marketMargin: dnbMargin,
    deVigMethod: method,
    exactBookDeVig: exactDnb || method === '1X2_DERIVED',
  };
}

export type CalibrationInputRow = Pick<
  AnalyzedPrediction,
  'sourceIds' | 'sport' | 'competition' | 'market' | 'ourSelection' | 'odds' | 'status'
> & {
  settledAt?: string | null;
  dateKey?: string | null;
  isBackfilled?: boolean;
};

/**
 * Aggregates BetPulse's own settled (WON/LOST) predictions by
 * (source x sport x marketFamily x oddsBand x leagueGroup).
 * Retains chronological outcomes for split-sample confirmation and forward demotion.
 * Never synthesizes or seeds fake outcomes.
 */
export function buildSourceCalibrationTable(
  settledPredictions: CalibrationInputRow[]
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
    const validOdds =
      pred.odds !== null && pred.odds !== undefined && Number.isFinite(pred.odds) && pred.odds > 1.0
        ? Number(pred.odds)
        : null;
    const settledStamp = String(pred.settledAt || pred.dateKey || '');
    const won = pred.status === 'WON';
    const isBackfilled = Boolean(pred.isBackfilled);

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
        oddsSum: 0,
        oddsCount: 0,
        avgOdds: null,
        backfilledCount: 0,
        outcomes: [],
      };
      if (won) existing.wins += 1;
      else existing.losses += 1;
      if (validOdds !== null) {
        existing.oddsSum = (existing.oddsSum ?? 0) + validOdds;
        existing.oddsCount = (existing.oddsCount ?? 0) + 1;
        existing.avgOdds = Number(((existing.oddsSum ?? 0) / (existing.oddsCount || 1)).toFixed(4));
      }
      if (isBackfilled) {
        existing.backfilledCount = (existing.backfilledCount ?? 0) + 1;
      }
      existing.outcomes = existing.outcomes ?? [];
      existing.outcomes.push({
        won,
        odds: validOdds,
        settledAt: settledStamp,
        isBackfilled,
      });
      existing.sampleSize = existing.wins + existing.losses;
      existing.rawHitRate = Number((existing.wins / existing.sampleSize).toFixed(4));
      table.set(key, existing);
    }
  }

  // Sort outcomes chronologically ascending so forward window inspects newest results
  for (const seg of table.values()) {
    if (seg.outcomes && seg.outcomes.length > 1) {
      const hasAnyTimestamp = seg.outcomes.some((o) => Boolean(o.settledAt));
      if (hasAnyTimestamp) {
        seg.outcomes.sort((a, b) => a.settledAt.localeCompare(b.settledAt));
      }
    }
  }

  return table;
}

export const MIN_PARENT_POOL_SAMPLE = 15;
export const PARENT_POOL_BLEND_WEIGHT = 0.35;
export const FORWARD_DEMOTION_MIN_WINDOW = 8;
export const FORWARD_DEMOTION_MAX_WINDOW = 15;
export const FORWARD_DEMOTION_BREAKEVEN_DROP = 0.08;
export const FORWARD_DEMOTION_ROI_FLOOR = -0.15;

function computeParentPool(
  table: Map<string, SourceCalibrationSegmentStats>,
  sourceId: string,
  sport: string,
  marketFamily: string
): { parentPoolRate: number | null; parentSampleSize: number } {
  let wins = 0;
  let total = 0;
  const srcLow = sourceId.trim().toLowerCase();
  const spLow = sport.trim().toLowerCase();
  const mfLow = marketFamily.trim().toLowerCase();
  for (const seg of table.values()) {
    if (
      seg.sourceId.trim().toLowerCase() === srcLow &&
      seg.sport.trim().toLowerCase() === spLow &&
      seg.marketFamily.trim().toLowerCase() === mfLow
    ) {
      wins += seg.wins;
      total += seg.sampleSize;
    }
  }
  if (total === 0) return { parentPoolRate: null, parentSampleSize: 0 };
  return {
    parentPoolRate: Number((wins / total).toFixed(4)),
    parentSampleSize: total,
  };
}

function evaluateForwardDemotion(
  seg: SourceCalibrationSegmentStats,
  priorDeVig: number,
  minSample: number
): {
  forwardSampleSize: number;
  forwardHitRate: number | null;
  demoted: boolean;
  demotionReason: string | null;
  splitSamplePassed: boolean;
} {
  const outcomes = seg.outcomes ?? [];
  if (outcomes.length < minSample) {
    return {
      forwardSampleSize: 0,
      forwardHitRate: null,
      demoted: false,
      demotionReason: null,
      splitSamplePassed: true,
    };
  }
  // Skip forward-order demotion only if zero timestamps were supplied (unordered legacy fixtures)
  const hasTimestamps = outcomes.some((o) => Boolean(o.settledAt));
  if (!hasTimestamps) {
    return {
      forwardSampleSize: 0,
      forwardHitRate: null,
      demoted: false,
      demotionReason: null,
      splitSamplePassed: true,
    };
  }

  const forwardWindow = Math.min(
    FORWARD_DEMOTION_MAX_WINDOW,
    Math.max(FORWARD_DEMOTION_MIN_WINDOW, Math.floor(outcomes.length * 0.3))
  );
  const recent = outcomes.slice(-forwardWindow);
  const forwardWins = recent.filter((o) => o.won).length;
  const forwardHitRate = Number((forwardWins / recent.length).toFixed(4));

  const withOdds = recent.filter((o) => o.odds !== null && o.odds > 1.0);
  let forwardRoi: number | null = null;
  if (withOdds.length >= 6) {
    const returns = withOdds.reduce((acc, o) => acc + (o.won ? (o.odds as number) : 0), 0);
    forwardRoi = Number(((returns - withOdds.length) / withOdds.length).toFixed(4));
  }

  const trailing10 = outcomes.slice(-Math.min(10, outcomes.length));
  const trailing10Wins = trailing10.filter((o) => o.won).length;

  if (forwardHitRate < priorDeVig - FORWARD_DEMOTION_BREAKEVEN_DROP) {
    return {
      forwardSampleSize: recent.length,
      forwardHitRate,
      demoted: true,
      demotionReason: `Forward hit rate ${(forwardHitRate * 100).toFixed(1)}% (${forwardWins}/${recent.length}) fell >${(FORWARD_DEMOTION_BREAKEVEN_DROP * 100).toFixed(0)}pp below de-vigged break-even ${(priorDeVig * 100).toFixed(1)}%.`,
      splitSamplePassed: false,
    };
  }
  if (forwardRoi !== null && forwardRoi < FORWARD_DEMOTION_ROI_FLOOR) {
    return {
      forwardSampleSize: recent.length,
      forwardHitRate,
      demoted: true,
      demotionReason: `Forward ROI ${(forwardRoi * 100).toFixed(1)}% (${withOdds.length} settled with odds) breached ${(FORWARD_DEMOTION_ROI_FLOOR * 100).toFixed(0)}% demotion floor.`,
      splitSamplePassed: false,
    };
  }
  if (trailing10.length === 10 && priorDeVig >= 0.5 && trailing10Wins <= 3) {
    return {
      forwardSampleSize: recent.length,
      forwardHitRate,
      demoted: true,
      demotionReason: `Acute drawdown: trailing 10 settled picks won only ${trailing10Wins}/10.`,
      splitSamplePassed: false,
    };
  }

  return {
    forwardSampleSize: recent.length,
    forwardHitRate,
    demoted: false,
    demotionReason: null,
    splitSamplePassed: true,
  };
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
 * Estimates a source-calibrated Tier B hit rate using:
 *  - Beta-Binomial shrinkage toward a partially-pooled prior (blending de-vigged SportyBet prob
 *    with the parent source x sport x marketFamily pooled rate when parent n >= 15)
 *  - Multiple-comparison protection (Bonferroni two-sided critical z across all segments with n >= minSample)
 *  - Chronological split-sample / forward-window automatic demotion on weak recent results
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

  // Count testable segments (n >= minSample) for multiple-comparison adjustment
  let testableSegmentsM = 0;
  for (const seg of input.calibrationTable.values()) {
    if (seg.sampleSize >= minSample) testableSegmentsM += 1;
  }
  const multipleComparisonsM = Math.max(1, testableSegmentsM);
  const zCritical = resolveMultipleComparisonZ(multipleComparisonsM);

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

  const srcId = bestSeg?.sourceId ?? input.sourceIds[0].toLowerCase();
  const segKey = bestSeg?.segmentKey ?? buildSegmentKey({
    sourceId: srcId,
    sport: input.sport,
    marketFamily,
    oddsBand,
    leagueGroup,
  });
  const pool = computeParentPool(input.calibrationTable, srcId, input.sport, marketFamily);

  if (!regEntry.settlementConfirmed || !regEntry.sportybetMappingAvailable) {
    return {
      eligible: false,
      label: SOURCE_CALIBRATED_LABEL,
      segmentKey: segKey,
      sourceId: srcId,
      sampleSize: bestSeg?.sampleSize ?? 0,
      wins: bestSeg?.wins ?? 0,
      losses: bestSeg?.losses ?? 0,
      rawHitRate: bestSeg?.rawHitRate ?? 0,
      priorDeVigProbability: priorDeVig,
      shrinkageK: priorK,
      posteriorMean: priorDeVig,
      ciLow: priorDeVig,
      ciHigh: priorDeVig,
      ciLow95: priorDeVig,
      ciHigh95: priorDeVig,
      adjustedCiLow: priorDeVig,
      multipleComparisonsM,
      zCritical,
      parentPoolRate: pool.parentPoolRate,
      parentSampleSize: pool.parentSampleSize,
      evAtLowerBound: null,
      evAtLowerBound95: null,
      evAtAdjustedLowerBound: null,
      evAtMean: null,
      forwardSampleSize: 0,
      forwardHitRate: null,
      demoted: false,
      demotionReason: null,
      splitSamplePassed: false,
      backfilledCount: bestSeg?.backfilledCount ?? 0,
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
      segmentKey: segKey,
      sourceId: srcId,
      sampleSize: n,
      wins: bestSeg?.wins ?? 0,
      losses: bestSeg?.losses ?? 0,
      rawHitRate: bestSeg?.rawHitRate ?? 0,
      priorDeVigProbability: priorDeVig,
      shrinkageK: priorK,
      posteriorMean: priorDeVig,
      ciLow: priorDeVig,
      ciHigh: priorDeVig,
      ciLow95: priorDeVig,
      ciHigh95: priorDeVig,
      adjustedCiLow: priorDeVig,
      multipleComparisonsM,
      zCritical,
      parentPoolRate: pool.parentPoolRate,
      parentSampleSize: pool.parentSampleSize,
      evAtLowerBound: null,
      evAtLowerBound95: null,
      evAtAdjustedLowerBound: null,
      evAtMean: null,
      forwardSampleSize: 0,
      forwardHitRate: null,
      demoted: false,
      demotionReason: null,
      splitSamplePassed: false,
      backfilledCount: bestSeg?.backfilledCount ?? 0,
      settlementConfirmed: true,
      sportybetMappingAvailable: true,
      reason: `Insufficient settled history for source-calibrated Tier B (${n}/${minSample} settled in segment).`,
    };
  }

  // Hierarchical partial pooling: blend de-vigged market prior with parent (source x sport x marketFamily) rate
  const useParentPool =
    pool.parentPoolRate !== null &&
    pool.parentSampleSize >= MIN_PARENT_POOL_SAMPLE &&
    pool.parentSampleSize > bestSeg.sampleSize;
  const effectivePrior = useParentPool
    ? clampProb(
        (1 - PARENT_POOL_BLEND_WEIGHT) * priorDeVig +
          PARENT_POOL_BLEND_WEIGHT * (pool.parentPoolRate as number)
      )
    : priorDeVig;

  // Beta-Binomial conjugate update with partially-pooled prior
  const alpha = bestSeg.wins + effectivePrior * priorK;
  const beta = bestSeg.losses + (1 - effectivePrior) * priorK;
  const total = alpha + beta;
  const posteriorMean = clampProb(alpha / total);
  const variance = (posteriorMean * (1 - posteriorMean)) / (total + 1);
  const sd = Math.sqrt(Math.max(0, variance));

  // Standard 95% two-sided credible interval + Bonferroni multiple-comparison adjusted lower bound
  const ciLow95 = clampProb(posteriorMean - 1.96 * sd);
  const ciHigh95 = clampProb(posteriorMean + 1.96 * sd);
  const adjustedCiLow = clampProb(posteriorMean - zCritical * sd);

  const forward = evaluateForwardDemotion(bestSeg, priorDeVig, minSample);

  const hasLiveOdds =
    input.odds !== null && input.odds !== undefined && Number.isFinite(input.odds) && input.odds > 1.0;
  const evAtLowerBound95 = hasLiveOdds ? Number((ciLow95 * (input.odds as number) - 1).toFixed(4)) : null;
  const evAtAdjustedLowerBound = hasLiveOdds
    ? Number((adjustedCiLow * (input.odds as number) - 1).toFixed(4))
    : null;
  const evAtMean = hasLiveOdds ? Number((posteriorMean * (input.odds as number) - 1).toFixed(4)) : null;

  const eligible =
    !forward.demoted &&
    evAtAdjustedLowerBound !== null &&
    evAtAdjustedLowerBound >= 0;

  let reason: string;
  if (forward.demoted) {
    reason = `DEMOTED source-calibrated Tier B (${bestSeg.wins}/${bestSeg.sampleSize} settled): ${forward.demotionReason}`;
  } else if (eligible) {
    reason = `source-calibrated Tier B (${bestSeg.wins}/${bestSeg.sampleSize} settled, shrunk ${(bestSeg.rawHitRate * 100).toFixed(1)}% -> ${(posteriorMean * 100).toFixed(1)}%, adj LCB ${(adjustedCiLow * 100).toFixed(1)}% [z=${zCritical.toFixed(2)}, M=${multipleComparisonsM}], EV ${((evAtAdjustedLowerBound ?? 0) * 100).toFixed(1)}%).`;
  } else if (hasLiveOdds) {
    reason = `source-calibrated estimate (${bestSeg.wins}/${bestSeg.sampleSize} settled, adj LCB ${(adjustedCiLow * 100).toFixed(1)}% [z=${zCritical.toFixed(2)}, M=${multipleComparisonsM}]) has negative lower-bound EV (${((evAtAdjustedLowerBound ?? 0) * 100).toFixed(1)}%).`;
  } else {
    reason = `source-calibrated estimate requires live SportyBet decimal odds to evaluate EV.`;
  }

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
    ciLow: adjustedCiLow,
    ciHigh: ciHigh95,
    ciLow95,
    ciHigh95,
    adjustedCiLow,
    multipleComparisonsM,
    zCritical,
    parentPoolRate: pool.parentPoolRate,
    parentSampleSize: pool.parentSampleSize,
    evAtLowerBound: evAtAdjustedLowerBound,
    evAtLowerBound95,
    evAtAdjustedLowerBound,
    evAtMean,
    forwardSampleSize: forward.forwardSampleSize,
    forwardHitRate: forward.forwardHitRate,
    demoted: forward.demoted,
    demotionReason: forward.demotionReason,
    splitSamplePassed: forward.splitSamplePassed,
    backfilledCount: bestSeg.backfilledCount ?? 0,
    settlementConfirmed: true,
    sportybetMappingAvailable: true,
    reason,
  };
}

/**
 * Returns the top N largest calibration segments with 95% credible intervals,
 * multiple-comparison-adjusted lower bounds, break-even probability, EV, and demotion status.
 */
export function getTopCalibrationSegments(
  table: Map<string, SourceCalibrationSegmentStats>,
  opts?: { limit?: number; minSample?: number; priorK?: number }
): TopCalibrationSegmentRow[] {
  const limit = Math.max(1, Math.min(50, opts?.limit ?? 10));
  const minSample = opts?.minSample ?? MIN_SOURCE_CALIBRATION_SAMPLE;
  const priorK = opts?.priorK ?? DEFAULT_PRIOR_CONCENTRATION_K;

  let testableSegmentsM = 0;
  for (const seg of table.values()) {
    if (seg.sampleSize >= minSample) testableSegmentsM += 1;
  }
  const multipleComparisonsM = Math.max(1, testableSegmentsM);
  const zCritical = resolveMultipleComparisonZ(multipleComparisonsM);

  const sorted = Array.from(table.values())
    .sort((a, b) => b.sampleSize - a.sampleSize || b.rawHitRate - a.rawHitRate)
    .slice(0, limit);

  return sorted.map((seg) => {
    const avgOdds =
      seg.avgOdds && seg.avgOdds > 1.0
        ? seg.avgOdds
        : seg.oddsBand === 'SHORT'
          ? 1.32
          : seg.oddsBand === 'MEDIUM'
            ? 1.72
            : seg.oddsBand === 'EVEN_PLUS'
              ? 2.35
              : 3.4;
    const hasObservedAvgOdds = Boolean(seg.avgOdds && seg.avgOdds > 1.0);
    const breakEvenProb = hasObservedAvgOdds ? Number((1 / (seg.avgOdds as number)).toFixed(4)) : null;
    const priorDeVig = deVigSingleOutcome(avgOdds, null);
    const regEntry = resolveMarketRegistryEntry(seg.sport, seg.marketFamily, '');
    const pool = computeParentPool(table, seg.sourceId, seg.sport, seg.marketFamily);
    const useParentPool =
      pool.parentPoolRate !== null &&
      pool.parentSampleSize >= MIN_PARENT_POOL_SAMPLE &&
      pool.parentSampleSize > seg.sampleSize;
    const effectivePrior = useParentPool
      ? clampProb(
          (1 - PARENT_POOL_BLEND_WEIGHT) * priorDeVig +
            PARENT_POOL_BLEND_WEIGHT * (pool.parentPoolRate as number)
        )
      : priorDeVig;

    const alpha = seg.wins + effectivePrior * priorK;
    const beta = seg.losses + (1 - effectivePrior) * priorK;
    const total = alpha + beta;
    const posteriorMean = clampProb(alpha / total);
    const sd = Math.sqrt(Math.max(0, (posteriorMean * (1 - posteriorMean)) / (total + 1)));
    const ciLow95 = clampProb(posteriorMean - 1.96 * sd);
    const ciHigh95 = clampProb(posteriorMean + 1.96 * sd);
    const adjustedCiLow = clampProb(posteriorMean - zCritical * sd);
    const forward = evaluateForwardDemotion(seg, priorDeVig, minSample);

    const evAtLowerBound95 = hasObservedAvgOdds
      ? Number((ciLow95 * (seg.avgOdds as number) - 1).toFixed(4))
      : null;
    const evAtAdjustedLowerBound = hasObservedAvgOdds
      ? Number((adjustedCiLow * (seg.avgOdds as number) - 1).toFixed(4))
      : null;

    const eligible =
      regEntry.settlementConfirmed &&
      regEntry.sportybetMappingAvailable &&
      seg.sampleSize >= minSample &&
      !forward.demoted &&
      evAtAdjustedLowerBound !== null &&
      evAtAdjustedLowerBound >= 0;

    return {
      segmentKey: seg.segmentKey,
      sourceId: seg.sourceId,
      sport: seg.sport,
      marketFamily: seg.marketFamily,
      oddsBand: seg.oddsBand,
      leagueGroup: seg.leagueGroup,
      sampleSize: seg.sampleSize,
      wins: seg.wins,
      losses: seg.losses,
      rawHitRate: seg.rawHitRate,
      avgOdds: hasObservedAvgOdds ? seg.avgOdds! : null,
      breakEvenProb,
      priorDeVigProbability: priorDeVig,
      parentPoolRate: pool.parentPoolRate,
      parentSampleSize: pool.parentSampleSize,
      posteriorMean,
      ciLow95,
      ciHigh95,
      adjustedCiLow,
      zCritical,
      multipleComparisonsM,
      evAtLowerBound95,
      evAtAdjustedLowerBound,
      forwardSampleSize: forward.forwardSampleSize,
      forwardHitRate: forward.forwardHitRate,
      demoted: forward.demoted,
      demotionReason: forward.demotionReason,
      backfilledCount: seg.backfilledCount ?? 0,
      eligible,
      settlementConfirmed: regEntry.settlementConfirmed,
      sportybetMappingAvailable: regEntry.sportybetMappingAvailable,
    };
  });
}

export const CALIBRATION_CACHE_TTL_MS = 5 * 60 * 1000;

let cachedCalibrationTable: Map<string, SourceCalibrationSegmentStats> | null = null;
let cachedCalibrationAtMs = 0;
const calibrationInvalidationListeners = new Set<() => void>();

export function registerCalibrationInvalidationListener(fn: () => void): void {
  calibrationInvalidationListeners.add(fn);
}

export function invalidateSourceCalibrationCache(): void {
  cachedCalibrationTable = null;
  cachedCalibrationAtMs = 0;
  for (const fn of calibrationInvalidationListeners) {
    try {
      fn();
    } catch {
      // ignore listener errors during cache invalidation
    }
  }
}

export async function loadCachedSourceCalibrationTable(
  loader: () => Promise<CalibrationInputRow[]>,
  opts?: { forceRefresh?: boolean; ttlMs?: number; nowMs?: number }
): Promise<Map<string, SourceCalibrationSegmentStats>> {
  const nowMs = opts?.nowMs ?? Date.now();
  const ttlMs = opts?.ttlMs ?? CALIBRATION_CACHE_TTL_MS;
  if (
    !opts?.forceRefresh &&
    cachedCalibrationTable &&
    nowMs - cachedCalibrationAtMs < ttlMs
  ) {
    return cachedCalibrationTable;
  }
  const rows = await loader();
  const built = buildSourceCalibrationTable(rows);
  cachedCalibrationTable = built;
  cachedCalibrationAtMs = nowMs;
  return built;
}

/**
 * Checks whether a free automated settlement score provider currently covers a sport.
 * Mirrors the free ESPN scoreboard endpoints in resultsTracker.ts (honest coverage only).
 */
export function hasFreeSettlementProvider(sport: string): boolean {
  const s = (sport || '').trim().toLowerCase();
  if (s === 'football' || s === 'basketball' || s === 'ice hockey' || s === 'baseball') {
    return true;
  }
  return Boolean(process.env.API_SPORTS_KEY?.trim() && (s === 'rugby' || s === 'handball'));
}

export function buildBlockedSportMarketReadiness(params: {
  predictions: Array<
    Pick<AnalyzedPrediction, 'sport' | 'competition' | 'market' | 'ourSelection' | 'decision' | 'tier'>
  >;
  calibrationTable: Map<string, SourceCalibrationSegmentStats>;
  minSample?: number;
}): BlockedSportMarketReadiness[] {
  const minSample = params.minSample ?? MIN_SOURCE_CALIBRATION_SAMPLE;

  // Aggregate settled WON/LOST counts across segments by (sport, marketFamily)
  const settledBySportMarket = new Map<string, { wins: number; losses: number; sampleSize: number }>();
  for (const seg of params.calibrationTable.values()) {
    const k = `${seg.sport.trim().toLowerCase()}||${seg.marketFamily.trim().toLowerCase()}`;
    const cur = settledBySportMarket.get(k) ?? { wins: 0, losses: 0, sampleSize: 0 };
    cur.wins += seg.wins;
    cur.losses += seg.losses;
    cur.sampleSize += seg.sampleSize;
    settledBySportMarket.set(k, cur);
  }

  // Group today's non-published / blocked predictions by (sport, marketFamily)
  const groups = new Map<
    string,
    {
      sport: string;
      marketFamily: string;
      sampleCompetition: string;
      sampleMarket: string;
      sampleSelection: string;
      candidateCount: number;
      allPublishedTierA: boolean;
    }
  >();

  for (const p of params.predictions) {
    const sport = (p.sport || 'Unknown').trim();
    const market = (p.market || 'Unknown').trim();
    const sel = (p.ourSelection || '').trim();
    const marketFamily = canonicalizeMarketFamily(sport, market, sel);
    const k = `${sport.toLowerCase()}||${marketFamily.toLowerCase()}`;
    const isBlocked = p.decision === 'SOURCE_ONLY' || (p.tier ?? 'TIER_C') === 'TIER_C';
    if (!isBlocked) continue;

    const cur = groups.get(k) ?? {
      sport,
      marketFamily,
      sampleCompetition: p.competition || '',
      sampleMarket: market,
      sampleSelection: sel,
      candidateCount: 0,
      allPublishedTierA: false,
    };
    cur.candidateCount += 1;
    groups.set(k, cur);
  }

  const rows: BlockedSportMarketReadiness[] = [];
  for (const [k, g] of groups.entries()) {
    const regEntry = resolveMarketRegistryEntry(g.sport, g.sampleMarket, g.sampleSelection);
    const valRecord = evaluateValidationRecord({
      sport: g.sport,
      competition: g.sampleCompetition,
      market: g.sampleMarket,
      selection: g.sampleSelection,
    });
    const settled = settledBySportMarket.get(k) ?? { wins: 0, losses: 0, sampleSize: 0 };
    const settlementProviderAvailable = hasFreeSettlementProvider(g.sport);
    const settlementConfirmed = regEntry.settlementConfirmed;
    const sportybetMappingAvailable = regEntry.sportybetMappingAvailable;
    const modelValidated = valRecord.deskPublishAllowed;

    const missingPieces: string[] = [];
    if (!settlementConfirmed) missingPieces.push('settlement rule');
    if (!settlementProviderAvailable) missingPieces.push('settlement provider');
    if (!sportybetMappingAvailable) missingPieces.push('SportyBet mapping');
    if (!modelValidated) missingPieces.push('validated model');
    if (settled.sampleSize < minSample) {
      missingPieces.push(`settled history (${settled.sampleSize}/${minSample})`);
    }

    let readinessStatus: BlockedSportMarketReadiness['readinessStatus'] = 'NEEDS_SETTLED_HISTORY';
    if (!settlementConfirmed || !settlementProviderAvailable) {
      readinessStatus = 'MISSING_SETTLEMENT';
    } else if (!sportybetMappingAvailable) {
      readinessStatus = 'MISSING_MAPPING';
    } else if (settled.sampleSize >= minSample) {
      readinessStatus = 'CALIBRATED_READY';
    } else if (!modelValidated) {
      readinessStatus = 'MISSING_MODEL';
    }

    rows.push({
      sport: g.sport,
      marketFamily: g.marketFamily,
      candidateCount: g.candidateCount,
      settledCount: settled.sampleSize,
      minRequired: minSample,
      progressLabel: `${settled.sampleSize}/${minSample}`,
      wins: settled.wins,
      losses: settled.losses,
      settlementConfirmed,
      settlementProviderAvailable,
      sportybetMappingAvailable,
      modelValidated,
      missingPieces,
      missingPieceSummary: missingPieces.length > 0 ? missingPieces.join(', ') : 'Ready (check live EV/odds)',
      readinessStatus,
    });
  }

  return rows.sort((a, b) => b.candidateCount - a.candidateCount || a.sport.localeCompare(b.sport));
}

