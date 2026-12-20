import crypto from 'node:crypto';
import {
  validateEventDetailPayloadSchema,
  validateUpcomingPayloadSchema,
} from '../data/sportybetContractFixtures';
import { isPostgresConfigured, postgresDb as db } from '../postgresDb';
import {
  recordAuditEvent,
  recordBreakerFailure,
  recordBreakerSuccess,
} from '../safety/controlPlane';

export const SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE =
  'Unofficial SportyBet Nigeria public web feed integration (read-only market verification and shareable booking codes only; never logs in, stores credentials, or places bets). Automated booking-code minting remains gated behind live capability probe verification and circuit-breaker health.';

export type CapabilityProbeStatus = 'VERIFIED' | 'UNVERIFIED' | 'FAILED';

export interface CapabilityProbeRecord {
  id: string;
  status: CapabilityProbeStatus;
  endpoint: string;
  httpStatus: number | null;
  latencyMs: number;
  schemaValid: boolean;
  fixtureSnapshot: Record<string, unknown>;
  errorMessage: string | null;
  checkedAt: string;
  unofficialNotice: string;
}

const SPORTYBET_PROBE_BASE = 'https://www.sportybet.com/api/ng';
const SPORTYBET_PROBE_PATH =
  '/factsCenter/pcUpcomingEvents?sportId=sr%3Asport%3A1&marketId=1&pageSize=5&pageNum=1';

let memoryLatestProbe: CapabilityProbeRecord | null = null;

export function resetMemoryCapabilityProbeForTests(): void {
  memoryLatestProbe = null;
}

