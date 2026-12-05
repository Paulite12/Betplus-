import * as cheerio from 'cheerio';
import { GoogleGenAI } from '@google/genai';
import type { AnalyzedPrediction, PredictionStatus } from '../../src/types/prediction';
import { fetchWithRetry } from '../collectors/httpClient';
import {
  getPendingPredictionsForSettlement,
  getPendingRejectedBenchmarkPredictions,
  maybeRecordCalibrationSnapshot,
  settlePredictionRecord,
} from '../db';
import {
  getLagosDateKey,
  getLagosTimeMinutes,
  normalizeTeamName,
  parseTimeToMinutes,
  settlePredictionMarket,
} from '../logic/marketMath';

interface VerifiedOutcome {
  homeScore: number | null;
  awayScore: number | null;
  eventState: 'FINISHED' | 'POSTPONED' | 'ABANDONED' | 'CANCELLED' | 'RETIRED' | 'UNCONFIRMED';
  provider: string;
  notes: string;
}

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

async function fetchBet360YesterdayScores(): Promise<Map<string, { homeScore: number; awayScore: number; raw: string }>> {
  const map = new Map<string, { homeScore: number; awayScore: number; raw: string }>();
  try {
    const res = await fetchWithRetry('https://bet360prediction.com/', { timeoutMs: 9000, retries: 1 });
    if ('error' in res || res.status >= 400) return map;
    const $ = cheerio.load(res.html);
    $('.fp-tab-panel[data-tab="yesterday"] .fp-card.fp-rw2, .fp-tab-panel[data-tab="today"] .fp-card.fp-rw2').each(
      (_, el) => {
        const card = $(el);
        const teams = card
          .find('.rw2-team-name')
          .map((__, t) => $(t).text().trim())
          .get();
        const text = card.text().replace(/\s+/g, ' ');
        const scoreMatch = text.match(/(\d{1,3})\s*[-:]\s*(\d{1,3})/);
        if (teams.length >= 2 && scoreMatch) {
          const key = `${normalizeTeamName(teams[0])}::${normalizeTeamName(teams[1])}`;
          map.set(key, {
            homeScore: Number(scoreMatch[1]),
            awayScore: Number(scoreMatch[2]),
            raw: `${scoreMatch[1]}-${scoreMatch[2]}`,
          });
        }
      }
    );
  } catch {
    // ignore transient fetch errors
  }
  return map;
}

async function fetchFootballDataScores(dateKey: string): Promise<Map<string, VerifiedOutcome>> {
  const map = new Map<string, VerifiedOutcome>();
  const apiKey = process.env.FOOTBALL_DATA_API_KEY?.trim();
  if (!apiKey) return map;

  try {
    const res = await fetch(`https://api.football-data.org/v4/matches?dateFrom=${dateKey}&dateTo=${dateKey}`, {
      headers: { 'X-Auth-Token': apiKey },
    });
    if (!res.ok) return map;
    const data = (await res.json()) as {
      matches?: Array<{
        status: string;
        homeTeam?: { name?: string };
        awayTeam?: { name?: string };
        score?: { fullTime?: { home?: number | null; away?: number | null } };
      }>;
    };
    for (const m of data.matches ?? []) {
      const h = m.homeTeam?.name;
      const a = m.awayTeam?.name;
      if (!h || !a) continue;
      const key = `${normalizeTeamName(h)}::${normalizeTeamName(a)}`;
      if (m.status === 'FINISHED' && m.score?.fullTime?.home != null && m.score?.fullTime?.away != null) {
        map.set(key, {
          homeScore: m.score.fullTime.home,
          awayScore: m.score.fullTime.away,
          eventState: 'FINISHED',
          provider: 'football-data.org',
          notes: 'Official full-time score verified via football-data.org API.',
        });
      } else if (m.status === 'POSTPONED') {
        map.set(key, {
          homeScore: null,
          awayScore: null,
          eventState: 'POSTPONED',
          provider: 'football-data.org',
          notes: 'Postponed per football-data.org.',
        });
      } else if (m.status === 'CANCELLED') {
        map.set(key, {
          homeScore: null,
          awayScore: null,
          eventState: 'CANCELLED',
          provider: 'football-data.org',
          notes: 'Cancelled per football-data.org.',
        });
      }
    }
  } catch {
    // ignore
  }
  return map;
}

