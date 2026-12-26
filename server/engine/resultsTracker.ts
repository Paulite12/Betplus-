import crypto from 'node:crypto';
import type { AnalyzedPrediction, BackfillPreviewReport, PredictionStatus } from '../../src/types/prediction';
import { mapApiSportsEventState, parseApiSportsBaseballGames, parseApiSportsRugbyGames, reconcileVerifiedOutcomes, type VerifiedOutcome } from './resultStatus';
import { canonicalTeamKey, teamSimilarity } from '../logic/teamIdentity';
import {
  getAnalyzedPredictionsByDate,
  getPendingPredictionsForSettlement,
  getPendingRejectedBenchmarkPredictions,
  getSportyBetEventIdsByPredictionIds,
  getStage4TicketsByDateAll,
  maybeRecordCalibrationSnapshot,
  settlePredictionRecord,
  updateStage4TicketSettlementStatus,
} from '../db';
import { fetchSportyBetEventDetail } from '../sportybet/sportybetClient';
import type { SportyBetRawEvent } from '../sportybet/slipBuilder';
import { isPostgresConfigured, postgresDb as db } from '../postgresDb';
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
import { hasFreeSettlementProvider, invalidateSourceCalibrationCache } from './sourceCalibration';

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

const RESULT_GENERIC_TOKENS = new Set([
  'al', 'el', 'fc', 'sc', 'ac', 'cf', 'bk', 'fk', 'sk', 'nk', 'kf', 'cd', 'ud', 'sd', 'rc',
  'club', 'cultural', 'sport', 'sports', 'sporting', 'athletic', 'atletico', 'city', 'united',
  'town', 'rovers', 'wanderers', 'real', 'inter', 'youth', 'reserve', 'reserves', 'team',
]);

