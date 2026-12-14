import type { DeduplicatedCandidate } from '../collectors/deduplicator';
import { isPeriodMarket, resolveSelectionSide } from '../logic/marketMath';
import type { ExternalFixtureResearch } from './externalResearch';
import {
  getEffectiveSportValidationStatus,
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
  over15: number;
  under15: number;
  over25: number;
  under25: number;
  over35: number;
  under35: number;
  bttsYes: number;
  bttsNo: number;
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

  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  let over05 = 0;
  let over15 = 0;
  let over25 = 0;
  let over35 = 0;
  let bttsYes = 0;
  let totalMass = 0;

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
      totalMass += cell;

      if (h > a) homeWin += cell;
      else if (h === a) draw += cell;
      else awayWin += cell;

      const sum = h + a;
      if (sum >= 1) over05 += cell;
      if (sum >= 2) over15 += cell;
      if (sum >= 3) over25 += cell;
      if (sum >= 4) over35 += cell;
      if (h >= 1 && a >= 1) bttsYes += cell;
    }
  }

  const norm = totalMass > 0 ? totalMass : 1;
  homeWin /= norm;
  draw /= norm;
  awayWin /= norm;
  over05 /= norm;
  over15 /= norm;
  over25 /= norm;
  over35 /= norm;
  bttsYes /= norm;

  const clamp = (x: number) => Number(Math.min(0.95, Math.max(0.05, x)).toFixed(4));

  return {
    lambdaHome: Number(lambdaHome.toFixed(2)),
    lambdaAway: Number(lambdaAway.toFixed(2)),
    homeWin: clamp(homeWin),
    draw: clamp(draw),
    awayWin: clamp(awayWin),
    dc1X: clamp(homeWin + draw),
    dcX2: clamp(draw + awayWin),
    dc12: clamp(homeWin + awayWin),
    over05: clamp(over05),
    over15: clamp(over15),
    under15: clamp(1 - over15),
    over25: clamp(over25),
    under25: clamp(1 - over25),
    over35: clamp(over35),
    under35: clamp(1 - over35),
    bttsYes: clamp(bttsYes),
    bttsNo: clamp(1 - bttsYes),
  };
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
    const leagueAvg = 1.35;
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

    lambdaHome = Math.min(3.5, Math.max(0.3, leagueAvg * hAtk * aDef * 1.07));
    lambdaAway = Math.min(3.2, Math.max(0.25, leagueAvg * aAtk * hDef * 0.94));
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

  // Refine only with independent bookmaker consensus. Prediction-site percentages
  // are source opinions and must never feed BetPulse's own probability model.
  const bm = research?.bookmakerConsensus;
  const fairH = bm?.fairHomeProb;
  const fairA = bm?.fairAwayProb;

  if (fairH && fairA && fairH > 0.05 && fairA > 0.05) {
    let expectedTotal = 2.62;
    if (bm?.totalLine && bm.fairOverProb && bm.fairUnderProb) {
      expectedTotal = bm.totalLine + (bm.fairOverProb - bm.fairUnderProb) * 0.85;
    }
    const shareHome = fairH / (fairH + fairA);
    const marketLambdaH = expectedTotal * (0.2 + 0.65 * shareHome);
    const marketLambdaA = Math.max(0.28, expectedTotal - marketLambdaH);

    if (hasEmpiricalTeamStats) {
      lambdaHome = lambdaHome * 0.68 + marketLambdaH * 0.32;
      lambdaAway = lambdaAway * 0.68 + marketLambdaA * 0.32;
    } else {
      lambdaHome = marketLambdaH;
      lambdaAway = marketLambdaA;
    }
    notes.push(
      `Market total/1X2 cross-check blended: expected total ≈ ${(lambdaHome + lambdaAway).toFixed(2)} goals.`
    );
  }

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
  // Result+total combinations and whole/quarter-line handicaps are not modelled.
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

  let estimatedProbability = 0.5;
  let hasCompleteStatisticalData = false;
  let hasMarketModelCoverage = true;
  let marketConflictDetected = false;
  const validationStatus: ModelValidationStatus = getEffectiveSportValidationStatus(
    cand.sport,
    cand.competition,
    research?.standingsContext?.competitionName
  );
  const isModelValidated = isDeskPublicationAllowedForStatus(validationStatus);
  let methodology = 'Sport-Specific Independent Statistical & Market Calibration Model';
  let poissonMatrix: PoissonMarketMatrix | undefined;
  const alternativeOptions: EvaluatedMarketOption[] = [];

  if (sportLow === 'football') {
    methodology = 'Football Dixon-Coles Bivariate Poisson + Elo Rating & Home/Away Split Model';
    const strengths = estimateFootballStrengths(cand, research);
    signals.push(...strengths.sourcesNote);
    poissonMatrix = computeFootballPoissonMatrix(strengths.lambdaHome, strengths.lambdaAway);

    const poissonProb = lookupFootballPoissonProb(
      poissonMatrix,
      cand.market,
      cand.selection,
      cand.homeTeam,
      cand.awayTeam
    );

    const hasStandingsOrForm = strengths.hasEmpiricalTeamStats;
    hasMarketModelCoverage = poissonProb !== null;
    const hasConsensusOrVerification = Boolean(bm || research?.eventVerification);
    hasCompleteStatisticalData =
      hasStandingsOrForm && hasConsensusOrVerification && hasMarketModelCoverage;

    const weights: Array<{ prob: number; w: number }> = [];
    if (poissonProb !== null) {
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
    if (strengths.eloHomeWinProb !== null) {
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

    // Multi-bookmaker consensus sanity check (secondary weight, never sole driver)
    if (hasStandingsOrForm && hasMarketModelCoverage && bm?.fairHomeProb && cand.market === 'Match Winner') {
      const selL = cand.selection.toLowerCase();
      const bmProb = selL.includes('(1)')
        ? bm.fairHomeProb
        : selL.includes('(2)')
          ? bm.fairAwayProb
          : undefined;
      if (bmProb) {
        weights.push({ prob: bmProb, w: 0.22 });
        signals.push(`Multi-bookmaker fair market probability: ${(bmProb * 100).toFixed(1)}%.`);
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

    if (marketImpliedFair !== null && hasStandingsOrForm && hasMarketModelCoverage) {
      if (poissonProb !== null && poissonProb - marketImpliedFair > 0.22) {
        marketConflictDetected = true;
        risks.push(
          `Bookmaker odds diverge sharply below model projection (${(marketImpliedFair * 100).toFixed(
            1
          )}% implied vs ${(poissonProb * 100).toFixed(1)}% statistical); unpriced team news risk possible.`
        );
      }
    }

    if (!hasMarketModelCoverage) {
      weights.length = 0;
      estimatedProbability = 0.5;
      risks.push('No validated probability calculation exists for this exact football market; bookmaker odds cannot substitute for a model estimate.');
    }

    if (weights.length > 0) {
      const sumW = weights.reduce((a, b) => a + b.w, 0);
      estimatedProbability = weights.reduce((a, b) => a + b.prob * b.w, 0) / sumW;
    } else if (!strengths.hasEmpiricalTeamStats) {
      // The default Poisson lambdas are a broad prior, not evidence about this fixture.
      estimatedProbability = 0.5;
      risks.push(
        'No match-specific team statistics, verified recent form, or usable market reference; probability held neutral and the pick should not qualify.'
      );
    }

    // Informational market breakdown (strictly metadata, no pick-swapping or synthetic odds)
    const candidateAlts: Array<{ market: string; selection: string; prob: number }> = [
      { market: 'Match Winner', selection: `${cand.homeTeam} Win (1)`, prob: poissonMatrix.homeWin },
      { market: 'Match Winner', selection: `${cand.awayTeam} Win (2)`, prob: poissonMatrix.awayWin },
      { market: 'Double Chance', selection: `1X (${cand.homeTeam} or Draw)`, prob: poissonMatrix.dc1X },
      { market: 'Double Chance', selection: `X2 (Draw or ${cand.awayTeam})`, prob: poissonMatrix.dcX2 },
      { market: 'Over 1.5 Goals', selection: 'Over 1.5 Goals', prob: poissonMatrix.over15 },
      { market: 'Over 2.5 Goals', selection: 'Over 2.5 Goals', prob: poissonMatrix.over25 },
      { market: 'Under 3.5 Goals', selection: 'Under 3.5 Goals', prob: poissonMatrix.under35 },
      { market: 'Both Teams To Score', selection: 'BTTS Yes (GG)', prob: poissonMatrix.bttsYes },
    ];

    if (hasStandingsOrForm) {
      for (const alt of candidateAlts) {
        const isSource =
          alt.market.toLowerCase() === cand.market.toLowerCase() &&
          alt.selection.toLowerCase() === cand.selection.toLowerCase();
        const oddsUsed = isSource ? cand.bestOdds : null;
        const ev = oddsUsed ? Number((alt.prob * oddsUsed - 1).toFixed(4)) : null;
        alternativeOptions.push({
          market: alt.market,
          selection: alt.selection,
          estimatedProbability: alt.prob,
          odds: oddsUsed,
          expectedValue: ev,
          riskAdjustedScore: Number(alt.prob.toFixed(4)),
          isSourceProposed: isSource,
          note: `Poisson prob ${(alt.prob * 100).toFixed(1)}% (λ=${poissonMatrix.lambdaHome}/${poissonMatrix.lambdaAway})`,
        });
      }
    } else {
      // Do not expose alternatives derived only from generic league priors as fixture probabilities.
      poissonMatrix = undefined;
    }

    if (!hasCompleteStatisticalData) {
      risks.push(
        'Incomplete statistical profile (missing standings GF/GA splits or recent form verification); held below VERY STRONG qualification.'
      );
    }

    if (cand.market === 'Correct Score') {
      estimatedProbability = Math.min(estimatedProbability, 0.24);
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
      : `${bballRes.methodology} (Tested — Not Yet Validated)`;

    const inScope = isCompetitionSupportedForSport('Basketball', cand.competition, stB?.competitionName);
    const weights: Array<{ prob: number; w: number }> = [];
    if (bballRes.probability !== null && bballRes.hasSufficientStats) {
      weights.push({ prob: bballRes.probability, w: 0.65 });
      signals.push(...bballRes.signals);
    }

    if (bballRes.hasSufficientStats && bm?.totalLine && bm.fairOverProb && cand.market.toLowerCase().includes('points')) {
      const lineMatch = cand.selection.match(/(over|under)\s*(\d+(?:\.\d+)?)/i);
      if (lineMatch) {
        const targetLine = Number(lineMatch[2]);
        const estMean = bm.totalLine + (bm.fairOverProb - 0.5) * 7.5;
        const z = (estMean - targetLine) / 14.5;
        const pOver = normalCdf(z);
        const pModel = lineMatch[1].toLowerCase() === 'over' ? pOver : 1 - pOver;
        weights.push({ prob: pModel, w: 0.25 });
        signals.push(
          `Basketball Pace-Total market cross-check (μ=${estMean.toFixed(1)}, σ=14.5) estimates ${(pModel * 100).toFixed(1)}%.`
        );
      }
    } else if (bballRes.hasSufficientStats && bm?.fairHomeProb && cand.market === 'Match Winner') {
      const pBm = cand.selection.toLowerCase().includes('(1)') ? bm.fairHomeProb : bm.fairAwayProb;
      if (pBm) {
        weights.push({ prob: pBm, w: 0.25 });
        signals.push(`Multi-bookmaker basketball moneyline consensus: ${(pBm * 100).toFixed(1)}%.`);
      }
    }

    if (!isModelValidated || !inScope || !bballRes.hasSufficientStats || weights.length === 0) {
      hasMarketModelCoverage = false;
      hasCompleteStatisticalData = false;
      estimatedProbability = 0.5;
      if (bballRes.probability !== null && !isModelValidated) {
        signals.push(
          `Shadow model (TESTED — Not Yet Validated): ${(bballRes.probability * 100).toFixed(1)}% (held SOURCE_ONLY pending settled validation).`
        );
      }
      risks.push(
        ...bballRes.risks,
        'Basketball live Desk qualification is currently limited to NBA markets with verified team scoring/defence rates and fixture confirmation.'
      );
    } else {
      const sumW = weights.reduce((a, b) => a + b.w, 0);
      estimatedProbability = weights.reduce((a, b) => a + b.prob * b.w, 0) / sumW;
      hasMarketModelCoverage = true;
      hasCompleteStatisticalData = bballRes.hasCompleteStats;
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
    if (hockeyRes.hasSufficientStats && bm?.fairHomeProb && cand.market === 'Match Winner') {
      const pBm = cand.selection.toLowerCase().includes('(1)') ? bm.fairHomeProb : bm.fairAwayProb;
      if (pBm) weights.push({ prob: pBm, w: 0.25 });
    }

    if (!isModelValidated || !isNhlCompetition || !hockeyRes.hasSufficientStats || weights.length === 0) {
      hasMarketModelCoverage = false;
      hasCompleteStatisticalData = false;
      estimatedProbability = 0.5;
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
      hasMarketModelCoverage = true;
      hasCompleteStatisticalData = hockeyRes.hasCompleteStats;
      if (!hasCompleteStatisticalData) {
        risks.push('Starting goaltender confirmation and recent verified form unavailable; held below VERY STRONG.');
      }
    }
    risks.push('Ice hockey outcomes depend heavily on starting goaltender form and empty-net situations.');
  } else {
    // Remaining multi-sport engines (Tennis, Table Tennis, Volleyball, Handball, Baseball, Rugby, Field Hockey, Esports)
    // Run exact sport-specific math when genuine empirical sportStats exist, while keeping Desk publication blocked
    // until validationStatus reaches VALIDATED / PRODUCTION_READY.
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

    if (sportEval) {
      methodology = sportEval.methodology;
      if (sportEval.hasSufficientStats && sportEval.probability !== null) {
        signals.push(
          ...sportEval.signals,
          `Shadow model (${validationStatus} — Not Yet Validated): ${(sportEval.probability * 100).toFixed(1)}% computed cleanly, held SOURCE_ONLY until live settled validation completes.`
        );
      }
      risks.push(...sportEval.risks);
    } else {
      methodology = `${cand.sport} Model Not Yet Validated`;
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

  // This score represents match-specific statistical/verification evidence only.
  // Odds, bookmaker consensus and calibration are useful separate inputs, not empirical team evidence.
  const hasValidatedEvidence =
    isModelValidated && hasMarketModelCoverage && ['football', 'basketball', 'ice hockey'].includes(sportLow);
  const evidenceStrength = hasValidatedEvidence ? Math.min(
    0.98,
    0.16 +
      (hasTeamStats ? 0.28 : 0) +
      (hasSiteSplits ? 0.06 : 0) +
      (hasBothTeamsForm ? 0.14 : 0) +
      (research?.eventVerification ? 0.10 : 0)
  ) : 0.16;

  return {
    estimatedProbability: Number(Math.min(0.95, Math.max(0.05, estimatedProbability)).toFixed(4)),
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
  };
}
