import fs from 'node:fs';
import path from 'node:path';
import { computeFootballPoissonMatrix } from '../server/engine/quantModels';
import { deVigProbabilities } from '../server/engine/sourceCalibration';
import {
  evaluateWalkForwardBlend,
  type MarketBlendBundle,
  type MarketBlendFitRow,
  type MarketBlendPair,
} from '../server/engine/marketBlend';

interface FootballClosingRow {
  dateIso: string;
  season: string;
  league: string;
  homeTeam: string;
  awayTeam: string;
  fthg: number;
  ftag: number;
  psch?: number;
  pscd?: number;
  psca?: number;
  b365ch?: number;
  b365cd?: number;
  b365ca?: number;
  avgch?: number;
  avgcd?: number;
  avgca?: number;
  pcOver25?: number;
  pcUnder25?: number;
  b365cOver25?: number;
  b365cUnder25?: number;
  avgcOver25?: number;
  avgcUnder25?: number;
  ahch?: number;
  pcAhh?: number;
  pcAha?: number;
  b365cAhh?: number;
  b365cAha?: number;
}

interface TeamState {
  played: number;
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

function emptyTeamState(): TeamState {
  return {
    played: 0,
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

function parseOdds(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 1.0 ? n : undefined;
}

function parseNum(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) ? n : undefined;
}

function parseCsv(csvText: string, season: string, league: string): FootballClosingRow[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  const header = lines[0].split(',').map((h) => h.trim().replace(/^\uFEFF/, ''));
  const idx = (col: string) => header.indexOf(col);

  const iDate = idx('Date');
  const iHome = idx('HomeTeam');
  const iAway = idx('AwayTeam');
  const iFthg = idx('FTHG');
  const iFtag = idx('FTAG');
  if (iDate < 0 || iHome < 0 || iAway < 0 || iFthg < 0 || iFtag < 0) return [];

  const rows: FootballClosingRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',');
    const dateRaw = cols[iDate]?.trim();
    const homeTeam = cols[iHome]?.trim();
    const awayTeam = cols[iAway]?.trim();
    const fthg = Number(cols[iFthg]);
    const ftag = Number(cols[iFtag]);
    if (!dateRaw || !homeTeam || !awayTeam || !Number.isFinite(fthg) || !Number.isFinite(ftag)) {
      continue;
    }
    let dateIso = dateRaw;
    const dmy = dateRaw.match(/^(\d{2})\/(\d{2})\/(\d{2,4})$/);
    if (dmy) {
      const year = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
      dateIso = `${year}-${dmy[2]}-${dmy[1]}`;
    }

    rows.push({
      dateIso,
      season,
      league,
      homeTeam,
      awayTeam,
      fthg,
      ftag,
      psch: parseOdds(cols[idx('PSCH')]),
      pscd: parseOdds(cols[idx('PSCD')]),
      psca: parseOdds(cols[idx('PSCA')]),
      b365ch: parseOdds(cols[idx('B365CH')]),
      b365cd: parseOdds(cols[idx('B365CD')]),
      b365ca: parseOdds(cols[idx('B365CA')]),
      avgch: parseOdds(cols[idx('AvgCH')]),
      avgcd: parseOdds(cols[idx('AvgCD')]),
      avgca: parseOdds(cols[idx('AvgCA')]),
      pcOver25: parseOdds(cols[idx('PC>2.5')]),
      pcUnder25: parseOdds(cols[idx('PC<2.5')]),
      b365cOver25: parseOdds(cols[idx('B365C>2.5')]),
      b365cUnder25: parseOdds(cols[idx('B365C<2.5')]),
      avgcOver25: parseOdds(cols[idx('AvgC>2.5')]),
      avgcUnder25: parseOdds(cols[idx('AvgC<2.5')]),
      ahch: parseNum(cols[idx('AHCh')]),
      pcAhh: parseOdds(cols[idx('PCAHH')]),
      pcAha: parseOdds(cols[idx('PCAHA')]),
      b365cAhh: parseOdds(cols[idx('B365CAHH')]),
      b365cAha: parseOdds(cols[idx('B365CAHA')]),
    });
  }
  return rows;
}

function poissonProb(k: number, lambda: number): number {
  let p = Math.exp(-lambda);
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}

