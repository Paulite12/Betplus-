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
