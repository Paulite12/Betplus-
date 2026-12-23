import type {
  MeasuredLiftMetrics,
  MeasuredLiftResponse,
  MeasuredLiftSourceRow,
} from '../../src/types/prediction';

export interface SettledLiftInputRow {
  id: string;
  sourceIds: string[];
  decision: string;
  estimatedProbability: number | null;
  odds: number | null;
  status: 'WON' | 'LOST' | string;
  isBackfilled?: boolean;
}

function round4(n: number): number {
  return Number(n.toFixed(4));
}

function round5(n: number): number {
  return Number(n.toFixed(5));
}

export function computeLiftMetrics(rows: ReadonlyArray<SettledLiftInputRow>): MeasuredLiftMetrics {
  const settled = rows.filter((r) => r.status === 'WON' || r.status === 'LOST');
  const n = settled.length;
  if (n === 0) {
    return {
      sampleSize: 0,
      wins: 0,
      losses: 0,
      hitRate: null,
      brierScore: null,
      roi: null,
      avgOdds: null,
    };
  }

  let wins = 0;
  let brierSum = 0;
  let brierCount = 0;
  let profitSum = 0;
  let roiCount = 0;
  let oddsSum = 0;

  for (const r of settled) {
    const won = r.status === 'WON' ? 1 : 0;
    wins += won;

    if (
      typeof r.estimatedProbability === 'number' &&
      Number.isFinite(r.estimatedProbability) &&
      r.estimatedProbability >= 0 &&
      r.estimatedProbability <= 1
    ) {
      brierSum += (r.estimatedProbability - won) ** 2;
      brierCount += 1;
    }

    if (typeof r.odds === 'number' && Number.isFinite(r.odds) && r.odds > 1.0) {
      profitSum += won === 1 ? r.odds - 1 : -1;
      oddsSum += r.odds;
      roiCount += 1;
    }
  }

  return {
    sampleSize: n,
    wins,
    losses: n - wins,
    hitRate: round4(wins / n),
    brierScore: brierCount > 0 ? round5(brierSum / brierCount) : null,
    roi: roiCount > 0 ? round4(profitSum / roiCount) : null,
    avgOdds: roiCount > 0 ? round4(oddsSum / roiCount) : null,
  };
}

function isRetainedPick(row: SettledLiftInputRow): boolean {
  return String(row.decision || '').trim().toUpperCase() === 'PUBLISHED';
}

/**
 * Computes empirical measured lift: BetPulse-retained (PUBLISHED) picks
 * versus ALL settled picks per source (hit rate, Brier score, flat-unit ROI).
 * Never claims lift when sample size is small (< 10 retained) or deltas fail to improve.
 */
export function computeMeasuredLiftReport(
  allRows: ReadonlyArray<SettledLiftInputRow>,
  options?: { includeBackfilled?: boolean; now?: Date; minRetainedForClaim?: number }
): MeasuredLiftResponse {
  const includeBackfilled = Boolean(options?.includeBackfilled);
  const minRetained = options?.minRetainedForClaim ?? 10;

  const filtered = allRows.filter(
    (r) =>
      (r.status === 'WON' || r.status === 'LOST') &&
      (includeBackfilled || !r.isBackfilled)
  );

  const retainedAll = filtered.filter(isRetainedPick);
  const overallAllMetrics = computeLiftMetrics(filtered);
  const overallRetainedMetrics = computeLiftMetrics(retainedAll);

  const diffNullable = (a: number | null, b: number | null, digits = 4): number | null => {
    if (a === null || b === null) return null;
    return Number((a - b).toFixed(digits));
  };

  const bySourceMap = new Map<string, SettledLiftInputRow[]>();
  for (const r of filtered) {
    const sources =
      Array.isArray(r.sourceIds) && r.sourceIds.length > 0 ? r.sourceIds : ['unknown'];
    for (const rawSrc of sources) {
      const sid = String(rawSrc || 'unknown').trim().toLowerCase();
      if (!bySourceMap.has(sid)) bySourceMap.set(sid, []);
      bySourceMap.get(sid)!.push(r);
    }
  }

  const bySource: MeasuredLiftSourceRow[] = [];
  for (const [sourceId, sRows] of bySourceMap.entries()) {
    const allM = computeLiftMetrics(sRows);
    const retRows = sRows.filter(isRetainedPick);
    const retM = computeLiftMetrics(retRows);

    const hitRateLift = diffNullable(retM.hitRate, allM.hitRate, 4);
    // For Brier, lower is better: positive lift = allBrier - retainedBrier
    const brierLift = diffNullable(allM.brierScore, retM.brierScore, 5);
    const roiLift = diffNullable(retM.roi, allM.roi, 4);

    const sufficient = retM.sampleSize >= minRetained;
    const positiveRoiLift = roiLift !== null && roiLift > 0;
    const positiveBrierLift = brierLift !== null && brierLift > 0;
    const hasMeasuredPositiveLift = sufficient && positiveRoiLift && positiveBrierLift;

    let note: string;
    if (retM.sampleSize === 0) {
      note = `No settled BetPulse-retained picks for ${sourceId} (all picks n=${allM.sampleSize}); cannot claim lift.`;
    } else if (!sufficient) {
      note = `Insufficient retained sample (n=${retM.sampleSize} < ${minRetained}) for ${sourceId}; directional only — do not claim lift.`;
    } else if (hasMeasuredPositiveLift) {
      note = `Measured positive lift on both Brier (+${brierLift?.toFixed(4)}) and ROI (+${((roiLift ?? 0) * 100).toFixed(2)}%) at n=${retM.sampleSize}.`;
    } else {
      note = `No consistent positive lift across both Brier and ROI (n=${retM.sampleSize}, Brier lift ${brierLift?.toFixed(4) ?? 'n/a'}, ROI lift ${roiLift !== null ? `${(roiLift * 100).toFixed(2)}%` : 'n/a'}).`;
    }

    bySource.push({
      sourceId,
      allPicks: allM,
      retainedPicks: retM,
      hitRateLift,
      brierLift,
      roiLift,
      hasMeasuredPositiveLift,
      note,
    });
  }

  bySource.sort((a, b) => b.allPicks.sampleSize - a.allPicks.sampleSize);

  return {
    generatedAt: (options?.now ?? new Date()).toISOString(),
    includeBackfilled,
    totalSettledPredictions: filtered.length,
    totalRetainedSettled: retainedAll.length,
    overall: {
      allPicks: overallAllMetrics,
      retainedPicks: overallRetainedMetrics,
      hitRateLift: diffNullable(overallRetainedMetrics.hitRate, overallAllMetrics.hitRate, 4),
      brierLift: diffNullable(overallAllMetrics.brierScore, overallRetainedMetrics.brierScore, 5),
      roiLift: diffNullable(overallRetainedMetrics.roi, overallAllMetrics.roi, 4),
    },
    bySource,
  };
}

