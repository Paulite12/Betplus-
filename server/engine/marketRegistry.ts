import { isPeriodMarket, resolveSelectionSide } from '../logic/marketMath';
import type { PoissonMarketMatrix } from './quantModels';

export type MarketLineType =
  | 'HALF'
  | 'WHOLE'
  | 'QUARTER'
  | 'EXACT_SCORE'
  | 'THREE_WAY'
  | 'MONEYLINE'
  | 'DOUBLE_CHANCE'
  | 'COMBINATION'
  | 'NONE';

export type MarketSettlementStatus = 'CONFIRMED' | 'PENDING_STAGE_5' | 'UNSUPPORTED';

export interface MarketRegistryEntry {
  id: string;
  sport: string;
  canonicalMarketFamily: string;
  aliases: string[];
  defaultLineType: MarketLineType;
  settlementRuleId: string;
  baseSettlementConfirmed: boolean;
  sportybetMappingAvailable: boolean;
  notes: string;
}

export interface ResolvedMarketRegistryEntry extends MarketRegistryEntry {
  resolvedLineType: MarketLineType;
  settlementConfirmed: boolean;
  settlementStatus: MarketSettlementStatus;
  settlementReason: string;
}

export interface AsianOutcomeDistribution {
  line: number;
  lineCategory: 'HALF' | 'WHOLE' | 'QUARTER';
  pFullWin: number;
  pHalfWin: number;
  pPush: number;
  pHalfLoss: number;
  pFullLoss: number;
  sumCheck: number;
  expectedValue: number | null;
  payoffWeights: {
    fullWin: number;
    halfWin: number;
    push: number;
    halfLoss: number;
    fullLoss: number;
  };
}

