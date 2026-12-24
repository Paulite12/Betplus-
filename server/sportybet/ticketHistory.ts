import type {
  AnalyzedPrediction,
  PredictionStatus,
  SlipCategory,
  SportyBetCategoryPerformanceRow,
  SportyBetSlip,
  SportyBetSlipSelection,
  Stage4RiskProfile,
  Stage4TargetTier,
  Stage4Ticket,
} from '../../src/types/prediction';
import { formatLagosDisplayDate, normalizeConfidenceTier } from '../logic/marketMath';

export const LEGACY_POLICY_VERSION = 'legacy-pre-stage4';

export const ACTIVE_TICKET_SQL_FILTER =
  `policy_version != '${LEGACY_POLICY_VERSION}' AND id NOT LIKE 'legacy_%'`;

export const RISK_PROFILE_ORDER: Record<Stage4RiskProfile, number> = {
  LOW_RISK: 1,
  MODERATE_RISK: 2,
  CALCULATED_RISK: 3,
};

export const TARGET_TIER_ORDER: Record<string, number> = {
  DAILY_BEST_SELECTION: 0,
  DAILY_TWO_ODDS: 1,
  DAILY_THREE_TO_FIVE_ODDS: 2,
  DAILY_TEN_ODDS: 3,
  DAILY_MAXIMUM_ODDS: 4,
  DAILY_HUNDRED_ODDS: 5,
  DAILY_JACKPOT: 6,
  TWO_ODDS: 7,
  THREE_TO_SEVEN_ODDS: 8,
  TEN_ODDS: 9,
  MAX_REASONABLE: 10,
};

export const RISK_PROFILE_DISPLAY: Record<Stage4RiskProfile, string> = {
  LOW_RISK: 'Low Risk',
  MODERATE_RISK: 'Moderate Risk',
  CALCULATED_RISK: 'Calculated Risk',
};

export const TARGET_TIER_DISPLAY: Record<string, string> = {
  DAILY_BEST_SELECTION: 'Best Selection',
  DAILY_TWO_ODDS: '2 Odds',
  DAILY_THREE_TO_FIVE_ODDS: '3–5 Odds',
  DAILY_TEN_ODDS: '10 Odds',
  DAILY_MAXIMUM_ODDS: 'Maximum Odds',
  DAILY_HUNDRED_ODDS: '100 Odds',
  DAILY_JACKPOT: '₦100 Jackpot',
  TWO_ODDS: '2 Odds Target',
  THREE_TO_SEVEN_ODDS: '3–7 Odds Target',
  TEN_ODDS: '10 Odds Target',
  MAX_REASONABLE: 'Max Reasonable',
};

const TIER_TO_LEGACY_CATEGORY_KEY: Record<string, SlipCategory> = {
  DAILY_BEST_SELECTION: 'BEST_SELECTIONS',
  DAILY_TWO_ODDS: 'TWO_ODDS',
  DAILY_THREE_TO_FIVE_ODDS: 'THREE_TO_SEVEN_ODDS',
  DAILY_TEN_ODDS: 'TEN_ODDS',
  DAILY_MAXIMUM_ODDS: 'MAXIMUM_ODDS',
  DAILY_HUNDRED_ODDS: 'MAXIMUM_ODDS',
  DAILY_JACKPOT: 'MAXIMUM_ODDS',
  TWO_ODDS: 'TWO_ODDS',
  THREE_TO_SEVEN_ODDS: 'THREE_TO_SEVEN_ODDS',
  TEN_ODDS: 'TEN_ODDS',
  MAX_REASONABLE: 'MAXIMUM_ODDS',
};

export const CANONICAL_MATRIX_SLOTS: ReadonlyArray<{
  riskProfile: Stage4RiskProfile;
  targetTier: Stage4TargetTier;
}> = [
  { riskProfile: 'LOW_RISK', targetTier: 'TWO_ODDS' },
  { riskProfile: 'LOW_RISK', targetTier: 'THREE_TO_SEVEN_ODDS' },
  { riskProfile: 'LOW_RISK', targetTier: 'TEN_ODDS' },
  { riskProfile: 'LOW_RISK', targetTier: 'MAX_REASONABLE' },
  { riskProfile: 'MODERATE_RISK', targetTier: 'TWO_ODDS' },
  { riskProfile: 'MODERATE_RISK', targetTier: 'THREE_TO_SEVEN_ODDS' },
  { riskProfile: 'MODERATE_RISK', targetTier: 'TEN_ODDS' },
  { riskProfile: 'MODERATE_RISK', targetTier: 'MAX_REASONABLE' },
  { riskProfile: 'CALCULATED_RISK', targetTier: 'TWO_ODDS' },
  { riskProfile: 'CALCULATED_RISK', targetTier: 'THREE_TO_SEVEN_ODDS' },
  { riskProfile: 'CALCULATED_RISK', targetTier: 'TEN_ODDS' },
  { riskProfile: 'CALCULATED_RISK', targetTier: 'MAX_REASONABLE' },
];

