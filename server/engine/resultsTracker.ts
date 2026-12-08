import * as cheerio from 'cheerio';
import { GoogleGenAI } from '@google/genai';
import type { AnalyzedPrediction, PredictionStatus } from '../../src/types/prediction';
import { fetchWithRetry } from '../collectors/httpClient';
import {
  getPendingPredictionsForSettlement,
  getPendingRejectedBenchmarkPredictions,
  getSportyBetBookingCodesForDates,
  getSportyBetVerifiedEventLookup,
  maybeRecordCalibrationSnapshot,
  settlePredictionRecord,
  type SportyBetVerifiedTarget,
} from '../db';
import {
  getLagosDateKey,
  getLagosTimeMinutes,
  normalizeTeamName,
  parseTimeToMinutes,
  settlePredictionMarket,
} from '../logic/marketMath';

export interface VerifiedOutcome {
  homeScore: number | null;
  awayScore: number | null;
  periodScores?: Array<{ home: number; away: number }>;
  eventState: 'FINISHED' | 'POSTPONED' | 'ABANDONED' | 'CANCELLED' | 'RETIRED' | 'UNCONFIRMED';
  provider: string;
  notes: string;
  /** Official SportyBet settlement per market/outcome when verified via SportyBet API */
  directMarketOutcomes?: Map<string, PredictionStatus>;
}

const SPORTYBET_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  Referer: 'https://www.sportybet.com/ng/',
  Origin: 'https://www.sportybet.com',
  Accept: 'application/json',
  clientid: 'web',
  operid: '2',
  platform: 'web',
};

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY' || apiKey.trim().length < 10) {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function scorePairSimilarity(a: string, b: string): number {
  const na = normalizeTeamName(a);
  const nb = normalizeTeamName(b);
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

interface OutcomeLookupEntry {
  homeTeam: string;
  awayTeam: string;
  sport?: string;
  outcome: VerifiedOutcome;
}

function findFuzzyOutcome(
  entries: OutcomeLookupEntry[],
  homeTeam: string,
  awayTeam: string,
  sport?: string
): VerifiedOutcome | null {
  const spLow = sport?.toLowerCase();
  let best: VerifiedOutcome | null = null;
  let bestScore = 0;
  for (const e of entries) {
    if (spLow && e.sport && e.sport.toLowerCase() !== spLow) continue;
    const hScore = scorePairSimilarity(homeTeam, e.homeTeam);
    const aScore = scorePairSimilarity(awayTeam, e.awayTeam);
    if (hScore >= 0.62 && aScore >= 0.62) {
      const avg = (hScore + aScore) / 2;
      if (avg > bestScore) {
        bestScore = avg;
        best = e.outcome;
      }
    }
  }
  return best;
}

/**
 * Extract only genuine hyphenated scores from Bet360 yesterday text.
 * Never parses HH:MM kickoff times or 'today' tab panels.
 */
export function parseBet360ScoreText(rawText: string): {
  homeScore: number;
  awayScore: number;
  raw: string;
} | null {
  const withoutTimes = rawText.replace(/\b\d{1,2}:\d{2}\b/g, ' ').replace(/\s+/g, ' ');
  const m = withoutTimes.match(/(?:^|\s)(\d{1,3})\s*-\s*(\d{1,3})(?:\s|$)/);
  if (!m) return null;
  const h = Number(m[1]);
  const a = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(a) || h > 250 || a > 250) return null;
  return { homeScore: h, awayScore: a, raw: `${h}-${a}` };
}

async function fetchBet360YesterdayScores(): Promise<{
  byKey: Map<string, VerifiedOutcome>;
  entries: OutcomeLookupEntry[];
}> {
  const byKey = new Map<string, VerifiedOutcome>();
  const entries: OutcomeLookupEntry[] = [];
  try {
    const res = await fetchWithRetry('https://bet360prediction.com/', { timeoutMs: 9000, retries: 1 });
    if ('error' in res || res.status >= 400) return { byKey, entries };
    const $ = cheerio.load(res.html);
    $('.fp-tab-panel[data-tab="yesterday"] .fp-card.fp-rw2').each((_, el) => {
      const card = $(el);
      const teams = card
        .find('.rw2-team-name')
        .map((__, t) => $(t).text().trim())
        .get();
      if (teams.length < 2) return;
      const scoreElText = card.find('.rw2-score, .fp-score').text().trim();
      const parsed =
        parseBet360ScoreText(scoreElText) ?? parseBet360ScoreText(card.text().replace(/\s+/g, ' '));
      if (!parsed) return;
      const key = `${normalizeTeamName(teams[0])}::${normalizeTeamName(teams[1])}`;
      const outcome: VerifiedOutcome = {
        homeScore: parsed.homeScore,
        awayScore: parsed.awayScore,
        eventState: 'FINISHED',
        provider: 'Bet360 Yesterday Scoreboard',
        notes: `Official score ${parsed.raw} published on Bet360 yesterday tab.`,
      };
      byKey.set(key, outcome);
      entries.push({ homeTeam: teams[0], awayTeam: teams[1], outcome });
    });
  } catch {
    // ignore transient fetch errors
  }
  return { byKey, entries };
}

export interface SportyBetRawOutcomeEvent {
  eventId?: string;
  status?: number;
  matchStatus?: string;
  setScore?: string;
  gameScore?: string[];
  homeTeamName?: string;
  awayTeamName?: string;
  sport?: { name?: string };
  markets?: Array<{
    id?: string;
    specifier?: string;
    status?: number;
    outcomes?: Array<{
      id?: string;
      isWinning?: number;
      refundFactor?: number;
    }>;
  }>;
}