async function fetchApiSportsScoresForDate(
  dateKey: string,
  sportsInDate: Set<string>
): Promise<Map<string, VerifiedOutcome>> {
  const map = new Map<string, VerifiedOutcome>();
  const apiKey = process.env.API_SPORTS_KEY?.trim();
  if (!apiKey) return map;

  const jobs: Array<Promise<void>> = [];

  if (sportsInDate.has('football')) {
    jobs.push(
      (async () => {
        try {
          const res = await fetch(`https://v3.football.api-sports.io/fixtures?date=${dateKey}`, {
            headers: { 'x-apisports-key': apiKey },
          });
          if (!res.ok) return;
          const json = (await res.json()) as {
            response?: Array<{
              fixture?: { status?: { short?: string } };
              teams?: { home?: { name?: string }; away?: { name?: string } };
              goals?: { home?: number | null; away?: number | null };
            }>;
          };
          for (const item of json.response ?? []) {
            const h = item.teams?.home?.name;
            const a = item.teams?.away?.name;
            const st = item.fixture?.status?.short ?? '';
            if (!h || !a) continue;
            const key = `football::${normalizeTeamName(h)}::${normalizeTeamName(a)}`;
            if ((st === 'FT' || st === 'AET' || st === 'PEN') && item.goals?.home != null && item.goals?.away != null) {
              map.set(key, {
                homeScore: item.goals.home,
                awayScore: item.goals.away,
                eventState: 'FINISHED',
                provider: 'API-Sports Football',
                notes: `Verified ${st} score via API-Sports.`,
              });
            } else if (st === 'PST') {
              map.set(key, { homeScore: null, awayScore: null, eventState: 'POSTPONED', provider: 'API-Sports Football', notes: 'Postponed per API-Sports.' });
            } else if (st === 'ABD') {
              map.set(key, { homeScore: null, awayScore: null, eventState: 'ABANDONED', provider: 'API-Sports Football', notes: 'Abandoned per API-Sports.' });
            } else if (st === 'CANC') {
              map.set(key, { homeScore: null, awayScore: null, eventState: 'CANCELLED', provider: 'API-Sports Football', notes: 'Cancelled per API-Sports.' });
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
            if ((st === 'FT' || st === 'AOT') && item.scores?.home?.total != null && item.scores?.away?.total != null) {
              map.set(key, {
                homeScore: item.scores.home.total,
                awayScore: item.scores.away.total,
                eventState: 'FINISHED',
                provider: 'API-Sports Basketball',
                notes: `Verified ${st} basketball score via API-Sports.`,
              });
            } else if (st === 'POST') {
              map.set(key, { homeScore: null, awayScore: null, eventState: 'POSTPONED', provider: 'API-Sports Basketball', notes: 'Postponed per API-Sports.' });
            } else if (st === 'CANC') {
              map.set(key, { homeScore: null, awayScore: null, eventState: 'CANCELLED', provider: 'API-Sports Basketball', notes: 'Cancelled per API-Sports.' });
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
            if ((st === 'FT' || st === 'AP' || st === 'AOT') && item.scores?.home != null && item.scores?.away != null) {
              map.set(key, {
                homeScore: item.scores.home,
                awayScore: item.scores.away,
                eventState: 'FINISHED',
                provider: 'API-Sports Hockey',
                notes: `Verified ${st} hockey score via API-Sports.`,
              });
            } else if (st === 'POST') {
              map.set(key, { homeScore: null, awayScore: null, eventState: 'POSTPONED', provider: 'API-Sports Hockey', notes: 'Postponed per API-Sports.' });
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
              map.set(key, {
                homeScore: item.scores.home,
                awayScore: item.scores.away,
                eventState: 'FINISHED',
                provider: 'API-Sports Handball',
                notes: `Verified ${st} handball score via API-Sports.`,
              });
            }
          }
        } catch {
          // ignore
        }
      })()
    );
  }

  await Promise.all(jobs);
  return map;
}

async function verifyViaGeminiSearch(
  ai: GoogleGenAI,
  pred: AnalyzedPrediction
): Promise<VerifiedOutcome> {
  try {
    const response = await ai.models.generateContent({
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

  // Group eligible pending events by dateKey so multi-day pending predictions are all verified
  const uniqueDates = Array.from(new Set(eligible.map((e) => e.dateKey)));
  const bet360Scores = await fetchBet360YesterdayScores();
  const fdScoresByDate = new Map<string, Map<string, VerifiedOutcome>>();
  const apiSportsByDate = new Map<string, Map<string, VerifiedOutcome>>();

  await Promise.all(
    uniqueDates.map(async (dk) => {
      const sportsForDate = new Set(
        eligible.filter((e) => e.dateKey === dk).map((e) => e.sport.toLowerCase())
      );
      const [fdMap, asMap] = await Promise.all([
        sportsForDate.has('football') ? fetchFootballDataScores(dk) : Promise.resolve(new Map()),
        fetchApiSportsScoresForDate(dk, sportsForDate),
      ]);
      fdScoresByDate.set(dk, fdMap);
      apiSportsByDate.set(dk, asMap);
    })
  );

  const ai = getGeminiClient();
  let settled = 0;
  let unconfirmed = 0;
  let searchQueriesUsed = 0;
  let geminiSearchHalted = false;

  for (const pred of eligible) {
    const teamKey = `${normalizeTeamName(pred.homeTeam)}::${normalizeTeamName(pred.awayTeam)}`;
    const sportTeamKey = `${pred.sport.toLowerCase()}::${teamKey}`;
    let outcome: VerifiedOutcome | null = null;

    const fd = fdScoresByDate.get(pred.dateKey)?.get(teamKey);
    const asOut = apiSportsByDate.get(pred.dateKey)?.get(sportTeamKey);

    if (fd) {
      outcome = fd;
    } else if (asOut) {
      outcome = asOut;
    } else {
      const b360 = bet360Scores.get(teamKey);
      if (b360) {
        outcome = {
          homeScore: b360.homeScore,
          awayScore: b360.awayScore,
          eventState: 'FINISHED',
          provider: 'Bet360 Verified Score Feed',
          notes: `Official score ${b360.raw} published by source tracker.`,
        };
      } else if (ai && !geminiSearchHalted && searchQueriesUsed < 12) {
        searchQueriesUsed++;
        outcome = await verifyViaGeminiSearch(ai, pred);
        if (/429|403|401|RESOURCE_EXHAUSTED|PERMISSION_DENIED|UNAUTHENTICATED/i.test(outcome.notes)) {
          geminiSearchHalted = true;
          outcome.notes = 'Gemini search grounding unavailable (quota/permission limit); result marked unconfirmed.';
        }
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

    const settledResult = settlePredictionMarket({
      market: pred.market,
      selection: pred.ourSelection,
      homeTeam: pred.homeTeam,
      awayTeam: pred.awayTeam,
      homeScore: outcome.homeScore,
      awayScore: outcome.awayScore,
      eventState: outcome.eventState,
      sport: pred.sport,
    });

    const scoreStr =
      outcome.homeScore !== null && outcome.awayScore !== null
        ? `${outcome.homeScore}-${outcome.awayScore}`
        : null;

    const finalStatus: PredictionStatus = settledResult.status;
    if (finalStatus === 'RESULT UNCONFIRMED') {
      unconfirmed++;
    } else {
      settled++;
    }

    settlePredictionRecord({
      id: pred.id,
      status: finalStatus,
      actualScore: scoreStr,
      settlementNotes: `${settledResult.notes} (${outcome.provider})`,
      provider: outcome.provider,
      dateKey: pred.dateKey,
      fixture: pred.fixture,
    });
  }

  if (settled > 0) {
    maybeRecordCalibrationSnapshot();
  }

  // Zero-cost benchmark settlement of REJECTED source tips against already-fetched bulk feeds
  // so PerformanceView "BetPulse Selected vs. Origin Websites" has real rejected-pick Win%/ROI
  try {
    const rejectedPending = getPendingRejectedBenchmarkPredictions(targetDateKey);
    for (const rp of rejectedPending) {
      if (rp.dateKey > nowDateKey) continue;
      if (rp.dateKey === nowDateKey) {
        const startMin = parseTimeToMinutes(rp.startTime);
        if (startMin === null || nowMinutesLagos < startMin + 120) continue;
      }
      const teamKey = `${normalizeTeamName(rp.homeTeam)}::${normalizeTeamName(rp.awayTeam)}`;
      const sportTeamKey = `${rp.sport.toLowerCase()}::${teamKey}`;
      let outcome: VerifiedOutcome | null =
        fdScoresByDate.get(rp.dateKey)?.get(teamKey) ??
        apiSportsByDate.get(rp.dateKey)?.get(sportTeamKey) ??
        null;
      if (!outcome) {
        const b360 = bet360Scores.get(teamKey);
        if (b360) {
          outcome = {
            homeScore: b360.homeScore,
            awayScore: b360.awayScore,
            eventState: 'FINISHED',
            provider: 'Bet360 Verified Score Feed',
            notes: `Official score ${b360.raw} published by source tracker.`,
          };
        }
      }
      if (!outcome) continue;
      const settledResult = settlePredictionMarket({
        market: rp.market,
        selection: rp.ourSelection,
        homeTeam: rp.homeTeam,
        awayTeam: rp.awayTeam,
        homeScore: outcome.homeScore,
        awayScore: outcome.awayScore,
        eventState: outcome.eventState,
        sport: rp.sport,
      });
      if (settledResult.status === 'RESULT UNCONFIRMED') continue;
      const scoreStr =
        outcome.homeScore !== null && outcome.awayScore !== null
          ? `${outcome.homeScore}-${outcome.awayScore}`
          : null;
      settlePredictionRecord({
        id: rp.id,
        status: settledResult.status,
        actualScore: scoreStr,
        settlementNotes: `Source benchmark (${settledResult.notes}) (${outcome.provider})`,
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