function significantClubTokens(canonicalKey: string): string[] {
  return canonicalKey
    .replace(/#/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 4 && !RESULT_GENERIC_TOKENS.has(t));
}

function isSingleSideTokenSubset(keyA: string, keyB: string): boolean {
  const a = significantClubTokens(keyA);
  const b = significantClubTokens(keyB);
  if (a.length === 0 || b.length === 0) return false;
  const [shorter, longer] = a.length <= b.length ? [a, new Set(b)] : [b, new Set(a)];
  return shorter.every((tok) => longer.has(tok));
}

/**
 * Looks up a completed VerifiedOutcome by exact canonical key first, then falls back
 * to a unique, unambiguous teamSimilarity match (>= 0.70 on both sides, or a unique
 * single-side token-subset rescue when the opponent is >= 0.90). Strict qualifier safety
 * prevents women/youth/reserve cross-matching.
 */
export function lookupVerifiedOutcomeByTeamMatch(
  map: Map<string, VerifiedOutcome>,
  keyPrefix: string | null,
  homeTeam: string,
  awayTeam: string
): VerifiedOutcome | undefined {
  if (map.size === 0) return undefined;
  const hKey = canonicalTeamKey(homeTeam);
  const aKey = canonicalTeamKey(awayTeam);
  const exactKey = keyPrefix ? `${keyPrefix}::${hKey}::${aKey}` : `${hKey}::${aKey}`;
  const exact = map.get(exactKey);
  if (exact) return exact;

  const prefix = keyPrefix ? `${keyPrefix}::` : '';
  const MIN_SIM = 0.7;
  let best: VerifiedOutcome | undefined;
  let bestAvg = 0;
  let tie = false;

  let subsetBest: VerifiedOutcome | undefined;
  let subsetCount = 0;

  for (const [k, val] of map.entries()) {
    if (prefix && !k.startsWith(prefix)) continue;
    const rest = prefix ? k.slice(prefix.length) : k;
    const sep = rest.indexOf('::');
    if (sep <= 0) continue;
    const candH = rest.slice(0, sep);
    const candA = rest.slice(sep + 2);
    if (!candH || !candA) continue;
    if (candH.includes('#') !== hKey.includes('#') || candA.includes('#') !== aKey.includes('#')) {
      continue;
    }
    const hSim = teamSimilarity(homeTeam, candH.replace(/#/g, ' '));
    const aSim = teamSimilarity(awayTeam, candA.replace(/#/g, ' '));
    if (hSim >= MIN_SIM && aSim >= MIN_SIM) {
      const avg = (hSim + aSim) / 2;
      if (avg > bestAvg + 0.001) {
        bestAvg = avg;
        best = val;
        tie = false;
      } else if (Math.abs(avg - bestAvg) <= 0.001) {
        tie = true;
      }
      continue;
    }

    // Strict unique single-side subset rescue (e.g., Teuta vs Egnatia <-> Teuta Durres vs KF Egnatia)
    const homeExact = hSim >= 0.9 && isSingleSideTokenSubset(aKey, candA);
    const awayExact = aSim >= 0.9 && isSingleSideTokenSubset(hKey, candH);
    if (homeExact || awayExact) {
      subsetBest = val;
      subsetCount++;
    }
  }

  if (best) return tie ? undefined : best;
  return subsetCount === 1 ? subsetBest : undefined;
}

const LIVESCORE_SPORT_MAP: ReadonlyArray<{ sport: string; slug: string; unit: 'goals' | 'points' }> = [
  { sport: 'football', slug: 'soccer', unit: 'goals' },
  { sport: 'basketball', slug: 'basketball', unit: 'points' },
  { sport: 'ice hockey', slug: 'hockey', unit: 'goals' },
];

function parseColonScorePair(raw: string | undefined): [number, number] | null {
  if (!raw) return null;
  const m = String(raw).trim().match(/^(\d+)\s*:\s*(\d+)$/);
  if (!m) return null;
  const h = Number(m[1]);
  const a = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(a)) return null;
  return [h, a];
}

function sumPeriodScores(periods: string[] | undefined, count: number): [number, number] | null {
  if (!Array.isArray(periods) || periods.length < count) return null;
  let home = 0;
  let away = 0;
  for (let i = 0; i < count; i++) {
    const pair = parseColonScorePair(periods[i]);
    if (!pair) return null;
    home += pair[0];
    away += pair[1];
  }
  return [home, away];
}

/**
 * Converts a SportyBet Nigeria event detail payload (/factsCenter/event) into a
 * verified completed VerifiedOutcome with exact regulation-time extraction for
 * Football (2 halves) and Ice Hockey (3 periods) whenever OT/penalties occurred.
 */
export function parseSportyBetEventOutcome(
  raw: SportyBetRawEvent | null | undefined,
  sportHint?: string
): VerifiedOutcome | undefined {
  if (!raw) return undefined;
  const ms = String(raw.matchStatus ?? '').trim().toUpperCase();
  if (ms === 'POSTPONED' || ms === 'POSTP.') {
    return {
      homeScore: null,
      awayScore: null,
      eventState: 'POSTPONED',
      provider: 'SportyBet Official',
      notes: 'Postponed per SportyBet Official event feed.',
    };
  }
  if (ms === 'CANCELLED' || ms === 'CANCELED' || ms === 'CANC.') {
    return {
      homeScore: null,
      awayScore: null,
      eventState: 'CANCELLED',
      provider: 'SportyBet Official',
      notes: 'Cancelled per SportyBet Official event feed.',
    };
  }
  if (ms === 'ABANDONED' || ms === 'ABAND.') {
    return {
      homeScore: null,
      awayScore: null,
      eventState: 'ABANDONED',
      provider: 'SportyBet Official',
      notes: 'Abandoned per SportyBet Official event feed.',
    };
  }
  if (ms === 'RETIRED') {
    return {
      homeScore: null,
      awayScore: null,
      eventState: 'RETIRED',
      provider: 'SportyBet Official',
      notes: 'Retired per SportyBet Official event feed.',
    };
  }
  if (ms === 'WALKOVER') {
    return {
      homeScore: null,
      awayScore: null,
      eventState: 'RETIRED',
      provider: 'SportyBet Official',
      notes: 'Walkover per SportyBet Official event feed.',
    };
  }

  const isEnded =
    ms === 'ENDED' ||
    ms === 'FT' ||
    ms === 'AET' ||
    ms === 'AP' ||
    ms === 'AOT' ||
    ms === 'AFTER OT' ||
    ms === 'AFTER PENALTIES' ||
    ms === 'FINAL' ||
    (raw.status === 4 && Boolean(raw.setScore));
  if (!isEnded) return undefined;

  const finalPair = parseColonScorePair(raw.setScore);
  if (!finalPair) return undefined;

  const sportLower = String(raw.sport?.name || sportHint || '').toLowerCase().trim();
  const isOt = ms === 'AET' || ms === 'AP' || ms === 'AOT' || ms === 'AFTER OT' || ms === 'AFTER PENALTIES';

  if (sportLower === 'ice hockey') {
    const regPair =
      isOt || (Array.isArray(raw.gameScore) && raw.gameScore.length > 3)
        ? sumPeriodScores(raw.gameScore, 3)
        : finalPair;
    if (regPair) {
      return {
        homeScore: regPair[0],
        awayScore: regPair[1],
        eventState: 'FINISHED',
        provider: 'SportyBet Official',
        notes: isOt
          ? `Official regulation score ${regPair[0]}-${regPair[1]} (final incl. ${ms}: ${finalPair[0]}-${finalPair[1]}) from SportyBet Official.`
          : `Official final score (${ms || 'ENDED'}) from SportyBet Official.`,
        scoreUnit: 'goals',
        scoreScope: 'REGULATION',
        wentToOvertime: isOt,
      };
    }
    return {
      homeScore: finalPair[0],
      awayScore: finalPair[1],
      eventState: 'FINISHED',
      provider: 'SportyBet Official',
      notes: `Official final score (${ms || 'ENDED'}) from SportyBet Official.`,
      scoreUnit: 'goals',
      scoreScope: isOt ? 'FINAL_INCL_OVERTIME' : 'REGULATION',
      wentToOvertime: isOt,
    };
  }

  if (sportLower === 'basketball' || sportLower === 'volleyball') {
    return {
      homeScore: finalPair[0],
      awayScore: finalPair[1],
      eventState: 'FINISHED',
      provider: 'SportyBet Official',
      notes: `Official final score (${ms || 'ENDED'}) from SportyBet Official.`,
      scoreUnit: 'points',
      scoreScope: 'FINAL_INCL_OVERTIME',
      wentToOvertime: isOt,
    };
  }

  if (sportLower === 'tennis') {
    return {
      homeScore: finalPair[0],
      awayScore: finalPair[1],
      eventState: 'FINISHED',
      provider: 'SportyBet Official',
      notes: `Official final set score (${ms || 'ENDED'}) from SportyBet Official.`,
      scoreUnit: 'sets',
      scoreScope: 'FINAL_INCL_OVERTIME',
      wentToOvertime: false,
    };
  }

  // Football / handball / default goals regulation-time extraction
  const footballOt = isOt || (Array.isArray(raw.gameScore) && raw.gameScore.length > 2);
  const regPair = footballOt ? sumPeriodScores(raw.gameScore, 2) : finalPair;
  if (regPair) {
    return {
      homeScore: regPair[0],
      awayScore: regPair[1],
      eventState: 'FINISHED',
      provider: 'SportyBet Official',
      notes: footballOt
        ? `Official 90m regulation score ${regPair[0]}-${regPair[1]} (final incl. ${ms}: ${finalPair[0]}-${finalPair[1]}) from SportyBet Official.`
        : `Official full-time score (${ms || 'ENDED'}) from SportyBet Official.`,
      scoreUnit: 'goals',
      scoreScope: 'REGULATION',
      wentToOvertime: footballOt,
    };
  }

  return {
    homeScore: finalPair[0],
    awayScore: finalPair[1],
    eventState: 'FINISHED',
    provider: 'SportyBet Official',
    notes: `Official final score (${ms || 'ENDED'}) from SportyBet Official.`,
    scoreUnit: 'goals',
    scoreScope: isOt ? 'FINAL_INCL_OVERTIME' : 'REGULATION',
    wentToOvertime: isOt,
  };
}

async function fetchLiveScoreCompletedScoresForDate(
  dateKey: string,
  sportsInDate: Set<string>
): Promise<Map<string, VerifiedOutcome>> {
  const map = new Map<string, VerifiedOutcome>();
  const yyyymmdd = dateKey.replace(/-/g, '');
  const targets = LIVESCORE_SPORT_MAP.filter((t) => sportsInDate.has(t.sport));
  if (targets.length === 0) return map;

  await Promise.all(
    targets.map(async (tgt) => {
      try {
        const res = await fetch(
          `https://prod-public-api.livescore.com/v1/api/app/date/${tgt.slug}/${yyyymmdd}/1?countryCode=NG&locale=en&MD=1`,
          { signal: AbortSignal.timeout(9000) }
        );
        if (!res.ok) return;
        const json = (await res.json()) as {
          Stages?: Array<{
            Events?: Array<{
              Eps?: string;
              Tr1?: string | number;
              Tr2?: string | number;
              Tr1OR?: string | number;
              Tr2OR?: string | number;
              T1?: Array<{ Nm?: string }>;
              T2?: Array<{ Nm?: string }>;
            }>;
          }>;
        };

        for (const stage of json.Stages ?? []) {
          for (const ev of stage.Events ?? []) {
            const hName = ev.T1?.[0]?.Nm?.trim();
            const aName = ev.T2?.[0]?.Nm?.trim();
            if (!hName || !aName) continue;
            const eps = String(ev.Eps ?? '').trim().toUpperCase();
            const key = `${tgt.sport}::${canonicalTeamKey(hName)}::${canonicalTeamKey(aName)}`;

            if (eps === 'POSTP.' || eps === 'POSTPONED') {
              map.set(key, {
                homeScore: null,
                awayScore: null,
                eventState: 'POSTPONED',
                provider: 'LiveScore',
                notes: 'Postponed per LiveScore.',
              });
              continue;
            }
            if (eps === 'CANC.' || eps === 'CANCELLED' || eps === 'CANCELED') {
              map.set(key, {
                homeScore: null,
                awayScore: null,
                eventState: 'CANCELLED',
                provider: 'LiveScore',
                notes: 'Cancelled per LiveScore.',
              });
              continue;
            }
            if (eps === 'ABAND.' || eps === 'ABANDONED') {
              map.set(key, {
                homeScore: null,
                awayScore: null,
                eventState: 'ABANDONED',
                provider: 'LiveScore',
                notes: 'Abandoned per LiveScore.',
              });
              continue;
            }

            const isFinished =
              eps === 'FT' ||
              eps === 'AET' ||
              eps === 'AP' ||
              eps === 'AOT' ||
              eps === 'AFTER OT' ||
              eps === 'FINAL';
            if (!isFinished) continue;

            const hasRegScores =
              ev.Tr1OR !== undefined &&
              ev.Tr2OR !== undefined &&
              ev.Tr1OR !== '' &&
              ev.Tr2OR !== '';
            const rawH = hasRegScores ? ev.Tr1OR : ev.Tr1;
            const rawA = hasRegScores ? ev.Tr2OR : ev.Tr2;
            const hScore = rawH !== undefined && rawH !== '' ? Number(rawH) : Number.NaN;
            const aScore = rawA !== undefined && rawA !== '' ? Number(rawA) : Number.NaN;
            if (!Number.isFinite(hScore) || !Number.isFinite(aScore)) continue;

            const wentToOvertime = eps === 'AET' || eps === 'AP' || eps === 'AOT' || eps === 'AFTER OT';
            const scoreScope =
              tgt.sport === 'basketball'
                ? 'FINAL_INCL_OVERTIME'
                : eps === 'FT' || hasRegScores
                  ? 'REGULATION'
                  : wentToOvertime
                    ? 'FINAL_INCL_OVERTIME'
                    : 'REGULATION';

            map.set(key, {
              homeScore: hScore,
              awayScore: aScore,
              eventState: 'FINISHED',
              provider: 'LiveScore',
              notes: `Official completed score (${eps}) from LiveScore.`,
              scoreUnit: tgt.unit,
              scoreScope,
              wentToOvertime,
            });
          }
        }
      } catch {
        // non-fatal provider timeout
      }
    })
  );

  return map;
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
  { sport: 'football', path: 'soccer/esp.2', unit: 'goals' },
  { sport: 'football', path: 'soccer/ger.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/ger.2', unit: 'goals' },
  { sport: 'football', path: 'soccer/ita.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/ita.2', unit: 'goals' },
  { sport: 'football', path: 'soccer/fra.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/fra.2', unit: 'goals' },
  { sport: 'football', path: 'soccer/ned.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/por.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/tur.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/sco.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/bel.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/gre.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/aus.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/rsa.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/ksa.1', unit: 'goals' },
  { sport: 'football', path: 'soccer/uefa.champions', unit: 'goals' },
  { sport: 'football', path: 'soccer/uefa.europa', unit: 'goals' },
  { sport: 'football', path: 'soccer/uefa.europa.conf', unit: 'goals' },
  { sport: 'basketball', path: 'basketball/nba', unit: 'points' },
  { sport: 'basketball', path: 'basketball/wnba', unit: 'points' },
  { sport: 'basketball', path: 'basketball/mens-college-basketball', unit: 'points' },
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
        // continue scanning other targets
      }
    })
  );

  if (sportsInDate.has('tennis')) {
    const tennisMap = await fetchEspnTennisScoresForDate(dateKey);
    for (const [k, v] of tennisMap.entries()) {
      map.set(k, v);
    }
  }

  return map;
}