function parseScorePair(raw: string): { home: number; away: number } | null {
  const m = String(raw || '')
    .trim()
    .match(/^(\d{1,3})\s*:\s*(\d{1,3})$/);
  if (!m) return null;
  return { home: Number(m[1]), away: Number(m[2]) };
}

function isDecisiveTennisSetScore(
  setScore: { home: number; away: number },
  periods: Array<{ home: number; away: number }>
): boolean {
  const maxSets = Math.max(setScore.home, setScore.away);
  if (maxSets < 2 || periods.length < setScore.home + setScore.away) return false;
  const last = periods[periods.length - 1];
  const high = Math.max(last.home, last.away);
  const low = Math.min(last.home, last.away);
  return (high >= 6 && high - low >= 2) || (high === 7 && (low === 5 || low === 6));
}

export function parseSportyBetEventOutcome(
  raw: SportyBetRawOutcomeEvent,
  sourceLabel: string
): VerifiedOutcome | null {
  const ms = String(raw.matchStatus ?? '').trim();
  const msLow = ms.toLowerCase();
  const statusNum = Number(raw.status ?? 0);
  const sportName = raw.sport?.name ?? '';

  const periodScores = (raw.gameScore ?? [])
    .map(parseScorePair)
    .filter((p): p is { home: number; away: number } => p !== null);

  const directMarketOutcomes = new Map<string, PredictionStatus>();
  for (const m of raw.markets ?? []) {
    if (Number(m.status) !== 3 || !m.id) continue;
    for (const o of m.outcomes ?? []) {
      if (!o.id) continue;
      const spec = m.specifier ?? '';
      const key = `${m.id}|${spec}|${o.id}`;
      if (Number(o.refundFactor ?? 0) >= 1) {
        directMarketOutcomes.set(key, 'VOID');
      } else if (Number(o.isWinning) === 1) {
        directMarketOutcomes.set(key, 'WON');
      } else if (Number(o.isWinning) === 0) {
        directMarketOutcomes.set(key, 'LOST');
      }
    }
  }

  let eventState: VerifiedOutcome['eventState'] = 'UNCONFIRMED';
  if (/retired|ret\./i.test(msLow)) {
    eventState = 'RETIRED';
  } else if (/postponed|pst/i.test(msLow)) {
    eventState = 'POSTPONED';
  } else if (/abandoned|abd/i.test(msLow)) {
    eventState = 'ABANDONED';
  } else if (/cancelled|canceled|canc/i.test(msLow)) {
    eventState = 'CANCELLED';
  } else if (/walkover|w\.o\.|wo/i.test(msLow)) {
    eventState = 'CANCELLED';
  } else if (
    statusNum === 4 ||
    /^(ended|ft|aet|ap|after overtime|after ot|after penalties|finished|final)$/i.test(msLow)
  ) {
    eventState = 'FINISHED';
  }

  const parsedSet = raw.setScore ? parseScorePair(raw.setScore) : null;

  // SportyBet ITF Tennis feed occasionally leaves final set as status=3 ("set 3") even after final set is completed and markets settled
  if (
    eventState === 'UNCONFIRMED' &&
    sportName.toLowerCase() === 'tennis' &&
    parsedSet &&
    (directMarketOutcomes.size > 0 || isDecisiveTennisSetScore(parsedSet, periodScores))
  ) {
    eventState = 'FINISHED';
  }

  if (eventState === 'UNCONFIRMED' && directMarketOutcomes.size === 0) {
    return null;
  }

  return {
    homeScore: parsedSet?.home ?? null,
    awayScore: parsedSet?.away ?? null,
    periodScores: periodScores.length > 0 ? periodScores : undefined,
    eventState,
    provider: sourceLabel,
    notes: `SportyBet official status "${ms || statusNum}"${parsedSet ? ` (${parsedSet.home}-${parsedSet.away})` : ''}.`,
    directMarketOutcomes: directMarketOutcomes.size > 0 ? directMarketOutcomes : undefined,
  };
}

