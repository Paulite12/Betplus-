import fs from 'node:fs/promises';
import path from 'node:path';
import { ACTIVE_MODEL_VERSION } from '../server/modelVersion';
import {
  parseFootballDataUkCsv,
  runWalkForwardBacktest,
  type BacktestEvidenceBundle,
  type HistoricalMatchRecord,
} from '../server/engine/backtestHarness';

const FOOTBALL_LEAGUES: Array<{ code: string; season: string; group: string }> = [
  { code: 'E0', season: '2425', group: 'Premier League & Top European Leagues' },
  { code: 'D1', season: '2425', group: 'Premier League & Top European Leagues' },
  { code: 'I1', season: '2425', group: 'Premier League & Top European Leagues' },
  { code: 'SP1', season: '2425', group: 'Premier League & Top European Leagues' },
  { code: 'F1', season: '2425', group: 'Premier League & Top European Leagues' },
];

async function fetchFootballCsvMatches(): Promise<{ matches: HistoricalMatchRecord[]; sources: string[] }> {
  const matches: HistoricalMatchRecord[] = [];
  const sources: string[] = [];
  for (const l of FOOTBALL_LEAGUES) {
    const url = `https://www.football-data.co.uk/mmz4281/${l.season}/${l.code}.csv`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) continue;
      const csv = await res.text();
      const parsed = parseFootballDataUkCsv(csv, l.group, l.code);
      matches.push(...parsed);
      sources.push(url);
    } catch {
      // ignore unreachable archive
    }
  }
  return { matches, sources };
}

async function fetchEspnScoreboardWindow(params: {
  sport: 'Basketball' | 'Ice Hockey';
  competitionGroup: string;
  espnPath: string;
  dates: string[];
}): Promise<{ matches: HistoricalMatchRecord[]; sourceLabel: string }> {
  const seen = new Set<string>();
  const matches: HistoricalMatchRecord[] = [];

  for (let i = 0; i < params.dates.length; i += 6) {
    const chunk = params.dates.slice(i, i + 6);
    const settled = await Promise.allSettled(
      chunk.map(async (yyyymmdd) => {
        const url = `https://site.api.espn.com/apis/site/v2/sports/${params.espnPath}/scoreboard?dates=${yyyymmdd}`;
        const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
        if (!res.ok) return [];
        const json = (await res.json()) as {
          events?: Array<{
            id?: string;
            date?: string;
            competitions?: Array<{
              status?: { type?: { completed?: boolean }; period?: number };
              competitors?: Array<{
                homeAway?: string;
                team?: { displayName?: string };
                score?: string;
                linescores?: Array<{ value?: number }>;
              }>;
            }>;
          }>;
        };
        const dayMatches: HistoricalMatchRecord[] = [];
        for (const ev of json.events ?? []) {
          const comp = ev.competitions?.[0];
          if (!comp?.status?.type?.completed) continue;
          const home = comp.competitors?.find((c) => c.homeAway === 'home');
          const away = comp.competitors?.find((c) => c.homeAway === 'away');
          if (!home?.team?.displayName || !away?.team?.displayName) continue;
          const hs = Number(home.score);
          const as = Number(away.score);
          if (!Number.isFinite(hs) || !Number.isFinite(as)) continue;
          const idKey = ev.id ?? `${yyyymmdd}::${home.team.displayName}::${away.team.displayName}`;
          if (seen.has(idKey)) continue;
          seen.add(idKey);
          const dateIso = `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`;

          let regHome: number | undefined;
          let regAway: number | undefined;
          if (
            params.sport === 'Ice Hockey' &&
            Array.isArray(home.linescores) &&
            Array.isArray(away.linescores) &&
            home.linescores.length >= 3 &&
            away.linescores.length >= 3
          ) {
            regHome = home.linescores.slice(0, 3).reduce((acc, x) => acc + (Number(x.value) || 0), 0);
            regAway = away.linescores.slice(0, 3).reduce((acc, x) => acc + (Number(x.value) || 0), 0);
          }

          dayMatches.push({
            dateIso,
            sport: params.sport,
            competitionGroup: params.competitionGroup,
            homeTeam: home.team.displayName,
            awayTeam: away.team.displayName,
            homeScore: hs,
            awayScore: as,
            wentToOvertime: (comp.status.period ?? 3) > (params.sport === 'Basketball' ? 4 : 3),
            regulationHomeScore: regHome,
            regulationAwayScore: regAway,
          });
        }
        return dayMatches;
      })
    );
    for (const r of settled) {
      if (r.status === 'fulfilled') matches.push(...r.value);
    }
  }

  return {
    matches,
    sourceLabel: `https://site.api.espn.com/apis/site/v2/sports/${params.espnPath}/scoreboard`,
  };
}

function generateDates(startIso: string, days: number): string[] {
  const out: string[] = [];
  const d = new Date(`${startIso}T12:00:00Z`);
  for (let i = 0; i < days; i++) {
    const dt = new Date(d.getTime() + i * 86_400_000);
    out.push(dt.toISOString().slice(0, 10).replace(/-/g, ''));
  }
  return out;
}

async function main() {
  console.log('[Backtest] Fetching free historical datasets...');
  const datesNbaNhl = generateDates('2024-10-15', 168);

  const [fb, nba, nhl] = await Promise.all([
    fetchFootballCsvMatches(),
    fetchEspnScoreboardWindow({
      sport: 'Basketball',
      competitionGroup: 'USA: NBA',
      espnPath: 'basketball/nba',
      dates: datesNbaNhl,
    }),
    fetchEspnScoreboardWindow({
      sport: 'Ice Hockey',
      competitionGroup: 'USA: NHL',
      espnPath: 'hockey/nhl',
      dates: datesNbaNhl,
    }),
  ]);

  console.log(
    `[Backtest] Collected matches -> Football=${fb.matches.length}, NBA=${nba.matches.length}, NHL=${nhl.matches.length}`
  );

  const fbRows = runWalkForwardBacktest(fb.matches, 'football-data.co.uk (2024/25 E0/D1/I1/SP1/F1)');
  const nbaRows = runWalkForwardBacktest(nba.matches, nba.sourceLabel);
  const nhlRows = runWalkForwardBacktest(nhl.matches, nhl.sourceLabel);

  const allRows = [...fbRows, ...nbaRows, ...nhlRows];
  const bundle: BacktestEvidenceBundle = {
    generatedAt: new Date().toISOString(),
    modelVersion: ACTIVE_MODEL_VERSION,
    methodology:
      'Strictly chronological walk-forward out-of-sample evaluation (burn-in >= 4/5 prior games; team statistics updated strictly post-match).',
    datasetsUsed: [...fb.sources, nba.sourceLabel, nhl.sourceLabel],
    rows: allRows,
  };

  const outPath = path.resolve(process.cwd(), 'server/data/backtestEvidence.json');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, `${JSON.stringify(bundle, null, 2)}\n`, 'utf-8');

  console.log(`\n[Backtest] Wrote ${allRows.length} empirical rows to ${outPath}:`);
  for (const r of allRows) {
    console.log(
      `  - ${r.sport} | ${r.competitionGroup} | ${r.marketFamily}: n=${r.sampleSize} Brier=${r.brierScore} (Base=${r.baselineBrier}, Skill=${(r.skillVsBaseline * 100).toFixed(2)}%) ECE=${r.ece} LogLoss=${r.logLoss} -> ${r.validationStatus}`
    );
  }
}

main().catch((err) => {
  console.error('[Backtest] Failed:', err);
  process.exit(1);
});