export interface EspnTennisScoreboardPayload {
  events?: Array<{
    name?: string;
    groupings?: Array<{
      grouping?: { displayName?: string; slug?: string };
      competitions?: Array<{
        date?: string;
        status?: { type?: { name?: string; completed?: boolean } };
        competitors?: Array<{
          homeAway?: string;
          winner?: boolean;
          athlete?: { displayName?: string };
          team?: { displayName?: string };
          linescores?: Array<{ value?: number }>;
        }>;
      }>;
    }>;
  }>;
}

/**
 * Pure parser for free ESPN ATP/WTA tennis scoreboard payloads.
 * Only emits completed singles matches whose competition UTC date matches `dateKey`,
 * storing canonical sets-won scores in both player orders so flipped feed listings still settle.
 */
export function parseEspnTennisScoreboard(
  payload: EspnTennisScoreboardPayload,
  dateKey: string,
  tourLabel: 'ATP' | 'WTA'
): Map<string, VerifiedOutcome> {
  const map = new Map<string, VerifiedOutcome>();
  for (const ev of payload.events ?? []) {
    const tourName = ev.name || tourLabel;
    for (const grp of ev.groupings ?? []) {
      const grpName = (grp.grouping?.displayName ?? '').toLowerCase();
      if (grpName.includes('doubles')) continue;
      for (const comp of grp.competitions ?? []) {
        const compDate = (comp.date ?? '').slice(0, 10);
        if (compDate && compDate !== dateKey) continue;
        const stType = comp.status?.type;
        const stName = (stType?.name ?? '').toUpperCase();
        const comps = comp.competitors ?? [];
        if (comps.length !== 2) continue;

        const home = comps.find((c) => c.homeAway === 'home') ?? comps[0];
        const away = comps.find((c) => c.homeAway === 'away') ?? comps[1];
        const hName = home?.athlete?.displayName || home?.team?.displayName;
        const aName = away?.athlete?.displayName || away?.team?.displayName;
        if (!hName || !aName) continue;
        const hKey = canonicalTeamKey(hName);
        const aKey = canonicalTeamKey(aName);
        if (!hKey || !aKey || hKey === aKey) continue;

        if (stName.includes('POSTPONED')) {
          const out: VerifiedOutcome = {
            homeScore: null,
            awayScore: null,
            eventState: 'POSTPONED',
            provider: `ESPN ${tourLabel} tennis`,
            notes: `Postponed per ESPN (${tourName}).`,
          };
          map.set(`tennis::${hKey}::${aKey}`, out);
          map.set(`tennis::${aKey}::${hKey}`, out);
          continue;
        }
        if (stName.includes('CANCELED') || stName.includes('CANCELLED')) {
          const out: VerifiedOutcome = {
            homeScore: null,
            awayScore: null,
            eventState: 'CANCELLED',
            provider: `ESPN ${tourLabel} tennis`,
            notes: `Cancelled per ESPN (${tourName}).`,
          };
          map.set(`tennis::${hKey}::${aKey}`, out);
          map.set(`tennis::${aKey}::${hKey}`, out);
          continue;
        }
        if (!stType?.completed || stName.includes('RETIRED') || stName.includes('WALKOVER')) {
          continue;
        }

        const hLines = home.linescores ?? [];
        const aLines = away.linescores ?? [];
        let hSets = 0;
        let aSets = 0;
        const setCount = Math.min(hLines.length, aLines.length);
        for (let i = 0; i < setCount; i++) {
          const hg = Number(hLines[i]?.value ?? NaN);
          const ag = Number(aLines[i]?.value ?? NaN);
          if (Number.isFinite(hg) && Number.isFinite(ag)) {
            if (hg > ag) hSets++;
            else if (ag > hg) aSets++;
          }
        }
        if (hSets === 0 && aSets === 0) {
          if (home.winner === true) hSets = 1;
          else if (away.winner === true) aSets = 1;
          else continue;
        }
        if (hSets === aSets) continue;

        map.set(`tennis::${hKey}::${aKey}`, {
          homeScore: hSets,
          awayScore: aSets,
          eventState: 'FINISHED',
          provider: `ESPN ${tourLabel} tennis`,
          notes: `Verified ${tourName} singles score via ESPN (${hSets}-${aSets} sets).`,
          scoreUnit: 'sets',
          scoreScope: 'FINAL_INCL_OVERTIME',
        });
        map.set(`tennis::${aKey}::${hKey}`, {
          homeScore: aSets,
          awayScore: hSets,
          eventState: 'FINISHED',
          provider: `ESPN ${tourLabel} tennis`,
          notes: `Verified ${tourName} singles score via ESPN (${aSets}-${hSets} sets).`,
          scoreUnit: 'sets',
          scoreScope: 'FINAL_INCL_OVERTIME',
        });
      }
    }
  }
  return map;
}

async function fetchEspnTennisScoresForDate(dateKey: string): Promise<Map<string, VerifiedOutcome>> {
  const combined = new Map<string, VerifiedOutcome>();
  const yyyymmdd = dateKey.replace(/-/g, '');
  const tours: Array<{ path: string; label: 'ATP' | 'WTA' }> = [
    { path: 'tennis/atp', label: 'ATP' },
    { path: 'tennis/wta', label: 'WTA' },
  ];
  await Promise.all(
    tours.map(async (t) => {
      try {
        const res = await fetch(
          `https://site.api.espn.com/apis/site/v2/sports/${t.path}/scoreboard?dates=${yyyymmdd}`,
          { signal: AbortSignal.timeout(8000) }
        );
        if (!res.ok) return;
        const json = (await res.json()) as EspnTennisScoreboardPayload;
        const parsed = parseEspnTennisScoreboard(json, dateKey, t.label);
        for (const [k, v] of parsed.entries()) combined.set(k, v);
      } catch {
        // ignore transient ESPN timeout
      }
    })
  );
  return combined;
}

export interface LeagueResultsProviderAudit {
  league: string;
  sport: string;
  verifiedFreeSource: boolean;
  provider: string;
  termsStatus:
    | 'ALLOWED_WITH_ATTRIBUTION'
    | 'NON_COMMERCIAL_OPEN_DATA'
    | 'OPT_IN_UNOFFICIAL_FEED'
    | 'NO_VERIFIED_FREE_SOURCE';
  enabledByDefault: boolean;
  notes: string;
}