export function isCurrentSystemTicket(
  ticket: Pick<Stage4Ticket, 'id' | 'policyVersion'>
): boolean {
  return (
    ticket.policyVersion !== LEGACY_POLICY_VERSION &&
    !ticket.id.startsWith('legacy_')
  );
}

export function formatTicketCategoryLabel(
  riskProfile: Stage4RiskProfile,
  targetTier: Stage4TargetTier
): string {
  const tierKey = String(targetTier);
  if (tierKey.startsWith('DAILY_')) {
    return TARGET_TIER_DISPLAY[tierKey] ?? tierKey;
  }
  const rp = RISK_PROFILE_DISPLAY[riskProfile] ?? riskProfile;
  const tt = TARGET_TIER_DISPLAY[tierKey] ?? tierKey;
  return `${rp} · ${tt}`;
}

export function normalizeStrictTicketOutcome(
  status: PredictionStatus | string | null | undefined
): 'WON' | 'LOST' | 'PENDING' {
  if (status === 'WON') return 'WON';
  if (status === 'LOST') return 'LOST';
  return 'PENDING';
}

export function computeActiveTicketSettlement(
  ticket: Stage4Ticket,
  predMap: Map<string, AnalyzedPrediction>
): {
  settlementStatus: 'WON' | 'LOST' | 'PENDING';
  legOutcomes: Map<string, { status: PredictionStatus; actualScore: string | null }>;
  settledLegCount: number;
  pendingLegCount: number;
  effectiveSettledOdds: number | null;
} {
  const legOutcomes = new Map<string, { status: PredictionStatus; actualScore: string | null }>();
  if (ticket.legs.length === 0) {
    return {
      settlementStatus: 'PENDING',
      legOutcomes,
      settledLegCount: 0,
      pendingLegCount: 0,
      effectiveSettledOdds: null,
    };
  }

  let hasLost = false;
  let wonCount = 0;
  let voidCount = 0;
  let settledLegCount = 0;
  let pendingLegCount = 0;
  let effectiveWonOdds = 1;

  for (const leg of ticket.legs) {
    const pred = predMap.get(leg.predictionId);
    const status: PredictionStatus = pred?.status ?? 'PENDING';
    const actualScore = pred?.actualScore ?? null;
    legOutcomes.set(leg.predictionId, { status, actualScore });

    if (status === 'LOST') {
      hasLost = true;
      settledLegCount++;
    } else if (status === 'WON') {
      wonCount++;
      settledLegCount++;
      if (leg.odds > 1) {
        effectiveWonOdds *= leg.odds;
      }
    } else if (status === 'VOID' || status === 'POSTPONED' || status === 'ABANDONED') {
      voidCount++;
      settledLegCount++;
    } else {
      pendingLegCount++;
    }
  }

  if (hasLost) {
    return {
      settlementStatus: 'LOST',
      legOutcomes,
      settledLegCount,
      pendingLegCount,
      effectiveSettledOdds: ticket.combinedOdds > 0 ? ticket.combinedOdds : null,
    };
  }

  if (pendingLegCount === 0 && wonCount + voidCount === ticket.legs.length && wonCount > 0) {
    const adjOdds =
      effectiveWonOdds > 1
        ? Number(effectiveWonOdds.toFixed(2))
        : ticket.combinedOdds > 0
          ? ticket.combinedOdds
          : null;
    return {
      settlementStatus: 'WON',
      legOutcomes,
      settledLegCount,
      pendingLegCount,
      effectiveSettledOdds: adjOdds,
    };
  }

  return {
    settlementStatus: 'PENDING',
    legOutcomes,
    settledLegCount,
    pendingLegCount,
    effectiveSettledOdds: null,
  };
}

