import { normalizeTeamName } from '../logic/marketMath';
import type { DeduplicatedCandidate } from '../collectors/deduplicator';

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = 8000
): Promise<Response> {
  return fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export interface ExternalFixtureResearch {
  fixtureKey: string;
  providersQueried: string[];
  bookmakerConsensus?: {
    bookmakerCount: number;
    avgHomeOdds?: number;
    avgDrawOdds?: number;
    avgAwayOdds?: number;
    fairHomeProb?: number;
    fairDrawProb?: number;
    fairAwayProb?: number;
    totalLine?: number;
    avgOverOdds?: number;
    avgUnderOdds?: number;
    fairOverProb?: number;
    fairUnderProb?: number;
  };
  standingsContext?: {
    provider: string;
    competitionName: string;
    homeRank?: number;
    homePlayed?: number;
    homePoints?: number;
    homeGoalsForPerGame?: number;
    homeGoalsAgainstPerGame?: number;
    homeSitePlayed?: number;
    homeSiteGoalsForPerGame?: number;
    homeSiteGoalsAgainstPerGame?: number;
    homeRecentForm?: string[];
    awayRank?: number;
    awayPlayed?: number;
    awayPoints?: number;
    awayGoalsForPerGame?: number;
    awayGoalsAgainstPerGame?: number;
    awaySitePlayed?: number;
    awaySiteGoalsForPerGame?: number;
    awaySiteGoalsAgainstPerGame?: number;
    awayRecentForm?: string[];
  };
  eventVerification?: {
    provider: string;
    status: string;
    competitionName?: string;
    venue?: string;
  };
  notes: string[];
}

export interface ExternalResearchReport {
  byFixture: Map<string, ExternalFixtureResearch>;
  providerWarnings: string[];
  stats: {
    oddsApiMatched: number;
    footballDataMatched: number;
    apiSportsMatched: number;
    espnMatched?: number;
  };
}

const EXTERNAL_TEAM_ALIASES: Array<[RegExp, string]> = [
  [/\bman(?:chester)?\s+utd\b|\bman\s+united\b/g, 'manchester united'],
  [/\bman(?:chester)?\s+city\b/g, 'manchester city'],
  [/\btottenham(?:\s+hotspur)?\b|\bspurs\b/g, 'tottenham hotspur'],
  [/\bwolves\b|\bwolverhampton(?:\s+wanderers)?\b/g, 'wolverhampton wanderers'],
  [/\binter(?:\s+milan|\s+milano)?\b|\binternazionale\b/g, 'internazionale'],
  [/\bpsg\b|\bparis\s+sg\b|\bparis\s+st\s+germain\b|\bparis\s+saint\s+germain\b/g, 'paris saint germain'],
  [/\bbayern(?:\s+munich|\s+munchen)?\b/g, 'bayern munchen'],
  [/\batletico(?:\s+de)?\s+madrid\b/g, 'atletico madrid'],
  [/\bathletic\s+(?:club|bilbao)\b/g, 'athletic bilbao'],
];

function canonicalizeExternalTeam(name: string): string {
  let n = normalizeTeamName(name);
  for (const [pat, rep] of EXTERNAL_TEAM_ALIASES) {
    n = n.replace(pat, rep);
  }
  return n.replace(/\s+/g, ' ').trim();
}

function teamMatchScore(a: string, b: string): number {
  const na = canonicalizeExternalTeam(a);
  const nb = canonicalizeExternalTeam(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) {
    const minL = Math.min(na.length, nb.length);
    const maxL = Math.max(na.length, nb.length);
    if (minL >= 4) return 0.74 + (minL / maxL) * 0.24;
  }
  const ta = na.split(' ').filter((x) => x.length >= 2);
  const tb = nb.split(' ').filter((x) => x.length >= 2);
  if (!ta.length || !tb.length) return 0;
  const setB = new Set(tb);
  let overlap = 0;
  for (const t of ta) {
    if (setB.has(t)) overlap++;
  }
  return overlap === 0 ? 0 : (2 * overlap) / (ta.length + tb.length);
}

function isSameMatchup(
  homeA: string,
  awayA: string,
  homeB: string,
  awayB: string
): boolean {
  return teamMatchScore(homeA, homeB) >= 0.58 && teamMatchScore(awayA, awayB) >= 0.58;
}

const DEFAULT_ODDS_SPORT_KEYS = [
  'soccer_epl',
  'soccer_spain_la_liga',
  'soccer_italy_serie_a',
  'soccer_germany_bundesliga',
  'soccer_france_ligue_one',
  'soccer_uefa_champs_league',
  'soccer_uefa_europa_league',
  'basketball_nba',
  'basketball_ncaab',
  'basketball_euroleague',
  'icehockey_nhl',
  'icehockey_sweden_hockey_league',
];

async function fetchTheOddsApiConsensus(
  candidates: DeduplicatedCandidate[]
): Promise<{
  matches: Array<{
    homeTeam: string;
    awayTeam: string;
    sportTitle: string;
    bookmakerCount: number;
    avgHomeOdds?: number;
    avgDrawOdds?: number;
    avgAwayOdds?: number;
    totalLine?: number;
    avgOverOdds?: number;
    avgUnderOdds?: number;
  }>;
  warning: string | null;
}> {
  const apiKey = process.env.THE_ODDS_API_KEY?.trim();
  if (!apiKey) return { matches: [], warning: null };

  const results: Array<{
    homeTeam: string;
    awayTeam: string;
    sportTitle: string;
    bookmakerCount: number;
    avgHomeOdds?: number;
    avgDrawOdds?: number;
    avgAwayOdds?: number;
    totalLine?: number;
    avgOverOdds?: number;
    avgUnderOdds?: number;
  }> = [];

  try {
    // 1. Discover active in-season sport keys to avoid querying off-season leagues
    const sportsRes = await fetchWithTimeout(`https://api.the-odds-api.com/v4/sports?apiKey=${encodeURIComponent(apiKey)}`);
    if (!sportsRes.ok) {
      return { matches: [], warning: `The Odds API /sports returned HTTP ${sportsRes.status}` };
    }
    const activeSports = (await sportsRes.json()) as Array<{
      key: string;
      group: string;
      title: string;
      active: boolean;
    }>;

    const candidateSports = new Set(candidates.map((c) => c.sport.toLowerCase()));
    const candidateCompText = candidates.map((c) => c.competition.toLowerCase()).join(' | ');

    const prioritized = [...activeSports].sort((a, b) => {
      const aDef = DEFAULT_ODDS_SPORT_KEYS.indexOf(a.key);
      const bDef = DEFAULT_ODDS_SPORT_KEYS.indexOf(b.key);
      const aRank = aDef === -1 ? 999 : aDef;
      const bRank = bDef === -1 ? 999 : bDef;
      return aRank - bRank;
    });

    // Reserve dedicated per-sport slots so soccer keys cannot crowd out basketball/hockey/tennis/etc.
    const chosenKeys: string[] = [];
    const sportQuotas: Array<{ sportMatch: (g: string) => boolean; limit: number }> = [];
    if (candidateSports.has('football')) sportQuotas.push({ sportMatch: (g) => g.includes('soccer'), limit: 5 });
    if (candidateSports.has('basketball')) sportQuotas.push({ sportMatch: (g) => g.includes('basketball'), limit: 4 });
    if (candidateSports.has('ice hockey')) sportQuotas.push({ sportMatch: (g) => g.includes('ice hockey'), limit: 3 });
    if (candidateSports.has('tennis')) sportQuotas.push({ sportMatch: (g) => g.includes('tennis'), limit: 2 });
    if (candidateSports.has('handball')) sportQuotas.push({ sportMatch: (g) => g.includes('handball'), limit: 2 });
    if (candidateSports.has('volleyball')) sportQuotas.push({ sportMatch: (g) => g.includes('volleyball'), limit: 2 });
    if (candidateSports.has('baseball')) sportQuotas.push({ sportMatch: (g) => g.includes('baseball'), limit: 2 });
    if (candidateSports.has('rugby')) sportQuotas.push({ sportMatch: (g) => g.includes('rugby'), limit: 2 });

    for (const q of sportQuotas) {
      let added = 0;
      for (const sp of prioritized) {
        if (!sp.active || added >= q.limit || chosenKeys.length >= 14) break;
        if (chosenKeys.includes(sp.key)) continue;
        const g = sp.group.toLowerCase();
        if (!q.sportMatch(g)) continue;
        if (
          DEFAULT_ODDS_SPORT_KEYS.includes(sp.key.toLowerCase()) ||
          candidateCompText.includes(sp.title.toLowerCase()) ||
          !g.includes('soccer')
        ) {
          chosenKeys.push(sp.key);
          added++;
        }
      }
    }

    // Fallback to top active keys matching candidate sports if none matched titles
    if (chosenKeys.length === 0) {
      for (const sp of activeSports) {
        if (!sp.active) continue;
        if (chosenKeys.length >= 6) break;
        const g = sp.group.toLowerCase();
        if (
          (candidateSports.has('football') && g.includes('soccer')) ||
          (candidateSports.has('basketball') && g.includes('basketball')) ||
          (candidateSports.has('ice hockey') && g.includes('ice hockey')) ||
          (candidateSports.has('tennis') && g.includes('tennis'))
        ) {
          chosenKeys.push(sp.key);
        }
      }
    }

    for (const sk of chosenKeys) {
      const url = `https://api.the-odds-api.com/v4/sports/${encodeURIComponent(
        sk
      )}/odds?apiKey=${encodeURIComponent(apiKey)}&regions=eu,uk&markets=h2h,totals&oddsFormat=decimal`;
      const oddsRes = await fetchWithTimeout(url);
      if (!oddsRes.ok) continue;
      const events = (await oddsRes.json()) as Array<{
        sport_title: string;
        home_team: string;
        away_team: string;
        bookmakers?: Array<{
          markets?: Array<{
            key: string;
            outcomes?: Array<{ name: string; price: number; point?: number }>;
          }>;
        }>;
      }>;

      for (const ev of events) {
        const homePrices: number[] = [];
        const drawPrices: number[] = [];
        const awayPrices: number[] = [];
        const overPrices: number[] = [];
        const underPrices: number[] = [];
        let totalLine: number | undefined;

        for (const bm of ev.bookmakers ?? []) {
          for (const mk of bm.markets ?? []) {
            if (mk.key === 'h2h') {
              for (const out of mk.outcomes ?? []) {
                if (!Number.isFinite(out.price) || out.price <= 1) continue;
                if (out.name === ev.home_team) homePrices.push(out.price);
                else if (out.name === ev.away_team) awayPrices.push(out.price);
                else if (out.name.toLowerCase() === 'draw') drawPrices.push(out.price);
              }
            } else if (mk.key === 'totals') {
              for (const out of mk.outcomes ?? []) {
                if (!Number.isFinite(out.price) || out.price <= 1) continue;
                if (out.point !== undefined && totalLine === undefined) totalLine = out.point;
                if (out.point === totalLine) {
                  if (out.name === 'Over') overPrices.push(out.price);
                  else if (out.name === 'Under') underPrices.push(out.price);
                }
              }
            }
          }
        }

        const avg = (arr: number[]) =>
          arr.length > 0 ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(3)) : undefined;

        results.push({
          homeTeam: ev.home_team,
          awayTeam: ev.away_team,
          sportTitle: ev.sport_title,
          bookmakerCount: ev.bookmakers?.length ?? 0,
          avgHomeOdds: avg(homePrices),
          avgDrawOdds: avg(drawPrices),
          avgAwayOdds: avg(awayPrices),
          totalLine,
          avgOverOdds: avg(overPrices),
          avgUnderOdds: avg(underPrices),
        });
      }
    }

    return { matches: results, warning: null };
  } catch (err) {
    return {
      matches: results,
      warning: `The Odds API error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

interface FootballStandingRow {
  teamName: string;
  position: number;
  playedGames: number;
  points: number;
  goalsFor: number;
  goalsAgainst: number;
  homePlayed?: number;
  homeGoalsFor?: number;
  homeGoalsAgainst?: number;
  awayPlayed?: number;
  awayGoalsFor?: number;
  awayGoalsAgainst?: number;
  form?: string[];
}

async function fetchFootballDataResearch(
  dateKey: string,
  candidates: DeduplicatedCandidate[]
): Promise<{
  matches: Array<{
    homeTeam: string;
    awayTeam: string;
    status: string;
    competitionName: string;
    competitionCode: string;
  }>;
  standingsByCode: Map<string, Map<string, FootballStandingRow>>;
  warning: string | null;
}> {
  const apiKey = process.env.FOOTBALL_DATA_API_KEY?.trim();
  if (!apiKey) {
    return { matches: [], standingsByCode: new Map(), warning: null };
  }

  const standingsByCode = new Map<string, Map<string, FootballStandingRow>>();
  try {
    const res = await fetchWithTimeout(
      `https://api.football-data.org/v4/matches?dateFrom=${dateKey}&dateTo=${dateKey}`,
      { headers: { 'X-Auth-Token': apiKey } }
    );
    if (!res.ok) {
      return {
        matches: [],
        standingsByCode,
        warning: `Football-Data.org /matches returned HTTP ${res.status}`,
      };
    }

    const data = (await res.json()) as {
      matches?: Array<{
        status: string;
        competition?: { code?: string; name?: string };
        homeTeam?: { name?: string };
        awayTeam?: { name?: string };
      }>;
    };

    const rawMatches = (data.matches ?? [])
      .filter((m) => m.homeTeam?.name && m.awayTeam?.name)
      .map((m) => ({
        homeTeam: m.homeTeam!.name!,
        awayTeam: m.awayTeam!.name!,
        status: m.status,
        competitionName: m.competition?.name ?? 'Football',
        competitionCode: m.competition?.code ?? '',
      }));

    // Only fetch standings for competition codes that actually overlap our candidate pool (max 6 requests within rate limit)
    const neededCodes = new Set<string>();
    for (const cand of candidates) {
      if (cand.sport !== 'Football') continue;
      const found = rawMatches.find((m) =>
        isSameMatchup(cand.homeTeam, cand.awayTeam, m.homeTeam, m.awayTeam)
      );
      if (found?.competitionCode) {
        neededCodes.add(found.competitionCode);
      }
      if (neededCodes.size >= 6) break;
    }

    for (const code of neededCodes) {
      try {
        const stRes = await fetchWithTimeout(
          `https://api.football-data.org/v4/competitions/${encodeURIComponent(code)}/standings`,
          { headers: { 'X-Auth-Token': apiKey } }
        );
        if (!stRes.ok) continue;
        const stData = (await stRes.json()) as {
          standings?: Array<{
            type?: string;
            table?: Array<{
              position: number;
              playedGames: number;
              points: number;
              goalsFor: number;
              goalsAgainst: number;
              form?: string;
              team?: { name?: string };
            }>;
          }>;
        };
        const totalTable =
          stData.standings?.find((s) => s.type === 'TOTAL')?.table ?? stData.standings?.[0]?.table;
        if (!totalTable) continue;
        const homeTable = stData.standings?.find((s) => s.type === 'HOME')?.table ?? [];
        const awayTable = stData.standings?.find((s) => s.type === 'AWAY')?.table ?? [];
        const homeSplitMap = new Map(
          homeTable
            .filter((r) => r.team?.name)
            .map((r) => [canonicalizeExternalTeam(r.team!.name!), r])
        );
        const awaySplitMap = new Map(
          awayTable
            .filter((r) => r.team?.name)
            .map((r) => [canonicalizeExternalTeam(r.team!.name!), r])
        );

        const teamMap = new Map<string, FootballStandingRow>();
        for (const row of totalTable) {
          if (!row.team?.name) continue;
          const canon = canonicalizeExternalTeam(row.team.name);
          const hSplit = homeSplitMap.get(canon);
          const aSplit = awaySplitMap.get(canon);
          teamMap.set(canon, {
            teamName: row.team.name,
            position: row.position,
            playedGames: row.playedGames,
            points: row.points,
            goalsFor: row.goalsFor,
            goalsAgainst: row.goalsAgainst,
            homePlayed: hSplit?.playedGames,
            homeGoalsFor: hSplit?.goalsFor,
            homeGoalsAgainst: hSplit?.goalsAgainst,
            awayPlayed: aSplit?.playedGames,
            awayGoalsFor: aSplit?.goalsFor,
            awayGoalsAgainst: aSplit?.goalsAgainst,
            form: row.form
              ? row.form
                  .split(',')
                  .map((x) => x.trim())
                  .filter(Boolean)
              : undefined,
          });
        }
        standingsByCode.set(code, teamMap);
      } catch {
        // ignore single competition standings error
      }
    }

    return { matches: rawMatches, standingsByCode, warning: null };
  } catch (err) {
    return {
      matches: [],
      standingsByCode,
      warning: `Football-Data.org error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function fetchApiSportsFixtures(
  dateKey: string,
  candidates: DeduplicatedCandidate[]
): Promise<{
  fixtures: Array<{
    sport: string;
    homeTeam: string;
    awayTeam: string;
    status: string;
    leagueName: string;
  }>;
  warning: string | null;
}> {
  const apiKey = process.env.API_SPORTS_KEY?.trim();
  if (!apiKey) return { fixtures: [], warning: null };

  const candidateSports = new Set(candidates.map((c) => c.sport.toLowerCase()));
  const endpoints: Array<{ sport: string; url: string }> = [];

  if (candidateSports.has('football')) {
    endpoints.push({ sport: 'Football', url: `https://v3.football.api-sports.io/fixtures?date=${dateKey}` });
  }
  if (candidateSports.has('basketball')) {
    endpoints.push({ sport: 'Basketball', url: `https://v1.basketball.api-sports.io/games?date=${dateKey}` });
  }
  if (candidateSports.has('ice hockey')) {
    endpoints.push({ sport: 'Ice Hockey', url: `https://v1.hockey.api-sports.io/games?date=${dateKey}` });
  }
  if (candidateSports.has('handball')) {
    endpoints.push({ sport: 'Handball', url: `https://v1.handball.api-sports.io/games?date=${dateKey}` });
  }
  if (candidateSports.has('volleyball')) {
    endpoints.push({ sport: 'Volleyball', url: `https://v1.volleyball.api-sports.io/games?date=${dateKey}` });
  }
  if (candidateSports.has('rugby')) {
    endpoints.push({ sport: 'Rugby', url: `https://v1.rugby.api-sports.io/games?date=${dateKey}` });
  }
  if (candidateSports.has('baseball')) {
    endpoints.push({ sport: 'Baseball', url: `https://v1.baseball.api-sports.io/games?date=${dateKey}` });
  }

  const fixtures: Array<{
    sport: string;
    homeTeam: string;
    awayTeam: string;
    status: string;
    leagueName: string;
  }> = [];
  const warnings: string[] = [];

  await Promise.all(
    endpoints.map(async (ep) => {
      try {
        const res = await fetchWithTimeout(ep.url, { headers: { 'x-apisports-key': apiKey } });
        if (!res.ok) {
          warnings.push(`API-Sports ${ep.sport} HTTP ${res.status}`);
          return;
        }
        const json = (await res.json()) as {
          errors?: Record<string, string> | string[];
          response?: Array<{
            league?: { name?: string };
            teams?: { home?: { name?: string }; away?: { name?: string } };
            fixture?: { status?: { short?: string; long?: string } };
            status?: { short?: string; long?: string };
          }>;
        };
        if (json.errors && !Array.isArray(json.errors) && Object.keys(json.errors).length > 0) {
          warnings.push(`API-Sports ${ep.sport}: ${Object.values(json.errors).join('; ')}`);
          return;
        }
        for (const item of json.response ?? []) {
          const h = item.teams?.home?.name;
          const a = item.teams?.away?.name;
          if (!h || !a) continue;
          fixtures.push({
            sport: ep.sport,
            homeTeam: h,
            awayTeam: a,
            status:
              item.fixture?.status?.short ??
              item.status?.short ??
              item.fixture?.status?.long ??
              item.status?.long ??
              'NS',
            leagueName: item.league?.name ?? ep.sport,
          });
        }
      } catch (err) {
        warnings.push(`API-Sports ${ep.sport}: ${err instanceof Error ? err.message : String(err)}`);
      }
    })
  );

  return {
    fixtures,
    warning: warnings.length > 0 ? warnings.join(' | ') : null,
  };
}

function findStandingForTeam(
  table: Map<string, FootballStandingRow>,
  teamName: string
): FootballStandingRow | undefined {
  const exact = table.get(normalizeTeamName(teamName));
  if (exact) return exact;
  let best: FootballStandingRow | undefined;
  let bestScore = 0;
  for (const row of table.values()) {
    const score = teamMatchScore(teamName, row.teamName);
    if (score >= 0.6 && score > bestScore) {
      bestScore = score;
      best = row;
    }
  }
  return best;
}

interface EspnMatchItem {
  sport: string;
  leagueSlug: string;
  leagueName: string;
  homeTeam: string;
  awayTeam: string;
  status: string;
  homeForm?: string[];
  awayForm?: string[];
}

interface EspnStandingEntry {
  teamName: string;
  rank?: number;
  played?: number;
  points?: number;
  forPerGame?: number;
  againstPerGame?: number;
}

const ESPN_FOOTBALL_LEAGUES: Array<{ slug: string; name: string; keywords: string[] }> = [
  { slug: 'eng.1', name: 'Premier League', keywords: ['premier league', 'england'] },
  { slug: 'eng.2', name: 'Championship', keywords: ['championship', 'england'] },
  { slug: 'ger.1', name: 'Bundesliga', keywords: ['bundesliga', 'germany'] },
  { slug: 'ita.1', name: 'Serie A', keywords: ['serie a', 'italy'] },
  { slug: 'esp.1', name: 'La Liga', keywords: ['la liga', 'laliga', 'spain'] },
  { slug: 'fra.1', name: 'Ligue 1', keywords: ['ligue 1', 'france'] },
  { slug: 'ned.1', name: 'Eredivisie', keywords: ['eredivisie', 'netherlands'] },
  { slug: 'por.1', name: 'Primeira Liga', keywords: ['primeira', 'liga portugal', 'portugal'] },
  { slug: 'aut.1', name: 'Austrian Bundesliga', keywords: ['austria'] },
  { slug: 'bel.1', name: 'Belgian Pro League', keywords: ['belgium', 'jupiler', 'pro league'] },
  { slug: 'sco.1', name: 'Scottish Premiership', keywords: ['scotland', 'premiership'] },
  { slug: 'tur.1', name: 'Super Lig', keywords: ['turkey', 'super lig'] },
  { slug: 'rus.1', name: 'Russian Premier League', keywords: ['russia'] },
  { slug: 'uefa.champions', name: 'UEFA Champions League', keywords: ['champions league'] },
  { slug: 'uefa.europa', name: 'UEFA Europa League', keywords: ['europa league'] },
];

async function fetchEspnMultiSportResearch(
  dateKey: string,
  candidates: DeduplicatedCandidate[]
): Promise<{
  matches: EspnMatchItem[];
  standingsByLeague: Map<string, Map<string, EspnStandingEntry>>;
}> {
  const yyyymmdd = dateKey.replace(/-/g, '');
  const compBlob = candidates.map((c) => c.competition.toLowerCase()).join(' | ');
  const sportsSet = new Set(candidates.map((c) => c.sport.toLowerCase()));

  const targets: Array<{ sport: string; path: string; name: string; fetchStandings: boolean }> = [];
  if (sportsSet.has('basketball')) {
    targets.push({ sport: 'Basketball', path: 'basketball/nba', name: 'NBA', fetchStandings: true });
    targets.push({ sport: 'Basketball', path: 'basketball/mens-college-basketball', name: 'NCAA Men', fetchStandings: true });
    targets.push({ sport: 'Basketball', path: 'basketball/womens-college-basketball', name: 'NCAA Women', fetchStandings: false });
    targets.push({ sport: 'Basketball', path: 'basketball/wnba', name: 'WNBA', fetchStandings: true });
  }
  if (sportsSet.has('ice hockey')) {
    targets.push({ sport: 'Ice Hockey', path: 'hockey/nhl', name: 'NHL', fetchStandings: true });
    targets.push({ sport: 'Ice Hockey', path: 'hockey/mens-college-hockey', name: 'NCAA Hockey', fetchStandings: false });
  }
  if (sportsSet.has('tennis')) {
    targets.push({ sport: 'Tennis', path: 'tennis/atp', name: 'ATP Tour', fetchStandings: false });
    targets.push({ sport: 'Tennis', path: 'tennis/wta', name: 'WTA Tour', fetchStandings: false });
  }
  if (sportsSet.has('football')) {
    for (const lg of ESPN_FOOTBALL_LEAGUES) {
      if (
        ['eng.1', 'eng.2', 'ger.1', 'ita.1', 'esp.1', 'fra.1'].includes(lg.slug) ||
        lg.keywords.some((kw) => compBlob.includes(kw))
      ) {
        targets.push({
          sport: 'Football',
          path: `soccer/${lg.slug}`,
          name: lg.name,
          fetchStandings: true,
        });
      }
    }
  }

  const matches: EspnMatchItem[] = [];
  const standingsByLeague = new Map<string, Map<string, EspnStandingEntry>>();

  await Promise.all(
    targets.slice(0, 22).map(async (tgt) => {
      try {
        const sbRes = await fetchWithTimeout(
          `https://site.api.espn.com/apis/site/v2/sports/${tgt.path}/scoreboard?dates=${yyyymmdd}`
        );
        if (sbRes.ok) {
          const sbJson = (await sbRes.json()) as {
            events?: Array<{
              status?: { type?: { state?: string; name?: string } };
              competitions?: Array<{
                competitors?: Array<{
                  homeAway?: string;
                  form?: string;
                  team?: { displayName?: string; shortDisplayName?: string };
                }>;
              }>;
            }>;
          };
          for (const ev of sbJson.events ?? []) {
            const comps = ev.competitions?.[0]?.competitors ?? [];
            const home = comps.find((c) => c.homeAway === 'home');
            const away = comps.find((c) => c.homeAway === 'away');
            const homeName = home?.team?.displayName || home?.team?.shortDisplayName;
            const awayName = away?.team?.displayName || away?.team?.shortDisplayName;
            if (!homeName || !awayName) continue;
            matches.push({
              sport: tgt.sport,
              leagueSlug: tgt.path,
              leagueName: tgt.name,
              homeTeam: homeName,
              awayTeam: awayName,
              status: ev.status?.type?.name ?? ev.status?.type?.state ?? 'SCHEDULED',
              homeForm: home?.form ? home.form.split('').filter(Boolean) : undefined,
              awayForm: away?.form ? away.form.split('').filter(Boolean) : undefined,
            });
          }
        }
      } catch {
        // ignore single ESPN scoreboard timeout
      }

      if (!tgt.fetchStandings) return;
      try {
        const stRes = await fetchWithTimeout(
          `https://site.api.espn.com/apis/v2/sports/${tgt.path}/standings`
        );
        if (!stRes.ok) return;
        const stJson = (await stRes.json()) as {
          children?: Array<{
            standings?: {
              entries?: Array<{
                team?: { displayName?: string; shortDisplayName?: string };
                stats?: Array<{ name?: string; value?: number }>;
              }>;
            };
          }>;
          standings?: {
            entries?: Array<{
              team?: { displayName?: string; shortDisplayName?: string };
              stats?: Array<{ name?: string; value?: number }>;
            }>;
          };
        };

        const allEntries: Array<{
          team?: { displayName?: string; shortDisplayName?: string };
          stats?: Array<{ name?: string; value?: number }>;
        }> = [];
        for (const ch of stJson.children ?? []) {
          for (const e of ch.standings?.entries ?? []) allEntries.push(e);
        }
        for (const e of stJson.standings?.entries ?? []) allEntries.push(e);
        if (allEntries.length === 0) return;

        const leagueMap = new Map<string, EspnStandingEntry>();
        for (const entry of allEntries) {
          const teamName = entry.team?.displayName || entry.team?.shortDisplayName;
          if (!teamName) continue;
          const statMap = new Map<string, number>();
          for (const s of entry.stats ?? []) {
            if (s.name && typeof s.value === 'number' && Number.isFinite(s.value)) {
              statMap.set(s.name, s.value);
            }
          }
          const played =
            statMap.get('gamesPlayed') ??
            ((statMap.get('wins') ?? 0) + (statMap.get('losses') ?? 0) + (statMap.get('ties') ?? 0));
          const points = statMap.get('points');
          const rank = statMap.get('rank') ?? statMap.get('playoffSeed');
          const avgFor = statMap.get('avgPointsFor');
          const avgAg = statMap.get('avgPointsAgainst');
          const totalFor = statMap.get('pointsFor');
          const totalAg = statMap.get('pointsAgainst');

          const forPerGame =
            avgFor !== undefined
              ? Number(avgFor.toFixed(2))
              : played > 0 && totalFor !== undefined
                ? Number((totalFor / played).toFixed(2))
                : undefined;
          const againstPerGame =
            avgAg !== undefined
              ? Number(avgAg.toFixed(2))
              : played > 0 && totalAg !== undefined
                ? Number((totalAg / played).toFixed(2))
                : undefined;

          leagueMap.set(canonicalizeExternalTeam(teamName), {
            teamName,
            rank,
            played: played > 0 ? played : undefined,
            points,
            forPerGame,
            againstPerGame,
          });
        }
        standingsByLeague.set(tgt.path, leagueMap);
      } catch {
        // ignore single ESPN standings timeout
      }
    })
  );

  return { matches, standingsByLeague };
}

function findEspnStanding(
  table: Map<string, EspnStandingEntry>,
  teamName: string
): EspnStandingEntry | undefined {
  const exact = table.get(canonicalizeExternalTeam(teamName));
  if (exact) return exact;
  let best: EspnStandingEntry | undefined;
  let bestScore = 0;
  for (const row of table.values()) {
    const score = teamMatchScore(teamName, row.teamName);
    if (score >= 0.6 && score > bestScore) {
      bestScore = score;
      best = row;
    }
  }
  return best;
}

export async function gatherExternalResearch(
  dateKey: string,
  candidates: DeduplicatedCandidate[]
): Promise<ExternalResearchReport> {
  const byFixture = new Map<string, ExternalFixtureResearch>();
  const providerWarnings: string[] = [];

  if (candidates.length === 0) {
    return {
      byFixture,
      providerWarnings,
      stats: { oddsApiMatched: 0, footballDataMatched: 0, apiSportsMatched: 0, espnMatched: 0 },
    };
  }

  const [oddsData, fdData, apiSportsData, espnData] = await Promise.all([
    fetchTheOddsApiConsensus(candidates),
    fetchFootballDataResearch(dateKey, candidates),
    fetchApiSportsFixtures(dateKey, candidates),
    fetchEspnMultiSportResearch(dateKey, candidates),
  ]);

  if (oddsData.warning) providerWarnings.push(oddsData.warning);
  if (fdData.warning) providerWarnings.push(fdData.warning);
  if (apiSportsData.warning) providerWarnings.push(apiSportsData.warning);

  // Deduplicate by fixtureKey so we compute once per fixture
  const uniqueFixtures = new Map<string, DeduplicatedCandidate>();
  for (const c of candidates) {
    if (!uniqueFixtures.has(c.fixtureKey)) uniqueFixtures.set(c.fixtureKey, c);
  }

  let oddsApiMatched = 0;
  let footballDataMatched = 0;
  let apiSportsMatched = 0;
  let espnMatched = 0;

  for (const [fixtureKey, sample] of uniqueFixtures.entries()) {
    const research: ExternalFixtureResearch = {
      fixtureKey,
      providersQueried: [],
      notes: [],
    };

    // 1. Match The Odds API consensus
    const oddsMatch = oddsData.matches.find((m) =>
      isSameMatchup(sample.homeTeam, sample.awayTeam, m.homeTeam, m.awayTeam)
    );
    if (oddsMatch) {
      oddsApiMatched++;
      research.providersQueried.push('The Odds API');
      let fairHomeProb: number | undefined;
      let fairDrawProb: number | undefined;
      let fairAwayProb: number | undefined;

      if (oddsMatch.avgHomeOdds && oddsMatch.avgAwayOdds) {
        const invH = 1 / oddsMatch.avgHomeOdds;
        const invD = oddsMatch.avgDrawOdds ? 1 / oddsMatch.avgDrawOdds : 0;
        const invA = 1 / oddsMatch.avgAwayOdds;
        const sum = invH + invD + invA;
        if (sum > 0) {
          fairHomeProb = Number((invH / sum).toFixed(4));
          fairDrawProb = invD > 0 ? Number((invD / sum).toFixed(4)) : undefined;
          fairAwayProb = Number((invA / sum).toFixed(4));
        }
      }

      let fairOverProb: number | undefined;
      let fairUnderProb: number | undefined;
      if (oddsMatch.avgOverOdds && oddsMatch.avgUnderOdds) {
        const invO = 1 / oddsMatch.avgOverOdds;
        const invU = 1 / oddsMatch.avgUnderOdds;
        const sumOU = invO + invU;
        if (sumOU > 0) {
          fairOverProb = Number((invO / sumOU).toFixed(4));
          fairUnderProb = Number((invU / sumOU).toFixed(4));
        }
      }

      research.bookmakerConsensus = {
        bookmakerCount: oddsMatch.bookmakerCount,
        avgHomeOdds: oddsMatch.avgHomeOdds,
        avgDrawOdds: oddsMatch.avgDrawOdds,
        avgAwayOdds: oddsMatch.avgAwayOdds,
        fairHomeProb,
        fairDrawProb,
        fairAwayProb,
        totalLine: oddsMatch.totalLine,
        avgOverOdds: oddsMatch.avgOverOdds,
        avgUnderOdds: oddsMatch.avgUnderOdds,
        fairOverProb,
        fairUnderProb,
      };
      research.notes.push(
        `Multi-bookmaker consensus (${oddsMatch.bookmakerCount} books): H ${oddsMatch.avgHomeOdds?.toFixed(2) ?? '—'} / D ${oddsMatch.avgDrawOdds?.toFixed(2) ?? '—'} / A ${oddsMatch.avgAwayOdds?.toFixed(2) ?? '—'}${oddsMatch.totalLine ? `, Line ${oddsMatch.totalLine} O/U ${oddsMatch.avgOverOdds?.toFixed(2) ?? '—'}/${oddsMatch.avgUnderOdds?.toFixed(2) ?? '—'}` : ''}.`
      );
    }

    // 2. Match Football-Data.org fixtures & league standings
    if (sample.sport === 'Football') {
      const fdMatch = fdData.matches.find((m) =>
        isSameMatchup(sample.homeTeam, sample.awayTeam, m.homeTeam, m.awayTeam)
      );
      if (fdMatch) {
        footballDataMatched++;
        research.providersQueried.push('Football-Data.org');
        research.eventVerification = {
          provider: 'Football-Data.org',
          status: fdMatch.status,
          competitionName: fdMatch.competitionName,
        };
        const stTable = fdData.standingsByCode.get(fdMatch.competitionCode);
        if (stTable) {
          const hRow = findStandingForTeam(stTable, fdMatch.homeTeam);
          const aRow = findStandingForTeam(stTable, fdMatch.awayTeam);
          if (hRow && aRow) {
            const hSiteP = hRow.homePlayed && hRow.homePlayed >= 3 ? hRow.homePlayed : undefined;
            const aSiteP = aRow.awayPlayed && aRow.awayPlayed >= 3 ? aRow.awayPlayed : undefined;
            research.standingsContext = {
              provider: 'Football-Data.org',
              competitionName: fdMatch.competitionName,
              homeRank: hRow.position,
              homePlayed: hRow.playedGames,
              homePoints: hRow.points,
              homeGoalsForPerGame: hRow.playedGames > 0 ? Number((hRow.goalsFor / hRow.playedGames).toFixed(2)) : undefined,
              homeGoalsAgainstPerGame: hRow.playedGames > 0 ? Number((hRow.goalsAgainst / hRow.playedGames).toFixed(2)) : undefined,
              homeSitePlayed: hSiteP,
              homeSiteGoalsForPerGame: hSiteP && hRow.homeGoalsFor !== undefined ? Number((hRow.homeGoalsFor / hSiteP).toFixed(2)) : undefined,
              homeSiteGoalsAgainstPerGame: hSiteP && hRow.homeGoalsAgainst !== undefined ? Number((hRow.homeGoalsAgainst / hSiteP).toFixed(2)) : undefined,
              homeRecentForm: hRow.form,
              awayRank: aRow.position,
              awayPlayed: aRow.playedGames,
              awayPoints: aRow.points,
              awayGoalsForPerGame: aRow.playedGames > 0 ? Number((aRow.goalsFor / aRow.playedGames).toFixed(2)) : undefined,
              awayGoalsAgainstPerGame: aRow.playedGames > 0 ? Number((aRow.goalsAgainst / aRow.playedGames).toFixed(2)) : undefined,
              awaySitePlayed: aSiteP,
              awaySiteGoalsForPerGame: aSiteP && aRow.awayGoalsFor !== undefined ? Number((aRow.awayGoalsFor / aSiteP).toFixed(2)) : undefined,
              awaySiteGoalsAgainstPerGame: aSiteP && aRow.awayGoalsAgainst !== undefined ? Number((aRow.awayGoalsAgainst / aSiteP).toFixed(2)) : undefined,
              awayRecentForm: aRow.form,
            };
            research.notes.push(
              `Standings (${fdMatch.competitionName}): #${hRow.position} ${fdMatch.homeTeam} (${hRow.points} pts, ${(hRow.goalsFor / Math.max(1, hRow.playedGames)).toFixed(2)} GF/g) vs #${aRow.position} ${fdMatch.awayTeam} (${aRow.points} pts, ${(aRow.goalsFor / Math.max(1, aRow.playedGames)).toFixed(2)} GF/g).`
            );
          }
        }
      }
    }

    // 3. Match API-Sports fixture availability
    const asMatch = apiSportsData.fixtures.find(
      (f) =>
        f.sport.toLowerCase() === sample.sport.toLowerCase() &&
        isSameMatchup(sample.homeTeam, sample.awayTeam, f.homeTeam, f.awayTeam)
    );
    if (asMatch) {
      apiSportsMatched++;
      research.providersQueried.push('API-Sports');
      if (!research.eventVerification) {
        research.eventVerification = {
          provider: 'API-Sports',
          status: asMatch.status,
          competitionName: asMatch.leagueName,
        };
      }
      research.notes.push(`API-Sports verified fixture (${asMatch.leagueName}, status: ${asMatch.status}).`);
    }

    // 4. Match ESPN public scoreboard + league standings & form (Football, NBA, NHL)
    const espnMatch = espnData.matches.find(
      (m) =>
        m.sport.toLowerCase() === sample.sport.toLowerCase() &&
        isSameMatchup(sample.homeTeam, sample.awayTeam, m.homeTeam, m.awayTeam)
    );
    if (espnMatch) {
      espnMatched++;
      research.providersQueried.push('ESPN Official Stats');
      if (!research.eventVerification) {
        research.eventVerification = {
          provider: 'ESPN',
          status: espnMatch.status,
          competitionName: espnMatch.leagueName,
        };
      }
      if (!research.standingsContext) {
        const leagueStandings = espnData.standingsByLeague.get(espnMatch.leagueSlug);
        const hSt = leagueStandings ? findEspnStanding(leagueStandings, espnMatch.homeTeam) : undefined;
        const aSt = leagueStandings ? findEspnStanding(leagueStandings, espnMatch.awayTeam) : undefined;
        if (hSt || aSt || espnMatch.homeForm || espnMatch.awayForm) {
          research.standingsContext = {
            provider: 'ESPN',
            competitionName: espnMatch.leagueName,
            homeRank: hSt?.rank,
            homePlayed: hSt?.played,
            homePoints: hSt?.points,
            homeGoalsForPerGame: hSt?.forPerGame,
            homeGoalsAgainstPerGame: hSt?.againstPerGame,
            homeRecentForm: espnMatch.homeForm,
            awayRank: aSt?.rank,
            awayPlayed: aSt?.played,
            awayPoints: aSt?.points,
            awayGoalsForPerGame: aSt?.forPerGame,
            awayGoalsAgainstPerGame: aSt?.againstPerGame,
            awayRecentForm: espnMatch.awayForm,
          };
          const unit = sample.sport === 'Basketball' ? 'PPG' : 'GF/g';
          const summaryBits: string[] = [];
          if (hSt?.forPerGame !== undefined && aSt?.forPerGame !== undefined) {
            summaryBits.push(
              `${hSt.teamName} (${hSt.forPerGame} ${unit} / ${hSt.againstPerGame ?? '—'} GA) vs ${aSt.teamName} (${aSt.forPerGame} ${unit} / ${aSt.againstPerGame ?? '—'} GA)`
            );
          }
          if (espnMatch.homeForm && espnMatch.awayForm) {
            summaryBits.push(
              `Form: ${espnMatch.homeForm.join('')} vs ${espnMatch.awayForm.join('')}`
            );
          }
          if (summaryBits.length > 0) {
            research.notes.push(`ESPN (${espnMatch.leagueName}): ${summaryBits.join(' | ')}.`);
          }
        }
      } else if (espnMatch.homeForm || espnMatch.awayForm) {
        if (!research.standingsContext.homeRecentForm) {
          research.standingsContext.homeRecentForm = espnMatch.homeForm;
        }
        if (!research.standingsContext.awayRecentForm) {
          research.standingsContext.awayRecentForm = espnMatch.awayForm;
        }
      }
    }

    byFixture.set(fixtureKey, research);
  }

  return {
    byFixture,
    providerWarnings,
    stats: { oddsApiMatched, footballDataMatched, apiSportsMatched, espnMatched },
  };
}
