import type { SportyBetRawEvent } from '../sportybet/slipBuilder';

export interface SportyBetUpcomingResponsePayload {
  bizCode?: number;
  message?: string;
  data?: {
    totalNum?: number;
    tournaments?: Array<{
      id: string;
      name: string;
      events?: SportyBetRawEvent[];
    }>;
  };
}

export interface SportyBetEventDetailResponsePayload {
  bizCode?: number;
  message?: string;
  data?: SportyBetRawEvent;
}

export interface SportyBetShareResponsePayload {
  bizCode?: number;
  message?: string;
  data?: {
    shareCode?: string;
    shareURL?: string;
    unavailableOutcomes?: Array<{ eventId?: string; marketId?: string; outcomeId?: string }>;
    outcomes?: Array<{
      eventId: string;
      homeTeamName?: string;
      awayTeamName?: string;
      status?: number;
      markets?: Array<{
        id: string;
        specifier?: string;
        status?: number;
        banned?: boolean;
        outcomes?: Array<{ id: string; odds?: string | number; isActive?: number; desc?: string }>;
      }>;
    }>;
  };
}

export const SPORTYBET_UPCOMING_FIXTURE: SportyBetUpcomingResponsePayload = {
  bizCode: 10000,
  message: 'OK',
  data: {
    totalNum: 2,
    tournaments: [
      {
        id: 'sr:tournament:17',
        name: 'Premier League',
        events: [
          {
            eventId: 'sr:match:990001',
            estimateStartTime: Date.parse('2099-12-18T19:30:00.000Z'),
            status: 0,
            homeTeamName: 'Arsenal',
            awayTeamName: 'Chelsea',
            markets: [
              {
                id: '1',
                desc: '1X2',
                status: 0,
                outcomes: [
                  { id: '1', desc: 'Home', odds: '1.82', isActive: 1 },
                  { id: '2', desc: 'Draw', odds: '3.60', isActive: 1 },
                  { id: '3', desc: 'Away', odds: '4.25', isActive: 1 },
                ],
              },
            ],
          },
        ],
      },
      {
        id: 'sr:tournament:132',
        name: 'NBA',
        events: [
          {
            eventId: 'sr:match:990002',
            estimateStartTime: Date.parse('2099-12-18T22:00:00.000Z'),
            status: 0,
            homeTeamName: 'Boston Celtics',
            awayTeamName: 'Miami Heat',
            markets: [
              {
                id: '186',
                desc: 'Winner (incl. overtime)',
                status: 0,
                outcomes: [
                  { id: '4', desc: 'Home', odds: '1.48', isActive: 1 },
                  { id: '5', desc: 'Away', odds: '2.65', isActive: 1 },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
};

export const SPORTYBET_EVENT_DETAIL_FIXTURE: SportyBetEventDetailResponsePayload = {
  bizCode: 10000,
  message: 'OK',
  data: {
    eventId: 'sr:match:990001',
    estimateStartTime: Date.parse('2099-12-18T19:30:00.000Z'),
    status: 0,
    homeTeamName: 'Arsenal',
    awayTeamName: 'Chelsea',
    markets: [
      {
        id: '1',
        desc: '1X2',
        status: 0,
        outcomes: [
          { id: '1', desc: 'Home', odds: '1.82', isActive: 1 },
          { id: '2', desc: 'Draw', odds: '3.60', isActive: 1 },
          { id: '3', desc: 'Away', odds: '4.25', isActive: 1 },
        ],
      },
      {
        id: '18',
        specifier: 'total=2.5',
        desc: 'Total',
        status: 0,
        outcomes: [
          { id: '12', desc: 'Over 2.5', odds: '1.90', isActive: 1 },
          { id: '13', desc: 'Under 2.5', odds: '1.88', isActive: 1 },
        ],
      },
      {
        id: '29',
        desc: 'Both Teams To Score',
        status: 1,
        outcomes: [
          { id: '74', desc: 'Yes', odds: '1.85', isActive: 0 },
          { id: '76', desc: 'No', odds: '1.92', isActive: 0 },
        ],
      },
    ],
  },
};

export const SPORTYBET_SHARE_CREATE_FIXTURE: SportyBetShareResponsePayload = {
  bizCode: 10000,
  message: 'OK',
  data: {
    shareCode: 'BPX94K2',
    shareURL: 'https://www.sportybet.com/ng/?shareCode=BPX94K2',
    unavailableOutcomes: [],
    outcomes: [
      {
        eventId: 'sr:match:990001',
        homeTeamName: 'Arsenal',
        awayTeamName: 'Chelsea',
        status: 0,
        markets: [
          {
            id: '1',
            specifier: '',
            status: 0,
            banned: false,
            outcomes: [{ id: '1', desc: 'Home', odds: '1.82', isActive: 1 }],
          },
        ],
      },
    ],
  },
};

export const SPORTYBET_SHARE_VERIFY_FIXTURE: SportyBetShareResponsePayload = {
  bizCode: 10000,
  message: 'OK',
  data: {
    shareCode: 'BPX94K2',
    shareURL: 'https://www.sportybet.com/ng/?shareCode=BPX94K2',
    unavailableOutcomes: [],
    outcomes: SPORTYBET_SHARE_CREATE_FIXTURE.data!.outcomes,
  },
};

export interface SchemaValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateUpcomingPayloadSchema(payload: unknown): SchemaValidationResult {
  const errors: string[] = [];
  if (!payload || typeof payload !== 'object') {
    return { valid: false, errors: ['Payload is not a JSON object.'] };
  }
  const p = payload as Record<string, unknown>;
  if (typeof p.bizCode !== 'number') errors.push('Missing numeric bizCode.');
  const data = p.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== 'object') {
    errors.push('Missing data object.');
    return { valid: false, errors };
  }
  if (!Array.isArray(data.tournaments)) {
    errors.push('data.tournaments must be an array.');
    return { valid: false, errors };
  }
  for (const t of data.tournaments.slice(0, 3)) {
    if (!t || typeof t !== 'object') {
      errors.push('Tournament entry is not an object.');
      continue;
    }
    const tour = t as Record<string, unknown>;
    if (!Array.isArray(tour.events)) {
      errors.push('Tournament.events must be an array.');
      continue;
    }
    for (const ev of tour.events.slice(0, 2)) {
      const evObj = ev as Record<string, unknown>;
      if (typeof evObj?.eventId !== 'string' || !evObj.eventId) errors.push('Event missing string eventId.');
      if (typeof evObj?.homeTeamName !== 'string') errors.push('Event missing homeTeamName.');
      if (typeof evObj?.awayTeamName !== 'string') errors.push('Event missing awayTeamName.');
      if (typeof evObj?.estimateStartTime !== 'number') errors.push('Event missing numeric estimateStartTime.');
    }
  }
  return { valid: errors.length === 0, errors };
}

export function validateEventDetailPayloadSchema(payload: unknown): SchemaValidationResult {
  const errors: string[] = [];
  if (!payload || typeof payload !== 'object') {
    return { valid: false, errors: ['Payload is not a JSON object.'] };
  }
  const p = payload as Record<string, unknown>;
  if (typeof p.bizCode !== 'number') errors.push('Missing numeric bizCode.');
  const data = p.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== 'object') {
    errors.push('Missing event detail data object.');
    return { valid: false, errors };
  }
  if (typeof data.eventId !== 'string' || !data.eventId) errors.push('Missing eventId.');
  if (!Array.isArray(data.markets)) errors.push('Missing markets array.');
  return { valid: errors.length === 0, errors };
}

export function validateSharePayloadSchema(payload: unknown): SchemaValidationResult {
  const errors: string[] = [];
  if (!payload || typeof payload !== 'object') {
    return { valid: false, errors: ['Payload is not a JSON object.'] };
  }
  const p = payload as Record<string, unknown>;
  if (typeof p.bizCode !== 'number') errors.push('Missing numeric bizCode.');
  const data = p.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== 'object') {
    errors.push('Missing share data object.');
    return { valid: false, errors };
  }
  if (data.outcomes !== undefined && !Array.isArray(data.outcomes)) {
    errors.push('data.outcomes must be an array when present.');
  }
  if (data.unavailableOutcomes !== undefined && !Array.isArray(data.unavailableOutcomes)) {
    errors.push('data.unavailableOutcomes must be an array when present.');
  }
  return { valid: errors.length === 0, errors };
}