export const MARKET_REGISTRY: MarketRegistryEntry[] = [
  // FOOTBALL
  {
    id: 'FB_1X2',
    sport: 'Football',
    canonicalMarketFamily: 'Match Result (1X2)',
    aliases: ['match result (1x2)', '1x2', 'full time result', 'match winner'],
    defaultLineType: 'THREE_WAY',
    settlementRuleId: 'SETTLE_FT_90M_1X2',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: '90-minute regular time + stoppage time result (home / draw / away).',
  },
  {
    id: 'FB_DC',
    sport: 'Football',
    canonicalMarketFamily: 'Double Chance',
    aliases: ['double chance', 'dc'],
    defaultLineType: 'DOUBLE_CHANCE',
    settlementRuleId: 'SETTLE_FT_90M_DOUBLE_CHANCE',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: '90-minute regular time Double Chance (1X / X2 / 12).',
  },
  {
    id: 'FB_DNB',
    sport: 'Football',
    canonicalMarketFamily: 'Draw No Bet',
    aliases: ['draw no bet', 'dnb'],
    defaultLineType: 'MONEYLINE',
    settlementRuleId: 'SETTLE_FT_90M_DNB_VOID_DRAW',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: '90-minute result; draw voids selection.',
  },
  {
    id: 'FB_BTTS',
    sport: 'Football',
    canonicalMarketFamily: 'Both Teams To Score',
    aliases: ['both teams to score', 'btts', 'gg/ng'],
    defaultLineType: 'HALF',
    settlementRuleId: 'SETTLE_FT_90M_BTTS',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: '90-minute Both Teams To Score (GG / NG).',
  },
  {
    id: 'FB_TOTAL_GOALS',
    sport: 'Football',
    canonicalMarketFamily: 'Total Goals O/U',
    aliases: ['over/under goals', 'total goals', 'over 0.5 goals', 'over 1.5 goals', 'under 1.5 goals', 'over 2.5 goals', 'under 2.5 goals', 'over 3.5 goals', 'under 3.5 goals'],
    defaultLineType: 'HALF',
    settlementRuleId: 'SETTLE_FT_90M_TOTAL_GOALS',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: '90-minute total goals. Half lines settle strictly win/loss; whole & quarter lines require Stage 5 5-way settlement.',
  },
  {
    id: 'FB_TEAM_TOTAL',
    sport: 'Football',
    canonicalMarketFamily: 'Team Total',
    aliases: ['team total'],
    defaultLineType: 'HALF',
    settlementRuleId: 'SETTLE_FT_90M_TEAM_TOTAL',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: '90-minute individual team goal total.',
  },
  {
    id: 'FB_HANDICAP',
    sport: 'Football',
    canonicalMarketFamily: 'Handicap',
    aliases: ['handicap', 'asian handicap'],
    defaultLineType: 'HALF',
    settlementRuleId: 'SETTLE_FT_90M_HALF_HANDICAP',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: 'Half-goal Asian handicap settles strictly win/loss; whole/quarter lines marked PENDING_STAGE_5 until Stage 5.',
  },
  {
    id: 'FB_CORRECT_SCORE',
    sport: 'Football',
    canonicalMarketFamily: 'Correct Score',
    aliases: ['correct score'],
    defaultLineType: 'EXACT_SCORE',
    settlementRuleId: 'SETTLE_FT_90M_EXACT_SCORE',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: 'Exact 90-minute scoreline from Dixon-Coles 0..9x0..9 matrix.',
  },
  {
    id: 'FB_RESULT_AND_TOTAL',
    sport: 'Football',
    canonicalMarketFamily: 'Result & Total Goals',
    aliases: ['result & total goals'],
    defaultLineType: 'COMBINATION',
    settlementRuleId: 'SETTLE_FT_90M_RESULT_AND_TOTAL',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: 'Evaluated strictly by summing joint scoreline matrix cells P(h,a); never marginal products.',
  },
  {
    id: 'FB_BTTS_AND_RESULT',
    sport: 'Football',
    canonicalMarketFamily: 'BTTS & Result',
    aliases: ['btts & result', 'result & btts'],
    defaultLineType: 'COMBINATION',
    settlementRuleId: 'PENDING_STAGE_5_BTTS_AND_RESULT',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: false,
    notes: 'Joint probability evaluated from 0..9x0..9 scoreline matrix; settlement rule pending Stage 5 verification.',
  },

  // BASKETBALL
  {
    id: 'BB_ML_OT',
    sport: 'Basketball',
    canonicalMarketFamily: 'Match Winner (incl. OT)',
    aliases: ['match winner (incl. ot)', 'match winner', 'moneyline'],
    defaultLineType: 'MONEYLINE',
    settlementRuleId: 'SETTLE_FINAL_INCL_OT_WINNER',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: 'Final basketball winner including overtime.',
  },
  {
    id: 'BB_TOTAL_POINTS',
    sport: 'Basketball',
    canonicalMarketFamily: 'Total Points O/U',
    aliases: ['over/under points', 'total points'],
    defaultLineType: 'HALF',
    settlementRuleId: 'SETTLE_FINAL_INCL_OT_TOTAL_POINTS',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: 'Half-point full-game total including overtime.',
  },
  {
    id: 'BB_HANDICAP',
    sport: 'Basketball',
    canonicalMarketFamily: 'Handicap',
    aliases: ['handicap', 'point spread'],
    defaultLineType: 'HALF',
    settlementRuleId: 'SETTLE_FINAL_INCL_OT_HALF_SPREAD',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: 'Half-point full-game spread including overtime.',
  },
  {
    id: 'BB_TEAM_TOTAL',
    sport: 'Basketball',
    canonicalMarketFamily: 'Team Total',
    aliases: ['team total'],
    defaultLineType: 'HALF',
    settlementRuleId: 'SETTLE_FINAL_INCL_OT_TEAM_TOTAL',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: 'Individual basketball team point total including overtime.',
  },

  // ICE HOCKEY
  {
    id: 'IH_1X2_REG',
    sport: 'Ice Hockey',
    canonicalMarketFamily: 'Match Result (1X2)',
    aliases: ['match result (1x2)', '60m 1x2'],
    defaultLineType: 'THREE_WAY',
    settlementRuleId: 'SETTLE_60M_REGULATION_1X2',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: 'Strict 60-minute regulation 1X2 (OT/SO excluded).',
  },
  {
    id: 'IH_ML_OT',
    sport: 'Ice Hockey',
    canonicalMarketFamily: 'Match Winner (incl. OT)',
    aliases: ['match winner (incl. ot)', 'moneyline', 'match winner'],
    defaultLineType: 'MONEYLINE',
    settlementRuleId: 'SETTLE_INCL_OT_SO_WINNER',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: 'Ice Hockey 2-way Moneyline including OT/shootout.',
  },
  {
    id: 'IH_DC',
    sport: 'Ice Hockey',
    canonicalMarketFamily: 'Double Chance',
    aliases: ['double chance'],
    defaultLineType: 'DOUBLE_CHANCE',
    settlementRuleId: 'SETTLE_60M_REGULATION_DC',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: '60-minute regulation Double Chance.',
  },
  {
    id: 'IH_DNB',
    sport: 'Ice Hockey',
    canonicalMarketFamily: 'Draw No Bet',
    aliases: ['draw no bet'],
    defaultLineType: 'MONEYLINE',
    settlementRuleId: 'SETTLE_60M_REGULATION_DNB',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: '60-minute regulation Draw No Bet.',
  },
  {
    id: 'IH_TOTAL_GOALS',
    sport: 'Ice Hockey',
    canonicalMarketFamily: 'Total Goals O/U',
    aliases: ['over/under goals', 'total goals'],
    defaultLineType: 'HALF',
    settlementRuleId: 'SETTLE_60M_REGULATION_TOTAL_GOALS',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: 'Half-goal total goals.',
  },
  {
    id: 'IH_HANDICAP',
    sport: 'Ice Hockey',
    canonicalMarketFamily: 'Handicap',
    aliases: ['handicap', 'puck line'],
    defaultLineType: 'HALF',
    settlementRuleId: 'SETTLE_INCL_OT_PUCK_LINE_HALF',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: 'Half-goal puck line spread.',
  },
  {
    id: 'IH_TEAM_TOTAL',
    sport: 'Ice Hockey',
    canonicalMarketFamily: 'Team Total',
    aliases: ['team total'],
    defaultLineType: 'HALF',
    settlementRuleId: 'SETTLE_60M_TEAM_TOTAL',
    baseSettlementConfirmed: true,
    sportybetMappingAvailable: true,
    notes: 'Ice Hockey individual team goal total.',
  },

  // TENNIS, TABLE TENNIS, VOLLEYBALL, HANDBALL, BASEBALL, RUGBY, FIELD HOCKEY, ESPORTS, BADMINTON
  {
    id: 'TN_ML',
    sport: 'Tennis',
    canonicalMarketFamily: 'Match Winner',
    aliases: ['match winner'],
    defaultLineType: 'MONEYLINE',
    settlementRuleId: 'PENDING_STAGE_5_TENNIS_ML',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: true,
    notes: 'Shadow model only; uniform retirement/walkover rules remain PENDING_STAGE_5.',
  },
  {
    id: 'TN_SET_TOTAL',
    sport: 'Tennis',
    canonicalMarketFamily: 'Total Sets O/U',
    aliases: ['over/under sets'],
    defaultLineType: 'HALF',
    settlementRuleId: 'PENDING_STAGE_5_TENNIS_SETS',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: true,
    notes: 'Shadow model; pending uniform retirement verification.',
  },
  {
    id: 'TN_GAME_TOTAL',
    sport: 'Tennis',
    canonicalMarketFamily: 'Total Games O/U',
    aliases: ['over/under games'],
    defaultLineType: 'HALF',
    settlementRuleId: 'PENDING_STAGE_5_TENNIS_GAMES',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: false,
    notes: 'Pending per-game feed settlement.',
  },
  {
    id: 'TN_HANDICAP',
    sport: 'Tennis',
    canonicalMarketFamily: 'Handicap',
    aliases: ['handicap'],
    defaultLineType: 'HALF',
    settlementRuleId: 'PENDING_STAGE_5_TENNIS_HANDICAP',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: true,
    notes: 'Set handicap; retirement settlement unconfirmed.',
  },
  {
    id: 'TN_SET_BETTING',
    sport: 'Tennis',
    canonicalMarketFamily: 'Set Betting',
    aliases: ['set betting'],
    defaultLineType: 'EXACT_SCORE',
    settlementRuleId: 'PENDING_STAGE_5_TENNIS_SET_BETTING',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: false,
    notes: 'Exact set score / win-a-set.',
  },
  {
    id: 'TT_ML',
    sport: 'Table Tennis',
    canonicalMarketFamily: 'Match Winner',
    aliases: ['match winner', 'handicap', 'set betting', 'over/under sets'],
    defaultLineType: 'MONEYLINE',
    settlementRuleId: 'PENDING_STAGE_5_TABLE_TENNIS',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: true,
    notes: 'No free live Elo or settlement feed.',
  },
  {
    id: 'VB_ML',
    sport: 'Volleyball',
    canonicalMarketFamily: 'Match Winner',
    aliases: ['match winner', 'handicap', 'set betting', 'over/under sets', 'over/under points'],
    defaultLineType: 'MONEYLINE',
    settlementRuleId: 'PENDING_STAGE_5_VOLLEYBALL',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: true,
    notes: 'No free point-per-set stats/settlement feed.',
  },
  {
    id: 'HB_1X2',
    sport: 'Handball',
    canonicalMarketFamily: 'Match Result (1X2)',
    aliases: ['match result (1x2)', 'match winner', 'double chance', 'draw no bet', 'handicap', 'team total', 'over/under goals'],
    defaultLineType: 'THREE_WAY',
    settlementRuleId: 'PENDING_STAGE_5_HANDBALL',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: true,
    notes: 'Shadow model; goalkeeper/regulation feeds incomplete.',
  },
  {
    id: 'BL_ML',
    sport: 'Baseball',
    canonicalMarketFamily: 'Match Winner',
    aliases: ['match winner', 'handicap', 'team total', 'over/under runs'],
    defaultLineType: 'MONEYLINE',
    settlementRuleId: 'PENDING_STAGE_5_BASEBALL',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: true,
    notes: 'Shadow model; starter/doubleheader settlement verification pending.',
  },
  {
    id: 'RG_1X2',
    sport: 'Rugby',
    canonicalMarketFamily: 'Match Result (1X2)',
    aliases: ['match result (1x2)', 'match winner', 'double chance', 'draw no bet', 'handicap', 'team total', 'over/under points'],
    defaultLineType: 'THREE_WAY',
    settlementRuleId: 'PENDING_STAGE_5_RUGBY',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: true,
    notes: 'Shadow model; club scoring splits absent.',
  },
  {
    id: 'FH_1X2',
    sport: 'Field Hockey',
    canonicalMarketFamily: 'Match Result (1X2)',
    aliases: ['match result (1x2)', 'match winner', 'double chance', 'draw no bet', 'handicap', 'team total', 'over/under goals'],
    defaultLineType: 'THREE_WAY',
    settlementRuleId: 'PENDING_STAGE_5_FIELD_HOCKEY',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: false,
    notes: 'Shadow model; FIH score feed unconfirmed.',
  },
  {
    id: 'BD_UNSUPPORTED',
    sport: 'Badminton',
    canonicalMarketFamily: 'Match Winner',
    aliases: ['match winner', 'handicap', 'set betting', 'over/under sets', 'over/under points'],
    defaultLineType: 'NONE',
    settlementRuleId: 'UNSUPPORTED_BADMINTON',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: false,
    notes: 'No quantitative model or settlement feed.',
  },
  {
    id: 'ES_ML',
    sport: 'Esports',
    canonicalMarketFamily: 'Match Winner',
    aliases: ['match winner', 'handicap', 'map betting', 'set betting', 'over/under maps', 'over/under sets'],
    defaultLineType: 'MONEYLINE',
    settlementRuleId: 'PENDING_STAGE_5_ESPORTS',
    baseSettlementConfirmed: false,
    sportybetMappingAvailable: true,
    notes: 'Shadow model; live map verification unconfirmed.',
  },
];

