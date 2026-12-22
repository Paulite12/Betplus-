import type {
  AnalyzedPrediction,
  FootballRejectionBreakdown,
  FootballRejectionReasonCode,
} from '../../src/types/prediction';

const REASON_LABELS: Record<FootballRejectionReasonCode, string> = {
  MISSING_STATS_OR_DEFAULT_PROB: 'Incomplete statistical profile / default 50% baseline',
  AI_REVIEW_REJECTED: 'Independent AI & statistical review rejected',
  NEGATIVE_EV: 'Negative expected value (EV < 0%)',
  HIGH_VARIANCE_RISKY: 'High outcome variance (HIGH RISK)',
  MODEL_CONFLICT: 'Unresolved analytical or bookmaker conflict',
  MARKET_UNMODELLED: 'Market lacks validated probability model (source-only)',
  MODEL_TESTED_NOT_VALIDATED: 'Model tested but not yet validated (source-only)',
  OTHER: 'Other qualification filter',
};

function normalizeMarketGroup(market: string): string {
  const m = (market || '').toLowerCase();
  if (m.includes('result & total') || m.includes('and over') || m.includes('and under')) {
    return 'Result & Total Goals';
  }
  if (m.includes('correct score')) return 'Correct Score';
  if (m.includes('both teams') || m.includes('btts')) return 'Both Teams To Score';
  if (m.includes('double chance')) return 'Double Chance';
  if (m.includes('team total')) return 'Team Total';
  if (m.includes('over/under') || m.includes('total') || m.includes('goals')) return 'Total Goals O/U';
  if (m.includes('1x2') || m.includes('match winner') || m.includes('full time')) return 'Match Result (1X2)';
  if (m.includes('handicap')) return 'Handicap';
  return market || 'Unknown';
}

export function classifyFootballNonQualification(
  prediction: Pick<
    AnalyzedPrediction,
    'decision' | 'decisionReason' | 'estimatedProbability' | 'expectedValue' | 'modelEvaluation'
  >
): { primary: FootballRejectionReasonCode; triggered: FootballRejectionReasonCode[] } {
  const reason = (prediction.decisionReason || '').toLowerCase();
  const dataQuality = prediction.modelEvaluation?.dataQuality;
  const triggered: FootballRejectionReasonCode[] = [];

  if (reason.includes('independent ai & statistical review rejected')) {
    triggered.push('AI_REVIEW_REJECTED');
  }
  if (
    dataQuality === 'MISSING' &&
    prediction.decision !== 'SOURCE_ONLY'
  ) {
    triggered.push('MISSING_STATS_OR_DEFAULT_PROB');
  } else if (
    reason.includes('incomplete statistical profile') ||
    reason.includes('estimated probability 50.0%')
  ) {
    triggered.push('MISSING_STATS_OR_DEFAULT_PROB');
  }
  if (
    reason.includes('negative ev') ||
    (prediction.expectedValue !== null &&
      prediction.expectedValue !== undefined &&
      prediction.expectedValue < 0 &&
      prediction.decision !== 'SOURCE_ONLY')
  ) {
    triggered.push('NEGATIVE_EV');
  }
  if (
    prediction.decision === 'RISKY' ||
    reason.includes('elevated match variance') ||
    reason.includes('elevated outcome variance')
  ) {
    triggered.push('HIGH_VARIANCE_RISKY');
  }
  if (reason.includes('unresolved analytical or bookmaker conflict') || reason.includes('diverges from')) {
    triggered.push('MODEL_CONFLICT');
  }
  if (prediction.decision === 'SOURCE_ONLY') {
    if (reason.includes('model tested') || reason.includes('not yet validated')) {
      triggered.push('MODEL_TESTED_NOT_VALIDATED');
    } else {
      triggered.push('MARKET_UNMODELLED');
    }
  }

  const deduped = Array.from(new Set(triggered));
  if (deduped.length === 0) {
    return { primary: 'OTHER', triggered: ['OTHER'] };
  }

  // Deterministic primary-reason priority (each non-qualifying pick gets exactly 1 primary code)
  let primary: FootballRejectionReasonCode;
  if (prediction.decision === 'SOURCE_ONLY') {
    primary = deduped.includes('MODEL_TESTED_NOT_VALIDATED')
      ? 'MODEL_TESTED_NOT_VALIDATED'
      : 'MARKET_UNMODELLED';
  } else if (deduped.includes('MISSING_STATS_OR_DEFAULT_PROB')) {
    primary = 'MISSING_STATS_OR_DEFAULT_PROB';
  } else if (deduped.includes('MODEL_CONFLICT')) {
    primary = 'MODEL_CONFLICT';
  } else if (deduped.includes('NEGATIVE_EV')) {
    primary = 'NEGATIVE_EV';
  } else if (deduped.includes('HIGH_VARIANCE_RISKY')) {
    primary = 'HIGH_VARIANCE_RISKY';
  } else if (deduped.includes('AI_REVIEW_REJECTED')) {
    primary = 'AI_REVIEW_REJECTED';
  } else {
    primary = deduped[0];
  }

  return { primary, triggered: deduped };
}