function closingHalfHandicapProbHome(lambdaH: number, lambdaA: number, ahLine: number): number {
  // Home wins AH iff (homeGoals - awayGoals) + ahLine > 0
  let win = 0;
  const maxG = 9;
  const pH = Array.from({ length: maxG + 1 }, (_, i) => poissonProb(i, lambdaH));
  const pA = Array.from({ length: maxG + 1 }, (_, j) => poissonProb(j, lambdaA));
  for (let i = 0; i <= maxG; i++) {
    for (let j = 0; j <= maxG; j++) {
      if (i - j + ahLine > 0) win += pH[i] * pA[j];
    }
  }
  return Math.min(0.99, Math.max(0.01, win));
}

async function main() {
  const seasons = ['2324', '2425', '2526', '2627'];
  const leagues = ['E0', 'D1', 'I1', 'SP1', 'F1'];
  const datasetsUsed: string[] = [];
  const allMatches: FootballClosingRow[] = [];

  for (const season of seasons) {
    for (const league of leagues) {
      const url = `https://www.football-data.co.uk/mmz4281/${season}/${league}.csv`;
      try {
        const res = await fetch(url, { redirect: 'follow' });
        if (!res.ok) continue;
        const text = await res.text();
        const parsed = parseCsv(text, season, league);
        if (parsed.length > 0) {
          datasetsUsed.push(url);
          allMatches.push(...parsed);
        }
      } catch (err) {
        console.error(`Failed ${url}:`, err);
      }
    }
  }

  allMatches.sort((a, b) => a.dateIso.localeCompare(b.dateIso));
  console.log(`Loaded ${allMatches.length} football matches across ${datasetsUsed.length} CSV files.`);

  const pairs = new Map<string, MarketBlendPair[]>();
  const pushPair = (key: string, pair: MarketBlendPair) => {
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key)!.push(pair);
  };

  // Match backtestHarness.ts per-season-league rolling Poisson model exactly (zero leakage)
  const leagueTeams = new Map<string, Map<string, TeamState>>();
  const leagueTotals = new Map<string, { games: number; homeGoals: number; awayGoals: number }>();

  for (const m of allMatches) {
    const lk = `${m.season}::${m.league}`;
    if (!leagueTeams.has(lk)) leagueTeams.set(lk, new Map());
    const table = leagueTeams.get(lk)!;
    const hState = table.get(m.homeTeam) ?? emptyTeamState();
    const aState = table.get(m.awayTeam) ?? emptyTeamState();
    const lt = leagueTotals.get(lk) ?? { games: 0, homeGoals: 0, awayGoals: 0 };

    if (hState.played >= 5 && aState.played >= 5) {
      const leagueAvgPerTeam =
        lt.games >= 20 ? (lt.homeGoals + lt.awayGoals) / (2 * lt.games) : 1.35;
      const hGfAvg = hState.gf / hState.played;
      const hGaAvg = hState.ga / hState.played;
      const aGfAvg = aState.gf / aState.played;
      const aGaAvg = aState.ga / aState.played;

      const hGF =
        hState.homePlayed >= 3 ? (hState.homeGf / hState.homePlayed) * 0.65 + hGfAvg * 0.35 : hGfAvg;
      const hGA =
        hState.homePlayed >= 3 ? (hState.homeGa / hState.homePlayed) * 0.65 + hGaAvg * 0.35 : hGaAvg;
      const aGF =
        aState.awayPlayed >= 3 ? (aState.awayGf / aState.awayPlayed) * 0.65 + aGfAvg * 0.35 : aGfAvg;
      const aGA =
        aState.awayPlayed >= 3 ? (aState.awayGa / aState.awayPlayed) * 0.65 + aGaAvg * 0.35 : aGaAvg;

      const shrinkH = hState.played / (hState.played + 10);
      const shrinkA = aState.played / (aState.played + 10);
      const hAtk = (shrinkH * hGF + (1 - shrinkH) * leagueAvgPerTeam) / leagueAvgPerTeam;
      const hDef = (shrinkH * hGA + (1 - shrinkH) * leagueAvgPerTeam) / leagueAvgPerTeam;
      const aAtk = (shrinkA * aGF + (1 - shrinkA) * leagueAvgPerTeam) / leagueAvgPerTeam;
      const aDef = (shrinkA * aGA + (1 - shrinkA) * leagueAvgPerTeam) / leagueAvgPerTeam;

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
      const totalGoals = m.fthg + m.ftag;

      // 1X2 closing odds (Pinnacle preferred -> Bet365 -> Avg)
      const o1x2 =
        m.psch && m.pscd && m.psca
          ? [m.psch, m.pscd, m.psca]
          : m.b365ch && m.b365cd && m.b365ca
            ? [m.b365ch, m.b365cd, m.b365ca]
            : m.avgch && m.avgcd && m.avgca
              ? [m.avgch, m.avgcd, m.avgca]
              : null;

      if (o1x2) {
        const [pMH, pMD, pMA] = deVigProbabilities(o1x2);
        const yH: 0 | 1 = m.fthg > m.ftag ? 1 : 0;
        const yD: 0 | 1 = m.fthg === m.ftag ? 1 : 0;
        const yA: 0 | 1 = m.fthg < m.ftag ? 1 : 0;

        // 1X2 pooled & per side
        pushPair('Match Result (1X2)::HOME::ALL', { dateIso: m.dateIso, pModel: matrix.homeWin, pMarket: pMH, outcome: yH });
        pushPair('Match Result (1X2)::DRAW::ALL', { dateIso: m.dateIso, pModel: matrix.draw, pMarket: pMD, outcome: yD });
        pushPair('Match Result (1X2)::AWAY::ALL', { dateIso: m.dateIso, pModel: matrix.awayWin, pMarket: pMA, outcome: yA });
        pushPair('Match Result (1X2)::ALL::ALL', { dateIso: m.dateIso, pModel: matrix.homeWin, pMarket: pMH, outcome: yH });

        // Double Chance (derived directly from exact 1X2 closing probs)
        pushPair('Double Chance::1X::ALL', { dateIso: m.dateIso, pModel: matrix.dc1X, pMarket: pMH + pMD, outcome: m.fthg >= m.ftag ? 1 : 0 });
        pushPair('Double Chance::X2::ALL', { dateIso: m.dateIso, pModel: matrix.dcX2, pMarket: pMD + pMA, outcome: m.fthg <= m.ftag ? 1 : 0 });
        pushPair('Double Chance::12::ALL', { dateIso: m.dateIso, pModel: matrix.dc12, pMarket: pMH + pMA, outcome: m.fthg !== m.ftag ? 1 : 0 });
        pushPair('Double Chance::ALL::ALL', { dateIso: m.dateIso, pModel: matrix.dc1X, pMarket: pMH + pMD, outcome: m.fthg >= m.ftag ? 1 : 0 });

        // Draw No Bet (conditional excluding draws)
        if (m.fthg !== m.ftag) {
          const dnbModelH = matrix.homeWin / Math.max(0.01, matrix.homeWin + matrix.awayWin);
          const dnbMktH = pMH / Math.max(0.01, pMH + pMA);
          pushPair('Draw No Bet::HOME::ALL', { dateIso: m.dateIso, pModel: dnbModelH, pMarket: dnbMktH, outcome: yH });
          pushPair('Draw No Bet::AWAY::ALL', { dateIso: m.dateIso, pModel: 1 - dnbModelH, pMarket: 1 - dnbMktH, outcome: yA });
          pushPair('Draw No Bet::ALL::ALL', { dateIso: m.dateIso, pModel: dnbModelH, pMarket: dnbMktH, outcome: yH });
        }
      }

      // O/U 2.5 closing odds
      const oOU =
        m.pcOver25 && m.pcUnder25
          ? [m.pcOver25, m.pcUnder25]
          : m.b365cOver25 && m.b365cUnder25
            ? [m.b365cOver25, m.b365cUnder25]
            : m.avgcOver25 && m.avgcUnder25
              ? [m.avgcOver25, m.avgcUnder25]
              : null;
      if (oOU) {
        const [pMO, pMU] = deVigProbabilities(oOU);
        const yO: 0 | 1 = totalGoals > 2.5 ? 1 : 0;
        pushPair('Total Goals O/U::OVER::2.5', { dateIso: m.dateIso, pModel: matrix.over25, pMarket: pMO, outcome: yO });
        pushPair('Total Goals O/U::UNDER::2.5', { dateIso: m.dateIso, pModel: matrix.under25, pMarket: pMU, outcome: totalGoals < 2.5 ? 1 : 0 });
        pushPair('Total Goals O/U::ALL::ALL', { dateIso: m.dateIso, pModel: matrix.over25, pMarket: pMO, outcome: yO });
      }

      // Closing AH half-goal line (no push)
      const oAH =
        m.ahch !== undefined && Math.abs(Math.abs(m.ahch) % 1 - 0.5) < 0.001
          ? m.pcAhh && m.pcAha
            ? [m.pcAhh, m.pcAha]
            : m.b365cAhh && m.b365cAha
              ? [m.b365cAhh, m.b365cAha]
              : null
          : null;
      if (oAH && m.ahch !== undefined) {
        const [pMHomeAH] = deVigProbabilities(oAH);
        const pModelHomeAH = closingHalfHandicapProbHome(matrix.lambdaHome, matrix.lambdaAway, m.ahch);
        const yHomeAH: 0 | 1 = m.fthg - m.ftag + m.ahch > 0 ? 1 : 0;
        pushPair('Handicap::HOME::CLOSING_AH_HALF', { dateIso: m.dateIso, pModel: pModelHomeAH, pMarket: pMHomeAH, outcome: yHomeAH });
        pushPair('Handicap::AWAY::CLOSING_AH_HALF', { dateIso: m.dateIso, pModel: 1 - pModelHomeAH, pMarket: 1 - pMHomeAH, outcome: yHomeAH === 1 ? 0 : 1 });
        pushPair('Handicap::ALL::ALL', { dateIso: m.dateIso, pModel: pModelHomeAH, pMarket: pMHomeAH, outcome: yHomeAH });
      }
    }

    // Update strictly post-match
    hState.played += 1;
    hState.gf += m.fthg;
    hState.ga += m.ftag;
    hState.homePlayed += 1;
    hState.homeGf += m.fthg;
    hState.homeGa += m.ftag;
    hState.recentResults = [...hState.recentResults, m.fthg > m.ftag ? 'W' : m.fthg === m.ftag ? 'D' : 'L'].slice(-5);
    table.set(m.homeTeam, hState);

    aState.played += 1;
    aState.gf += m.ftag;
    aState.ga += m.fthg;
    aState.awayPlayed += 1;
    aState.awayGf += m.ftag;
    aState.awayGa += m.fthg;
    aState.recentResults = [...aState.recentResults, m.ftag > m.fthg ? 'W' : m.ftag === m.fthg ? 'D' : 'L'].slice(-5);
    table.set(m.awayTeam, aState);

    leagueTotals.set(lk, {
      games: lt.games + 1,
      homeGoals: lt.homeGoals + m.fthg,
      awayGoals: lt.awayGoals + m.ftag,
    });
  }

  const datasetLabel = 'football-data.co.uk (2023/24–2026/27 E0/D1/I1/SP1/F1, Pinnacle/Bet365 closing)';
  const rows: MarketBlendFitRow[] = [];

  for (const [key, list] of pairs.entries()) {
    const [marketFamily, selectionSide, lineBucket] = key.split('::');
    rows.push(
      evaluateWalkForwardBlend({
        sport: 'Football',
        competitionGroup: 'Premier League & Top European Leagues',
        marketFamily,
        selectionSide,
        lineBucket,
        datasetSource: datasetLabel,
        pairs: list,
        burnInSize: 300,
      })
    );
  }

  // Honest records for markets/sports without free closing-odds archives
  const unavailableRows: Array<Omit<MarketBlendFitRow, 'burnInSize' | 'oosSampleSize' | 'modelOnlyBrier' | 'marketOnlyBrier' | 'walkForwardBlendBrier' | 'skillModelVsMarket' | 'skillBlendVsMarket' | 'fittedWeight' | 'activeWeight' | 'useBlend' | 'residualStdError' | 'avgWalkForwardWeight'>> = [
    {
      sport: 'Football',
      competitionGroup: 'Premier League & Top European Leagues',
      marketFamily: 'Both Teams To Score',
      selectionSide: 'ALL',
      lineBucket: 'ALL',
      datasetSource: 'football-data.co.uk (no BTTS closing odds columns)',
      deViggedBaselineAvailable: false,
      sampleSize: 0,
      note: 'No free closing-odds columns for BTTS in football-data.co.uk; using live SportyBet market probability alone (w=0).',
    },
    {
      sport: 'Football',
      competitionGroup: 'Premier League & Top European Leagues',
      marketFamily: 'Team Total',
      selectionSide: 'ALL',
      lineBucket: 'ALL',
      datasetSource: 'football-data.co.uk (no Team Total closing odds columns)',
      deViggedBaselineAvailable: false,
      sampleSize: 0,
      note: 'No free closing-odds columns for Team Totals; using live SportyBet market probability alone (w=0).',
    },
    {
      sport: 'Football',
      competitionGroup: 'Premier League & Top European Leagues',
      marketFamily: 'Result & Total Goals',
      selectionSide: 'ALL',
      lineBucket: 'ALL',
      datasetSource: 'football-data.co.uk (no combo closing odds columns)',
      deViggedBaselineAvailable: false,
      sampleSize: 0,
      note: 'No free closing-odds columns for Result & Total combos; using live SportyBet market probability alone (w=0).',
    },
    {
      sport: 'Basketball',
      competitionGroup: 'USA: NBA',
      marketFamily: 'Match Winner (incl. OT)',
      selectionSide: 'ALL',
      lineBucket: 'ALL',
      datasetSource: 'ESPN NBA scoreboard (post-match odds omitted)',
      deViggedBaselineAvailable: false,
      sampleSize: 0,
      note: 'No free historical closing-odds archive verified for NBA; using live SportyBet market probability alone (w=0).',
    },
    {
      sport: 'Basketball',
      competitionGroup: 'EuroLeague',
      marketFamily: 'Match Winner (incl. OT)',
      selectionSide: 'ALL',
      lineBucket: 'ALL',
      datasetSource: 'api-live.euroleague.net (no closing odds)',
      deViggedBaselineAvailable: false,
      sampleSize: 0,
      note: 'No free historical closing-odds archive verified for EuroLeague; using live SportyBet market probability alone (w=0).',
    },
    {
      sport: 'Ice Hockey',
      competitionGroup: 'USA: NHL',
      marketFamily: 'Match Winner (incl. OT)',
      selectionSide: 'ALL',
      lineBucket: 'ALL',
      datasetSource: 'ESPN NHL scoreboard (post-match odds omitted)',
      deViggedBaselineAvailable: false,
      sampleSize: 0,
      note: 'No free historical closing-odds archive verified for NHL; using live SportyBet market probability alone (w=0).',
    },
    {
      sport: 'Ice Hockey',
      competitionGroup: 'DEL / DEL2 (Germany)',
      marketFamily: 'Match Winner (incl. OT)',
      selectionSide: 'ALL',
      lineBucket: 'ALL',
      datasetSource: 'OpenLigaDB (no closing odds)',
      deViggedBaselineAvailable: false,
      sampleSize: 0,
      note: 'No free historical closing-odds archive verified for DEL/DEL2; using live SportyBet market probability alone (w=0).',
    },
    {
      sport: 'Tennis',
      competitionGroup: 'ATP / WTA / Challenger / ITF',
      marketFamily: 'Match Winner',
      selectionSide: 'ALL',
      lineBucket: 'ALL',
      datasetSource: 'tennis-data.co.uk returned HTTP 404; Sackmann CSVs contain no odds',
      deViggedBaselineAvailable: false,
      sampleSize: 0,
      note: 'No free historical closing-odds archive verified for tennis tours; using live SportyBet market probability alone (w=0).',
    },
  ];

  for (const u of unavailableRows) {
    rows.push({
      ...u,
      burnInSize: 0,
      oosSampleSize: 0,
      modelOnlyBrier: null,
      marketOnlyBrier: null,
      walkForwardBlendBrier: null,
      skillModelVsMarket: null,
      skillBlendVsMarket: null,
      fittedWeight: 0,
      activeWeight: 0,
      useBlend: false,
      residualStdError: null,
      avgWalkForwardWeight: null,
    });
  }

  const bundle: MarketBlendBundle = {
    generatedAt: new Date().toISOString(),
    methodology:
      'Strictly chronological walk-forward 1-parameter linear blend pBlend = w * pModel + (1 - w) * pMarket (w in [0, 1]), fit at each step t strictly on matches [0..t-1] by exact closed-form Brier minimization (burn-in=300 pairs). Deploys blend ONLY when walk-forward out-of-sample Brier <= de-vigged closing market Brier and final w >= 0.01; otherwise falls back to w=0 (market probability alone).',
    datasetsUsed,
    rows,
  };

  const outPath = path.resolve(process.cwd(), 'server/data/marketBlendParams.json');
  fs.writeFileSync(outPath, JSON.stringify(bundle, null, 2) + '\n', 'utf-8');
  console.log(`\nWrote ${rows.length} blend rows to ${outPath}\n`);

  console.table(
    rows
      .filter((r) => r.deViggedBaselineAvailable)
      .map((r) => ({
        family: r.marketFamily,
        side: r.selectionSide,
        line: r.lineBucket,
        n: r.sampleSize,
        oos: r.oosSampleSize,
        modelBrier: r.modelOnlyBrier,
        mktBrier: r.marketOnlyBrier,
        blendBrier: r.walkForwardBlendBrier,
        skillMdlPct: r.skillModelVsMarket !== null ? (r.skillModelVsMarket * 100).toFixed(3) + '%' : '-',
        skillBlendPct: r.skillBlendVsMarket !== null ? (r.skillBlendVsMarket * 100).toFixed(3) + '%' : '-',
        fitW: r.fittedWeight,
        actW: r.activeWeight,
        useBlend: r.useBlend,
      }))
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