export function classifyNumericLineType(value: number): 'HALF' | 'WHOLE' | 'QUARTER' {
  const frac = Math.abs(value % 1);
  if (Math.abs(frac - 0.5) < 1e-6) return 'HALF';
  if (Math.abs(frac - 0.25) < 1e-6 || Math.abs(frac - 0.75) < 1e-6) return 'QUARTER';
  return 'WHOLE';
}

export function extractLineNumberFromMarketOrSelection(market: string, selection: string): number | null {
  const hcap = selection.match(/([+-]\d+(?:\.\d+)?)/);
  if (market.toLowerCase().includes('handicap') && hcap) {
    const val = Number(hcap[1]);
    return Number.isFinite(val) ? val : null;
  }
  const ou = `${market} ${selection}`.match(/\b(?:over|under)\s*(\d+(?:\.\d+)?)/i);
  if (ou) {
    const val = Number(ou[1]);
    return Number.isFinite(val) ? val : null;
  }
  return null;
}

export function canonicalizeMarketFamily(sport: string, market: string, selection: string = ''): string {
  const sLow = sport.trim().toLowerCase();
  const mLow = market.trim().toLowerCase();

  if (mLow === 'match result (1x2)' || mLow === '1x2' || mLow === 'full time result' || mLow.includes('1x2')) {
    return 'Match Result (1X2)';
  }
  if (mLow === 'match winner (incl. ot)' || mLow === 'moneyline') {
    return 'Match Winner (incl. OT)';
  }
  if (mLow === 'match winner') {
    if (sLow === 'football') {
      return 'Match Result (1X2)';
    }
    if (sLow === 'handball' || sLow === 'rugby' || sLow === 'field hockey') {
      return /\bdraw\b|\(x\)/i.test(selection) ? 'Match Result (1X2)' : 'Match Winner';
    }
    return sLow === 'basketball' || sLow === 'ice hockey' ? 'Match Winner (incl. OT)' : 'Match Winner';
  }
  if (mLow === 'double chance') return 'Double Chance';
  if (mLow === 'draw no bet' || mLow === 'dnb') return 'Draw No Bet';
  if (mLow === 'both teams to score' || mLow === 'btts') return 'Both Teams To Score';
  if (mLow === 'correct score') return 'Correct Score';
  if (mLow === 'team total') return 'Team Total';
  if (mLow === 'handicap' || mLow.includes('handicap') || mLow.includes('spread') || mLow.includes('puck line') || mLow.includes('run line')) {
    return 'Handicap';
  }
  if (mLow === 'result & total goals') return 'Result & Total Goals';
  if (mLow === 'btts & result' || mLow === 'result & btts') return 'BTTS & Result';
  if (mLow === 'set betting') return 'Set Betting';
  if (mLow === 'map betting') return 'Map Betting';
  if (/^(?:over|under)\s+\d+(?:\.\d+)?\s+points$/i.test(mLow) || mLow.includes('total points') || mLow === 'over/under points') return 'Total Points O/U';
  if (/^(?:over|under)\s+\d+(?:\.\d+)?\s+runs$/i.test(mLow) || mLow.includes('total runs') || mLow === 'over/under runs') return 'Total Runs O/U';
  if (/^(?:over|under)\s+\d+(?:\.\d+)?\s+sets$/i.test(mLow) || mLow.includes('total sets') || mLow === 'over/under sets') return 'Total Sets O/U';
  if (/^(?:over|under)\s+\d+(?:\.\d+)?\s+games$/i.test(mLow) || mLow.includes('total games') || mLow === 'over/under games') return 'Total Games O/U';
  if (/^(?:over|under)\s+\d+(?:\.\d+)?\s+maps$/i.test(mLow) || mLow.includes('total maps') || mLow === 'over/under maps') return 'Total Maps O/U';
  if (/^(?:over|under)\s+\d+(?:\.\d+)?(?:\s+goals)?$/i.test(mLow) || mLow.includes('total goals') || mLow === 'over/under goals') return 'Total Goals O/U';
  return market.trim() || 'Unknown';
}