async function fetchSportyBetVerifiedOutcomes(
  eligible: AnalyzedPrediction[],
  uniqueDates: string[]
): Promise<{
  byEventId: Map<string, VerifiedOutcome>;
  byBookingCodeDirect: Map<string, { outcome: VerifiedOutcome; target?: SportyBetVerifiedTarget }>;
}> {
  const byEventId = new Map<string, VerifiedOutcome>();
  const byBookingCodeDirect = new Map<
    string,
    { outcome: VerifiedOutcome; target?: SportyBetVerifiedTarget }
  >();

  // 1. Check active booking codes first — each ticket carries official settled market outcomes (`isWinning` / `refundFactor`) + `setScore`
  const slipsWithCodes = getSportyBetBookingCodesForDates(uniqueDates);
  const uniqueCodes = Array.from(new Set(slipsWithCodes.map((s) => s.bookingCode)));

  for (let i = 0; i < uniqueCodes.length; i += 6) {
    const chunk = uniqueCodes.slice(i, i + 6);
    await Promise.all(
      chunk.map(async (code) => {
        try {
          const res = await fetch(
            `https://www.sportybet.com/api/ng/orders/share/${encodeURIComponent(code)}`,
            { headers: SPORTYBET_HEADERS, signal: AbortSignal.timeout(8000) }
          );
          if (!res.ok) return;
          const json = (await res.json()) as {
            bizCode?: number;
            data?: { outcomes?: SportyBetRawOutcomeEvent[] };
          };
          if (json.bizCode !== 10000 || !json.data?.outcomes) return;
          for (const ev of json.data.outcomes) {
            if (!ev.eventId) continue;
            const parsed = parseSportyBetEventOutcome(ev, `SportyBet Ticket (${code})`);
            if (!parsed) continue;
            const existing = byEventId.get(ev.eventId);
            if (!existing) {
              byEventId.set(ev.eventId, parsed);
            } else if (parsed.directMarketOutcomes) {
              const merged = new Map(existing.directMarketOutcomes ?? []);
              for (const [k, v] of parsed.directMarketOutcomes.entries()) {
                merged.set(k, v);
              }
              existing.directMarketOutcomes = merged;
              if (existing.homeScore === null && parsed.homeScore !== null) {
                existing.homeScore = parsed.homeScore;
                existing.awayScore = parsed.awayScore;
              }
              if (existing.eventState === 'UNCONFIRMED' && parsed.eventState !== 'UNCONFIRMED') {
                existing.eventState = parsed.eventState;
              }
            }
          }
        } catch {
          // ignore transient SportyBet timeout
        }
      })
    );
  }

  // 2. Query /factsCenter/event for any remaining SportyBet-verified fixtures on pending/unconfirmed predictions
  const lookup = getSportyBetVerifiedEventLookup(uniqueDates);
  const neededEventIds = new Set<string>();
  for (const pred of eligible) {
    const target =
      lookup.byPredictionId.get(pred.id) ??
      lookup.byFixture.get(`${pred.dateKey}::${pred.fixture}`);
    if (target?.eventId && !byEventId.has(target.eventId)) {
      neededEventIds.add(target.eventId);
    }
  }

  const eventIdList = Array.from(neededEventIds).slice(0, 120);
  for (let i = 0; i < eventIdList.length; i += 8) {
    const chunk = eventIdList.slice(i, i + 8);
    await Promise.all(
      chunk.map(async (eid) => {
        try {
          const res = await fetch(
            `https://www.sportybet.com/api/ng/factsCenter/event?eventId=${encodeURIComponent(
              eid
            )}&productId=3`,
            { headers: SPORTYBET_HEADERS, signal: AbortSignal.timeout(8000) }
          );
          if (!res.ok) return;
          const json = (await res.json()) as { bizCode?: number; data?: SportyBetRawOutcomeEvent };
          if (json.bizCode !== 10000 || !json.data) return;
          const parsed = parseSportyBetEventOutcome(json.data, 'SportyBet Official Match Feed');
          if (parsed) {
            byEventId.set(eid, parsed);
          }
        } catch {
          // ignore transient timeout
        }
      })
    );
  }

  // Map back to predictionId
  for (const pred of eligible) {
    const target =
      lookup.byPredictionId.get(pred.id) ??
      lookup.byFixture.get(`${pred.dateKey}::${pred.fixture}`);
    if (target?.eventId) {
      const evOut = byEventId.get(target.eventId);
      if (evOut) {
        byBookingCodeDirect.set(pred.id, { outcome: evOut, target });
      }
    }
  }

  return { byEventId, byBookingCodeDirect };
}

const ESPN_RESULT_PATHS: Record<string, string[]> = {
  football: [
    'soccer/eng.1',
    'soccer/eng.2',
    'soccer/ger.1',
    'soccer/ita.1',
    'soccer/esp.1',
    'soccer/fra.1',
    'soccer/ned.1',
    'soccer/por.1',
    'soccer/bel.1',
    'soccer/sco.1',
    'soccer/tur.1',
    'soccer/uefa.champions',
    'soccer/uefa.europa',
  ],
  basketball: [
    'basketball/nba',
    'basketball/mens-college-basketball',
    'basketball/womens-college-basketball',
    'basketball/wnba',
  ],
  'ice hockey': ['hockey/nhl', 'hockey/mens-college-hockey'],
  tennis: ['tennis/atp', 'tennis/wta'],
};