export function buildFootballRejectionBreakdown(
  predictions: Array<
    Pick<
      AnalyzedPrediction,
      | 'sport'
      | 'market'
      | 'decision'
      | 'decisionReason'
      | 'estimatedProbability'
      | 'expectedValue'
      | 'modelEvaluation'
    >
  >
): FootballRejectionBreakdown {
  const football = predictions.filter((p) => (p.sport || '').toLowerCase() === 'football');
  const qualified = football.filter((p) => p.decision === 'PUBLISHED').length;
  const nonQual = football.filter((p) => p.decision !== 'PUBLISHED');

  const primaryCounts = new Map<FootballRejectionReasonCode, number>();
  const triggeredCounts = new Map<FootballRejectionReasonCode, number>();
  const byDecision = { RISKY: 0, SOURCE_ONLY: 0, REJECTED: 0 };
  const byMarketMap = new Map<
    string,
    { market: string; count: number; primaryReason: FootballRejectionReasonCode; reasons: Map<FootballRejectionReasonCode, number> }
  >();

  for (const p of nonQual) {
    if (p.decision === 'RISKY') byDecision.RISKY += 1;
    else if (p.decision === 'SOURCE_ONLY') byDecision.SOURCE_ONLY += 1;
    else byDecision.REJECTED += 1;

    const { primary, triggered } = classifyFootballNonQualification(p);
    primaryCounts.set(primary, (primaryCounts.get(primary) ?? 0) + 1);
    for (const code of triggered) {
      triggeredCounts.set(code, (triggeredCounts.get(code) ?? 0) + 1);
    }

    const mGroup = normalizeMarketGroup(p.market);
    const mEntry = byMarketMap.get(mGroup) ?? {
      market: mGroup,
      count: 0,
      primaryReason: primary,
      reasons: new Map<FootballRejectionReasonCode, number>(),
    };
    mEntry.count += 1;
    mEntry.reasons.set(primary, (mEntry.reasons.get(primary) ?? 0) + 1);
    byMarketMap.set(mGroup, mEntry);
  }

  const allCodes = Array.from(
    new Set([...primaryCounts.keys(), ...triggeredCounts.keys()])
  );

  const reasons = allCodes
    .map((code) => ({
      code,
      label: REASON_LABELS[code],
      primaryCount: primaryCounts.get(code) ?? 0,
      triggeredCount: triggeredCounts.get(code) ?? 0,
      sharePercent:
        nonQual.length > 0
          ? Number((((primaryCounts.get(code) ?? 0) / nonQual.length) * 100).toFixed(1))
          : 0,
    }))
    .sort((a, b) => b.primaryCount - a.primaryCount || b.triggeredCount - a.triggeredCount);

  const byMarket = Array.from(byMarketMap.values())
    .map((m) => {
      let topCode: FootballRejectionReasonCode = 'OTHER';
      let topCount = -1;
      for (const [c, cnt] of m.reasons.entries()) {
        if (cnt > topCount) {
          topCode = c;
          topCount = cnt;
        }
      }
      return {
        market: m.market,
        count: m.count,
        topReasonCode: topCode,
        topReasonLabel: REASON_LABELS[topCode],
      };
    })
    .sort((a, b) => b.count - a.count);

  return {
    totalFootball: football.length,
    qualified,
    nonQualified: nonQual.length,
    byDecision,
    reasons,
    byMarket,
  };
}