export function resolveMarketRegistryEntry(
  sport: string,
  market: string,
  selection: string = ''
): ResolvedMarketRegistryEntry {
  const sLow = sport.trim().toLowerCase();
  const mLow = market.trim().toLowerCase();
  const canonicalFamily = canonicalizeMarketFamily(sport, market, selection);

  if (isPeriodMarket(market, selection)) {
    return {
      id: `${sLow.toUpperCase().replace(/\s+/g, '_')}_PERIOD_UNCONFIRMED`,
      sport,
      canonicalMarketFamily: canonicalFamily,
      aliases: [],
      defaultLineType: 'NONE',
      settlementRuleId: 'UNCONFIRMED_PERIOD_MARKET',
      baseSettlementConfirmed: false,
      sportybetMappingAvailable: false,
      notes: 'Period/half/quarter/single-set market.',
      resolvedLineType: 'NONE',
      settlementConfirmed: false,
      settlementStatus: 'UNSUPPORTED',
      settlementReason: `Period/half/quarter market "${market}" lacks automated period-level settlement.`,
    };
  }

  const matched =
    MARKET_REGISTRY.find(
      (e) =>
        e.sport.toLowerCase() === sLow &&
        (e.canonicalMarketFamily.toLowerCase() === canonicalFamily.toLowerCase() ||
          e.aliases.includes(mLow))
    ) ?? null;

  if (!matched) {
    return {
      id: `${sLow.toUpperCase().replace(/\s+/g, '_')}_UNKNOWN`,
      sport,
      canonicalMarketFamily: canonicalFamily,
      aliases: [],
      defaultLineType: 'NONE',
      settlementRuleId: 'UNSUPPORTED_MARKET',
      baseSettlementConfirmed: false,
      sportybetMappingAvailable: false,
      notes: 'Unregistered sport/market pair.',
      resolvedLineType: 'NONE',
      settlementConfirmed: false,
      settlementStatus: 'UNSUPPORTED',
      settlementReason: `No market registry entry exists for ${sport} / "${market}".`,
    };
  }

  let resolvedLineType: MarketLineType = matched.defaultLineType;
  let settlementConfirmed = matched.baseSettlementConfirmed;
  let settlementStatus: MarketSettlementStatus = settlementConfirmed ? 'CONFIRMED' : 'PENDING_STAGE_5';
  let settlementReason = matched.notes;

  const lineVal = extractLineNumberFromMarketOrSelection(market, selection);
  if (lineVal !== null && (canonicalFamily === 'Handicap' || canonicalFamily.includes('Total'))) {
    const lineCat = classifyNumericLineType(lineVal);
    resolvedLineType = lineCat;
    if (lineCat === 'WHOLE' || lineCat === 'QUARTER') {
      // Stage 5 whole/quarter split settlement rules are out of scope for ticketing until verified in Stage 5
      settlementConfirmed = false;
      settlementStatus = 'PENDING_STAGE_5';
      settlementReason = `${lineCat} line (${lineVal}) requires Stage 5 multi-outcome push/half-split settlement verification.`;
    }
  }

  if (matched.sport.toLowerCase() === 'badminton') {
    settlementConfirmed = false;
    settlementStatus = 'UNSUPPORTED';
  }

  return {
    ...matched,
    resolvedLineType,
    settlementConfirmed,
    settlementStatus,
    settlementReason,
  };
}