export const LEAGUE_RESULTS_PROVIDER_MATRIX: LeagueResultsProviderAudit[] = [
  {
    league: 'ATP',
    sport: 'Tennis',
    verifiedFreeSource: true,
    provider: 'Kadantte/tennis_atp (CC BY-NC-SA 4.0) + ESPN Rankings',
    termsStatus: 'NON_COMMERCIAL_OPEN_DATA',
    enabledByDefault: false,
    notes: '7,192 historical matches verified (2024-01 to 2026-05) + live top-150 ESPN rankings. Non-commercial research license; no free historical closing-odds archive (tennis-data.co.uk 404).',
  },
  {
    league: 'WTA',
    sport: 'Tennis',
    verifiedFreeSource: true,
    provider: 'Aneeshers/tennis-sackmann-archive (CC BY-NC-SA 4.0) + ESPN Rankings',
    termsStatus: 'NON_COMMERCIAL_OPEN_DATA',
    enabledByDefault: false,
    notes: '2,587 historical matches verified (2024-01 to 2024-11) + live top-150 ESPN rankings. 2025/2026 CSV mirror not yet available.',
  },
  {
    league: 'DEL (Germany)',
    sport: 'Ice Hockey',
    verifiedFreeSource: true,
    provider: 'OpenLigaDB (ODbL 1.0)',
    termsStatus: 'ALLOWED_WITH_ATTRIBUTION',
    enabledByDefault: true,
    notes: 'Free personal & commercial use under ODbL 1.0 with attribution. 200 finished 2026/27 games (latest 2026-12-20) verified live.',
  },
  {
    league: 'DEL2 (Germany)',
    sport: 'Ice Hockey',
    verifiedFreeSource: true,
    provider: 'OpenLigaDB (ODbL 1.0)',
    termsStatus: 'ALLOWED_WITH_ATTRIBUTION',
    enabledByDefault: true,
    notes: 'Free under ODbL 1.0 with attribution. 62 finished 2026/27 games verified live, but community updates lag (latest finished 2026-10-16).',
  },
  {
    league: 'EuroLeague',
    sport: 'Basketball',
    verifiedFreeSource: true,
    provider: 'api-live.euroleague.net (v2)',
    termsStatus: 'OPT_IN_UNOFFICIAL_FEED',
    enabledByDefault: false,
    notes: 'Verified HTTP 200 JSON (E2024–E2026: 912 played, latest 2026-12-18), but undocumented internal feed with commercial rights held by Euroleague Ventures SA. Disabled unless EUROLEAGUE_LIVE_FEED_ENABLED=true.',
  },
  {
    league: 'ACB (Liga Endesa)',
    sport: 'Basketball',
    verifiedFreeSource: false,
    provider: 'None free',
    termsStatus: 'NO_VERIFIED_FREE_SOURCE',
    enabledByDefault: false,
    notes: 'No public official JSON API (api2.acb.com 404); ESPN esp.1 returns 400; OpenLigaDB has none; TheSportsDB free key 123 returns 0 events.',
  },
  {
    league: 'BBL (easyCredit)',
    sport: 'Basketball',
    verifiedFreeSource: false,
    provider: 'None free',
    termsStatus: 'NO_VERIFIED_FREE_SOURCE',
    enabledByDefault: false,
    notes: 'Official API requires reverse-engineered headers (not allowed/stable); OpenLigaDB bbl/2025 returned 0 matches; TheSportsDB returned 0 events.',
  },
  {
    league: 'CBA (China)',
    sport: 'Basketball',
    verifiedFreeSource: false,
    provider: 'None free',
    termsStatus: 'NO_VERIFIED_FREE_SOURCE',
    enabledByDefault: false,
    notes: 'ESPN chn.1 returns 400; OpenLigaDB has none; TheSportsDB returned 0 events; BallDontLie & API-Sports require paid plans for ongoing access.',
  },
  {
    league: 'KHL',
    sport: 'Ice Hockey',
    verifiedFreeSource: false,
    provider: 'None free',
    termsStatus: 'NO_VERIFIED_FREE_SOURCE',
    enabledByDefault: false,
    notes: 'en.khl.ru returns 403; ESPN khl returns 400; OpenLigaDB has none; TheSportsDB free key 123 omits KHL.',
  },
  {
    league: 'Swiss League',
    sport: 'Ice Hockey',
    verifiedFreeSource: false,
    provider: 'None free',
    termsStatus: 'NO_VERIFIED_FREE_SOURCE',
    enabledByDefault: false,
    notes: 'SIHF data API returns 403; OpenLigaDB nla/2025 returned 0 matches; no verified free public feed.',
  },
  {
    league: 'ATP Challenger',
    sport: 'Tennis',
    verifiedFreeSource: true,
    provider: 'Kadantte/tennis_atp (qual_chall, CC BY-NC-SA 4.0)',
    termsStatus: 'NON_COMMERCIAL_OPEN_DATA',
    enabledByDefault: false,
    notes: '27,388 historical qualifying & Challenger matches verified (2024-01 to 2026-06). Non-commercial research only; no free live settlement or closing-odds feed.',
  },
  {
    league: 'ITF Men',
    sport: 'Tennis',
    verifiedFreeSource: true,
    provider: 'Kadantte/tennis_atp (futures, CC BY-NC-SA 4.0)',
    termsStatus: 'NON_COMMERCIAL_OPEN_DATA',
    enabledByDefault: false,
    notes: '24,272 historical ITF Men Futures matches verified (2024-12 to 2026-06). Non-commercial research only; no free live settlement or closing-odds feed.',
  },
  {
    league: 'ITF Women',
    sport: 'Tennis',
    verifiedFreeSource: false,
    provider: 'None free',
    termsStatus: 'NO_VERIFIED_FREE_SOURCE',
    enabledByDefault: false,
    notes: 'Sackmann WTA mirror covers main WTA tour only; no verified free open-data feed located for ITF Women W15–W100.',
  },
];

const OPENLIGADB_HOCKEY_SHORTCUTS = ['del', 'del2'] as const;

interface OpenLigaDbMatch {
  matchID?: number;
  matchDateTimeUTC?: string;
  matchDateTime?: string;
  matchIsFinished?: boolean;
  team1?: { teamName?: string; shortName?: string };
  team2?: { teamName?: string; shortName?: string };
  matchResults?: Array<{
    pointsTeam1?: number | null;
    pointsTeam2?: number | null;
    resultTypeID?: number;
    resultTypeKind?: string;
  }>;
  goals?: Array<{ isOvertime?: boolean }>;
}

/**
 * Parses OpenLigaDB hockey match rows into VerifiedOutcome entries keyed by
 * `ice hockey::<home>::<away>`. Only emits matches with matchIsFinished === true
 * and an explicit final result (resultTypeID === 2 / After90Minutes).
 * Data source: OpenLigaDB (www.openligadb.de), licensed under ODbL 1.0.
 */
export function parseOpenLigaDbHockeyMatches(
  matches: OpenLigaDbMatch[],
  dateKey: string,
  leagueLabel: string
): Map<string, VerifiedOutcome> {
  const map = new Map<string, VerifiedOutcome>();
  for (const m of matches) {
    if (!m.matchIsFinished) continue;
    const rawDate = String(m.matchDateTimeUTC || m.matchDateTime || '');
    if (dateKey && rawDate && !rawDate.startsWith(dateKey)) continue;
    const hName = m.team1?.teamName?.trim();
    const aName = m.team2?.teamName?.trim();
    if (!hName || !aName) continue;

    const results = Array.isArray(m.matchResults) ? m.matchResults : [];
    const finalRes =
      results.find((r) => r.resultTypeID === 2 || r.resultTypeKind === 'After90Minutes') ??
      results[results.length - 1];
    if (!finalRes || finalRes.pointsTeam1 == null || finalRes.pointsTeam2 == null) continue;
    const hScore = Number(finalRes.pointsTeam1);
    const aScore = Number(finalRes.pointsTeam2);
    if (!Number.isFinite(hScore) || !Number.isFinite(aScore)) continue;

    const wentToOvertime = Array.isArray(m.goals) && m.goals.some((g) => Boolean(g.isOvertime));
    const key = `ice hockey::${canonicalTeamKey(hName)}::${canonicalTeamKey(aName)}`;
    map.set(key, {
      homeScore: hScore,
      awayScore: aScore,
      eventState: 'FINISHED',
      provider: `OpenLigaDB ${leagueLabel.toUpperCase()} (ODbL 1.0)`,
      notes: `Verified finished ${leagueLabel.toUpperCase()} score via OpenLigaDB (www.openligadb.de, ODbL 1.0).`,
      scoreUnit: 'goals',
      scoreScope: wentToOvertime ? 'FINAL_INCL_OVERTIME' : 'REGULATION',
      wentToOvertime,
    });
  }
  return map;
}

const openLigaDbSeasonCache = new Map<string, { fetchedAt: number; rows: OpenLigaDbMatch[] }>();
const OPENLIGADB_CACHE_TTL_MS = 15 * 60 * 1000;

function resolveHockeySeasonYear(dateKey: string): string {
  const year = Number(dateKey.slice(0, 4));
  const month = Number(dateKey.slice(5, 7));
  if (!Number.isFinite(year) || !Number.isFinite(month)) return '2026';
  return String(month >= 7 ? year : year - 1);
}