export interface SourceTrackRecord {
  sourceId: string;
  sampleSize: number;
  wins: number;
  losses: number;
  hitRate: number | null;
  roi: number | null;
  brierScore: number | null;
  /** Bayesian-shrunk ROI toward 0% (prior weight k=25) so small samples don't dominate ranking. */
  shrunkRoi: number;
}

const SOURCE_TRACK_PRIOR_K = 25;

/**
 * Builds a per-source historical track-record map from settled predictions.
 * Uses Bayesian shrinkage toward 0% ROI so sources with strong real samples
 * rank slightly ahead of weaker sources without overriding bookmaker margin math.
 */
export function buildSourceTrackRecordMap(
  allRows: ReadonlyArray<SettledLiftInputRow>,
  options?: { includeBackfilled?: boolean }
): Map<string, SourceTrackRecord> {
  const includeBackfilled = Boolean(options?.includeBackfilled);
  const bySource = new Map<string, SettledLiftInputRow[]>();

  for (const r of allRows) {
    if (r.status !== 'WON' && r.status !== 'LOST') continue;
    if (!includeBackfilled && r.isBackfilled) continue;
    const sources = Array.isArray(r.sourceIds) && r.sourceIds.length > 0 ? r.sourceIds : [];
    for (const rawSrc of sources) {
      const sid = String(rawSrc || '').trim().toLowerCase();
      if (!sid) continue;
      if (!bySource.has(sid)) bySource.set(sid, []);
      bySource.get(sid)!.push(r);
    }
  }

  const out = new Map<string, SourceTrackRecord>();
  for (const [sourceId, rows] of bySource.entries()) {
    const metrics = computeLiftMetrics(rows);
    const roiRaw = metrics.roi ?? 0;
    const shrunkRoi =
      metrics.sampleSize > 0
        ? round4((roiRaw * metrics.sampleSize) / (metrics.sampleSize + SOURCE_TRACK_PRIOR_K))
        : 0;
    out.set(sourceId, {
      sourceId,
      sampleSize: metrics.sampleSize,
      wins: metrics.wins,
      losses: metrics.losses,
      hitRate: metrics.hitRate,
      roi: metrics.roi,
      brierScore: metrics.brierScore,
      shrunkRoi,
    });
  }
  return out;
}

/**
 * Selects the strongest settled track record among a prediction's source IDs
 * (preferring sources with real sample size >= 10, then highest shrunk ROI).
 */
export function resolvePredictionSourceTrackRecord(
  sourceIds: ReadonlyArray<string> | undefined | null,
  trackMap: Map<string, SourceTrackRecord> | undefined | null
): SourceTrackRecord | null {
  if (!trackMap || trackMap.size === 0 || !Array.isArray(sourceIds) || sourceIds.length === 0) {
    return null;
  }
  let best: SourceTrackRecord | null = null;
  for (const rawId of sourceIds) {
    const sid = String(rawId || '').trim().toLowerCase();
    const rec = trackMap.get(sid);
    if (!rec) continue;
    if (!best) {
      best = rec;
      continue;
    }
    const recTrusted = rec.sampleSize >= 10;
    const bestTrusted = best.sampleSize >= 10;
    if (recTrusted && !bestTrusted) {
      best = rec;
    } else if (recTrusted === bestTrusted && rec.shrunkRoi > best.shrunkRoi) {
      best = rec;
    }
  }
  return best;
}

/**
 * Converts a source's shrunk ROI into a bounded ranking adjustment in E[return]/100 units
 * (capped to ±3.5 points per 100 staked) so track record breaks ties and favors stronger
 * tipsters without masking bad odds or high margins.
 */
export function computeSourceReturnAdjustment(record: SourceTrackRecord | null): number {
  if (!record || record.sampleSize < 5) return 0;
  const rawBonus = record.shrunkRoi * 30;
  return Number(Math.max(-3.5, Math.min(3.5, rawBonus)).toFixed(3));
}

