import type { DeduplicatedCandidate } from '../collectors/deduplicator';
import { resolveSelectionSide } from '../logic/marketMath';
import type { ExternalFixtureResearch } from './externalResearch';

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

function normalCdf(z: number): number {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t) *
      Math.exp(-x * x);
  return 0.5 * (1 + sign * y);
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

  if (/\b(1st|first|2nd|second) half\b|half time/i.test(mkt)) return null;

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
    const ouMatch = sel.match(/(over|under)\s*(\d+(?:\.\d+)?)/i);
    const stripped = selection.replace(/(over|under)\s*\d+(?:\.\d+)?/gi, ' ');
    const side = resolveSelectionSide(stripped, homeTeam, awayTeam);
    if (ouMatch && side) {
      const lam = side === 'away' ? matrix.lambdaAway : matrix.lambdaHome;
      const line = Number(ouMatch[2]);
      let pUnderEq = 0;
      for (let g = 0; g <= Math.floor(line); g++) pUnderEq += poissonPmf(lam, g);
      return Number((ouMatch[1] === 'over' ? 1 - pUnderEq : pUnderEq).toFixed(4));
    }
  }
  // Result+total combinations and handicaps are not modelled until exact joint/line
  // distributions are implemented. Do not approximate them with marginal probabilities.
  return null;
}