/**
 * Computes exact discrete 5-outcome probabilities (Full Win, Half Win, Push, Half Loss, Full Loss)
 * and exact expected value for any Asian Handicap or Asian Goal Total line (`-0.25`, `-0.5`, `-1.0`,
 * `+0.75`, `Over 2.25`, `Over 2.0`, etc.) from a normalized Football 0..9x0..9 scoreline matrix.
 */
export function evaluateAsianLineDistribution(params: {
  matrix: PoissonMarketMatrix;
  kind: 'HANDICAP' | 'TOTAL_GOALS';
  line: number;
  side?: 'home' | 'away';
  direction?: 'over' | 'under';
  decimalOdds?: number | null;
}): AsianOutcomeDistribution {
  const { matrix, kind, line, side = 'home', direction = 'over', decimalOdds = null } = params;
  const lineCategory = classifyNumericLineType(line);

  // Quarter lines split equally across two adjacent half/whole sub-lines: line - 0.25 and line + 0.25
  const subLines = lineCategory === 'QUARTER' ? [line - 0.25, line + 0.25] : [line];

  const evalSingleSubLine = (subLine: number): { win: number; push: number; loss: number } => {
    let win = 0;
    let push = 0;
    let loss = 0;
    for (const [scoreKey, pRaw] of Object.entries(matrix.scorelineProbabilities)) {
      const [hStr, aStr] = scoreKey.split('-');
      const h = Number(hStr);
      const a = Number(aStr);
      const p = Number.isFinite(pRaw) ? pRaw : 0;
      const diff =
        kind === 'HANDICAP'
          ? (side === 'home' ? h - a : a - h) + subLine
          : direction === 'over'
            ? h + a - subLine
            : subLine - (h + a);
      if (Math.abs(diff) < 1e-9) push += p;
      else if (diff > 0) win += p;
      else loss += p;
    }
    return { win, push, loss };
  };

  let pFullWin = 0;
  let pHalfWin = 0;
  let pPush = 0;
  let pHalfLoss = 0;
  let pFullLoss = 0;

  if (subLines.length === 1) {
    const res = evalSingleSubLine(subLines[0]);
    pFullWin = res.win;
    pPush = res.push;
    pFullLoss = res.loss;
  } else {
    // Score-by-score combination of the two half-stake bets (subLines[0], subLines[1])
    for (const [scoreKey, pRaw] of Object.entries(matrix.scorelineProbabilities)) {
      const [hStr, aStr] = scoreKey.split('-');
      const h = Number(hStr);
      const a = Number(aStr);
      const p = Number.isFinite(pRaw) ? pRaw : 0;
      const scoreOutcome = (subLine: number): 1 | 0 | -1 => {
        const diff =
          kind === 'HANDICAP'
            ? (side === 'home' ? h - a : a - h) + subLine
            : direction === 'over'
              ? h + a - subLine
              : subLine - (h + a);
        if (Math.abs(diff) < 1e-9) return 0;
        return diff > 0 ? 1 : -1;
      };
      const o1 = scoreOutcome(subLines[0]);
      const o2 = scoreOutcome(subLines[1]);
      const avgOutcome = (o1 + o2) / 2;
      if (avgOutcome === 1) pFullWin += p;
      else if (avgOutcome === 0.5) pHalfWin += p;
      else if (avgOutcome === 0) pPush += p;
      else if (avgOutcome === -0.5) pHalfLoss += p;
      else pFullLoss += p;
    }
  }

  const totalMass = pFullWin + pHalfWin + pPush + pHalfLoss + pFullLoss;
  const norm = totalMass > 0 ? totalMass : 1;
  const normFullWin = Number((pFullWin / norm).toFixed(6));
  const normHalfWin = Number((pHalfWin / norm).toFixed(6));
  const normPush = Number((pPush / norm).toFixed(6));
  const normHalfLoss = Number((pHalfLoss / norm).toFixed(6));
  const normFullLoss = Number(Math.max(0, 1 - normFullWin - normHalfWin - normPush - normHalfLoss).toFixed(6));
  const sumCheck = Number((normFullWin + normHalfWin + normPush + normHalfLoss + normFullLoss).toFixed(6));

  const validOdds = decimalOdds !== null && Number.isFinite(decimalOdds) && decimalOdds > 1.0 ? decimalOdds : null;
  const expectedValue =
    validOdds !== null
      ? Number(
          (
            normFullWin * validOdds +
            normHalfWin * ((validOdds + 1) / 2) +
            normPush * 1.0 +
            normHalfLoss * 0.5 -
            1
          ).toFixed(4)
        )
      : null;

  return {
    line,
    lineCategory,
    pFullWin: normFullWin,
    pHalfWin: normHalfWin,
    pPush: normPush,
    pHalfLoss: normHalfLoss,
    pFullLoss: normFullLoss,
    sumCheck,
    expectedValue,
    payoffWeights: {
      fullWin: validOdds ?? 0,
      halfWin: validOdds ? Number(((validOdds + 1) / 2).toFixed(4)) : 0,
      push: 1.0,
      halfLoss: 0.5,
      fullLoss: 0.0,
    },
  };
}

