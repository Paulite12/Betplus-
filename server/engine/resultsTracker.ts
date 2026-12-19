import type { AnalyzedPrediction, PredictionStatus } from '../../src/types/prediction';
import { mapApiSportsEventState, parseApiSportsBaseballGames, parseApiSportsRugbyGames, reconcileVerifiedOutcomes, type VerifiedOutcome } from './resultStatus';
import { canonicalTeamKey } from '../logic/teamIdentity';
import {
  getAnalyzedPredictionsByDate,
  getPendingPredictionsForSettlement,
  getPendingRejectedBenchmarkPredictions,
  getStage4TicketsByDateAll,
  maybeRecordCalibrationSnapshot,
  settlePredictionRecord,
  updateStage4TicketSettlementStatus,
} from '../db';
import {
  getLagosDateKey,
  getLagosTimeMinutes,
  parseTimeToMinutes,
  settlePredictionMarket,
} from '../logic/marketMath';
import {
  enqueueResultRetry,
  mapOutcomeToPredictionStatus,
  resolveMultiSourceVerification,
  resolveResultRetry,
  settleStage4SingleLeg,
  settleStage4TicketsFromPredictionsInMemory,
} from './settlementEngine';

export function getMinimumMatchElapsedMinutes(sport: string): number {
  const s = sport.toLowerCase().trim();
  if (s === 'table tennis') return 35;
  if (s === 'handball') return 85;
  if (s === 'tennis' || s === 'volleyball' || s === 'badminton') return 95;
  if (s === 'basketball' || s === 'ice hockey' || s === 'baseball' || s === 'rugby' || s === 'field hockey') {
    return 130;
  }
  return 110;
}

