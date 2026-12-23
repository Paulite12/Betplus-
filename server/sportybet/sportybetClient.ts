import crypto from 'node:crypto';
import type {
  AnalyzedPrediction,
  DeVigMethod,
  EventNotFoundReasonCode,
  OddsSnapshotRecord,
  SportyBetAvailabilityStatus,
  SportyBetSlipSelection,
} from '../../src/types/prediction';
import { ODDS_SNAPSHOT_TTL_MS } from '../engine/eligibilityService';
import { getLagosDateKey } from '../logic/marketMath';
import {
  getCircuitBreaker,
  recordBreakerFailure,
  recordBreakerSuccess,
} from '../safety/controlPlane';
import { SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE } from './capabilityProbe';
import {
  formatStartTimeLagos,
  mapPredictionToSportyBetMarket,
  matchSportyBetEventDetailed,
  sportybetSportIdForSport,
  type MatchedCandidate,
  type SportyBetRawEvent,
} from './slipBuilder';

export { SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE };

export function toOddsSnapshotRecord(params: {
  dateKey: string;
  predictionId: string;
  sourceOdds: number | null;
  sportybetEventId: string;
  sportybetMarketId: string;
  sportybetSpecifier: string;
  sportybetOutcomeId: string;
  sportybetMarketDesc: string;
  sportybetOutcomeDesc: string;
  sportybetOdds: number;
  availabilityStatus: SportyBetAvailabilityStatus;
  marketOutcomeOdds?: number[];
  marketProbability?: number | null;
  marketUncertainty?: number | null;
  marketMargin?: number | null;
  expectedReturnPer100?: number | null;
  pushProbability?: number | null;
  deVigMethod?: DeVigMethod | null;
  exactBookDeVig?: boolean;
  fetchedAt?: Date;
  ttlMs?: number;
}): OddsSnapshotRecord {
  const fetchedDate = params.fetchedAt ?? new Date();
  const fetchedAt = fetchedDate.toISOString();
  const expiresAt = new Date(fetchedDate.getTime() + (params.ttlMs ?? ODDS_SNAPSHOT_TTL_MS)).toISOString();
  const spec = params.sportybetSpecifier ?? '';
  const id = crypto
    .createHash('sha1')
    .update(
      `${params.dateKey}|${params.predictionId}|${params.sportybetEventId}|${params.sportybetMarketId}|${spec}|${params.sportybetOutcomeId}|${params.sportybetOdds}|${fetchedAt}`
    )
    .digest('hex')
    .slice(0, 16);

  return {
    id,
    dateKey: params.dateKey,
    predictionId: params.predictionId,
    sportybetEventId: params.sportybetEventId,
    sportybetMarketId: params.sportybetMarketId,
    sportybetSpecifier: spec,
    sportybetOutcomeId: params.sportybetOutcomeId,
    sportybetMarketDesc: params.sportybetMarketDesc,
    sportybetOutcomeDesc: params.sportybetOutcomeDesc,
    sportybetOdds: params.sportybetOdds,
    sourceOdds: params.sourceOdds,
    availabilityStatus: params.availabilityStatus,
    marketOutcomeOdds: params.marketOutcomeOdds,
    marketProbability: params.marketProbability ?? null,
    marketUncertainty: params.marketUncertainty ?? null,
    marketMargin: params.marketMargin ?? null,
    expectedReturnPer100: params.expectedReturnPer100 ?? null,
    pushProbability: params.pushProbability ?? null,
    deVigMethod: params.deVigMethod ?? null,
    exactBookDeVig: params.exactBookDeVig,
    fetchedAt,
    expiresAt,
  };
}

export function buildOddsSnapshotsFromVerification(
  dateKey: string,
  matchedCandidates: MatchedCandidate[],
  fetchedAt: Date = new Date()
): OddsSnapshotRecord[] {
  return matchedCandidates.map((m) =>
    toOddsSnapshotRecord({
      dateKey,
      predictionId: m.prediction.id,
      sourceOdds: m.prediction.odds,
      sportybetEventId: m.sportybetEventId,
      sportybetMarketId: m.sportybetMarketId,
      sportybetSpecifier: m.sportybetSpecifier,
      sportybetOutcomeId: m.sportybetOutcomeId,
      sportybetMarketDesc: m.sportybetMarketDesc,
      sportybetOutcomeDesc: m.sportybetOutcomeDesc,
      sportybetOdds: m.sportybetOdds,
      availabilityStatus: m.availabilityStatus,
      marketOutcomeOdds: m.marketOutcomeOdds,
      marketProbability: m.marketProbability ?? null,
      marketUncertainty: m.marketUncertainty ?? null,
      marketMargin: m.marketMargin ?? null,
      expectedReturnPer100: m.expectedReturnPer100 ?? null,
      pushProbability: m.pushProbability ?? null,
      deVigMethod: m.deVigMethod ?? null,
      exactBookDeVig: m.exactBookDeVig,
      fetchedAt,
    })
  );
}