// Pure independent Poisson goals distribution for Ice Hockey (separate from football Dixon-Coles)
function computeHockeyOutcomeProbability(
  lambdaHome: number,
  lambdaAway: number,
  market: string,
  selection: string,
  homeTeam: string,
  awayTeam: string
): number | null {
  const maxGoals = 12;
  let homeReg = 0;
  let drawReg = 0;
  let awayReg = 0;
  const totalDist = new Map<number, number>();
  let mass = 0;

  for (let h = 0; h <= maxGoals; h++) {
    const pH = poissonPmf(lambdaHome, h);
    for (let a = 0; a <= maxGoals; a++) {
      const cell = pH * poissonPmf(lambdaAway, a);
      mass += cell;
      if (h > a) homeReg += cell;
      else if (h === a) drawReg += cell;
      else awayReg += cell;
      totalDist.set(h + a, (totalDist.get(h + a) ?? 0) + cell);
    }
  }

  const mkt = market.toLowerCase();
  const sel = selection.toLowerCase();
  const hLow = homeTeam.toLowerCase();
  const aLow = awayTeam.toLowerCase();

  const ouMatch = sel.match(/(over|under)\s*(\d+(?:\.\d+)?)/i);
  if (ouMatch) {
    const threshold = Number(ouMatch[2]);
    let pOver = 0;
    let pUnder = 0;
    for (const [tot, p] of totalDist.entries()) {
      if (tot > threshold) pOver += p / mass;
      else if (tot < threshold) pUnder += p / mass;
    }
    return Number((ouMatch[1].toLowerCase() === 'over' ? pOver : pUnder).toFixed(4));
  }

  if (mkt === 'double chance') {
    if (sel.startsWith('1x') || sel.includes('home or draw')) return Number(((homeReg + drawReg) / mass).toFixed(4));
    if (sel.startsWith('x2') || sel.includes('draw or')) return Number(((awayReg + drawReg) / mass).toFixed(4));
    if (sel.startsWith('12') || sel.includes('home or away')) return Number(((homeReg + awayReg) / mass).toFixed(4));
  }

  if (mkt === 'match winner' || mkt === 'match result (1x2)') {
    if (sel.includes('draw')) return Number((drawReg / mass).toFixed(4));
    // Moneyline incl. OT splits regulation draws ~50/50 slightly favoring stronger regulation side
    const side = resolveSelectionSide(selection, homeTeam, awayTeam);
    if (side === 'home') return Number(((homeReg + drawReg * 0.52) / mass).toFixed(4));
    if (side === 'away') return Number(((awayReg + drawReg * 0.48) / mass).toFixed(4));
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

  let estimatedProbability = 0.5;
  let hasCompleteStatisticalData = false;
  let hasMarketModelCoverage = true;
  let marketConflictDetected = false;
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
    methodology = 'Basketball Pace-Efficiency Normal Margin & Total Distribution Model';
    const stB = research?.standingsContext;
    const hForm = scoreFormArray(stB?.homeRecentForm);
    const aForm = scoreFormArray(stB?.awayRecentForm);
    const hasForm = hForm !== null && aForm !== null;
    const hasRatings = Boolean(
      stB?.homeGoalsForPerGame !== undefined &&
        stB?.homeGoalsAgainstPerGame !== undefined &&
        stB?.awayGoalsForPerGame !== undefined &&
        stB?.awayGoalsAgainstPerGame !== undefined
    );
    hasCompleteStatisticalData = Boolean(hasRatings && hForm !== null && aForm !== null && research?.eventVerification);

    const weights: Array<{ prob: number; w: number }> = [];
    if (hasRatings && stB) {
      const projH = (stB.homeGoalsForPerGame! + stB.awayGoalsAgainstPerGame!) / 2;
      const projA = (stB.awayGoalsForPerGame! + stB.homeGoalsAgainstPerGame!) / 2;
      const projTot = projH + projA;
      // Home advantage changes the margin, not the combined projected points total.
      const projMargin = projH - projA + 2.2;
      if (cand.market.toLowerCase().includes('points')) {
        const lineMatch = cand.selection.match(/(over|under)\s*(\d+(?:\.\d+)?)/i);
        if (lineMatch) {
          const targetLine = Number(lineMatch[2]);
          const z = (projTot - targetLine) / 14.5;
          const pOver = normalCdf(z);
          const pModel = lineMatch[1].toLowerCase() === 'over' ? pOver : 1 - pOver;
          weights.push({ prob: pModel, w: 0.55 });
          signals.push(
            `NBA pace-efficiency total model (proj=${projTot.toFixed(1)} vs ${targetLine}) estimates ${(
              pModel * 100
            ).toFixed(1)}%.`
          );
        }
      } else if (cand.market === 'Match Winner') {
        const side = resolveSelectionSide(cand.selection, cand.homeTeam, cand.awayTeam);
        if (side) {
          const pHome = normalCdf(projMargin / 12.2);
          const pModel = side === 'away' ? 1 - pHome : pHome;
          weights.push({ prob: pModel, w: 0.52 });
          signals.push(
            `NBA rating differential (proj margin ${projMargin >= 0 ? '+' : ''}${projMargin.toFixed(
              1
            )}) estimates ${(pModel * 100).toFixed(1)}%.`
          );
        }
      }
    }

    if ((hasRatings || hasForm) && bm?.totalLine && bm.fairOverProb && cand.market.toLowerCase().includes('points')) {
      const lineMatch = cand.selection.match(/(over|under)\s*(\d+(?:\.\d+)?)/i);
      if (lineMatch) {
        const targetLine = Number(lineMatch[2]);
        const estMean = bm.totalLine + (bm.fairOverProb - 0.5) * 7.5;
        const z = (estMean - targetLine) / 14.5;
        const pOver = normalCdf(z);
        const pModel = lineMatch[1].toLowerCase() === 'over' ? pOver : 1 - pOver;
        weights.push({ prob: pModel, w: hasRatings ? 0.3 : 0.55 });
        signals.push(
          `Basketball Pace-Total Normal CDF (μ=${estMean.toFixed(1)}, σ=14.5) estimates ${(
            pModel * 100
          ).toFixed(1)}%.`
        );
      }
    } else if ((hasRatings || hasForm) && bm?.fairHomeProb && cand.market === 'Match Winner') {
      const pBm = cand.selection.toLowerCase().includes('(1)') ? bm.fairHomeProb : bm.fairAwayProb;
      if (pBm) {
        weights.push({ prob: pBm, w: hasRatings ? 0.28 : 0.55 });
        signals.push(`Multi-bookmaker basketball moneyline consensus: ${(pBm * 100).toFixed(1)}%.`);
      }
    }

    if (hasForm && cand.market === 'Match Winner') {
      const side = resolveSelectionSide(cand.selection, cand.homeTeam, cand.awayTeam);
      if (side) {
        const formMarginEdge = (side === 'home' ? hForm! - aForm! : aForm! - hForm!) * 10;
        const pForm = normalCdf(formMarginEdge / 12.5);
        weights.push({ prob: pForm, w: 0.25 });
        signals.push(
          `Basketball form-efficiency differential estimates ${(pForm * 100).toFixed(1)}% baseline.`
        );
      }
    }

    if (weights.length > 0) {
      const sumW = weights.reduce((a, b) => a + b.w, 0);
      estimatedProbability = weights.reduce((a, b) => a + b.prob * b.w, 0) / sumW;
    }

    const isNbaCompetition = /\bnba\b/i.test(cand.competition) || /\bnba\b/i.test(stB?.competitionName ?? '');
    const isSupportedBasketballMarket = cand.market === 'Match Winner' || /^(over|under)\s+\d+(?:\.\d+)?\s+points$/i.test(cand.market);
    if (!isNbaCompetition || !isSupportedBasketballMarket || !hasRatings || !research?.eventVerification) {
      hasMarketModelCoverage = false;
      hasCompleteStatisticalData = false;
      estimatedProbability = 0.5;
      risks.push('Basketball model is currently limited to NBA moneyline and points totals with verified team scoring/defence rates and fixture confirmation.');
    }
    if (!hasCompleteStatisticalData) {
      risks.push(
        'Missing detailed team offensive/defensive ratings, pace splits, or lineup availability; capped below VERY STRONG.'
      );
    }
    risks.push('Basketball totals and spreads remain sensitive to intentional fouling, pace swings, and overtime.');
  } else if (sportLow === 'tennis' || sportLow === 'table tennis') {
    methodology = `${cand.sport} Model Not Yet Validated`;
    hasCompleteStatisticalData = false;
    hasMarketModelCoverage = false;
    estimatedProbability = 0.5;
    risks.push(`No validated ${cand.sport} player-rating, surface/format-aware probability model is connected. Recent-form proxies and market odds are not sufficient to publish a model probability.`);
  } else if (sportLow === 'ice hockey') {
    methodology = 'Ice Hockey Shot-Rate & Goaltending Poisson/Skellam Model';
    const stH = research?.standingsContext;
    const hForm = scoreFormArray(stH?.homeRecentForm);
    const aForm = scoreFormArray(stH?.awayRecentForm);
    const hasRatings = Boolean(
      stH?.homeGoalsForPerGame !== undefined &&
        stH?.homeGoalsAgainstPerGame !== undefined &&
        stH?.awayGoalsForPerGame !== undefined &&
        stH?.awayGoalsAgainstPerGame !== undefined
    );
    hasCompleteStatisticalData = Boolean(hasRatings && hForm !== null && aForm !== null && research?.eventVerification);

    const nhlAvg = 3.05;
    let lambdaHome = hasRatings
      ? nhlAvg * (stH!.homeGoalsForPerGame! / nhlAvg) * (stH!.awayGoalsAgainstPerGame! / nhlAvg) * 1.04
      : 2.85;
    let lambdaAway = hasRatings
      ? nhlAvg * (stH!.awayGoalsForPerGame! / nhlAvg) * (stH!.homeGoalsAgainstPerGame! / nhlAvg) * 0.96
      : 2.55;
    if (hForm !== null && aForm !== null) {
      lambdaHome *= 1 + (hForm - aForm) * 0.14;
      lambdaAway *= 1 - (hForm - aForm) * 0.14;
    }

    const pMod = computeHockeyOutcomeProbability(
      lambdaHome,
      lambdaAway,
      cand.market,
      cand.selection,
      cand.homeTeam,
      cand.awayTeam
    );

    const weights: Array<{ prob: number; w: number }> = [];
    if (pMod !== null && (hasRatings || (hForm !== null && aForm !== null))) {
      weights.push({ prob: pMod, w: hasRatings ? 0.62 : 0.45 });
      signals.push(
        `Hockey Poisson scoring distribution (λH=${lambdaHome.toFixed(2)}, λA=${lambdaAway.toFixed(
          2
        )}) estimates ${(pMod * 100).toFixed(1)}%.`
      );
    }
    if ((hasRatings || (hForm !== null && aForm !== null)) && bm?.fairHomeProb && cand.market === 'Match Winner') {
      const pBm = cand.selection.toLowerCase().includes('(1)') ? bm.fairHomeProb : bm.fairAwayProb;
      if (pBm) weights.push({ prob: pBm, w: 0.25 });
    }
    if (weights.length > 0) {
      const sumW = weights.reduce((a, b) => a + b.w, 0);
      estimatedProbability = weights.reduce((a, b) => a + b.prob * b.w, 0) / sumW;
    }

    const isNhlCompetition = /\bnhl\b/i.test(cand.competition) || /\bnhl\b/i.test(stH?.competitionName ?? '');
    const isSupportedHockeyMarket = cand.market === 'Match Winner' || cand.market === 'Double Chance' || /^(over|under)\s+\d+(?:\.5)\s+goals$/i.test(cand.market);
    if (!isNhlCompetition || !isSupportedHockeyMarket || !hasRatings || !research?.eventVerification) {
      hasMarketModelCoverage = false;
      hasCompleteStatisticalData = false;
      estimatedProbability = 0.5;
      risks.push('Hockey model is currently limited to NHL markets with verified team goal rates and fixture confirmation.');
    }
    if (!hasCompleteStatisticalData) {
      risks.push('Starting goaltender confirmation and shot-rate data unavailable; held below VERY STRONG.');
    }
    risks.push('Ice hockey outcomes depend heavily on starting goaltender form and empty-net situations.');
  } else {
    methodology = `${cand.sport} Model Not Yet Validated`;
    hasCompleteStatisticalData = false;
    hasMarketModelCoverage = false;
    estimatedProbability = 0.5;
    risks.push(
      `No validated independent ${cand.sport} model or match-specific performance feed is connected. Market odds are retained only as a reference; this candidate must not be published as a recommendation.`
    );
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
  const hasValidatedSportModel =
    hasMarketModelCoverage && ['football', 'basketball', 'ice hockey'].includes(sportLow);
  const evidenceStrength = hasValidatedSportModel ? Math.min(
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