async function fetchEspnScoresForDate(
  dateKey: string,
  sportsInDate: Set<string>
): Promise<OutcomeLookupEntry[]> {
  const entries: OutcomeLookupEntry[] = [];
  const yyyymmdd = dateKey.replace(/-/g, '');
  const paths: Array<{ sport: string; path: string }> = [];

  for (const [sp, list] of Object.entries(ESPN_RESULT_PATHS)) {
    if (sportsInDate.has(sp)) {
      for (const p of list) paths.push({ sport: sp, path: p });
    }
  }

  for (let i = 0; i < paths.length; i += 8) {
    const chunk = paths.slice(i, i + 8);
    await Promise.all(
      chunk.map(async (tgt) => {
        try {
          const res = await fetch(
            `https://site.api.espn.com/apis/site/v2/sports/${tgt.path}/scoreboard?dates=${yyyymmdd}`,
            { signal: AbortSignal.timeout(8000) }
          );
          if (!res.ok) return;
          const json = (await res.json()) as {
            events?: Array<{
              status?: { type?: { state?: string; name?: string; completed?: boolean } };
              competitions?: Array<{
                competitors?: Array<{
                  homeAway?: string;
                  score?: string;
                  winner?: boolean;
                  linescores?: Array<{ value?: number }>;
                  team?: { displayName?: string; shortDisplayName?: string };
                }>;
              }>;
            }>;
          };

          for (const ev of json.events ?? []) {
            const stName = String(ev.status?.type?.name ?? '').toUpperCase();
            const stState = String(ev.status?.type?.state ?? '').toLowerCase();
            const completed = Boolean(ev.status?.type?.completed) || stState === 'post';

            const comps = ev.competitions?.[0]?.competitors ?? [];
            const home = comps.find((c) => c.homeAway === 'home');
            const away = comps.find((c) => c.homeAway === 'away');
            const hName = home?.team?.displayName || home?.team?.shortDisplayName;
            const aName = away?.team?.displayName || away?.team?.shortDisplayName;
            if (!hName || !aName) continue;

            if (/POSTPONED/.test(stName)) {
              entries.push({
                homeTeam: hName,
                awayTeam: aName,
                sport: tgt.sport,
                outcome: {
                  homeScore: null,
                  awayScore: null,
                  eventState: 'POSTPONED',
                  provider: 'ESPN Official Scoreboard',
                  notes: 'Postponed per ESPN.',
                },
              });
              continue;
            }
            if (/CANCELED|CANCELLED/.test(stName)) {
              entries.push({
                homeTeam: hName,
                awayTeam: aName,
                sport: tgt.sport,
                outcome: {
                  homeScore: null,
                  awayScore: null,
                  eventState: 'CANCELLED',
                  provider: 'ESPN Official Scoreboard',
                  notes: 'Cancelled per ESPN.',
                },
              });
              continue;
            }
            if (!completed) continue;

            const hScore = Number(home?.score);
            const aScore = Number(away?.score);
            if (!Number.isFinite(hScore) || !Number.isFinite(aScore)) continue;

            const hLines = home?.linescores ?? [];
            const aLines = away?.linescores ?? [];
            const periodScores: Array<{ home: number; away: number }> = [];
            for (let idx = 0; idx < Math.min(hLines.length, aLines.length); idx++) {
              const hv = hLines[idx]?.value;
              const av = aLines[idx]?.value;
              if (typeof hv === 'number' && typeof av === 'number') {
                periodScores.push({ home: hv, away: av });
              }
            }

            entries.push({
              homeTeam: hName,
              awayTeam: aName,
              sport: tgt.sport,
              outcome: {
                homeScore: hScore,
                awayScore: aScore,
                periodScores: periodScores.length > 0 ? periodScores : undefined,
                eventState: 'FINISHED',
                provider: 'ESPN Official Scoreboard',
                notes: `Verified ${hScore}-${aScore} via ESPN scoreboard.`,
              },
            });
          }
        } catch {
          // ignore transient ESPN timeout
        }
      })
    );
  }

  return entries;
}