const SPORTYBET_BASE = 'https://www.sportybet.com/api/ng';
const SPORTYBET_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  Referer: 'https://www.sportybet.com/ng/',
  Origin: 'https://www.sportybet.com',
  Accept: 'application/json',
  'Content-Type': 'application/json',
  clientid: 'web',
  operid: '2',
  platform: 'web',
};

export interface SportyBetRequestLogInput {
  operation: string;
  endpoint: string;
  status: 'OK' | 'FAILED';
  httpStatus: number | null;
  bizCode: number | null;
  message: string;
}

type LogCallback = (entry: SportyBetRequestLogInput) => void;

const MAX_SPORTYBET_CONCURRENCY = 2;
const MIN_REQUEST_INTERVAL_MS = 100;
let activeRequests = 0;
let lastRequestStartMs = 0;
const waitQueue: Array<() => void> = [];
const inFlightRequests = new Map<string, Promise<{
  ok: boolean;
  httpStatus: number | null;
  bizCode: number | null;
  data: unknown;
  error?: string;
}>>();

export function resetSportyBetClientStateForTests(): void {
  inFlightRequests.clear();
  activeRequests = 0;
  lastRequestStartMs = 0;
  waitQueue.length = 0;
}

async function acquireSportyBetSlot(): Promise<void> {
  if (activeRequests >= MAX_SPORTYBET_CONCURRENCY) {
    await new Promise<void>((resolve) => waitQueue.push(resolve));
  }
  activeRequests++;
  const now = Date.now();
  const waitMs = Math.max(0, lastRequestStartMs + MIN_REQUEST_INTERVAL_MS - now);
  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, waitMs));
  }
  lastRequestStartMs = Date.now();
}

function releaseSportyBetSlot(): void {
  activeRequests = Math.max(0, activeRequests - 1);
  const next = waitQueue.shift();
  if (next) next();
}

function isRetryableStatus(status: number | null): boolean {
  return status === null || status === 429 || status === 502 || status === 503 || status === 504;
}

