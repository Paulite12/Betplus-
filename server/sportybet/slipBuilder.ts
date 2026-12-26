import crypto from 'node:crypto';
import type {
  AnalyzedPrediction,
  BoundSelectionApproval,
  CandidateEvaluationRecord,
  DeVigMethod,
  EligibilityDisposition,
  EligibilityReasonCode,
  EventNotFoundReasonCode,
  OddsSnapshotRecord,
  PredictionStatus,
  SlipCategory,
  SportyBetApprovalStatus,
  SportyBetAvailabilityStatus,
  SportyBetSelectionApproval,
  SportyBetSlip,
  SportyBetSlipSelection,
} from '../../src/types/prediction';
import { teamSimilarity } from '../logic/teamIdentity';
export { teamSimilarity } from '../logic/teamIdentity';
import {
  formatLagosDisplayDate,
  getLagosDateKey,
  minNormalizedConfidenceTier,
  normalizeConfidenceTier,
  normalizeTeamName,
  parseTimeToMinutes,
  recalculateConfidenceTierFromProbability,
  resolveSelectionSide,
  type NormalizedConfidenceTier,
} from '../logic/marketMath';
import { ACTIVE_POLICY_VERSION, evaluateEligibility } from '../engine/eligibilityService';
import { computeMarketBasedEstimate } from '../engine/marketBlend';
import {
  deVigDoubleChance,
  deVigDrawNoBet,
  type SourceCalibrationEstimate,
} from '../engine/sourceCalibration';

export interface SportyBetRawOutcome {
  id: string;
  odds: string | number;
  isActive: number;
  desc: string;
}

export interface SportyBetRawMarket {
  id: string;
  desc: string;
  specifier?: string;
  status: number;
  banned?: boolean;
  outcomes: SportyBetRawOutcome[];
}

export interface SportyBetRawEvent {
  eventId: string;
  gameId?: string;
  estimateStartTime: number;
  status: number;
  matchStatus?: string;
  setScore?: string;
  gameScore?: string[];
  homeTeamName: string;
  awayTeamName: string;
  sport?: {
    id: string;
    name: string;
    category?: {
      name?: string;
      tournament?: { name?: string };
    };
  };
  markets: SportyBetRawMarket[];
  banned?: boolean;
}

export interface MatchedCandidate {
  prediction: AnalyzedPrediction;
  sportybetEventId: string;
  sportybetHomeTeam: string;
  sportybetAwayTeam: string;
  sportybetStartTime: string;
  sportybetMarketId: string;
  sportybetSpecifier: string;
  sportybetOutcomeId: string;
  sportybetMarketDesc: string;
  sportybetOutcomeDesc: string;
  sportybetOdds: number;
  oddsDeltaPercent: number | null;
  matchConfidence?: number;
  matchDetails?: string;
  availabilityStatus: SportyBetAvailabilityStatus;
  marketOutcomeOdds?: number[];
  marketProbability?: number | null;
  marketUncertainty?: number | null;
  marketMargin?: number | null;
  expectedReturnPer100?: number | null;
  pushProbability?: number | null;
  deVigMethod?: DeVigMethod | null;
  exactBookDeVig?: boolean;
  notes: string;
}

export const SPORTYBET_CATEGORY_META: Record<
  SlipCategory,
  { label: string; targetRangeLabel: string }
> = {
  BEST_SELECTIONS: {
    label: 'Best Selections',
    targetRangeLabel: 'Top Individual Multi-Sport Opportunities (Not Forced Accumulator)',
  },
  TWO_ODDS: {
    label: 'Top 2 Strong Picks',
    targetRangeLabel: 'Up to 2 independently qualified picks; no combined-odds target',
  },
  THREE_TO_SEVEN_ODDS: {
    label: 'Up to 7 Strong Picks',
    targetRangeLabel: 'Up to 7 qualified picks; no odds target',
  },
  TEN_ODDS: {
    label: 'Extended Strong Picks',
    targetRangeLabel: 'Up to 14 qualified picks; no odds target',
  },
  MAXIMUM_ODDS: {
    label: 'Extended Strong Accumulator',
    targetRangeLabel: 'Up to the configured number of strongest qualified picks · High Variance',
  },
};

export function sportybetSportIdForSport(sport: string): string | null {
  const s = sport.toLowerCase();
  if (s === 'football') return 'sr:sport:1';
  if (s === 'basketball') return 'sr:sport:2';
  if (s === 'tennis') return 'sr:sport:5';
  if (s === 'table tennis') return 'sr:sport:20';
  if (s === 'ice hockey') return 'sr:sport:4';
  if (s === 'handball') return 'sr:sport:6';
  if (s === 'volleyball') return 'sr:sport:23';
  if (s === 'baseball') return 'sr:sport:3';
  if (s === 'rugby') return 'sr:sport:12';
  if (s === 'esports') return 'sr:sport:111';
  return null;
}