async function fetchFootballDataScores(dateKey: string): Promise<{
  byKey: Map<string, VerifiedOutcome>;
  entries: OutcomeLookupEntry[];
}> {
  const byKey = new Map<string, VerifiedOutcome>();
  const entries: OutcomeLookupEntry[] = [];
  const apiKey = process.env.FOOTBALL_DATA_API_KEY?.trim();
  if (!apiKey) return { byKey, entries };

  try {
    const res = await fetch(`https://api.football-data.org/v4/matches?dateFrom=${dateKey}&dateTo=${dateKey}`, {
      headers: { 'X-Auth-Token': apiKey },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { byKey, entries };
    const data = (await res.json()) as {
      matches?: Array<{
        status: string;
        homeTeam?: { name?: string };
        awayTeam?: { name?: string };
        score?: {
          fullTime?: { home?: number | null; away?: number | null };
          halfTime?: { home?: number | null; away?: number | null };
        };
      }>;
    };
    for (const m of data.matches ?? []) {
      const h = m.homeTeam?.name;
      const a = m.awayTeam?.name;
      if (!h || !a) continue;
      const key = `${normalizeTeamName(h)}::${normalizeTeamName(a)}`;
      let outcome: VerifiedOutcome | null = null;
      if (m.status === 'FINISHED' && m.score?.fullTime?.home != null && m.score?.fullTime?.away != null) {
        const ftH = m.score.fullTime.home;
        const ftA = m.score.fullTime.away;
        const htH = m.score.halfTime?.home;
        const htA = m.score.halfTime?.away;
        const periodScores =
          htH != null && htA != null
            ? [
                { home: htH, away: htA },
                { home: Math.max(0, ftH - htH), away: Math.max(0, ftA - htA) },
              ]
            : undefined;
        outcome = {
          homeScore: ftH,
          awayScore: ftA,
          periodScores,
          eventState: 'FINISHED',
          provider: 'football-data.org',
          notes: 'Official full-time score verified via football-data.org API.',
        };
      } else if (m.status === 'POSTPONED') {
        outcome = {
          homeScore: null,
          awayScore: null,
          eventState: 'POSTPONED',
          provider: 'football-data.org',
          notes: 'Postponed per football-data.org.',
        };
      } else if (m.status === 'CANCELLED') {
        outcome = {
          homeScore: null,
          awayScore: null,
          eventState: 'CANCELLED',
          provider: 'football-data.org',
          notes: 'Cancelled per football-data.org.',
        };
      }
      if (outcome) {
        byKey.set(key, outcome);
        entries.push({ homeTeam: h, awayTeam: a, sport: 'football', outcome });
      }
    }
  } catch {
    // ignore
  }
  return { byKey, entries };
}

async function fetchApiSportsScoresForDate(
  dateKey: string,
  sportsInDate: Set<string>
): Promise<{
  byKey: Map<string, VerifiedOutcome>;
  entries: OutcomeLookupEntry[];
}> {
  const byKey = new Map<string, VerifiedOutcome>();
  const entries: OutcomeLookupEntry[] = [];
  const apiKey = process.env.API_SPORTS_KEY?.trim();
  if (!apiKey) return { byKey, entries };

  const jobs: Array<Promise<void>> = [];

  if (sportsInDate.has('football')) {
    jobs.push(
      (async () => {
        try {
          const res = await fetch(`https://v3.football.api-sports.io/fixtures?date=${dateKey}`, {
            headers: { 'x-apisports-key': apiKey },
            signal: AbortSignal.timeout(8000),
          });
          if (!res.ok) return;
          const json = (await res.json()) as {
            response?: Array<{
              fixture?: { status?: { short?: string } };
              teams?: { home?: { name?: string }; away?: { name?: string } };
              goals?: { home?: number | null; away?: number | null };
              score?: { halftime?: { home?: number | null; away?: number | null } };
            }>;
          };
          for (const item of json.response ?? []) {
            const h = item.teams?.home?.name;
            const a = item.teams?.away?.name;
            const st = item.fixture?.status?.short ?? '';
            if (!h || !a) continue;
            const key = `football::${normalizeTeamName(h)}::${normalizeTeamName(a)}`;
            let outcome: VerifiedOutcome | null = null;
            if ((st === 'FT' || st === 'AET' || st === 'PEN') && item.goals?.home != null && item.goals?.away != null) {
              const ftH = item.goals.home;
              const ftA = item.goals.away;
              const htH = item.score?.halftime?.home;
              const htA = item.score?.halftime?.away;
              const periodScores =
                htH != null && htA != null
                  ? [
                      { home: htH, away: htA },
                      { home: Math.max(0, ftH - htH), away: Math.max(0, ftA - htA) },
                    ]
                  : undefined;
              outcome = {
                homeScore: ftH,
                awayScore: ftA,
                periodScores,
                eventState: 'FINISHED',
                provider: 'API-Sports Football',
                notes: `Verified ${st} score via API-Sports.`,
              };
            } else if (st === 'PST') {
              outcome = { homeScore: null, awayScore: null, eventState: 'POSTPONED', provider: 'API-Sports Football', notes: 'Postponed per API-Sports.' };
            } else if (st === 'ABD') {
              outcome = { homeScore: null, awayScore: null, eventState: 'ABANDONED', provider: 'API-Sports Football', notes: 'Abandoned per API-Sports.' };
            } else if (st === 'CANC') {
              outcome = { homeScore: null, awayScore: null, eventState: 'CANCELLED', provider: 'API-Sports Football', notes: 'Cancelled per API-Sports.' };
            }
            if (outcome) {
              byKey.set(key, outcome);
              entries.push({ homeTeam: h, awayTeam: a, sport: 'football', outcome });
            }
          }
        } catch {
          // ignore
        }
      })()
    );
  }

  if (sportsInDate.has('basketball')) {
    jobs.push(
      (async () => {
        try {
          const res = await fetch(`https://v1.basketball.api-sports.io/games?date=${dateKey}`, {
            headers: { 'x-apisports-key': apiKey },
            signal: AbortSignal.timeout(8000),
          });
          if (!res.ok) return;
          const json = (await res.json()) as {
            response?: Array<{
              status?: { short?: string };
              teams?: { home?: { name?: string }; away?: { name?: string } };
              scores?: { home?: { total?: number | null }; away?: { total?: number | null } };
            }>;
          };
          for (const item of json.response ?? []) {
            const h = item.teams?.home?.name;
            const a = item.teams?.away?.name;
            const st = item.status?.short ?? '';
            if (!h || !a) continue;
            const key = `basketball::${normalizeTeamName(h)}::${normalizeTeamName(a)}`;
            let outcome: VerifiedOutcome | null = null;
            if ((st === 'FT' || st === 'AOT') && item.scores?.home?.total != null && item.scores?.away?.total != null) {
              outcome = {
                homeScore: item.scores.home.total,
                awayScore: item.scores.away.total,
                eventState: 'FINISHED',
                provider: 'API-Sports Basketball',
                notes: `Verified ${st} basketball score via API-Sports.`,
              };
            } else if (st === 'POST') {
              outcome = { homeScore: null, awayScore: null, eventState: 'POSTPONED', provider: 'API-Sports Basketball', notes: 'Postponed per API-Sports.' };
            } else if (st === 'CANC') {
              outcome = { homeScore: null, awayScore: null, eventState: 'CANCELLED', provider: 'API-Sports Basketball', notes: 'Cancelled per API-Sports.' };
            }
            if (outcome) {
              byKey.set(key, outcome);
              entries.push({ homeTeam: h, awayTeam: a, sport: 'basketball', outcome });
            }
          }
        } catch {
          // ignore
        }
      })()
    );
  }

  if (sportsInDate.has('ice hockey')) {
    jobs.push(
      (async () => {
        try {
          const res = await fetch(`https://v1.hockey.api-sports.io/games?date=${dateKey}`, {
            headers: { 'x-apisports-key': apiKey },
            signal: AbortSignal.timeout(8000),
          });
          if (!res.ok) return;
          const json = (await res.json()) as {
            response?: Array<{
              status?: { short?: string };
              teams?: { home?: { name?: string }; away?: { name?: string } };
              scores?: { home?: number | null; away?: number | null };
            }>;
          };
          for (const item of json.response ?? []) {
            const h = item.teams?.home?.name;
            const a = item.teams?.away?.name;
            const st = item.status?.short ?? '';
            if (!h || !a) continue;
            const key = `ice hockey::${normalizeTeamName(h)}::${normalizeTeamName(a)}`;
            let outcome: VerifiedOutcome | null = null;
            if ((st === 'FT' || st === 'AP' || st === 'AOT') && item.scores?.home != null && item.scores?.away != null) {
              outcome = {
                homeScore: item.scores.home,
                awayScore: item.scores.away,
                eventState: 'FINISHED',
                provider: 'API-Sports Hockey',
                notes: `Verified ${st} hockey score via API-Sports.`,
              };
            } else if (st === 'POST') {
              outcome = { homeScore: null, awayScore: null, eventState: 'POSTPONED', provider: 'API-Sports Hockey', notes: 'Postponed per API-Sports.' };
            }
            if (outcome) {
              byKey.set(key, outcome);
              entries.push({ homeTeam: h, awayTeam: a, sport: 'ice hockey', outcome });
            }
          }
        } catch {
          // ignore
        }
      })()
    );
  }

  if (sportsInDate.has('handball')) {
    jobs.push(
      (async () => {
        try {
          const res = await fetch(`https://v1.handball.api-sports.io/games?date=${dateKey}`, {
            headers: { 'x-apisports-key': apiKey },
            signal: AbortSignal.timeout(8000),
          });
          if (!res.ok) return;
          const json = (await res.json()) as {
            response?: Array<{
              status?: { short?: string };
              teams?: { home?: { name?: string }; away?: { name?: string } };
              scores?: { home?: number | null; away?: number | null };
            }>;
          };
          for (const item of json.response ?? []) {
            const h = item.teams?.home?.name;
            const a = item.teams?.away?.name;
            const st = item.status?.short ?? '';
            if (!h || !a) continue;
            const key = `handball::${normalizeTeamName(h)}::${normalizeTeamName(a)}`;
            if ((st === 'FT' || st === 'AET') && item.scores?.home != null && item.scores?.away != null) {
              const outcome: VerifiedOutcome = {
                homeScore: item.scores.home,
                awayScore: item.scores.away,
                eventState: 'FINISHED',
                provider: 'API-Sports Handball',
                notes: `Verified ${st} handball score via API-Sports.`,
              };
              byKey.set(key, outcome);
              entries.push({ homeTeam: h, awayTeam: a, sport: 'handball', outcome });
            }
          }
        } catch {
          // ignore
        }
      })()
    );
  }

  await Promise.all(jobs);
  return { byKey, entries };
}

async function verifyViaGeminiSearch(
  ai: GoogleGenAI,
  pred: AnalyzedPrediction
): Promise<VerifiedOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Find the official final score for this ${pred.sport} event scheduled on ${pred.dateKey}:
Fixture: ${pred.homeTeam} vs ${pred.awayTeam}
Competition: ${pred.competition}

Strict instructions:
- Only report a final score if the match has officially finished and you find a verified final score from search results.
- If the match was postponed, abandoned, cancelled, or player retired (tennis), state that status explicitly.
- If the match is still in progress or the final score cannot be verified with certainty, respond with STATUS: UNCONFIRMED.
- Format your last line strictly as one of:
  RESULT: <homeScore>-<awayScore> | STATE: FINISHED
  RESULT: NONE | STATE: POSTPONED
  RESULT: NONE | STATE: ABANDONED
  RESULT: NONE | STATE: CANCELLED
  RESULT: NONE | STATE: RETIRED
  RESULT: NONE | STATE: UNCONFIRMED`,
        config: {
          tools: [{ googleSearch: {} }],
        },
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Gemini search grounding timeout (12s)')), 12_000);
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });

    const text = response.text ?? '';
    const stateMatch = text.match(/STATE:\s*(FINISHED|POSTPONED|ABANDONED|CANCELLED|RETIRED|UNCONFIRMED)/i);
    const scoreMatch = text.match(/RESULT:\s*(\d{1,3})\s*-\s*(\d{1,3})/i);
    const state = (stateMatch?.[1]?.toUpperCase() ?? 'UNCONFIRMED') as VerifiedOutcome['eventState'];

    if (state === 'FINISHED' && scoreMatch) {
      return {
        homeScore: Number(scoreMatch[1]),
        awayScore: Number(scoreMatch[2]),
        eventState: 'FINISHED',
        provider: 'Gemini Google Search Grounding',
        notes: `Verified via search grounding: ${scoreMatch[1]}-${scoreMatch[2]}.`,
      };
    }

    return {
      homeScore: null,
      awayScore: null,
      eventState: state,
      provider: 'Gemini Google Search Grounding',
      notes: state === 'UNCONFIRMED' ? 'Verified final score not yet available.' : `Event marked ${state} via search.`,
    };
  } catch (err) {
    return {
      homeScore: null,
      awayScore: null,
      eventState: 'UNCONFIRMED',
      provider: 'Gemini Google Search Grounding',
      notes: err instanceof Error ? err.message : 'Verification error',
    };
  }
}

export function resolvePredictionAgainstOutcome(params: {
  pred: Pick<AnalyzedPrediction, 'sport' | 'market' | 'ourSelection' | 'homeTeam' | 'awayTeam'>;
  outcome: VerifiedOutcome;
  sbTarget?: SportyBetVerifiedTarget;
}): {
  status: PredictionStatus;
  actualScore: string | null;
  notes: string;
} {
  const { pred, outcome, sbTarget } = params;

  let evalHome = outcome.homeScore;
  let evalAway = outcome.awayScore;

  // Ice Hockey regulation markets (Match Result 1X2 / Double Chance) exclude OT/SO when 4+ period scores exist
  const mktLow = pred.market.toLowerCase();
  const selLow = pred.ourSelection.toLowerCase();
  const isIceHockeyRegulation =
    pred.sport.toLowerCase() === 'ice hockey' &&
    !mktLow.includes('overtime') &&
    !selLow.includes('ot') &&
    (mktLow.includes('1x2') || mktLow.includes('double chance')) &&
    outcome.periodScores &&
    outcome.periodScores.length >= 4;

  if (isIceHockeyRegulation && outcome.periodScores) {
    evalHome = outcome.periodScores.slice(0, 3).reduce((s, p) => s + p.home, 0);
    evalAway = outcome.periodScores.slice(0, 3).reduce((s, p) => s + p.away, 0);
  }

  const scoreStr =
    evalHome !== null && evalAway !== null ? `${evalHome}-${evalAway}` : null;

  // Prefer SportyBet's official per-market settlement (`isWinning` / `refundFactor`) when the exact verified SportyBet target settled
  if (outcome.directMarketOutcomes && sbTarget?.marketId && sbTarget?.outcomeId) {
    const directKey = `${sbTarget.marketId}|${sbTarget.specifier ?? ''}|${sbTarget.outcomeId}`;
    const directStatus = outcome.directMarketOutcomes.get(directKey);
    if (directStatus) {
      return {
        status: directStatus,
        actualScore: scoreStr,
        notes: `${outcome.notes} · Direct market settlement verified as ${directStatus}. (${outcome.provider})`,
      };
    }
  }

  const settledResult = settlePredictionMarket({
    market: pred.market,
    selection: pred.ourSelection,
    homeTeam: pred.homeTeam,
    awayTeam: pred.awayTeam,
    homeScore: evalHome,
    awayScore: evalAway,
    periodScores: outcome.periodScores,
    eventState: outcome.eventState,
    sport: pred.sport,
  });

  return {
    status: settledResult.status,
    actualScore: scoreStr,
    notes: `${settledResult.notes} (${outcome.provider})`,
  };
}

export async function runResultsVerification(targetDateKey?: string): Promise<{
  checked: number;
  settled: number;
  unconfirmed: number;
  stillPending: number;
}> {
  const pending = getPendingPredictionsForSettlement(targetDateKey);
  if (pending.length === 0) {
    return { checked: 0, settled: 0, unconfirmed: 0, stillPending: 0 };
  }

  const nowDateKey = getLagosDateKey();
  const nowMinutesLagos = getLagosTimeMinutes();

  const eligible: AnalyzedPrediction[] = [];
  let stillPending = 0;

  for (const p of pending) {
    if (p.dateKey < nowDateKey) {
      eligible.push(p);
      continue;
    }
    if (p.dateKey === nowDateKey) {
      const startMin = parseTimeToMinutes(p.startTime);
      if (startMin !== null && nowMinutesLagos >= startMin + 120) {
        eligible.push(p);
      } else {
        stillPending++;
      }
      continue;
    }
    stillPending++;
  }

  if (eligible.length === 0) {
    return { checked: 0, settled: 0, unconfirmed: 0, stillPending };
  }

  const uniqueDates = Array.from(new Set(eligible.map((e) => e.dateKey)));

  const [bet360Data, sbData] = await Promise.all([
    fetchBet360YesterdayScores(),
    fetchSportyBetVerifiedOutcomes(eligible, uniqueDates),
  ]);

  const fdScoresByDate = new Map<string, { byKey: Map<string, VerifiedOutcome>; entries: OutcomeLookupEntry[] }>();
  const apiSportsByDate = new Map<string, { byKey: Map<string, VerifiedOutcome>; entries: OutcomeLookupEntry[] }>();
  const espnByDate = new Map<string, OutcomeLookupEntry[]>();

  await Promise.all(
    uniqueDates.map(async (dk) => {
      const sportsForDate = new Set(
        eligible.filter((e) => e.dateKey === dk).map((e) => e.sport.toLowerCase())
      );
      const [fdRes, asRes, espnRes] = await Promise.all([
        sportsForDate.has('football')
          ? fetchFootballDataScores(dk)
          : Promise.resolve({ byKey: new Map(), entries: [] }),
        fetchApiSportsScoresForDate(dk, sportsForDate),
        fetchEspnScoresForDate(dk, sportsForDate),
      ]);
      fdScoresByDate.set(dk, fdRes);
      apiSportsByDate.set(dk, asRes);
      espnByDate.set(dk, espnRes);
    })
  );

  const ai = getGeminiClient();
  let settled = 0;
  let unconfirmed = 0;
  let searchQueriesUsed = 0;
  let geminiSearchHalted = false;

  for (const pred of eligible) {
    const teamKey = `${normalizeTeamName(pred.homeTeam)}::${normalizeTeamName(pred.awayTeam)}`;
    const sportLower = pred.sport.toLowerCase();
    const sportTeamKey = `${sportLower}::${teamKey}`;
    let outcome: VerifiedOutcome | null = null;
    let sbTarget: SportyBetVerifiedTarget | undefined;

    // 1. SportyBet verified event/ticket outcomes (covers SportyBet multi-sport tickets & matched fixtures)
    const sbMatch = sbData.byBookingCodeDirect.get(pred.id);
    if (sbMatch) {
      outcome = sbMatch.outcome;
      sbTarget = sbMatch.target;
    }

    // 2. Football-Data.org official results
    if (!outcome || (outcome.eventState === 'UNCONFIRMED' && !outcome.directMarketOutcomes)) {
      const fdPack = fdScoresByDate.get(pred.dateKey);
      const fd =
        fdPack?.byKey.get(teamKey) ??
        (fdPack ? findFuzzyOutcome(fdPack.entries, pred.homeTeam, pred.awayTeam, sportLower) : null);
      if (fd) outcome = fd;
    }

    // 3. API-Sports multi-sport results
    if (!outcome || (outcome.eventState === 'UNCONFIRMED' && !outcome.directMarketOutcomes)) {
      const asPack = apiSportsByDate.get(pred.dateKey);
      const asOut =
        asPack?.byKey.get(sportTeamKey) ??
        (asPack ? findFuzzyOutcome(asPack.entries, pred.homeTeam, pred.awayTeam, sportLower) : null);
      if (asOut) outcome = asOut;
    }

    // 4. ESPN public multi-sport scoreboards
    if (!outcome || (outcome.eventState === 'UNCONFIRMED' && !outcome.directMarketOutcomes)) {
      const espnEntries = espnByDate.get(pred.dateKey) ?? [];
      const espnOut = findFuzzyOutcome(espnEntries, pred.homeTeam, pred.awayTeam, sportLower);
      if (espnOut) outcome = espnOut;
    }

    // 5. Bet360 yesterday scoreboard (strictly yesterday panel, time-stripped)
    if (!outcome || (outcome.eventState === 'UNCONFIRMED' && !outcome.directMarketOutcomes)) {
      const b360 =
        bet360Data.byKey.get(teamKey) ??
        findFuzzyOutcome(bet360Data.entries, pred.homeTeam, pred.awayTeam);
      if (b360) outcome = b360;
    }

    // 6. Gemini Google Search Grounding (bounded, fails fast on quota exhaustion)
    if (
      (!outcome || (outcome.eventState === 'UNCONFIRMED' && !outcome.directMarketOutcomes)) &&
      ai &&
      !geminiSearchHalted &&
      searchQueriesUsed < 8
    ) {
      searchQueriesUsed++;
      const gOut = await verifyViaGeminiSearch(ai, pred);
      if (/429|403|401|RESOURCE_EXHAUSTED|PERMISSION_DENIED|UNAUTHENTICATED|timeout/i.test(gOut.notes)) {
        geminiSearchHalted = true;
      } else if (gOut.eventState !== 'UNCONFIRMED') {
        outcome = gOut;
      }
    }

    if (!outcome) {
      unconfirmed++;
      settlePredictionRecord({
        id: pred.id,
        status: 'RESULT UNCONFIRMED',
        actualScore: null,
        settlementNotes: 'No verified external score provider response available yet.',
        provider: 'Automated Checker',
        dateKey: pred.dateKey,
        fixture: pred.fixture,
      });
      continue;
    }

    const resolved = resolvePredictionAgainstOutcome({ pred, outcome, sbTarget });

    if (resolved.status === 'RESULT UNCONFIRMED') {
      unconfirmed++;
    } else {
      settled++;
    }

    settlePredictionRecord({
      id: pred.id,
      status: resolved.status,
      actualScore: resolved.actualScore,
      settlementNotes: resolved.notes,
      provider: outcome.provider,
      dateKey: pred.dateKey,
      fixture: pred.fixture,
    });
  }

  if (settled > 0) {
    maybeRecordCalibrationSnapshot();
  }

  // Zero-cost benchmark settlement of REJECTED source tips against already-fetched bulk feeds
  try {
    const rejectedPending = getPendingRejectedBenchmarkPredictions(targetDateKey);
    const rejLookup = getSportyBetVerifiedEventLookup(uniqueDates);
    for (const rp of rejectedPending) {
      if (rp.dateKey > nowDateKey) continue;
      if (rp.dateKey === nowDateKey) {
        const startMin = parseTimeToMinutes(rp.startTime);
        if (startMin === null || nowMinutesLagos < startMin + 120) continue;
      }
      const teamKey = `${normalizeTeamName(rp.homeTeam)}::${normalizeTeamName(rp.awayTeam)}`;
      const sportLower = rp.sport.toLowerCase();
      const sportTeamKey = `${sportLower}::${teamKey}`;
      const fdPack = fdScoresByDate.get(rp.dateKey);
      const asPack = apiSportsByDate.get(rp.dateKey);
      const espnEntries = espnByDate.get(rp.dateKey) ?? [];
      const sbTarget =
        rejLookup.byPredictionId.get(rp.id) ??
        rejLookup.byFixture.get(`${rp.dateKey}::${rp.fixture}`);

      const outcome: VerifiedOutcome | null =
        (sbTarget?.eventId ? sbData.byEventId.get(sbTarget.eventId) : undefined) ??
        fdPack?.byKey.get(teamKey) ??
        (fdPack ? findFuzzyOutcome(fdPack.entries, rp.homeTeam, rp.awayTeam, sportLower) : null) ??
        asPack?.byKey.get(sportTeamKey) ??
        (asPack ? findFuzzyOutcome(asPack.entries, rp.homeTeam, rp.awayTeam, sportLower) : null) ??
        findFuzzyOutcome(espnEntries, rp.homeTeam, rp.awayTeam, sportLower) ??
        bet360Data.byKey.get(teamKey) ??
        null;

      if (!outcome) continue;
      const resolved = resolvePredictionAgainstOutcome({ pred: rp, outcome, sbTarget });
      if (resolved.status === 'RESULT UNCONFIRMED') continue;
      settlePredictionRecord({
        id: rp.id,
        status: resolved.status,
        actualScore: resolved.actualScore,
        settlementNotes: `Source benchmark: ${resolved.notes}`,
        provider: outcome.provider,
        dateKey: rp.dateKey,
        fixture: rp.fixture,
      });
    }
  } catch {
    // non-fatal benchmark update
  }

  return {
    checked: eligible.length,
    settled,
    unconfirmed,
    stillPending,
  };
}