export async function fetchSportyBetJson<T>(
  pathAndQuery: string,
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
    timeoutMs?: number;
    operation: string;
    onLog?: LogCallback;
    fetchImpl?: typeof fetch;
    maxRetries?: number;
  }
): Promise<{ ok: boolean; httpStatus: number | null; bizCode: number | null; data: T | null; error?: string }> {
  const breaker = await getCircuitBreaker('sportybet_api');
  if (breaker.state === 'OPEN') {
    const errMsg = `SportyBet circuit breaker OPEN until ${breaker.cooldownUntil ?? 'cooldown'}: ${breaker.lastError ?? 'repeated upstream errors'}`;
    options.onLog?.({
      operation: options.operation,
      endpoint: pathAndQuery,
      status: 'FAILED',
      httpStatus: null,
      bizCode: null,
      message: errMsg,
    });
    return { ok: false, httpStatus: null, bizCode: null, data: null, error: errMsg };
  }

  const method = options.method ?? 'GET';
  const bodyJson = options.body ? JSON.stringify(options.body) : '';
  const coalesceKey = `${method}:${pathAndQuery}:${bodyJson}`;
  const existingInFlight = inFlightRequests.get(coalesceKey);
  if (existingInFlight) {
    return (await existingInFlight) as {
      ok: boolean;
      httpStatus: number | null;
      bizCode: number | null;
      data: T | null;
      error?: string;
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const maxRetries = options.maxRetries ?? 2;

  const execPromise = (async () => {
    const url = `${SPORTYBET_BASE}${pathAndQuery}`;
    let lastResult: { ok: boolean; httpStatus: number | null; bizCode: number | null; data: T | null; error?: string } = {
      ok: false,
      httpStatus: null,
      bizCode: null,
      data: null,
      error: 'Unknown error',
    };

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        const baseBackoff = 100 * Math.pow(2, attempt - 1);
        const jitter = Math.floor(Math.random() * 60);
        await new Promise((r) => setTimeout(r, baseBackoff + jitter));
      }

      await acquireSportyBetSlot();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 10000);
      try {
        const res = await fetchFn(url, {
          method,
          headers: SPORTYBET_HEADERS,
          body: bodyJson || undefined,
          signal: controller.signal,
        });
        const text = await res.text();
        let parsed: { bizCode?: number; message?: string; isAvailable?: boolean; data?: T } | null = null;
        try {
          parsed = JSON.parse(text) as { bizCode?: number; message?: string; isAvailable?: boolean; data?: T };
        } catch {
          parsed = null;
        }

        const bizCode = parsed?.bizCode ?? null;
        const ok = res.ok && bizCode === 10000 && Boolean(parsed?.data);
        const message = parsed?.message || (res.ok ? 'OK' : `HTTP ${res.status}`);

        if (ok) {
          await recordBreakerSuccess('sportybet_api');
          return { ok: true, httpStatus: res.status, bizCode, data: parsed?.data ?? null };
        }

        lastResult = {
          ok: false,
          httpStatus: res.status,
          bizCode,
          data: parsed?.data ?? null,
          error: message,
        };

        const shouldStopRetrying = !isRetryableStatus(res.status) || attempt === maxRetries;
        if (shouldStopRetrying) {
          if (res.status === 403 || res.status === 429 || res.status >= 500) {
            await recordBreakerFailure({
              name: 'sportybet_api',
              errorMessage: `HTTP ${res.status} on ${pathAndQuery}: ${message}`,
              forceTrip: res.status === 403 || res.status === 429,
            });
          }
          options.onLog?.({
            operation: options.operation,
            endpoint: pathAndQuery,
            status: 'FAILED',
            httpStatus: res.status,
            bizCode,
            message: `${res.status} / bizCode=${bizCode ?? 'none'}: ${message}`,
          });
          return lastResult;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error contacting SportyBet Nigeria';
        lastResult = { ok: false, httpStatus: null, bizCode: null, data: null, error: msg };
        if (attempt === maxRetries) {
          await recordBreakerFailure({
            name: 'sportybet_api',
            errorMessage: `Transport error on ${pathAndQuery}: ${msg}`,
          });
          options.onLog?.({
            operation: options.operation,
            endpoint: pathAndQuery,
            status: 'FAILED',
            httpStatus: null,
            bizCode: null,
            message: msg,
          });
          return lastResult;
        }
      } finally {
        clearTimeout(timer);
        releaseSportyBetSlot();
      }
    }

    return lastResult;
  })();

  inFlightRequests.set(coalesceKey, execPromise);
  try {
    return await execPromise;
  } finally {
    inFlightRequests.delete(coalesceKey);
  }
}

interface UpcomingResponseData {
  totalNum?: number;
  tournaments?: Array<{
    id: string;
    name: string;
    events?: SportyBetRawEvent[];
  }>;
}

export async function fetchSportyBetUpcomingBySport(
  sportId: string,
  dateKey: string,
  maxPages: number,
  onLog?: LogCallback
): Promise<SportyBetRawEvent[]> {
  const events: SportyBetRawEvent[] = [];
  const seen = new Set<string>();
  let consecutiveFutureOnlyPages = 0;

  for (let page = 1; page <= maxPages; page++) {
    const res = await fetchSportyBetJson<UpcomingResponseData>(
      `/factsCenter/pcUpcomingEvents?sportId=${encodeURIComponent(sportId)}&marketId=1%2C186%2C219%2C406&pageSize=100&pageNum=${page}`,
      {
        operation: `FETCH_UPCOMING_${sportId}`,
        timeoutMs: 9000,
        onLog,
      }
    );
    if (!res.ok || !res.data?.tournaments) break;

    let addedOnPage = 0;
    let passedTargetDate = false;
    for (const t of res.data.tournaments) {
      for (const ev of t.events ?? []) {
        if (seen.has(ev.eventId)) continue;
        seen.add(ev.eventId);
        const evDate = getLagosDateKey(new Date(ev.estimateStartTime));
        if (evDate > dateKey) {
          passedTargetDate = true;
        }
        if (evDate === dateKey) {
          events.push(ev);
          addedOnPage++;
        }
      }
    }

    if (passedTargetDate && addedOnPage === 0) {
      consecutiveFutureOnlyPages++;
    } else if (addedOnPage > 0) {
      consecutiveFutureOnlyPages = 0;
    }

    const totalNum = res.data.totalNum ?? 0;
    if (page * 100 >= totalNum || consecutiveFutureOnlyPages >= 4) {
      break;
    }
  }

  return events;
}

