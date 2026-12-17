import type { ActiveSourceId, SourceId } from '../../src/types/prediction';
import { isPostgresConfigured, postgresDb as db } from '../postgresDb';

export type SourceRegistryStatus = 'ACTIVE' | 'RETIRED';

export interface RequestBudget {
  maxConcurrencyPerHost: number;
  maxPagesPerSection: number;
  maxTotalPagesPerScan: number;
  politeDelayMs: number;
  timeoutMs: number;
  maxResponseBytes: number;
  maxArchiveDays: number;
}

export interface PredictionSourceRecord {
  id: SourceId;
  name: string;
  baseUrl: string;
  adapterId: string;
  status: SourceRegistryStatus;
  allowedHosts: string[];
  requestBudget: RequestBudget;
  sourceTimezone: string;
  robotsPolicy: string;
  notes?: string;
}

export const DEFAULT_SOURCE_REGISTRY: readonly PredictionSourceRecord[] = [
  {
    id: 'everydaywinningtips',
    name: 'Everyday Winning Tips',
    baseUrl: 'https://www.everydaywinningtips.com.ng',
    adapterId: 'everydaywinningtips_v3',
    status: 'ACTIVE',
    allowedHosts: ['www.everydaywinningtips.com.ng', 'everydaywinningtips.com.ng'],
    requestBudget: {
      maxConcurrencyPerHost: 6,
      maxPagesPerSection: 6,
      maxTotalPagesPerScan: 200,
      politeDelayMs: 20,
      timeoutMs: 10_000,
      maxResponseBytes: 1_572_864,
      maxArchiveDays: 7,
    },
    sourceTimezone: 'Africa/Lagos',
    robotsPolicy: 'RESPECT_ROBOTS_TXT',
    notes: 'Active approved multi-sport source (+01:00 Africa/Lagos).',
  },
  {
    id: 'bet360prediction',
    name: 'Bet360 Prediction',
    baseUrl: 'https://bet360prediction.com',
    adapterId: 'bet360prediction_v3',
    status: 'ACTIVE',
    allowedHosts: ['bet360prediction.com', 'www.bet360prediction.com'],
    requestBudget: {
      maxConcurrencyPerHost: 6,
      maxPagesPerSection: 6,
      maxTotalPagesPerScan: 200,
      politeDelayMs: 20,
      timeoutMs: 10_000,
      maxResponseBytes: 1_572_864,
      maxArchiveDays: 7,
    },
    sourceTimezone: 'Africa/Lagos',
    robotsPolicy: 'RESPECT_ROBOTS_TXT',
    notes: 'Active approved multi-sport source (Africa/Lagos).',
  },
  {
    id: 'victorspredict',
    name: 'VictorsPredict',
    baseUrl: 'https://www.victorspredict.com',
    adapterId: 'retired',
    status: 'RETIRED',
    allowedHosts: [],
    requestBudget: {
      maxConcurrencyPerHost: 0,
      maxPagesPerSection: 0,
      maxTotalPagesPerScan: 0,
      politeDelayMs: 0,
      timeoutMs: 0,
      maxResponseBytes: 0,
      maxArchiveDays: 0,
    },
    sourceTimezone: 'Africa/Lagos',
    robotsPolicy: 'RETIRED_NO_FETCH',
    notes: 'Permanently retired in Stage 3; historical rows remain readable.',
  },
];

export const RETIRED_HOST_BLOCKLIST = new Set([
  'victorspredict.com',
  'www.victorspredict.com',
]);

export function getStaticSourceRegistry(): PredictionSourceRecord[] {
  return DEFAULT_SOURCE_REGISTRY.map((s) => ({
    ...s,
    allowedHosts: [...s.allowedHosts],
    requestBudget: { ...s.requestBudget },
  }));
}

export async function listPredictionSources(): Promise<PredictionSourceRecord[]> {
  if (!isPostgresConfigured()) {
    return getStaticSourceRegistry();
  }
  try {
    const rows = (await db
      .prepare('SELECT * FROM prediction_sources ORDER BY status ASC, id ASC')
      .all()) as Array<Record<string, unknown>>;
    if (rows.length === 0) {
      return getStaticSourceRegistry();
    }
    return rows.map((r) => ({
      id: String(r.id) as SourceId,
      name: String(r.name),
      baseUrl: String(r.base_url),
      adapterId: String(r.adapter_id),
      status: (String(r.status).toUpperCase() === 'RETIRED' ? 'RETIRED' : 'ACTIVE') as SourceRegistryStatus,
      allowedHosts: JSON.parse(String(r.allowed_hosts_json || '[]')),
      requestBudget: JSON.parse(String(r.request_budget_json || '{}')),
      sourceTimezone: String(r.source_timezone || 'Africa/Lagos'),
      robotsPolicy: String(r.robots_policy || 'RESPECT_ROBOTS_TXT'),
      notes: r.notes ? String(r.notes) : undefined,
    }));
  } catch {
    return getStaticSourceRegistry();
  }
}

export function getActiveSourceIds(): ActiveSourceId[] {
  return DEFAULT_SOURCE_REGISTRY.filter((s) => s.status === 'ACTIVE').map(
    (s) => s.id as ActiveSourceId
  );
}

export function getSourceRegistryEntry(sourceId: string): PredictionSourceRecord | null {
  return DEFAULT_SOURCE_REGISTRY.find((s) => s.id === sourceId) ?? null;
}

export function isSourceRetired(sourceId: string): boolean {
  const entry = getSourceRegistryEntry(sourceId);
  return entry?.status === 'RETIRED' || sourceId === 'victorspredict';
}

export function isHostAllowedForSource(urlStr: string, source: PredictionSourceRecord): boolean {
  if (source.status !== 'ACTIVE' || source.allowedHosts.length === 0) {
    return false;
  }
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase();
    if (RETIRED_HOST_BLOCKLIST.has(host) || host.includes('victorspredict')) {
      return false;
    }
    return source.allowedHosts.map((h) => h.toLowerCase()).includes(host);
  } catch {
    return false;
  }
}

export function assertUrlNotRetiredHost(urlStr: string): void {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    if (RETIRED_HOST_BLOCKLIST.has(host) || host.includes('victorspredict')) {
      throw new Error(`Refused request to retired source host: ${host}`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Refused request')) {
      throw err;
    }
  }
}