export async function saveCapabilityProbeRecord(rec: CapabilityProbeRecord): Promise<void> {
  memoryLatestProbe = rec;
  if (!isPostgresConfigured()) return;
  await db
    .prepare(
      `INSERT INTO sportybet_capability_probes (
        id, status, endpoint, http_status, latency_ms, schema_valid,
        fixture_snapshot_json, error_message, checked_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      rec.id,
      rec.status,
      rec.endpoint,
      rec.httpStatus,
      rec.latencyMs,
      rec.schemaValid ? 1 : 0,
      JSON.stringify(rec.fixtureSnapshot),
      rec.errorMessage,
      rec.checkedAt
    )
    .catch((err) => {
      console.warn('[sportybet-probe] persist warning:', err instanceof Error ? err.message : String(err));
    });
}

export async function getLatestCapabilityProbe(): Promise<CapabilityProbeRecord> {
  if (isPostgresConfigured()) {
    const row = (await db
      .prepare(`SELECT * FROM sportybet_capability_probes ORDER BY checked_at DESC LIMIT 1`)
      .get()
      .catch(() => undefined)) as Record<string, unknown> | undefined;

    if (row) {
      let snap: Record<string, unknown> = {};
      try {
        snap = JSON.parse(String(row.fixture_snapshot_json || '{}')) as Record<string, unknown>;
      } catch {
        snap = {};
      }
      const hydrated: CapabilityProbeRecord = {
        id: String(row.id),
        status: (row.status as CapabilityProbeStatus) || 'UNVERIFIED',
        endpoint: String(row.endpoint ?? SPORTYBET_PROBE_PATH),
        httpStatus: row.http_status !== null && row.http_status !== undefined ? Number(row.http_status) : null,
        latencyMs: Number(row.latency_ms ?? 0),
        schemaValid: Number(row.schema_valid ?? 0) === 1,
        fixtureSnapshot: snap,
        errorMessage: row.error_message ? String(row.error_message) : null,
        checkedAt: String(row.checked_at),
        unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
      };
      memoryLatestProbe = hydrated;
      return hydrated;
    }
  }

  if (memoryLatestProbe) {
    return memoryLatestProbe;
  }

  return {
    id: 'probe_uninitialized',
    status: 'UNVERIFIED',
    endpoint: SPORTYBET_PROBE_PATH,
    httpStatus: null,
    latencyMs: 0,
    schemaValid: false,
    fixtureSnapshot: {},
    errorMessage: 'No live SportyBet capability probe has been executed yet.',
    checkedAt: new Date(0).toISOString(),
    unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
  };
}

export interface CapabilityProbeDeps {
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export async function probeSportyBetCapability(
  deps: CapabilityProbeDeps = {}
): Promise<CapabilityProbeRecord> {
  const fetchFn = deps.fetchImpl ?? fetch;
  const now = (deps.now ?? (() => new Date()))();
  const checkedAt = now.toISOString();
  const startMs = performance.now();
  const probeId = crypto
    .createHash('sha1')
    .update(`probe|${checkedAt}|${Math.random()}`)
    .digest('hex')
    .slice(0, 16);

  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    Referer: 'https://www.sportybet.com/ng/',
    Origin: 'https://www.sportybet.com',
    Accept: 'application/json',
    clientid: 'web',
    operid: '2',
    platform: 'web',
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);

  try {
    const res = await fetchFn(`${SPORTYBET_PROBE_BASE}${SPORTYBET_PROBE_PATH}`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }

    const upcomingValidation = validateUpcomingPayloadSchema(parsed);
    const bizCode =
      parsed && typeof parsed === 'object' && typeof (parsed as Record<string, unknown>).bizCode === 'number'
        ? Number((parsed as Record<string, unknown>).bizCode)
        : null;

    if (!res.ok || bizCode !== 10000 || !upcomingValidation.valid) {
      const latencyMs = Math.round(performance.now() - startMs);
      const errMsg = !res.ok
        ? `HTTP ${res.status} from SportyBet capability probe`
        : bizCode !== 10000
          ? `Unexpected SportyBet bizCode=${bizCode ?? 'none'}`
          : `Schema contract violation: ${upcomingValidation.errors.join('; ')}`;

      await recordBreakerFailure({
        name: 'sportybet_api',
        errorMessage: errMsg,
        forceTrip: res.status === 403 || res.status === 429,
      });

      const rec: CapabilityProbeRecord = {
        id: probeId,
        status: 'FAILED',
        endpoint: SPORTYBET_PROBE_PATH,
        httpStatus: res.status,
        latencyMs,
        schemaValid: false,
        fixtureSnapshot: {
          bizCode,
          schemaErrors: upcomingValidation.errors,
        },
        errorMessage: errMsg,
        checkedAt,
        unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
      };
      await saveCapabilityProbeRecord(rec);
      await recordAuditEvent({
        eventType: 'SPORTYBET_PROBE_FAILED',
        actor: 'system:probe',
        reason: errMsg,
        details: { httpStatus: res.status, bizCode, latencyMs },
      });
      return rec;
    }

    const dataObj = (parsed as { data?: { tournaments?: Array<{ name?: string; events?: Array<{ eventId?: string; homeTeamName?: string; awayTeamName?: string }> }> } }).data;
    const firstTour = dataObj?.tournaments?.[0];
    const firstEvent = firstTour?.events?.[0];

    let detailSchemaValid = true;
    let detailError: string | null = null;
    let probeSelection: {
      eventId: string;
      marketId: string;
      specifier: string;
      outcomeId: string;
    } | null = null;

    if (firstEvent?.eventId) {
      const detailRes = await fetchFn(
        `${SPORTYBET_PROBE_BASE}/factsCenter/event?eventId=${encodeURIComponent(firstEvent.eventId)}&productId=3`,
        { method: 'GET', headers, signal: controller.signal }
      );
      const detailJson = await detailRes.json().catch(() => null);
      const dv = validateEventDetailPayloadSchema(detailJson);
      detailSchemaValid = detailRes.ok && dv.valid;
      if (!detailSchemaValid) {
        detailError = `Event detail schema check failed: ${dv.errors.join('; ') || `HTTP ${detailRes.status}`}`;
      } else {
        // Pick one harmless active pre-match selection (never places a bet or submits a stake)
        const dMarkets = (
          detailJson as {
            data?: {
              eventId?: string;
              markets?: Array<{
                id?: string;
                specifier?: string;
                status?: number;
                banned?: boolean;
                outcomes?: Array<{ id?: string; isActive?: number; odds?: string | number }>;
              }>;
            };
          }
        )?.data?.markets ?? [];
        const preferred =
          dMarkets.find((m) => String(m.id) === '1' && (m.status ?? 0) === 0 && !m.banned) ??
          dMarkets.find((m) => (m.status ?? 0) === 0 && !m.banned && (m.outcomes ?? []).some((o) => o.isActive === 1));
        const activeOutcome = preferred?.outcomes?.find(
          (o) => o.isActive === 1 && Number(o.odds) > 1.0 && Boolean(o.id)
        );
        if (preferred?.id && activeOutcome?.id) {
          probeSelection = {
            eventId: firstEvent.eventId,
            marketId: String(preferred.id),
            specifier: preferred.specifier ?? '',
            outcomeId: String(activeOutcome.id),
          };
        }
      }
    }

    if (!detailSchemaValid) {
      const latencyMs = Math.round(performance.now() - startMs);
      const rec: CapabilityProbeRecord = {
        id: probeId,
        status: 'UNVERIFIED',
        endpoint: '/factsCenter/event',
        httpStatus: res.status,
        latencyMs,
        schemaValid: false,
        fixtureSnapshot: {
          tournamentCount: dataObj?.tournaments?.length ?? 0,
          sampleEventId: firstEvent?.eventId ?? null,
          roundTripTested: false,
        },
        errorMessage: detailError,
        checkedAt,
        unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
      };
      await saveCapabilityProbeRecord(rec);
      return rec;
    }

    // Round-trip step 3 & 4: generate a shareable booking code and retrieve it back.
    // VERIFIED is granted ONLY when both generation AND exact-selection retrieval pass.
    if (!probeSelection) {
      const latencyMs = Math.round(performance.now() - startMs);
      const rec: CapabilityProbeRecord = {
        id: probeId,
        status: 'UNVERIFIED',
        endpoint: '/orders/share',
        httpStatus: res.status,
        latencyMs,
        schemaValid: true,
        fixtureSnapshot: {
          tournamentCount: dataObj?.tournaments?.length ?? 0,
          sampleEventId: firstEvent?.eventId ?? null,
          roundTripTested: false,
          roundTripReason: 'No active pre-match outcome available to run booking-code round-trip test.',
        },
        errorMessage: 'No active pre-match selection found for booking-code round-trip verification.',
        checkedAt,
        unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
      };
      await saveCapabilityProbeRecord(rec);
      return rec;
    }

    const sharePayload = {
      selections: [
        {
          eventId: probeSelection.eventId,
          marketId: probeSelection.marketId,
          specifier: probeSelection.specifier || undefined,
          outcomeId: probeSelection.outcomeId,
        },
      ],
    };

    const createRes = await fetchFn(`${SPORTYBET_PROBE_BASE}/orders/share`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(sharePayload),
      signal: controller.signal,
    });
    const createJson = (await createRes.json().catch(() => null)) as {
      bizCode?: number;
      data?: { shareCode?: string; unavailableOutcomes?: unknown[] };
    } | null;
    const shareCode =
      typeof createJson?.data?.shareCode === 'string'
        ? createJson.data.shareCode.trim().toUpperCase()
        : '';
    const createOk =
      createRes.ok &&
      createJson?.bizCode === 10000 &&
      /^[A-Z0-9]{4,16}$/.test(shareCode) &&
      (createJson?.data?.unavailableOutcomes?.length ?? 0) === 0;

    if (!createOk) {
      const latencyMs = Math.round(performance.now() - startMs);
      const errMsg = !createRes.ok
        ? `Round-trip POST /orders/share failed with HTTP ${createRes.status}`
        : `Round-trip POST /orders/share failed (bizCode=${createJson?.bizCode ?? 'none'}, shareCode="${shareCode || 'missing'}")`;
      await recordBreakerFailure({
        name: 'sportybet_api',
        errorMessage: errMsg,
        forceTrip: createRes.status === 403 || createRes.status === 429,
      });
      const rec: CapabilityProbeRecord = {
        id: probeId,
        status: 'FAILED',
        endpoint: '/orders/share',
        httpStatus: createRes.status,
        latencyMs,
        schemaValid: false,
        fixtureSnapshot: {
          sampleEventId: probeSelection.eventId,
          roundTripTested: true,
          roundTripCreateOk: false,
          roundTripRetrieveOk: false,
          roundTripMatchOk: false,
        },
        errorMessage: errMsg,
        checkedAt,
        unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
      };
      await saveCapabilityProbeRecord(rec);
      await recordAuditEvent({
        eventType: 'SPORTYBET_PROBE_FAILED',
        actor: 'system:probe',
        reason: errMsg,
        details: { step: 'CREATE_SHARE_CODE', httpStatus: createRes.status, latencyMs },
      });
      return rec;
    }

    const retrieveRes = await fetchFn(
      `${SPORTYBET_PROBE_BASE}/orders/share/${encodeURIComponent(shareCode)}`,
      { method: 'GET', headers, signal: controller.signal }
    );
    const retrieveJson = (await retrieveRes.json().catch(() => null)) as {
      bizCode?: number;
      data?: {
        outcomes?: Array<{
          eventId?: string;
          markets?: Array<{
            id?: string;
            specifier?: string;
            banned?: boolean;
            status?: number;
            outcomes?: Array<{ id?: string; isActive?: number; odds?: string | number }>;
          }>;
        }>;
      };
    } | null;

    const retrieveOk = retrieveRes.ok && retrieveJson?.bizCode === 10000;
    let roundTripMatchOk = false;
    if (retrieveOk) {
      const events = retrieveJson?.data?.outcomes ?? [];
      roundTripMatchOk = events.some(
        (ev) =>
          ev.eventId === probeSelection!.eventId &&
          (ev.markets ?? []).some(
            (mkt) =>
              String(mkt.id) === probeSelection!.marketId &&
              (mkt.specifier ?? '') === probeSelection!.specifier &&
              !mkt.banned &&
              (mkt.status ?? 0) === 0 &&
              (mkt.outcomes ?? []).some(
                (o) =>
                  String(o.id) === probeSelection!.outcomeId &&
                  o.isActive === 1 &&
                  Number(o.odds) > 1.0
              )
          )
      );
    }

    const latencyMs = Math.round(performance.now() - startMs);
    if (!retrieveOk || !roundTripMatchOk) {
      const errMsg = !retrieveOk
        ? `Round-trip GET /orders/share/${shareCode} failed (HTTP ${retrieveRes.status}, bizCode=${retrieveJson?.bizCode ?? 'none'})`
        : `Round-trip GET /orders/share/${shareCode} did not return matching active selection (${probeSelection.eventId}/${probeSelection.marketId}/${probeSelection.outcomeId})`;
      await recordBreakerFailure({
        name: 'sportybet_api',
        errorMessage: errMsg,
        forceTrip: retrieveRes.status === 403 || retrieveRes.status === 429,
      });
      const rec: CapabilityProbeRecord = {
        id: probeId,
        status: 'FAILED',
        endpoint: `/orders/share/${shareCode}`,
        httpStatus: retrieveRes.status,
        latencyMs,
        schemaValid: false,
        fixtureSnapshot: {
          sampleEventId: probeSelection.eventId,
          sampleShareCode: shareCode,
          roundTripTested: true,
          roundTripCreateOk: true,
          roundTripRetrieveOk: retrieveOk,
          roundTripMatchOk,
        },
        errorMessage: errMsg,
        checkedAt,
        unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
      };
      await saveCapabilityProbeRecord(rec);
      await recordAuditEvent({
        eventType: 'SPORTYBET_PROBE_FAILED',
        actor: 'system:probe',
        reason: errMsg,
        details: { step: 'VERIFY_SHARE_CODE', shareCode, httpStatus: retrieveRes.status, latencyMs },
      });
      return rec;
    }

    await recordBreakerSuccess('sportybet_api');
    const rec: CapabilityProbeRecord = {
      id: probeId,
      status: 'VERIFIED',
      endpoint: '/orders/share (round-trip)',
      httpStatus: retrieveRes.status,
      latencyMs,
      schemaValid: true,
      fixtureSnapshot: {
        tournamentCount: dataObj?.tournaments?.length ?? 0,
        sampleEventId: probeSelection.eventId,
        sampleFixture:
          firstEvent?.homeTeamName && firstEvent?.awayTeamName
            ? `${firstEvent.homeTeamName} vs ${firstEvent.awayTeamName}`
            : null,
        sampleShareCode: shareCode,
        roundTripTested: true,
        roundTripCreateOk: true,
        roundTripRetrieveOk: true,
        roundTripMatchOk: true,
      },
      errorMessage: null,
      checkedAt,
      unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
    };
    await saveCapabilityProbeRecord(rec);
    await recordAuditEvent({
      eventType: 'SPORTYBET_PROBE_VERIFIED',
      actor: 'system:probe',
      reason: `SportyBet capability probe round-trip VERIFIED (${shareCode}, ${latencyMs}ms).`,
      details: { httpStatus: retrieveRes.status, shareCode, latencyMs },
    });
    return rec;
  } catch (err) {
    const latencyMs = Math.round(performance.now() - startMs);
    const errMsg = err instanceof Error ? err.message : 'Network error during SportyBet capability probe';
    await recordBreakerFailure({
      name: 'sportybet_api',
      errorMessage: errMsg,
    });
    const rec: CapabilityProbeRecord = {
      id: probeId,
      status: 'FAILED',
      endpoint: SPORTYBET_PROBE_PATH,
      httpStatus: null,
      latencyMs,
      schemaValid: false,
      fixtureSnapshot: {},
      errorMessage: errMsg,
      checkedAt,
      unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
    };
    await saveCapabilityProbeRecord(rec);
    return rec;
  } finally {
    clearTimeout(timer);
  }
}