function mapRiskLevelFromProfile(
  riskProfile: Stage4RiskProfile
): SportyBetSlip['riskLevel'] {
  if (riskProfile === 'LOW_RISK') return 'LOW';
  if (riskProfile === 'MODERATE_RISK') return 'MODERATE';
  return 'ELEVATED';
}

export function mapActiveTicketToHistorySlip(
  ticket: Stage4Ticket,
  predMap: Map<string, AnalyzedPrediction> = new Map()
): SportyBetSlip {
  const settlement =
    predMap.size > 0
      ? computeActiveTicketSettlement(ticket, predMap)
      : {
          settlementStatus: normalizeStrictTicketOutcome(ticket.settlementStatus),
          legOutcomes: new Map<string, { status: PredictionStatus; actualScore: string | null }>(),
          settledLegCount: 0,
          pendingLegCount: ticket.legs.length,
          effectiveSettledOdds: null as number | null,
        };

  const selections: SportyBetSlipSelection[] = ticket.legs.map((leg) => {
    const pred = predMap.get(leg.predictionId);
    const outcome = settlement.legOutcomes.get(leg.predictionId);
    const legStatus: PredictionStatus = outcome?.status ?? pred?.status ?? 'PENDING';
    const actualScore = outcome?.actualScore ?? pred?.actualScore ?? null;
    return {
      predictionId: leg.predictionId,
      sport: leg.sport,
      competition: leg.competition,
      fixture: leg.fixture,
      homeTeam: pred?.homeTeam ?? '',
      awayTeam: pred?.awayTeam ?? '',
      startTime: leg.startTime,
      market: leg.market,
      ourSelection: leg.selection,
      confidence: pred ? normalizeConfidenceTier(pred.confidence) : 'STRONG',
      estimatedProbability: leg.pCons,
      sourceOdds: pred?.odds ?? null,
      sportybetEventId: leg.sportybetEventId,
      sportybetMarketId: leg.sportybetMarketId,
      sportybetSpecifier: leg.sportybetSpecifier,
      sportybetOutcomeId: leg.sportybetOutcomeId,
      sportybetMarketDesc: leg.market,
      sportybetOutcomeDesc: leg.selection,
      sportybetOdds: leg.odds,
      oddsDeltaPercent: null,
      reasonForSelection: leg.legExplanation,
      riskNote: pred?.mainRiskWarning ?? '',
      legStatus,
      actualScore,
    };
  });

  const estProb = ticket.pCons ?? ticket.pJoint;
  const evVal = ticket.evCons ?? ticket.expectedValue;
  const strictStatus =
    predMap.size > 0
      ? settlement.settlementStatus
      : normalizeStrictTicketOutcome(ticket.settlementStatus);

  const slipStatus: SportyBetSlip['status'] =
    ticket.status === 'READY'
      ? 'READY'
      : ticket.status === 'PARTIAL' || ticket.status === 'SHORTFALL'
        ? 'PARTIAL'
        : 'INSUFFICIENT_PICKS';

  return {
    id: ticket.id,
    dateKey: ticket.dateKey,
    displayDate: formatLagosDisplayDate(ticket.dateKey),
    category: TIER_TO_LEGACY_CATEGORY_KEY[ticket.targetTier] ?? 'MAXIMUM_ODDS',
    categoryLabel: formatTicketCategoryLabel(ticket.riskProfile, ticket.targetTier),
    version: ticket.version,
    isActive: ticket.isActive,
    status: slipStatus,
    targetRangeLabel: TARGET_TIER_DISPLAY[ticket.targetTier] ?? ticket.targetTier,
    combinedOdds: ticket.combinedOdds,
    estimatedProbability: estProb,
    isCorrelated: ticket.correlationHaircut < 0.999,
    correlationNotes:
      ticket.correlationHaircut < 0.999
        ? `Correlation haircut applied (${ticket.correlationHaircut.toFixed(3)}x).`
        : 'Independent joint probability calculation.',
    riskLevel: mapRiskLevelFromProfile(ticket.riskProfile),
    riskSummary: ticket.evidenceQuality ?? `${RISK_PROFILE_DISPLAY[ticket.riskProfile]} profile`,
    explanation: ticket.explanation,
    closestAlternative: false,
    selections,
    bookingCode: ticket.bookingCode,
    shareUrl: ticket.shareUrl,
    bookingCodeStatus: ticket.bookingCodeStatus,
    bookingCodeVerifiedAt: ticket.bookingCodeVerifiedAt,
    bookingCodeError: ticket.bookingCodeError,
    settlementStatus: strictStatus,
    settledAt: strictStatus !== 'PENDING' ? ticket.updatedAt : null,
    lastVerifiedAt: ticket.lastRefreshedAt ?? ticket.bookingCodeVerifiedAt ?? ticket.updatedAt,
    createdAt: ticket.createdAt,
    effectiveSettledOdds: settlement.effectiveSettledOdds,
    settledLegCount: settlement.settledLegCount,
    pendingLegCount: settlement.pendingLegCount,
    riskProfile: ticket.riskProfile,
    targetTier: ticket.targetTier,
    approvalStatus: ticket.approvalStatus ?? 'PENDING',
    policyVersion: ticket.policyVersion,
    modelVersion: ticket.modelVersion,
    evCons: evVal,
    pJoint: ticket.pJoint,
    pCons: estProb,
  };
}

