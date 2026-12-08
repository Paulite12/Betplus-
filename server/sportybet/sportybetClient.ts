import type { AnalyzedPrediction, SportyBetSlipSelection } from '../../src/types/prediction';
import { getLagosDateKey } from '../logic/marketMath';
import {
  formatStartTimeLagos,
  isSportyBetEligible,
  mapPredictionToSportyBetMarket,
  matchSportyBetEventDetailed,
  sportybetSportIdForSport,
  type MatchedCandidate,
  type SportyBetRawEvent,
} from './slipBuilder';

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

async function fetchSportyBetJson<T>(
  pathAndQuery: string,
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
    timeoutMs?: number;
    operation: string;
    onLog?: LogCallback;
  }
): Promise<{ ok: boolean; httpStatus: number | null; bizCode: number | null; data: T | null; error?: string }> {
  const url = `${SPORTYBET_BASE}${pathAndQuery}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 10000);

  try {
    const res = await fetch(url, {
      method: options.method ?? 'GET',
      headers: SPORTYBET_HEADERS,
      body: options.body ? JSON.stringify(options.body) : undefined,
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

    if (!ok) {
      options.onLog?.({
        operation: options.operation,
        endpoint: pathAndQuery,
        status: 'FAILED',
        httpStatus: res.status,
        bizCode,
        message: `${res.status} / bizCode=${bizCode ?? 'none'}: ${message}`,
      });
    }

    return {
      ok,
      httpStatus: res.status,
      bizCode,
      data: parsed?.data ?? null,
      error: ok ? undefined : message,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error contacting SportyBet Nigeria';
    options.onLog?.({
      operation: options.operation,
      endpoint: pathAndQuery,
      status: 'FAILED',
      httpStatus: null,
      bizCode: null,
      message: msg,
    });
    return { ok: false, httpStatus: null, bizCode: null, data: null, error: msg };
  } finally {
    clearTimeout(timer);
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
  matchedCandidates: MatchedCandidate[];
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
    notes: string;
  }>;
}> {
  const activePredictions = params.predictions.filter((p) => isSportyBetEligible(p));
  if (activePredictions.length === 0) {
    return { sportybetReachable: true, matchedCandidates: [], unavailableRecords: [] };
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
    notes: string;
  }> = [];

  for (const pred of activePredictions) {
    if (!sportybetReachable) {
      unmatched.push({
        pred,
        status: 'UNVERIFIED',
        matchConfidence: null,
        matchDetails: null,
        notes: 'SportyBet Nigeria odds feed unavailable during scan; manual verification required.',
      });
      continue;
    }
    const spId = sportybetSportIdForSport(pred.sport);
    const pool = spId ? eventsBySport.get(spId) ?? [] : [];
    const detailedMatch = matchSportyBetEventDetailed(pred, pool);
    if (!detailedMatch.event) {
      unmatched.push({
        pred,
        status: 'EVENT_NOT_FOUND',
        matchConfidence: detailedMatch.confidence,
        matchDetails: detailedMatch.details,
        notes: `Fixture "${pred.fixture}" not matched on SportyBet Nigeria for ${params.dateKey}. ${detailedMatch.details}`,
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
        notes: mapped.notes,
      });
    }
  }

  return {
    sportybetReachable,
    matchedCandidates,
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
      outcomes?: Array<{ id: string; odds?: string | number; isActive?: number; desc?: string }>;
    }>;
  }>;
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

  const unavailableCount = res.data.unavailableOutcomes?.length ?? 0;
  const outcomes = res.data.outcomes ?? [];
  const updatedOddsByKey = new Map<string, number>();

  let prodOdds = 1;
  let activeCount = 0;
  for (const ev of outcomes) {
    for (const mk of ev.markets ?? []) {
      for (const oc of mk.outcomes ?? []) {
        const key = `${ev.eventId}::${mk.id}::${mk.specifier ?? ''}::${oc.id}`;
        const oddNum = Number(oc.odds);
        if (Number.isFinite(oddNum) && oddNum > 1 && oc.isActive === 1 && mk.status === 0) {
          updatedOddsByKey.set(key, oddNum);
          prodOdds *= oddNum;
          activeCount++;
        }
      }
    }
  }

  const expectedCount = expectedSelections?.length ?? activeCount;
  const allMatch =
    unavailableCount === 0 &&
    activeCount > 0 &&
    (expectedSelections ? activeCount >= expectedCount : true);

  const combinedOdds = activeCount > 0 ? Number(prodOdds.toFixed(2)) : null;
  const shareUrl = `https://www.sportybet.com/ng/?shareCode=${cleanCode}`;

  if (allMatch) {
    onLog?.({
      operation: 'VERIFY_BOOKING_CODE',
      endpoint: `/orders/share/${cleanCode}`,
      status: 'OK',
      httpStatus: 200,
      bizCode: 10000,
      message: `Verified booking code ${cleanCode} (${activeCount} active selection(s), combined odds ${combinedOdds?.toFixed(2)}).`,
    });
  }

  return {
    valid: allMatch,
    shareCode: cleanCode,
    shareUrl,
    combinedOdds,
    unavailableCount,
    outcomeCount: activeCount,
    message: allMatch
      ? `Verified on SportyBet Nigeria (${activeCount} active leg(s), combined odds ${combinedOdds?.toFixed(2)}).`
      : `Booking code ${cleanCode} has ${unavailableCount} unavailable selection(s) or mismatched legs (${activeCount}/${expectedCount} active).`,
    updatedOddsByKey,
  };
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

  // Immediately re-load the generated code from SportyBet to confirm reproducibility & exact odds
  const check = await verifySportyBetBookingCode(code, selections, onLog);
  if (!check.valid) {
    return {
      ok: true,
      shareCode: code,
      shareUrl: check.shareUrl,
      status: 'GENERATED',
      verifiedCombinedOdds: check.combinedOdds,
      updatedOddsByKey: check.updatedOddsByKey,
      error: `Code ${code} created, but re-verification returned warning: ${check.message}`,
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
