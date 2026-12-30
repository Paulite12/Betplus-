import type {
  AnalyzedPrediction,
  PerformanceBreakdownRow,
  PerformanceSummary,
  RejectedOutcomeAuditRow,
} from '../../src/types/prediction';
import { formatLagosDisplayDate, normalizeConfidenceTier } from './marketMath';

export const MINIMUM_CALIBRATION_SAMPLE_THRESHOLD = 30;

export function buildPerformanceBreakdown(
  items: AnalyzedPrediction[],
  keyExtractor: (item: AnalyzedPrediction) => string[],
  minimumSampleThreshold = MINIMUM_CALIBRATION_SAMPLE_THRESHOLD
): PerformanceBreakdownRow[] {
  const groups = new Map<string, AnalyzedPrediction[]>();
  for (const item of items) {
    for (const k of keyExtractor(item)) {
      const list = groups.get(k) ?? [];
      list.push(item);
      groups.set(k, list);
    }
  }

  const rows: PerformanceBreakdownRow[] = [];
  for (const [key, list] of groups.entries()) {
    const won = list.filter((x) => x.status === 'WON').length;
    const lost = list.filter((x) => x.status === 'LOST').length;
    const voided = list.filter((x) => x.status === 'VOID').length;
    const pending = list.filter((x) => x.status === 'PENDING').length;
    const unconfirmed = list.filter((x) => x.status === 'RESULT UNCONFIRMED').length;
    const settledNonVoid = won + lost;
    const winRate = settledNonVoid > 0 ? Number(((won / settledNonVoid) * 100).toFixed(1)) : null;

    const probs = list
      .map((x) => x.estimatedProbability)
      .filter((p) => Number.isFinite(p));
    const avgEstimatedProb = probs.length
      ? Number(((probs.reduce((a, b) => a + b, 0) / probs.length) * 100).toFixed(1))
      : null;

    const imp = list.map((x) => x.impliedProbability).filter((x): x is number => x !== null);
    const avgImpliedProb = imp.length
      ? Number(((imp.reduce((a, b) => a + b, 0) / imp.length) * 100).toFixed(1))
      : null;

    const settledWithOdds = list.filter(
      (x) => (x.status === 'WON' || x.status === 'LOST') && x.odds && x.odds > 1
    );
    let roiPercent: number | null = null;
    if (settledWithOdds.length > 0) {
      const profit = settledWithOdds.reduce((acc, x) => {
        return acc + (x.status === 'WON' ? (x.odds as number) - 1 : -1);
      }, 0);
      roiPercent = Number(((profit / settledWithOdds.length) * 100).toFixed(1));
    }

    const settledBinary = list.filter(
      (x) => (x.status === 'WON' || x.status === 'LOST') && Number.isFinite(x.estimatedProbability)
    );
    let brierScore: number | null = null;
    let logLoss: number | null = null;
    if (settledBinary.length > 0) {
      const sumSq = settledBinary.reduce((acc, x) => {
        const outcome = x.status === 'WON' ? 1 : 0;
        return acc + Math.pow(x.estimatedProbability - outcome, 2);
      }, 0);
      brierScore = Number((sumSq / settledBinary.length).toFixed(4));

      const sumLl = settledBinary.reduce((acc, x) => {
        const outcome = x.status === 'WON' ? 1 : 0;
        const p = Math.min(0.99, Math.max(0.01, x.estimatedProbability));
        return acc - (outcome * Math.log(p) + (1 - outcome) * Math.log(1 - p));
      }, 0);
      logLoss = Number((sumLl / settledBinary.length).toFixed(4));
    }

    const dates = list
      .map((x) => x.dateKey)
      .filter((d) => typeof d === 'string' && d.length >= 10)
      .sort();
    const evaluationPeriod = {
      fromDate: dates[0] ?? null,
      toDate: dates[dates.length - 1] ?? null,
    };

    rows.push({
      key,
      total: list.length,
      won,
      lost,
      voided,
      pending,
      unconfirmed,
      settledNonVoid,
      winRate,
      avgEstimatedProb,
      avgImpliedProb,
      roiPercent,
      brierScore,
      logLoss,
      sampleSizeSufficient: settledNonVoid >= minimumSampleThreshold,
      evaluationPeriod,
    });
  }

  return rows.sort((a, b) => b.total - a.total);
}