export function sortHistorySlipsNewestFirst(slips: SportyBetSlip[]): SportyBetSlip[] {
  return [...slips].sort((a, b) => {
    if (b.dateKey !== a.dateKey) return b.dateKey.localeCompare(a.dateKey);
    const rpA = a.riskProfile ? RISK_PROFILE_ORDER[a.riskProfile] ?? 9 : 9;
    const rpB = b.riskProfile ? RISK_PROFILE_ORDER[b.riskProfile] ?? 9 : 9;
    if (rpA !== rpB) return rpA - rpB;
    const ttA = a.targetTier ? TARGET_TIER_ORDER[a.targetTier] ?? 9 : 9;
    const ttB = b.targetTier ? TARGET_TIER_ORDER[b.targetTier] ?? 9 : 9;
    if (ttA !== ttB) return ttA - ttB;
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    return b.version - a.version;
  });
}

export function computeActiveTicketPerformance(
  tickets: Stage4Ticket[]
): SportyBetCategoryPerformanceRow[] {
  const validTickets = tickets.filter((t) => isCurrentSystemTicket(t) && t.legs.length > 0);

  return CANONICAL_MATRIX_SLOTS.map(({ riskProfile, targetTier }) => {
    const list = validTickets.filter(
      (t) => t.riskProfile === riskProfile && t.targetTier === targetTier
    );
    const won = list.filter((t) => normalizeStrictTicketOutcome(t.settlementStatus) === 'WON').length;
    const lost = list.filter((t) => normalizeStrictTicketOutcome(t.settlementStatus) === 'LOST').length;
    const pending = list.filter((t) => normalizeStrictTicketOutcome(t.settlementStatus) === 'PENDING').length;
    const settledNonVoid = won + lost;
    const winRate = settledNonVoid > 0 ? Number(((won / settledNonVoid) * 100).toFixed(1)) : null;

    const avgCombinedOdds = list.length
      ? Number((list.reduce((a, b) => a + b.combinedOdds, 0) / list.length).toFixed(2))
      : null;
    const avgEstProbability = list.length
      ? Number(
          (
            (list.reduce((a, b) => a + (b.pCons ?? b.pJoint), 0) / list.length) *
            100
          ).toFixed(2)
        )
      : null;

    const settledWithOdds = list.filter((t) => {
      const outcome = normalizeStrictTicketOutcome(t.settlementStatus);
      return (outcome === 'WON' || outcome === 'LOST') && t.combinedOdds > 1;
    });
    let roiPercent: number | null = null;
    if (settledWithOdds.length > 0) {
      const profit = settledWithOdds.reduce((acc, t) => {
        const outcome = normalizeStrictTicketOutcome(t.settlementStatus);
        return acc + (outcome === 'WON' ? t.combinedOdds - 1 : -1);
      }, 0);
      roiPercent = Number(((profit / settledWithOdds.length) * 100).toFixed(1));
    }

    return {
      category: TIER_TO_LEGACY_CATEGORY_KEY[targetTier],
      categoryLabel: formatTicketCategoryLabel(riskProfile, targetTier),
      riskProfile,
      targetTier,
      totalSlips: list.length,
      won,
      lost,
      voided: 0,
      pending,
      partiallySettled: 0,
      unconfirmed: 0,
      winRate,
      avgCombinedOdds,
      avgEstProbability,
      roiPercent,
    };
  });
}
