import type {
  DataQualityLevel,
  ModelEvaluationMetadata,
} from '../../src/types/prediction';
import type { DeduplicatedCandidate } from '../collectors/deduplicator';
import {
  auditMarketSettlementSupport,
  isPeriodMarket,
  resolveSelectionSide,
} from '../logic/marketMath';
import {
  buildBinaryComplement,
  normalizeOutcomeDistribution,
  normalizeScorelineMatrix,
  separateProbabilitySources,
  validateProbability,
} from '../logic/probabilityValidation';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import type { ExternalFixtureResearch } from './externalResearch';
import {
  getEffectiveSportValidationStatus,
  getSportCoverageSpec,
  isCompetitionSupportedForSport,
  isDeskPublicationAllowedForStatus,
  isMarketSupportedForSport,
  type ModelValidationStatus,
} from './modelCoverageMatrix';
import {
  computeFootballHandicapProb,
  evaluateBaseballModel,
  evaluateBasketballModel,
  evaluateEsportsModel,
  evaluateFieldHockeyModel,
  evaluateHandballModel,
  evaluateIceHockeyModel,
  evaluateRugbyModel,
  evaluateTableTennisModel,
  evaluateTennisModel,
  evaluateVolleyballModel,
  normalCdf,
  type SportSpecificEvaluationResult,
} from './sportModels';

export interface PoissonMarketMatrix {
  lambdaHome: number;
  lambdaAway: number;
  homeWin: number;
  draw: number;
  awayWin: number;
  dc1X: number;
  dcX2: number;
  dc12: number;
  over05: number;
  under05: number;
  over15: number;
  under15: number;
  over25: number;
  under25: number;
  over35: number;
  under35: number;
  bttsYes: number;
  bttsNo: number;
  scorelineProbabilities: Record<string, number>;
}

export interface EvaluatedMarketOption {
  market: string;
  selection: string;
  estimatedProbability: number;
  odds: number | null;
  expectedValue: number | null;
  riskAdjustedScore: number;
  isSourceProposed: boolean;
  note: string;
}

export interface Stage4QuantitativeMetrics {
  pRaw: number | null;
  pCons: number | null;
  pPrior: number;
  shrinkageWeight: number;
  dataQualityScore: number;
  modelReliability: number;
  divergenceDelta: number | null;
  divergenceFlagged: boolean;
  evRaw: number | null;
  evCons: number | null;
  uncertaintyLow: number | null;
  uncertaintyHigh: number | null;
}

export interface QuantModelEvaluation {
  estimatedProbability: number;
  evidenceStrength: number;
  hasCompleteStatisticalData: boolean;
  hasMarketModelCoverage: boolean;
  validationStatus: ModelValidationStatus;
  isModelValidated: boolean;
  marketImpliedFair: number | null;
  marketConflictDetected: boolean;
  methodology: string;
  signals: string[];
  risks: string[];
  externalSignalsUsed: string[];
  poissonMatrix?: PoissonMarketMatrix;
  alternativeOptions: EvaluatedMarketOption[];
  modelEvaluation: ModelEvaluationMetadata;
  stage4Quant?: Stage4QuantitativeMetrics;
}

function poissonPmf(lambda: number, k: number): number {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  let fact = 1;
  for (let i = 2; i <= k; i++) fact *= i;
  return (Math.exp(-lambda) * Math.pow(lambda, k)) / fact;
}

export function computeFootballPoissonMatrix(
  lambdaHomeRaw: number,
  lambdaAwayRaw: number
): PoissonMarketMatrix {
  const lambdaHome = Math.min(3.9, Math.max(0.22, lambdaHomeRaw));
  const lambdaAway = Math.min(3.7, Math.max(0.2, lambdaAwayRaw));

  const maxGoals = 9;
  const pH: number[] = [];
  const pA: number[] = [];
  for (let i = 0; i <= maxGoals; i++) {
    pH.push(poissonPmf(lambdaHome, i));
    pA.push(poissonPmf(lambdaAway, i));
  }

  let rawHomeWin = 0;
  let rawDraw = 0;
  let rawAwayWin = 0;
  let rawOver05 = 0;
  let rawOver15 = 0;
  let rawOver25 = 0;
  let rawOver35 = 0;
  let rawBttsYes = 0;
  let totalMass = 0;

  const rawGrid: number[][] = Array.from({ length: maxGoals + 1 }, () =>
    new Array<number>(maxGoals + 1).fill(0)
  );

  for (let h = 0; h <= maxGoals; h++) {
    for (let a = 0; a <= maxGoals; a++) {
      let cell = pH[h] * pA[a];
      // Dixon-Coles low-score correlation adjustment for 0-0, 1-0, 0-1, 1-1
      const rho = -0.06;
      if (h === 0 && a === 0) cell *= 1 - lambdaHome * lambdaAway * rho;
      else if (h === 1 && a === 0) cell *= 1 + lambdaAway * rho;
      else if (h === 0 && a === 1) cell *= 1 + lambdaHome * rho;
      else if (h === 1 && a === 1) cell *= 1 - rho;

      cell = Math.max(0, cell);
      rawGrid[h][a] = cell;
      totalMass += cell;

      if (h > a) rawHomeWin += cell;
      else if (h === a) rawDraw += cell;
      else rawAwayWin += cell;

      const sum = h + a;
      if (sum >= 1) rawOver05 += cell;
      if (sum >= 2) rawOver15 += cell;
      if (sum >= 3) rawOver25 += cell;
      if (sum >= 4) rawOver35 += cell;
      if (h >= 1 && a >= 1) rawBttsYes += cell;
    }
  }

  const norm = totalMass > 0 ? totalMass : 1;
  const simplex1X2 = normalizeOutcomeDistribution(
    {
      homeWin: rawHomeWin / norm,
      draw: rawDraw / norm,
      awayWin: rawAwayWin / norm,
    },
    { minProb: 0.03, maxProb: 0.93, decimals: 4 }
  ) ?? { homeWin: 0.4, draw: 0.28, awayWin: 0.32 };

  const [over15, under15] = buildBinaryComplement(rawOver15 / norm, {
    minProb: 0.03,
    maxProb: 0.97,
    decimals: 4,
  }) ?? [0.7, 0.3];
  const [over25, under25] = buildBinaryComplement(rawOver25 / norm, {
    minProb: 0.03,
    maxProb: 0.97,
    decimals: 4,
  }) ?? [0.5, 0.5];
  const [over35, under35] = buildBinaryComplement(rawOver35 / norm, {
    minProb: 0.03,
    maxProb: 0.97,
    decimals: 4,
  }) ?? [0.28, 0.72];
  const [bttsYes, bttsNo] = buildBinaryComplement(rawBttsYes / norm, {
    minProb: 0.03,
    maxProb: 0.97,
    decimals: 4,
  }) ?? [0.5, 0.5];

  const [over05, under05] = buildBinaryComplement(rawOver05 / norm, {
    minProb: 0.02,
    maxProb: 0.98,
    decimals: 4,
  }) ?? [0.92, 0.08];

  const normalizedGrid = normalizeScorelineMatrix(rawGrid, 6);
  const scorelineProbabilities: Record<string, number> = {};
  if (normalizedGrid) {
    for (let h = 0; h <= maxGoals; h++) {
      for (let a = 0; a <= maxGoals; a++) {
        scorelineProbabilities[`${h}-${a}`] = normalizedGrid.matrix[h][a];
      }
    }
  }

  return {
    lambdaHome: Number(lambdaHome.toFixed(2)),
    lambdaAway: Number(lambdaAway.toFixed(2)),
    homeWin: simplex1X2.homeWin,
    draw: simplex1X2.draw,
    awayWin: simplex1X2.awayWin,
    dc1X: Number((simplex1X2.homeWin + simplex1X2.draw).toFixed(4)),
    dcX2: Number((simplex1X2.draw + simplex1X2.awayWin).toFixed(4)),
    dc12: Number((simplex1X2.homeWin + simplex1X2.awayWin).toFixed(4)),
    over05,
    under05,
    over15,
    under15,
    over25,
    under25,
    over35,
    under35,
    bttsYes,
    bttsNo,
    scorelineProbabilities,
  };
}