async function fetchFootballDataScores(dateKey: string): Promise<Map<string, VerifiedOutcome>> {
  const map = new Map<string, VerifiedOutcome>();
  const apiKey = process.env.FOOTBALL_DATA_API_KEY?.trim();
  if (!apiKey) return map;

  try {
    const res = await fetch(`https://api.football-data.org/v4/matches?dateFrom=${dateKey}&dateTo=${dateKey}`, {
      headers: { 'X-Auth-Token': apiKey },
      signal: AbortSignal.timeout(8000),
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
            signal: AbortSignal.timeout(8000),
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
            signal: AbortSignal.timeout(8000),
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
            signal: AbortSignal.timeout(8000),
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

const ESPN_SCORE_PATHS: Array<{ sport: string; path: string; unit: 'goals' | 'points' | 'runs' }> = [
  { sport: 'football', path: 'soccer/eng.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/eng.2', unit: 'goals' },
  { sport: 'football', path: 'soccer/esp.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/ger.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/ita.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/fra.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/ned.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/por.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/uefa.champions', unit: 'goals' },
  { sport: 'football', path: 'soccer/uefa.europa', unit: 'goals' },
  { sport: 'basketball', path: 'basketball/nba', unit: 'points' },
  { sport: 'basketball', path: 'basketball/wnba', unit: 'points' },
  { sport: 'ice hockey', path: 'hockey/nhl', unit: 'goals' },
  { sport: 'baseball', path: 'baseball/mlb', unit: 'runs' },
];

async function fetchEspnCompletedScoresForDate(
  dateKey: string,
  sportsInDate: Set<string>
): Promise<Map<string, VerifiedOutcome>> {
  const map = new Map<string, VerifiedOutcome>();
  const yyyymmdd = dateKey.replace(/-/g, '');
  const activeTargets = ESPN_SCORE_PATHS.filter((t) => sportsInDate.has(t.sport));
  if (activeTargets.length === 0) return map;

  await Promise.all(
    activeTargets.map(async (tgt) => {
      try {
        const res = await fetch(
          `https://site.api.espn.com/apis/site/v2/sports/${tgt.path}/scoreboard?dates=${yyyymmdd}`,
          { signal: AbortSignal.timeout(8000) }
        );
        if (!res.ok) return;
        const json = (await res.json()) as {
          events?: Array<{
            status?: { type?: { name?: string; state?: string; completed?: boolean; shortDetail?: string } };
            competitions?: Array<{
              competitors?: Array<{
                homeAway?: string;
                score?: string;
                team?: { displayName?: string; shortDisplayName?: string };
              }>;
            }>;
          }>;
        };

        for (const ev of json.events ?? []) {
          const stType = ev.status?.type;
          const stName = (stType?.name ?? '').toUpperCase();
          const detail = (stType?.shortDetail ?? '').toUpperCase();
          const comps = ev.competitions?.[0]?.competitors ?? [];
          const home = comps.find((c) => c.homeAway === 'home');
          const away = comps.find((c) => c.homeAway === 'away');
          const hName = home?.team?.displayName || home?.team?.shortDisplayName;
          const aName = away?.team?.displayName || away?.team?.shortDisplayName;
          if (!hName || !aName) continue;
          const key = `${tgt.sport}::${canonicalTeamKey(hName)}::${canonicalTeamKey(aName)}`;

          if (stName.includes('POSTPONED')) {
            map.set(key, {
              homeScore: null,
              awayScore: null,
              eventState: 'POSTPONED',
              provider: 'ESPN scoreboard',
              notes: 'Postponed per ESPN scoreboard.',
            });
            continue;
          }
          if (stName.includes('CANCELED') || stName.includes('CANCELLED')) {
            map.set(key, {
              homeScore: null,
              awayScore: null,
              eventState: 'CANCELLED',
              provider: 'ESPN scoreboard',
              notes: 'Cancelled per ESPN scoreboard.',
            });
            continue;
          }

          const isFinished = Boolean(stType?.completed) || stType?.state === 'post';
          if (!isFinished) continue;

          const hScore = home?.score !== undefined ? Number(home.score) : Number.NaN;
          const aScore = away?.score !== undefined ? Number(away.score) : Number.NaN;
          if (!Number.isFinite(hScore) || !Number.isFinite(aScore)) continue;

          const hasOtOrPen = /\b(OT|AET|PEN|PK|SO|ET)\b/i.test(`${stName} ${detail}`);
          const scoreScope =
            tgt.sport === 'basketball' || tgt.sport === 'baseball' || hasOtOrPen
              ? 'FINAL_INCL_OVERTIME'
              : 'REGULATION';

          map.set(key, {
            homeScore: hScore,
            awayScore: aScore,
            eventState: 'FINISHED',
            provider: 'ESPN scoreboard',
            notes: `Verified completed score (${stType?.shortDetail ?? stName}) via ESPN scoreboard.`,
            scoreUnit: tgt.unit,
            scoreScope,
            wentToOvertime: hasOtOrPen,
          });
        }
      } catch {
        // ignore transient ESPN timeout
      }
    })
  );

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
      const minElapsed = getMinimumMatchElapsedMinutes(p.sport);
      if (startMin !== null && nowMinutesLagos >= startMin + minElapsed) {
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
  const espnByDate = new Map<string, Map<string, VerifiedOutcome>>();

  await Promise.all(
    uniqueDates.map(async (dk) => {
      const sportsForDate = new Set(
        eligible.filter((e) => e.dateKey === dk).map((e) => e.sport.toLowerCase())
      );
      const [fdMap, asMap, espnMap] = await Promise.all([
        sportsForDate.has('football') ? fetchFootballDataScores(dk) : Promise.resolve(new Map()),
        fetchApiSportsScoresForDate(dk, sportsForDate),
        fetchEspnCompletedScoresForDate(dk, sportsForDate),
      ]);
      fdScoresByDate.set(dk, fdMap);
      apiSportsByDate.set(dk, asMap);
      espnByDate.set(dk, espnMap);
    })
  );

  let settled = 0;
  let unconfirmed = 0;

  for (const pred of eligible) {
    const teamKey = `${canonicalTeamKey(pred.homeTeam)}::${canonicalTeamKey(pred.awayTeam)}`;
    const sportTeamKey = `${pred.sport.toLowerCase()}::${teamKey}`;

    const fd = fdScoresByDate.get(pred.dateKey)?.get(teamKey);
    const asOut = apiSportsByDate.get(pred.dateKey)?.get(sportTeamKey);
    const espnOut = espnByDate.get(pred.dateKey)?.get(sportTeamKey);
    const providerOutcomes = [fd, asOut, espnOut].filter(
      (item): item is VerifiedOutcome => item !== undefined
    );

    const resolution = resolveMultiSourceVerification(providerOutcomes);

    if (resolution.hasConflict) {
      unconfirmed++;
      await enqueueResultRetry({
        predictionId: pred.id,
        dateKey: pred.dateKey,
        fixture: pred.fixture,
        error: 'Independent result providers reported conflicting outcomes or scores.',
        conflictDetails: (resolution.conflictDetails ?? {}) as Record<string, unknown>,
      });
      await settlePredictionRecord({
        id: pred.id,
        status: 'RESULT UNCONFIRMED',
        actualScore: null,
        settlementNotes: `CONFLICT across score providers (${resolution.conflictDetails?.providers.join(' vs ') ?? 'multiple'}); queued for retry.`,
        provider: resolution.conflictDetails?.providers.join(' + ') || 'Automated Checker',
        dateKey: pred.dateKey,
        fixture: pred.fixture,
      });
      continue;
    }

    const outcome = resolution.agreedOutcome;
    if (!outcome) {
      unconfirmed++;
      await enqueueResultRetry({
        predictionId: pred.id,
        dateKey: pred.dateKey,
        fixture: pred.fixture,
        error: 'No verified external score provider response available yet.',
      });
      await settlePredictionRecord({
        id: pred.id,
        status: 'RESULT UNCONFIRMED',
        actualScore: null,
        settlementNotes: 'No verified external score provider response available yet; queued for retry.',
        provider: 'Automated Checker',
        dateKey: pred.dateKey,
        fixture: pred.fixture,
      });
      continue;
    }

    const settledLeg = settleStage4SingleLeg({
      market: pred.market,
      selection: pred.ourSelection,
      homeTeam: pred.homeTeam,
      awayTeam: pred.awayTeam,
      sport: pred.sport,
      odds: pred.odds ?? 1,
      homeScore: outcome.homeScore,
      awayScore: outcome.awayScore,
      eventState: outcome.eventState,
      scoreUnit: outcome.scoreUnit,
      scoreScope: outcome.scoreScope,
      wentToOvertime: outcome.wentToOvertime,
    });

    const scoreStr =
      outcome.homeScore !== null && outcome.awayScore !== null
        ? `${outcome.homeScore}-${outcome.awayScore}`
        : null;

    const finalStatus: PredictionStatus = mapOutcomeToPredictionStatus(settledLeg.outcome);
    if (finalStatus === 'RESULT UNCONFIRMED') {
      unconfirmed++;
      await enqueueResultRetry({
        predictionId: pred.id,
        dateKey: pred.dateKey,
        fixture: pred.fixture,
        error: settledLeg.notes,
      });
    } else {
      settled++;
      await resolveResultRetry(pred.id);
    }

    await settlePredictionRecord({
      id: pred.id,
      status: finalStatus,
      actualScore: scoreStr,
      settlementNotes: `[${settledLeg.outcome}] ${settledLeg.notes} (${outcome.provider})`,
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
        if (startMin === null || nowMinutesLagos < startMin + getMinimumMatchElapsedMinutes(rp.sport)) continue;
      }
      const teamKey = `${canonicalTeamKey(rp.homeTeam)}::${canonicalTeamKey(rp.awayTeam)}`;
      const sportTeamKey = `${rp.sport.toLowerCase()}::${teamKey}`;
      const fdOutcome = fdScoresByDate.get(rp.dateKey)?.get(teamKey);
      const apiOutcome = apiSportsByDate.get(rp.dateKey)?.get(sportTeamKey);
      const espnOutcome = espnByDate.get(rp.dateKey)?.get(sportTeamKey);
      const outcome = reconcileVerifiedOutcomes(
        [fdOutcome, apiOutcome, espnOutcome].filter((item): item is VerifiedOutcome => item !== undefined)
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

  // Synchronize Stage 4 accumulators & singles idempotently after prediction settlement
  try {
    for (const dk of uniqueDates) {
      const [tickets, preds] = await Promise.all([
        getStage4TicketsByDateAll(dk),
        getAnalyzedPredictionsByDate(dk),
      ]);
      if (tickets.length === 0) continue;
      const predMap = new Map(preds.map((p) => [p.id, p]));
      const updates = settleStage4TicketsFromPredictionsInMemory({
        tickets,
        predictionsById: predMap,
      });
      for (const upd of updates) {
        await updateStage4TicketSettlementStatus({
          id: upd.ticketId,
          settlementStatus: upd.nextStatus,
        });
      }
    }
  } catch {
    // non-fatal Stage 4 ticket sync
  }

  return {
    checked: eligible.length,
    settled,
    unconfirmed,
    stillPending,
  };
}