export async function fetchSportyBetEventDetail(
  eventId: string,
  onLog?: LogCallback
): Promise<SportyBetRawEvent | null> {
  const res = await fetchSportyBetJson<SportyBetRawEvent>(
    `/factsCenter/event?eventId=${encodeURIComponent(eventId)}&productId=3`,
    {
      operation: 'FETCH_EVENT_MARKETS',
      timeoutMs: 8500,
      onLog,
    }
  );
  return res.ok ? res.data : null;
}

export async function verifyPredictionsOnSportyBet(params: {
  predictions: AnalyzedPrediction[];
  dateKey: string;
  onLog?: LogCallback;
}): Promise<{
  sportybetReachable: boolean;
  fetchedAt: string;
  matchedCandidates: MatchedCandidate[];
  oddsSnapshots: OddsSnapshotRecord[];
  unavailableRecords: Array<{
    prediction: AnalyzedPrediction;
    sportybetEventId: string | null;
    sportybetHomeTeam: string | null;
    sportybetAwayTeam: string | null;
    sportybetStartTime: string | null;
    sportybetMarketId: string | null;
    sportybetMarketDesc: string | null;
    sportybetSpecifier: string | null;
    sportybetOutcomeId: string | null;
    sportybetOutcomeDesc: string | null;
    matchConfidence: number | null;
    matchDetails: string | null;
    availabilityStatus: MatchedCandidate['availabilityStatus'];
    notFoundReasonCode: EventNotFoundReasonCode | null;
    notes: string;
  }>;
}> {
  // Match EVERY supported sport (and flag unsupported sports cleanly) so analysed cards show
  // market-based (not independent) probability, margin & uncertainty alongside any ratings.
  // Desk VALUE eligibility remains strictly enforced in eligibilityService / ticketEngine.
  const activePredictions = params.predictions.filter((p) => p.status === 'PENDING');
  const fetchedDate = new Date();
  if (activePredictions.length === 0) {
    return {
      sportybetReachable: true,
      fetchedAt: fetchedDate.toISOString(),
      matchedCandidates: [],
      oddsSnapshots: [],
      unavailableRecords: [],
    };
  }

  // Group predictions by SportyBet sportId
  const sportIdsNeeded = new Set<string>();
  for (const p of activePredictions) {
    const spId = sportybetSportIdForSport(p.sport);
    if (spId) sportIdsNeeded.add(spId);
  }

  const eventsBySport = new Map<string, SportyBetRawEvent[]>();
  const sportEntries = Array.from(sportIdsNeeded);
  const fetchedLists = await Promise.all(
    sportEntries.map(async (spId) => {
      const maxPages = spId === 'sr:sport:1' ? 20 : 8;
      const evs = await fetchSportyBetUpcomingBySport(spId, params.dateKey, maxPages, params.onLog);
      return { spId, evs };
    })
  );

  let totalFetchedEvents = 0;
  for (const { spId, evs } of fetchedLists) {
    eventsBySport.set(spId, evs);
    totalFetchedEvents += evs.length;
  }

  const sportybetReachable = totalFetchedEvents > 0;

  if (sportybetReachable) {
    params.onLog?.({
      operation: 'SYNC_UPCOMING_CATALOG',
      endpoint: '/factsCenter/pcUpcomingEvents',
      status: 'OK',
      httpStatus: 200,
      bizCode: 10000,
      message: `Loaded ${totalFetchedEvents} live SportyBet Nigeria fixtures across ${sportEntries.length} sport(s) for ${params.dateKey}.`,
    });
  } else {
    params.onLog?.({
      operation: 'SYNC_UPCOMING_CATALOG',
      endpoint: '/factsCenter/pcUpcomingEvents',
      status: 'FAILED',
      httpStatus: null,
      bizCode: null,
      message: 'Unable to retrieve SportyBet Nigeria event catalog for this date.',
    });
  }

  // First pass: match predictions to SportyBet events
  const eventPairs: Array<{
    pred: AnalyzedPrediction;
    basicEvent: SportyBetRawEvent;
    matchConfidence: number;
    matchDetails: string;
  }> = [];
  const unmatched: Array<{
    pred: AnalyzedPrediction;
    status: MatchedCandidate['availabilityStatus'];
    matchConfidence: number | null;
    matchDetails: string | null;
    notFoundReasonCode: EventNotFoundReasonCode | null;
    notes: string;
  }> = [];

  for (const pred of activePredictions) {
    const spId = sportybetSportIdForSport(pred.sport);
    if (!spId) {
      unmatched.push({
        pred,
        status: 'EVENT_NOT_FOUND',
        matchConfidence: 0,
        matchDetails: `Sport "${pred.sport}" is not mapped to a SportyBet Nigeria catalog.`,
        notFoundReasonCode: 'UNSUPPORTED_SPORT',
        notes: `Sport "${pred.sport}" cannot be matched on SportyBet Nigeria (UNSUPPORTED_SPORT).`,
      });
      continue;
    }
    if (!sportybetReachable) {
      unmatched.push({
        pred,
        status: 'UNVERIFIED',
        matchConfidence: null,
        matchDetails: null,
        notFoundReasonCode: null,
        notes: 'SportyBet Nigeria odds feed unavailable during scan; manual verification required.',
      });
      continue;
    }
    const pool = eventsBySport.get(spId) ?? [];
    const detailedMatch = matchSportyBetEventDetailed(pred, pool);
    if (!detailedMatch.event) {
      unmatched.push({
        pred,
        status: 'EVENT_NOT_FOUND',
        matchConfidence: detailedMatch.confidence,
        matchDetails: detailedMatch.details,
        notFoundReasonCode: detailedMatch.notFoundReasonCode ?? 'LEAGUE_NOT_LISTED',
        notes: `Fixture "${pred.fixture}" not matched on SportyBet Nigeria for ${params.dateKey} (${detailedMatch.notFoundReasonCode ?? 'LEAGUE_NOT_LISTED'}). ${detailedMatch.details}`,
      });
    } else {
      eventPairs.push({
        pred,
        basicEvent: detailedMatch.event,
        matchConfidence: detailedMatch.confidence,
        matchDetails: detailedMatch.details,
      });
    }
  }

  // Fetch full markets (up to 1,300+ markets per fixture) for each unique matched SportyBet event in batches of 8
  const uniqueEventIds = Array.from(new Set(eventPairs.map((p) => p.basicEvent.eventId)));
  const fullEventMap = new Map<string, SportyBetRawEvent>();

  for (let i = 0; i < uniqueEventIds.length; i += 8) {
    const slice = uniqueEventIds.slice(i, i + 8);
    const details = await Promise.all(
      slice.map((evId) => fetchSportyBetEventDetail(evId, params.onLog))
    );
    slice.forEach((evId, idx) => {
      const full = details[idx];
      if (full) {
        fullEventMap.set(evId, full);
      }
    });
  }

  const matchedCandidates: MatchedCandidate[] = [];
  const unavailableRecords: Array<{
    prediction: AnalyzedPrediction;
    sportybetEventId: string | null;
    sportybetHomeTeam: string | null;
    sportybetAwayTeam: string | null;
    sportybetStartTime: string | null;
    sportybetMarketId: string | null;
    sportybetMarketDesc: string | null;
    sportybetSpecifier: string | null;
    sportybetOutcomeId: string | null;
    sportybetOutcomeDesc: string | null;
    matchConfidence: number | null;
    matchDetails: string | null;
    availabilityStatus: MatchedCandidate['availabilityStatus'];
    notFoundReasonCode: EventNotFoundReasonCode | null;
    notes: string;
  }> = unmatched.map((u) => ({
    prediction: u.pred,
    sportybetEventId: null,
    sportybetHomeTeam: null,
    sportybetAwayTeam: null,
    sportybetStartTime: null,
    sportybetMarketId: null,
    sportybetMarketDesc: null,
    sportybetSpecifier: null,
    sportybetOutcomeId: null,
    sportybetOutcomeDesc: null,
    matchConfidence: u.matchConfidence,
    matchDetails: u.matchDetails,
    availabilityStatus: u.status,
    notFoundReasonCode: u.notFoundReasonCode,
    notes: u.notes,
  }));

  for (const { pred, basicEvent, matchConfidence, matchDetails } of eventPairs) {
    const ev = fullEventMap.get(basicEvent.eventId) ?? basicEvent;
    const sbStartTime = formatStartTimeLagos(ev.estimateStartTime);
    const mapped = mapPredictionToSportyBetMarket(pred, ev);

    if (
      (mapped.status === 'VERIFIED' || mapped.status === 'ODDS_CHANGED') &&
      mapped.marketId &&
      mapped.outcomeId &&
      mapped.odds !== null
    ) {
      const oddsDeltaPercent =
        pred.odds && pred.odds > 1
          ? Number((((mapped.odds - pred.odds) / pred.odds) * 100).toFixed(1))
          : null;

      matchedCandidates.push({
        prediction: pred,
        sportybetEventId: ev.eventId,
        sportybetHomeTeam: ev.homeTeamName,
        sportybetAwayTeam: ev.awayTeamName,
        sportybetStartTime: sbStartTime,
        sportybetMarketId: mapped.marketId,
        sportybetSpecifier: mapped.specifier,
        sportybetOutcomeId: mapped.outcomeId,
        sportybetMarketDesc: mapped.marketDesc ?? pred.market,
        sportybetOutcomeDesc: mapped.outcomeDesc ?? pred.ourSelection,
        sportybetOdds: mapped.odds,
        oddsDeltaPercent,
        matchConfidence,
        matchDetails,
        availabilityStatus: mapped.status,
        marketOutcomeOdds: mapped.marketOutcomeOdds,
        marketProbability: mapped.marketProbability ?? null,
        marketUncertainty: mapped.marketUncertainty ?? null,
        marketMargin: mapped.marketMargin ?? null,
        expectedReturnPer100: mapped.expectedReturnPer100 ?? null,
        pushProbability: mapped.pushProbability ?? null,
        deVigMethod: mapped.deVigMethod ?? null,
        exactBookDeVig: mapped.exactBookDeVig,
        notes: mapped.notes,
      });
    } else {
      unavailableRecords.push({
        prediction: pred,
        sportybetEventId: ev.eventId,
        sportybetHomeTeam: ev.homeTeamName,
        sportybetAwayTeam: ev.awayTeamName,
        sportybetStartTime: sbStartTime,
        sportybetMarketId: mapped.marketId,
        sportybetMarketDesc: mapped.marketDesc,
        sportybetSpecifier: mapped.specifier || null,
        sportybetOutcomeId: mapped.outcomeId,
        sportybetOutcomeDesc: mapped.outcomeDesc,
        matchConfidence,
        matchDetails,
        availabilityStatus: mapped.status,
        notFoundReasonCode: mapped.status === 'MARKET_UNAVAILABLE' ? 'MARKET_NOT_OFFERED' : null,
        notes: mapped.notes,
      });
    }
  }

  const snapDate = new Date();
  const oddsSnapshots = buildOddsSnapshotsFromVerification(params.dateKey, matchedCandidates, snapDate);
  return {
    sportybetReachable,
    fetchedAt: snapDate.toISOString(),
    matchedCandidates,
    oddsSnapshots,
    unavailableRecords,
  };
}

