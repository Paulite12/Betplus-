import type { PredictionStatus } from '../../src/types/prediction';
import { canonicalTeamKey } from '../logic/teamIdentity';

export type ApiSportsAdministrativeEventState =
  | 'POSTPONED'
  | 'ABANDONED'
  | 'CANCELLED'
  | 'RETIRED';

/**
 * Convert documented API-Sports short event statuses into lifecycle states.
 * Unknown and in-progress statuses intentionally return null.
 */
export function mapApiSportsEventState(status: string): ApiSportsAdministrativeEventState | null {
  switch (status.trim().toUpperCase()) {
    case 'POST':
    case 'PST':
      return 'POSTPONED';
    case 'ABD':
      return 'ABANDONED';
    case 'CANC':
      return 'CANCELLED';
    case 'RET':
      return 'RETIRED';
    default:
      return null;
  }
}

/** Only confirmed terminal outcomes receive a settled_at timestamp. */
export function isFinalPredictionStatus(status: PredictionStatus): boolean {
  return status === 'WON' || status === 'LOST' || status === 'VOID' || status === 'ABANDONED';
}

export type VerifiedScoreUnit = 'goals' | 'points' | 'runs' | 'sets' | 'games' | 'maps';
export type VerifiedScoreScope = 'REGULATION' | 'FINAL_INCL_OVERTIME';

export interface VerifiedOutcome {
  homeScore: number | null;
  awayScore: number | null;
  eventState: 'FINISHED' | 'POSTPONED' | 'ABANDONED' | 'CANCELLED' | 'RETIRED' | 'UNCONFIRMED';
  provider: string;
  notes: string;
  scoreUnit?: VerifiedScoreUnit;
  scoreScope?: VerifiedScoreScope;
  wentToOvertime?: boolean;
}

/**
 * Parse the documented API-Sports Baseball games response.
 * If a team pairing occurs more than once on the same date (for example, a
 * doubleheader), it is deliberately excluded because the current prediction
 * record does not retain the provider's game ID or scheduled start timestamp.
 */
export function parseApiSportsBaseballGames(payload: unknown): Map<string, VerifiedOutcome> {
  const result = new Map<string, VerifiedOutcome>();
  const seenKeys = new Set<string>();
  const ambiguousKeys = new Set<string>();
  const response = (payload as {
    response?: Array<{
      status?: { short?: string };
      teams?: { home?: { name?: string }; away?: { name?: string } };
      scores?: {
        home?: { total?: number | null };
        away?: { total?: number | null };
      };
    }>;
  } | null)?.response ?? [];

  for (const game of response) {
    const home = game.teams?.home?.name;
    const away = game.teams?.away?.name;
    if (!home || !away) continue;

    const key = `baseball::${canonicalTeamKey(home)}::${canonicalTeamKey(away)}`;
    if (ambiguousKeys.has(key)) continue;
    if (seenKeys.has(key)) {
      result.delete(key);
      ambiguousKeys.add(key);
      continue;
    }
    seenKeys.add(key);

    const status = game.status?.short?.trim().toUpperCase() ?? '';
    const homeScore = game.scores?.home?.total;
    const awayScore = game.scores?.away?.total;

    if (
      status === 'FT' &&
      typeof homeScore === 'number' &&
      Number.isFinite(homeScore) &&
      typeof awayScore === 'number' &&
      Number.isFinite(awayScore)
    ) {
      result.set(key, {
        homeScore,
        awayScore,
        eventState: 'FINISHED',
        provider: 'API-Sports Baseball',
        notes: 'Verified final baseball score via API-Sports.',
        scoreUnit: 'runs', scoreScope: 'FINAL_INCL_OVERTIME', wentToOvertime: false,
      });
      continue;
    }

    const eventState = mapApiSportsEventState(status);
    if (eventState) {
      result.set(key, {
        homeScore: null,
        awayScore: null,
        eventState,
        provider: 'API-Sports Baseball',
        notes: `${eventState} per API-Sports Baseball (status ${status}).`,
      });
    }
  }

  return result;
}

/**
 * Parse the documented API-Sports Rugby games response.
 * Duplicate home/away pairings on one date are omitted because the current
 * prediction record does not preserve provider game IDs.
 */
export function parseApiSportsRugbyGames(payload: unknown): Map<string, VerifiedOutcome> {
  const result = new Map<string, VerifiedOutcome>();
  const seenKeys = new Set<string>();
  const ambiguousKeys = new Set<string>();
  const response = (payload as {
    response?: Array<{
      status?: { short?: string };
      teams?: { home?: { name?: string }; away?: { name?: string } };
      scores?: { home?: number | null; away?: number | null };
    }>;
  } | null)?.response ?? [];

  for (const game of response) {
    const home = game.teams?.home?.name;
    const away = game.teams?.away?.name;
    if (!home || !away) continue;

    const key = `rugby::${canonicalTeamKey(home)}::${canonicalTeamKey(away)}`;
    if (ambiguousKeys.has(key)) continue;
    if (seenKeys.has(key)) {
      result.delete(key);
      ambiguousKeys.add(key);
      continue;
    }
    seenKeys.add(key);

    const status = game.status?.short?.trim().toUpperCase() ?? '';
    const homeScore = game.scores?.home;
    const awayScore = game.scores?.away;

    if (
      (status === 'FT' || status === 'AET') &&
      typeof homeScore === 'number' &&
      Number.isFinite(homeScore) &&
      typeof awayScore === 'number' &&
      Number.isFinite(awayScore)
    ) {
      result.set(key, {
        homeScore,
        awayScore,
        eventState: 'FINISHED',
        provider: 'API-Sports Rugby',
        notes: `Verified final rugby score (${status}) via API-Sports.`,
        scoreUnit: 'points', scoreScope: 'FINAL_INCL_OVERTIME', wentToOvertime: status === 'AET',
      });
      continue;
    }

    const eventState = mapApiSportsEventState(status);
    if (eventState) {
      result.set(key, {
        homeScore: null,
        awayScore: null,
        eventState,
        provider: 'API-Sports Rugby',
        notes: `${eventState} per API-Sports Rugby (status ${status}).`,
      });
    }
  }

  return result;
}

/**
 * Reconcile independent providers before using a result to settle a prediction.
 * A disagreement is deliberately returned as UNCONFIRMED rather than selecting
 * one provider's score silently.
 */
export function reconcileVerifiedOutcomes(outcomes: VerifiedOutcome[]): VerifiedOutcome | null {
  if (outcomes.length === 0) return null;
  if (outcomes.length === 1) return outcomes[0];

  const first = outcomes[0];
  const providers = [...new Set(outcomes.map((outcome) => outcome.provider))];
  const agrees = outcomes.every((outcome) =>
    outcome.eventState === first.eventState &&
    outcome.homeScore === first.homeScore &&
    outcome.awayScore === first.awayScore &&
    (outcome.scoreUnit ?? 'goals') === (first.scoreUnit ?? 'goals') &&
    (outcome.scoreScope ?? 'REGULATION') === (first.scoreScope ?? 'REGULATION') &&
    (outcome.wentToOvertime ?? false) === (first.wentToOvertime ?? false)
  );

  if (!agrees) {
    return {
      homeScore: null,
      awayScore: null,
      eventState: 'UNCONFIRMED',
      provider: providers.join(' + '),
      notes: 'Independent score providers disagree on the fixture status or final score; automatic settlement withheld.',
    };
  }

  return {
    ...first,
    provider: providers.join(' + '),
    notes: `Independent providers agree. ${first.notes}`,
  };
}