async function fetchOpenLigaDbHockeyScoresForDate(
  dateKey: string,
  sportsInDate: Set<string>
): Promise<Map<string, VerifiedOutcome>> {
  const map = new Map<string, VerifiedOutcome>();
  if (!sportsInDate.has('ice hockey')) return map;
  const seasonYear = resolveHockeySeasonYear(dateKey);

  await Promise.all(
    OPENLIGADB_HOCKEY_SHORTCUTS.map(async (shortcut) => {
      try {
        const cacheKey = `${shortcut}/${seasonYear}`;
        const cached = openLigaDbSeasonCache.get(cacheKey);
        let rows: OpenLigaDbMatch[];
        if (cached && Date.now() - cached.fetchedAt < OPENLIGADB_CACHE_TTL_MS) {
          rows = cached.rows;
        } else {
          const res = await fetch(`https://api.openligadb.de/getmatchdata/${shortcut}/${seasonYear}`, {
            headers: { 'User-Agent': 'BetPulseAI/1.0 (ODbL-1.0-attribution)' },
            signal: AbortSignal.timeout(8000),
          });
          if (!res.ok) return;
          const json = (await res.json()) as unknown;
          rows = Array.isArray(json) ? (json as OpenLigaDbMatch[]) : [];
          openLigaDbSeasonCache.set(cacheKey, { fetchedAt: Date.now(), rows });
        }
        const parsed = parseOpenLigaDbHockeyMatches(rows, dateKey, shortcut);
        for (const [k, v] of parsed.entries()) {
          map.set(k, v);
        }
      } catch {
        // ignore transient OpenLigaDB timeout
      }
    })
  );

  return map;
}

/**
 * Optional EuroLeague v2 public feed — DISABLED BY DEFAULT because api-live.euroleague.net
 * is an undocumented internal frontend API whose commercial rights belong to Euroleague Ventures SA.
 * Set EUROLEAGUE_LIVE_FEED_ENABLED=true only if you explicitly accept those terms for personal research.
 */
