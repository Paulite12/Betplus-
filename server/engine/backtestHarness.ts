import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import type { ModelValidationStatus } from '../../src/types/prediction';
import { canonicalizeMarketFamily, resolveMarketRegistryEntry } from './marketRegistry';
import {
  computeFootballPoissonMatrix,
  lookupFootballCombinationProb,
  getCorrectScoreProbability,
} from './quantModels';
import {
  computeFootballHandicapProb,
  evaluateBasketballModel,
  evaluateIceHockeyModel,
} from './sportModels';

export interface HistoricalMatchRecord {
  dateIso: string; // YYYY-MM-DD (sorted chronologically)
  sport: 'Football' | 'Basketball' | 'Ice Hockey';
  competitionGroup: string;
  leagueId?: string;
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
  wentToOvertime?: boolean;
  regulationHomeScore?: number;
  regulationAwayScore?: number;
  closingOdds?: {
    homeWin?: number;
    draw?: number;
    awayWin?: number;
    over25?: number;
    under25?: number;
  };
}

export interface CalibrationBinSummary {
  binLabel: string;
  count: number;
  avgPred: number;
  empiricalRate: number;
}

export interface BacktestMetricRow {
  sport: string;
  competitionGroup: string;
  marketFamily: string;
  selectionSide?: string;
  lineBucket?: string;
  modelVersion: string;
  datasetSource: string;
  sampleSize: number;
  brierScore: number;
  logLoss: number;
  ece: number;
  baselineBrier: number;
  deViggedBaselineBrier?: number | null;
  deViggedSampleSize?: number | null;
  skillVsDeVigged?: number | null;
  bootstrapCiLow?: number | null;
  bootstrapCiHigh?: number | null;
  skillVsBaseline: number;
  validationStatus: ModelValidationStatus;
  settlementConfirmed: boolean;
  evaluatedAt: string;
  missingEvidenceSummary: string;
  calibrationBins: CalibrationBinSummary[];
}

export interface BacktestEvidenceBundle {
  generatedAt: string;
  modelVersion: string;
  methodology: string;
  datasetsUsed: string[];
  rows: BacktestMetricRow[];
}

interface TeamRollingState {
  played: number;
  points: number;
  gf: number;
  ga: number;
  homePlayed: number;
  homeGf: number;
  homeGa: number;
  awayPlayed: number;
  awayGf: number;
  awayGa: number;
  recentResults: string[];
}

function emptyTeamState(): TeamRollingState {
  return {
    played: 0,
    points: 0,
    gf: 0,
    ga: 0,
    homePlayed: 0,
    homeGf: 0,
    homeGa: 0,
    awayPlayed: 0,
    awayGf: 0,
    awayGa: 0,
    recentResults: [],
  };
}

function formScore(recent: string[]): number | null {
  if (recent.length === 0) return null;
  let pts = 0;
  let wSum = 0;
  for (let i = 0; i < recent.length; i++) {
    const w = 1 + i * 0.15;
    wSum += w;
    if (recent[i] === 'W') pts += w;
    else if (recent[i] === 'D') pts += 0.42 * w;
  }
  return wSum > 0 ? pts / wSum : null;
}