export function computePerformanceSummary(
  allItems: AnalyzedPrediction[],
  allRevisionItems: AnalyzedPrediction[],
  minimumSampleThreshold = MINIMUM_CALIBRATION_SAMPLE_THRESHOLD
): PerformanceSummary {
  // Headline performance reflects only selections eligible for the user's approved shortlist.
  // HIGH RISK (RISKY), SOURCE_ONLY, and REJECTED candidates remain visible in tier/admin views
  // but do not inflate or dilute the recommended-pick win rate and ROI.
  const items = allItems.filter((x) => x.decision === 'PUBLISHED');

  const won = items.filter((x) => x.status === 'WON').length;
  const lost = items.filter((x) => x.status === 'LOST').length;
  const voided = items.filter((x) => x.status === 'VOID').length;
  const pending = items.filter((x) => x.status === 'PENDING').length;
  const postponedOrAbandoned = items.filter(
    (x) => x.status === 'POSTPONED' || x.status === 'ABANDONED'
  ).length;
  const unconfirmed = items.filter((x) => x.status === 'RESULT UNCONFIRMED').length;
  const settledNonVoid = won + lost;
  const winRate = settledNonVoid > 0 ? Number(((won / settledNonVoid) * 100).toFixed(1)) : null;

  const settledWithOdds = items.filter(
    (x) => (x.status === 'WON' || x.status === 'LOST') && x.odds && x.odds > 1
  );
  let roiPercent: number | null = null;
  if (settledWithOdds.length > 0) {
    const net = settledWithOdds.reduce(
      (acc, x) => acc + (x.status === 'WON' ? (x.odds as number) - 1 : -1),
      0
    );
    roiPercent = Number(((net / settledWithOdds.length) * 100).toFixed(1));
  }

  const avgEstimatedProbability = items.length
    ? Number(((items.reduce((a, b) => a + b.estimatedProbability, 0) / items.length) * 100).toFixed(1))
    : null;

  const settledBinary = items.filter(
    (x) => (x.status === 'WON' || x.status === 'LOST') && Number.isFinite(x.estimatedProbability)
  );
  let brierScore: number | null = null;
  let logLoss: number | null = null;
  if (settledBinary.length > 0) {
    const sumSq = settledBinary.reduce((acc, x) => {
      const outcome = x.status === 'WON' ? 1 : 0;
      return acc + Math.pow(x.estimatedProbability - outcome, 2);
    }, 0);
    brierScore = Number((sumSq / settledBinary.length).toFixed(4));

    const sumLogLoss = settledBinary.reduce((acc, x) => {
      const outcome = x.status === 'WON' ? 1 : 0;
      const p = Math.min(0.99, Math.max(0.01, x.estimatedProbability));
      return acc - (outcome * Math.log(p) + (1 - outcome) * Math.log(1 - p));
    }, 0);
    logLoss = Number((sumLogLoss / settledBinary.length).toFixed(4));
  }

  const bySport = buildPerformanceBreakdown(items, (x) => [x.sport], minimumSampleThreshold);
  const byCompetition = buildPerformanceBreakdown(
    items,
    (x) => [x.competition || 'General'],
    minimumSampleThreshold
  );
  const bySource = buildPerformanceBreakdown(items, (x) => x.sourceNames, minimumSampleThreshold);
  const byMarket = buildPerformanceBreakdown(items, (x) => [x.market], minimumSampleThreshold);
  const oddsRangeOrder = ['< 1.30', '1.30 – 1.59', '1.60 – 1.99', '2.00 – 2.99', '3.00+', 'No Odds'];
  const getOddsRangeLabel = (odds: number | null | undefined): string => {
    if (typeof odds !== 'number' || !Number.isFinite(odds) || odds <= 1) return 'No Odds';
    if (odds < 1.3) return '< 1.30';
    if (odds < 1.6) return '1.30 – 1.59';
    if (odds < 2.0) return '1.60 – 1.99';
    if (odds < 3.0) return '2.00 – 2.99';
    return '3.00+';
  };
  const byOddsRange = buildPerformanceBreakdown(
    items,
    (x) => [getOddsRangeLabel(x.odds)],
    minimumSampleThreshold
  ).sort((a, b) => oddsRangeOrder.indexOf(a.key) - oddsRangeOrder.indexOf(b.key));
  const tierOrder = ['VERY STRONG', 'STRONG', 'MODERATE', 'HIGH RISK', 'SOURCE ONLY', 'REJECTED'];
  const byConfidence = buildPerformanceBreakdown(
    allItems,
    (x) => [normalizeConfidenceTier(x.confidence)],
    minimumSampleThreshold
  ).sort((a, b) => tierOrder.indexOf(a.key) - tierOrder.indexOf(b.key));
  const byDate = buildPerformanceBreakdown(items, (x) => [x.dateKey], minimumSampleThreshold).map((r) => ({
    ...r,
    displayDate: formatLagosDisplayDate(r.key),
  }));
  const publishedRevisionItems = allRevisionItems.filter((x) => x.decision === 'PUBLISHED');
  const byModelVersion = buildPerformanceBreakdown(
    publishedRevisionItems,
    (x) => [x.modelVersion],
    minimumSampleThreshold
  );

  // Counterfactual audit of excluded/non-published predictions to measure missed winners vs avoided losses
  const auditGroups: Array<{ label: string; filter: (x: AnalyzedPrediction) => boolean }> = [
    { label: 'REJECTED', filter: (x) => x.decision === 'REJECTED' },
    {
      label: 'RISKY / HIGH RISK',
      filter: (x) =>
        x.decision === 'RISKY' ||
        (x.decision !== 'PUBLISHED' &&
          x.decision !== 'REJECTED' &&
          normalizeConfidenceTier(x.confidence) === 'HIGH RISK'),
    },
    { label: 'SOURCE_ONLY', filter: (x) => x.decision === 'SOURCE_ONLY' },
  ];
  const rejectedOutcomeAudit: RejectedOutcomeAuditRow[] = auditGroups.map((g) => {
    const sub = allItems.filter(g.filter);
    const w = sub.filter((x) => x.status === 'WON').length;
    const l = sub.filter((x) => x.status === 'LOST').length;
    const snv = w + l;
    const winRateVal = snv > 0 ? Number(((w / snv) * 100).toFixed(1)) : null;
    const withOdds = sub.filter(
      (x) => (x.status === 'WON' || x.status === 'LOST') && x.odds && x.odds > 1
    );
    const roiVal =
      withOdds.length > 0
        ? Number(
            (
              (withOdds.reduce((acc, x) => acc + (x.status === 'WON' ? (x.odds as number) - 1 : -1), 0) /
                withOdds.length) *
              100
            ).toFixed(1)
          )
        : null;
    let missedWinnersNote = 'Awaiting settled scores for counterfactual audit.';
    if (snv > 0) {
      missedWinnersNote =
        roiVal !== null && roiVal > 0
          ? `${w} won vs ${l} lost (${roiVal > 0 ? '+' : ''}${roiVal.toFixed(1)}% flat ROI) — inspect filter strictness.`
          : `${w} won vs ${l} lost${roiVal !== null ? ` (${roiVal >= 0 ? '+' : ''}${roiVal.toFixed(1)}% flat ROI)` : ''} — filter avoided losses on average.`;
    }
    return {
      decision: g.label,
      total: sub.length,
      settledNonVoid: snv,
      won: w,
      lost: l,
      winRate: winRateVal,
      roiPercent: roiVal,
      missedWinnersNote,
    };
  });

  const bucketDefs = [
    { label: '< 45%', min: 0, max: 0.45 },
    { label: '45% – 55%', min: 0.45, max: 0.55 },
    { label: '55% – 65%', min: 0.55, max: 0.65 },
    { label: '65% – 75%', min: 0.65, max: 0.75 },
    { label: '75% – 85%', min: 0.75, max: 0.85 },
    { label: '85%+', min: 0.85, max: 1.01 },
  ];
  const calibrationBuckets = bucketDefs.map((b) => {
    const inBucket = items.filter(
      (x) => x.estimatedProbability >= b.min && x.estimatedProbability < b.max
    );
    const settledInBucket = inBucket.filter((x) => x.status === 'WON' || x.status === 'LOST');
    const wonInBucket = settledInBucket.filter((x) => x.status === 'WON').length;
    const avgPred = inBucket.length
      ? Number(((inBucket.reduce((s, x) => s + x.estimatedProbability, 0) / inBucket.length) * 100).toFixed(1))
      : 0;
    return {
      bucketLabel: b.label,
      count: inBucket.length,
      avgPredictedProb: avgPred,
      actualWinRate:
        settledInBucket.length > 0
          ? Number(((wonInBucket / settledInBucket.length) * 100).toFixed(1))
          : null,
    };
  });

  const agreementSegments: Array<{ key: string; filter: (x: AnalyzedPrediction) => boolean }> = [
    { key: 'BetPulse All Published', filter: () => true },
    { key: 'Agreed With All Sources', filter: (x) => (x.sourceAgreement ?? 'AGREE_ALL') === 'AGREE_ALL' },
    { key: 'Agreed With Partial Sources', filter: (x) => x.sourceAgreement === 'AGREE_PARTIAL' },
    { key: 'BetPulse Downgraded / Disagreed', filter: (x) => x.sourceAgreement === 'DISAGREE_SOURCES' },
  ];
  if (items.some((x) => x.sourceAgreement === 'ALTERNATIVE_MARKET')) {
    agreementSegments.splice(3, 0, {
      key: 'Alternative Market',
      filter: (x) => x.sourceAgreement === 'ALTERNATIVE_MARKET',
    });
  }

  const sourceComparison = agreementSegments.map((seg) => {
    const sub = items.filter(seg.filter);
    const w = sub.filter((x) => x.status === 'WON').length;
    const l = sub.filter((x) => x.status === 'LOST').length;
    const v = sub.filter((x) => x.status === 'VOID').length;
    const p = sub.filter((x) => x.status === 'PENDING').length;
    const snv = w + l;
    const withOdds = sub.filter((x) => (x.status === 'WON' || x.status === 'LOST') && x.odds && x.odds > 1);
    const roi = withOdds.length > 0
      ? Number(
          (
            (withOdds.reduce((acc, x) => acc + (x.status === 'WON' ? (x.odds as number) - 1 : -1), 0) /
              withOdds.length) *
            100
          ).toFixed(1)
        )
      : null;
    return {
      segment: seg.key,
      sampleSize: sub.length,
      won: w,
      lost: l,
      voided: v,
      pending: p,
      winRate: snv > 0 ? Number(((w / snv) * 100).toFixed(1)) : null,
      avgEstimatedProb:
        sub.length > 0
          ? Number(((sub.reduce((acc, x) => acc + x.estimatedProbability, 0) / sub.length) * 100).toFixed(1))
          : null,
      roiPercent: roi,
    };
  });

  const hasHistoricalVictors = allItems.some((x) => x.sourceNames.includes('VictorsPredict'));
  const sourceWebsites = hasHistoricalVictors
    ? ['Everyday Winning Tips', 'Bet360 Prediction', 'VictorsPredict (Retired Source)']
    : ['Everyday Winning Tips', 'Bet360 Prediction'];
  const betpulseVsSources = sourceWebsites.map((website) => {
    const matchName = website.startsWith('VictorsPredict') ? 'VictorsPredict' : website;
    const fromWebsite = allItems.filter((x) => x.sourceNames.includes(matchName));
    const webSettled = fromWebsite.filter((x) => x.status === 'WON' || x.status === 'LOST');
    const webWon = webSettled.filter((x) => x.status === 'WON').length;
    const webWithOdds = webSettled.filter((x) => x.odds && x.odds > 1);
    const websiteRoi =
      webWithOdds.length > 0
        ? Number(
            (
              (webWithOdds.reduce((acc, x) => acc + (x.status === 'WON' ? (x.odds as number) - 1 : -1), 0) /
                webWithOdds.length) *
              100
            ).toFixed(1)
          )
        : null;

    const selected = fromWebsite.filter((x) => x.decision === 'PUBLISHED');
    const selSettled = selected.filter((x) => x.status === 'WON' || x.status === 'LOST');
    const selWon = selSettled.filter((x) => x.status === 'WON').length;
    const selWithOdds = selSettled.filter((x) => x.odds && x.odds > 1);
    const betpulseRoi =
      selWithOdds.length > 0
        ? Number(
            (
              (selWithOdds.reduce((acc, x) => acc + (x.status === 'WON' ? (x.odds as number) - 1 : -1), 0) /
                selWithOdds.length) *
              100
            ).toFixed(1)
          )
        : null;

    return {
      website,
      websiteTotal: fromWebsite.length,
      websiteSettled: webSettled.length,
      websiteWinRate: webSettled.length > 0 ? Number(((webWon / webSettled.length) * 100).toFixed(1)) : null,
      websiteRoiPercent: websiteRoi,
      betpulseSelectedTotal: selected.length,
      betpulseSelectedSettled: selSettled.length,
      betpulseWinRate: selSettled.length > 0 ? Number(((selWon / selSettled.length) * 100).toFixed(1)) : null,
      betpulseRoiPercent: betpulseRoi,
      rejectedTotal: fromWebsite.filter((x) => x.decision === 'REJECTED').length,
    };
  });

  const sampleSizeSufficient = settledNonVoid >= minimumSampleThreshold;
  const qualifiedSports = bySport.filter((s) => s.settledNonVoid >= 5 && s.winRate !== null);
  const strongestSport =
    qualifiedSports.sort((a, b) => (b.winRate ?? 0) - (a.winRate ?? 0))[0]?.key ?? null;
  const qualifiedMarkets = byMarket.filter((m) => m.settledNonVoid >= 5 && m.winRate !== null);
  const weakestMarket =
    qualifiedMarkets.sort((a, b) => (a.winRate ?? 100) - (b.winRate ?? 100))[0]?.key ?? null;

  const settledAvgEst = settledBinary.length
    ? (settledBinary.reduce((a, b) => a + b.estimatedProbability, 0) / settledBinary.length) * 100
    : null;
  const calibrationDelta =
    winRate !== null && settledAvgEst !== null ? Number((winRate - settledAvgEst).toFixed(1)) : null;

  const recommendations: string[] = [];
  const vsRow = byConfidence.find((c) => c.key === 'VERY STRONG');
  const stRow = byConfidence.find((c) => c.key === 'STRONG');
  const modRow = byConfidence.find((c) => c.key === 'MODERATE');
  if (vsRow && vsRow.settledNonVoid >= 5 && vsRow.winRate !== null) {
    recommendations.push(
      `VERY STRONG realized win rate: ${vsRow.winRate.toFixed(1)}% across ${vsRow.settledNonVoid} settled pick(s) (model avg ${
        vsRow.avgEstimatedProb?.toFixed(1) ?? '—'
      }%).`
    );
  }
  if (stRow && stRow.settledNonVoid >= 5 && stRow.winRate !== null) {
    recommendations.push(
      `STRONG tier win rate: ${stRow.winRate.toFixed(1)}% across ${stRow.settledNonVoid} settled pick(s).`
    );
  }
  if (modRow && modRow.settledNonVoid >= 5 && modRow.winRate !== null) {
    recommendations.push(
      `MODERATE tier win rate: ${modRow.winRate.toFixed(1)}% across ${modRow.settledNonVoid} settled pick(s).`
    );
  }

  if (!sampleSizeSufficient) {
    recommendations.push(
      `Settled non-void sample is ${settledNonVoid}/${minimumSampleThreshold}. Long-term source & market weights remain in baseline observation mode until ${minimumSampleThreshold} settled outcomes are reached.`
    );
  } else {
    if (calibrationDelta !== null && Math.abs(calibrationDelta) > 4) {
      recommendations.push(
        `Model probability calibration drift detected (${calibrationDelta > 0 ? '+' : ''}${calibrationDelta}% vs realized win rate). Next model revision should recalibrate confidence priors.`
      );
    }
    if (strongestSport) {
      recommendations.push(`Highest empirical win rate observed in ${strongestSport}.`);
    }
    if (weakestMarket) {
      recommendations.push(
        `Underperforming market category identified: ${weakestMarket}. Increase evidence threshold before publishing.`
      );
    }
  }

  return {
    overall: {
      totalPredictions: items.length,
      won,
      lost,
      voided,
      pending,
      postponedOrAbandoned,
      unconfirmed,
      settledNonVoid,
      winRate,
      roiPercent,
      avgEstimatedProbability,
      brierScore,
      logLoss,
    },
    bySport,
    byCompetition,
    bySource,
    byMarket,
    byOddsRange,
    byConfidence,
    byDate,
    byModelVersion,
    rejectedOutcomeAudit,
    calibrationBuckets,
    sourceComparison,
    betpulseVsSources,
    learningInsights: {
      sampleSizeSufficient,
      minimumSampleThreshold,
      settledCount: settledNonVoid,
      strongestSport,
      weakestMarket,
      calibrationDelta,
      recommendations,
    },
  };
}