interface ShareResponseData {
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
}

export function makeSportyBetSelectionKey(params: {
  eventId: string;
  marketId: string;
  specifier?: string | null;
  outcomeId: string;
}): string {
  return `${params.eventId.trim()}::${params.marketId.trim()}::${(params.specifier ?? '').trim()}::${params.outcomeId.trim()}`;
}

export function evaluateShareResponseForBookingCode(params: {
  data: ShareResponseData;
  shareCode: string;
  expectedSelections?: SportyBetSlipSelection[];
}): {
  valid: boolean;
  shareCode: string;
  shareUrl: string;
  combinedOdds: number | null;
  unavailableCount: number;
  outcomeCount: number;
  message: string;
  invalidReason: string | null;
  updatedOddsByKey: Map<string, number>;
} {
  const cleanCode = params.shareCode.trim().toUpperCase();
  const unavailableCount = params.data.unavailableOutcomes?.length ?? 0;
  const outcomes = params.data.outcomes ?? [];
  const updatedOddsByKey = new Map<string, number>();

  let prodOdds = 1;
  let activeCount = 0;
  for (const ev of outcomes) {
    if (ev.status !== undefined && ev.status !== 0) continue;
    for (const mk of ev.markets ?? []) {
      if (mk.status !== 0 || mk.banned) continue;
      for (const oc of mk.outcomes ?? []) {
        const key = makeSportyBetSelectionKey({
          eventId: ev.eventId,
          marketId: mk.id,
          specifier: mk.specifier,
          outcomeId: oc.id,
        });
        const oddNum = Number(oc.odds);
        if (Number.isFinite(oddNum) && oddNum > 1 && oc.isActive === 1) {
          updatedOddsByKey.set(key, oddNum);
          prodOdds *= oddNum;
          activeCount++;
        }
      }
    }
  }

  const expectedSelections = params.expectedSelections;
  const expectedCount = expectedSelections?.length ?? activeCount;
  let exactIdentityMatch = true;
  let mismatchDetail = '';

  if (expectedSelections) {
    if (expectedSelections.length === 0) {
      exactIdentityMatch = false;
      mismatchDetail = 'Expected slip has 0 selections.';
    } else {
      const expectedKeys = expectedSelections.map((s) =>
        makeSportyBetSelectionKey({
          eventId: s.sportybetEventId,
          marketId: s.sportybetMarketId,
          specifier: s.sportybetSpecifier,
          outcomeId: s.sportybetOutcomeId,
        })
      );
      const expectedKeySet = new Set(expectedKeys);
      const missingKeys = expectedKeys.filter((k) => !updatedOddsByKey.has(k));
      const extraKeys = Array.from(updatedOddsByKey.keys()).filter((k) => !expectedKeySet.has(k));
      if (
        activeCount !== expectedSelections.length ||
        updatedOddsByKey.size !== expectedKeySet.size ||
        missingKeys.length > 0 ||
        extraKeys.length > 0
      ) {
        exactIdentityMatch = false;
        mismatchDetail = `Selection identity/count mismatch (expected ${expectedSelections.length}, active ${activeCount}, missing ${missingKeys.length}, extra ${extraKeys.length}).`;
      }
    }
  }

  const allMatch =
    unavailableCount === 0 &&
    activeCount > 0 &&
    (expectedSelections ? exactIdentityMatch : true);

  const combinedOdds = activeCount > 0 ? Number(prodOdds.toFixed(2)) : null;
  const shareUrl = `https://www.sportybet.com/ng/?shareCode=${cleanCode}`;
  const message = allMatch
    ? `Verified on SportyBet Nigeria (${activeCount} active leg(s), combined odds ${combinedOdds?.toFixed(2)}).`
    : mismatchDetail ||
      `Booking code ${cleanCode} has ${unavailableCount} unavailable selection(s) or mismatched legs (${activeCount}/${expectedCount} active).`;

  return {
    valid: allMatch,
    shareCode: cleanCode,
    shareUrl,
    combinedOdds,
    unavailableCount,
    outcomeCount: activeCount,
    message,
    invalidReason: allMatch ? null : message,
    updatedOddsByKey,
  };
}