export function getCorrectScoreProbability(
  matrix: PoissonMarketMatrix,
  selection: string
): number | null {
  const m = selection.match(/\b(\d{1,2})\s*[-:]\s*(\d{1,2})\b/);
  if (!m) return null;
  const h = Number(m[1]);
  const a = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(a) || h < 0 || h > 9 || a < 0 || a > 9) {
    return null;
  }
  const p = matrix.scorelineProbabilities[`${h}-${a}`];
  return typeof p === 'number' && Number.isFinite(p) ? p : null;
}

export function scoreFormArray(form?: string[]): number | null {
  if (!form || form.length === 0) return null;
  let pts = 0;
  let wSum = 0;
  // Weight more recent matches higher (most recent at end of form string)
  for (let i = 0; i < form.length; i++) {
    const r = form[i];
    const w = 1 + i * 0.15;
    wSum += w;
    if (r === 'W') pts += 1 * w;
    else if (r === 'D') pts += 0.42 * w;
  }
  return wSum > 0 ? pts / wSum : null;
}

function estimateFootballStrengths(
  cand: DeduplicatedCandidate,
  research?: ExternalFixtureResearch
): {
  lambdaHome: number;
  lambdaAway: number;
  eloHomeWinProb: number | null;
  hasEmpiricalTeamStats: boolean;
  sourcesNote: string[];
} {
  const notes: string[] = [];
  let lambdaHome = 1.42;
  let lambdaAway = 1.12;
  let eloHomeWinProb: number | null = null;
  let hasEmpiricalTeamStats = false;

  const st = research?.standingsContext;
  if (
    st?.homeGoalsForPerGame !== undefined &&
    st?.homeGoalsAgainstPerGame !== undefined &&
    st?.awayGoalsForPerGame !== undefined &&
    st?.awayGoalsAgainstPerGame !== undefined
  ) {
    hasEmpiricalTeamStats = true;
    const leagueAvg =
      st.leagueAvgGoals !== undefined &&
      Number.isFinite(st.leagueAvgGoals) &&
      st.leagueAvgGoals >= 0.8 &&
      st.leagueAvgGoals <= 2.5
        ? st.leagueAvgGoals
        : 1.35;
    // Prefer true Home-at-Home & Away-at-Away site splits blended with season totals
    const hGF =
      st.homeSiteGoalsForPerGame !== undefined
        ? st.homeSiteGoalsForPerGame * 0.65 + st.homeGoalsForPerGame * 0.35
        : st.homeGoalsForPerGame;
    const hGA =
      st.homeSiteGoalsAgainstPerGame !== undefined
        ? st.homeSiteGoalsAgainstPerGame * 0.65 + st.homeGoalsAgainstPerGame * 0.35
        : st.homeGoalsAgainstPerGame;
    const aGF =
      st.awaySiteGoalsForPerGame !== undefined
        ? st.awaySiteGoalsForPerGame * 0.65 + st.awayGoalsForPerGame * 0.35
        : st.awayGoalsForPerGame;
    const aGA =
      st.awaySiteGoalsAgainstPerGame !== undefined
        ? st.awaySiteGoalsAgainstPerGame * 0.65 + st.awayGoalsAgainstPerGame * 0.35
        : st.awayGoalsAgainstPerGame;

    const hAtk = hGF / leagueAvg;
    const hDef = hGA / leagueAvg;
    const aAtk = aGF / leagueAvg;
    const aDef = aGA / leagueAvg;

    const rateHome = Math.max(0.25, 0.55 * (hAtk * aDef) + 0.45 * (hAtk + aDef - 1));
    const rateAway = Math.max(0.22, 0.55 * (aAtk * hDef) + 0.45 * (aAtk + hDef - 1));
    lambdaHome = Math.min(3.5, Math.max(0.3, leagueAvg * rateHome * 1.07));
    lambdaAway = Math.min(3.2, Math.max(0.25, leagueAvg * rateAway * 0.94));
    notes.push(
      `Standings & home/away split rates (${st.competitionName}): Home λ=${lambdaHome.toFixed(
        2
      )}, Away λ=${lambdaAway.toFixed(2)}.`
    );

    // Elo-equivalent strength rating from points-per-game, goal difference/game, and table position + home advantage
    if (st.homePlayed && st.awayPlayed && st.homePoints !== undefined && st.awayPoints !== undefined) {
      const hPpg = st.homePoints / Math.max(1, st.homePlayed);
      const aPpg = st.awayPoints / Math.max(1, st.awayPlayed);
      const hGdPg = st.homeGoalsForPerGame - st.homeGoalsAgainstPerGame;
      const aGdPg = st.awayGoalsForPerGame - st.awayGoalsAgainstPerGame;
      const eloDiff = (hPpg - aPpg) * 165 + (hGdPg - aGdPg) * 75 + 55; // +55 Elo home advantage
      eloHomeWinProb = Number((1 / (1 + Math.pow(10, -eloDiff / 400))).toFixed(4));
      notes.push(
        `Team Elo differential (${eloDiff >= 0 ? '+' : ''}${Math.round(
          eloDiff
        )} incl. home edge) implies ${(eloHomeWinProb * 100).toFixed(1)}% non-draw dominance.`
      );
    }
  }

  // Independent model strictly excludes prediction-site percentages AND bookmaker odds/consensus.
  // Bookmaker consensus is evaluated downstream purely for market benchmark comparison and EV.

  // Recent form momentum adjustment
  // Only independently fetched provider form counts as empirical form.
  // Form text copied from the three prediction websites is source opinion/context, not independent verification.
  const hForm = scoreFormArray(st?.homeRecentForm);
  const aForm = scoreFormArray(st?.awayRecentForm);
  if (hasEmpiricalTeamStats && hForm !== null && aForm !== null) {
    const diff = hForm - aForm;
    lambdaHome = Math.max(0.25, lambdaHome * (1 + diff * 0.16));
    lambdaAway = Math.max(0.22, lambdaAway * (1 - diff * 0.16));
    notes.push(
      `Recent form index applied (Home ${(hForm * 100).toFixed(0)}% vs Away ${(aForm * 100).toFixed(0)}%).`
    );
  }

  return { lambdaHome, lambdaAway, eloHomeWinProb, hasEmpiricalTeamStats, sourcesNote: notes };
}

