import { resolveSelectionSide } from '../logic/marketMath';
import {
  buildBinaryComplement,
  normalizeOutcomeDistribution,
  validateProbability,
} from '../logic/probabilityValidation';

export interface SportSpecificEvaluationResult {
  sport: string;
  methodology: string;
  probability: number | null;
  hasSufficientStats: boolean;
  hasCompleteStats: boolean;
  hasMarketCoverage: boolean;
  signals: string[];
  risks: string[];
  dataSourceNotes?: string[];
  hasMeasuredStarterOrLineupData?: boolean;
}

export function normalCdf(z: number): number {
  if (!Number.isFinite(z)) return 0.5;
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t) *
      Math.exp(-x * x);
  return 0.5 * (1 + sign * y);
}

export function clampProbability(p: number): number {
  if (!Number.isFinite(p)) return 0.5;
  return Number(Math.min(0.95, Math.max(0.05, p)).toFixed(4));
}

export function clampExactScoreProb(p: number): number {
  if (!Number.isFinite(p)) return 0.05;
  return Number(Math.min(0.95, Math.max(0.005, p)).toFixed(4));
}

export function poissonPmf(lambda: number, k: number): number {
  if (!Number.isFinite(lambda) || lambda <= 0) return k === 0 ? 1 : 0;
  let fact = 1;
  for (let i = 2; i <= k; i++) fact *= i;
  return (Math.exp(-lambda) * Math.pow(lambda, k)) / fact;
}

// Lanczos log-gamma for exact non-integer Negative Binomial shape r
function logGamma(z: number): number {
  const g = 7;
  const p = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI) - Math.log(Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const zm1 = z - 1;
  let x = p[0];
  for (let i = 1; i < g + 2; i++) {
    x += p[i] / (zm1 + i);
  }
  const t = zm1 + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (zm1 + 0.5) * Math.log(t) - t + Math.log(x);
}

/**
 * Negative Binomial PMF parameterized by mean `mu` and dispersion `r`.
 * Larger `r` approaches Poisson; smaller `r` (~3-5) captures baseball/rugby scoring clusters.
 */
export function negativeBinomialPmf(mu: number, r: number, k: number): number {
  if (!Number.isFinite(mu) || mu <= 0 || !Number.isFinite(r) || r <= 0 || k < 0) {
    return k === 0 ? 1 : 0;
  }
  const p = r / (r + mu);
  const logCoef = logGamma(k + r) - logGamma(k + 1) - logGamma(r);
  const logVal = logCoef + r * Math.log(p) + k * Math.log(1 - p);
  return Math.exp(logVal);
}

function isHalfLine(val: number): boolean {
  return Number.isFinite(val) && Math.abs(Math.abs(val % 1) - 0.5) < 1e-6;
}

function parseHalfSpread(
  selection: string,
  homeTeam: string,
  awayTeam: string
): { side: 'home' | 'away'; spread: number } | null {
  const m = selection.match(/([+-]\d+(?:\.\d+)?)/);
  if (!m) return null;
  const spread = Number(m[1]);
  if (!isHalfLine(spread)) return null;
  const stripped = selection.replace(/[+-]\d+(?:\.\d+)?/g, ' ');
  const side = resolveSelectionSide(stripped, homeTeam, awayTeam);
  if (!side) return null;
  return { side, spread };
}

function parseHalfOverUnder(
  market: string,
  selection: string,
  allowedUnits?: string[]
): { dir: 'over' | 'under'; line: number; unit: string } | null {
  const text = `${market} ${selection}`.toLowerCase();
  const m = text.match(/\b(over|under)\s*(\d+(?:\.\d+)?)(?:\s*(goals|points|runs|sets|games|maps))?/i);
  if (!m) return null;
  const line = Number(m[2]);
  if (!isHalfLine(line)) return null;
  const unit = (m[3] || '').toLowerCase();
  if (allowedUnits && allowedUnits.length > 0 && unit && !allowedUnits.includes(unit)) {
    return null;
  }
  return { dir: m[1].toLowerCase() as 'over' | 'under', line, unit };
}

function parseTeamTotalQuery(
  market: string,
  selection: string,
  homeTeam: string,
  awayTeam: string
): { side: 'home' | 'away'; dir: 'over' | 'under'; line: number } | null {
  if (market.toLowerCase() !== 'team total') return null;
  const m = selection.toLowerCase().match(/\b(over|under)\s*(\d+(?:\.\d+)?)/i);
  if (!m) return null;
  const line = Number(m[2]);
  if (!isHalfLine(line)) return null;
  const stripped = selection.replace(/\b(over|under)\s*\d+(?:\.\d+)?/gi, ' ');
  const side = resolveSelectionSide(stripped, homeTeam, awayTeam);
  if (!side) return null;
  return { side, dir: m[1].toLowerCase() as 'over' | 'under', line };
}

/**
 * Exact Football Dixon-Coles Half-Goal Handicap from the 0..9 x 0..9 bivariate Poisson grid.
 */
export function computeFootballHandicapProb(
  lambdaHomeRaw: number,
  lambdaAwayRaw: number,
  spread: number,
  side: 'home' | 'away'
): number | null {
  if (!isHalfLine(spread)) return null;
  const lambdaHome = Math.min(3.9, Math.max(0.22, lambdaHomeRaw));
  const lambdaAway = Math.min(3.7, Math.max(0.2, lambdaAwayRaw));
  const maxGoals = 9;
  const pH = Array.from({ length: maxGoals + 1 }, (_, i) => poissonPmf(lambdaHome, i));
  const pA = Array.from({ length: maxGoals + 1 }, (_, i) => poissonPmf(lambdaAway, i));

  let mass = 0;
  let cover = 0;
  const rho = -0.06;
  for (let h = 0; h <= maxGoals; h++) {
    for (let a = 0; a <= maxGoals; a++) {
      let cell = pH[h] * pA[a];
      if (h === 0 && a === 0) cell *= 1 - lambdaHome * lambdaAway * rho;
      else if (h === 1 && a === 0) cell *= 1 + lambdaAway * rho;
      else if (h === 0 && a === 1) cell *= 1 + lambdaHome * rho;
      else if (h === 1 && a === 1) cell *= 1 - rho;
      cell = Math.max(0, cell);
      mass += cell;
      const diff = side === 'home' ? h - a + spread : a - h + spread;
      if (diff > 0) cover += cell;
    }
  }
  return mass > 0 ? clampProbability(cover / mass) : null;
}

// ======================== BASKETBALL MODEL ========================
export interface BasketballModelInput {
  competition: string;
  homeTeam: string;
  awayTeam: string;
  market: string;
  selection: string;
  homePpg?: number;
  homePapg?: number;
  awayPpg?: number;
  awayPapg?: number;
  homeFormScore?: number | null;
  awayFormScore?: number | null;
  verifiedFixture: boolean;
}