export async function verifySportyBetBookingCode(
  shareCode: string,
  expectedSelections?: SportyBetSlipSelection[],
  onLog?: LogCallback
): Promise<{
  valid: boolean;
  shareCode: string;
  shareUrl: string;
  combinedOdds: number | null;
  unavailableCount: number;
  outcomeCount: number;
  message: string;
  updatedOddsByKey: Map<string, number>;
}> {
  const cleanCode = shareCode.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,16}$/.test(cleanCode)) {
    return {
      valid: false,
      shareCode: cleanCode,
      shareUrl: `https://www.sportybet.com/ng/`,
      combinedOdds: null,
      unavailableCount: 0,
      outcomeCount: 0,
      message: 'Invalid SportyBet booking code format.',
      updatedOddsByKey: new Map(),
    };
  }

  const res = await fetchSportyBetJson<ShareResponseData>(`/orders/share/${encodeURIComponent(cleanCode)}`, {
    operation: 'VERIFY_BOOKING_CODE',
    timeoutMs: 9000,
    onLog,
  });

  if (!res.ok || !res.data) {
    return {
      valid: false,
      shareCode: cleanCode,
      shareUrl: `https://www.sportybet.com/ng/`,
      combinedOdds: null,
      unavailableCount: 0,
      outcomeCount: 0,
      message: res.error || 'Booking code could not be retrieved from SportyBet Nigeria.',
      updatedOddsByKey: new Map(),
    };
  }

  const evaluated = evaluateShareResponseForBookingCode({
    data: res.data,
    shareCode: cleanCode,
    expectedSelections,
  });

  if (evaluated.valid) {
    onLog?.({
      operation: 'VERIFY_BOOKING_CODE',
      endpoint: `/orders/share/${cleanCode}`,
      status: 'OK',
      httpStatus: 200,
      bizCode: 10000,
      message: `Verified booking code ${cleanCode} (${evaluated.outcomeCount} active selection(s), combined odds ${evaluated.combinedOdds?.toFixed(2)}).`,
    });
  }

  return evaluated;
}

