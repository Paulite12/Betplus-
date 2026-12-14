import type { AnalyzedPrediction, PredictionStatus } from '../../src/types/prediction';
import { mapApiSportsEventState, parseApiSportsBaseballGames, parseApiSportsRugbyGames, reconcileVerifiedOutcomes, type VerifiedOutcome } from './resultStatus';
import { canonicalTeamKey } from '../logic/teamIdentity';
import {
  getPendingPredictionsForSettlement,
  getPendingRejectedBenchmarkPredictions,
  maybeRecordCalibrationSnapshot,
  settlePredictionRecord,
} from '../db';
import {
  getLagosDateKey,
  getLagosTimeMinutes,
  parseTimeToMinutes,
  settlePredictionMarket,
} from '../logic/marketMath';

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
        score?: { duration?: string; fullTime?: { home?: number | null; away?: number | null }; regularTime?: { home?: number | null; away?: number | null } };
      }>;
    };
    for (const m of data.matches ?? []) {
      const h = m.homeTeam?.name;
      const a = m.awayTeam?.name;
      if (!h || !a) continue;
      const key = `${canonicalTeamKey(h)}::${canonicalTeamKey(a)}`;
      if (m.status === 'FINISHED' && m.score?.fullTime?.home != null && m.score?.fullTime?.away != null) {
        const extraTime = ['EXTRA_TIME', 'PENALTIES'].includes((m.score.duration ?? '').toUpperCase());
        const regular = m.score.regularTime;
        const useRegular = extraTime && regular?.home != null && regular?.away != null;
        map.set(key, {
          homeScore: useRegular ? regular!.home! : m.score.fullTime.home,
          awayScore: useRegular ? regular!.away! : m.score.fullTime.away,
          eventState: 'FINISHED',
          provider: 'football-data.org',
          notes: useRegular ? 'Official regulation-time score verified via football-data.org API.' : 'Official full-time score verified via football-data.org API.',
          scoreUnit: 'goals', scoreScope: extraTime && !useRegular ? 'FINAL_INCL_OVERTIME' : 'REGULATION', wentToOvertime: extraTime,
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
              score?: { fulltime?: { home?: number | null; away?: number | null } };
            }>;
          };
          for (const item of json.response ?? []) {
            const h = item.teams?.home?.name;
            const a = item.teams?.away?.name;
            const st = item.fixture?.status?.short ?? '';
            if (!h || !a) continue;
            const key = `football::${canonicalTeamKey(h)}::${canonicalTeamKey(a)}`;
            if ((st === 'FT' || st === 'AET' || st === 'PEN') && item.score?.fulltime?.home != null && item.score?.fulltime?.away != null) {
              map.set(key, {
                homeScore: item.score.fulltime.home,
                awayScore: item.score.fulltime.away,
                eventState: 'FINISHED',
                provider: 'API-Sports Football',
                notes: `Verified ${st} score via API-Sports.`,
                scoreUnit: 'goals', scoreScope: st === 'FT' ? 'REGULATION' : 'FINAL_INCL_OVERTIME', wentToOvertime: st === 'AET' || st === 'PEN',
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

  if (sportsInDate.has('baseball')) {
    jobs.push(
      (async () => {
        try {
          const res = await fetch(`https://v1.baseball.api-sports.io/games?date=${dateKey}`, {
            headers: { 'x-apisports-key': apiKey },
          });
          if (!res.ok) return;
          const baseballOutcomes = parseApiSportsBaseballGames(await res.json());
          for (const [key, outcome] of baseballOutcomes) {
            map.set(key, outcome);
          }
        } catch {
          // ignore
        }
      })()
    );
  }

  if (sportsInDate.has('rugby')) {
    jobs.push(
      (async () => {
        try {
          const res = await fetch(`https://v1.rugby.api-sports.io/games?date=${dateKey}`, {
            headers: { 'x-apisports-key': apiKey },
          });
          if (!res.ok) return;
          const rugbyOutcomes = parseApiSportsRugbyGames(await res.json());
          for (const [key, outcome] of rugbyOutcomes) {
            map.set(key, outcome);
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
            const key = `basketball::${canonicalTeamKey(h)}::${canonicalTeamKey(a)}`;
            if ((st === 'FT' || st === 'AOT') && item.scores?.home?.total != null && item.scores?.away?.total != null) {
              map.set(key, {
                homeScore: item.scores.home.total,
                awayScore: item.scores.away.total,
                eventState: 'FINISHED',
                provider: 'API-Sports Basketball',
                notes: `Verified ${st} basketball score via API-Sports.`,
                scoreUnit: 'points', scoreScope: 'FINAL_INCL_OVERTIME', wentToOvertime: st === 'AOT',
              });
            } else {
              const eventState = mapApiSportsEventState(st);
              if (eventState) {
                map.set(key, {
                  homeScore: null,
                  awayScore: null,
                  eventState,
                  provider: 'API-Sports Basketball',
                  notes: `${eventState} per API-Sports Basketball (status ${st}).`,
                });
              }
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
            const key = `ice hockey::${canonicalTeamKey(h)}::${canonicalTeamKey(a)}`;
            if ((st === 'FT' || st === 'AP' || st === 'AOT') && item.scores?.home != null && item.scores?.away != null) {
              map.set(key, {
                homeScore: item.scores.home,
                awayScore: item.scores.away,
                eventState: 'FINISHED',
                provider: 'API-Sports Hockey',
                notes: `Verified ${st} hockey score via API-Sports.`,
                scoreUnit: 'goals', scoreScope: st === 'FT' ? 'REGULATION' : 'FINAL_INCL_OVERTIME', wentToOvertime: st === 'AP' || st === 'AOT',
              });
            } else {
              const eventState = mapApiSportsEventState(st);
              if (eventState) {
                map.set(key, {
                  homeScore: null,
                  awayScore: null,
                  eventState,
                  provider: 'API-Sports Hockey',
                  notes: `${eventState} per API-Sports Hockey (status ${st}).`,
                });
              }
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
            const key = `handball::${canonicalTeamKey(h)}::${canonicalTeamKey(a)}`;
            if ((st === 'FT' || st === 'AET') && item.scores?.home != null && item.scores?.away != null) {
              map.set(key, {
                homeScore: item.scores.home,
                awayScore: item.scores.away,
                eventState: 'FINISHED',
                provider: 'API-Sports Handball',
                notes: `Verified ${st} handball score via API-Sports.`,
                scoreUnit: 'goals', scoreScope: st === 'FT' ? 'REGULATION' : 'FINAL_INCL_OVERTIME', wentToOvertime: st === 'AET',
              });
            } else {
              const eventState = mapApiSportsEventState(st);
              if (eventState) {
                map.set(key, {
                  homeScore: null,
                  awayScore: null,
                  eventState,
                  provider: 'API-Sports Handball',
                  notes: `${eventState} per API-Sports Handball (status ${st}).`,
                });
              }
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

export async function runResultsVerification(targetDateKey?: string): Promise<{
  checked: number;
  settled: number;
  unconfirmed: number;
  stillPending: number;
}> {
  const pending = await getPendingPredictionsForSettlement(targetDateKey);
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

  let settled = 0;
  let unconfirmed = 0;

  for (const pred of eligible) {
    const teamKey = `${canonicalTeamKey(pred.homeTeam)}::${canonicalTeamKey(pred.awayTeam)}`;
    const sportTeamKey = `${pred.sport.toLowerCase()}::${teamKey}`;
    let outcome: VerifiedOutcome | null = null;

    const fd = fdScoresByDate.get(pred.dateKey)?.get(teamKey);
    const asOut = apiSportsByDate.get(pred.dateKey)?.get(sportTeamKey);

    outcome = reconcileVerifiedOutcomes(
      [fd, asOut].filter((item): item is VerifiedOutcome => item !== undefined)
    );

    if (!outcome) {
      unconfirmed++;
      await settlePredictionRecord({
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
      scoreUnit: outcome.scoreUnit,
      scoreScope: outcome.scoreScope,
      wentToOvertime: outcome.wentToOvertime,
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

    await settlePredictionRecord({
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
    await maybeRecordCalibrationSnapshot();
  }

  // Zero-cost benchmark settlement of REJECTED source tips against already-fetched bulk feeds
  // so PerformanceView "BetPulse Selected vs. Origin Websites" has real rejected-pick Win%/ROI
  try {
    const rejectedPending = await getPendingRejectedBenchmarkPredictions(targetDateKey);
    for (const rp of rejectedPending) {
      if (rp.dateKey > nowDateKey) continue;
      if (rp.dateKey === nowDateKey) {
        const startMin = parseTimeToMinutes(rp.startTime);
        if (startMin === null || nowMinutesLagos < startMin + 120) continue;
      }
      const teamKey = `${canonicalTeamKey(rp.homeTeam)}::${canonicalTeamKey(rp.awayTeam)}`;
      const sportTeamKey = `${rp.sport.toLowerCase()}::${teamKey}`;
      const fdOutcome = fdScoresByDate.get(rp.dateKey)?.get(teamKey);
      const apiOutcome = apiSportsByDate.get(rp.dateKey)?.get(sportTeamKey);
      const outcome = reconcileVerifiedOutcomes(
        [fdOutcome, apiOutcome].filter((item): item is VerifiedOutcome => item !== undefined)
      );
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
        scoreUnit: outcome.scoreUnit,
        scoreScope: outcome.scoreScope,
        wentToOvertime: outcome.wentToOvertime,
      });
      if (settledResult.status === 'RESULT UNCONFIRMED') continue;
      const scoreStr =
        outcome.homeScore !== null && outcome.awayScore !== null
          ? `${outcome.homeScore}-${outcome.awayScore}`
          : null;
      await settlePredictionRecord({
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
