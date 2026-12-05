import crypto from 'node:crypto';
import type {
  AnalyzedPrediction,
  PredictionStatus,
  SlipCategory,
  SportyBetAvailabilityStatus,
  SportyBetSlip,
  SportyBetSlipSelection,
} from '../../src/types/prediction';
import {
  formatLagosDisplayDate,
  getLagosDateKey,
  getLagosTimeMinutes,
  isFixtureAlreadyStarted,
  normalizeConfidenceTier,
  normalizeTeamName,
  parseTimeToMinutes,
} from '../logic/marketMath';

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
    label: '2 Odds',
    targetRangeLabel: '1.80 – 2.20 Combined Odds',
  },
  THREE_TO_SEVEN_ODDS: {
    label: '3–7 Odds',
    targetRangeLabel: '3.00 – 7.00 Balanced Accumulator',
  },
  TEN_ODDS: {
    label: '10 Odds',
    targetRangeLabel: 'Approx. 10.00 Target Odds',
  },
  MAXIMUM_ODDS: {
    label: 'Maximum Odds',
    targetRangeLabel: 'Highest Qualified Multi-Pick Odds (High Risk)',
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

const TEAM_ALIAS_CANONICAL: Array<[RegExp, string]> = [
  [/\bman(?:chester)?\s+utd\b|\bman\s+united\b/g, 'manchester united'],
  [/\bman(?:chester)?\s+city\b/g, 'manchester city'],
  [/\btottenham(?:\s+hotspur)?\b|\bspurs\b/g, 'tottenham hotspur'],
  [/\bwolves\b|\bwolverhampton(?:\s+wanderers)?\b/g, 'wolverhampton wanderers'],
  [/\bnott(?:ingham|\'?s)?\s+forest\b/g, 'nottingham forest'],
  [/\bbrighton(?:\s+(?:and|&)\s+hove)?(?:\s+albion)?\b/g, 'brighton hove albion'],
  [/\bwest\s+ham(?:\s+united)?\b/g, 'west ham united'],
  [/\bnewcastle(?:\s+united)?\b/g, 'newcastle united'],
  [/\binter(?:\s+milan|\s+milano)?\b|\binternazionale\b/g, 'internazionale'],
  [/\bac\s+milan\b|\bmilan\b/g, 'milan'],
  [/\bpsg\b|\bparis\s+sg\b|\bparis\s+st\s+germain\b|\bparis\s+saint\s+germain\b/g, 'paris saint germain'],
  [/\bbayern(?:\s+munich|\s+munchen)?\b/g, 'bayern munchen'],
  [/\bborussia\s+m(?:\'?|\s*)gladbach\b|\bmonchengladbach\b/g, 'borussia monchengladbach'],
  [/\bbayer(?:\s+04)?\s+leverkusen\b/g, 'bayer leverkusen'],
  [/\batletico(?:\s+de)?\s+madrid\b/g, 'atletico madrid'],
  [/\bathletic\s+(?:club|bilbao)\b/g, 'athletic bilbao'],
  [/\bfenerbahce\b/g, 'fenerbahce'],
  [/\bgalatasaray\b/g, 'galatasaray'],
  [/\bolympiakos\b/g, 'olympiacos'],
  [/\bdynamo\b/g, 'dinamo'],
  [/\bsaint\b/g, 'st'],
  [/\butd\b/g, 'united'],
  [/\bath\b/g, 'athletic'],
];

function applyTeamAliases(name: string): string {
  let base = normalizeTeamName(name);
  for (const [pattern, replacement] of TEAM_ALIAS_CANONICAL) {
    base = base.replace(pattern, replacement);
  }
  return base.replace(/\s+/g, ' ').trim();
}

function teamTokens(name: string): string[] {
  return applyTeamAliases(name)
    .split(' ')
    .filter((t) => t.length >= 2);
}

export function teamSimilarity(a: string, b: string): number {
  const na = applyTeamAliases(a);
  const nb = applyTeamAliases(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) {
    const minLen = Math.min(na.length, nb.length);
    const maxLen = Math.max(na.length, nb.length);
    if (minLen >= 4) return Math.min(0.96, 0.74 + (minLen / maxLen) * 0.22);
  }
  const ta = teamTokens(a);
  const tb = teamTokens(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const setB = new Set(tb);
  let overlap = 0;
  for (const t of ta) {
    if (setB.has(t)) overlap++;
  }
  if (overlap === 0) return 0;
  return (2 * overlap) / (ta.length + tb.length);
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
} {
  let bestEvent: SportyBetRawEvent | null = null;
  let bestScore = 0;
  let bestDetails = 'No candidate event within same date & team-name similarity window.';

  const predDate = prediction.dateKey;
  const predMin = parseTimeToMinutes(prediction.startTime);
  const compTokens = normalizeTeamName(prediction.competition)
    .split(' ')
    .filter((t) => t.length >= 3);

  for (const ev of events) {
    if (ev.banned) continue;
    const evDate = getLagosDateKey(new Date(ev.estimateStartTime));
    if (evDate !== predDate) continue;

    // Require direct home->home and away->away similarity (prevent swapped fixtures)
    const homeSim = teamSimilarity(prediction.homeTeam, ev.homeTeamName);
    const awaySim = teamSimilarity(prediction.awayTeam, ev.awayTeamName);
    if (homeSim < 0.60 || awaySim < 0.60) continue;

    // Kickoff check within 180 minutes if both have valid times
    const evTimeStr = formatStartTimeLagos(ev.estimateStartTime);
    const evMin = parseTimeToMinutes(evTimeStr);
    let timeBonus = 0;
    let timeDiffNote = 'time TBA';
    if (predMin !== null && evMin !== null) {
      const diff = Math.abs(predMin - evMin);
      if (diff > 180) continue;
      timeDiffNote = `${diff}m kickoff delta`;
      if (diff <= 30) timeBonus = 0.08;
      else if (diff <= 90) timeBonus = 0.03;
    }

    const evCompName = normalizeTeamName(
      `${ev.sport?.category?.name ?? ''} ${ev.sport?.category?.tournament?.name ?? ''}`
    );
    const compMatch =
      compTokens.length > 0 && compTokens.some((tok) => evCompName.includes(tok));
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

  const confidence = Math.round(bestScore * 100);
  if (!bestEvent || bestScore < 0.70) {
    return {
      event: null,
      confidence,
      details: bestEvent
        ? `Uncertain match rejected (${confidence}% < 70% threshold): ${bestEvent.homeTeamName} vs ${bestEvent.awayTeamName} (${bestDetails}).`
        : bestDetails,
    };
  }

  return {
    event: bestEvent,
    confidence,
    details: `Verified (${confidence}% confidence): ${bestDetails}.`,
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
      const isHome = selLow.includes(homeLow) || /\bhome\b|\(1\)/.test(selLow);
      const isAway = selLow.includes(awayLow) || /\baway\b|\(2\)/.test(selLow);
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
    const wantAway = selLow.includes('(2)') || (awayLow && selLow.includes(awayLow)) || selLow.includes('away');
    outcomeCheck = findActiveOutcome(targetMarket, (o) =>
      wantAway ? o.id === '5' || o.desc.toLowerCase().includes('away') : o.id === '4' || o.desc.toLowerCase().includes('home')
    );
  }
  // 4c. 1st Half 1X2 -> id 60
  else if (
    mktLow === '1st half 1x2' ||
    (mktLow === 'half time market' && /(1st half|first half)/i.test(selLow))
  ) {
    targetMarket = markets.find((m) => m.id === '60');
    const wantDraw = selLow.includes('draw') || /\b(x)\b/.test(selLow);
    const wantAway = !wantDraw && (selLow.includes('(2)') || (awayLow && selLow.includes(awayLow)) || selLow.includes('away'));
    outcomeCheck = findActiveOutcome(targetMarket, (o) => {
      const od = o.desc.toLowerCase();
      if (wantDraw) return o.id === '2' || od === 'draw';
      if (wantAway) return o.id === '3' || od.includes('away');
      return o.id === '1' || od.includes('home');
    });
  }
  // 5. Over / Under Totals -> id 18 (football/hockey/handball) or id 225 (basketball incl OT) or id 189 (tennis)
  else if (/^(over|under)\s+\d+(?:\.\d+)?\s+(goals|points)$/i.test(mktLow)) {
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
      const side = ouMatch[1].toLowerCase();
      const line = ouMatch[2];
      const isAway = selLow.includes(awayLow);
      const mid = isAway ? '20' : '19';
      targetMarket = markets.find(
        (m) => m.id === mid && (m.specifier ?? '').toLowerCase() === `total=${line}`
      );
      outcomeCheck = findActiveOutcome(targetMarket, (o) =>
        o.desc.toLowerCase().includes(`${side} ${line}`)
      );
    }
  }
  // 7. Handicap -> Asian id 16 or Basketball/Tennis spread id 223 / 187 or European id 14
  else if (mktLow === 'handicap') {
    const hMatch = prediction.ourSelection.match(/([+-]\d+(?:\.\d+)?)/);
    if (hMatch) {
      const lineVal = hMatch[1];
      const isAway = selLow.includes(awayLow) || selLow.includes('away');
      const numericLine = Number(lineVal);
      // On SportyBet Asian Handicap id 16 / 223, specifier is typically home's handicap (e.g. hcp=-1.5)
      const expectedHomeHcp = isAway ? -numericLine : numericLine;
      const specCandidates = [
        `hcp=${expectedHomeHcp}`,
        `hcp=${expectedHomeHcp > 0 ? `+${expectedHomeHcp}` : expectedHomeHcp}`,
        `hcp=${lineVal}`,
      ];
      for (const mid of ['16', '223', '187']) {
        const found = markets.find(
          (m) => m.id === mid && specCandidates.includes((m.specifier ?? '').toLowerCase())
        );
        if (found) {
          targetMarket = found;
          break;
        }
      }
      outcomeCheck = findActiveOutcome(targetMarket, (o) => {
        const od = o.desc.toLowerCase();
        return isAway ? od.includes('away') || od.includes(lineVal) : od.includes('home') || od.includes(lineVal);
      });
    }
  }
  // 8. Match Winner / Match Result (1X2) -> id 1 (1X2), or id 219 (Basketball incl OT), or id 186 (Tennis/Table Tennis Winner)
  else if (
    (mktLow === 'match winner' || mktLow === 'match result (1x2)') &&
    !/\b(win a set|set|either half|half|quarter|period|clean sheet|nil)\b/i.test(selLow)
  ) {
    const wantDraw = selLow.includes('draw (x)') || selLow === 'draw';
    const wantAway =
      !wantDraw && (selLow.includes('(2)') || (awayLow && selLow.includes(awayLow)) || selLow.includes('away'));
    const wantHome = !wantDraw && !wantAway;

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
    } else if (prediction.sport === 'Tennis' || prediction.sport === 'Table Tennis') {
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
  const oddsChanged =
    prediction.odds && prediction.odds > 1
      ? Math.abs(sbOdds - prediction.odds) / prediction.odds >= 0.04
      : false;

  return {
    status: oddsChanged ? 'ODDS_CHANGED' : 'VERIFIED',
    marketId: targetMarket.id,
    specifier: targetMarket.specifier ?? '',
    outcomeId: outcomeCheck.outcome.id,
    marketDesc: targetMarket.desc,
    outcomeDesc: outcomeCheck.outcome.desc,
    odds: sbOdds,
    notes: oddsChanged
      ? `Verified on SportyBet Nigeria (${targetMarket.desc} · ${outcomeCheck.outcome.desc} @ ${sbOdds.toFixed(2)}, source was ${prediction.odds?.toFixed(2)}).`
      : `Verified live on SportyBet Nigeria (${targetMarket.desc} · ${outcomeCheck.outcome.desc} @ ${sbOdds.toFixed(2)}).`,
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

function toSlipSelection(m: MatchedCandidate, reasonOverride?: string): SportyBetSlipSelection {
  const p = m.prediction;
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
    confidence: p.confidence,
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

export function isSportyBetEligible(pred: AnalyzedPrediction): boolean {
  if (pred.decision !== 'PUBLISHED') return false;
  const tier = normalizeConfidenceTier(pred.confidence);
  return tier === 'VERY STRONG' || tier === 'STRONG' || tier === 'MODERATE';
}

function isJustifiedModerate(m: MatchedCandidate): boolean {
  const p = m.prediction;
  const sbEv = p.estimatedProbability * m.sportybetOdds - 1;
  if (sbEv < -0.05) return false;
  return p.estimatedProbability >= 0.56 || (p.estimatedProbability >= 0.5 && sbEv >= 0.02);
}

function scoreMatchedCandidate(m: MatchedCandidate): number {
  const p = m.prediction;
  const tier = normalizeConfidenceTier(p.confidence);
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
  const oddsDriftBonus =
    m.oddsDeltaPercent !== null ? Math.max(-0.08, Math.min(0.08, m.oddsDeltaPercent / 100)) : 0;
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
    oddsDriftBonus +
    reliabilityBonus
  );
}

function summarizeTierComposition(legs: SportyBetSlipSelection[]): string {
  let vs = 0;
  let st = 0;
  let mod = 0;
  for (const l of legs) {
    const t = normalizeConfidenceTier(l.confidence);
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

function buildBestSelectionsSlip(
  dateKey: string,
  qualified: MatchedCandidate[],
  version: number,
  nowIso: string
): SportyBetSlip {
  const highTier = qualified
    .filter((m) => {
      const t = normalizeConfidenceTier(m.prediction.confidence);
      return (t === 'VERY STRONG' || t === 'STRONG') && m.sportybetOdds >= 1.05;
    })
    .sort((a, b) => scoreMatchedCandidate(b) - scoreMatchedCandidate(a));

  const justifiedMod = qualified
    .filter(
      (m) =>
        normalizeConfidenceTier(m.prediction.confidence) === 'MODERATE' &&
        isJustifiedModerate(m) &&
        m.sportybetOdds >= 1.05
    )
    .sort((a, b) => scoreMatchedCandidate(b) - scoreMatchedCandidate(a));

  const chosen: MatchedCandidate[] = [];
  const usedFixtures = new Set<string>();
  const sportCounts = new Map<string, number>();

  // Pass 1: best pick from each sport among VERY STRONG / STRONG
  for (const sp of Array.from(new Set(highTier.map((e) => e.prediction.sport)))) {
    if (chosen.length >= 6) break;
    const topForSport = highTier.find(
      (e) => e.prediction.sport === sp && !usedFixtures.has(e.prediction.fixtureKey)
    );
    if (topForSport) {
      chosen.push(topForSport);
      usedFixtures.add(topForSport.prediction.fixtureKey);
      sportCounts.set(sp, 1);
    }
  }

  // Pass 2: fill up to 6 from remaining VERY STRONG / STRONG
  for (const cand of highTier) {
    if (chosen.length >= 6) break;
    if (usedFixtures.has(cand.prediction.fixtureKey)) continue;
    chosen.push(cand);
    usedFixtures.add(cand.prediction.fixtureKey);
    sportCounts.set(cand.prediction.sport, (sportCounts.get(cand.prediction.sport) ?? 0) + 1);
  }

  // Pass 3: only if fewer than 6 high-tier picks, add justified MODERATE picks (starting with uncovered sports)
  if (chosen.length < 6 && justifiedMod.length > 0) {
    for (const sp of Array.from(new Set(justifiedMod.map((e) => e.prediction.sport)))) {
      if (chosen.length >= 6) break;
      if (sportCounts.has(sp)) continue;
      const pick = justifiedMod.find(
        (e) => e.prediction.sport === sp && !usedFixtures.has(e.prediction.fixtureKey)
      );
      if (pick) {
        chosen.push(pick);
        usedFixtures.add(pick.prediction.fixtureKey);
        sportCounts.set(sp, 1);
      }
    }
    for (const cand of justifiedMod) {
      if (chosen.length >= 6) break;
      if (usedFixtures.has(cand.prediction.fixtureKey)) continue;
      chosen.push(cand);
      usedFixtures.add(cand.prediction.fixtureKey);
      sportCounts.set(cand.prediction.sport, (sportCounts.get(cand.prediction.sport) ?? 0) + 1);
    }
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
  const hasModerate = selections.some((s) => normalizeConfidenceTier(s.confidence) === 'MODERATE');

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
    riskLevel: selections.length >= 5 || hasModerate ? 'MODERATE' : 'LOW',
    riskSummary:
      selections.length > 0
        ? `Ranked ${selections.length} SportyBet-verified opportunities (${tierSummary}) across ${sportCounts.size} sport(s); HIGH RISK and REJECTED excluded.`
        : 'No verified SportyBet selections qualified under VERY STRONG, STRONG, or MODERATE evidence tiers.',
    explanation:
      selections.length > 0
        ? `Prioritizes VERY STRONG and STRONG verified SportyBet opportunities across multiple sports, supplemented only by justified MODERATE picks where needed.`
        : 'Unable to populate Best Selections because zero SportyBet-verified fixtures met VERY STRONG, STRONG, or MODERATE eligibility.',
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

function searchTwoOddsCombo(pool: MatchedCandidate[]): {
  bestCombo: MatchedCandidate[];
  closestCombo: MatchedCandidate[];
} {
  let bestCombo: MatchedCandidate[] = [];
  let bestObj = -Infinity;
  let closestCombo: MatchedCandidate[] = [];
  let closestDist = Infinity;

  const trackClosest = (combo: MatchedCandidate[], prod: number) => {
    const modPenalty =
      combo.filter((c) => normalizeConfidenceTier(c.prediction.confidence) === 'MODERATE').length *
      0.18;
    const dist = Math.abs(prod - 2.0) + modPenalty;
    if (dist < closestDist && prod >= 1.35 && prod <= 2.75) {
      closestDist = dist;
      closestCombo = combo;
    }
  };

  // 1-leg candidate in [1.80, 2.20]
  for (const a of pool) {
    trackClosest([a], a.sportybetOdds);
    if (a.sportybetOdds >= 1.8 && a.sportybetOdds <= 2.2) {
      const modPen = normalizeConfidenceTier(a.prediction.confidence) === 'MODERATE' ? 0.55 : 0;
      const obj = a.prediction.estimatedProbability * 10 - Math.abs(a.sportybetOdds - 2.0) - modPen;
      if (obj > bestObj) {
        bestObj = obj;
        bestCombo = [a];
      }
    }
  }

  // 2-leg combinations
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      const a = pool[i];
      const b = pool[j];
      if (a.prediction.fixtureKey === b.prediction.fixtureKey) continue;
      const prod = a.sportybetOdds * b.sportybetOdds;
      trackClosest([a, b], prod);
      if (prod >= 1.8 && prod <= 2.2) {
        const jointProb = a.prediction.estimatedProbability * b.prediction.estimatedProbability;
        const divBonus = a.prediction.competition !== b.prediction.competition ? 0.25 : 0;
        const modCount = [a, b].filter(
          (c) => normalizeConfidenceTier(c.prediction.confidence) === 'MODERATE'
        ).length;
        const obj = jointProb * 10 + divBonus - Math.abs(prod - 2.0) * 0.4 - modCount * 0.55;
        if (obj > bestObj) {
          bestObj = obj;
          bestCombo = [a, b];
        }
      }
    }
  }

  // 3-leg combinations
  for (let i = 0; i < Math.min(18, pool.length); i++) {
    for (let j = i + 1; j < Math.min(18, pool.length); j++) {
      if (pool[i].prediction.fixtureKey === pool[j].prediction.fixtureKey) continue;
      const twoProd = pool[i].sportybetOdds * pool[j].sportybetOdds;
      if (twoProd > 1.95) continue;
      for (let k = j + 1; k < Math.min(18, pool.length); k++) {
        if (
          pool[k].prediction.fixtureKey === pool[i].prediction.fixtureKey ||
          pool[k].prediction.fixtureKey === pool[j].prediction.fixtureKey
        ) {
          continue;
        }
        const prod = twoProd * pool[k].sportybetOdds;
        const trio = [pool[i], pool[j], pool[k]];
        trackClosest(trio, prod);
        if (prod >= 1.8 && prod <= 2.2) {
          const jointProb = trio.reduce((acc, c) => acc * c.prediction.estimatedProbability, 1);
          const modCount = trio.filter(
            (c) => normalizeConfidenceTier(c.prediction.confidence) === 'MODERATE'
          ).length;
          const obj = jointProb * 10 - Math.abs(prod - 2.0) * 0.4 - 0.15 - modCount * 0.55;
          if (obj > bestObj) {
            bestObj = obj;
            bestCombo = trio;
          }
        }
      }
    }
  }

  // 4-5 leg greedy search if low-odds high-conviction legs need extra pairing
  if (bestCombo.length === 0 && pool.length >= 4) {
    for (let start = 0; start < Math.min(6, pool.length); start++) {
      const current: MatchedCandidate[] = [pool[start]];
      const used = new Set<string>([pool[start].prediction.fixtureKey]);
      let prod = pool[start].sportybetOdds;
      for (const cand of pool) {
        if (current.length >= 5 || prod >= 2.0) break;
        if (used.has(cand.prediction.fixtureKey)) continue;
        if (prod * cand.sportybetOdds > 2.2) continue;
        current.push(cand);
        used.add(cand.prediction.fixtureKey);
        prod *= cand.sportybetOdds;
      }
      trackClosest(current, prod);
      if (prod >= 1.8 && prod <= 2.2) {
        const jointProb = current.reduce((a, b) => a * b.prediction.estimatedProbability, 1);
        const modCount = current.filter(
          (c) => normalizeConfidenceTier(c.prediction.confidence) === 'MODERATE'
        ).length;
        const obj = jointProb * 10 - Math.abs(prod - 2.0) * 0.4 - 0.35 - modCount * 0.55;
        if (obj > bestObj) {
          bestObj = obj;
          bestCombo = current;
        }
      }
    }
  }

  return { bestCombo, closestCombo };
}

function buildTwoOddsSlip(
  dateKey: string,
  qualified: MatchedCandidate[],
  version: number,
  nowIso: string
): SportyBetSlip {
  const highTierPool = qualified
    .filter((m) => {
      const t = normalizeConfidenceTier(m.prediction.confidence);
      return (t === 'VERY STRONG' || t === 'STRONG') && m.sportybetOdds >= 1.05 && m.sportybetOdds <= 2.35;
    })
    .sort((a, b) => scoreMatchedCandidate(b) - scoreMatchedCandidate(a))
    .slice(0, 28);

  const combinedPool = qualified
    .filter((m) => {
      const t = normalizeConfidenceTier(m.prediction.confidence);
      if (t !== 'VERY STRONG' && t !== 'STRONG' && !(t === 'MODERATE' && isJustifiedModerate(m))) {
        return false;
      }
      return m.sportybetOdds >= 1.05 && m.sportybetOdds <= 2.35;
    })
    .sort((a, b) => scoreMatchedCandidate(b) - scoreMatchedCandidate(a))
    .slice(0, 32);

  // Try VERY STRONG / STRONG first; only consult justified MODERATE if needed to hit [1.80, 2.20]
  const highSearch = searchTwoOddsCombo(highTierPool);
  const fullSearch =
    highSearch.bestCombo.length > 0 ? highSearch : searchTwoOddsCombo(combinedPool);

  const chosen =
    highSearch.bestCombo.length > 0
      ? highSearch.bestCombo
      : fullSearch.bestCombo.length > 0
        ? fullSearch.bestCombo
        : highSearch.closestCombo.length > 0
          ? highSearch.closestCombo
          : fullSearch.closestCombo;

  const isClosestAlt = highSearch.bestCombo.length === 0 && fullSearch.bestCombo.length === 0 && chosen.length > 0;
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

  const exactHit = selections.length > 0 && combinedOdds >= 1.8 && combinedOdds <= 2.2;
  const slipStatus: SportyBetSlip['status'] = exactHit
    ? 'READY'
    : isClosestAlt
      ? 'PARTIAL'
      : 'INSUFFICIENT_PICKS';
  const tierSummary = summarizeTierComposition(selections);

  return {
    id: makeSlipId(dateKey, 'TWO_ODDS', version),
    dateKey,
    displayDate: formatLagosDisplayDate(dateKey),
    category: 'TWO_ODDS',
    categoryLabel: SPORTYBET_CATEGORY_META.TWO_ODDS.label,
    version,
    isActive: true,
    status: slipStatus,
    targetRangeLabel: SPORTYBET_CATEGORY_META.TWO_ODDS.targetRangeLabel,
    combinedOdds,
    estimatedProbability: prob.probability,
    isCorrelated: prob.isCorrelated,
    correlationNotes: prob.correlationNotes,
    riskLevel: selections.some((s) => normalizeConfidenceTier(s.confidence) === 'MODERATE')
      ? 'MODERATE'
      : 'LOW',
    riskSummary: exactHit
      ? `Ticket built from ${tierSummary} SportyBet-verified leg(s), excluding HIGH RISK and REJECTED selections. Subject to pre-match variance and single-leg elimination.`
      : isClosestAlt
        ? `Exact 1.80–2.20 target was not cleanly met; presenting closest justified alternative (${tierSummary}) at ${combinedOdds.toFixed(2)} odds without forcing weak picks.`
        : 'Insufficient VERY STRONG, STRONG, or justified MODERATE SportyBet selections today to build a responsible 2-Odds ticket.',
    explanation: exactHit
      ? `Combined ${selections.length} verified selection(s) (${tierSummary}) at live SportyBet odds for ${combinedOdds.toFixed(
          2
        )} total odds (${(prob.probability * 100).toFixed(1)}% joint model probability).`
      : isClosestAlt
        ? `Closest justified alternative (${selections.length} selection(s): ${tierSummary} @ ${combinedOdds.toFixed(
            2
          )}, ${(prob.probability * 100).toFixed(1)}% joint probability) selected instead of forcing HIGH RISK or weak picks.`
        : 'Refused to force HIGH RISK, REJECTED, conflicting, or low-quality markets just to reach 2.00 odds.',
    closestAlternative: isClosestAlt,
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
  minOdds: number;
  maxOdds: number;
  idealOdds: number;
  minLegs: number;
  maxLegs: number;
  allowModerate: boolean;
  qualified: MatchedCandidate[];
  version: number;
  nowIso: string;
}): SportyBetSlip {
  const {
    dateKey,
    category,
    minOdds,
    maxOdds,
    idealOdds,
    minLegs,
    maxLegs,
    allowModerate,
    qualified,
    version,
    nowIso,
  } = params;

  const pool = qualified
    .filter((m) => {
      if (!isSportyBetEligible(m.prediction)) return false;
      const t = normalizeConfidenceTier(m.prediction.confidence);
      if (t === 'MODERATE' && (!allowModerate || !isJustifiedModerate(m))) return false;
      return m.sportybetOdds >= 1.05 && m.sportybetOdds <= 3.8;
    })
    .sort((a, b) => scoreMatchedCandidate(b) - scoreMatchedCandidate(a))
    .slice(0, 40);

  let bestInRange: MatchedCandidate[] = [];
  let bestInRangeScore = -Infinity;
  let closestBelow: MatchedCandidate[] = [];
  let closestBelowOdds = 0;

  for (let start = 0; start < Math.min(14, pool.length); start++) {
    const current: MatchedCandidate[] = [pool[start]];
    const usedFixtures = new Set<string>([pool[start].prediction.fixtureKey]);
    const usedComps = new Map<string, number>([[pool[start].prediction.competition, 1]]);
    let prod = pool[start].sportybetOdds;

    while (current.length < maxLegs && prod < idealOdds) {
      let picked: MatchedCandidate | null = null;
      let pickedScore = -Infinity;

      for (const cand of pool) {
        if (usedFixtures.has(cand.prediction.fixtureKey)) continue;
        const nextProd = prod * cand.sportybetOdds;
        if (nextProd > maxOdds) continue;

        const compCount = usedComps.get(cand.prediction.competition) ?? 0;
        const diversityPenalty = compCount * 0.14;
        const t = normalizeConfidenceTier(cand.prediction.confidence);
        const tierPenalty = t === 'MODERATE' ? 0.24 : t === 'STRONG' ? 0.05 : 0;
        const distanceToIdeal = Math.abs(nextProd - idealOdds) / idealOdds;
        const s = scoreMatchedCandidate(cand) - tierPenalty - diversityPenalty - distanceToIdeal * 0.12;
        if (s > pickedScore) {
          pickedScore = s;
          picked = cand;
        }
      }

      if (!picked) break;
      current.push(picked);
      usedFixtures.add(picked.prediction.fixtureKey);
      usedComps.set(
        picked.prediction.competition,
        (usedComps.get(picked.prediction.competition) ?? 0) + 1
      );
      prod *= picked.sportybetOdds;
    }

    if (current.length >= minLegs && prod >= minOdds && prod <= maxOdds) {
      const prob = calculateAccumulatorProbability(
        current.map((c) => ({
          estimatedProbability: c.prediction.estimatedProbability,
          fixtureKey: c.prediction.fixtureKey,
          competition: c.prediction.competition,
          sport: c.prediction.sport,
        }))
      );
      const uniqueSports = new Set(current.map((c) => c.prediction.sport)).size;
      const uniqueComps = new Set(current.map((c) => c.prediction.competition)).size;
      const modCount = current.filter(
        (c) => normalizeConfidenceTier(c.prediction.confidence) === 'MODERATE'
      ).length;
      const comboScore =
        prob.probability * 12 +
        uniqueSports * 0.25 +
        uniqueComps * 0.12 -
        modCount * 0.3 -
        Math.abs(prod - idealOdds) * 0.08;
      if (comboScore > bestInRangeScore) {
        bestInRangeScore = comboScore;
        bestInRange = current;
      }
    } else if (
      current.length >= Math.max(2, minLegs - 1) &&
      prod >= minOdds * 0.72 &&
      prod <= maxOdds &&
      prod > closestBelowOdds
    ) {
      closestBelowOdds = prod;
      closestBelow = current;
    }
  }

  const chosen = bestInRange.length > 0 ? bestInRange : closestBelow;
  const isClosestAlt = bestInRange.length === 0 && closestBelow.length > 0;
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

  const meta = SPORTYBET_CATEGORY_META[category];
  const hasSelections = selections.length > 0;
  const status: SportyBetSlip['status'] =
    bestInRange.length > 0 ? 'READY' : isClosestAlt ? 'PARTIAL' : 'INSUFFICIENT_PICKS';
  const tierSummary = summarizeTierComposition(selections);

  return {
    id: makeSlipId(dateKey, category, version),
    dateKey,
    displayDate: formatLagosDisplayDate(dateKey),
    category,
    categoryLabel: meta.label,
    version,
    isActive: true,
    status,
    targetRangeLabel: meta.targetRangeLabel,
    combinedOdds,
    estimatedProbability: prob.probability,
    isCorrelated: prob.isCorrelated,
    correlationNotes: prob.correlationNotes,
    riskLevel: category === 'TEN_ODDS' ? 'ELEVATED' : 'MODERATE',
    riskSummary: !hasSelections
      ? `Insufficient VERY STRONG, STRONG, or justified MODERATE SportyBet selections to construct a responsible ${meta.label} accumulator.`
      : category === 'TEN_ODDS'
        ? `Multi-leg accumulator (${selections.length} legs: ${tierSummary}) carries compounding variance: joint probability is ${(
            prob.probability * 100
          ).toFixed(1)}%. HIGH RISK and REJECTED excluded.`
        : `Balanced ${selections.length}-leg accumulator (${tierSummary}) across ${
            new Set(selections.map((s) => s.competition)).size
          } competition(s). Any single losing leg settles the ticket as lost.`,
    explanation: !hasSelections
      ? `No justified combination of eligible selections reached ${minOdds.toFixed(2)}–${maxOdds.toFixed(2)}; refused to include HIGH RISK, REJECTED, or unverified picks.`
      : isClosestAlt
        ? `Exact target (${minOdds.toFixed(2)}–${maxOdds.toFixed(
            2
          )}) could not be reached cleanly; showing the closest justified alternative (${tierSummary} @ ${combinedOdds.toFixed(
            2
          )}).`
        : `Constructed ${selections.length}-leg combination (${tierSummary}) prioritizing stronger SportyBet-verified markets, balancing joint probability (${(
            prob.probability * 100
          ).toFixed(1)}%) and competition diversity.`,
    closestAlternative: isClosestAlt,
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
  nowIso: string
): SportyBetSlip {
  const cap = Math.max(3, Math.min(25, maxSelectionsCap));
  const pool = qualified
    .filter((m) => {
      if (!isSportyBetEligible(m.prediction)) return false;
      if (
        normalizeConfidenceTier(m.prediction.confidence) === 'MODERATE' &&
        !isJustifiedModerate(m)
      ) {
        return false;
      }
      return m.sportybetOdds >= 1.05;
    })
    .sort((a, b) => {
      const sa = scoreMatchedCandidate(a) + Math.min(0.16, (a.sportybetOdds - 1) * 0.07);
      const sb = scoreMatchedCandidate(b) + Math.min(0.16, (b.sportybetOdds - 1) * 0.07);
      return sb - sa;
    });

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
    targetRangeLabel: `Up to ${cap} Eligible Picks (VERY STRONG / STRONG / MODERATE) · High Variance`,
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
        : 'Insufficient VERY STRONG, STRONG, or justified MODERATE SportyBet selections to build a Maximum Odds accumulator.',
    explanation:
      selections.length > 0
        ? `Included ${selections.length} distinct verified fixtures (${tierSummary}) up to the ${cap}-selection cap, strictly excluding HIGH RISK and REJECTED picks.`
        : 'No eligible SportyBet markets available for Maximum Odds generation.',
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
}): SportyBetSlip[] {
  const { dateKey, matchedCandidates, maxSelectionsCap, nextVersions = {}, onlyCategory } = params;
  const nowIso = new Date().toISOString();
  const nowDateKey = getLagosDateKey();
  const nowMinutesLagos = getLagosTimeMinutes();

  // Strictly enforce: live-verified on SportyBet, PENDING (not settled/started), and ONLY VERY STRONG / STRONG / MODERATE (NEVER HIGH RISK or REJECTED)
  const qualified = matchedCandidates.filter(
    (m) =>
      (m.availabilityStatus === 'VERIFIED' || m.availabilityStatus === 'ODDS_CHANGED') &&
      m.sportybetOdds > 1.0 &&
      isSportyBetEligible(m.prediction) &&
      m.prediction.status === 'PENDING' &&
      !isFixtureAlreadyStarted(
        m.prediction.dateKey,
        m.prediction.startTime,
        nowDateKey,
        nowMinutesLagos,
        0
      )
  );

  const built: SportyBetSlip[] = [];
  const want = (cat: SlipCategory) => !onlyCategory || onlyCategory === cat;

  if (want('BEST_SELECTIONS')) {
    built.push(
      buildBestSelectionsSlip(dateKey, qualified, nextVersions.BEST_SELECTIONS ?? 1, nowIso)
    );
  }
  if (want('TWO_ODDS')) {
    built.push(buildTwoOddsSlip(dateKey, qualified, nextVersions.TWO_ODDS ?? 1, nowIso));
  }
  if (want('THREE_TO_SEVEN_ODDS')) {
    built.push(
      buildTargetRangeSlip({
        dateKey,
        category: 'THREE_TO_SEVEN_ODDS',
        minOdds: 3.0,
        maxOdds: 7.0,
        idealOdds: 4.8,
        minLegs: 3,
        maxLegs: 10,
        allowModerate: true,
        qualified,
        version: nextVersions.THREE_TO_SEVEN_ODDS ?? 1,
        nowIso,
      })
    );
  }
  if (want('TEN_ODDS')) {
    built.push(
      buildTargetRangeSlip({
        dateKey,
        category: 'TEN_ODDS',
        minOdds: 8.5,
        maxOdds: 12.0,
        idealOdds: 10.0,
        minLegs: 4,
        maxLegs: 14,
        allowModerate: true,
        qualified,
        version: nextVersions.TEN_ODDS ?? 1,
        nowIso,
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
        nowIso
      )
    );
  }

  return built;
}

export function settleSlipFromPredictions(
  slip: SportyBetSlip,
  predictionMap: Map<string, AnalyzedPrediction>
): {
  updatedSelections: SportyBetSlipSelection[];
  settlementStatus: PredictionStatus;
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

  // If ANY selection loses, the entire accumulator is LOST immediately (even if other legs remain pending or won)
  if (updatedSelections.some((s) => s.legStatus === 'LOST')) {
    return {
      updatedSelections,
      settlementStatus: 'LOST',
      effectiveSettledOdds: 0,
      settledLegCount,
      pendingLegCount,
    };
  }

  // If some legs are resolved (WON or VOID) and at least one leg is still PENDING / UNCONFIRMED
  if (pendingLegCount > 0) {
    if (settledLegCount > 0) {
      return {
        updatedSelections,
        settlementStatus: 'PARTIALLY SETTLED',
        effectiveSettledOdds: null,
        settledLegCount,
        pendingLegCount,
      };
    }
    const allUnconfirmed = updatedSelections.every((s) => s.legStatus === 'RESULT UNCONFIRMED');
    return {
      updatedSelections,
      settlementStatus: allUnconfirmed ? 'RESULT UNCONFIRMED' : 'PENDING',
      effectiveSettledOdds: null,
      settledLegCount,
      pendingLegCount,
    };
  }

  const nonVoid = updatedSelections.filter((s) => !isVoidLike(s.legStatus));
  if (nonVoid.length === 0) {
    const first = updatedSelections[0].legStatus;
    return {
      updatedSelections,
      settlementStatus: first === 'POSTPONED' || first === 'ABANDONED' ? first : 'VOID',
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