async function fetchOptionalEuroLeagueScoresForDate(
  dateKey: string,
  sportsInDate: Set<string>
): Promise<Map<string, VerifiedOutcome>> {
  const map = new Map<string, VerifiedOutcome>();
  if (process.env.EUROLEAGUE_LIVE_FEED_ENABLED !== 'true' || !sportsInDate.has('basketball')) {
    return map;
  }
  const seasonYear = resolveHockeySeasonYear(dateKey);
  try {
    const res = await fetch(
      `https://api-live.euroleague.net/v2/competitions/E/seasons/E${seasonYear}/games?limit=500`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return map;
    const json = (await res.json()) as {
      data?: Array<{
        played?: boolean;
        utcDate?: string;
        local?: { club?: { name?: string; editorialName?: string }; score?: number; partials?: { extraPeriods?: Record<string, unknown> } };
        road?: { club?: { name?: string; editorialName?: string }; score?: number };
      }>;
    };
    for (const g of json.data ?? []) {
      if (!g.played || !g.utcDate?.startsWith(dateKey)) continue;
      const hName = g.local?.club?.name || g.local?.club?.editorialName;
      const aName = g.road?.club?.name || g.road?.club?.editorialName;
      const hScore = g.local?.score;
      const aScore = g.road?.score;
      if (!hName || !aName || hScore == null || aScore == null) continue;
      const hasOt = Boolean(g.local?.partials?.extraPeriods && Object.keys(g.local.partials.extraPeriods).length > 0);
      const key = `basketball::${canonicalTeamKey(hName)}::${canonicalTeamKey(aName)}`;
      map.set(key, {
        homeScore: Number(hScore),
        awayScore: Number(aScore),
        eventState: 'FINISHED',
        provider: 'EuroLeague feed (opt-in)',
        notes: `Verified EuroLeague score via opt-in feed (${g.utcDate}).`,
        scoreUnit: 'points',
        scoreScope: 'FINAL_INCL_OVERTIME',
        wentToOvertime: hasOt,
      });
    }
  } catch {
    // ignore transient timeout
  }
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
  const liveScoreByDate = new Map<string, Map<string, VerifiedOutcome>>();
  const openLigaByDate = new Map<string, Map<string, VerifiedOutcome>>();
  const euroLeagueByDate = new Map<string, Map<string, VerifiedOutcome>>();

  await Promise.all(
    uniqueDates.map(async (dk) => {
      const sportsForDate = new Set(
        eligible.filter((e) => e.dateKey === dk).map((e) => e.sport.toLowerCase())
      );
      if (sportsForDate.has('unknown') || sportsForDate.has('')) {
        sportsForDate.add('football');
      }
      const [fdMap, asMap, espnMap, lsMap, olMap, elMap] = await Promise.all([
        sportsForDate.has('football') ? fetchFootballDataScores(dk) : Promise.resolve(new Map()),
        fetchApiSportsScoresForDate(dk, sportsForDate),
        fetchEspnCompletedScoresForDate(dk, sportsForDate),
        fetchLiveScoreCompletedScoresForDate(dk, sportsForDate),
        fetchOpenLigaDbHockeyScoresForDate(dk, sportsForDate),
        fetchOptionalEuroLeagueScoresForDate(dk, sportsForDate),
      ]);
      fdScoresByDate.set(dk, fdMap);
      apiSportsByDate.set(dk, asMap);
      espnByDate.set(dk, espnMap);
      liveScoreByDate.set(dk, lsMap);
      openLigaByDate.set(dk, olMap);
      euroLeagueByDate.set(dk, elMap);
    })
  );

  let settled = 0;
  let unconfirmed = 0;

  // Pre-load exact SportyBet event IDs for eligible predictions so any match missed by
  // ESPN/LiveScore/FD/API-Sports (e.g., Kuwait Emir Cup, KHL, ITF Tennis) resolves officially.
  const predEventIds = await getSportyBetEventIdsByPredictionIds(eligible.map((p) => p.id)).catch(
    () => new Map<string, string>()
  );
  const sportyBetOutcomeCache = new Map<string, VerifiedOutcome | null>();

  for (const pred of eligible) {
    const rawSportPrefix = pred.sport.toLowerCase();
    const sportPrefix = !rawSportPrefix || rawSportPrefix === 'unknown' ? 'football' : rawSportPrefix;

    const fd = lookupVerifiedOutcomeByTeamMatch(fdScoresByDate.get(pred.dateKey) ?? new Map(), null, pred.homeTeam, pred.awayTeam);
    const asOut = lookupVerifiedOutcomeByTeamMatch(apiSportsByDate.get(pred.dateKey) ?? new Map(), sportPrefix, pred.homeTeam, pred.awayTeam);
    const espnOut = lookupVerifiedOutcomeByTeamMatch(espnByDate.get(pred.dateKey) ?? new Map(), sportPrefix, pred.homeTeam, pred.awayTeam);
    const lsOut = lookupVerifiedOutcomeByTeamMatch(liveScoreByDate.get(pred.dateKey) ?? new Map(), sportPrefix, pred.homeTeam, pred.awayTeam);
    const olOut = lookupVerifiedOutcomeByTeamMatch(openLigaByDate.get(pred.dateKey) ?? new Map(), sportPrefix, pred.homeTeam, pred.awayTeam);
    const elOut = lookupVerifiedOutcomeByTeamMatch(euroLeagueByDate.get(pred.dateKey) ?? new Map(), sportPrefix, pred.homeTeam, pred.awayTeam);
    const providerOutcomes = [fd, asOut, espnOut, lsOut, olOut, elOut].filter(
      (item): item is VerifiedOutcome => item !== undefined
    );

    if (providerOutcomes.length === 0) {
      const evId = predEventIds.get(pred.id);
      if (evId) {
        let sbOutcome = sportyBetOutcomeCache.get(evId);
        if (sbOutcome === undefined) {
          const detail = await fetchSportyBetEventDetail(evId).catch(() => null);
          sbOutcome = parseSportyBetEventOutcome(detail, pred.sport) ?? null;
          sportyBetOutcomeCache.set(evId, sbOutcome);
        }
        if (sbOutcome) {
          providerOutcomes.push(sbOutcome);
        }
      }
    }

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

    const effectiveSport =
      (!rawSportPrefix || rawSportPrefix === 'unknown') && outcome.scoreUnit === 'goals'
        ? 'Football'
        : pred.sport;

    const settledLeg = settleStage4SingleLeg({
      market: pred.market,
      selection: pred.ourSelection,
      homeTeam: pred.homeTeam,
      awayTeam: pred.awayTeam,
      sport: effectiveSport,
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
    invalidateSourceCalibrationCache();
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
      const sportPrefix = rp.sport.toLowerCase();
      const fdOutcome = lookupVerifiedOutcomeByTeamMatch(fdScoresByDate.get(rp.dateKey) ?? new Map(), null, rp.homeTeam, rp.awayTeam);
      const apiOutcome = lookupVerifiedOutcomeByTeamMatch(apiSportsByDate.get(rp.dateKey) ?? new Map(), sportPrefix, rp.homeTeam, rp.awayTeam);
      const espnOutcome = lookupVerifiedOutcomeByTeamMatch(espnByDate.get(rp.dateKey) ?? new Map(), sportPrefix, rp.homeTeam, rp.awayTeam);
      const lsOutcome = lookupVerifiedOutcomeByTeamMatch(liveScoreByDate.get(rp.dateKey) ?? new Map(), sportPrefix, rp.homeTeam, rp.awayTeam);
      const outcome = reconcileVerifiedOutcomes(
        [fdOutcome, apiOutcome, espnOutcome, lsOutcome].filter((item): item is VerifiedOutcome => item !== undefined)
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

export interface BackfillHistoryReport {
  batchId: string;
  datesScanned: string[];
  analyzedChecked: number;
  analyzedSettled: number;
  rawChecked: number;
  rawSettled: number;
  unconfirmed: number;
  bySport: Array<{ sport: string; checked: number; settled: number; won: number; lost: number }>;
}

export interface BackfillBatchSummary {
  batchId: string;
  createdAt: string;
  revertedAt: string | null;
  totalRows: number;
  insertedRawCount: number;
  settledExistingCount: number;
}

/**
 * Read-only preview of historical dates, unsettled analyzed rows, and raw rows
 * eligible for backfill without mutating any database records.
 */
export async function previewHistoricalBackfill(options?: {
  maxDates?: number;
}): Promise<BackfillPreviewReport> {
  if (!isPostgresConfigured()) {
    return {
      datesToScan: [],
      unsettledAnalyzedCount: 0,
      rawCandidateCount: 0,
      bySport: [],
      estimatedProviders: [],
    };
  }
  const todayKey = getLagosDateKey();
  const maxDates = Math.max(1, Math.min(60, options?.maxDates ?? 30));

  const [analyzedDates, rawDates, analyzedBySport, rawBySport] = await Promise.all([
    db
      .prepare(
        `SELECT DISTINCT date_key FROM analyzed_predictions
         WHERE date_key < ? AND status IN ('PENDING', 'RESULT UNCONFIRMED') AND is_latest_revision = 1
         ORDER BY date_key DESC LIMIT ?`
      )
      .all(todayKey, maxDates) as Promise<Array<{ date_key: string }>>,
    db
      .prepare(
        `SELECT DISTINCT date_key FROM raw_predictions
         WHERE date_key < ? AND is_duplicate = 0
         ORDER BY date_key DESC LIMIT ?`
      )
      .all(todayKey, maxDates) as Promise<Array<{ date_key: string }>>,
    db
      .prepare(
        `SELECT COALESCE(NULLIF(TRIM(sport), ''), 'Unknown') AS sport, COUNT(*) AS cnt
         FROM analyzed_predictions
         WHERE date_key < ? AND status IN ('PENDING', 'RESULT UNCONFIRMED') AND is_latest_revision = 1
         GROUP BY COALESCE(NULLIF(TRIM(sport), ''), 'Unknown')`
      )
      .all(todayKey) as Promise<Array<{ sport: string; cnt: number }>>,
    db
      .prepare(
        `SELECT COALESCE(NULLIF(TRIM(sport), ''), 'Unknown') AS sport, COUNT(*) AS cnt
         FROM raw_predictions
         WHERE date_key < ? AND is_duplicate = 0
         GROUP BY COALESCE(NULLIF(TRIM(sport), ''), 'Unknown')`
      )
      .all(todayKey) as Promise<Array<{ sport: string; cnt: number }>>,
  ]);

  const datesToScan = Array.from(
    new Set([
      ...analyzedDates.map((r) => String(r.date_key)),
      ...rawDates.map((r) => String(r.date_key)),
    ])
  )
    .sort()
    .slice(-maxDates);

  const sportMap = new Map<string, { sport: string; unsettledAnalyzed: number; rawCandidates: number; providerAvailable: boolean }>();
  let unsettledAnalyzedCount = 0;
  let rawCandidateCount = 0;

  for (const r of analyzedBySport) {
    const sport = String(r.sport || 'Unknown');
    const c = Number(r.cnt ?? 0);
    unsettledAnalyzedCount += c;
    const cur = sportMap.get(sport) ?? {
      sport,
      unsettledAnalyzed: 0,
      rawCandidates: 0,
      providerAvailable: hasFreeSettlementProvider(sport),
    };
    cur.unsettledAnalyzed += c;
    sportMap.set(sport, cur);
  }
  for (const r of rawBySport) {
    const sport = String(r.sport || 'Unknown');
    const c = Number(r.cnt ?? 0);
    rawCandidateCount += c;
    const cur = sportMap.get(sport) ?? {
      sport,
      unsettledAnalyzed: 0,
      rawCandidates: 0,
      providerAvailable: hasFreeSettlementProvider(sport),
    };
    cur.rawCandidates += c;
    sportMap.set(sport, cur);
  }

  const estimatedProviders = ['ESPN Scoreboard (Free)'];
  if (process.env.FOOTBALL_DATA_API_KEY?.trim()) estimatedProviders.push('Football-Data.org');
  if (process.env.API_SPORTS_KEY?.trim()) estimatedProviders.push('API-Sports');
  estimatedProviders.push('OpenLigaDB DEL/DEL2 (ODbL 1.0)');
  if (process.env.EUROLEAGUE_LIVE_FEED_ENABLED === 'true') estimatedProviders.push('EuroLeague v2 (opt-in)');

  return {
    datesToScan,
    unsettledAnalyzedCount,
    rawCandidateCount,
    bySport: Array.from(sportMap.values()).sort(
      (a, b) => b.unsettledAnalyzed + b.rawCandidates - (a.unsettledAnalyzed + a.rawCandidates)
    ),
    estimatedProviders,
  };
}

/**
 * Backfills historical settlement by checking ALL past dates (date_key < todayLagos)
 * across both unsettled analyzed_predictions (including SOURCE_ONLY/REJECTED) and
 * unmatched raw_predictions wherever verified free external results exist.
 * Never fabricates scores or outcomes.
 */
export async function backfillHistoricalPredictionsSettlement(options?: {
  maxDates?: number;
}): Promise<BackfillHistoryReport> {
  const batchId = `bf_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  if (!isPostgresConfigured()) {
    return {
      batchId,
      datesScanned: [],
      analyzedChecked: 0,
      analyzedSettled: 0,
      rawChecked: 0,
      rawSettled: 0,
      unconfirmed: 0,
      bySport: [],
    };
  }

  const todayKey = getLagosDateKey();
  const maxDates = Math.max(1, Math.min(60, options?.maxDates ?? 30));

  const [analyzedDateRows, rawDateRows] = await Promise.all([
    db
      .prepare(
        `SELECT DISTINCT date_key FROM analyzed_predictions
         WHERE date_key < ? AND status IN ('PENDING', 'RESULT UNCONFIRMED') AND is_latest_revision = 1
         ORDER BY date_key DESC LIMIT ?`
      )
      .all(todayKey, maxDates) as Promise<Array<{ date_key: string }>>,
    db
      .prepare(
        `SELECT DISTINCT date_key FROM raw_predictions
         WHERE date_key < ? AND is_duplicate = 0
         ORDER BY date_key DESC LIMIT ?`
      )
      .all(todayKey, maxDates) as Promise<Array<{ date_key: string }>>,
  ]);

  const dateSet = new Set<string>([
    ...analyzedDateRows.map((r) => String(r.date_key)),
    ...rawDateRows.map((r) => String(r.date_key)),
  ]);
  const datesScanned = Array.from(dateSet).sort().slice(-maxDates);

  let analyzedChecked = 0;
  let analyzedSettled = 0;
  let rawChecked = 0;
  let rawSettled = 0;
  let unconfirmed = 0;
  const sportStats = new Map<string, { sport: string; checked: number; settled: number; won: number; lost: number }>();

  const bump = (sport: string, didSettle: boolean, status?: PredictionStatus) => {
    const sp = (sport || 'Unknown').trim();
    const cur = sportStats.get(sp) ?? { sport: sp, checked: 0, settled: 0, won: 0, lost: 0 };
    cur.checked += 1;
    if (didSettle) {
      cur.settled += 1;
      if (status === 'WON') cur.won += 1;
      else if (status === 'LOST') cur.lost += 1;
    }
    sportStats.set(sp, cur);
  };

  for (const dk of datesScanned) {
    const [analyzedRows, rawRows] = await Promise.all([
      db
        .prepare(
          `SELECT id, sport, competition, fixture, home_team, away_team, market, our_selection, odds, status,
                  actual_score, settled_at, settlement_notes
           FROM analyzed_predictions
           WHERE date_key = ? AND is_latest_revision = 1`
        )
        .all(dk) as Promise<Array<Record<string, unknown>>>,
      db
        .prepare(
          `SELECT id, source_id, source_name, sport, competition, fixture, home_team, away_team, start_time, market, selection, odds
           FROM raw_predictions
           WHERE date_key = ? AND is_duplicate = 0`
        )
        .all(dk) as Promise<Array<Record<string, unknown>>>,
    ]);

    const sportsForDate = new Set<string>();
    for (const r of analyzedRows) {
      if (r.status === 'PENDING' || r.status === 'RESULT UNCONFIRMED') {
        sportsForDate.add(String(r.sport || '').toLowerCase());
      }
    }
    for (const r of rawRows) {
      sportsForDate.add(String(r.sport || '').toLowerCase());
    }
    sportsForDate.delete('');
    sportsForDate.delete('unknown');
    if (sportsForDate.size === 0) continue;

    const [fdMap, asMap, espnMap, lsMap, olMap, elMap] = await Promise.all([
      sportsForDate.has('football') ? fetchFootballDataScores(dk) : Promise.resolve(new Map<string, VerifiedOutcome>()),
      fetchApiSportsScoresForDate(dk, sportsForDate),
      fetchEspnCompletedScoresForDate(dk, sportsForDate),
      fetchLiveScoreCompletedScoresForDate(dk, sportsForDate),
      fetchOpenLigaDbHockeyScoresForDate(dk, sportsForDate),
      fetchOptionalEuroLeagueScoresForDate(dk, sportsForDate),
    ]);

    if (fdMap.size === 0 && asMap.size === 0 && espnMap.size === 0 && lsMap.size === 0 && olMap.size === 0 && elMap.size === 0) {
      continue;
    }

    const coveredAnalyzedKeys = new Set<string>();

    // 1. Settle all unsettled analyzed_predictions (PUBLISHED, RISKY, SOURCE_ONLY, REJECTED)
    for (const row of analyzedRows) {
      const sport = String(row.sport || '');
      const homeTeam = String(row.home_team || '');
      const awayTeam = String(row.away_team || '');
      const market = String(row.market || '');
      const selection = String(row.our_selection || '');
      const sportPrefix = sport.toLowerCase();
      const teamKey = `${canonicalTeamKey(homeTeam)}::${canonicalTeamKey(awayTeam)}`;
      const sportTeamKey = `${sportPrefix}::${teamKey}`;
      coveredAnalyzedKeys.add(`${sportTeamKey}::${market.toLowerCase()}::${selection.toLowerCase()}`);

      const st = String(row.status || 'PENDING');
      if (st !== 'PENDING' && st !== 'RESULT UNCONFIRMED') continue;
      if (!homeTeam || !awayTeam || !market || !selection) continue;

      analyzedChecked += 1;
      const outcomes = [
        lookupVerifiedOutcomeByTeamMatch(fdMap, null, homeTeam, awayTeam),
        lookupVerifiedOutcomeByTeamMatch(asMap, sportPrefix, homeTeam, awayTeam),
        lookupVerifiedOutcomeByTeamMatch(espnMap, sportPrefix, homeTeam, awayTeam),
        lookupVerifiedOutcomeByTeamMatch(lsMap, sportPrefix, homeTeam, awayTeam),
        lookupVerifiedOutcomeByTeamMatch(olMap, sportPrefix, homeTeam, awayTeam),
        lookupVerifiedOutcomeByTeamMatch(elMap, sportPrefix, homeTeam, awayTeam),
      ].filter((x): x is VerifiedOutcome => x !== undefined);
      const outcome = reconcileVerifiedOutcomes(outcomes);
      if (!outcome) {
        unconfirmed += 1;
        bump(sport, false);
        continue;
      }

      const settledLeg = settleStage4SingleLeg({
        market,
        selection,
        homeTeam,
        awayTeam,
        sport,
        odds: row.odds !== null && row.odds !== undefined ? Number(row.odds) : 1,
        homeScore: outcome.homeScore,
        awayScore: outcome.awayScore,
        eventState: outcome.eventState,
        scoreUnit: outcome.scoreUnit,
        scoreScope: outcome.scoreScope,
        wentToOvertime: outcome.wentToOvertime,
      });
      const finalStatus: PredictionStatus = mapOutcomeToPredictionStatus(settledLeg.outcome);
      if (finalStatus === 'RESULT UNCONFIRMED') {
        unconfirmed += 1;
        bump(sport, false);
        continue;
      }

      const scoreStr =
        outcome.homeScore !== null && outcome.awayScore !== null
          ? `${outcome.homeScore}-${outcome.awayScore}`
          : null;
      const auditNow = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO backfill_audit_log (
             batch_id, prediction_id, date_key, sport, action_type,
             prev_status, prev_actual_score, prev_settled_at, prev_settlement_notes,
             new_status, new_actual_score, provider, created_at
           ) VALUES (?, ?, ?, ?, 'SETTLED_EXISTING', ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          batchId,
          String(row.id),
          dk,
          sport,
          st,
          row.actual_score ? String(row.actual_score) : null,
          row.settled_at ? String(row.settled_at) : null,
          row.settlement_notes ? String(row.settlement_notes) : null,
          finalStatus,
          scoreStr,
          outcome.provider,
          auditNow
        );
      await settlePredictionRecord({
        id: String(row.id),
        status: finalStatus,
        actualScore: scoreStr,
        settlementNotes: `[BACKFILL ${batchId} ${settledLeg.outcome}] ${settledLeg.notes} (${outcome.provider})`,
        provider: outcome.provider,
        dateKey: dk,
        fixture: String(row.fixture || `${homeTeam} vs ${awayTeam}`),
      });
      await db
        .prepare(`UPDATE analyzed_predictions SET is_backfilled = 1, backfill_batch_id = ? WHERE id = ?`)
        .run(batchId, String(row.id));
      analyzedSettled += 1;
      bump(sport, true, finalStatus);
    }

    // 2. Settle unmatched raw_predictions where a verified free result exists
    for (const raw of rawRows) {
      const sport = String(raw.sport || '');
      const homeTeam = String(raw.home_team || '');
      const awayTeam = String(raw.away_team || '');
      const market = String(raw.market || '');
      const selection = String(raw.selection || '');
      if (!sport || sport === 'Unknown' || !homeTeam || !awayTeam || !market || !selection) continue;

      const teamKey = `${canonicalTeamKey(homeTeam)}::${canonicalTeamKey(awayTeam)}`;
      const sportTeamKey = `${sport.toLowerCase()}::${teamKey}`;
      const matchKey = `${sportTeamKey}::${market.toLowerCase()}::${selection.toLowerCase()}`;
      if (coveredAnalyzedKeys.has(matchKey)) continue;

      const outcomes = [
        fdMap.get(teamKey),
        asMap.get(sportTeamKey),
        espnMap.get(sportTeamKey),
        olMap.get(sportTeamKey),
        elMap.get(sportTeamKey),
      ].filter((x): x is VerifiedOutcome => x !== undefined);
      if (outcomes.length === 0) continue;

      rawChecked += 1;
      const outcome = reconcileVerifiedOutcomes(outcomes);
      if (!outcome) {
        unconfirmed += 1;
        bump(sport, false);
        continue;
      }

      const settledRes = settlePredictionMarket({
        market,
        selection,
        homeTeam,
        awayTeam,
        homeScore: outcome.homeScore,
        awayScore: outcome.awayScore,
        eventState: outcome.eventState,
        sport,
        scoreUnit: outcome.scoreUnit,
        scoreScope: outcome.scoreScope,
        wentToOvertime: outcome.wentToOvertime,
      });
      if (settledRes.status !== 'WON' && settledRes.status !== 'LOST') {
        unconfirmed += 1;
        bump(sport, false);
        continue;
      }

      const rawPredId = `raw_bf_${String(raw.id).slice(0, 20)}`;
      const scoreStr =
        outcome.homeScore !== null && outcome.awayScore !== null
          ? `${outcome.homeScore}-${outcome.awayScore}`
          : null;
      const nowIso = new Date().toISOString();
      const rawOdds = raw.odds !== null && raw.odds !== undefined ? Number(raw.odds) : null;
      const impliedProb = rawOdds && rawOdds > 1 ? Number((1 / rawOdds).toFixed(4)) : null;

      await db
        .prepare(
          `INSERT INTO analyzed_predictions (
             id, date_key, fixture_key, sport, competition, fixture, home_team, away_team,
             start_time, market, our_selection, source_ids_json, source_names_json,
             source_attributions_json, odds, implied_probability, estimated_probability,
             expected_value, value_classification, confidence, decision, decision_reason,
             supporting_evidence_json, risk_factors_json, analytical_explanation, main_risk_warning,
             status, actual_score, settled_at, settlement_notes, model_version, created_at,
             source_agreement, methodology, alternative_markets_json, external_signals_json,
             evidence_level, tier, revision, is_latest_revision, is_backfilled, backfill_batch_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, ?)
           ON CONFLICT (id) DO UPDATE SET
             status = EXCLUDED.status,
             actual_score = COALESCE(EXCLUDED.actual_score, analyzed_predictions.actual_score),
             settled_at = COALESCE(analyzed_predictions.settled_at, EXCLUDED.settled_at),
             settlement_notes = EXCLUDED.settlement_notes,
             is_backfilled = 1,
             backfill_batch_id = EXCLUDED.backfill_batch_id`
        )
        .run(
          rawPredId,
          dk,
          sportTeamKey,
          sport,
          String(raw.competition || ''),
          String(raw.fixture || `${homeTeam} vs ${awayTeam}`),
          homeTeam,
          awayTeam,
          String(raw.start_time || ''),
          market,
          selection,
          JSON.stringify([String(raw.source_id || '')].filter(Boolean)),
          JSON.stringify([String(raw.source_name || '')].filter(Boolean)),
          '[]',
          rawOdds,
          impliedProb,
          0.5,
          null,
          'FAIR_VALUE',
          'SOURCE ONLY',
          'SOURCE_ONLY',
          'Historical raw prediction backfilled from verified free score feed for source calibration.',
          '[]',
          '[]',
          'Backfilled raw prediction settled solely from verified external result.',
          'Source-only historical backfill record (not a BetPulse published recommendation).',
          settledRes.status,
          scoreStr,
          nowIso,
          `[RAW BACKFILL ${batchId}] ${settledRes.notes} (${outcome.provider})`,
          'raw_backfill_v1',
          nowIso,
          'SINGLE_SOURCE',
          'Historical Raw Backfill',
          '[]',
          '[]',
          'L0',
          'TIER_C',
          batchId
        );

      await db
        .prepare(
          `INSERT INTO backfill_audit_log (
             batch_id, prediction_id, date_key, sport, action_type,
             prev_status, prev_actual_score, prev_settled_at, prev_settlement_notes,
             new_status, new_actual_score, provider, created_at
           ) VALUES (?, ?, ?, ?, 'INSERTED_RAW_BACKFILL', NULL, NULL, NULL, NULL, ?, ?, ?, ?)`
        )
        .run(batchId, rawPredId, dk, sport, settledRes.status, scoreStr, outcome.provider, nowIso);

      coveredAnalyzedKeys.add(matchKey);
      rawSettled += 1;
      bump(sport, true, settledRes.status);
    }
  }

  if (analyzedSettled > 0 || rawSettled > 0) {
    invalidateSourceCalibrationCache();
    await maybeRecordCalibrationSnapshot().catch(() => {});
  }

  return {
    batchId,
    datesScanned,
    analyzedChecked,
    analyzedSettled,
    rawChecked,
    rawSettled,
    unconfirmed,
    bySport: Array.from(sportStats.values()).sort((a, b) => b.settled - a.settled || b.checked - a.checked),
  };
}

export async function listBackfillBatches(limit = 20): Promise<BackfillBatchSummary[]> {
  if (!isPostgresConfigured()) return [];
  const rows = (await db
    .prepare(
      `SELECT batch_id,
              MIN(created_at) AS created_at,
              MAX(reverted_at) AS reverted_at,
              COUNT(*) AS total_rows,
              SUM(CASE WHEN action_type = 'INSERTED_RAW_BACKFILL' THEN 1 ELSE 0 END) AS inserted_raw_count,
              SUM(CASE WHEN action_type = 'SETTLED_EXISTING' THEN 1 ELSE 0 END) AS settled_existing_count
       FROM backfill_audit_log
       GROUP BY batch_id
       ORDER BY MIN(created_at) DESC
       LIMIT ?`
    )
    .all(Math.max(1, Math.min(100, limit)))) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    batchId: String(r.batch_id),
    createdAt: String(r.created_at),
    revertedAt: r.reverted_at ? String(r.reverted_at) : null,
    totalRows: Number(r.total_rows ?? 0),
    insertedRawCount: Number(r.inserted_raw_count ?? 0),
    settledExistingCount: Number(r.settled_existing_count ?? 0),
  }));
}

export async function revertBackfillBatch(batchId: string): Promise<{
  batchId: string;
  deletedRawRows: number;
  restoredExistingRows: number;
  skippedReferencedRows: number;
}> {
  if (!isPostgresConfigured()) {
    return { batchId, deletedRawRows: 0, restoredExistingRows: 0, skippedReferencedRows: 0 };
  }
  const cleanId = batchId.trim();
  if (!cleanId) {
    throw new Error('batchId is required to revert a backfill batch.');
  }
  const entries = (await db
    .prepare(
      `SELECT * FROM backfill_audit_log
       WHERE batch_id = ? AND reverted_at IS NULL
       ORDER BY id DESC`
    )
    .all(cleanId)) as Array<Record<string, unknown>>;

  if (entries.length === 0) {
    return { batchId: cleanId, deletedRawRows: 0, restoredExistingRows: 0, skippedReferencedRows: 0 };
  }

  let deletedRawRows = 0;
  let restoredExistingRows = 0;
  let skippedReferencedRows = 0;
  const nowIso = new Date().toISOString();

  for (const e of entries) {
    const predId = String(e.prediction_id);
    const action = String(e.action_type);
    if (action === 'INSERTED_RAW_BACKFILL') {
      const ref = (await db
        .prepare(`SELECT COUNT(*) AS c FROM betpulse_ticket_legs WHERE prediction_id = ?`)
        .get(predId)
        .catch(() => ({ c: 0 }))) as { c?: number } | undefined;
      if (Number(ref?.c ?? 0) > 0) {
        skippedReferencedRows += 1;
        continue;
      }
      await db
        .prepare(`DELETE FROM analyzed_predictions WHERE id = ? AND is_backfilled = 1 AND backfill_batch_id = ?`)
        .run(predId, cleanId);
      deletedRawRows += 1;
    } else if (action === 'SETTLED_EXISTING') {
      await db
        .prepare(
          `UPDATE analyzed_predictions
           SET status = ?, actual_score = ?, settled_at = ?, settlement_notes = ?,
               is_backfilled = 0, backfill_batch_id = NULL
           WHERE id = ? AND backfill_batch_id = ?`
        )
        .run(
          String(e.prev_status || 'PENDING'),
          e.prev_actual_score !== null && e.prev_actual_score !== undefined ? String(e.prev_actual_score) : null,
          e.prev_settled_at !== null && e.prev_settled_at !== undefined ? String(e.prev_settled_at) : null,
          e.prev_settlement_notes !== null && e.prev_settlement_notes !== undefined ? String(e.prev_settlement_notes) : null,
          predId,
          cleanId
        );
      restoredExistingRows += 1;
    }
    await db
      .prepare(`UPDATE backfill_audit_log SET reverted_at = ? WHERE id = ?`)
      .run(nowIso, e.id);
  }

  invalidateSourceCalibrationCache();
  await maybeRecordCalibrationSnapshot().catch(() => {});

  return { batchId: cleanId, deletedRawRows, restoredExistingRows, skippedReferencedRows };
}