export function evaluateMarketSelectionAsianEV(params: {
  matrix: PoissonMarketMatrix;
  market: string;
  selection: string;
  homeTeam: string;
  awayTeam: string;
  decimalOdds?: number | null;
}): AsianOutcomeDistribution | null {
  const { matrix, market, selection, homeTeam, awayTeam, decimalOdds = null } = params;
  const mLow = market.toLowerCase();
  if (mLow.includes('handicap')) {
    const m = selection.match(/([+-]\d+(?:\.\d+)?)/);
    if (!m) return null;
    const spread = Number(m[1]);
    const stripped = selection.replace(/[+-]\d+(?:\.\d+)?/g, ' ');
    const side = resolveSelectionSide(stripped, homeTeam, awayTeam);
    if (!side || !Number.isFinite(spread)) return null;
    return evaluateAsianLineDistribution({
      matrix,
      kind: 'HANDICAP',
      line: spread,
      side,
      decimalOdds,
    });
  }
  const ou = `${market} ${selection}`.match(/\b(over|under)\s*(\d+(?:\.\d+)?)/i);
  if (ou) {
    const line = Number(ou[2]);
    if (!Number.isFinite(line)) return null;
    return evaluateAsianLineDistribution({
      matrix,
      kind: 'TOTAL_GOALS',
      line,
      direction: ou[1].toLowerCase() as 'over' | 'under',
      decimalOdds,
    });
  }
  return null;
}