function lookupFootballPoissonProb(
  matrix: PoissonMarketMatrix,
  market: string,
  selection: string,
  homeTeam: string,
  awayTeam: string
): number | null {
  const mkt = market.toLowerCase();
  const sel = selection.toLowerCase();
  const hLow = homeTeam.toLowerCase();
  const aLow = awayTeam.toLowerCase();

  if (isPeriodMarket(market, selection) || !isMarketSupportedForSport('Football', market)) return null;

  if (mkt === 'double chance') {
    if (sel.startsWith('1x') || sel.includes('home or draw')) return matrix.dc1X;
    if (sel.startsWith('x2') || sel.includes('draw or')) return matrix.dcX2;
    if (sel.startsWith('12') || sel.includes('home or away')) return matrix.dc12;
  }
  if (mkt === 'both teams to score') {
    if (sel.includes('no') || sel.includes('(ng)')) return matrix.bttsNo;
    return matrix.bttsYes;
  }
  if (mkt.includes('over 0.5')) return matrix.over05;
  if (mkt.includes('over 1.5')) return matrix.over15;
  if (mkt.includes('under 1.5')) return matrix.under15;
  if (mkt.includes('over 2.5')) return matrix.over25;
  if (mkt.includes('under 2.5')) return matrix.under25;
  if (mkt.includes('over 3.5')) return matrix.over35;
  if (mkt.includes('under 3.5')) return matrix.under35;
  if (mkt === 'match result (1x2)' && sel.includes('draw')) return matrix.draw;
  if (mkt === 'match winner' || mkt === 'match result (1x2)') {
    const side = resolveSelectionSide(selection, homeTeam, awayTeam);
    if (side === 'home') return matrix.homeWin;
    if (side === 'away') return matrix.awayWin;
  }
  if (mkt === 'draw no bet') {
    const nonDraw = matrix.homeWin + matrix.awayWin;
    if (nonDraw > 0) {
      const side = resolveSelectionSide(selection, homeTeam, awayTeam);
      if (side === 'away') return Number((matrix.awayWin / nonDraw).toFixed(4));
      if (side === 'home') return Number((matrix.homeWin / nonDraw).toFixed(4));
      return Number((matrix.homeWin / nonDraw).toFixed(4));
    }
  }
  if (mkt === 'team total') {
    const ttMatch = sel.match(/(over|under)\s*(\d+(?:\.\d+)?)/i);
    const stripped = selection.replace(/(over|under)\s*\d+(?:\.\d+)?/gi, ' ');
    const side = resolveSelectionSide(stripped, homeTeam, awayTeam);
    if (ttMatch && side) {
      const lam = side === 'away' ? matrix.lambdaAway : matrix.lambdaHome;
      const line = Number(ttMatch[2]);
      if (!Number.isFinite(line) || Math.abs(Math.abs(line % 1) - 0.5) >= 1e-6) {
        return null;
      }
      let pUnderEq = 0;
      for (let g = 0; g <= Math.floor(line); g++) pUnderEq += poissonPmf(lam, g);
      return Number((ttMatch[1].toLowerCase() === 'over' ? 1 - pUnderEq : pUnderEq).toFixed(4));
    }
  }
  if (mkt === 'handicap') {
    const hcapMatch = selection.match(/([+-]\d+(?:\.\d+)?)/);
    if (hcapMatch) {
      const spread = Number(hcapMatch[1]);
      const stripped = selection.replace(/[+-]\d+(?:\.\d+)?/g, ' ');
      const side = resolveSelectionSide(stripped, homeTeam, awayTeam);
      if (side && Number.isFinite(spread)) {
        return computeFootballHandicapProb(matrix.lambdaHome, matrix.lambdaAway, spread, side);
      }
    }
  }
  // Combination markets computed strictly by summing joint cells of the normalized 0..9x0..9 Dixon-Coles matrix.
  if (mkt === 'result & total goals' || mkt === 'btts & result') {
    return lookupFootballCombinationProb(matrix, market, selection, homeTeam, awayTeam);
  }
  // Whole/quarter-line handicaps are evaluated separately via Asian 5-outcome EV registry.
  return null;
}

/**
 * Exact joint-distribution evaluation for Football combination markets by summing matching
 * cells P(h, a) from the 0..9x0..9 normalized Dixon-Coles grid (never marginal P(A) * P(B)).
 */
export function lookupFootballCombinationProb(
  matrix: PoissonMarketMatrix,
  market: string,
  selection: string,
  homeTeam: string,
  awayTeam: string
): number | null {
  const mkt = market.trim().toLowerCase();
  const sel = selection.trim().toLowerCase();
  const entries = Object.entries(matrix.scorelineProbabilities);
  if (entries.length === 0) return null;

  const isDrawOutcome = /\bdraw\b|\(x\)/i.test(sel);
  const outcomeSide = isDrawOutcome ? 'draw' : resolveSelectionSide(selection, homeTeam, awayTeam);
  if (!outcomeSide) return null;

  if (mkt === 'btts & result' || /\bbtts\b|\bgg\b|\bng\b/.test(sel)) {
    const wantBttsNo = /\b(?:btts\s*no|no\b|ng)\b/i.test(sel) && !/\byes\b|\bgg\b/i.test(sel);
    let joint = 0;
    for (const [scoreKey, cellProb] of entries) {
      const [hStr, aStr] = scoreKey.split('-');
      const h = Number(hStr);
      const a = Number(aStr);
      const resultOk =
        outcomeSide === 'draw' ? h === a : outcomeSide === 'home' ? h > a : a > h;
      const bttsOk = wantBttsNo ? h === 0 || a === 0 : h >= 1 && a >= 1;
      if (resultOk && bttsOk) joint += cellProb;
    }
    return Number(Math.min(0.95, Math.max(0.01, joint)).toFixed(4));
  }

  const totalMatch = sel.match(/\b(over|under)\s*(\d+(?:\.\d+)?)\b/i);
  if (mkt === 'result & total goals' && totalMatch) {
    const dir = totalMatch[1].toLowerCase() as 'over' | 'under';
    const line = Number(totalMatch[2]);
    // Only half-goal thresholds settle unambiguously without push rules
    if (!Number.isFinite(line) || Math.abs(Math.abs(line % 1) - 0.5) >= 1e-6) {
      return null;
    }
    let joint = 0;
    for (const [scoreKey, cellProb] of entries) {
      const [hStr, aStr] = scoreKey.split('-');
      const h = Number(hStr);
      const a = Number(aStr);
      const resultOk =
        outcomeSide === 'draw' ? h === a : outcomeSide === 'home' ? h > a : a > h;
      const totalOk = dir === 'over' ? h + a > line : h + a < line;
      if (resultOk && totalOk) joint += cellProb;
    }
    return Number(Math.min(0.95, Math.max(0.01, joint)).toFixed(4));
  }

  return null;
}