function scoreCalibrationMetrics(
  pairs: Array<{ prob: number; outcome: 0 | 1; baselineProb: number }>
): {
  sampleSize: number;
  brierScore: number;
  logLoss: number;
  ece: number;
  baselineBrier: number;
  skillVsBaseline: number;
  calibrationBins: CalibrationBinSummary[];
} {
  const n = pairs.length;
  if (n === 0) {
    return {
      sampleSize: 0,
      brierScore: 1,
      logLoss: 5,
      ece: 1,
      baselineBrier: 1,
      skillVsBaseline: -1,
      calibrationBins: [],
    };
  }

  let brierSum = 0;
  let logLossSum = 0;
  let baseBrierSum = 0;
  const binCount = 10;
  const bins: Array<{ preds: number[]; outcomes: number[] }> = Array.from({ length: binCount }, () => ({
    preds: [],
    outcomes: [],
  }));

  for (const { prob, outcome, baselineProb } of pairs) {
    const p = Math.min(0.9999, Math.max(0.0001, prob));
    const bp = Math.min(0.9999, Math.max(0.0001, baselineProb));
    brierSum += (p - outcome) ** 2;
    baseBrierSum += (bp - outcome) ** 2;
    logLossSum += -(outcome * Math.log(p) + (1 - outcome) * Math.log(1 - p));
    const idx = Math.min(binCount - 1, Math.max(0, Math.floor(p * binCount)));
    bins[idx].preds.push(p);
    bins[idx].outcomes.push(outcome);
  }

  let eceSum = 0;
  const calibrationBins: CalibrationBinSummary[] = [];
  for (let i = 0; i < binCount; i++) {
    const b = bins[i];
    if (b.preds.length === 0) continue;
    const avgPred = b.preds.reduce((a, x) => a + x, 0) / b.preds.length;
    const empiricalRate = b.outcomes.reduce((a, x) => a + x, 0) / b.outcomes.length;
    eceSum += (b.preds.length / n) * Math.abs(empiricalRate - avgPred);
    calibrationBins.push({
      binLabel: `${i * 10}-${(i + 1) * 10}%`,
      count: b.preds.length,
      avgPred: Number(avgPred.toFixed(4)),
      empiricalRate: Number(empiricalRate.toFixed(4)),
    });
  }

  const brierScore = Number((brierSum / n).toFixed(5));
  const baselineBrier = Number((baseBrierSum / n).toFixed(5));
  const logLoss = Number((logLossSum / n).toFixed(5));
  const ece = Number(eceSum.toFixed(5));
  const skillVsBaseline =
    baselineBrier > 0 ? Number(((baselineBrier - brierScore) / baselineBrier).toFixed(5)) : 0;

  return {
    sampleSize: n,
    brierScore,
    logLoss,
    ece,
    baselineBrier,
    skillVsBaseline,
    calibrationBins,
  };
}

export function determineStatusFromMetrics(params: {
  sport: string;
  competitionGroup: string;
  marketFamily: string;
  sampleSize: number;
  brierScore: number;
  logLoss: number;
  ece: number;
  skillVsBaseline: number;
  deViggedBaselineBrier?: number | null;
  skillVsDeVigged?: number | null;
  deViggedSampleSize?: number | null;
}): {
  status: ModelValidationStatus;
  settlementConfirmed: boolean;
  missingEvidenceSummary: string;
} {
  const reg = resolveMarketRegistryEntry(params.sport, params.marketFamily);
  if (params.marketFamily.toLowerCase() === 'correct score') {
    return {
      status: 'TESTED',
      settlementConfirmed: reg.settlementConfirmed,
      missingEvidenceSummary:
        'Exact Correct Score 0..9x0..9 full-cell calibration held at TESTED (excluded from Desk ticketing).',
    };
  }
  if (!reg.settlementConfirmed) {
    return {
      status: 'TESTED',
      settlementConfirmed: false,
      missingEvidenceSummary: `${reg.settlementStatus}: ${reg.settlementReason}`,
    };
  }
  if (params.sampleSize < 30) {
    return {
      status: 'TESTED',
      settlementConfirmed: true,
      missingEvidenceSummary: `Insufficient out-of-sample count (${params.sampleSize}/30 required for VALIDATED).`,
    };
  }
  if (!Number.isFinite(params.logLoss) || params.ece > 0.085) {
    return {
      status: 'TESTED',
      settlementConfirmed: true,
      missingEvidenceSummary: `Calibration ECE (${params.ece.toFixed(4)}) exceeds 0.085 ceiling or finite LogLoss failed.`,
    };
  }
  if (params.skillVsBaseline <= 0) {
    return {
      status: 'TESTED',
      settlementConfirmed: true,
      missingEvidenceSummary: `Negative/zero out-of-sample Brier skill (${params.skillVsBaseline.toFixed(4)} <= 0 vs expanding base-rate baseline).`,
    };
  }
  // Stage 4.4: Tier A (VALIDATED / PRODUCTION_READY) MUST match or beat the de-vigged closing-odds baseline.
  // Base-rate-only validation is explicitly disallowed.
  const hasDeVigged =
    typeof params.deViggedBaselineBrier === 'number' &&
    Number.isFinite(params.deViggedBaselineBrier) &&
    params.deViggedBaselineBrier > 0 &&
    typeof params.skillVsDeVigged === 'number' &&
    Number.isFinite(params.skillVsDeVigged) &&
    (params.deViggedSampleSize ?? params.sampleSize) >= 30;
  if (!hasDeVigged) {
    return {
      status: 'TESTED',
      settlementConfirmed: true,
      missingEvidenceSummary:
        'Missing de-vigged closing-odds baseline comparison (base-rate-only validation is disabled in Stage 4.4).',
    };
  }
  if ((params.skillVsDeVigged as number) < 0) {
    return {
      status: 'TESTED',
      settlementConfirmed: true,
      missingEvidenceSummary: `Model Brier skill vs de-vigged closing baseline is negative (${((params.skillVsDeVigged as number) * 100).toFixed(2)}%); held at TESTED.`,
    };
  }
  if (
    params.sport === 'Football' &&
    params.sampleSize >= 100 &&
    params.ece <= 0.055 &&
    (params.skillVsDeVigged as number) >= 0
  ) {
    return {
      status: 'PRODUCTION_READY',
      settlementConfirmed: true,
      missingEvidenceSummary: 'None — matches or beats de-vigged closing-odds baseline with sufficient sample, low ECE, and confirmed settlement.',
    };
  }
  return {
    status: 'VALIDATED',
    settlementConfirmed: true,
    missingEvidenceSummary:
      params.sport === 'Football' && params.sampleSize < 100
        ? `Meets VALIDATED criteria (${params.sampleSize}/100 samples toward PRODUCTION_READY; matches/beats de-vigged baseline).`
        : 'Validated out-of-sample: matches or beats de-vigged closing-odds baseline with confirmed settlement.',
  };
}

