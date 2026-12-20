import { normalizeTeamName } from '../logic/marketMath';
import { canonicalTeamKey, isSameMatchup, teamSimilarity } from '../logic/teamIdentity';
import type { DeduplicatedCandidate } from '../collectors/deduplicator';

export interface ExternalFixtureResearch {
  fixtureKey: string;
  fetchedAt?: string;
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
    leagueAvgGoals?: number;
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
  sportStats?: {
    tennis?: {
      tour: 'ATP' | 'WTA';
      homeRank?: number;
      awayRank?: number;
      homeRankPoints?: number;
      awayRankPoints?: number;
      surface?: 'Hard' | 'Clay' | 'Grass' | 'Unknown';
      bestOf?: 3 | 5;
    };
    tableTennis?: {
      homeElo: number;
      awayElo: number;
      bestOf?: 5 | 7;
    };
    volleyball?: {
      homePointsPerSetFor: number;
      homePointsPerSetAgainst: number;
      awayPointsPerSetFor: number;
      awayPointsPerSetAgainst: number;
    };
    handball?: {
      homeGoalsForPerGame: number;
      homeGoalsAgainstPerGame: number;
      awayGoalsForPerGame: number;
      awayGoalsAgainstPerGame: number;
    };
    baseball?: {
      homeRunsForPerGame: number;
      homeRunsAgainstPerGame: number;
      awayRunsForPerGame: number;
      awayRunsAgainstPerGame: number;
      homePitcherEra?: number;
      awayPitcherEra?: number;
      homePitcherEraSource?: string;
      awayPitcherEraSource?: string;
      pitcherEraUpdatedAt?: string;
    };
    rugby?: {
      homePointsForPerGame: number;
      homePointsAgainstPerGame: number;
      awayPointsForPerGame: number;
      awayPointsAgainstPerGame: number;
    };
    fieldHockey?: {
      homeGoalsForPerGame: number;
      homeGoalsAgainstPerGame: number;
      awayGoalsForPerGame: number;
      awayGoalsAgainstPerGame: number;
    };
    esports?: {
      gameTitle: 'dota2' | 'cs2' | 'lol' | 'valorant' | 'esports';
      homeElo: number;
      awayElo: number;
      bestOf?: 1 | 3 | 5;
    };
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

function canonicalizeExternalTeam(name: string): string {
  return canonicalTeamKey(name);
}

function teamMatchScore(a: string, b: string): number {
  return teamSimilarity(a, b);
}

const ODDS_LEAGUE_MATCHERS: Record<string, { sports: string[]; terms: string[] }> = {
  soccer_epl: { sports: ['football'], terms: ['premier league', 'epl', 'england premier'] },
  soccer_spain_la_liga: { sports: ['football'], terms: ['la liga', 'laliga', 'spanish primera'] },
  soccer_italy_serie_a: { sports: ['football'], terms: ['serie a', 'italian serie'] },
  soccer_germany_bundesliga: { sports: ['football'], terms: ['bundesliga', 'german bundesliga'] },
  soccer_france_ligue_one: { sports: ['football'], terms: ['ligue 1', 'ligue one'] },
  soccer_uefa_champs_league: { sports: ['football'], terms: ['champions league', 'uefa champions', 'ucl'] },
  soccer_uefa_europa_league: { sports: ['football'], terms: ['europa league', 'uefa europa'] },
  basketball_nba: { sports: ['basketball'], terms: ['nba', 'national basketball association'] },
  basketball_euroleague: { sports: ['basketball'], terms: ['euroleague'] },
  icehockey_nhl: { sports: ['ice hockey'], terms: ['nhl', 'national hockey league'] },
};

export interface OddsSportDescriptor {
  key: string;
  group: string;
  title: string;
  active: boolean;
}

/** Select only odds leagues represented by actual candidate competitions.
 * The free plan is limited, so unrelated default leagues must never be queried.
 */
export function selectOddsSportKeys(
  activeSports: OddsSportDescriptor[],
  candidates: Array<Pick<DeduplicatedCandidate, 'sport' | 'competition'>>,
  maxKeys = 5
): string[] {
  const matches: Array<{ key: string; candidateCount: number; priority: number }> = [];
  const orderedKeys = Object.keys(ODDS_LEAGUE_MATCHERS);

  for (const sport of activeSports) {
    if (!sport.active) continue;
    const matcher = ODDS_LEAGUE_MATCHERS[sport.key.toLowerCase()];
    if (!matcher) continue;
    const group = sport.group.toLowerCase();
    const groupMatches = matcher.sports.some((expected) =>
      expected === 'football' ? group.includes('soccer') : group.includes(expected)
    );
    if (!groupMatches) continue;

    const candidateCount = candidates.filter((candidate) => {
      const candidateSport = candidate.sport.toLowerCase();
      if (!matcher.sports.includes(candidateSport)) return false;
      const competition = candidate.competition.toLowerCase().trim();
      if (!competition) return false;
      const title = sport.title.toLowerCase();
      return competition.includes(title) || title.includes(competition) ||
        matcher.terms.some((term) => competition.includes(term));
    }).length;

    if (candidateCount > 0) {
      matches.push({ key: sport.key, candidateCount, priority: orderedKeys.indexOf(sport.key.toLowerCase()) });
    }
  }

  return matches
    .sort((a, b) => b.candidateCount - a.candidateCount || a.priority - b.priority)
    .slice(0, Math.max(0, maxKeys))
    .map((item) => item.key);
}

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
  const warnings: string[] = [];

  try {
    // 1. Discover active in-season sport keys to avoid querying off-season leagues
    const sportsRes = await fetch(
      `https://api.the-odds-api.com/v4/sports?apiKey=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!sportsRes.ok) {
      return { matches: [], warning: `The Odds API /sports returned HTTP ${sportsRes.status}` };
    }
    const activeSports = (await sportsRes.json()) as Array<{
      key: string;
      group: string;
      title: string;
      active: boolean;
    }>;

    const chosenKeys = selectOddsSportKeys(activeSports, candidates, 5);
    if (chosenKeys.length === 0) {
      return {
        matches: [],
        warning: 'No active, mapped odds league matched the candidate competitions; no quota-consuming odds requests were made.',
      };
    }

    // Free-plan budget guard: at most five mapped leagues, one region and two markets.
    // The Odds API charges one credit per market per region, so a full run costs at most 10 credits.
    // This leaves room under the published 500-credit monthly free quota for retries/manual runs.
    const perKeyOutcomes = await Promise.all(
      chosenKeys.map(async (sk) => {
        const url = `https://api.the-odds-api.com/v4/sports/${encodeURIComponent(
          sk
        )}/odds?apiKey=${encodeURIComponent(apiKey)}&regions=eu&markets=h2h,totals&oddsFormat=decimal`;
        try {
          const oddsRes = await fetch(url, { signal: AbortSignal.timeout(8000) });
          const remainingHeader = oddsRes.headers.get('x-requests-remaining');
          const remainingCredits = remainingHeader ? Number(remainingHeader) : Number.NaN;
          const localWarnings: string[] = [];
          if (Number.isFinite(remainingCredits) && remainingCredits < 100) {
            localWarnings.push(`The Odds API reports ${remainingCredits} free-plan credits remaining.`);
          }
          if (!oddsRes.ok) {
            localWarnings.push(`The Odds API ${sk} odds request returned HTTP ${oddsRes.status}.`);
            return { events: [], localWarnings };
          }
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
          return { events, localWarnings };
        } catch (err) {
          return {
            events: [],
            localWarnings: [`The Odds API ${sk} error: ${err instanceof Error ? err.message : String(err)}`],
          };
        }
      })
    );

    for (const { events, localWarnings } of perKeyOutcomes) {
      warnings.push(...localWarnings);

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

    return { matches: results, warning: warnings.length > 0 ? warnings.join(' | ') : null };
  } catch (err) {
    warnings.push(`The Odds API error: ${err instanceof Error ? err.message : String(err)}`);
    return {
      matches: results,
      warning: warnings.join(' | '),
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
    const res = await fetch(
      `https://api.football-data.org/v4/matches?dateFrom=${dateKey}&dateTo=${dateKey}`,
      { headers: { 'X-Auth-Token': apiKey }, signal: AbortSignal.timeout(8000) }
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

    // Only fetch standings for competition codes that actually overlap our candidate pool (max 6 requests within rate limit),
    // prioritizing competitions with unstarted matches and the largest candidate counts.
    const codeStats = new Map<string, { count: number; hasUnstarted: boolean }>();
    for (const cand of candidates) {
      if (cand.sport !== 'Football') continue;
      const found = rawMatches.find((m) =>
        isSameMatchup(cand.homeTeam, cand.awayTeam, m.homeTeam, m.awayTeam)
      );
      if (found?.competitionCode) {
        const prev = codeStats.get(found.competitionCode) ?? { count: 0, hasUnstarted: false };
        const isUnstarted = /^(SCHEDULED|TIMED)$/i.test(found.status);
        codeStats.set(found.competitionCode, {
          count: prev.count + 1,
          hasUnstarted: prev.hasUnstarted || isUnstarted,
        });
      }
    }
    const neededCodes = new Set<string>(
      Array.from(codeStats.entries())
        .sort((a, b) => Number(b[1].hasUnstarted) - Number(a[1].hasUnstarted) || b[1].count - a[1].count)
        .slice(0, 6)
        .map(([code]) => code)
    );

    await Promise.all(
      Array.from(neededCodes).map(async (code) => {
        try {
          const stRes = await fetch(
            `https://api.football-data.org/v4/competitions/${encodeURIComponent(code)}/standings`,
            { headers: { 'X-Auth-Token': apiKey }, signal: AbortSignal.timeout(8000) }
          );
          if (!stRes.ok) return;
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
          if (!totalTable) return;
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
      })
    );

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
  if (candidateSports.has('baseball')) {
    endpoints.push({ sport: 'Baseball', url: `https://v1.baseball.api-sports.io/games?date=${dateKey}` });
  }
  if (candidateSports.has('rugby')) {
    endpoints.push({ sport: 'Rugby', url: `https://v1.rugby.api-sports.io/games?date=${dateKey}` });
  }
  if (candidateSports.has('volleyball')) {
    endpoints.push({ sport: 'Volleyball', url: `https://v1.volleyball.api-sports.io/games?date=${dateKey}` });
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
        const res = await fetch(ep.url, {
          headers: { 'x-apisports-key': apiKey },
          signal: AbortSignal.timeout(8000),
        });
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
  const exact = table.get(canonicalTeamKey(teamName));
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
  { slug: 'eng.1', name: 'Premier League', keywords: ['england: premier', 'english premier', 'epl'] },
  { slug: 'eng.2', name: 'Championship', keywords: ['england: championship', 'efl championship'] },
  { slug: 'eng.3', name: 'League One', keywords: ['england: league one', 'efl league one', 'league one'] },
  { slug: 'eng.4', name: 'League Two', keywords: ['england: league two', 'efl league two', 'league two'] },
  { slug: 'eng.5', name: 'National League', keywords: ['england: national league', 'national league'] },
  { slug: 'ger.1', name: 'Bundesliga', keywords: ['germany: bundesliga'] },
  { slug: 'ger.2', name: '2. Bundesliga', keywords: ['2. bundesliga', '2 bundesliga'] },
  { slug: 'ita.1', name: 'Serie A', keywords: ['italy: serie a', 'serie a'] },
  { slug: 'ita.2', name: 'Serie B', keywords: ['italy: serie b', 'serie b'] },
  { slug: 'esp.1', name: 'La Liga', keywords: ['spain: laliga', 'la liga', 'laliga'] },
  { slug: 'esp.2', name: 'LaLiga 2', keywords: ['laliga2', 'laliga 2', 'segunda'] },
  { slug: 'fra.1', name: 'Ligue 1', keywords: ['france: ligue 1', 'ligue 1'] },
  { slug: 'fra.2', name: 'Ligue 2', keywords: ['france: ligue 2', 'ligue 2'] },
  { slug: 'fra.coupe_de_france', name: 'Coupe de France', keywords: ['coupe de france'] },
  { slug: 'ned.1', name: 'Eredivisie', keywords: ['eredivisie'] },
  { slug: 'ned.2', name: 'Eerste Divisie', keywords: ['eerste divisie'] },
  { slug: 'por.1', name: 'Primeira Liga', keywords: ['primeira', 'liga portugal', 'portugal'] },
  { slug: 'aut.1', name: 'Austrian Bundesliga', keywords: ['austria'] },
  { slug: 'bel.1', name: 'Belgian Pro League', keywords: ['belgium', 'jupiler', 'pro league'] },
  { slug: 'sco.1', name: 'Scottish Premiership', keywords: ['scotland: premiership', 'scottish premiership'] },
  { slug: 'sco.2', name: 'Scottish Championship', keywords: ['scotland: championship', 'scottish championship'] },
  { slug: 'tur.1', name: 'Super Lig', keywords: ['turkey: super lig', 'super lig'] },
  { slug: 'gre.1', name: 'Greek Super League', keywords: ['greece: super league', 'greek super league'] },
  { slug: 'den.1', name: 'Danish Superliga', keywords: ['denmark', 'superliga'] },
  { slug: 'sui.1', name: 'Swiss Super League', keywords: ['switzerland: super league', 'swiss super league'] },
  { slug: 'rus.1', name: 'Russian Premier League', keywords: ['russia'] },
  { slug: 'arg.2', name: 'Primera Nacional', keywords: ['primera nacional'] },
  { slug: 'uefa.champions', name: 'UEFA Champions League', keywords: ['uefa champions league'] },
  { slug: 'uefa.europa', name: 'UEFA Europa League', keywords: ['uefa europa league', 'europa league'] },
  { slug: 'caf.champions', name: 'CAF Champions League', keywords: ['caf champions league'] },
  { slug: 'caf.confed', name: 'CAF Confederation Cup', keywords: ['caf confederation cup'] },
];

export interface EspnTargetDescriptor {
  sport: string;
  path: string;
  name: string;
  fetchStandings: boolean;
}

export function selectEspnTargets(
  candidates: Array<Pick<DeduplicatedCandidate, 'sport' | 'competition'>>,
  maxTargets = 18
): EspnTargetDescriptor[] {
  const sportsSet = new Set(candidates.map((c) => c.sport.toLowerCase()));
  const reservedNonFootball: EspnTargetDescriptor[] = [];
  if (sportsSet.has('basketball')) {
    const bbComps = candidates
      .filter((c) => c.sport.toLowerCase() === 'basketball')
      .map((c) => c.competition.toLowerCase());
    if (
      bbComps.some(
        (c) =>
          /\bnba\b/.test(c) &&
          !/\b(wnba|g\s*-?\s*league|summer\s+league)\b/.test(c)
      ) ||
      bbComps.every(
        (c) => !/\b(wnba|ncaa|college|g\s*-?\s*league|summer\s+league|euroleague|acb|fiba)\b/.test(c)
      )
    ) {
      reservedNonFootball.push({ sport: 'Basketball', path: 'basketball/nba', name: 'NBA', fetchStandings: true });
    }
    if (bbComps.some((c) => /\bwnba\b/.test(c))) {
      reservedNonFootball.push({ sport: 'Basketball', path: 'basketball/wnba', name: 'WNBA', fetchStandings: true });
    }
    if (bbComps.some((c) => /\b(ncaa|college)\b/.test(c))) {
      reservedNonFootball.push({
        sport: 'Basketball',
        path: 'basketball/mens-college-basketball',
        name: "NCAA Men's Basketball",
        fetchStandings: true,
      });
    }
  }
  if (sportsSet.has('ice hockey')) {
    reservedNonFootball.push({ sport: 'Ice Hockey', path: 'hockey/nhl', name: 'NHL', fetchStandings: true });
  }
  if (sportsSet.has('baseball')) {
    const baseComps = candidates
      .filter((c) => c.sport.toLowerCase() === 'baseball')
      .map((c) => c.competition.toLowerCase());
    if (baseComps.some((c) => /\bmlb\b|major league baseball|usa/.test(c))) {
      reservedNonFootball.push({ sport: 'Baseball', path: 'baseball/mlb', name: 'MLB', fetchStandings: true });
    }
  }

  const footballTargets: EspnTargetDescriptor[] = [];
  if (sportsSet.has('football')) {
    const footballCands = candidates.filter((c) => c.sport.toLowerCase() === 'football');
    const scored = ESPN_FOOTBALL_LEAGUES.map((lg) => {
      let matchCount = 0;
      for (const c of footballCands) {
        const comp = c.competition.toLowerCase();
        if (lg.keywords.some((kw) => comp.includes(kw))) {
          matchCount += 1;
        }
      }
      const isCoreTop5 = ['eng.1', 'ger.1', 'ita.1', 'esp.1', 'fra.1'].includes(lg.slug);
      return { lg, matchCount, isCoreTop5 };
    })
      .filter((entry) => entry.matchCount > 0 || entry.isCoreTop5)
      .sort((a, b) => b.matchCount - a.matchCount || Number(b.isCoreTop5) - Number(a.isCoreTop5));

    for (const entry of scored) {
      footballTargets.push({
        sport: 'Football',
        path: `soccer/${entry.lg.slug}`,
        name: entry.lg.name,
        fetchStandings: true,
      });
    }
  }

  const remainingForFootball = Math.max(0, maxTargets - reservedNonFootball.length);
  return [...reservedNonFootball, ...footballTargets.slice(0, remainingForFootball)];
}

async function fetchEspnMultiSportResearch(
  dateKey: string,
  candidates: DeduplicatedCandidate[]
): Promise<{
  matches: EspnMatchItem[];
  standingsByLeague: Map<string, Map<string, EspnStandingEntry>>;
}> {
  const yyyymmdd = dateKey.replace(/-/g, '');
  const targets = selectEspnTargets(candidates, 28);

  const matches: EspnMatchItem[] = [];
  const standingsByLeague = new Map<string, Map<string, EspnStandingEntry>>();

  await Promise.all(
    targets.map(async (tgt) => {
      try {
        const sbRes = await fetch(
          `https://site.api.espn.com/apis/site/v2/sports/${tgt.path}/scoreboard?dates=${yyyymmdd}`,
          { signal: AbortSignal.timeout(8000) }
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
        const stRes = await fetch(
          `https://site.api.espn.com/apis/v2/sports/${tgt.path}/standings`,
          { signal: AbortSignal.timeout(8000) }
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

          const hasReliableSample = played >= 3;
          const forPerGame = hasReliableSample
            ? avgFor !== undefined
              ? Number(avgFor.toFixed(2))
              : totalFor !== undefined
                ? Number((totalFor / played).toFixed(2))
                : undefined
            : undefined;
          const againstPerGame = hasReliableSample
            ? avgAg !== undefined
              ? Number(avgAg.toFixed(2))
              : totalAg !== undefined
                ? Number((totalAg / played).toFixed(2))
                : undefined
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

interface EspnTennisRankingEntry {
  playerName: string;
  rank: number;
  points: number;
  tour: 'ATP' | 'WTA';
}

interface EspnTennisMatchItem {
  tour: 'ATP' | 'WTA';
  homePlayer: string;
  awayPlayer: string;
  status: string;
  competitionName: string;
  bestOf?: 3 | 5;
  homeForm?: string[];
  awayForm?: string[];
}

interface OpenDotaTeamEntry {
  name: string;
  rating: number;
  wins: number;
  losses: number;
}

async function fetchEspnTennisResearch(
  dateKey: string,
  candidates: DeduplicatedCandidate[]
): Promise<{
  rankingsByTour: Map<'ATP' | 'WTA', EspnTennisRankingEntry[]>;
  matches: EspnTennisMatchItem[];
}> {
  const hasTennis = candidates.some((c) => c.sport.toLowerCase() === 'tennis');
  const rankingsByTour = new Map<'ATP' | 'WTA', EspnTennisRankingEntry[]>();
  const matches: EspnTennisMatchItem[] = [];
  if (!hasTennis) return { rankingsByTour, matches };

  const yyyymmdd = dateKey.replace(/-/g, '');
  await Promise.all(
    (['atp', 'wta'] as const).map(async (tourLow) => {
      const tour = tourLow === 'atp' ? 'ATP' : 'WTA';
      try {
        const [rkRes, sbRes] = await Promise.all([
          fetch(`https://site.api.espn.com/apis/site/v2/sports/tennis/${tourLow}/rankings`, {
            signal: AbortSignal.timeout(8000),
          }),
          fetch(
            `https://site.api.espn.com/apis/site/v2/sports/tennis/${tourLow}/scoreboard?dates=${yyyymmdd}`,
            { signal: AbortSignal.timeout(8000) }
          ),
        ]);

        if (rkRes.ok) {
          const rkJson = (await rkRes.json()) as {
            rankings?: Array<{
              ranks?: Array<{
                current?: number;
                points?: number;
                athlete?: { displayName?: string; shortName?: string };
              }>;
            }>;
          };
          const list: EspnTennisRankingEntry[] = [];
          for (const block of rkJson.rankings ?? []) {
            for (const row of block.ranks ?? []) {
              const name = row.athlete?.displayName || row.athlete?.shortName;
              if (!name || !row.current || !row.points) continue;
              list.push({
                playerName: name,
                rank: row.current,
                points: row.points,
                tour,
              });
            }
          }
          rankingsByTour.set(tour, list);
        }

        if (sbRes.ok) {
          const sbJson = (await sbRes.json()) as {
            events?: Array<{
              name?: string;
              groupings?: Array<{
                competitions?: Array<{
                  status?: { type?: { name?: string; state?: string } };
                  format?: { regulation?: { periods?: number } };
                  competitors?: Array<{
                    homeAway?: string;
                    form?: string;
                    athlete?: { displayName?: string; shortName?: string };
                  }>;
                }>;
              }>;
            }>;
          };
          for (const ev of sbJson.events ?? []) {
            for (const grp of ev.groupings ?? []) {
              for (const comp of grp.competitions ?? []) {
                const competitors = comp.competitors ?? [];
                const home = competitors[0];
                const away = competitors[1];
                const homeName = home?.athlete?.displayName || home?.athlete?.shortName;
                const awayName = away?.athlete?.displayName || away?.athlete?.shortName;
                if (!homeName || !awayName) continue;
                const periods = comp.format?.regulation?.periods;
                matches.push({
                  tour,
                  homePlayer: homeName,
                  awayPlayer: awayName,
                  status: comp.status?.type?.name ?? comp.status?.type?.state ?? 'SCHEDULED',
                  competitionName: ev.name ?? `${tour} Tour`,
                  bestOf: periods === 5 ? 5 : 3,
                  homeForm: home?.form ? home.form.split('').filter(Boolean) : undefined,
                  awayForm: away?.form ? away.form.split('').filter(Boolean) : undefined,
                });
              }
            }
          }
        }
      } catch {
        // ignore transient ESPN tennis timeout
      }
    })
  );

  return { rankingsByTour, matches };
}

async function fetchOpenDotaTeams(
  candidates: DeduplicatedCandidate[]
): Promise<OpenDotaTeamEntry[]> {
  const hasDota = candidates.some(
    (c) =>
      c.sport.toLowerCase() === 'esports' &&
      /\bdota\b/i.test(`${c.competition} ${c.fixture} ${c.market}`)
  );
  if (!hasDota) return [];
  try {
    const res = await fetch('https://api.opendota.com/api/teams', {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as Array<{
      name?: string;
      rating?: number;
      wins?: number;
      losses?: number;
    }>;
    return data
      .filter(
        (t) =>
          t.name &&
          typeof t.rating === 'number' &&
          Number.isFinite(t.rating) &&
          (t.wins ?? 0) + (t.losses ?? 0) >= 10
      )
      .slice(0, 400)
      .map((t) => ({
        name: t.name!,
        rating: t.rating!,
        wins: t.wins ?? 0,
        losses: t.losses ?? 0,
      }));
  } catch {
    return [];
  }
}

function findTennisRanking(
  entries: EspnTennisRankingEntry[],
  playerName: string
): EspnTennisRankingEntry | undefined {
  let best: EspnTennisRankingEntry | undefined;
  let bestScore = 0;
  for (const row of entries) {
    const score = teamMatchScore(playerName, row.playerName);
    if (score >= 0.65 && score > bestScore) {
      bestScore = score;
      best = row;
    }
  }
  return best;
}

function findOpenDotaTeam(
  entries: OpenDotaTeamEntry[],
  teamName: string
): OpenDotaTeamEntry | undefined {
  let best: OpenDotaTeamEntry | undefined;
  let bestScore = 0;
  for (const row of entries) {
    const score = teamMatchScore(teamName, row.name);
    if (score >= 0.7 && score > bestScore) {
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

  const [oddsData, fdData, apiSportsData, espnData, tennisData, dotaTeams] = await Promise.all([
    fetchTheOddsApiConsensus(candidates),
    fetchFootballDataResearch(dateKey, candidates),
    fetchApiSportsFixtures(dateKey, candidates),
    fetchEspnMultiSportResearch(dateKey, candidates),
    fetchEspnTennisResearch(dateKey, candidates),
    fetchOpenDotaTeams(candidates),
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

  const fetchedAt = new Date().toISOString();

  for (const [fixtureKey, sample] of uniqueFixtures.entries()) {
    const research: ExternalFixtureResearch = {
      fixtureKey,
      fetchedAt,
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
            let totalTableGoals = 0;
            let totalTableGames = 0;
            for (const row of stTable.values()) {
              if (row.playedGames > 0 && Number.isFinite(row.goalsFor)) {
                totalTableGoals += row.goalsFor;
                totalTableGames += row.playedGames;
              }
            }
            const dynamicLeagueAvg =
              totalTableGames >= 20 ? Number((totalTableGoals / totalTableGames).toFixed(3)) : undefined;
            const hSiteP = hRow.homePlayed && hRow.homePlayed >= 3 ? hRow.homePlayed : undefined;
            const aSiteP = aRow.awayPlayed && aRow.awayPlayed >= 3 ? aRow.awayPlayed : undefined;
            research.standingsContext = {
              provider: 'Football-Data.org',
              competitionName: fdMatch.competitionName,
              leagueAvgGoals: dynamicLeagueAvg,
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
      research.providersQueried.push('ESPN public endpoints (unofficial)');
      if (!research.eventVerification) {
        research.eventVerification = {
          provider: 'ESPN public endpoints (unofficial)',
          status: espnMatch.status,
          competitionName: espnMatch.leagueName,
        };
      }
      if (!research.standingsContext) {
        const leagueStandings = espnData.standingsByLeague.get(espnMatch.leagueSlug);
        const hSt = leagueStandings ? findEspnStanding(leagueStandings, espnMatch.homeTeam) : undefined;
        const aSt = leagueStandings ? findEspnStanding(leagueStandings, espnMatch.awayTeam) : undefined;
        if (hSt || aSt || espnMatch.homeForm || espnMatch.awayForm) {
          let sumForPg = 0;
          let countTeams = 0;
          if (leagueStandings) {
            for (const entry of leagueStandings.values()) {
              if (entry.forPerGame !== undefined && Number.isFinite(entry.forPerGame)) {
                sumForPg += entry.forPerGame;
                countTeams++;
              }
            }
          }
          const dynamicLeagueAvg =
            countTeams >= 6 ? Number((sumForPg / countTeams).toFixed(3)) : undefined;
          research.standingsContext = {
            provider: 'ESPN public endpoints (unofficial)',
            competitionName: espnMatch.leagueName,
            leagueAvgGoals: dynamicLeagueAvg,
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
          const unit =
            sample.sport === 'Basketball'
              ? 'PPG'
              : sample.sport === 'Baseball'
                ? 'RF/g'
                : 'GF/g';
          const summaryBits: string[] = [];
          if (hSt?.forPerGame !== undefined && aSt?.forPerGame !== undefined) {
            summaryBits.push(
              `${hSt.teamName} (${hSt.forPerGame} ${unit} / ${hSt.againstPerGame ?? '—'} GA) vs ${aSt.teamName} (${aSt.forPerGame} ${unit} / ${aSt.againstPerGame ?? '—'} GA)`
            );
            if (sample.sport === 'Baseball' && hSt.againstPerGame !== undefined && aSt.againstPerGame !== undefined) {
              research.sportStats = {
                ...(research.sportStats ?? {}),
                baseball: {
                  homeRunsForPerGame: hSt.forPerGame,
                  homeRunsAgainstPerGame: hSt.againstPerGame,
                  awayRunsForPerGame: aSt.forPerGame,
                  awayRunsAgainstPerGame: aSt.againstPerGame,
                  homePitcherEraSource: 'unavailable',
                  awayPitcherEraSource: 'unavailable',
                  pitcherEraUpdatedAt: fetchedAt,
                },
              };
            }
          }
          if (espnMatch.homeForm && espnMatch.awayForm) {
            summaryBits.push(
              `Form: ${espnMatch.homeForm.join('')} vs ${espnMatch.awayForm.join('')}`
            );
          }
          if (summaryBits.length > 0) {
            research.notes.push(`ESPN public endpoint (unofficial; ${espnMatch.leagueName}): ${summaryBits.join(' | ')}.`);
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

    // 5. Match ESPN Tennis rankings + scoreboard (ATP/WTA)
    if (sample.sport === 'Tennis') {
      const tour: 'ATP' | 'WTA' = /\bwta\b|women/i.test(`${sample.competition} ${sample.fixture}`) ? 'WTA' : 'ATP';
      const tennisMatch = tennisData.matches.find((m) =>
        isSameMatchup(sample.homeTeam, sample.awayTeam, m.homePlayer, m.awayPlayer)
      );
      const rankingsList = tennisData.rankingsByTour.get(tennisMatch?.tour ?? tour) ?? [];
      const hRank = findTennisRanking(rankingsList, sample.homeTeam);
      const aRank = findTennisRanking(rankingsList, sample.awayTeam);
      if (tennisMatch && !research.eventVerification) {
        espnMatched++;
        research.providersQueried.push('ESPN Tennis (unofficial)');
        research.eventVerification = {
          provider: 'ESPN Tennis (unofficial)',
          status: tennisMatch.status,
          competitionName: tennisMatch.competitionName,
        };
      }
      if (hRank && aRank) {
        const compLow = `${sample.competition} ${tennisMatch?.competitionName ?? ''}`.toLowerCase();
        const surface: 'Hard' | 'Clay' | 'Grass' | 'Unknown' = /clay|roland garros|french open|rome|madrid|monte carlo|barcelona/i.test(compLow)
          ? 'Clay'
          : /grass|wimbledon|halle|queen'?s/i.test(compLow)
            ? 'Grass'
            : 'Hard';
        const isSlamMen = (tennisMatch?.tour ?? tour) === 'ATP' && /wimbledon|roland garros|us open|australian open/i.test(compLow);
        research.sportStats = {
          ...(research.sportStats ?? {}),
          tennis: {
            tour: hRank.tour,
            homeRank: hRank.rank,
            awayRank: aRank.rank,
            homeRankPoints: hRank.points,
            awayRankPoints: aRank.points,
            surface,
            bestOf: tennisMatch?.bestOf ?? (isSlamMen ? 5 : 3),
          },
        };
        research.notes.push(
          `ESPN ${hRank.tour} Rankings: #${hRank.rank} ${hRank.playerName} (${hRank.points} pts) vs #${aRank.rank} ${aRank.playerName} (${aRank.points} pts).`
        );
      }
    }

    // 6. Match OpenDota public Elo for Dota 2 esports
    if (sample.sport === 'Esports' && dotaTeams.length > 0 && /\bdota\b/i.test(`${sample.competition} ${sample.fixture}`)) {
      const hTeam = findOpenDotaTeam(dotaTeams, sample.homeTeam);
      const aTeam = findOpenDotaTeam(dotaTeams, sample.awayTeam);
      if (hTeam && aTeam) {
        research.providersQueried.push('OpenDota public API');
        research.sportStats = {
          ...(research.sportStats ?? {}),
          esports: {
            gameTitle: 'dota2',
            homeElo: hTeam.rating,
            awayElo: aTeam.rating,
            bestOf: /bo5|best of 5/i.test(`${sample.competition} ${sample.market}`) ? 5 : /bo1|best of 1/i.test(`${sample.competition} ${sample.market}`) ? 1 : 3,
          },
        };
        research.notes.push(
          `OpenDota Elo: ${hTeam.name} (${Math.round(hTeam.rating)}) vs ${aTeam.name} (${Math.round(aTeam.rating)}).`
        );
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