export function evaluateCandidateQuantitative(params: {
  candidate: DeduplicatedCandidate;
  research?: ExternalFixtureResearch;
}): QuantModelEvaluation {
  const { candidate: cand, research } = params;
  const sportLow = cand.sport.toLowerCase();
  const signals: string[] = [];
  const risks: string[] = [];
  const externalSignalsUsed: string[] = [...(research?.notes ?? [])];

  // Bookmaker implied probability recorded ONLY for EV/market-realism validation, NEVER as sole decision driver or mixed with source website confidence %
  const bm = research?.bookmakerConsensus;
  let marketImpliedFair: number | null = null;
  if (cand.bestOdds && cand.bestOdds > 1.0) {
    marketImpliedFair = Number(Math.min(0.95, Math.max(0.05, (1 / cand.bestOdds) * 0.945)).toFixed(4));
    signals.push(
      `Market price ${cand.bestOdds.toFixed(2)} implies ${(marketImpliedFair * 100).toFixed(
        1
      )}% de-vigged reference probability.`
    );
  } else {
    risks.push('No decimal odds published for market; expected value cannot be quantified.');
  }

  // Source-site notes and percentages are retained as provenance elsewhere, not treated as verified model inputs.
  const sourcePublishedProbRaw =
    cand.sourceAttributions
      .map((a) => a.sourceWinProb)
      .find((p): p is number => typeof p === 'number' && Number.isFinite(p) && p > 0 && p < 1) ??
    null;

  let estimatedProbability = 0.5;
  let evaluatedModelProbability: number | null = null;
  let hasCompleteStatisticalData = false;
  let hasMarketModelCoverage = true;
  let marketConflictDetected = false;
  const validationStatus: ModelValidationStatus = getEffectiveSportValidationStatus(
    cand.sport,
    cand.competition,
    research?.standingsContext?.competitionName,
    cand.market
  );
  const isModelValidated = isDeskPublicationAllowedForStatus(validationStatus);
  let methodology = 'Sport-Specific Independent Statistical & Market Calibration Model';
  let poissonMatrix: PoissonMarketMatrix | undefined;
  const alternativeOptions: EvaluatedMarketOption[] = [];
  let dataQuality: DataQualityLevel = 'MISSING';
  let estimatedUncertainty: number | null = null;
  let restrictionReason: string | null = null;

  if (sportLow === 'football') {
    methodology = 'Football Dixon-Coles Bivariate Poisson + Elo Rating & Home/Away Split Model';
    const strengths = estimateFootballStrengths(cand, research);
    signals.push(...strengths.sourcesNote);
    poissonMatrix = computeFootballPoissonMatrix(strengths.lambdaHome, strengths.lambdaAway);

    const isCombination =
      cand.market.toLowerCase() === 'result & total goals' ||
      cand.market.toLowerCase() === 'btts & result';
    const isCorrectScore = cand.market.toLowerCase() === 'correct score';
    const correctScoreProb =
      isCorrectScore && strengths.hasEmpiricalTeamStats
        ? getCorrectScoreProbability(poissonMatrix, cand.selection)
        : null;
    const rawPoissonProb = isCombination
      ? strengths.hasEmpiricalTeamStats
        ? lookupFootballCombinationProb(
            poissonMatrix,
            cand.market,
            cand.selection,
            cand.homeTeam,
            cand.awayTeam
          )
        : null
      : lookupFootballPoissonProb(
          poissonMatrix,
          cand.market,
          cand.selection,
          cand.homeTeam,
          cand.awayTeam
        );
    const poissonProb = rawPoissonProb;

    const hasStandingsOrForm = strengths.hasEmpiricalTeamStats;
    hasMarketModelCoverage = isCombination ? hasStandingsOrForm && poissonProb !== null : poissonProb !== null;
    const hasConsensusOrVerification = Boolean(bm || research?.eventVerification);
    hasCompleteStatisticalData =
      hasStandingsOrForm && hasConsensusOrVerification && hasMarketModelCoverage;

    const weights: Array<{ prob: number; w: number }> = [];
    if (isCorrectScore) {
      methodology = 'Football Dixon-Coles 0..9x0..9 Exact Scoreline Matrix (TESTED — Not Desk Eligible)';
      if (hasStandingsOrForm && correctScoreProb !== null) {
        estimatedProbability = correctScoreProb;
        evaluatedModelProbability = correctScoreProb;
        dataQuality = 'PARTIAL';
        estimatedUncertainty = 0.08;
        signals.push(
          `Dixon-Coles 0..9x0..9 scoreline matrix (${cand.selection}) computes ${(correctScoreProb * 100).toFixed(2)}% (excluded from Desk until exact-score calibration completes).`
        );
      } else {
        estimatedProbability = 0.5;
        evaluatedModelProbability = null;
        dataQuality = 'MISSING';
        risks.push(
          hasStandingsOrForm
            ? `Correct Score selection "${cand.selection}" is outside the 0..9 Dixon-Coles grid or could not be parsed.`
            : 'No match-specific team statistics; generic prior scoreline matrix withheld.'
        );
      }
      restrictionReason =
        'Correct Score runs verified Dixon-Coles scoreline math in TESTED status only and stays excluded from SportyBet Desk.';
    } else if (poissonProb !== null) {
      if (hasStandingsOrForm) {
        weights.push({ prob: poissonProb, w: 0.65 });
        signals.push(
          `Dixon-Coles Poisson (λH=${poissonMatrix.lambdaHome}, λA=${poissonMatrix.lambdaAway}) estimates ${(
            poissonProb * 100
          ).toFixed(1)}% for exact market ${cand.market}.`
        );
      } else {
        signals.push(
          'Generic league-prior Poisson output was not used as a fixture probability because match-specific team data is missing.'
        );
      }
    }

    // Elo non-draw blend for Match Winner / Double Chance / DNB when standings exist
    if (!isCorrectScore && strengths.eloHomeWinProb !== null) {
      const side = resolveSelectionSide(cand.selection, cand.homeTeam, cand.awayTeam);
      let eloAnchor: number | null = null;
      if (cand.market === 'Draw No Bet' && side) {
        eloAnchor = side === 'away' ? 1 - strengths.eloHomeWinProb : strengths.eloHomeWinProb;
      } else if (cand.market === 'Match Winner') {
        const dFrac = poissonMatrix.draw;
        if (side === 'home') {
          eloAnchor = strengths.eloHomeWinProb * (1 - dFrac);
        } else if (side === 'away') {
          eloAnchor = (1 - strengths.eloHomeWinProb) * (1 - dFrac);
        }
      }
      if (eloAnchor !== null) {
        weights.push({ prob: eloAnchor, w: 0.18 });
      }
    }

    // Multi-bookmaker consensus benchmark comparison ONLY (NEVER blended into BetPulse probability pRaw)
    if (!isCorrectScore && hasStandingsOrForm && hasMarketModelCoverage && bm?.fairHomeProb && cand.market === 'Match Winner') {
      const selL = cand.selection.toLowerCase();
      const bmProb = selL.includes('(1)')
        ? bm.fairHomeProb
        : selL.includes('(2)')
          ? bm.fairAwayProb
          : undefined;
      if (bmProb) {
        signals.push(`Benchmark multi-bookmaker fair implied probability: ${(bmProb * 100).toFixed(1)}% (excluded from pRaw).`);
        if (poissonProb !== null && Math.abs(poissonProb - bmProb) > 0.2) {
          marketConflictDetected = true;
          risks.push(
            `Divergence alert: statistical model (${(poissonProb * 100).toFixed(
              1
            )}%) conflicts significantly with multi-bookmaker consensus (${(bmProb * 100).toFixed(1)}%).`
          );
        }
      }
    }

    if (!isCorrectScore && marketImpliedFair !== null && hasStandingsOrForm && hasMarketModelCoverage) {
      if (poissonProb !== null && poissonProb - marketImpliedFair > 0.22) {
        marketConflictDetected = true;
        risks.push(
          `Bookmaker odds diverge sharply below model projection (${(marketImpliedFair * 100).toFixed(
            1
          )}% implied vs ${(poissonProb * 100).toFixed(1)}% statistical); unpriced team news risk possible.`
        );
      }
    }

    if (!isCorrectScore && !hasMarketModelCoverage) {
      weights.length = 0;
      estimatedProbability = 0.5;
      evaluatedModelProbability = null;
      dataQuality = 'MISSING';
      restrictionReason = `Exact football market "${cand.market}" is outside supported Dixon-Coles/Elo coverage.`;
      risks.push('No validated probability calculation exists for this exact football market; bookmaker odds cannot substitute for a model estimate.');
    } else if (!isCorrectScore) {
      if (weights.length > 0) {
        const sumW = weights.reduce((a, b) => a + b.w, 0);
        estimatedProbability = weights.reduce((a, b) => a + b.prob * b.w, 0) / sumW;
        evaluatedModelProbability = Number(Math.min(0.95, Math.max(0.05, estimatedProbability)).toFixed(4));
        dataQuality = hasCompleteStatisticalData ? 'COMPLETE' : 'PARTIAL';
        estimatedUncertainty = hasCompleteStatisticalData ? 0.045 : 0.075;
      } else if (!strengths.hasEmpiricalTeamStats) {
        // The default Poisson lambdas are a broad prior, not evidence about this fixture.
        estimatedProbability = 0.5;
        evaluatedModelProbability = null;
        dataQuality = 'MISSING';
        restrictionReason = 'Missing match-specific team standings or scoring splits.';
        risks.push(
          'No match-specific team statistics, verified recent form, or usable market reference; probability held neutral and the pick should not qualify.'
        );
      }
    }

    // Informational market breakdown across the full Football market spectrum
    // (including higher-odds markets like Draw (X), Over 2.5, BTTS Yes/No — strictly metadata,
    // no silent pick-swapping and zero fabricated synthetic odds)
    const candidateAlts: Array<{ market: string; selection: string; prob: number }> = [
      { market: 'Match Winner', selection: `${cand.homeTeam} Win (1)`, prob: poissonMatrix.homeWin },
      { market: 'Match Result (1X2)', selection: 'Draw (X)', prob: poissonMatrix.draw },
      { market: 'Match Winner', selection: `${cand.awayTeam} Win (2)`, prob: poissonMatrix.awayWin },
      { market: 'Double Chance', selection: `1X (${cand.homeTeam} or Draw)`, prob: poissonMatrix.dc1X },
      { market: 'Double Chance', selection: `X2 (Draw or ${cand.awayTeam})`, prob: poissonMatrix.dcX2 },
      { market: 'Double Chance', selection: `12 (${cand.homeTeam} or ${cand.awayTeam})`, prob: poissonMatrix.dc12 },
      { market: 'Over 1.5 Goals', selection: 'Over 1.5 Goals', prob: poissonMatrix.over15 },
      { market: 'Over 2.5 Goals', selection: 'Over 2.5 Goals', prob: poissonMatrix.over25 },
      { market: 'Under 3.5 Goals', selection: 'Under 3.5 Goals', prob: poissonMatrix.under35 },
      { market: 'Both Teams To Score', selection: 'BTTS Yes (GG)', prob: poissonMatrix.bttsYes },
      { market: 'Both Teams To Score', selection: 'BTTS No (NG)', prob: poissonMatrix.bttsNo },
    ];

    if (hasStandingsOrForm) {
      for (const alt of candidateAlts) {
        const isSource =
          alt.market.toLowerCase() === cand.market.toLowerCase() &&
          alt.selection.toLowerCase() === cand.selection.toLowerCase();
        const oddsUsed = isSource ? cand.bestOdds : null;
        const ev = oddsUsed ? Number((alt.prob * oddsUsed - 1).toFixed(4)) : null;
        const edgePct = ev !== null ? ` · EV ${(ev * 100).toFixed(1)}%` : '';
        const riskAdjustedScore = Number(
          (alt.prob + (ev !== null && ev > 0 ? Math.min(0.15, ev * 0.5) : 0)).toFixed(4)
        );
        alternativeOptions.push({
          market: alt.market,
          selection: alt.selection,
          estimatedProbability: alt.prob,
          odds: oddsUsed,
          expectedValue: ev,
          riskAdjustedScore,
          isSourceProposed: isSource,
          note: `Poisson prob ${(alt.prob * 100).toFixed(1)}% (λ=${poissonMatrix.lambdaHome}/${poissonMatrix.lambdaAway})${edgePct}`,
        });
      }
      alternativeOptions.sort(
        (a, b) =>
          Number(b.isSourceProposed) - Number(a.isSourceProposed) ||
          b.riskAdjustedScore - a.riskAdjustedScore
      );
    } else {
      // Do not expose alternatives derived only from generic league priors as fixture probabilities.
      poissonMatrix = undefined;
    }

    if (!isCorrectScore && !hasCompleteStatisticalData) {
      risks.push(
        'Incomplete statistical profile (missing standings GF/GA splits or recent form verification); held below VERY STRONG qualification.'
      );
    }

    if (isCorrectScore) {
      risks.push('Exact scorelines carry acute scoreline variance.');
    } else if (cand.market.includes('Over 3.5') || cand.market.includes('Over 2.5')) {
      risks.push('Total goal lines remain sensitive to early red cards and tactical tempo shifts.');
    } else {
      risks.push('Starting XI rotation, injuries, and match tempo variance remain live risks.');
    }
  } else if (sportLow === 'basketball') {
    const stB = research?.standingsContext;
    const hForm = scoreFormArray(stB?.homeRecentForm);
    const aForm = scoreFormArray(stB?.awayRecentForm);
    const bballRes = evaluateBasketballModel({
      competition: `${cand.competition} ${stB?.competitionName ?? ''}`,
      homeTeam: cand.homeTeam,
      awayTeam: cand.awayTeam,
      market: cand.market,
      selection: cand.selection,
      homePpg: stB?.homeGoalsForPerGame,
      homePapg: stB?.homeGoalsAgainstPerGame,
      awayPpg: stB?.awayGoalsForPerGame,
      awayPapg: stB?.awayGoalsAgainstPerGame,
      homeFormScore: hForm,
      awayFormScore: aForm,
      verifiedFixture: Boolean(research?.eventVerification),
    });
    methodology = isModelValidated
      ? bballRes.methodology
      : `${bballRes.methodology} (${validationStatus === 'SOURCE_ONLY' ? 'Outside Validated Scope — SOURCE_ONLY' : 'Tested — Not Yet Validated'})`;

    const inScope = isCompetitionSupportedForSport('Basketball', cand.competition, stB?.competitionName);
    const weights: Array<{ prob: number; w: number }> = [];
    if (bballRes.probability !== null && bballRes.hasSufficientStats) {
      weights.push({ prob: bballRes.probability, w: 0.65 });
      signals.push(...bballRes.signals);
    }

    // Bookmaker consensus recorded purely as independent divergence benchmark (never alters pRaw)
    if (bballRes.hasSufficientStats && bballRes.probability !== null && bm?.fairHomeProb && cand.market === 'Match Winner') {
      const pBm = cand.selection.toLowerCase().includes('(1)') ? bm.fairHomeProb : bm.fairAwayProb;
      if (pBm) {
        signals.push(`Benchmark basketball moneyline implied: ${(pBm * 100).toFixed(1)}% (excluded from pRaw).`);
        if (Math.abs(bballRes.probability - pBm) > 0.2) {
          marketConflictDetected = true;
          risks.push(
            `Basketball divergence alert: model (${(bballRes.probability * 100).toFixed(1)}%) differs from market consensus (${(pBm * 100).toFixed(1)}%).`
          );
        }
      }
    }

    if (!isModelValidated || !inScope || !bballRes.hasSufficientStats || weights.length === 0) {
      hasMarketModelCoverage = false;
      hasCompleteStatisticalData = false;
      estimatedProbability = 0.5;
      evaluatedModelProbability =
        validationStatus === 'TESTED' && inScope && bballRes.hasSufficientStats && bballRes.probability !== null
          ? bballRes.probability
          : null;
      dataQuality =
        evaluatedModelProbability !== null ? 'PARTIAL' : 'MISSING';
      estimatedUncertainty = evaluatedModelProbability !== null ? 0.095 : null;
      restrictionReason = !inScope
        ? `Competition "${cand.competition}" is excluded from validated NBA Basketball Desk scope (${validationStatus}).`
        : !bballRes.hasSufficientStats
          ? 'Missing verified team PPG/PAPG scoring splits or event confirmation.'
          : `${cand.competition} Basketball model stays in ${validationStatus} mode.`;
      if (bballRes.probability !== null && !isModelValidated) {
        signals.push(
          `Shadow model (${validationStatus} — Not Yet Validated): ${(bballRes.probability * 100).toFixed(1)}% (held SOURCE_ONLY pending settled validation).`
        );
      }
      risks.push(
        ...bballRes.risks,
        'Basketball live Desk qualification is currently limited to NBA markets with verified team scoring/defence rates and fixture confirmation.'
      );
    } else {
      const sumW = weights.reduce((a, b) => a + b.w, 0);
      estimatedProbability = weights.reduce((a, b) => a + b.prob * b.w, 0) / sumW;
      evaluatedModelProbability = Number(Math.min(0.95, Math.max(0.05, estimatedProbability)).toFixed(4));
      hasMarketModelCoverage = true;
      hasCompleteStatisticalData = bballRes.hasCompleteStats;
      dataQuality = hasCompleteStatisticalData ? 'COMPLETE' : 'PARTIAL';
      estimatedUncertainty = hasCompleteStatisticalData ? 0.05 : 0.08;
      if (!hasCompleteStatisticalData) {
        risks.push(
          'Missing detailed team offensive/defensive ratings, pace splits, or recent form verification; capped below VERY STRONG.'
        );
      }
    }
    risks.push('Basketball totals and spreads remain sensitive to intentional fouling, pace swings, and overtime.');
  } else if (sportLow === 'ice hockey') {
    const stH = research?.standingsContext;
    const hForm = scoreFormArray(stH?.homeRecentForm);
    const aForm = scoreFormArray(stH?.awayRecentForm);
    const hockeyRes = evaluateIceHockeyModel({
      homeTeam: cand.homeTeam,
      awayTeam: cand.awayTeam,
      market: cand.market,
      selection: cand.selection,
      homeGf: stH?.homeGoalsForPerGame,
      homeGa: stH?.homeGoalsAgainstPerGame,
      awayGf: stH?.awayGoalsForPerGame,
      awayGa: stH?.awayGoalsAgainstPerGame,
      leagueAvgGoals: stH?.leagueAvgGoals,
      homeFormScore: hForm,
      awayFormScore: aForm,
      verifiedFixture: Boolean(research?.eventVerification),
    });
    methodology = isModelValidated
      ? hockeyRes.methodology
      : `${hockeyRes.methodology} (Tested — Not Yet Validated)`;

    const isNhlCompetition = isCompetitionSupportedForSport('Ice Hockey', cand.competition, stH?.competitionName);
    const weights: Array<{ prob: number; w: number }> = [];
    if (hockeyRes.probability !== null && hockeyRes.hasSufficientStats) {
      weights.push({ prob: hockeyRes.probability, w: 0.65 });
      signals.push(...hockeyRes.signals);
    }
    if (hockeyRes.hasSufficientStats && hockeyRes.probability !== null && bm?.fairHomeProb && cand.market === 'Match Winner') {
      const pBm = cand.selection.toLowerCase().includes('(1)') ? bm.fairHomeProb : bm.fairAwayProb;
      if (pBm && Math.abs(hockeyRes.probability - pBm) > 0.2) {
        marketConflictDetected = true;
        risks.push(
          `Hockey divergence alert: model (${(hockeyRes.probability * 100).toFixed(1)}%) differs from market consensus (${(pBm * 100).toFixed(1)}%).`
        );
      }
    }

    if (!isModelValidated || !isNhlCompetition || !hockeyRes.hasSufficientStats || weights.length === 0) {
      hasMarketModelCoverage = false;
      hasCompleteStatisticalData = false;
      estimatedProbability = 0.5;
      evaluatedModelProbability = null;
      dataQuality = 'MISSING';
      restrictionReason = !isNhlCompetition
        ? `Ice Hockey Desk scope covers NHL only; "${cand.competition}" stays excluded.`
        : 'Missing verified NHL goals-for/goals-against statistics or fixture confirmation.';
      if (hockeyRes.probability !== null && !isModelValidated) {
        signals.push(
          `Shadow model (TESTED — Not Yet Validated): ${(hockeyRes.probability * 100).toFixed(1)}% (held SOURCE_ONLY pending settled validation).`
        );
      }
      risks.push(
        ...hockeyRes.risks,
        'Hockey model is currently limited to NHL markets with verified team goal rates and fixture confirmation.'
      );
    } else {
      const sumW = weights.reduce((a, b) => a + b.w, 0);
      estimatedProbability = weights.reduce((a, b) => a + b.prob * b.w, 0) / sumW;
      evaluatedModelProbability = Number(Math.min(0.95, Math.max(0.05, estimatedProbability)).toFixed(4));
      hasMarketModelCoverage = true;
      hasCompleteStatisticalData = hockeyRes.hasCompleteStats;
      dataQuality = hasCompleteStatisticalData ? 'COMPLETE' : 'PARTIAL';
      estimatedUncertainty = hasCompleteStatisticalData ? 0.055 : 0.085;
      if (!hasCompleteStatisticalData) {
        risks.push('Starting goaltender confirmation and recent verified form unavailable; held below VERY STRONG.');
      }
    }
    risks.push('Ice hockey outcomes depend heavily on starting goaltender form and empty-net situations.');
  } else {
    // Remaining multi-sport engines (Tennis, Table Tennis, Volleyball, Handball, Baseball, Rugby, Field Hockey, Esports)
    // Plus explicitly unmodelled / source-only sports (Badminton, American Football, Darts, Beach Soccer, Unknown, etc.)
    let sportEval: SportSpecificEvaluationResult | null = null;
    const stOther = research?.standingsContext;
    const spStats = research?.sportStats;

    if (sportLow === 'tennis') {
      const tStats = spStats?.tennis;
      sportEval = evaluateTennisModel({
        homeTeam: cand.homeTeam,
        awayTeam: cand.awayTeam,
        market: cand.market,
        selection: cand.selection,
        homeRank: tStats?.homeRank,
        awayRank: tStats?.awayRank,
        homeRankPoints: tStats?.homeRankPoints,
        awayRankPoints: tStats?.awayRankPoints,
        surface: tStats?.surface,
        bestOf: tStats?.bestOf,
        homeFormScore: scoreFormArray(stOther?.homeRecentForm),
        awayFormScore: scoreFormArray(stOther?.awayRecentForm),
      });
    } else if (sportLow === 'table tennis') {
      sportEval = evaluateTableTennisModel({
        homeTeam: cand.homeTeam,
        awayTeam: cand.awayTeam,
        market: cand.market,
        selection: cand.selection,
        homeElo: spStats?.tableTennis?.homeElo,
        awayElo: spStats?.tableTennis?.awayElo,
        bestOf: spStats?.tableTennis?.bestOf,
      });
    } else if (sportLow === 'volleyball') {
      sportEval = evaluateVolleyballModel({
        homeTeam: cand.homeTeam,
        awayTeam: cand.awayTeam,
        market: cand.market,
        selection: cand.selection,
        homePointsPerSetFor: spStats?.volleyball?.homePointsPerSetFor,
        homePointsPerSetAgainst: spStats?.volleyball?.homePointsPerSetAgainst,
        awayPointsPerSetFor: spStats?.volleyball?.awayPointsPerSetFor,
        awayPointsPerSetAgainst: spStats?.volleyball?.awayPointsPerSetAgainst,
      });
    } else if (sportLow === 'handball') {
      const hb = spStats?.handball;
      sportEval = evaluateHandballModel({
        homeTeam: cand.homeTeam,
        awayTeam: cand.awayTeam,
        market: cand.market,
        selection: cand.selection,
        homeGf: hb?.homeGoalsForPerGame ?? (stOther?.provider !== 'Fixture verification only' ? stOther?.homeGoalsForPerGame : undefined),
        homeGa: hb?.homeGoalsAgainstPerGame ?? (stOther?.provider !== 'Fixture verification only' ? stOther?.homeGoalsAgainstPerGame : undefined),
        awayGf: hb?.awayGoalsForPerGame ?? (stOther?.provider !== 'Fixture verification only' ? stOther?.awayGoalsForPerGame : undefined),
        awayGa: hb?.awayGoalsAgainstPerGame ?? (stOther?.provider !== 'Fixture verification only' ? stOther?.awayGoalsAgainstPerGame : undefined),
      });
    } else if (sportLow === 'baseball') {
      const bb = spStats?.baseball;
      sportEval = evaluateBaseballModel({
        homeTeam: cand.homeTeam,
        awayTeam: cand.awayTeam,
        market: cand.market,
        selection: cand.selection,
        homeRunsFor: bb?.homeRunsForPerGame,
        homeRunsAgainst: bb?.homeRunsAgainstPerGame,
        awayRunsFor: bb?.awayRunsForPerGame,
        awayRunsAgainst: bb?.awayRunsAgainstPerGame,
        homePitcherEra: bb?.homePitcherEra,
        awayPitcherEra: bb?.awayPitcherEra,
        homePitcherEraSource: bb?.homePitcherEraSource,
        awayPitcherEraSource: bb?.awayPitcherEraSource,
        pitcherEraUpdatedAt: bb?.pitcherEraUpdatedAt ?? research?.fetchedAt ?? null,
      });
    } else if (sportLow === 'rugby') {
      const rg = spStats?.rugby;
      sportEval = evaluateRugbyModel({
        homeTeam: cand.homeTeam,
        awayTeam: cand.awayTeam,
        market: cand.market,
        selection: cand.selection,
        homePf: rg?.homePointsForPerGame ?? (stOther?.provider !== 'Fixture verification only' ? stOther?.homeGoalsForPerGame : undefined),
        homePa: rg?.homePointsAgainstPerGame ?? (stOther?.provider !== 'Fixture verification only' ? stOther?.homeGoalsAgainstPerGame : undefined),
        awayPf: rg?.awayPointsForPerGame ?? (stOther?.provider !== 'Fixture verification only' ? stOther?.awayGoalsForPerGame : undefined),
        awayPa: rg?.awayPointsAgainstPerGame ?? (stOther?.provider !== 'Fixture verification only' ? stOther?.awayGoalsAgainstPerGame : undefined),
      });
    } else if (sportLow === 'field hockey') {
      const fh = spStats?.fieldHockey;
      sportEval = evaluateFieldHockeyModel({
        homeTeam: cand.homeTeam,
        awayTeam: cand.awayTeam,
        market: cand.market,
        selection: cand.selection,
        homeGf: fh?.homeGoalsForPerGame,
        homeGa: fh?.homeGoalsAgainstPerGame,
        awayGf: fh?.awayGoalsForPerGame,
        awayGa: fh?.awayGoalsAgainstPerGame,
      });
    } else if (sportLow === 'esports') {
      const es = spStats?.esports;
      sportEval = evaluateEsportsModel({
        competition: cand.competition,
        homeTeam: cand.homeTeam,
        awayTeam: cand.awayTeam,
        market: cand.market,
        selection: cand.selection,
        gameTitle: es?.gameTitle,
        homeElo: es?.homeElo,
        awayElo: es?.awayElo,
        bestOf: es?.bestOf,
      });
    }

    hasCompleteStatisticalData = false;
    hasMarketModelCoverage = false;
    estimatedProbability = 0.5;
    evaluatedModelProbability = null;

    if (sportEval) {
      methodology = sportEval.methodology;
      if (sportEval.dataSourceNotes && sportEval.dataSourceNotes.length > 0) {
        externalSignalsUsed.push(...sportEval.dataSourceNotes);
      }
      if (sportEval.hasSufficientStats && sportEval.probability !== null) {
        evaluatedModelProbability = sportEval.probability;
        dataQuality = 'PARTIAL';
        estimatedUncertainty = 0.1;
        signals.push(
          ...sportEval.signals,
          `Shadow model (${validationStatus} — Not Yet Validated): ${(sportEval.probability * 100).toFixed(1)}% computed cleanly, held SOURCE_ONLY until live settled validation completes.`
        );
      } else {
        dataQuality = 'MISSING';
      }
      restrictionReason =
        getSportCoverageSpec(cand.sport)?.explicitRestrictionReason ??
        `${cand.sport} is held in ${validationStatus} status and excluded from SportyBet Desk.`;
      risks.push(...sportEval.risks);
    } else {
      methodology = `${cand.sport} (${validationStatus}) — No Validated Model`;
      dataQuality = 'MISSING';
      restrictionReason =
        getSportCoverageSpec(cand.sport)?.explicitRestrictionReason ??
        `${cand.sport} has no supported quantitative model (${validationStatus}) and stays strictly SOURCE_ONLY.`;
      risks.push(
        `No validated independent ${cand.sport} model or match-specific performance feed is connected. Market odds are retained only as a reference; this candidate must not be published as a recommendation.`
      );
    }
  }

  // Calibration offsets are intentionally not applied: stored probabilities may already
  // include previous adjustments, so reusing them would compound calibration drift.

  // Independent evidence strength strictly from statistical completeness & verification (NO source website confidence or source-count boost)
  const stCtx = research?.standingsContext;
  const hasSiteSplits = Boolean(
    stCtx?.homeSiteGoalsForPerGame !== undefined &&
      stCtx?.homeSiteGoalsAgainstPerGame !== undefined &&
      stCtx?.awaySiteGoalsForPerGame !== undefined &&
      stCtx?.awaySiteGoalsAgainstPerGame !== undefined
  );
  const hasTeamStats = Boolean(
    stCtx?.homeGoalsForPerGame !== undefined &&
      stCtx?.homeGoalsAgainstPerGame !== undefined &&
      stCtx?.awayGoalsForPerGame !== undefined &&
      stCtx?.awayGoalsAgainstPerGame !== undefined
  );
  const homeFormAvailable = Boolean(stCtx?.homeRecentForm && stCtx.homeRecentForm.length > 0);
  const awayFormAvailable = Boolean(stCtx?.awayRecentForm && stCtx.awayRecentForm.length > 0);
  const hasBothTeamsForm = homeFormAvailable && awayFormAvailable;

  // Derived strictly from the market & validation registries — zero hard-coded sport list.
  const settlementPreCheck = auditMarketSettlementSupport(cand.sport, cand.market, cand.selection);
  const hasValidatedEvidence =
    isModelValidated && hasMarketModelCoverage && settlementPreCheck.status === 'SUPPORTED';
  const evidenceStrength = hasValidatedEvidence ? Math.min(
    0.98,
    0.16 +
      (hasTeamStats ? 0.28 : 0) +
      (hasSiteSplits ? 0.06 : 0) +
      (hasBothTeamsForm ? 0.14 : 0) +
      (research?.eventVerification ? 0.10 : 0)
  ) : 0.16;

  const finalCheck = validateProbability(estimatedProbability);
  const boundedEstimatedProbability = finalCheck.valid && finalCheck.value !== null
    ? Number(Math.min(0.99, Math.max(0.0001, finalCheck.value)).toFixed(4))
    : 0.5;
  // For standard markets on supported models clamp within [0.05, 0.95] as before; for exact scoreline keep true calibrated range
  const compatEstimatedProbability =
    cand.market.toLowerCase() === 'correct score' && evaluatedModelProbability !== null
      ? Number(Math.min(0.95, Math.max(0.0005, boundedEstimatedProbability)).toFixed(4))
      : Number(Math.min(0.95, Math.max(0.05, boundedEstimatedProbability)).toFixed(4));

  const probTriplet = separateProbabilitySources({
    modelProbability: evaluatedModelProbability,
    sourcePublishedProbability: sourcePublishedProbRaw,
    bookmakerImpliedProbability: marketImpliedFair,
  });

  const settlementAudit = auditMarketSettlementSupport(cand.sport, cand.market, cand.selection);
  const providersList = research?.providersQueried ?? [];
  const hasStatsProvider = Boolean(
    research?.standingsContext ||
      research?.sportStats ||
      research?.bookmakerConsensus ||
      research?.eventVerification
  );
  const dataFreshness: ModelEvaluationMetadata['dataFreshness'] = {
    provider: providersList.length > 0 ? providersList.join(', ') : 'none',
    fetchedAt: research?.fetchedAt ?? null,
    isFresh: hasStatsProvider,
    reason: hasStatsProvider
      ? `Fetched during pre-match scan (${providersList.join(', ') || 'external feed'})`
      : 'No live statistical or verification provider matched this fixture.',
  };

  const modelEvaluation: ModelEvaluationMetadata = {
    sport: cand.sport,
    competition: cand.competition,
    fixtureKey: cand.fixtureKey,
    market: cand.market,
    selection: cand.selection,
    modelProbability: probTriplet.modelProbability,
    sourcePublishedProbability: probTriplet.sourcePublishedProbability,
    bookmakerImpliedProbability: probTriplet.bookmakerImpliedProbability,
    modelVersion: ACTIVE_MODEL_VERSION,
    validationStatus,
    dataQuality,
    dataFreshness,
    estimatedUncertainty,
    settlementSupport: settlementAudit.status,
    settlementSupportReason: settlementAudit.reason,
    eligibilityOrRestrictionReason:
      restrictionReason ??
      (hasMarketModelCoverage && isModelValidated
        ? `Eligible for confidence grading under ${validationStatus} scope.`
        : `Restricted (${validationStatus}).`),
  };

  // Deterministic Stage 4 Data Quality Score, Model Reliability & Conservative Shrinkage
  const dataQualityScore = Number(
    Math.min(
      1,
      Math.max(
        0,
        (hasStatsProvider ? 0.25 : 0) +
          (hasTeamStats ? 0.32 : dataQuality === 'PARTIAL' ? 0.18 : 0) +
          (hasSiteSplits ? 0.15 : 0) +
          (hasBothTeamsForm ? 0.15 : homeFormAvailable || awayFormAvailable ? 0.07 : 0) +
          (research?.eventVerification ? 0.13 : 0)
      )
    ).toFixed(4)
  );
  const modelReliability = Number(
    Math.min(
      1,
      Math.max(
        0,
        (isModelValidated ? 0.55 : validationStatus === 'TESTED' ? 0.3 : 0.1) +
          dataQualityScore * 0.45 -
          (marketConflictDetected ? 0.12 : 0)
      )
    ).toFixed(4)
  );

  const mktLow = cand.market.toLowerCase();
  const selLow = cand.selection.toLowerCase();
  const pPrior =
    mktLow === 'match result (1x2)'
      ? selLow.includes('draw')
        ? 0.26
        : 0.37
      : mktLow === 'double chance'
        ? 0.6667
        : mktLow === 'correct score'
          ? 0.08
          : mktLow === 'result & total goals' || mktLow === 'btts & result'
            ? 0.25
            : 0.5;
  const pRaw = probTriplet.modelProbability;
  const divergenceDelta =
    pRaw !== null && probTriplet.bookmakerImpliedProbability !== null
      ? Number(Math.abs(pRaw - probTriplet.bookmakerImpliedProbability).toFixed(4))
      : null;
  const divergenceFlagged = Boolean(marketConflictDetected || (divergenceDelta !== null && divergenceDelta > 0.18));
  const shrinkageWeight = Number(
    Math.min(
      0.32,
      Math.max(0.04, 0.04 + (1 - dataQualityScore) * 0.22 + (divergenceFlagged ? 0.08 : 0))
    ).toFixed(4)
  );
  const minProbBound = cand.market.toLowerCase() === 'correct score' ? 0.0005 : 0.05;
  const conservativeTarget = pRaw !== null ? Math.min(pRaw, pPrior) : pPrior;
  const shrunkRaw =
    pRaw !== null
      ? (1 - shrinkageWeight) * pRaw + shrinkageWeight * conservativeTarget
      : null;
  const penalizedRaw =
    pRaw !== null && shrunkRaw !== null
      ? pRaw > pPrior
        ? shrunkRaw
        : pRaw - shrinkageWeight * 0.28 * Math.min(pRaw, 0.25)
      : null;
  const pCons =
    pRaw !== null && penalizedRaw !== null
      ? Number(
          Math.min(
            pRaw,
            0.95,
            Math.max(minProbBound, penalizedRaw)
          ).toFixed(4)
        )
      : null;
  const halfWidth = Number(
    Math.min(0.18, Math.max(0.025, estimatedUncertainty ?? (1 - dataQualityScore) * 0.14)).toFixed(4)
  );
  const uncertaintyLow =
    pCons !== null ? Number(Math.max(0.01, pCons - halfWidth).toFixed(4)) : null;
  const uncertaintyHigh =
    pRaw !== null ? Number(Math.min(0.99, Math.max(pCons ?? pRaw, pRaw + halfWidth * 0.65)).toFixed(4)) : null;

  const validOdds = cand.bestOdds && cand.bestOdds > 1.0 ? cand.bestOdds : null;
  const evRaw = pRaw !== null && validOdds !== null ? Number((pRaw * validOdds - 1).toFixed(4)) : null;
  const evCons = pCons !== null && validOdds !== null ? Number((pCons * validOdds - 1).toFixed(4)) : null;

  const stage4Quant: Stage4QuantitativeMetrics = {
    pRaw,
    pCons,
    pPrior: Number(pPrior.toFixed(4)),
    shrinkageWeight,
    dataQualityScore,
    modelReliability,
    divergenceDelta,
    divergenceFlagged,
    evRaw,
    evCons,
    uncertaintyLow,
    uncertaintyHigh,
  };

  return {
    estimatedProbability: compatEstimatedProbability,
    evidenceStrength: Number(evidenceStrength.toFixed(2)),
    hasCompleteStatisticalData,
    hasMarketModelCoverage,
    validationStatus,
    isModelValidated,
    marketImpliedFair,
    marketConflictDetected,
    methodology,
    signals,
    risks,
    externalSignalsUsed,
    poissonMatrix,
    alternativeOptions,
    modelEvaluation,
    stage4Quant,
  };
}