/**
 * Runs a strictly chronological walk-forward out-of-sample backtest (zero future leakage).
 * Every prediction at index t sees ONLY team states accumulated from matches strictly < t.
 */
export function runWalkForwardBacktest(
  matchesInput: HistoricalMatchRecord[],
  datasetSource: string = 'Empirical Historical Dataset'
): BacktestMetricRow[] {
  const matches = [...matchesInput].sort((a, b) => a.dateIso.localeCompare(b.dateIso));
  const nowIso = new Date().toISOString();

  // Key: `${sport}::${competitionGroup}::${marketFamily}`
  const buckets = new Map<
    string,
    {
      sport: string;
      competitionGroup: string;
      marketFamily: string;
      samples: Array<{ prob: number; outcome: 0 | 1; baselineProb: number }>;
    }
  >();

  // Rolling per-league state (no cross-match leakage)
  const leagueTeams = new Map<string, Map<string, TeamRollingState>>();
  const leagueHistoryCounts = new Map<string, { games: number; homeGoals: number; awayGoals: number }>();
  const priorOutcomeCounts = new Map<string, { n: number; wins: number }>();

  const recordSample = (
    sport: string,
    competitionGroup: string,
    marketFamily: string,
    prob: number | null,
    outcome: 0 | 1 | null
  ) => {
    if (prob === null || outcome === null || !Number.isFinite(prob)) return;
    const key = `${sport}::${competitionGroup}::${marketFamily}`;
    const priorKey = key;
    const priorStats = priorOutcomeCounts.get(priorKey) ?? { n: 0, wins: 0 };
    // Expanding prior base rate strictly BEFORE current match outcome
    const baselineProb = priorStats.n >= 10 ? priorStats.wins / priorStats.n : 0.5;
    priorOutcomeCounts.set(priorKey, {
      n: priorStats.n + 1,
      wins: priorStats.wins + outcome,
    });

    if (!buckets.has(key)) {
      buckets.set(key, { sport, competitionGroup, marketFamily, samples: [] });
    }
    buckets.get(key)!.samples.push({ prob, outcome, baselineProb });
  };

  for (const m of matches) {
    const leagueKey = `${m.sport}::${m.leagueId ?? m.competitionGroup}`;
    if (!leagueTeams.has(leagueKey)) leagueTeams.set(leagueKey, new Map());
    const table = leagueTeams.get(leagueKey)!;
    const hState = table.get(m.homeTeam) ?? emptyTeamState();
    const aState = table.get(m.awayTeam) ?? emptyTeamState();
    const leagueTot = leagueHistoryCounts.get(leagueKey) ?? { games: 0, homeGoals: 0, awayGoals: 0 };

    // Burn-in: predict out-of-sample ONLY once both teams have >= 4 prior matches in chronological sequence
    const minPrior = m.sport === 'Football' ? 5 : 4;
    if (hState.played >= minPrior && aState.played >= minPrior) {
      if (m.sport === 'Football') {
        const leagueAvgPerTeam =
          leagueTot.games >= 20
            ? (leagueTot.homeGoals + leagueTot.awayGoals) / (2 * leagueTot.games)
            : 1.35;
        const hGfAvg = hState.gf / hState.played;
        const hGaAvg = hState.ga / hState.played;
        const aGfAvg = aState.gf / aState.played;
        const aGaAvg = aState.ga / aState.played;

        const hGF =
          hState.homePlayed >= 3
            ? (hState.homeGf / hState.homePlayed) * 0.65 + hGfAvg * 0.35
            : hGfAvg;
        const hGA =
          hState.homePlayed >= 3
            ? (hState.homeGa / hState.homePlayed) * 0.65 + hGaAvg * 0.35
            : hGaAvg;
        const aGF =
          aState.awayPlayed >= 3
            ? (aState.awayGf / aState.awayPlayed) * 0.65 + aGfAvg * 0.35
            : aGfAvg;
        const aGA =
          aState.awayPlayed >= 3
            ? (aState.awayGa / aState.awayPlayed) * 0.65 + aGaAvg * 0.35
            : aGaAvg;

        // Bayesian shrinkage toward league average prevents small-sample extremity
        const shrinkH = hState.played / (hState.played + 10);
        const effHGf = shrinkH * hGF + (1 - shrinkH) * leagueAvgPerTeam;
        const effHGa = shrinkH * hGA + (1 - shrinkH) * leagueAvgPerTeam;
        const shrinkA = aState.played / (aState.played + 10);
        const effAGf = shrinkA * aGF + (1 - shrinkA) * leagueAvgPerTeam;
        const effAGa = shrinkA * aGA + (1 - shrinkA) * leagueAvgPerTeam;

        const hAtk = effHGf / leagueAvgPerTeam;
        const hDef = effHGa / leagueAvgPerTeam;
        const aAtk = effAGf / leagueAvgPerTeam;
        const aDef = effAGa / leagueAvgPerTeam;
        const rateHome = Math.max(0.25, 0.55 * (hAtk * aDef) + 0.45 * (hAtk + aDef - 1));
        const rateAway = Math.max(0.22, 0.55 * (aAtk * hDef) + 0.45 * (aAtk + hDef - 1));

        let lambdaHome = Math.min(3.5, Math.max(0.3, leagueAvgPerTeam * rateHome * 1.06));
        let lambdaAway = Math.min(3.2, Math.max(0.25, leagueAvgPerTeam * rateAway * 0.94));

        const hF = formScore(hState.recentResults);
        const aF = formScore(aState.recentResults);
        if (hF !== null && aF !== null) {
          const diff = hF - aF;
          lambdaHome = Math.max(0.25, lambdaHome * (1 + diff * 0.12));
          lambdaAway = Math.max(0.22, lambdaAway * (1 - diff * 0.12));
        }

        const matrix = computeFootballPoissonMatrix(lambdaHome, lambdaAway);
        const hGoals = m.homeScore;
        const aGoals = m.awayScore;
        const totalGoals = hGoals + aGoals;

        recordSample('Football', m.competitionGroup, 'Match Result (1X2)', matrix.homeWin, hGoals > aGoals ? 1 : 0);
        recordSample('Football', m.competitionGroup, 'Double Chance', matrix.dc1X, hGoals >= aGoals ? 1 : 0);
        recordSample('Football', m.competitionGroup, 'Total Goals O/U', matrix.over25, totalGoals > 2.5 ? 1 : 0);
        recordSample(
          'Football',
          m.competitionGroup,
          'Both Teams To Score',
          matrix.bttsYes,
          hGoals > 0 && aGoals > 0 ? 1 : 0
        );
        if (hGoals !== aGoals) {
          const dnbHome = matrix.homeWin / Math.max(0.01, matrix.homeWin + matrix.awayWin);
          recordSample('Football', m.competitionGroup, 'Draw No Bet', dnbHome, hGoals > aGoals ? 1 : 0);
        }
        const hcapProb = computeFootballHandicapProb(matrix.lambdaHome, matrix.lambdaAway, -0.5, 'home');
        recordSample('Football', m.competitionGroup, 'Handicap', hcapProb, hGoals - aGoals > 0.5 ? 1 : 0);
        const rtProb = lookupFootballCombinationProb(
          matrix,
          'Result & Total Goals',
          `${m.homeTeam} Win & Over 1.5`,
          m.homeTeam,
          m.awayTeam
        );
        recordSample(
          'Football',
          m.competitionGroup,
          'Result & Total Goals',
          rtProb,
          hGoals > aGoals && totalGoals > 1.5 ? 1 : 0
        );
        const ttProb = (() => {
          let pUnder1 = 0;
          for (const [k, v] of Object.entries(matrix.scorelineProbabilities)) {
            if (Number(k.split('-')[0]) <= 1) pUnder1 += v;
          }
          return Number((1 - pUnder1).toFixed(4));
        })();
        recordSample('Football', m.competitionGroup, 'Team Total', ttProb, hGoals > 1.5 ? 1 : 0);
        const csProb = getCorrectScoreProbability(matrix, '1-1');
        recordSample('Football', m.competitionGroup, 'Correct Score', csProb, hGoals === 1 && aGoals === 1 ? 1 : 0);
      } else if (m.sport === 'Basketball') {
        const leagueAvgPts =
          leagueTot.games >= 16
            ? Math.min(128, Math.max(92, (leagueTot.homeGoals + leagueTot.awayGoals) / (2 * leagueTot.games)))
            : 113.5;
        const wH = hState.played / (hState.played + 10);
        const wA = aState.played / (aState.played + 10);
        const hPpg = wH * (hState.gf / hState.played) + (1 - wH) * leagueAvgPts;
        const hPapg = wH * (hState.ga / hState.played) + (1 - wH) * leagueAvgPts;
        const aPpg = wA * (aState.gf / aState.played) + (1 - wA) * leagueAvgPts;
        const aPapg = wA * (aState.ga / aState.played) + (1 - wA) * leagueAvgPts;
        const mlRes = evaluateBasketballModel({
          competition: m.competitionGroup,
          homeTeam: m.homeTeam,
          awayTeam: m.awayTeam,
          market: 'Match Winner (incl. OT)',
          selection: `${m.homeTeam} Win (1)`,
          homePpg: hPpg,
          homePapg: hPapg,
          awayPpg: aPpg,
          awayPapg: aPapg,
          homeFormScore: formScore(hState.recentResults),
          awayFormScore: formScore(aState.recentResults),
          verifiedFixture: true,
        });
        recordSample(
          'Basketball',
          m.competitionGroup,
          'Match Winner (incl. OT)',
          mlRes.probability,
          m.homeScore > m.awayScore ? 1 : 0
        );
        const ouRes = evaluateBasketballModel({
          competition: m.competitionGroup,
          homeTeam: m.homeTeam,
          awayTeam: m.awayTeam,
          market: 'Over 220.5 Points',
          selection: 'Over 220.5 Points',
          homePpg: hPpg,
          homePapg: hPapg,
          awayPpg: aPpg,
          awayPapg: aPapg,
          homeFormScore: formScore(hState.recentResults),
          awayFormScore: formScore(aState.recentResults),
          verifiedFixture: true,
        });
        recordSample(
          'Basketball',
          m.competitionGroup,
          'Total Points O/U',
          ouRes.probability,
          m.homeScore + m.awayScore > 220.5 ? 1 : 0
        );
        const spRes = evaluateBasketballModel({
          competition: m.competitionGroup,
          homeTeam: m.homeTeam,
          awayTeam: m.awayTeam,
          market: 'Handicap',
          selection: `${m.homeTeam} -3.5`,
          homePpg: hPpg,
          homePapg: hPapg,
          awayPpg: aPpg,
          awayPapg: aPapg,
          homeFormScore: formScore(hState.recentResults),
          awayFormScore: formScore(aState.recentResults),
          verifiedFixture: true,
        });
        recordSample(
          'Basketball',
          m.competitionGroup,
          'Handicap',
          spRes.probability,
          m.homeScore - m.awayScore > 3.5 ? 1 : 0
        );
      } else if (m.sport === 'Ice Hockey') {
        const leagueAvg =
          leagueTot.games >= 16
            ? Math.min(3.8, Math.max(2.3, (leagueTot.homeGoals + leagueTot.awayGoals) / (2 * leagueTot.games)))
            : 3.05;
        const wH = hState.played / (hState.played + 18);
        const wA = aState.played / (aState.played + 18);
        const hGf = wH * (hState.gf / hState.played) + (1 - wH) * leagueAvg;
        const hGa = wH * (hState.ga / hState.played) + (1 - wH) * leagueAvg;
        const aGf = wA * (aState.gf / aState.played) + (1 - wA) * leagueAvg;
        const aGa = wA * (aState.ga / aState.played) + (1 - wA) * leagueAvg;
        const mlRes = evaluateIceHockeyModel({
          homeTeam: m.homeTeam,
          awayTeam: m.awayTeam,
          market: 'Match Winner (incl. OT)',
          selection: `${m.homeTeam} Win (1)`,
          homeGf: hGf,
          homeGa: hGa,
          awayGf: aGf,
          awayGa: aGa,
          leagueAvgGoals: leagueAvg,
          homeFormScore: formScore(hState.recentResults),
          awayFormScore: formScore(aState.recentResults),
          verifiedFixture: true,
        });
        recordSample(
          'Ice Hockey',
          m.competitionGroup,
          'Match Winner (incl. OT)',
          mlRes.probability,
          m.homeScore > m.awayScore ? 1 : 0
        );
        const ouRes = evaluateIceHockeyModel({
          homeTeam: m.homeTeam,
          awayTeam: m.awayTeam,
          market: 'Over 5.5 Goals',
          selection: 'Over 5.5 Goals',
          homeGf: hGf,
          homeGa: hGa,
          awayGf: aGf,
          awayGa: aGa,
          leagueAvgGoals: leagueAvg,
          homeFormScore: formScore(hState.recentResults),
          awayFormScore: formScore(aState.recentResults),
          verifiedFixture: true,
        });
        recordSample(
          'Ice Hockey',
          m.competitionGroup,
          'Total Goals O/U',
          ouRes.probability,
          m.homeScore + m.awayScore > 5.5 ? 1 : 0
        );
        const plRes = evaluateIceHockeyModel({
          homeTeam: m.homeTeam,
          awayTeam: m.awayTeam,
          market: 'Handicap',
          selection: `${m.homeTeam} -1.5`,
          homeGf: hGf,
          homeGa: hGa,
          awayGf: aGf,
          awayGa: aGa,
          leagueAvgGoals: leagueAvg,
          homeFormScore: formScore(hState.recentResults),
          awayFormScore: formScore(aState.recentResults),
          verifiedFixture: true,
        });
        recordSample(
          'Ice Hockey',
          m.competitionGroup,
          'Handicap',
          plRes.probability,
          m.homeScore - m.awayScore > 1.5 ? 1 : 0
        );
        if (m.regulationHomeScore !== undefined && m.regulationAwayScore !== undefined) {
          const regRes = evaluateIceHockeyModel({
            homeTeam: m.homeTeam,
            awayTeam: m.awayTeam,
            market: 'Match Result (1X2)',
            selection: `${m.homeTeam} Win (1)`,
            homeGf: hGf,
            homeGa: hGa,
            awayGf: aGf,
            awayGa: aGa,
            leagueAvgGoals: leagueAvg,
            homeFormScore: formScore(hState.recentResults),
            awayFormScore: formScore(aState.recentResults),
            verifiedFixture: true,
          });
          recordSample(
            'Ice Hockey',
            m.competitionGroup,
            'Match Result (1X2)',
            regRes.probability,
            m.regulationHomeScore > m.regulationAwayScore ? 1 : 0
          );
        }
      }
    }

    // Update rolling states strictly AFTER prediction & outcome scoring
    const hs = m.homeScore;
    const as = m.awayScore;
    hState.played += 1;
    hState.gf += hs;
    hState.ga += as;
    hState.homePlayed += 1;
    hState.homeGf += hs;
    hState.homeGa += as;
    hState.points += hs > as ? 3 : hs === as ? 1 : 0;
    hState.recentResults = [...hState.recentResults, hs > as ? 'W' : hs === as ? 'D' : 'L'].slice(-5);
    table.set(m.homeTeam, hState);

    aState.played += 1;
    aState.gf += as;
    aState.ga += hs;
    aState.awayPlayed += 1;
    aState.awayGf += as;
    aState.awayGa += hs;
    aState.points += as > hs ? 3 : hs === as ? 1 : 0;
    aState.recentResults = [...aState.recentResults, as > hs ? 'W' : hs === as ? 'D' : 'L'].slice(-5);
    table.set(m.awayTeam, aState);

    leagueHistoryCounts.set(leagueKey, {
      games: leagueTot.games + 1,
      homeGoals: leagueTot.homeGoals + hs,
      awayGoals: leagueTot.awayGoals + as,
    });
  }

  const rows: BacktestMetricRow[] = [];
  for (const b of buckets.values()) {
    const metrics = scoreCalibrationMetrics(b.samples);
    const statusDecision = determineStatusFromMetrics({
      sport: b.sport,
      competitionGroup: b.competitionGroup,
      marketFamily: b.marketFamily,
      sampleSize: metrics.sampleSize,
      brierScore: metrics.brierScore,
      logLoss: metrics.logLoss,
      ece: metrics.ece,
      skillVsBaseline: metrics.skillVsBaseline,
    });
    rows.push({
      sport: b.sport,
      competitionGroup: b.competitionGroup,
      marketFamily: canonicalizeMarketFamily(b.sport, b.marketFamily),
      modelVersion: ACTIVE_MODEL_VERSION,
      datasetSource,
      sampleSize: metrics.sampleSize,
      brierScore: metrics.brierScore,
      logLoss: metrics.logLoss,
      ece: metrics.ece,
      baselineBrier: metrics.baselineBrier,
      skillVsBaseline: metrics.skillVsBaseline,
      validationStatus: statusDecision.status,
      settlementConfirmed: statusDecision.settlementConfirmed,
      evaluatedAt: nowIso,
      missingEvidenceSummary: statusDecision.missingEvidenceSummary,
      calibrationBins: metrics.calibrationBins,
    });
  }

  return rows.sort((a, b) =>
    `${a.sport}::${a.competitionGroup}::${a.marketFamily}`.localeCompare(
      `${b.sport}::${b.competitionGroup}::${b.marketFamily}`
    )
  );
}