export async function generateAndVerifySportyBetBookingCode(
  selections: SportyBetSlipSelection[],
  onLog?: LogCallback
): Promise<{
  ok: boolean;
  shareCode: string | null;
  shareUrl: string | null;
  status: 'VERIFIED' | 'GENERATED' | 'FAILED' | 'UNAVAILABLE';
  verifiedCombinedOdds: number | null;
  updatedOddsByKey: Map<string, number>;
  error: string | null;
}> {
  if (selections.length === 0) {
    return {
      ok: false,
      shareCode: null,
      shareUrl: null,
      status: 'UNAVAILABLE',
      verifiedCombinedOdds: null,
      updatedOddsByKey: new Map(),
      error: 'No verified selections to generate a SportyBet booking code.',
    };
  }

  const payload = {
    selections: selections.map((s) => ({
      eventId: s.sportybetEventId,
      marketId: s.sportybetMarketId,
      specifier: s.sportybetSpecifier || undefined,
      outcomeId: s.sportybetOutcomeId,
    })),
  };

  const postRes = await fetchSportyBetJson<ShareResponseData>('/orders/share', {
    method: 'POST',
    body: payload,
    timeoutMs: 10000,
    operation: 'CREATE_BOOKING_CODE',
    onLog,
  });

  if (!postRes.ok || !postRes.data?.shareCode) {
    return {
      ok: false,
      shareCode: null,
      shareUrl: null,
      status: 'FAILED',
      verifiedCombinedOdds: null,
      updatedOddsByKey: new Map(),
      error: postRes.error || 'SportyBet booking-code endpoint rejected the selections.',
    };
  }

  const unavailableCount = postRes.data.unavailableOutcomes?.length ?? 0;
  const code = postRes.data.shareCode.trim().toUpperCase();

  if (unavailableCount > 0) {
    return {
      ok: false,
      shareCode: null,
      shareUrl: null,
      status: 'FAILED',
      verifiedCombinedOdds: null,
      updatedOddsByKey: new Map(),
      error: `SportyBet reported ${unavailableCount} unavailable outcome(s) when creating code ${code}.`,
    };
  }

  onLog?.({
    operation: 'CREATE_BOOKING_CODE',
    endpoint: '/orders/share',
    status: 'OK',
    httpStatus: 200,
    bizCode: 10000,
    message: `Generated genuine SportyBet Nigeria booking code ${code} for ${selections.length} selection(s).`,
  });

  // Immediately re-load the generated code from SportyBet to confirm bidirectional selection & exact odds parity
  const check = await verifySportyBetBookingCode(code, selections, onLog);
  if (!check.valid) {
    return {
      ok: false,
      shareCode: null,
      shareUrl: null,
      status: 'FAILED',
      verifiedCombinedOdds: check.combinedOdds,
      updatedOddsByKey: check.updatedOddsByKey,
      error: `Code ${code} rejected: bidirectional SportyBet verification failed (${check.message})`,
    };
  }

  return {
    ok: true,
    shareCode: code,
    shareUrl: check.shareUrl,
    status: 'VERIFIED',
    verifiedCombinedOdds: check.combinedOdds,
    updatedOddsByKey: check.updatedOddsByKey,
    error: null,
  };
}