export function evaluateBasketballModel(input: BasketballModelInput): SportSpecificEvaluationResult {
  const signals: string[] = [];
  const risks: string[] = [];
  const methodology = 'Basketball Pace-Efficiency Normal Margin & Total Distribution Model';

  const isPosFin = (v: number | undefined, min: number, max: number): boolean =>
    v !== undefined && Number.isFinite(v) && v >= min && v <= max;

  const hasRatings =
    isPosFin(input.homePpg, 45, 200) &&
    isPosFin(input.homePapg, 45, 200) &&
    isPosFin(input.awayPpg, 45, 200) &&
    isPosFin(input.awayPapg, 45, 200);

  if (!hasRatings) {
    return {
      sport: 'Basketball',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['Missing empirical offensive/defensive points-per-game ratings for both teams.'],
    };
  }

  const isWnba = /\bwnba\b/i.test(input.competition);
  const isGLeagueOrSummer = /\b(g\s*-?\s*league|summer\s+league)\b/i.test(input.competition);
  const isNcaam = /\bncaa|college\b/i.test(input.competition);
  const isIntlMinor = /\b(euroleague|eurocup|acb|nkl|bbl|fiba)\b/i.test(input.competition);
  if (isGLeagueOrSummer || isIntlMinor) {
    return {
      sport: 'Basketball',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: [
        `Competition "${input.competition}" is excluded from validated NBA/WNBA/NCAAM Basketball scope (SOURCE_ONLY).`,
      ],
    };
  }
  const homeAdv = isWnba ? 1.8 : isNcaam ? 3.2 : 2.2;
  const sigmaMargin = isWnba ? 10.6 : isNcaam ? 11.4 : isGLeagueOrSummer ? 13.0 : 12.2;
  const sigmaTotal = isWnba ? 12.8 : isNcaam ? 13.2 : isGLeagueOrSummer ? 15.2 : 14.5;
  const sigmaTeam = Number((sigmaTotal / Math.SQRT2).toFixed(2));

  let projH = (input.homePpg! + input.awayPapg!) / 2;
  let projA = (input.awayPpg! + input.homePapg!) / 2;
  if (input.homeFormScore !== null && input.homeFormScore !== undefined && input.awayFormScore !== null && input.awayFormScore !== undefined) {
    const formEdge = (input.homeFormScore - input.awayFormScore) * 3.0;
    projH += formEdge * 0.5;
    projA -= formEdge * 0.5;
  }

  // Account for ~6% NBA overtime expectation (+0.95 combined OT point uplift) when computing full-game total
  const otPointAdjustment = isNcaam ? 0.85 : 0.95;
  const projTotal = projH + projA + otPointAdjustment;
  const projMargin = projH - projA + homeAdv; // positive favors home
  const projHomeTeam = projH + homeAdv * 0.5 + otPointAdjustment * 0.5;
  const projAwayTeam = projA - homeAdv * 0.5 + otPointAdjustment * 0.5;

  const mkt = input.market.toLowerCase();
  let probability: number | null = null;

  if (mkt === 'match winner' || mkt === 'match winner (incl. ot)') {
    const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
    if (side) {
      const pHomeRaw = normalCdf(projMargin / sigmaMargin);
      const pair = buildBinaryComplement(pHomeRaw, { minProb: 0.05, maxProb: 0.95 });
      if (pair) {
        probability = side === 'away' ? pair[1] : pair[0];
        signals.push(
          `Pace-efficiency margin projection ${projMargin >= 0 ? '+' : ''}${projMargin.toFixed(1)} incl. OT scope (σ=${sigmaMargin}) estimates ${(probability * 100).toFixed(1)}%.`
        );
      }
    }
  } else if (mkt === 'handicap') {
    const hcap = parseHalfSpread(input.selection, input.homeTeam, input.awayTeam);
    if (hcap) {
      const expectedCoverDiff =
        (hcap.side === 'home' ? projMargin : -projMargin) + hcap.spread;
      const pair = buildBinaryComplement(normalCdf(expectedCoverDiff / sigmaMargin), {
        minProb: 0.05,
        maxProb: 0.95,
      });
      if (pair) {
        probability = pair[0];
        signals.push(
          `Spread Normal CDF (proj margin=${projMargin.toFixed(1)}, spread=${hcap.spread >= 0 ? '+' : ''}${hcap.spread}, σ=${sigmaMargin}) estimates ${(probability * 100).toFixed(1)}%.`
        );
      }
    }
  } else if (mkt === 'team total') {
    const tt = parseTeamTotalQuery(input.market, input.selection, input.homeTeam, input.awayTeam);
    if (tt) {
      const mean = tt.side === 'home' ? projHomeTeam : projAwayTeam;
      const pOverRaw = normalCdf((mean - tt.line) / sigmaTeam);
      const pair = buildBinaryComplement(pOverRaw, { minProb: 0.05, maxProb: 0.95 });
      if (pair) {
        probability = tt.dir === 'over' ? pair[0] : pair[1];
        signals.push(
          `Team total Normal CDF incl. OT (μ=${mean.toFixed(1)} vs ${tt.line}, σ=${sigmaTeam}) estimates ${(probability * 100).toFixed(1)}%.`
        );
      }
    }
  } else {
    const ou = parseHalfOverUnder(input.market, input.selection, ['points']);
    if (ou) {
      const pOverRaw = normalCdf((projTotal - ou.line) / sigmaTotal);
      const pair = buildBinaryComplement(pOverRaw, { minProb: 0.05, maxProb: 0.95 });
      if (pair) {
        probability = ou.dir === 'over' ? pair[0] : pair[1];
        signals.push(
          `Pace-efficiency total Normal CDF incl. OT (proj=${projTotal.toFixed(1)} vs ${ou.line}, σ=${sigmaTotal}) estimates ${(probability * 100).toFixed(1)}%.`
        );
      }
    }
  }

  if (isGLeagueOrSummer || isIntlMinor || isWnba || isNcaam) {
    risks.push(
      `Competition "${input.competition}" is outside full NBA validated scope (${isGLeagueOrSummer || isIntlMinor ? 'SOURCE_ONLY' : 'TESTED'}).`
    );
  }

  const hasForm =
    input.homeFormScore !== null &&
    input.homeFormScore !== undefined &&
    input.awayFormScore !== null &&
    input.awayFormScore !== undefined;

  const probCheck = probability !== null ? validateProbability(probability) : null;
  const safeProb = probCheck?.valid ? probCheck.value : null;

  return {
    sport: 'Basketball',
    methodology,
    probability: safeProb,
    hasSufficientStats: hasRatings && input.verifiedFixture && safeProb !== null,
    hasCompleteStats: hasRatings && hasForm && input.verifiedFixture && safeProb !== null,
    hasMarketCoverage: safeProb !== null,
    signals,
    risks,
  };
}

// ======================== ICE HOCKEY MODEL ========================
export interface IceHockeyModelInput {
  homeTeam: string;
  awayTeam: string;
  market: string;
  selection: string;
  homeGf?: number;
  homeGa?: number;
  awayGf?: number;
  awayGa?: number;
  leagueAvgGoals?: number;
  homeFormScore?: number | null;
  awayFormScore?: number | null;
  verifiedFixture: boolean;
}