/**
 * Parses football-data.co.uk match CSV files strictly into HistoricalMatchRecord[]
 */
export function parseFootballDataUkCsv(
  csvText: string,
  competitionGroup: string,
  leagueId?: string
): HistoricalMatchRecord[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  const header = lines[0].split(',').map((h) => h.trim());
  const idxDate = header.indexOf('Date');
  const idxHome = header.indexOf('HomeTeam');
  const idxAway = header.indexOf('AwayTeam');
  const idxFthg = header.indexOf('FTHG');
  const idxFtag = header.indexOf('FTAG');
  if (idxDate < 0 || idxHome < 0 || idxAway < 0 || idxFthg < 0 || idxFtag < 0) return [];

  const records: HistoricalMatchRecord[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',');
    const dateRaw = cols[idxDate]?.trim();
    const homeTeam = cols[idxHome]?.trim();
    const awayTeam = cols[idxAway]?.trim();
    const hg = Number(cols[idxFthg]);
    const ag = Number(cols[idxFtag]);
    if (!dateRaw || !homeTeam || !awayTeam || !Number.isFinite(hg) || !Number.isFinite(ag)) continue;

    // Normalize DD/MM/YYYY or DD/MM/YY to YYYY-MM-DD
    let dateIso = dateRaw;
    const dmy = dateRaw.match(/^(\d{2})\/(\d{2})\/(\d{2,4})$/);
    if (dmy) {
      const year = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
      dateIso = `${year}-${dmy[2]}-${dmy[1]}`;
    }

    records.push({
      dateIso,
      sport: 'Football',
      competitionGroup,
      leagueId,
      homeTeam,
      awayTeam,
      homeScore: hg,
      awayScore: ag,
    });
  }
  return records;
}