export function formatStartTimeLagos(ms: number): string {
  const d = new Date(ms);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

export function matchSportyBetEventDetailed(
  prediction: AnalyzedPrediction,
  events: SportyBetRawEvent[]
): {
  event: SportyBetRawEvent | null;
  confidence: number;
  details: string;
  notFoundReasonCode: EventNotFoundReasonCode | null;
} {
  if (!sportybetSportIdForSport(prediction.sport)) {
    return {
      event: null,
      confidence: 0,
      details: `Sport "${prediction.sport}" is not mapped to a SportyBet Nigeria sport catalog.`,
      notFoundReasonCode: 'UNSUPPORTED_SPORT',
    };
  }

  let bestEvent: SportyBetRawEvent | null = null;
  let bestScore = 0;
  let bestDetails = 'No candidate event within same date & team-name similarity window.';

  const predDate = prediction.dateKey;
  const predMin = parseTimeToMinutes(prediction.startTime);
  const GENERIC_COMP_TOKENS = new Set([
    'league', 'cup', 'division', 'championship', 'series', 'tour', 'open',
    'pro', 'super', 'premier', 'first', 'second', 'third', 'national',
    'international', 'world', 'club', 'football', 'soccer', 'basketball',
    'tennis', 'hockey', 'volleyball', 'women', 'woman', 'men', 'man',
    'group', 'stage', 'round', 'playoff', 'playoffs', 'regular', 'season',
    'liga', 'serie', 'bundesliga', 'primera', 'segunda', 'clausura', 'apertura',
  ]);
  const compTokens = normalizeTeamName(prediction.competition)
    .split(' ')
    .filter((t) => t.length >= 3 && !GENERIC_COMP_TOKENS.has(t));

  // Track diagnostics for EVENT_NOT_FOUND reason codes
  let leagueListedInPool = false;
  let kickoffMismatchNote: string | null = null;
  let teamAliasNote: string | null = null;
  let dateWindowNote: string | null = null;
  let bestAliasConf = 0;
  // Safe subset rescue candidates: same league + same Lagos date + kickoff within 180m + qualifiers identical
  // (teamSimilarity returns 0 if qualifiers differ, <= 0.35 if conflicting non-generic tokens on both sides,
  // and exactly 0.4 when one club name is a pure token subset of the other with extra city/year tokens).
  const subsetRescueCandidates: Array<{
    ev: SportyBetRawEvent;
    homeSim: number;
    awaySim: number;
    totalScore: number;
    details: string;
  }> = [];

  for (const ev of events) {
    if (ev.banned) continue;
    const evTourName = normalizeTeamName(ev.sport?.category?.tournament?.name ?? '');
    const compMatch =
      compTokens.length > 0 && compTokens.some((tok) => evTourName.includes(tok));
    if (compMatch) leagueListedInPool = true;

    const homeSim = teamSimilarity(prediction.homeTeam, ev.homeTeamName);
    const awaySim = teamSimilarity(prediction.awayTeam, ev.awayTeamName);
    const revHomeSim = teamSimilarity(prediction.homeTeam, ev.awayTeamName);
    const revAwaySim = teamSimilarity(prediction.awayTeam, ev.homeTeamName);

    const evDate = getLagosDateKey(new Date(ev.estimateStartTime));
    if (evDate !== predDate) {
      if (homeSim >= 0.60 && awaySim >= 0.60 && !dateWindowNote) {
        dateWindowNote = `Matched teams on ${evDate} (expected ${predDate}): ${ev.homeTeamName} vs ${ev.awayTeamName}.`;
      }
      continue;
    }

    const evTimeStr = formatStartTimeLagos(ev.estimateStartTime);
    const evMin = parseTimeToMinutes(evTimeStr);

    // Track near-matches / aliases / reversed pairings before skipping
    if (homeSim < 0.60 || awaySim < 0.60) {
      const pairAvg = Math.max((homeSim + awaySim) / 2, (revHomeSim + revAwaySim) / 2);
      const isReversed = revHomeSim >= 0.60 && revAwaySim >= 0.60;
      const isPureSubsetPair =
        compMatch &&
        !isReversed &&
        homeSim >= 0.40 &&
        awaySim >= 0.40 &&
        (homeSim >= 0.85 || awaySim >= 0.85 || (homeSim === 0.4 && awaySim === 0.4));

      if (isPureSubsetPair) {
        const diff =
          predMin !== null && evMin !== null ? Math.abs(predMin - evMin) : null;
        if (diff !== null && diff <= 180) {
          const subsetBonus = diff <= 30 ? 0.08 : diff <= 90 ? 0.03 : 0;
          const totalScore = Math.min(
            0.92,
            Math.max(0.72, homeSim * 0.45 + awaySim * 0.45 + subsetBonus + 0.05)
          );
          subsetRescueCandidates.push({
            ev,
            homeSim,
            awaySim,
            totalScore,
            details: `League-verified subset match (Home sim ${(homeSim * 100).toFixed(0)}%, Away sim ${(awaySim * 100).toFixed(0)}%, ${diff}m kickoff delta, league matched)`,
          });
        }
      }

      const isAliasCandidate =
        (homeSim >= 0.60 && awaySim >= 0.30) ||
        (awaySim >= 0.60 && homeSim >= 0.30) ||
        (homeSim >= 0.38 && awaySim >= 0.38);
      if ((isReversed || isAliasCandidate) && pairAvg > bestAliasConf) {
        bestAliasConf = pairAvg;
        teamAliasNote = isReversed
          ? `Reversed home/away pairing on SportyBet: ${ev.homeTeamName} vs ${ev.awayTeamName} (${evTimeStr}).`
          : `Close team name candidate (home ${(homeSim * 100).toFixed(0)}%, away ${(awaySim * 100).toFixed(0)}%): ${ev.homeTeamName} vs ${ev.awayTeamName} (${evTimeStr}).`;
      }
      continue;
    }

    // Kickoff check within 180 minutes if both have valid times
    let timeBonus = 0;
    let timeDiffNote = 'time TBA';
    if (predMin !== null && evMin !== null) {
      const diff = Math.abs(predMin - evMin);
      if (diff > 180) {
        if (!kickoffMismatchNote) {
          kickoffMismatchNote = `Teams matched (${ev.homeTeamName} vs ${ev.awayTeamName}) but kickoff differed by ${diff}m (${prediction.startTime} vs ${evTimeStr}).`;
        }
        continue;
      }
      timeDiffNote = `${diff}m kickoff delta`;
      if (diff <= 30) timeBonus = 0.08;
      else if (diff <= 90) timeBonus = 0.03;
    }

    const compBonus = compMatch ? 0.05 : 0;

    const totalScore = Math.min(1, homeSim * 0.45 + awaySim * 0.45 + timeBonus + compBonus);
    const details = `Home sim ${(homeSim * 100).toFixed(0)}%, Away sim ${(awaySim * 100).toFixed(
      0
    )}%, ${timeDiffNote}${compMatch ? ', league matched' : ''}`;

    if (totalScore > bestScore) {
      bestScore = totalScore;
      bestEvent = ev;
      bestDetails = details;
    }
  }

  // If no direct >= 0.70 match was found, accept a UNIQUE league + kickoff-verified subset rescue
  // (e.g. "Goztepe" vs "Goztepe Izmir" with "Corum" == "Corum FK", or "Primorje" vs "Kk Primorje Hn 1945").
  if ((!bestEvent || bestScore < 0.70) && subsetRescueCandidates.length === 1) {
    const r = subsetRescueCandidates[0];
    bestEvent = r.ev;
    bestScore = r.totalScore;
    bestDetails = r.details;
  }

  const confidence = Math.round(bestScore * 100);
  if (!bestEvent || bestScore < 0.70) {
    let notFoundReasonCode: EventNotFoundReasonCode;
    let detailMsg: string;
    if (bestEvent) {
      notFoundReasonCode = 'TEAM_ALIAS';
      detailMsg = `Uncertain match rejected (${confidence}% < 70% threshold): ${bestEvent.homeTeamName} vs ${bestEvent.awayTeamName} (${bestDetails}).`;
    } else if (kickoffMismatchNote) {
      notFoundReasonCode = 'KICKOFF_MISMATCH';
      detailMsg = kickoffMismatchNote;
    } else if (teamAliasNote) {
      notFoundReasonCode = 'TEAM_ALIAS';
      detailMsg = teamAliasNote;
    } else if (dateWindowNote) {
      notFoundReasonCode = 'DATE_WINDOW_MISMATCH';
      detailMsg = dateWindowNote;
    } else if (!leagueListedInPool) {
      notFoundReasonCode = 'LEAGUE_NOT_LISTED';
      detailMsg = `Competition "${prediction.competition}" is not listed in SportyBet Nigeria catalog for ${predDate} (${events.length} events scanned).`;
    } else {
      notFoundReasonCode = 'TEAM_ALIAS';
      detailMsg = `League "${prediction.competition}" is listed, but no matching fixture found for ${prediction.homeTeam} vs ${prediction.awayTeam}.`;
    }
    return {
      event: null,
      confidence,
      details: detailMsg,
      notFoundReasonCode,
    };
  }

  return {
    event: bestEvent,
    confidence,
    details: `Verified (${confidence}% confidence): ${bestDetails}.`,
    notFoundReasonCode: null,
  };
}

export function matchSportyBetEvent(
  prediction: AnalyzedPrediction,
  events: SportyBetRawEvent[]
): SportyBetRawEvent | null {
  return matchSportyBetEventDetailed(prediction, events).event;
}

function findActiveOutcome(
  market: SportyBetRawMarket | undefined,
  predicate: (o: SportyBetRawOutcome) => boolean
): { status: 'OK' | 'SUSPENDED' | 'NOT_FOUND'; outcome?: SportyBetRawOutcome } {
  if (!market) return { status: 'NOT_FOUND' };
  const outcome = market.outcomes.find(predicate);
  if (!outcome) return { status: 'NOT_FOUND' };
  if (market.status !== 0 || market.banned || outcome.isActive !== 1) {
    return { status: 'SUSPENDED', outcome };
  }
  const odds = Number(outcome.odds);
  if (!Number.isFinite(odds) || odds <= 1.0) {
    return { status: 'SUSPENDED', outcome };
  }
  return { status: 'OK', outcome };
}

export function mapPredictionToSportyBetMarket(
  prediction: AnalyzedPrediction,
  event: SportyBetRawEvent
): {
  status: SportyBetAvailabilityStatus;
  marketId: string | null;
  specifier: string;
  outcomeId: string | null;
  marketDesc: string | null;
  outcomeDesc: string | null;
  odds: number | null;
  marketOutcomeOdds?: number[];
  marketProbability?: number | null;
  marketUncertainty?: number | null;
  marketMargin?: number | null;
  expectedReturnPer100?: number | null;
  pushProbability?: number | null;
  deVigMethod?: DeVigMethod | null;
  exactBookDeVig?: boolean;
  notes: string;
} {
  const markets = event.markets ?? [];
  const mktLow = prediction.market.toLowerCase();
  const selLow = prediction.ourSelection.toLowerCase();
  const homeLow = prediction.homeTeam.toLowerCase();
  const awayLow = prediction.awayTeam.toLowerCase();

  let targetMarket: SportyBetRawMarket | undefined;
  let outcomeCheck: { status: 'OK' | 'SUSPENDED' | 'NOT_FOUND'; outcome?: SportyBetRawOutcome } = {
    status: 'NOT_FOUND',
  };

  // 1. Correct Score -> id 45
  if (mktLow === 'correct score') {
    const score = prediction.ourSelection.replace('-', ':').trim();
    targetMarket = markets.find((m) => m.id === '45');
    outcomeCheck = findActiveOutcome(targetMarket, (o) => o.desc.trim() === score);
  }
  // 2. Result & Total Goals -> id 37 (specifier: total=X.Y)
  else if (mktLow === 'result & total goals') {
    const lineMatch = selLow.match(/(over|under)\s*(\d+(?:\.\d+)?)/i);
    if (lineMatch) {
      const sideWord = lineMatch[1].toLowerCase();
      const lineVal = lineMatch[2];
      targetMarket = markets.find(
        (m) => m.id === '37' && (m.specifier ?? '').toLowerCase() === `total=${lineVal}`
      );
      const side = resolveSelectionSide(prediction.ourSelection, prediction.homeTeam, prediction.awayTeam);
      const isHome = side === 'home';
      const isAway = side === 'away';
      const isDraw = /\bdraw\b/.test(selLow);
      outcomeCheck = findActiveOutcome(targetMarket, (o) => {
        const od = o.desc.toLowerCase();
        if (!od.includes(`${sideWord} ${lineVal}`)) return false;
        if (isHome) return od.startsWith('home');
        if (isAway) return od.startsWith('away');
        if (isDraw) return od.startsWith('draw');
        return false;
      });
    }
  }
  // 3. Double Chance -> id 10
  else if (mktLow === 'double chance') {
    targetMarket = markets.find((m) => m.id === '10');
    let targetId = '';
    if (selLow.startsWith('1x') || selLow.includes('home or draw')) targetId = '9';
    else if (selLow.startsWith('12') || selLow.includes('home or away')) targetId = '10';
    else if (selLow.startsWith('x2') || selLow.includes('draw or')) targetId = '11';
    outcomeCheck = findActiveOutcome(targetMarket, (o) => o.id === targetId);
  }
  // 4. Both Teams To Score -> id 29
  else if (mktLow === 'both teams to score') {
    targetMarket = markets.find((m) => m.id === '29');
    const wantNo = selLow.includes('no') || selLow.includes('(ng)');
    outcomeCheck = findActiveOutcome(targetMarket, (o) =>
      wantNo ? o.id === '76' || o.desc.toLowerCase() === 'no' : o.id === '74' || o.desc.toLowerCase() === 'yes'
    );
  }
  // 4b. Draw No Bet -> id 11
  else if (mktLow === 'draw no bet') {
    targetMarket = markets.find((m) => m.id === '11');
    const side = resolveSelectionSide(prediction.ourSelection, prediction.homeTeam, prediction.awayTeam);
    if (side) {
      const wantAway = side === 'away';
      outcomeCheck = findActiveOutcome(targetMarket, (o) =>
        wantAway ? o.id === '5' || o.desc.toLowerCase().includes('away') : o.id === '4' || o.desc.toLowerCase().includes('home')
      );
    }
  }
  // 4c. 1st Half 1X2 -> id 60
  else if (
    mktLow === '1st half 1x2' ||
    (mktLow === 'half time market' && /(1st half|first half)/i.test(selLow))
  ) {
    targetMarket = markets.find((m) => m.id === '60');
    const wantDraw = /\bdraw\b|\(x\)/i.test(selLow);
    const side = !wantDraw ? resolveSelectionSide(prediction.ourSelection, prediction.homeTeam, prediction.awayTeam) : null;
    if (wantDraw || side) {
      const wantAway = !wantDraw && side === 'away';
      outcomeCheck = findActiveOutcome(targetMarket, (o) => {
        const od = o.desc.toLowerCase();
        if (wantDraw) return o.id === '2' || od === 'draw';
        if (wantAway) return o.id === '3' || od.includes('away');
        return o.id === '1' || od.includes('home');
      });
    }
  }
  // 5. Over / Under Totals -> id 18 (football/hockey/handball) or id 225 (basketball incl OT) or id 189 (tennis)
  else if (
    /^(over|under)\s+\d+(?:\.\d+)?(?:\s+(goals|points|games))?$/i.test(mktLow) ||
    /^(over\s*\/?\s*under|totals?)(?:\s+\d+(?:\.\d+)?)?(?:\s+(goals|points|games))?$/i.test(mktLow) ||
    /\btotal\s+(goals|points|games)\b/i.test(mktLow)
  ) {
    const ouMatch = selLow.match(/\b(over|under)\s+(\d+(?:\.\d+)?)\b/i);
    if (ouMatch) {
      const side = ouMatch[1].toLowerCase();
      const line = ouMatch[2];
      const specTarget = `total=${line}`;
      const candidateIds =
        prediction.sport === 'Basketball'
          ? ['225', '18']
          : prediction.sport === 'Tennis' || prediction.sport === 'Table Tennis'
            ? ['189', '18']
            : prediction.sport === 'Ice Hockey'
              ? ['412', '18']
              : prediction.sport === 'Volleyball'
                ? ['238', '18']
                : ['18'];
      for (const mid of candidateIds) {
        const m = markets.find(
          (mk) => mk.id === mid && (mk.specifier ?? '').toLowerCase() === specTarget
        );
        if (m) {
          targetMarket = m;
          break;
        }
      }
      outcomeCheck = findActiveOutcome(targetMarket, (o) =>
        o.desc.toLowerCase().includes(`${side} ${line}`)
      );
    }
  }
  // 6. Team Total -> id 19 (Home Over/Under) or id 20 (Away Over/Under)
  else if (mktLow === 'team total') {
    const ouMatch = selLow.match(/\b(over|under)\s+(\d+(?:\.\d+)?)\b/i);
    if (ouMatch) {
      const sideWord = ouMatch[1].toLowerCase();
      const line = ouMatch[2];
      const stripped = prediction.ourSelection.replace(/\b(over|under)\s+\d+(?:\.\d+)?\b/i, ' ');
      const side = resolveSelectionSide(stripped, prediction.homeTeam, prediction.awayTeam);
      if (side) {
        const mid = side === 'away' ? '20' : '19';
        targetMarket = markets.find(
          (m) => m.id === mid && (m.specifier ?? '').toLowerCase() === `total=${line}`
        );
        outcomeCheck = findActiveOutcome(targetMarket, (o) =>
          o.desc.toLowerCase().includes(`${sideWord} ${line}`)
        );
      }
    }
  }
  // 7. Handicap -> Basketball spread id 223, Tennis id 187, Volleyball id 237, Asian id 16, European id 14
  else if (mktLow === 'handicap' || mktLow.includes('handicap') || mktLow.includes('spread')) {
    const hcpMatch = prediction.ourSelection.match(/([+-]\d+(?:\.\d+)?)/);
    if (hcpMatch) {
      const rawLine = Number(hcpMatch[1]);
      const lineAbs = Math.abs(rawLine);
      const stripped = prediction.ourSelection.replace(/[+-]\d+(?:\.\d+)?/g, ' ').trim();
      const side = resolveSelectionSide(stripped, prediction.homeTeam, prediction.awayTeam);
      if (side && Number.isFinite(lineAbs) && lineAbs > 0) {
        // SportyBet hcp specifier is always relative to the home team
        const homeSpecNum = side === 'home' ? rawLine : -rawLine;
        const specTarget = `hcp=${homeSpecNum}`;
        const specTargetAlt = `hcp=${Number.isInteger(homeSpecNum) ? `${homeSpecNum}.0` : String(homeSpecNum)}`;
        const candidateIds =
          prediction.sport === 'Basketball'
            ? ['223', '16']
            : prediction.sport === 'Tennis'
              ? ['187', '16']
              : prediction.sport === 'Volleyball'
                ? ['237', '16']
                : ['16'];
        for (const mid of candidateIds) {
          const m = markets.find((mk) => {
            if (mk.id !== mid) return false;
            const s = (mk.specifier ?? '').toLowerCase().trim();
            return s === specTarget || s === specTargetAlt;
          });
          if (m) {
            targetMarket = m;
            break;
          }
        }
        if (targetMarket) {
          const wantHome = side === 'home';
          outcomeCheck = findActiveOutcome(targetMarket, (o) => {
            const od = o.desc.toLowerCase();
            return wantHome
              ? o.id === '1714' || od.includes('home')
              : o.id === '1715' || od.includes('away');
          });
        }
      }
    }
    if (!targetMarket || outcomeCheck.status === 'NOT_FOUND') {
      return {
        status: 'MARKET_UNAVAILABLE',
        marketId: targetMarket?.id ?? null,
        specifier: targetMarket?.specifier ?? '',
        outcomeId: null,
        marketDesc: targetMarket?.desc ?? null,
        outcomeDesc: null,
        odds: null,
        notes: `Exact Handicap line "${prediction.ourSelection}" not offered on SportyBet Nigeria for this fixture.`,
      };
    }
  }
  // 8. Match Winner / Match Result (1X2) -> id 1 (1X2), or id 219 (Basketball incl OT), or id 186 (Tennis/Table Tennis Winner)
  else if (
    (mktLow === 'match winner' ||
      mktLow === 'match result (1x2)' ||
      mktLow === 'moneyline' ||
      mktLow === 'winner' ||
      mktLow === '1x2' ||
      mktLow === 'head to head') &&
    !/\b(win a set|set|either half|half|quarter|period|clean sheet|nil)\b/i.test(selLow)
  ) {
    const wantDraw = selLow.includes('draw (x)') || selLow === 'draw' || selLow === 'x';
    const side = !wantDraw
      ? resolveSelectionSide(prediction.ourSelection, prediction.homeTeam, prediction.awayTeam)
      : null;

    if (!wantDraw && !side) {
      return {
        status: 'MARKET_UNAVAILABLE',
        marketId: null,
        specifier: '',
        outcomeId: null,
        marketDesc: null,
        outcomeDesc: null,
        odds: null,
        notes: `Selection side "${prediction.ourSelection}" could not be unambiguously matched to home or away team.`,
      };
    }

    const wantAway = !wantDraw && side === 'away';
    const wantHome = !wantDraw && side === 'home';

    if (wantDraw) {
      targetMarket = markets.find((m) => m.id === '1');
      outcomeCheck = findActiveOutcome(
        targetMarket,
        (o) => o.id === '2' || o.desc.toLowerCase() === 'draw'
      );
    } else if (prediction.sport === 'Basketball') {
      // Prefer Winner (incl. overtime) id 219 first, fallback 1X2 id 1 if only 1X2 exists
      const m219 = markets.find((m) => m.id === '219');
      const m1 = markets.find((m) => m.id === '1');
      targetMarket = m219 ?? m1;
      if (targetMarket?.id === '219') {
        outcomeCheck = findActiveOutcome(targetMarket, (o) =>
          wantHome ? o.id === '4' || o.desc.toLowerCase() === 'home' : o.id === '5' || o.desc.toLowerCase() === 'away'
        );
      } else {
        outcomeCheck = findActiveOutcome(targetMarket, (o) =>
          wantHome ? o.id === '1' || o.desc.toLowerCase() === 'home' : o.id === '3' || o.desc.toLowerCase() === 'away'
        );
      }
    } else if (
      prediction.sport === 'Tennis' ||
      prediction.sport === 'Table Tennis' ||
      prediction.sport === 'Volleyball'
    ) {
      targetMarket = markets.find((m) => m.id === '186') ?? markets.find((m) => m.id === '1');
      if (targetMarket?.id === '186') {
        outcomeCheck = findActiveOutcome(targetMarket, (o) =>
          wantHome ? o.id === '4' || o.desc.toLowerCase() === 'home' : o.id === '5' || o.desc.toLowerCase() === 'away'
        );
      } else {
        outcomeCheck = findActiveOutcome(targetMarket, (o) =>
          wantHome ? o.id === '1' || o.desc.toLowerCase() === 'home' : o.id === '3' || o.desc.toLowerCase() === 'away'
        );
      }
    } else if (prediction.sport === 'Ice Hockey') {
      // Prefer Winner incl. OT & penalties (id 406), fallback 1X2 (id 1)
      targetMarket = markets.find((m) => m.id === '406') ?? markets.find((m) => m.id === '1');
      if (targetMarket?.id === '406') {
        outcomeCheck = findActiveOutcome(targetMarket, (o) =>
          wantHome ? o.id === '4' || o.desc.toLowerCase() === 'home' : o.id === '5' || o.desc.toLowerCase() === 'away'
        );
      } else {
        outcomeCheck = findActiveOutcome(targetMarket, (o) =>
          wantHome ? o.id === '1' || o.desc.toLowerCase() === 'home' : o.id === '3' || o.desc.toLowerCase() === 'away'
        );
      }
    } else {
      targetMarket = markets.find((m) => m.id === '1');
      outcomeCheck = findActiveOutcome(targetMarket, (o) =>
        wantHome ? o.id === '1' || o.desc.toLowerCase() === 'home' : o.id === '3' || o.desc.toLowerCase() === 'away'
      );
    }
  }

  if (!targetMarket || outcomeCheck.status === 'NOT_FOUND') {
    return {
      status: 'MARKET_UNAVAILABLE',
      marketId: targetMarket?.id ?? null,
      specifier: targetMarket?.specifier ?? '',
      outcomeId: null,
      marketDesc: targetMarket?.desc ?? null,
      outcomeDesc: null,
      odds: null,
      notes: `Exact market "${prediction.market}: ${prediction.ourSelection}" not offered on SportyBet Nigeria for this fixture.`,
    };
  }

  if (outcomeCheck.status === 'SUSPENDED' || !outcomeCheck.outcome) {
    return {
      status: 'SUSPENDED',
      marketId: targetMarket.id,
      specifier: targetMarket.specifier ?? '',
      outcomeId: outcomeCheck.outcome?.id ?? null,
      marketDesc: targetMarket.desc,
      outcomeDesc: outcomeCheck.outcome?.desc ?? null,
      odds: null,
      notes: `Market "${targetMarket.desc}" is currently suspended or inactive on SportyBet Nigeria.`,
    };
  }

  const sbOdds = Number(outcomeCheck.outcome.odds);
  const marketOutcomeOdds = targetMarket.outcomes
    .filter((o) => o.isActive === 1)
    .map((o) => Number(o.odds))
    .filter((n) => Number.isFinite(n) && n > 1.0);

  // Extract 1X2 book if present on the event (needed for exact Double Chance & Draw No Bet de-vigging)
  let odds1X2: { home: number; draw: number; away: number } | null = null;
  const mkt1X2 = markets.find((m) => m.id === '1' && m.status === 0 && !m.banned);
  if (mkt1X2) {
    const oH = Number(mkt1X2.outcomes.find((o) => o.id === '1' || o.desc.toLowerCase() === 'home')?.odds);
    const oD = Number(mkt1X2.outcomes.find((o) => o.id === '2' || o.desc.toLowerCase() === 'draw')?.odds);
    const oA = Number(mkt1X2.outcomes.find((o) => o.id === '3' || o.desc.toLowerCase() === 'away')?.odds);
    if (oH > 1 && oD > 1 && oA > 1) {
      odds1X2 = { home: oH, draw: oD, away: oA };
    }
  }

  let est: ReturnType<typeof computeMarketBasedEstimate>;
  if (targetMarket.id === '10') {
    const targetOutcome: '1X' | '12' | 'X2' =
      outcomeCheck.outcome.id === '9'
        ? '1X'
        : outcomeCheck.outcome.id === '10'
          ? '12'
          : 'X2';
    const dcRes = deVigDoubleChance({
      targetOutcome,
      dcOdds: sbOdds,
      dcBookOdds: marketOutcomeOdds,
      odds1X2,
    });
    est = computeMarketBasedEstimate({
      liveOdds: sbOdds,
      marketOutcomeOdds,
      totalProbability: 2,
      overrideProbability: dcRes.probability,
      overrideMargin: dcRes.marketMargin,
      overrideMethod: dcRes.deVigMethod,
    });
  } else if (targetMarket.id === '11') {
    const targetSide: 'HOME' | 'AWAY' =
      outcomeCheck.outcome.id === '5' || outcomeCheck.outcome.desc.toLowerCase().includes('away')
        ? 'AWAY'
        : 'HOME';
    const dnbRes = deVigDrawNoBet({
      targetSide,
      dnbOdds: sbOdds,
      dnbBookOdds: marketOutcomeOdds,
      odds1X2,
    });
    est = computeMarketBasedEstimate({
      liveOdds: sbOdds,
      marketOutcomeOdds,
      totalProbability: 1,
      overrideProbability: dnbRes.conditionalWinProbability,
      overrideMargin: dnbRes.marketMargin,
      overrideMethod: dnbRes.deVigMethod,
      pushProbability: dnbRes.pushProbability,
    });
  } else {
    est = computeMarketBasedEstimate({
      liveOdds: sbOdds,
      marketOutcomeOdds,
      totalProbability: 1,
    });
  }

  const oddsChanged =
    prediction.odds && prediction.odds > 1
      ? Math.abs(sbOdds - prediction.odds) / prediction.odds >= 0.04
      : false;

  const marginNote = est.marketMargin !== null ? `, margin ${(est.marketMargin * 100).toFixed(2)}%` : '';
  const sourceNote = oddsChanged && prediction.odds ? `, source was ${prediction.odds.toFixed(2)}` : '';

  return {
    status: oddsChanged ? 'ODDS_CHANGED' : 'VERIFIED',
    marketId: targetMarket.id,
    specifier: targetMarket.specifier ?? '',
    outcomeId: outcomeCheck.outcome.id,
    marketDesc: targetMarket.desc,
    outcomeDesc: outcomeCheck.outcome.desc,
    odds: sbOdds,
    marketOutcomeOdds,
    marketProbability: est.probability,
    marketUncertainty: est.uncertainty,
    marketMargin: est.marketMargin,
    expectedReturnPer100: est.expectedReturnPer100,
    pushProbability: est.pushProbability,
    deVigMethod: est.deVigMethod,
    exactBookDeVig: est.exactBookDeVig,
    notes: `${oddsChanged ? 'Verified' : 'Verified live'} on SportyBet Nigeria (${targetMarket.desc} · ${outcomeCheck.outcome.desc} @ ${sbOdds.toFixed(2)}${sourceNote}, market-based (not independent) ${(est.probability * 100).toFixed(1)}% ±${(est.uncertainty * 100).toFixed(1)}%${marginNote}, E[return]=${est.expectedReturnPer100.toFixed(1)}/100).`,
  };
}

export function calculateAccumulatorProbability(
  selections: Array<{
    estimatedProbability: number;
    fixtureKey?: string;
    competition: string;
    sport: string;
  }>
): {
  probability: number;
  isCorrelated: boolean;
  correlationNotes: string;
} {
  if (selections.length === 0) {
    return {
      probability: 0,
      isCorrelated: false,
      correlationNotes: 'No selections in slip.',
    };
  }

  const rawProduct = selections.reduce(
    (acc, s) => acc * Math.min(0.95, Math.max(0.05, s.estimatedProbability)),
    1
  );

  // Check if multiple selections share the exact same fixture or cluster heavily in one league
  const fixtureCounts = new Map<string, number>();
  const compCounts = new Map<string, number>();
  for (const s of selections) {
    if (s.fixtureKey) {
      fixtureCounts.set(s.fixtureKey, (fixtureCounts.get(s.fixtureKey) ?? 0) + 1);
    }
    const compKey = `${s.sport}::${s.competition}`;
    compCounts.set(compKey, (compCounts.get(compKey) ?? 0) + 1);
  }

  const sameFixtureExtra = Array.from(fixtureCounts.values()).reduce(
    (sum, c) => sum + Math.max(0, c - 1),
    0
  );
  const sameLeagueClusters = Array.from(compCounts.values()).reduce(
    (sum, c) => sum + Math.max(0, c - 1),
    0
  );

  let factor = 1;
  let isCorrelated = false;
  let correlationNotes = `Independent product of ${selections.length} selection probabilities (${(
    rawProduct * 100
  ).toFixed(1)}%).`;

  if (sameFixtureExtra > 0) {
    isCorrelated = true;
    factor *= Math.pow(0.92, sameFixtureExtra);
    correlationNotes = `Adjusted for ${sameFixtureExtra} intra-fixture market overlap(s); independent product (${(
      rawProduct * 100
    ).toFixed(1)}%) adjusted to ${(rawProduct * factor * 100).toFixed(1)}%.`;
  } else if (sameLeagueClusters >= 2) {
    isCorrelated = true;
    factor *= Math.pow(0.97, sameLeagueClusters - 1);
    correlationNotes = `Mild competition-level clustering across ${sameLeagueClusters + 1} picks; independent product (${(
      rawProduct * 100
    ).toFixed(1)}%) conservatively adjusted to ${(rawProduct * factor * 100).toFixed(1)}%.`;
  }

  return {
    probability: Number(Math.min(0.95, Math.max(0.0001, rawProduct * factor)).toFixed(4)),
    isCorrelated,
    correlationNotes,
  };
}

function getEffectiveRecalculatedTier(pred: AnalyzedPrediction): NormalizedConfidenceTier {
  const recalculated = recalculateConfidenceTierFromProbability(pred.estimatedProbability);
  if (!recalculated) return 'REJECTED';
  const stored = normalizeConfidenceTier(pred.confidence);
  if (stored === 'HIGH RISK' || stored === 'SOURCE ONLY' || stored === 'REJECTED') {
    return stored;
  }
  return minNormalizedConfidenceTier(stored, recalculated);
}

function toSlipSelection(m: MatchedCandidate, reasonOverride?: string): SportyBetSlipSelection {
  const p = m.prediction;
  const effectiveTier = getEffectiveRecalculatedTier(p);
  return {
    predictionId: p.id,
    sport: p.sport,
    competition: p.competition,
    fixture: p.fixture,
    homeTeam: p.homeTeam,
    awayTeam: p.awayTeam,
    startTime: p.startTime,
    market: p.market,
    ourSelection: p.ourSelection,
    confidence: effectiveTier,
    estimatedProbability: p.estimatedProbability,
    sourceOdds: p.odds,
    sportybetEventId: m.sportybetEventId,
    sportybetMarketId: m.sportybetMarketId,
    sportybetSpecifier: m.sportybetSpecifier,
    sportybetOutcomeId: m.sportybetOutcomeId,
    sportybetMarketDesc: m.sportybetMarketDesc,
    sportybetOutcomeDesc: m.sportybetOutcomeDesc,
    sportybetOdds: m.sportybetOdds,
    oddsDeltaPercent: m.oddsDeltaPercent,
    reasonForSelection:
      reasonOverride ||
      `${p.analyticalExplanation} (Est. ${(p.estimatedProbability * 100).toFixed(1)}% vs SportyBet ${m.sportybetOdds.toFixed(2)}).`,
    riskNote: p.mainRiskWarning,
    legStatus: p.status,
    actualScore: p.actualScore,
  };
}

export interface ValidateSportyBetSelectionParams {
  prediction: AnalyzedPrediction | null | undefined;
  liveOdds?: number | null;
  availabilityStatus?: SportyBetAvailabilityStatus | null;
  oddsSnapshot?: OddsSnapshotRecord | null;
  oddsSnapshotId?: string | null;
  approvalStatus?: SportyBetApprovalStatus | null;
  boundApproval?: BoundSelectionApproval | null;
  sourceCalibration?: SourceCalibrationEstimate | null;
  requireLiveOdds?: boolean;
  requireUserApproval?: boolean;
  requireFutureKickoff?: boolean;
  policyVersion?: string;
  now?: Date;
}

export interface SportyBetValidationResult {
  ok: boolean;
  tier: NormalizedConfidenceTier;
  liveEv: number | null;
  reason: string;
  disposition?: EligibilityDisposition;
  reasonCodes?: EligibilityReasonCode[];
  pRaw?: number | null;
  pCons?: number | null;
  evCons?: number | null;
}

/**
 * Single authoritative SportyBet Desk & slip eligibility validator.
 * Delegates strictly to Stage 4 fail-closed evaluateEligibility() with zero negative-EV tolerance.
 */
export function validateSportyBetSlipSelection(
  params: ValidateSportyBetSelectionParams
): SportyBetValidationResult {
  const res = evaluateEligibility({
    prediction: params.prediction,
    liveOdds: params.liveOdds,
    availabilityStatus: params.availabilityStatus,
    oddsSnapshot: params.oddsSnapshot,
    oddsSnapshotId: params.oddsSnapshotId,
    approvalStatus: params.approvalStatus,
    boundApproval: params.boundApproval,
    sourceCalibration: params.sourceCalibration ?? null,
    requireLiveOdds: params.requireLiveOdds,
    requireUserApproval: params.requireUserApproval,
    requireFutureKickoff: params.requireFutureKickoff,
    policyVersion: params.policyVersion ?? ACTIVE_POLICY_VERSION,
    now: params.now,
  });

  return {
    ok: res.ok,
    tier: res.tier,
    liveEv: res.liveEv,
    reason: res.reason,
    disposition: res.disposition,
    reasonCodes: res.reasonCodes,
    pRaw: res.pRaw,
    pCons: res.pCons,
    evCons: res.evCons,
  };
}

export function isSportyBetEligible(pred: AnalyzedPrediction, now: Date = new Date()): boolean {
  return validateSportyBetSlipSelection({
    prediction: pred,
    requireLiveOdds: false,
    requireUserApproval: false,
    requireFutureKickoff: true,
    now,
  }).ok;
}

export function evaluateLiveSportyBetSelection(
  pred: AnalyzedPrediction,
  liveOdds: number,
  options?: {
    availabilityStatus?: SportyBetAvailabilityStatus | null;
    approvalStatus?: SportyBetApprovalStatus | null;
    requireUserApproval?: boolean;
    requireFutureKickoff?: boolean;
    now?: Date;
  }
): {
  ok: boolean;
  tier: NormalizedConfidenceTier;
  liveEv: number;
  reason: string;
} {
  const result = validateSportyBetSlipSelection({
    prediction: pred,
    liveOdds,
    availabilityStatus:
      options?.availabilityStatus !== undefined
        ? options.availabilityStatus
        : Number.isFinite(liveOdds) && liveOdds >= 1.05
          ? 'VERIFIED'
          : 'UNVERIFIED',
    approvalStatus: options?.approvalStatus,
    requireLiveOdds: true,
    requireUserApproval: options?.requireUserApproval ?? false,
    requireFutureKickoff: options?.requireFutureKickoff ?? true,
    now: options?.now,
  });
  return {
    ok: result.ok,
    tier: result.tier,
    liveEv: result.liveEv ?? -1,
    reason: result.reason,
  };
}

function tierPriority(pred: AnalyzedPrediction): number {
  const tier = getEffectiveRecalculatedTier(pred);
  if (tier === 'VERY STRONG') return 3;
  if (tier === 'STRONG') return 2;
  if (tier === 'MODERATE') return 1;
  return 0;
}

function scoreMatchedCandidate(m: MatchedCandidate): number {
  const p = m.prediction;
  const tier = getEffectiveRecalculatedTier(p);
  const sbImplied = 1 / m.sportybetOdds;
  const sbEv = p.estimatedProbability * m.sportybetOdds - 1;
  const tierBonus =
    tier === 'VERY STRONG'
      ? 0.28
      : tier === 'STRONG'
        ? 0.17
        : tier === 'MODERATE'
          ? 0.03
          : -0.5;
  const conflictPenalty = p.riskFactors.some((r) => /conflict/i.test(r)) ? -0.15 : 0;
  const reliabilityBonus =
    p.market === 'Correct Score'
      ? -0.18
      : p.market.includes('Double Chance') || p.market.includes('Over 1.5') || p.market.includes('Under 3.5')
        ? 0.04
        : 0;
  return (
    p.estimatedProbability * 0.65 +
    Math.max(-0.15, Math.min(0.25, sbEv)) * 0.35 +
    (p.estimatedProbability - sbImplied) * 0.2 +
    tierBonus +
    conflictPenalty +
    reliabilityBonus
  );
}

function sortCandidatesByPriority(list: MatchedCandidate[]): MatchedCandidate[] {
  return [...list].sort((a, b) => {
    const tierDiff = tierPriority(b.prediction) - tierPriority(a.prediction);
    if (tierDiff !== 0) return tierDiff;
    return scoreMatchedCandidate(b) - scoreMatchedCandidate(a);
  });
}

function summarizeTierComposition(legs: SportyBetSlipSelection[]): string {
  let vs = 0;
  let st = 0;
  let mod = 0;
  for (const l of legs) {
    const recalculated = recalculateConfidenceTierFromProbability(l.estimatedProbability);
    const t = recalculated
      ? minNormalizedConfidenceTier(normalizeConfidenceTier(l.confidence), recalculated)
      : 'REJECTED';
    if (t === 'VERY STRONG') vs++;
    else if (t === 'STRONG') st++;
    else if (t === 'MODERATE') mod++;
  }
  const parts: string[] = [];
  if (vs > 0) parts.push(`${vs} VERY STRONG`);
  if (st > 0) parts.push(`${st} STRONG`);
  if (mod > 0) parts.push(`${mod} MODERATE`);
  return parts.join(', ') || '0 eligible';
}

function makeSlipId(dateKey: string, category: SlipCategory, version: number): string {
  return crypto
    .createHash('sha1')
    .update(`${dateKey}|${category}|v${version}|${Date.now()}`)
    .digest('hex')
    .slice(0, 16);
}

function calcCombinedOdds(legs: SportyBetSlipSelection[]): number {
  if (legs.length === 0) return 0;
  const prod = legs.reduce((acc, l) => acc * l.sportybetOdds, 1);
  return Number(prod.toFixed(2));
}

function emptyApprovalNotice(awaitingUserApproval: boolean): string {
  return awaitingUserApproval
    ? 'Awaiting explicit user approval of verified selections on the SportyBet Desk before adding picks to this slip.'
    : 'No verified SportyBet selections passed tier and live-price value checks (VERY STRONG, STRONG, or justified positive-EV MODERATE).';
}

function buildBestSelectionsSlip(
  dateKey: string,
  qualified: MatchedCandidate[],
  version: number,
  nowIso: string,
  awaitingUserApproval: boolean
): SportyBetSlip {
  const ranked = sortCandidatesByPriority(qualified);

  const chosen: MatchedCandidate[] = [];
  const usedFixtures = new Set<string>();
  const sportCounts = new Map<string, number>();

  // Pass 1: best pick from each sport among approved qualified picks
  for (const sp of Array.from(new Set(ranked.map((e) => e.prediction.sport)))) {
    if (chosen.length >= 6) break;
    const topForSport = ranked.find(
      (e) => e.prediction.sport === sp && !usedFixtures.has(e.prediction.fixtureKey)
    );
    if (topForSport) {
      chosen.push(topForSport);
      usedFixtures.add(topForSport.prediction.fixtureKey);
      sportCounts.set(sp, 1);
    }
  }

  // Pass 2: fill up to 6 from remaining approved qualified picks
  for (const cand of ranked) {
    if (chosen.length >= 6) break;
    if (usedFixtures.has(cand.prediction.fixtureKey)) continue;
    chosen.push(cand);
    usedFixtures.add(cand.prediction.fixtureKey);
    sportCounts.set(cand.prediction.sport, (sportCounts.get(cand.prediction.sport) ?? 0) + 1);
  }

  const selections = chosen.map((c) => toSlipSelection(c));
  const combinedOdds = calcCombinedOdds(selections);
  const prob = calculateAccumulatorProbability(
    chosen.map((c) => ({
      estimatedProbability: c.prediction.estimatedProbability,
      fixtureKey: c.prediction.fixtureKey,
      competition: c.prediction.competition,
      sport: c.prediction.sport,
    }))
  );

  const tierSummary = summarizeTierComposition(selections);

  return {
    id: makeSlipId(dateKey, 'BEST_SELECTIONS', version),
    dateKey,
    displayDate: formatLagosDisplayDate(dateKey),
    category: 'BEST_SELECTIONS',
    categoryLabel: SPORTYBET_CATEGORY_META.BEST_SELECTIONS.label,
    version,
    isActive: true,
    status: selections.length > 0 ? 'READY' : 'INSUFFICIENT_PICKS',
    targetRangeLabel: SPORTYBET_CATEGORY_META.BEST_SELECTIONS.targetRangeLabel,
    combinedOdds,
    estimatedProbability: prob.probability,
    isCorrelated: prob.isCorrelated,
    correlationNotes: prob.correlationNotes,
    riskLevel: selections.length >= 5 ? 'MODERATE' : 'LOW',
    riskSummary:
      selections.length > 0
        ? `Ranked ${selections.length} user-approved SportyBet-verified opportunities (${tierSummary}) across ${sportCounts.size} sport(s); HIGH RISK, SOURCE ONLY, and REJECTED excluded.`
        : emptyApprovalNotice(awaitingUserApproval),
    explanation:
      selections.length > 0
        ? `Prioritizes approved VERY STRONG, STRONG, and justified positive-EV MODERATE opportunities across multiple sports based on live SportyBet odds checks.`
        : emptyApprovalNotice(awaitingUserApproval),
    closestAlternative: false,
    selections,
    bookingCode: null,
    shareUrl: null,
    bookingCodeStatus: selections.length > 0 ? 'PENDING' : 'UNAVAILABLE',
    bookingCodeVerifiedAt: null,
    bookingCodeError: null,
    settlementStatus: 'PENDING',
    settledAt: null,
    lastVerifiedAt: nowIso,
    createdAt: nowIso,
  };
}

function buildTwoOddsSlip(
  dateKey: string,
  qualified: MatchedCandidate[],
  version: number,
  nowIso: string,
  awaitingUserApproval: boolean
): SportyBetSlip {
  const chosen = sortCandidatesByPriority(qualified)
    .filter((candidate, index, all) =>
      all.findIndex((other) => other.prediction.fixtureKey === candidate.prediction.fixtureKey) === index
    )
    .slice(0, 2);

  const selections = chosen.map((candidate) => toSlipSelection(candidate));
  const combinedOdds = calcCombinedOdds(selections);
  const prob = calculateAccumulatorProbability(
    chosen.map((candidate) => ({
      estimatedProbability: candidate.prediction.estimatedProbability,
      fixtureKey: candidate.prediction.fixtureKey,
      competition: candidate.prediction.competition,
      sport: candidate.prediction.sport,
    }))
  );
  const tierSummary = summarizeTierComposition(selections);

  return {
    id: makeSlipId(dateKey, 'TWO_ODDS', version),
    dateKey,
    displayDate: formatLagosDisplayDate(dateKey),
    category: 'TWO_ODDS',
    categoryLabel: SPORTYBET_CATEGORY_META.TWO_ODDS.label,
    version,
    isActive: true,
    status: selections.length > 0 ? 'READY' : 'INSUFFICIENT_PICKS',
    targetRangeLabel: SPORTYBET_CATEGORY_META.TWO_ODDS.targetRangeLabel,
    combinedOdds,
    estimatedProbability: prob.probability,
    isCorrelated: prob.isCorrelated,
    correlationNotes: prob.correlationNotes,
    riskLevel: selections.length === 2 ? 'MODERATE' : 'LOW',
    riskSummary:
      selections.length > 0
        ? `${selections.length} highest-ranked user-approved pick(s) (${tierSummary}). No extra legs are added to reach a target price.`
        : emptyApprovalNotice(awaitingUserApproval),
    explanation:
      selections.length > 0
        ? `Selected ${tierSummary} from user-approved, live-price-verified opportunities. Combined odds are shown for information only; they do not influence selection.`
        : emptyApprovalNotice(awaitingUserApproval),
    closestAlternative: false,
    selections,
    bookingCode: null,
    shareUrl: null,
    bookingCodeStatus: selections.length > 0 ? 'PENDING' : 'UNAVAILABLE',
    bookingCodeVerifiedAt: null,
    bookingCodeError: null,
    settlementStatus: 'PENDING',
    settledAt: null,
    lastVerifiedAt: nowIso,
    createdAt: nowIso,
  };
}

function buildTargetRangeSlip(params: {
  dateKey: string;
  category: 'THREE_TO_SEVEN_ODDS' | 'TEN_ODDS';
  maxLegs: number;
  qualified: MatchedCandidate[];
  version: number;
  nowIso: string;
  awaitingUserApproval: boolean;
}): SportyBetSlip {
  const { dateKey, category, maxLegs, qualified, version, nowIso, awaitingUserApproval } = params;
  const pool = sortCandidatesByPriority(qualified);

  const chosen: MatchedCandidate[] = [];
  const usedFixtures = new Set<string>();
  const usedCompetitions = new Map<string, number>();
  for (const candidate of pool) {
    if (chosen.length >= maxLegs) break;
    if (usedFixtures.has(candidate.prediction.fixtureKey)) continue;
    chosen.push(candidate);
    usedFixtures.add(candidate.prediction.fixtureKey);
    usedCompetitions.set(
      candidate.prediction.competition,
      (usedCompetitions.get(candidate.prediction.competition) ?? 0) + 1
    );
  }

  const selections = chosen.map((candidate) => toSlipSelection(candidate));
  const combinedOdds = calcCombinedOdds(selections);
  const prob = calculateAccumulatorProbability(
    chosen.map((candidate) => ({
      estimatedProbability: candidate.prediction.estimatedProbability,
      fixtureKey: candidate.prediction.fixtureKey,
      competition: candidate.prediction.competition,
      sport: candidate.prediction.sport,
    }))
  );
  const meta = SPORTYBET_CATEGORY_META[category];
  const hasSelections = selections.length > 0;
  const tierSummary = summarizeTierComposition(selections);
  const isExtended = category === 'TEN_ODDS';

  return {
    id: makeSlipId(dateKey, category, version),
    dateKey,
    displayDate: formatLagosDisplayDate(dateKey),
    category,
    categoryLabel: meta.label,
    version,
    isActive: true,
    status: hasSelections ? 'READY' : 'INSUFFICIENT_PICKS',
    targetRangeLabel: meta.targetRangeLabel,
    combinedOdds,
    estimatedProbability: prob.probability,
    isCorrelated: prob.isCorrelated,
    correlationNotes: prob.correlationNotes,
    riskLevel: isExtended || selections.length >= 5 ? 'HIGH' : 'MODERATE',
    riskSummary: hasSelections
      ? `${selections.length} independently qualified user-approved picks (${tierSummary}). Combined odds are displayed for information only; no weak legs are added to reach a price.`
      : emptyApprovalNotice(awaitingUserApproval),
    explanation: hasSelections
      ? `Ranked by analytical quality and live SportyBet verification across ${usedCompetitions.size} competition(s). Estimated joint probability: ${(prob.probability * 100).toFixed(1)}%.`
      : emptyApprovalNotice(awaitingUserApproval),
    closestAlternative: false,
    selections,
    bookingCode: null,
    shareUrl: null,
    bookingCodeStatus: hasSelections ? 'PENDING' : 'UNAVAILABLE',
    bookingCodeVerifiedAt: null,
    bookingCodeError: null,
    settlementStatus: 'PENDING',
    settledAt: null,
    lastVerifiedAt: nowIso,
    createdAt: nowIso,
  };
}

function buildMaximumOddsSlip(
  dateKey: string,
  qualified: MatchedCandidate[],
  maxSelectionsCap: number,
  version: number,
  nowIso: string,
  awaitingUserApproval: boolean
): SportyBetSlip {
  const cap = Math.max(3, Math.min(25, maxSelectionsCap));
  const pool = sortCandidatesByPriority(qualified);

  const chosen: MatchedCandidate[] = [];
  const usedFixtures = new Set<string>();
  for (const cand of pool) {
    if (chosen.length >= cap) break;
    if (usedFixtures.has(cand.prediction.fixtureKey)) continue;
    chosen.push(cand);
    usedFixtures.add(cand.prediction.fixtureKey);
  }

  const selections = chosen.map((c) => toSlipSelection(c));
  const combinedOdds = calcCombinedOdds(selections);
  const prob = calculateAccumulatorProbability(
    chosen.map((c) => ({
      estimatedProbability: c.prediction.estimatedProbability,
      fixtureKey: c.prediction.fixtureKey,
      competition: c.prediction.competition,
      sport: c.prediction.sport,
    }))
  );
  const tierSummary = summarizeTierComposition(selections);

  return {
    id: makeSlipId(dateKey, 'MAXIMUM_ODDS', version),
    dateKey,
    displayDate: formatLagosDisplayDate(dateKey),
    category: 'MAXIMUM_ODDS',
    categoryLabel: SPORTYBET_CATEGORY_META.MAXIMUM_ODDS.label,
    version,
    isActive: true,
    status: selections.length >= 2 ? 'READY' : selections.length === 1 ? 'PARTIAL' : 'INSUFFICIENT_PICKS',
    targetRangeLabel: `Up to ${cap} approved VERY STRONG / STRONG / justified MODERATE picks · High Variance`,
    combinedOdds,
    estimatedProbability: prob.probability,
    isCorrelated: prob.isCorrelated,
    correlationNotes: prob.correlationNotes,
    riskLevel: 'HIGH',
    riskSummary:
      selections.length > 0
        ? `HIGH VARIANCE accumulator (${selections.length} legs: ${tierSummary}, cap ${cap}). Joint win probability is ${(
            prob.probability * 100
          ).toFixed(2)}%—high combined odds reflect compounding failure risk across legs.`
        : emptyApprovalNotice(awaitingUserApproval),
    explanation:
      selections.length > 0
        ? `Included ${selections.length} distinct verified & user-approved fixtures (${tierSummary}) up to the ${cap}-selection cap. Weak picks were never forced.`
        : emptyApprovalNotice(awaitingUserApproval),
    closestAlternative: false,
    selections,
    bookingCode: null,
    shareUrl: null,
    bookingCodeStatus: selections.length > 0 ? 'PENDING' : 'UNAVAILABLE',
    bookingCodeVerifiedAt: null,
    bookingCodeError: null,
    settlementStatus: 'PENDING',
    settledAt: null,
    lastVerifiedAt: nowIso,
    createdAt: nowIso,
  };
}

export function buildAllFiveSlips(params: {
  dateKey: string;
  matchedCandidates: MatchedCandidate[];
  maxSelectionsCap: number;
  nextVersions?: Partial<Record<SlipCategory, number>>;
  onlyCategory?: SlipCategory;
  approvedPredictionIds?: Set<string>;
  now?: Date;
}): SportyBetSlip[] {
  const {
    dateKey,
    matchedCandidates,
    maxSelectionsCap,
    nextVersions = {},
    onlyCategory,
    approvedPredictionIds,
    now = new Date(),
  } = params;
  const nowIso = now.toISOString();

  const liveQualified = matchedCandidates.filter(
    (m) =>
      validateSportyBetSlipSelection({
        prediction: m.prediction,
        liveOdds: m.sportybetOdds,
        availabilityStatus: m.availabilityStatus,
        requireLiveOdds: true,
        requireUserApproval: false,
        requireFutureKickoff: true,
        now,
      }).ok
  );

  // Fail closed: explicit user approval is ALWAYS mandatory to enter any SportyBet slip.
  const qualified = liveQualified.filter(
    (m) =>
      validateSportyBetSlipSelection({
        prediction: m.prediction,
        liveOdds: m.sportybetOdds,
        availabilityStatus: m.availabilityStatus,
        approvalStatus: approvedPredictionIds?.has(m.prediction.id) ? 'APPROVED' : 'PENDING',
        requireLiveOdds: true,
        requireUserApproval: true,
        requireFutureKickoff: true,
        now,
      }).ok
  );

  const awaitingUserApproval = liveQualified.length > 0 && qualified.length === 0;

  const built: SportyBetSlip[] = [];
  const want = (cat: SlipCategory) => !onlyCategory || onlyCategory === cat;

  if (want('BEST_SELECTIONS')) {
    built.push(
      buildBestSelectionsSlip(dateKey, qualified, nextVersions.BEST_SELECTIONS ?? 1, nowIso, awaitingUserApproval)
    );
  }
  if (want('TWO_ODDS')) {
    built.push(
      buildTwoOddsSlip(dateKey, qualified, nextVersions.TWO_ODDS ?? 1, nowIso, awaitingUserApproval)
    );
  }
  if (want('THREE_TO_SEVEN_ODDS')) {
    built.push(
      buildTargetRangeSlip({
        dateKey,
        category: 'THREE_TO_SEVEN_ODDS',
        maxLegs: 7,
        qualified,
        version: nextVersions.THREE_TO_SEVEN_ODDS ?? 1,
        nowIso,
        awaitingUserApproval,
      })
    );
  }
  if (want('TEN_ODDS')) {
    built.push(
      buildTargetRangeSlip({
        dateKey,
        category: 'TEN_ODDS',
        maxLegs: 14,
        qualified,
        version: nextVersions.TEN_ODDS ?? 1,
        nowIso,
        awaitingUserApproval,
      })
    );
  }
  if (want('MAXIMUM_ODDS')) {
    built.push(
      buildMaximumOddsSlip(
        dateKey,
        qualified,
        maxSelectionsCap,
        nextVersions.MAXIMUM_ODDS ?? 1,
        nowIso,
        awaitingUserApproval
      )
    );
  }

  return built;
}

export function revalidateSlipAtLiveOdds(
  slip: SportyBetSlip,
  liveChecksByPredId: Map<
    string,
    {
      prediction: AnalyzedPrediction;
      mapped: ReturnType<typeof mapPredictionToSportyBetMarket>;
    }
  >,
  options?: {
    approvals?: Map<string, SportyBetSelectionApproval>;
    approvedPredictionIds?: Set<string>;
    now?: Date;
  }
): {
  updatedSelections: SportyBetSlipSelection[];
  rejectedPredictionIds: string[];
  combinedOdds: number;
  changed: boolean;
  allValid: boolean;
  issues: string[];
} {
  let changed = false;
  let allValid = true;
  const issues: string[] = [];
  const updatedSelections: SportyBetSlipSelection[] = [];
  const rejectedPredictionIds: string[] = [];
  const now = options?.now ?? new Date();

  const resolveApprovalStatus = (predictionId: string): SportyBetApprovalStatus | null => {
    if (options?.approvals) {
      return options.approvals.get(predictionId)?.approvalStatus ?? 'PENDING';
    }
    if (options?.approvedPredictionIds) {
      return options.approvedPredictionIds.has(predictionId) ? 'APPROVED' : 'PENDING';
    }
    return null;
  };

  for (const sel of slip.selections) {
    const check = liveChecksByPredId.get(sel.predictionId);
    if (!check) {
      allValid = false;
      changed = true;
      rejectedPredictionIds.push(sel.predictionId);
      issues.push(`${sel.fixture}: Live SportyBet verification is missing; selection rejected.`);
      continue;
    }

    const { prediction, mapped } = check;
    const approvalStatus = resolveApprovalStatus(sel.predictionId);
    const validation = validateSportyBetSlipSelection({
      prediction,
      liveOdds: mapped.odds,
      availabilityStatus: mapped.status,
      approvalStatus,
      requireLiveOdds: true,
      requireUserApproval: true,
      requireFutureKickoff: true,
      now,
    });

    if (!validation.ok || !mapped.odds || !mapped.marketId || !mapped.outcomeId) {
      allValid = false;
      changed = true;
      rejectedPredictionIds.push(sel.predictionId);
      const reasonDetail =
        mapped.status !== 'VERIFIED' && mapped.status !== 'ODDS_CHANGED'
          ? mapped.notes
          : validation.reason;
      issues.push(`${sel.fixture}: ${reasonDetail}`);
      continue;
    }

    const mappedSpecifier = mapped.specifier ?? '';
    const existingSpecifier = sel.sportybetSpecifier ?? '';
    if (
      (sel.sportybetMarketId && mapped.marketId !== sel.sportybetMarketId) ||
      (sel.sportybetOutcomeId && mapped.outcomeId !== sel.sportybetOutcomeId) ||
      (sel.sportybetMarketId && mappedSpecifier !== existingSpecifier)
    ) {
      allValid = false;
      changed = true;
      rejectedPredictionIds.push(sel.predictionId);
      issues.push(
        `${sel.fixture}: SportyBet market/outcome identity changed (${sel.sportybetMarketId}:${existingSpecifier}:${sel.sportybetOutcomeId} -> ${mapped.marketId}:${mappedSpecifier}:${mapped.outcomeId}); selection rejected.`
      );
      continue;
    }

    const tierChanged = normalizeConfidenceTier(sel.confidence) !== validation.tier;
    if (mapped.odds !== sel.sportybetOdds || tierChanged) {
      changed = true;
      const delta =
        sel.sourceOdds && sel.sourceOdds > 1
          ? Number((((mapped.odds - sel.sourceOdds) / sel.sourceOdds) * 100).toFixed(1))
          : null;
      updatedSelections.push({
        ...sel,
        confidence: validation.tier,
        sportybetOdds: mapped.odds,
        oddsDeltaPercent: delta,
      });
    } else {
      updatedSelections.push(sel);
    }
  }

  const combinedOdds = calcCombinedOdds(updatedSelections);
  return {
    updatedSelections,
    rejectedPredictionIds,
    combinedOdds,
    changed,
    allValid,
    issues,
  };
}

export function normalizeCodeOutcomeStatus(
  status: PredictionStatus | string | null | undefined
): 'WON' | 'LOST' | 'PENDING' {
  if (status === 'WON') return 'WON';
  if (status === 'LOST') return 'LOST';
  return 'PENDING';
}

export function settleSlipFromPredictions(
  slip: SportyBetSlip,
  predictionMap: Map<string, AnalyzedPrediction>
): {
  updatedSelections: SportyBetSlipSelection[];
  settlementStatus: 'WON' | 'LOST' | 'PENDING';
  effectiveSettledOdds: number | null;
  settledLegCount: number;
  pendingLegCount: number;
} {
  const updatedSelections = slip.selections.map((sel) => {
    const latest = predictionMap.get(sel.predictionId);
    if (!latest) return sel;
    return {
      ...sel,
      legStatus: latest.status,
      actualScore: latest.actualScore,
    };
  });

  if (updatedSelections.length === 0) {
    return {
      updatedSelections,
      settlementStatus: 'PENDING',
      effectiveSettledOdds: null,
      settledLegCount: 0,
      pendingLegCount: 0,
    };
  }

  const isVoidLike = (st: PredictionStatus) =>
    st === 'VOID' || st === 'POSTPONED' || st === 'ABANDONED';
  const isUnresolved = (st: PredictionStatus) =>
    st === 'PENDING' || st === 'RESULT UNCONFIRMED';

  const settledLegCount = updatedSelections.filter((s) => !isUnresolved(s.legStatus)).length;
  const pendingLegCount = updatedSelections.length - settledLegCount;

  // If ANY selection loses, the entire accumulator/code is LOST immediately (even if other legs remain pending or won)
  if (updatedSelections.some((s) => s.legStatus === 'LOST')) {
    return {
      updatedSelections,
      settlementStatus: 'LOST',
      effectiveSettledOdds: 0,
      settledLegCount,
      pendingLegCount,
    };
  }

  // If any leg is still unresolved (PENDING / RESULT UNCONFIRMED), the code remains strictly PENDING
  if (pendingLegCount > 0) {
    return {
      updatedSelections,
      settlementStatus: 'PENDING',
      effectiveSettledOdds: null,
      settledLegCount,
      pendingLegCount,
    };
  }

  const nonVoid = updatedSelections.filter((s) => !isVoidLike(s.legStatus));
  if (nonVoid.length === 0) {
    // Only WON, LOST, or PENDING may be assigned to codes; all-voided legs stay PENDING (no false WON/LOST)
    return {
      updatedSelections,
      settlementStatus: 'PENDING',
      effectiveSettledOdds: 1.0,
      settledLegCount,
      pendingLegCount: 0,
    };
  }

  if (nonVoid.every((s) => s.legStatus === 'WON')) {
    const effectiveOdds = Number(
      nonVoid.reduce((acc, s) => acc * s.sportybetOdds, 1).toFixed(2)
    );
    return {
      updatedSelections,
      settlementStatus: 'WON',
      effectiveSettledOdds: effectiveOdds,
      settledLegCount,
      pendingLegCount: 0,
    };
  }

  return {
    updatedSelections,
    settlementStatus: 'PENDING',
    effectiveSettledOdds: null,
    settledLegCount,
    pendingLegCount,
  };
}