export function evaluateIceHockeyModel(input: IceHockeyModelInput): SportSpecificEvaluationResult {
  const signals: string[] = [];
  const risks: string[] = [];
  const methodology = 'Ice Hockey Shot-Rate & Goaltending Poisson/Skellam Model';

  const hasRatings =
    input.homeGf !== undefined &&
    input.homeGa !== undefined &&
    input.awayGf !== undefined &&
    input.awayGa !== undefined &&
    Number.isFinite(input.homeGf) &&
    Number.isFinite(input.homeGa) &&
    Number.isFinite(input.awayGf) &&
    Number.isFinite(input.awayGa) &&
    input.homeGf >= 1.65 &&
    input.homeGf <= 12 &&
    input.awayGf >= 1.65 &&
    input.awayGf <= 12 &&
    input.homeGa >= 1.65 &&
    input.homeGa <= 12 &&
    input.awayGa >= 1.65 &&
    input.awayGa <= 12;

  if (!hasRatings) {
    return {
      sport: 'Ice Hockey',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['Missing empirical NHL-scale goals-for/goals-against rates (>= 1.65 GF/GA required).'],
    };
  }

  const nhlAvg =
    input.leagueAvgGoals !== undefined &&
    Number.isFinite(input.leagueAvgGoals) &&
    input.leagueAvgGoals >= 2.2 &&
    input.leagueAvgGoals <= 4.0
      ? input.leagueAvgGoals
      : 3.05;
  let lambdaHome = nhlAvg * (input.homeGf! / nhlAvg) * (input.awayGa! / nhlAvg) * 1.04;
  let lambdaAway = nhlAvg * (input.awayGf! / nhlAvg) * (input.homeGa! / nhlAvg) * 0.96;

  const hasForm =
    input.homeFormScore !== null &&
    input.homeFormScore !== undefined &&
    input.awayFormScore !== null &&
    input.awayFormScore !== undefined;
  if (hasForm) {
    const diff = input.homeFormScore! - input.awayFormScore!;
    lambdaHome *= 1 + diff * 0.14;
    lambdaAway *= 1 - diff * 0.14;
  }

  lambdaHome = Math.min(5.2, Math.max(1.2, lambdaHome));
  lambdaAway = Math.min(5.0, Math.max(1.1, lambdaAway));

  const maxG = 12;
  const pH = Array.from({ length: maxG + 1 }, (_, i) => poissonPmf(lambdaHome, i));
  const pA = Array.from({ length: maxG + 1 }, (_, i) => poissonPmf(lambdaAway, i));

  let homeReg = 0;
  let drawReg = 0;
  let awayReg = 0;
  let mass = 0;
  const marginDist = new Map<number, number>();
  const totalDist = new Map<number, number>();
  // Empty-net / game-state correlation inflates regulation ties relative to independent Poisson (~22-24% NHL 60m draw rate).
  const tauTie = 1.5;

  for (let h = 0; h <= maxG; h++) {
    for (let a = 0; a <= maxG; a++) {
      const cell = h === a ? pH[h] * pA[a] * tauTie : pH[h] * pA[a];
      mass += cell;
      if (h > a) homeReg += cell;
      else if (h === a) drawReg += cell;
      else awayReg += cell;
      marginDist.set(h - a, (marginDist.get(h - a) ?? 0) + cell);
      totalDist.set(h + a, (totalDist.get(h + a) ?? 0) + cell);
    }
  }

  const norm = mass > 0 ? mass : 1;
  const regSimplex = normalizeOutcomeDistribution(
    { home: homeReg / norm, draw: drawReg / norm, away: awayReg / norm },
    { minProb: 0.03, maxProb: 0.92 }
  );
  if (!regSimplex) {
    return {
      sport: 'Ice Hockey',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['Hockey outcome distribution failed simplex normalization check.'],
    };
  }
  const pHomeReg = regSimplex.home;
  const pDrawReg = regSimplex.draw;
  const pAwayReg = regSimplex.away;

  const mkt = input.market.toLowerCase();
  const sel = input.selection.toLowerCase();
  let probability: number | null = null;

  if (mkt === 'double chance') {
    if (sel.startsWith('1x') || sel.includes('home or draw')) probability = Number((pHomeReg + pDrawReg).toFixed(4));
    else if (sel.startsWith('x2') || sel.includes('draw or')) probability = Number((pAwayReg + pDrawReg).toFixed(4));
    else if (sel.startsWith('12') || sel.includes('home or away')) probability = Number((pHomeReg + pAwayReg).toFixed(4));
  } else if (mkt === 'draw no bet') {
    const nonDraw = pHomeReg + pAwayReg;
    const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
    if (side && nonDraw > 0) {
      const pair = buildBinaryComplement(pHomeReg / nonDraw, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = side === 'home' ? pair[0] : pair[1];
    }
  } else if (mkt === 'match winner' || mkt === 'match winner (incl. ot)' || mkt === 'match result (1x2)') {
    if (sel.includes('draw')) {
      probability = pDrawReg;
    } else {
      const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
      if (side) {
        if (mkt === 'match result (1x2)') {
          probability = side === 'home' ? pHomeReg : pAwayReg;
          risks.push('Ice Hockey 1X2 covers 60-minute regulation only; OT-inclusive feeds leave regulation results UNCONFIRMED.');
        } else {
          // Moneyline incl. OT/shootout conditioned subtly on regulation edge
          const regShare = pHomeReg + pAwayReg > 0 ? pHomeReg / (pHomeReg + pAwayReg) : 0.5;
          const otHomeShare = 0.5 + (regShare - 0.5) * 0.25;
          const rawMlHome = pHomeReg + pDrawReg * otHomeShare;
          const pair = buildBinaryComplement(rawMlHome, { minProb: 0.05, maxProb: 0.95 });
          if (pair) probability = side === 'home' ? pair[0] : pair[1];
        }
      }
    }
  } else if (mkt === 'handicap') {
    const hcap = parseHalfSpread(input.selection, input.homeTeam, input.awayTeam);
    if (hcap) {
      // Exact ML-consistent margin: OT games settle at ±1 (margin ±1 split on pDrawReg * otShare)
      const regShare = pHomeReg + pAwayReg > 0 ? pHomeReg / (pHomeReg + pAwayReg) : 0.5;
      const otHomeShare = 0.5 + (regShare - 0.5) * 0.25;
      let cover = 0;
      for (const [diff, p] of marginDist.entries()) {
        if (diff === 0) {
          const otWinHome = (p / norm) * otHomeShare;
          const otWinAway = (p / norm) * (1 - otHomeShare);
          if ((hcap.side === 'home' ? 1 : -1) + hcap.spread > 0) cover += otWinHome;
          if ((hcap.side === 'away' ? 1 : -1) + hcap.spread > 0) cover += otWinAway;
        } else {
          const adj = hcap.side === 'home' ? diff + hcap.spread : -diff + hcap.spread;
          if (adj > 0) cover += p / norm;
        }
      }
      const pair = buildBinaryComplement(cover, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = pair[0];
    }
  } else if (mkt === 'team total') {
    const tt = parseTeamTotalQuery(input.market, input.selection, input.homeTeam, input.awayTeam);
    if (tt) {
      const lam = tt.side === 'home' ? lambdaHome : lambdaAway;
      let pUnder = 0;
      for (let g = 0; g <= Math.floor(tt.line); g++) pUnder += poissonPmf(lam, g);
      const pair = buildBinaryComplement(pUnder, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = tt.dir === 'over' ? pair[1] : pair[0];
    }
  } else {
    const ou = parseHalfOverUnder(input.market, input.selection, ['goals']);
    if (ou) {
      let pOver = 0;
      for (const [tot, p] of totalDist.entries()) {
        if (tot > ou.line) pOver += p / norm;
      }
      const pair = buildBinaryComplement(pOver, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = ou.dir === 'over' ? pair[0] : pair[1];
    }
  }

  if (probability !== null) {
    signals.push(
      `Hockey Poisson scoring distribution (λH=${lambdaHome.toFixed(2)}, λA=${lambdaAway.toFixed(2)}) estimates ${(probability * 100).toFixed(1)}%.`
    );
  }

  const probCheck = probability !== null ? validateProbability(probability) : null;
  const safeProb = probCheck?.valid ? probCheck.value : null;

  return {
    sport: 'Ice Hockey',
    methodology,
    probability: safeProb,
    hasSufficientStats: hasRatings && input.verifiedFixture && safeProb !== null,
    hasCompleteStats: hasRatings && hasForm && input.verifiedFixture && safeProb !== null,
    hasMarketCoverage: safeProb !== null,
    signals,
    risks,
  };
}

// ======================== TENNIS MODEL ========================
export interface TennisModelInput {
  homeTeam: string;
  awayTeam: string;
  market: string;
  selection: string;
  homeElo?: number;
  awayElo?: number;
  homeRankPoints?: number;
  awayRankPoints?: number;
  homeRank?: number;
  awayRank?: number;
  surface?: 'Hard' | 'Clay' | 'Grass' | 'Unknown';
  bestOf?: 3 | 5;
  homeFormScore?: number | null;
  awayFormScore?: number | null;
}

export function evaluateTennisModel(input: TennisModelInput): SportSpecificEvaluationResult {
  const signals: string[] = [];
  const risks: string[] = [];
  const methodology =
    'Tennis Elo/Ranking Surface & Best-of-N Set Markov Distribution Model (Tested — Not Yet Validated)';

  let eloDiff: number | null = null;
  let ratingSource = '';

  if (
    input.homeElo !== undefined &&
    input.awayElo !== undefined &&
    Number.isFinite(input.homeElo) &&
    Number.isFinite(input.awayElo) &&
    input.homeElo > 0 &&
    input.awayElo > 0
  ) {
    eloDiff = input.homeElo - input.awayElo;
    ratingSource = `Player Elo (${Math.round(input.homeElo)} vs ${Math.round(input.awayElo)})`;
  } else if (
    input.homeRankPoints !== undefined &&
    input.awayRankPoints !== undefined &&
    Number.isFinite(input.homeRankPoints) &&
    Number.isFinite(input.awayRankPoints) &&
    input.homeRankPoints > 0 &&
    input.awayRankPoints > 0
  ) {
    eloDiff = Math.max(-420, Math.min(420, 310 * Math.log10(input.homeRankPoints / input.awayRankPoints)));
    ratingSource = `ATP/WTA points (${Math.round(input.homeRankPoints)} vs ${Math.round(input.awayRankPoints)})`;
  } else if (
    input.homeRank !== undefined &&
    input.awayRank !== undefined &&
    Number.isFinite(input.homeRank) &&
    Number.isFinite(input.awayRank) &&
    input.homeRank > 0 &&
    input.awayRank > 0
  ) {
    eloDiff = Math.max(-360, Math.min(360, 175 * Math.log10(input.awayRank / input.homeRank)));
    ratingSource = `World Ranking (#${input.homeRank} vs #${input.awayRank})`;
  }

  if (eloDiff === null) {
    return {
      sport: 'Tennis',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['No validated Tennis player-rating or ATP/WTA ranking feed resolved for both players.'],
    };
  }

  const bestOf = input.bestOf ?? 3;
  const surface = input.surface ?? 'Hard';
  const surfaceFactor = surface === 'Clay' ? 0.88 : surface === 'Grass' ? 1.06 : 1.0;

  let formDiff = 0;
  if (input.homeFormScore !== null && input.homeFormScore !== undefined && input.awayFormScore !== null && input.awayFormScore !== undefined) {
    formDiff = (input.homeFormScore - input.awayFormScore) * 35;
  }

  const effDiff = eloDiff * surfaceFactor + formDiff;
  // Set-level logistic prob compressed relative to match Elo so BO3/BO5 binomial summation matches empirical Elo
  const pSet = Math.min(0.88, Math.max(0.12, 1 / (1 + Math.pow(10, -effDiff / (bestOf === 5 ? 540 : 480)))));
  const qSet = 1 - pSet;

  // Exact set score probabilities
  const scoreProbs: Array<{ h: number; a: number; p: number }> =
    bestOf === 5
      ? [
          { h: 3, a: 0, p: Math.pow(pSet, 3) },
          { h: 3, a: 1, p: 3 * Math.pow(pSet, 3) * qSet },
          { h: 3, a: 2, p: 6 * Math.pow(pSet, 3) * Math.pow(qSet, 2) },
          { h: 2, a: 3, p: 6 * Math.pow(pSet, 2) * Math.pow(qSet, 3) },
          { h: 1, a: 3, p: 3 * pSet * Math.pow(qSet, 3) },
          { h: 0, a: 3, p: Math.pow(qSet, 3) },
        ]
      : [
          { h: 2, a: 0, p: Math.pow(pSet, 2) },
          { h: 2, a: 1, p: 2 * Math.pow(pSet, 2) * qSet },
          { h: 1, a: 2, p: 2 * pSet * Math.pow(qSet, 2) },
          { h: 0, a: 2, p: Math.pow(qSet, 2) },
        ];

  const pMatchHome = scoreProbs.filter((s) => s.h > s.a).reduce((acc, s) => acc + s.p, 0);
  const expectedSets = scoreProbs.reduce((acc, s) => acc + (s.h + s.a) * s.p, 0);
  const gamesPerSet = surface === 'Grass' ? 10.1 : surface === 'Clay' ? 9.3 : 9.65;
  const expectedTotalGames = expectedSets * gamesPerSet;
  const sigmaGames = bestOf === 5 ? 6.1 : 4.2;

  const mkt = input.market.toLowerCase();
  const sel = input.selection.toLowerCase();
  let probability: number | null = null;

  if (mkt === 'match winner') {
    const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
    if (side) {
      const pair = buildBinaryComplement(pMatchHome, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = side === 'home' ? pair[0] : pair[1];
    }
  } else if (mkt === 'handicap') {
    // Only set handicap (±1.5, ±2.5) is valid from set-level recursion; reject larger game spreads when serve/return hold % missing
    const hcap = parseHalfSpread(input.selection, input.homeTeam, input.awayTeam);
    if (hcap && Math.abs(hcap.spread) <= 2.5) {
      const cover = scoreProbs
        .filter((s) => (hcap.side === 'home' ? s.h - s.a + hcap.spread : s.a - s.h + hcap.spread) > 0)
        .reduce((acc, s) => acc + s.p, 0);
      const pair = buildBinaryComplement(cover, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = pair[0];
    }
  } else if (mkt === 'set betting') {
    if (/win a set|to win a set/i.test(sel)) {
      const side = resolveSelectionSide(input.selection.replace(/to win a set|win a set/gi, ''), input.homeTeam, input.awayTeam);
      if (side) {
        const winZeroSets = scoreProbs
          .filter((s) => (side === 'home' ? s.h === 0 : s.a === 0))
          .reduce((acc, s) => acc + s.p, 0);
        const pair = buildBinaryComplement(1 - winZeroSets, { minProb: 0.05, maxProb: 0.95 });
        if (pair) probability = pair[0];
      }
    } else if (!/1st|2nd|3rd|first|second/i.test(sel)) {
      const exactSetMatch = sel.match(/(\d)\s*[-:]\s*(\d)/);
      if (exactSetMatch) {
        const expH = Number(exactSetMatch[1]);
        const expA = Number(exactSetMatch[2]);
        const found = scoreProbs.find((s) => s.h === expH && s.a === expA);
        if (found) probability = clampExactScoreProb(found.p);
      }
    }
  } else {
    const ouSets = parseHalfOverUnder(input.market, input.selection, ['sets']);
    if (ouSets && ouSets.unit === 'sets') {
      const pOver = scoreProbs
        .filter((s) => s.h + s.a > ouSets.line)
        .reduce((acc, s) => acc + s.p, 0);
      const pair = buildBinaryComplement(pOver, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = ouSets.dir === 'over' ? pair[0] : pair[1];
    } else {
      const ouGames = parseHalfOverUnder(input.market, input.selection, ['games']);
      if (ouGames && ouGames.line >= 12) {
        const pOver = normalCdf((expectedTotalGames - ouGames.line) / sigmaGames);
        const pair = buildBinaryComplement(pOver, { minProb: 0.05, maxProb: 0.95 });
        if (pair) probability = ouGames.dir === 'over' ? pair[0] : pair[1];
      }
    }
  }

  if (probability !== null) {
    signals.push(
      `Tennis ${ratingSource} (BO${bestOf}, ${surface}, pSet=${(pSet * 100).toFixed(1)}%) estimates ${(probability * 100).toFixed(1)}%.`
    );
  }
  risks.push('Tennis model is TESTED only (lacks live serve-hold/break splits & retirement feed); excluded from SportyBet Desk.');

  return {
    sport: 'Tennis',
    methodology,
    probability,
    hasSufficientStats: probability !== null,
    hasCompleteStats: false,
    hasMarketCoverage: probability !== null,
    signals,
    risks,
  };
}

// ======================== TABLE TENNIS MODEL ========================
export interface TableTennisModelInput {
  homeTeam: string;
  awayTeam: string;
  market: string;
  selection: string;
  homeElo?: number;
  awayElo?: number;
  bestOf?: 5 | 7;
}

export function evaluateTableTennisModel(input: TableTennisModelInput): SportSpecificEvaluationResult {
  const signals: string[] = [];
  const risks: string[] = [];
  const methodology =
    'Table Tennis 11-Point Best-of-5/7 Set Markov Model (Tested — Not Yet Validated)';

  if (
    input.homeElo === undefined ||
    input.awayElo === undefined ||
    !Number.isFinite(input.homeElo) ||
    !Number.isFinite(input.awayElo)
  ) {
    return {
      sport: 'Table Tennis',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['No verified Table Tennis player Elo rating feed connected.'],
    };
  }

  const bestOf = input.bestOf ?? 5;
  const setsToWin = bestOf === 7 ? 4 : 3;
  const eloDiff = input.homeElo - input.awayElo;
  // 11-point sprints carry higher single-set variance (s=520)
  const pSet = Math.min(0.84, Math.max(0.16, 1 / (1 + Math.pow(10, -eloDiff / 520))));
  const qSet = 1 - pSet;

  const scoreProbs: Array<{ h: number; a: number; p: number }> = [];
  const comb = (n: number, k: number): number => {
    let res = 1;
    for (let i = 1; i <= k; i++) res = (res * (n - i + 1)) / i;
    return res;
  };
  for (let losses = 0; losses < setsToWin; losses++) {
    const ways = comb(setsToWin - 1 + losses, losses);
    scoreProbs.push({
      h: setsToWin,
      a: losses,
      p: ways * Math.pow(pSet, setsToWin) * Math.pow(qSet, losses),
    });
    scoreProbs.push({
      h: losses,
      a: setsToWin,
      p: ways * Math.pow(pSet, losses) * Math.pow(qSet, setsToWin),
    });
  }

  const pMatchHome = scoreProbs.filter((s) => s.h > s.a).reduce((acc, s) => acc + s.p, 0);
  const mkt = input.market.toLowerCase();
  const sel = input.selection.toLowerCase();
  let probability: number | null = null;

  if (mkt === 'match winner') {
    const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
    if (side) {
      const pair = buildBinaryComplement(pMatchHome, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = side === 'home' ? pair[0] : pair[1];
    }
  } else if (mkt === 'handicap') {
    const hcap = parseHalfSpread(input.selection, input.homeTeam, input.awayTeam);
    if (hcap && Math.abs(hcap.spread) <= setsToWin - 0.5) {
      const cover = scoreProbs
        .filter((s) => (hcap.side === 'home' ? s.h - s.a + hcap.spread : s.a - s.h + hcap.spread) > 0)
        .reduce((acc, s) => acc + s.p, 0);
      const pair = buildBinaryComplement(cover, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = pair[0];
    }
  } else if (mkt === 'set betting') {
    if (/win a set|to win a set/i.test(sel)) {
      const side = resolveSelectionSide(input.selection.replace(/to win a set|win a set/gi, ''), input.homeTeam, input.awayTeam);
      if (side) {
        const winZero = scoreProbs
          .filter((s) => (side === 'home' ? s.h === 0 : s.a === 0))
          .reduce((acc, s) => acc + s.p, 0);
        const pair = buildBinaryComplement(1 - winZero, { minProb: 0.05, maxProb: 0.95 });
        if (pair) probability = pair[0];
      }
    } else if (!/1st|2nd|first|second/i.test(sel)) {
      const exactSetMatch = sel.match(/(\d)\s*[-:]\s*(\d)/);
      if (exactSetMatch) {
        const found = scoreProbs.find(
          (s) => s.h === Number(exactSetMatch[1]) && s.a === Number(exactSetMatch[2])
        );
        if (found) probability = clampExactScoreProb(found.p);
      }
    }
  } else {
    const ouSets = parseHalfOverUnder(input.market, input.selection, ['sets']);
    if (ouSets && ouSets.unit === 'sets') {
      const pOver = scoreProbs
        .filter((s) => s.h + s.a > ouSets.line)
        .reduce((acc, s) => acc + s.p, 0);
      const pair = buildBinaryComplement(pOver, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = ouSets.dir === 'over' ? pair[0] : pair[1];
    }
  }

  if (probability !== null) {
    signals.push(
      `Table Tennis BO${bestOf} set Markov (Elo ${Math.round(input.homeElo)} vs ${Math.round(input.awayElo)}, pSet=${(pSet * 100).toFixed(1)}%) estimates ${(probability * 100).toFixed(1)}%.`
    );
  }
  risks.push('Table Tennis model is TESTED only (no live zero-cost Elo API connected); excluded from SportyBet Desk.');

  return {
    sport: 'Table Tennis',
    methodology,
    probability,
    hasSufficientStats: probability !== null,
    hasCompleteStats: false,
    hasMarketCoverage: probability !== null,
    signals,
    risks,
  };
}

// ======================== VOLLEYBALL MODEL ========================
export interface VolleyballModelInput {
  homeTeam: string;
  awayTeam: string;
  market: string;
  selection: string;
  homePointsPerSetFor?: number;
  homePointsPerSetAgainst?: number;
  awayPointsPerSetFor?: number;
  awayPointsPerSetAgainst?: number;
}

export function evaluateVolleyballModel(input: VolleyballModelInput): SportSpecificEvaluationResult {
  const signals: string[] = [];
  const risks: string[] = [];
  const methodology =
    'Volleyball 6-State Best-of-5 Set Markov & Point Mixture Model (Tested — Not Yet Validated)';

  const hasValidStats =
    input.homePointsPerSetFor !== undefined &&
    input.homePointsPerSetAgainst !== undefined &&
    input.awayPointsPerSetFor !== undefined &&
    input.awayPointsPerSetAgainst !== undefined &&
    Number.isFinite(input.homePointsPerSetFor) &&
    Number.isFinite(input.homePointsPerSetAgainst) &&
    Number.isFinite(input.awayPointsPerSetFor) &&
    Number.isFinite(input.awayPointsPerSetAgainst) &&
    input.homePointsPerSetFor >= 14 &&
    input.homePointsPerSetFor <= 40 &&
    input.awayPointsPerSetFor >= 14 &&
    input.awayPointsPerSetFor <= 40 &&
    input.homePointsPerSetAgainst >= 10 &&
    input.homePointsPerSetAgainst <= 40 &&
    input.awayPointsPerSetAgainst >= 10 &&
    input.awayPointsPerSetAgainst <= 40;

  if (!hasValidStats) {
    return {
      sport: 'Volleyball',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['Missing verified volleyball points-per-set scoring/conceded rates; fixture-only or goal proxies rejected.'],
    };
  }

  const hEdge = input.homePointsPerSetFor! - input.homePointsPerSetAgainst!;
  const aEdge = input.awayPointsPerSetFor! - input.awayPointsPerSetAgainst!;
  const netSetDiff = hEdge - aEdge + 0.14; // Calibrated +0.14 pt/set home court advantage (~52.8% equal BO5)
  const pSet25 = Math.min(0.86, Math.max(0.14, normalCdf(netSetDiff / 3.8)));
  const qSet25 = 1 - pSet25;
  // Deciding 5th set to 15 compresses edge vs 25-pt set
  const pSet15 = Math.min(0.8, Math.max(0.2, 0.5 + (pSet25 - 0.5) * 0.78));
  const qSet15 = 1 - pSet15;

  const states = [
    { h: 3, a: 0, p: Math.pow(pSet25, 3), meanPts: 136 },
    { h: 3, a: 1, p: 3 * Math.pow(pSet25, 3) * qSet25, meanPts: 179 },
    { h: 3, a: 2, p: 6 * Math.pow(pSet25, 2) * Math.pow(qSet25, 2) * pSet15, meanPts: 205 },
    { h: 2, a: 3, p: 6 * Math.pow(pSet25, 2) * Math.pow(qSet25, 2) * qSet15, meanPts: 205 },
    { h: 1, a: 3, p: 3 * pSet25 * Math.pow(qSet25, 3), meanPts: 179 },
    { h: 0, a: 3, p: Math.pow(qSet25, 3), meanPts: 136 },
  ];

  const pMatchHome = states[0].p + states[1].p + states[2].p;
  const mkt = input.market.toLowerCase();
  const sel = input.selection.toLowerCase();
  let probability: number | null = null;

  if (mkt === 'match winner') {
    const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
    if (side) {
      const pair = buildBinaryComplement(pMatchHome, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = side === 'home' ? pair[0] : pair[1];
    }
  } else if (mkt === 'handicap') {
    const hcap = parseHalfSpread(input.selection, input.homeTeam, input.awayTeam);
    if (hcap && Math.abs(hcap.spread) <= 2.5) {
      const cover = states
        .filter((s) => (hcap.side === 'home' ? s.h - s.a + hcap.spread : s.a - s.h + hcap.spread) > 0)
        .reduce((acc, s) => acc + s.p, 0);
      const pair = buildBinaryComplement(cover, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = pair[0];
    }
  } else if (mkt === 'set betting') {
    if (/win a set|to win a set/i.test(sel)) {
      const side = resolveSelectionSide(input.selection.replace(/to win a set|win a set/gi, ''), input.homeTeam, input.awayTeam);
      if (side) {
        const loseStraight = side === 'home' ? states[5].p : states[0].p;
        const pair = buildBinaryComplement(1 - loseStraight, { minProb: 0.05, maxProb: 0.95 });
        if (pair) probability = pair[0];
      }
    } else if (!/1st|2nd|first|second/i.test(sel)) {
      const exactSetMatch = sel.match(/(\d)\s*[-:]\s*(\d)/);
      if (exactSetMatch) {
        const found = states.find(
          (s) => s.h === Number(exactSetMatch[1]) && s.a === Number(exactSetMatch[2])
        );
        if (found) probability = clampExactScoreProb(found.p);
      }
    }
  } else {
    const ouSets = parseHalfOverUnder(input.market, input.selection, ['sets']);
    if (ouSets && ouSets.unit === 'sets') {
      const pOver = states
        .filter((s) => s.h + s.a > ouSets.line)
        .reduce((acc, s) => acc + s.p, 0);
      const pair = buildBinaryComplement(pOver, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = ouSets.dir === 'over' ? pair[0] : pair[1];
    } else {
      const ouPts = parseHalfOverUnder(input.market, input.selection, ['points']);
      if (ouPts && ouPts.line >= 100) {
        const pOverMix = states.reduce(
          (acc, s) => acc + s.p * normalCdf((s.meanPts - ouPts.line) / 11.5),
          0
        );
        const pair = buildBinaryComplement(pOverMix, { minProb: 0.05, maxProb: 0.95 });
        if (pair) probability = ouPts.dir === 'over' ? pair[0] : pair[1];
      }
    }
  }

  if (probability !== null) {
    signals.push(
      `Volleyball 6-state Markov set model (pSet25=${(pSet25 * 100).toFixed(1)}%, pSet15=${(pSet15 * 100).toFixed(1)}%) estimates ${(probability * 100).toFixed(1)}%.`
    );
  }
  risks.push('Volleyball model is TESTED only (no verified club stats API connected); excluded from SportyBet Desk.');

  return {
    sport: 'Volleyball',
    methodology,
    probability,
    hasSufficientStats: probability !== null,
    hasCompleteStats: false,
    hasMarketCoverage: probability !== null,
    signals,
    risks,
  };
}

// ======================== HANDBALL MODEL ========================
export interface HandballModelInput {
  homeTeam: string;
  awayTeam: string;
  market: string;
  selection: string;
  homeGf?: number;
  homeGa?: number;
  awayGf?: number;
  awayGa?: number;
}

export function evaluateHandballModel(input: HandballModelInput): SportSpecificEvaluationResult {
  const signals: string[] = [];
  const risks: string[] = [];
  const methodology =
    'Handball Overdispersed Scoring & Strength Distribution Model (Tested — Not Yet Validated)';

  const hasStats =
    input.homeGf !== undefined &&
    input.homeGa !== undefined &&
    input.awayGf !== undefined &&
    input.awayGa !== undefined &&
    Number.isFinite(input.homeGf) &&
    Number.isFinite(input.homeGa) &&
    Number.isFinite(input.awayGf) &&
    Number.isFinite(input.awayGa) &&
    input.homeGf >= 15 &&
    input.homeGf <= 50 &&
    input.awayGf >= 15 &&
    input.awayGf <= 50 &&
    input.homeGa >= 15 &&
    input.homeGa <= 50 &&
    input.awayGa >= 15 &&
    input.awayGa <= 50;

  if (!hasStats) {
    return {
      sport: 'Handball',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['Missing verified handball team attack/defense rates (15–45 goals/game scale required).'],
    };
  }

  const avg = 28.5;
  const muH = avg * (input.homeGf! / avg) * (input.awayGa! / avg) * 1.03;
  const muA = avg * (input.awayGf! / avg) * (input.homeGa! / avg) * 0.97;
  const muMargin = muH - muA;
  const muTotal = muH + muA;
  const sigmaMargin = 5.4;
  const sigmaTotal = 6.8;
  const sigmaTeam = 4.6;

  const rawDraw = Math.max(0.015, normalCdf((0.5 - muMargin) / sigmaMargin) - normalCdf((-0.5 - muMargin) / sigmaMargin));
  const rawHomeReg = Math.max(0.02, 1 - normalCdf((0.5 - muMargin) / sigmaMargin));
  const rawAwayReg = Math.max(0.02, normalCdf((-0.5 - muMargin) / sigmaMargin));
  const regSimplex = normalizeOutcomeDistribution(
    { home: rawHomeReg, draw: rawDraw, away: rawAwayReg },
    { minProb: 0.02, maxProb: 0.92 }
  );
  if (!regSimplex) {
    return {
      sport: 'Handball',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['Handball 1X2 outcome distribution failed simplex normalization check.'],
    };
  }
  const pDraw = regSimplex.draw;
  const pHomeReg = regSimplex.home;
  const pAwayReg = regSimplex.away;

  const mkt = input.market.toLowerCase();
  const sel = input.selection.toLowerCase();
  let probability: number | null = null;

  if (mkt === 'double chance') {
    if (sel.startsWith('1x') || sel.includes('home or draw')) probability = Number((pHomeReg + pDraw).toFixed(4));
    else if (sel.startsWith('x2') || sel.includes('draw or')) probability = Number((pAwayReg + pDraw).toFixed(4));
    else if (sel.startsWith('12') || sel.includes('home or away')) probability = Number((pHomeReg + pAwayReg).toFixed(4));
  } else if (mkt === 'draw no bet') {
    const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
    if (side && pHomeReg + pAwayReg > 0) {
      const pair = buildBinaryComplement(pHomeReg / (pHomeReg + pAwayReg), { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = side === 'home' ? pair[0] : pair[1];
    }
  } else if (mkt === 'match winner' || mkt === 'match result (1x2)') {
    if (sel.includes('draw')) {
      probability = pDraw;
    } else {
      const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
      if (side) probability = side === 'home' ? pHomeReg : pAwayReg;
    }
  } else if (mkt === 'handicap') {
    const hcap = parseHalfSpread(input.selection, input.homeTeam, input.awayTeam);
    if (hcap) {
      const expCover = (hcap.side === 'home' ? muMargin : -muMargin) + hcap.spread;
      const pair = buildBinaryComplement(normalCdf(expCover / sigmaMargin), { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = pair[0];
    }
  } else if (mkt === 'team total') {
    const tt = parseTeamTotalQuery(input.market, input.selection, input.homeTeam, input.awayTeam);
    if (tt) {
      const mean = tt.side === 'home' ? muH : muA;
      const pair = buildBinaryComplement(normalCdf((mean - tt.line) / sigmaTeam), { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = tt.dir === 'over' ? pair[0] : pair[1];
    }
  } else {
    const ou = parseHalfOverUnder(input.market, input.selection, ['goals']);
    if (ou) {
      const pair = buildBinaryComplement(normalCdf((muTotal - ou.line) / sigmaTotal), { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = ou.dir === 'over' ? pair[0] : pair[1];
    }
  }

  if (probability !== null) {
    signals.push(
      `Handball efficiency distribution (μH=${muH.toFixed(1)}, μA=${muA.toFixed(1)}, σm=${sigmaMargin}) estimates ${(probability * 100).toFixed(1)}%.`
    );
  }
  risks.push('Handball model is TESTED only (no live zero-cost goalkeeper/efficiency feed); excluded from SportyBet Desk.');

  return {
    sport: 'Handball',
    methodology,
    probability,
    hasSufficientStats: probability !== null,
    hasCompleteStats: false,
    hasMarketCoverage: probability !== null,
    signals,
    risks,
  };
}

// ======================== BASEBALL MODEL ========================
export interface BaseballModelInput {
  homeTeam: string;
  awayTeam: string;
  market: string;
  selection: string;
  homeRunsFor?: number;
  homeRunsAgainst?: number;
  awayRunsFor?: number;
  awayRunsAgainst?: number;
  homePitcherEra?: number;
  awayPitcherEra?: number;
  homePitcherEraSource?: string;
  awayPitcherEraSource?: string;
  pitcherEraUpdatedAt?: string | null;
}

export function evaluateBaseballModel(input: BaseballModelInput): SportSpecificEvaluationResult {
  const signals: string[] = [];
  const risks: string[] = [];
  const dataSourceNotes: string[] = [];
  const methodology =
    'Baseball Starting-Pitcher & Negative Binomial Run Distribution Model (Tested — Not Yet Validated)';

  const hasTeamRuns =
    input.homeRunsFor !== undefined &&
    input.homeRunsAgainst !== undefined &&
    input.awayRunsFor !== undefined &&
    input.awayRunsAgainst !== undefined &&
    Number.isFinite(input.homeRunsFor) &&
    Number.isFinite(input.homeRunsAgainst) &&
    Number.isFinite(input.awayRunsFor) &&
    Number.isFinite(input.awayRunsAgainst) &&
    input.homeRunsFor >= 1.5 &&
    input.homeRunsFor <= 15 &&
    input.awayRunsFor >= 1.5 &&
    input.awayRunsFor <= 15 &&
    input.homeRunsAgainst >= 1.5 &&
    input.homeRunsAgainst <= 15 &&
    input.awayRunsAgainst >= 1.5 &&
    input.awayRunsAgainst <= 15;

  if (!hasTeamRuns) {
    return {
      sport: 'Baseball',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['Missing verified baseball team runs-scored/runs-allowed per game.'],
      dataSourceNotes: ['Team run averages missing or outside realistic bounds (1.5–15.0 R/G).'],
      hasMeasuredStarterOrLineupData: false,
    };
  }

  const avgRuns = 4.45;
  let muH = avgRuns * (input.homeRunsFor! / avgRuns) * (input.awayRunsAgainst! / avgRuns) * 1.04;
  let muA = avgRuns * (input.awayRunsFor! / avgRuns) * (input.homeRunsAgainst! / avgRuns) * 0.97;

  const hasAwayStarter =
    input.awayPitcherEra !== undefined &&
    Number.isFinite(input.awayPitcherEra) &&
    input.awayPitcherEra > 0 &&
    input.awayPitcherEra < 20;
  const hasHomeStarter =
    input.homePitcherEra !== undefined &&
    Number.isFinite(input.homePitcherEra) &&
    input.homePitcherEra > 0 &&
    input.homePitcherEra < 20;

  if (hasAwayStarter) {
    muH *= Math.max(0.65, Math.min(1.4, 1 + (input.awayPitcherEra! - 4.15) * 0.085));
    dataSourceNotes.push(
      `Away starter ERA=${input.awayPitcherEra!.toFixed(2)} (source: ${input.awayPitcherEraSource ?? 'verified feed'}${input.pitcherEraUpdatedAt ? `, updated ${input.pitcherEraUpdatedAt}` : ''})`
    );
  }
  if (hasHomeStarter) {
    muA *= Math.max(0.65, Math.min(1.4, 1 + (input.homePitcherEra! - 4.15) * 0.085));
    dataSourceNotes.push(
      `Home starter ERA=${input.homePitcherEra!.toFixed(2)} (source: ${input.homePitcherEraSource ?? 'verified feed'}${input.pitcherEraUpdatedAt ? `, updated ${input.pitcherEraUpdatedAt}` : ''})`
    );
  }

  muH = Math.min(9.5, Math.max(1.8, muH));
  muA = Math.min(9.2, Math.max(1.8, muA));

  // Negative binomial r=4.2 captures multi-run inning cluster overdispersion
  const r = 4.2;
  const maxR = 18;
  const pH = Array.from({ length: maxR + 1 }, (_, i) => negativeBinomialPmf(muH, r, i));
  const pA = Array.from({ length: maxR + 1 }, (_, i) => negativeBinomialPmf(muA, r, i));

  let regH = 0;
  let tie = 0;
  let regA = 0;
  let mass = 0;
  const marginDist = new Map<number, number>();
  const totalDist = new Map<number, number>();

  for (let h = 0; h <= maxR; h++) {
    for (let a = 0; a <= maxR; a++) {
      const cell = pH[h] * pA[a];
      mass += cell;
      if (h > a) regH += cell;
      else if (h === a) tie += cell;
      else regA += cell;
      marginDist.set(h - a, (marginDist.get(h - a) ?? 0) + cell);
      totalDist.set(h + a, (totalDist.get(h + a) ?? 0) + cell);
    }
  }
  const norm = mass > 0 ? mass : 1;
  regH /= norm;
  tie /= norm;
  regA /= norm;

  // Extra-innings runner rule mildly favors home walk-off + stronger batting/pitching team
  const baseShare = regH + regA > 0 ? regH / (regH + regA) : 0.5;
  const extraHomeShare = Math.min(0.68, Math.max(0.36, 0.52 + (baseShare - 0.5) * 0.3));
  const pMlHome = regH + tie * extraHomeShare;

  const mkt = input.market.toLowerCase();
  let probability: number | null = null;

  if (mkt === 'match winner') {
    const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
    if (side) {
      const pair = buildBinaryComplement(pMlHome, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = side === 'home' ? pair[0] : pair[1];
    }
  } else if (mkt === 'handicap') {
    const hcap = parseHalfSpread(input.selection, input.homeTeam, input.awayTeam);
    if (hcap) {
      let cover = 0;
      for (const [diff, p] of marginDist.entries()) {
        if (diff === 0) {
          // Tie settled by extra innings: ~76% finish by 1 run, ~24% by 2+ (home walk-off HR / away top-inning rally)
          const pFrac = p / norm;
          const margin1H = pFrac * extraHomeShare * 0.76;
          const margin2H = pFrac * extraHomeShare * 0.24;
          const margin1A = pFrac * (1 - extraHomeShare) * 0.76;
          const margin2A = pFrac * (1 - extraHomeShare) * 0.24;
          if ((hcap.side === 'home' ? 1 : -1) + hcap.spread > 0) cover += margin1H;
          if ((hcap.side === 'home' ? 2 : -2) + hcap.spread > 0) cover += margin2H;
          if ((hcap.side === 'away' ? 1 : -1) + hcap.spread > 0) cover += margin1A;
          if ((hcap.side === 'away' ? 2 : -2) + hcap.spread > 0) cover += margin2A;
        } else {
          const adj = hcap.side === 'home' ? diff + hcap.spread : -diff + hcap.spread;
          if (adj > 0) cover += p / norm;
        }
      }
      const pair = buildBinaryComplement(cover, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = pair[0];
    }
  } else if (mkt === 'team total') {
    const tt = parseTeamTotalQuery(input.market, input.selection, input.homeTeam, input.awayTeam);
    if (tt) {
      const mu = tt.side === 'home' ? muH : muA;
      let pUnder = 0;
      for (let runs = 0; runs <= Math.floor(tt.line); runs++) pUnder += negativeBinomialPmf(mu, r, runs);
      const pair = buildBinaryComplement(pUnder, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = tt.dir === 'over' ? pair[1] : pair[0];
    }
  } else {
    const ou = parseHalfOverUnder(input.market, input.selection, ['runs', 'goals']);
    if (ou) {
      let pOver = 0;
      for (const [tot, p] of totalDist.entries()) {
        // Extra innings guarantees at least 1 additional run beyond tie total
        if (tot > ou.line) pOver += p / norm;
      }
      pOver += tie * 0.28; // modest boost when tied games go to extras near the line
      const pair = buildBinaryComplement(Math.min(1, Math.max(0, pOver)), { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = ou.dir === 'over' ? pair[0] : pair[1];
    }
  }

  if (probability !== null) {
    signals.push(
      `Baseball Negative Binomial (μH=${muH.toFixed(2)}, μA=${muA.toFixed(2)}, r=${r}) estimates ${(probability * 100).toFixed(1)}%.`
    );
  }
  const hasBothStarters = hasHomeStarter && hasAwayStarter;
  if (!hasBothStarters) {
    dataSourceNotes.push(
      'Starting pitcher ERA missing/unconfirmed; model falls back to team season run averages without measured starter performance.'
    );
    risks.push('Confirmed starting pitcher ERA unavailable; team-level bullpen/rotation averages used.');
  }
  risks.push('Baseball model is TESTED only (bullpen/lineup splits absent); excluded from SportyBet Desk.');

  return {
    sport: 'Baseball',
    methodology,
    probability,
    hasSufficientStats: probability !== null,
    hasCompleteStats: false,
    hasMarketCoverage: probability !== null,
    signals,
    risks,
    dataSourceNotes,
    hasMeasuredStarterOrLineupData: hasBothStarters,
  };
}

// ======================== RUGBY MODEL ========================
export interface RugbyModelInput {
  homeTeam: string;
  awayTeam: string;
  market: string;
  selection: string;
  homePf?: number;
  homePa?: number;
  awayPf?: number;
  awayPa?: number;
}

export function evaluateRugbyModel(input: RugbyModelInput): SportSpecificEvaluationResult {
  const signals: string[] = [];
  const risks: string[] = [];
  const methodology =
    'Rugby Cluster-Scoring Efficiency & Margin Distribution Model (Tested — Not Yet Validated)';

  const hasStats =
    input.homePf !== undefined &&
    input.homePa !== undefined &&
    input.awayPf !== undefined &&
    input.awayPa !== undefined &&
    Number.isFinite(input.homePf) &&
    Number.isFinite(input.homePa) &&
    Number.isFinite(input.awayPf) &&
    Number.isFinite(input.awayPa) &&
    input.homePf >= 8 &&
    input.homePf <= 75 &&
    input.awayPf >= 8 &&
    input.awayPf <= 75 &&
    input.homePa >= 5 &&
    input.homePa <= 75 &&
    input.awayPa >= 5 &&
    input.awayPa <= 75;

  if (!hasStats) {
    return {
      sport: 'Rugby',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['Missing verified rugby points-for/points-against averages (>= 8 pts/match scale).'],
    };
  }

  const avg = 22.5;
  const muH = avg * (input.homePf! / avg) * (input.awayPa! / avg) * 1.07;
  const muA = avg * (input.awayPf! / avg) * (input.homePa! / avg) * 0.94;
  const muMargin = muH - muA;
  const muTotal = muH + muA;
  const sigmaMargin = 13.8;
  const sigmaTotal = 15.6;
  const sigmaTeam = 10.6;

  const rawDraw = Math.max(0.012, normalCdf((0.5 - muMargin) / sigmaMargin) - normalCdf((-0.5 - muMargin) / sigmaMargin));
  const rawHomeReg = Math.max(0.02, 1 - normalCdf((0.5 - muMargin) / sigmaMargin));
  const rawAwayReg = Math.max(0.02, normalCdf((-0.5 - muMargin) / sigmaMargin));
  const regSimplex = normalizeOutcomeDistribution(
    { home: rawHomeReg, draw: rawDraw, away: rawAwayReg },
    { minProb: 0.02, maxProb: 0.92 }
  );
  if (!regSimplex) {
    return {
      sport: 'Rugby',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['Rugby 1X2 outcome distribution failed simplex normalization check.'],
    };
  }
  const pDraw = regSimplex.draw;
  const pHomeReg = regSimplex.home;
  const pAwayReg = regSimplex.away;

  const mkt = input.market.toLowerCase();
  const sel = input.selection.toLowerCase();
  let probability: number | null = null;

  if (mkt === 'double chance') {
    if (sel.startsWith('1x') || sel.includes('home or draw')) probability = Number((pHomeReg + pDraw).toFixed(4));
    else if (sel.startsWith('x2') || sel.includes('draw or')) probability = Number((pAwayReg + pDraw).toFixed(4));
    else if (sel.startsWith('12') || sel.includes('home or away')) probability = Number((pHomeReg + pAwayReg).toFixed(4));
  } else if (mkt === 'draw no bet') {
    const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
    if (side && pHomeReg + pAwayReg > 0) {
      const pair = buildBinaryComplement(pHomeReg / (pHomeReg + pAwayReg), { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = side === 'home' ? pair[0] : pair[1];
    }
  } else if (mkt === 'match winner' || mkt === 'match result (1x2)') {
    if (sel.includes('draw')) probability = pDraw;
    else {
      const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
      if (side) probability = side === 'home' ? pHomeReg : pAwayReg;
    }
  } else if (mkt === 'handicap') {
    const hcap = parseHalfSpread(input.selection, input.homeTeam, input.awayTeam);
    if (hcap) {
      const expCover = (hcap.side === 'home' ? muMargin : -muMargin) + hcap.spread;
      const pair = buildBinaryComplement(normalCdf(expCover / sigmaMargin), { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = pair[0];
    }
  } else if (mkt === 'team total') {
    const tt = parseTeamTotalQuery(input.market, input.selection, input.homeTeam, input.awayTeam);
    if (tt) {
      const mean = tt.side === 'home' ? muH : muA;
      const pair = buildBinaryComplement(normalCdf((mean - tt.line) / sigmaTeam), { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = tt.dir === 'over' ? pair[0] : pair[1];
    }
  } else {
    const ou = parseHalfOverUnder(input.market, input.selection, ['points']);
    if (ou) {
      const pair = buildBinaryComplement(normalCdf((muTotal - ou.line) / sigmaTotal), { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = ou.dir === 'over' ? pair[0] : pair[1];
    }
  }

  if (probability !== null) {
    signals.push(
      `Rugby cluster-scoring distribution (μH=${muH.toFixed(1)}, μA=${muA.toFixed(1)}, σm=${sigmaMargin}) estimates ${(probability * 100).toFixed(1)}%.`
    );
  }
  risks.push('Rugby model is TESTED only (no live zero-cost standings/squad feed); excluded from SportyBet Desk.');

  return {
    sport: 'Rugby',
    methodology,
    probability,
    hasSufficientStats: probability !== null,
    hasCompleteStats: false,
    hasMarketCoverage: probability !== null,
    signals,
    risks,
  };
}

// ======================== FIELD HOCKEY MODEL ========================
export interface FieldHockeyModelInput {
  homeTeam: string;
  awayTeam: string;
  market: string;
  selection: string;
  homeGf?: number;
  homeGa?: number;
  awayGf?: number;
  awayGa?: number;
}

export function evaluateFieldHockeyModel(input: FieldHockeyModelInput): SportSpecificEvaluationResult {
  const signals: string[] = [];
  const risks: string[] = [];
  const methodology =
    'Field Hockey 60-Minute Regulation Bivariate Poisson Model (Tested — Not Yet Validated)';

  const hasStats =
    input.homeGf !== undefined &&
    input.homeGa !== undefined &&
    input.awayGf !== undefined &&
    input.awayGa !== undefined &&
    Number.isFinite(input.homeGf) &&
    Number.isFinite(input.homeGa) &&
    Number.isFinite(input.awayGf) &&
    Number.isFinite(input.awayGa) &&
    input.homeGf >= 0.3 &&
    input.homeGf <= 12 &&
    input.awayGf >= 0.3 &&
    input.awayGf <= 12 &&
    input.homeGa >= 0.2 &&
    input.homeGa <= 12 &&
    input.awayGa >= 0.2 &&
    input.awayGa <= 12;

  if (!hasStats) {
    return {
      sport: 'Field Hockey',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['Missing verified field hockey goals-for/goals-against statistics.'],
    };
  }

  const avg = 2.45;
  const lambdaH = Math.min(6.0, Math.max(0.4, avg * (input.homeGf! / avg) * (input.awayGa! / avg) * 1.05));
  const lambdaA = Math.min(5.8, Math.max(0.4, avg * (input.awayGf! / avg) * (input.homeGa! / avg) * 0.95));

  const maxG = 10;
  const pH = Array.from({ length: maxG + 1 }, (_, i) => poissonPmf(lambdaH, i));
  const pA = Array.from({ length: maxG + 1 }, (_, i) => poissonPmf(lambdaA, i));

  let homeReg = 0;
  let drawReg = 0;
  let awayReg = 0;
  let mass = 0;
  const marginDist = new Map<number, number>();
  const totalDist = new Map<number, number>();

  for (let h = 0; h <= maxG; h++) {
    for (let a = 0; a <= maxG; a++) {
      const cell = pH[h] * pA[a];
      mass += cell;
      if (h > a) homeReg += cell;
      else if (h === a) drawReg += cell;
      else awayReg += cell;
      marginDist.set(h - a, (marginDist.get(h - a) ?? 0) + cell);
      totalDist.set(h + a, (totalDist.get(h + a) ?? 0) + cell);
    }
  }
  const norm = mass > 0 ? mass : 1;
  const regSimplex = normalizeOutcomeDistribution(
    { home: homeReg / norm, draw: drawReg / norm, away: awayReg / norm },
    { minProb: 0.03, maxProb: 0.92 }
  );
  if (!regSimplex) {
    return {
      sport: 'Field Hockey',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['Field Hockey 1X2 outcome distribution failed simplex normalization check.'],
    };
  }
  const pHomeReg = regSimplex.home;
  const pDrawReg = regSimplex.draw;
  const pAwayReg = regSimplex.away;

  const mkt = input.market.toLowerCase();
  const sel = input.selection.toLowerCase();
  let probability: number | null = null;

  if (mkt === 'double chance') {
    if (sel.startsWith('1x') || sel.includes('home or draw')) probability = Number((pHomeReg + pDrawReg).toFixed(4));
    else if (sel.startsWith('x2') || sel.includes('draw or')) probability = Number((pAwayReg + pDrawReg).toFixed(4));
    else if (sel.startsWith('12') || sel.includes('home or away')) probability = Number((pHomeReg + pAwayReg).toFixed(4));
  } else if (mkt === 'draw no bet') {
    const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
    if (side && pHomeReg + pAwayReg > 0) {
      const pair = buildBinaryComplement(pHomeReg / (pHomeReg + pAwayReg), { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = side === 'home' ? pair[0] : pair[1];
    }
  } else if (mkt === 'match winner' || mkt === 'match result (1x2)') {
    if (sel.includes('draw')) probability = pDrawReg;
    else {
      const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
      if (side) probability = side === 'home' ? pHomeReg : pAwayReg;
    }
  } else if (mkt === 'handicap') {
    const hcap = parseHalfSpread(input.selection, input.homeTeam, input.awayTeam);
    if (hcap) {
      let cover = 0;
      for (const [diff, p] of marginDist.entries()) {
        const adj = hcap.side === 'home' ? diff + hcap.spread : -diff + hcap.spread;
        if (adj > 0) cover += p / norm;
      }
      const pair = buildBinaryComplement(cover, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = pair[0];
    }
  } else if (mkt === 'team total') {
    const tt = parseTeamTotalQuery(input.market, input.selection, input.homeTeam, input.awayTeam);
    if (tt) {
      const lam = tt.side === 'home' ? lambdaH : lambdaA;
      let pUnder = 0;
      for (let g = 0; g <= Math.floor(tt.line); g++) pUnder += poissonPmf(lam, g);
      const pair = buildBinaryComplement(pUnder, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = tt.dir === 'over' ? pair[1] : pair[0];
    }
  } else {
    const ou = parseHalfOverUnder(input.market, input.selection, ['goals']);
    if (ou) {
      let pOver = 0;
      for (const [tot, p] of totalDist.entries()) {
        if (tot > ou.line) pOver += p / norm;
      }
      const pair = buildBinaryComplement(pOver, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = ou.dir === 'over' ? pair[0] : pair[1];
    }
  }

  if (probability !== null) {
    signals.push(
      `Field Hockey 60m Poisson (λH=${lambdaH.toFixed(2)}, λA=${lambdaA.toFixed(2)}) estimates ${(probability * 100).toFixed(1)}%.`
    );
  }
  risks.push('Field Hockey model is TESTED only (no live zero-cost league feed connected); excluded from SportyBet Desk.');

  return {
    sport: 'Field Hockey',
    methodology,
    probability,
    hasSufficientStats: probability !== null,
    hasCompleteStats: false,
    hasMarketCoverage: probability !== null,
    signals,
    risks,
  };
}

// ======================== ESPORTS MODEL ========================
export interface EsportsModelInput {
  competition: string;
  homeTeam: string;
  awayTeam: string;
  market: string;
  selection: string;
  gameTitle?: 'dota2' | 'cs2' | 'lol' | 'valorant' | 'esports';
  homeElo?: number;
  awayElo?: number;
  bestOf?: 1 | 3 | 5;
}

export function evaluateEsportsModel(input: EsportsModelInput): SportSpecificEvaluationResult {
  const signals: string[] = [];
  const risks: string[] = [];
  const methodology =
    'Esports Game-Specific Elo & BO1/BO3/BO5 Map Series Model (Tested — Not Yet Validated)';

  if (
    input.homeElo === undefined ||
    input.awayElo === undefined ||
    !Number.isFinite(input.homeElo) ||
    !Number.isFinite(input.awayElo)
  ) {
    return {
      sport: 'Esports',
      methodology,
      probability: null,
      hasSufficientStats: false,
      hasCompleteStats: false,
      hasMarketCoverage: false,
      signals,
      risks: ['No verified game-specific team Elo ratings found for both esports rosters.'],
    };
  }

  const combined = `${input.gameTitle ?? ''} ${input.competition}`.toLowerCase();
  const title: 'dota2' | 'cs2' | 'lol' | 'valorant' | 'esports' = /dota/.test(combined)
    ? 'dota2'
    : /cs2|counter[- ]strike|cs:go/.test(combined)
      ? 'cs2'
      : /league of legends|\blol\b|lck|lpl|lec/.test(combined)
        ? 'lol'
        : /valorant|vct/.test(combined)
          ? 'valorant'
          : 'esports';

  const scale =
    title === 'lol' ? 360 : title === 'dota2' || title === 'valorant' ? 380 : title === 'cs2' ? 400 : 390;

  const eloDiff = input.homeElo - input.awayElo;
  const pMap = Math.min(0.88, Math.max(0.12, 1 / (1 + Math.pow(10, -eloDiff / scale))));
  const qMap = 1 - pMap;

  const bestOf = input.bestOf ?? 3;
  const mapsToWin = bestOf === 1 ? 1 : bestOf === 5 ? 3 : 2;
  const comb = (n: number, k: number): number => {
    let res = 1;
    for (let i = 1; i <= k; i++) res = (res * (n - i + 1)) / i;
    return res;
  };
  const scoreProbs: Array<{ h: number; a: number; p: number }> = [];
  for (let losses = 0; losses < mapsToWin; losses++) {
    const ways = comb(mapsToWin - 1 + losses, losses);
    scoreProbs.push({ h: mapsToWin, a: losses, p: ways * Math.pow(pMap, mapsToWin) * Math.pow(qMap, losses) });
    scoreProbs.push({ h: losses, a: mapsToWin, p: ways * Math.pow(pMap, losses) * Math.pow(qMap, mapsToWin) });
  }

  const pMatchHome = scoreProbs.filter((s) => s.h > s.a).reduce((acc, s) => acc + s.p, 0);
  const mkt = input.market.toLowerCase();
  const sel = input.selection.toLowerCase();
  let probability: number | null = null;

  if (mkt === 'match winner') {
    const side = resolveSelectionSide(input.selection, input.homeTeam, input.awayTeam);
    if (side) {
      const pair = buildBinaryComplement(pMatchHome, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = side === 'home' ? pair[0] : pair[1];
    }
  } else if (mkt === 'handicap' && bestOf >= 3) {
    const hcap = parseHalfSpread(input.selection, input.homeTeam, input.awayTeam);
    if (hcap && Math.abs(hcap.spread) <= mapsToWin - 0.5) {
      const cover = scoreProbs
        .filter((s) => (hcap.side === 'home' ? s.h - s.a + hcap.spread : s.a - s.h + hcap.spread) > 0)
        .reduce((acc, s) => acc + s.p, 0);
      const pair = buildBinaryComplement(cover, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = pair[0];
    }
  } else if (mkt === 'map betting' || mkt === 'set betting') {
    if (/win a map|to win a map|win 1 map/i.test(sel)) {
      const side = resolveSelectionSide(input.selection.replace(/to win a map|win a map|win 1 map/gi, ''), input.homeTeam, input.awayTeam);
      if (side) {
        const winZero = scoreProbs
          .filter((s) => (side === 'home' ? s.h === 0 : s.a === 0))
          .reduce((acc, s) => acc + s.p, 0);
        const pair = buildBinaryComplement(1 - winZero, { minProb: 0.05, maxProb: 0.95 });
        if (pair) probability = pair[0];
      }
    } else if (!/1st|2nd|3rd|first|second|map\s*\d+/i.test(sel)) {
      const exactMap = sel.match(/(\d)\s*[-:]\s*(\d)/);
      if (exactMap) {
        const found = scoreProbs.find(
          (s) => s.h === Number(exactMap[1]) && s.a === Number(exactMap[2])
        );
        if (found) probability = clampExactScoreProb(found.p);
      }
    }
  } else {
    const ouMaps = parseHalfOverUnder(input.market, input.selection, ['maps', 'sets']);
    if (ouMaps && (ouMaps.unit === 'maps' || ouMaps.unit === 'sets') && bestOf >= 3) {
      const pOver = scoreProbs
        .filter((s) => s.h + s.a > ouMaps.line)
        .reduce((acc, s) => acc + s.p, 0);
      const pair = buildBinaryComplement(pOver, { minProb: 0.05, maxProb: 0.95 });
      if (pair) probability = ouMaps.dir === 'over' ? pair[0] : pair[1];
    }
  }

  if (probability !== null) {
    signals.push(
      `Esports ${title.toUpperCase()} BO${bestOf} model (Elo ${Math.round(input.homeElo)} vs ${Math.round(input.awayElo)}, pMap=${(pMap * 100).toFixed(1)}%) estimates ${(probability * 100).toFixed(1)}%.`
    );
  }
  risks.push('Esports model is TESTED only (patch meta & stand-in roster risks unmodelled); excluded from SportyBet Desk.');

  return {
    sport: 'Esports',
    methodology,
    probability,
    hasSufficientStats: probability !== null,
    hasCompleteStats: false,
    hasMarketCoverage: probability !== null,
    signals,
    risks,
  };
}
