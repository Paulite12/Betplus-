import crypto from 'node:crypto';
import { isPostgresConfigured, postgresDb as db } from '../postgresDb';
import { recordAuditEvent } from '../safety/controlPlane';
import { validateSafeHttpUrl } from '../security/hardening';

export function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function processBatchedWithYield<T, R>(
  items: T[],
  batchSize: number,
  fn: (item: T, index: number) => R
): Promise<R[]> {
  const safeBatch = Math.max(1, batchSize);
  const out: R[] = new Array(items.length);
  for (let i = 0; i < items.length; i++) {
    out[i] = fn(items[i], i);
    if ((i + 1) % safeBatch === 0 && i + 1 < items.length) {
      await yieldEventLoop();
    }
  }
  return out;
}

interface ConditionalCacheEntry {
  etag?: string;
  lastModified?: string;
  body: string;
  cachedAt: number;
}

/**
 * Concurrency-bounded HTTP client (<=6 global, <=2 per host) with SSRF guard
 * and conditional ETag / If-Modified-Since caching for free-tier bandwidth savings.
 */
export class BoundedHttpClient {
  private readonly maxGlobal: number;
  private readonly maxPerHost: number;
  private activeGlobal = 0;
  private readonly activeByHost = new Map<string, number>();
  private readonly waitQueue: Array<{ host: string; run: () => void }> = [];
  private readonly conditionalCache = new Map<string, ConditionalCacheEntry>();
  private readonly maxCacheEntries: number;
  private readonly fetchFn: typeof fetch;

  constructor(options?: {
    maxGlobal?: number;
    maxPerHost?: number;
    maxCacheEntries?: number;
    fetchImpl?: typeof fetch;
  }) {
    this.maxGlobal = Math.max(1, Math.min(6, options?.maxGlobal ?? 6));
    this.maxPerHost = Math.max(1, Math.min(2, options?.maxPerHost ?? 2));
    this.maxCacheEntries = options?.maxCacheEntries ?? 250;
    this.fetchFn = options?.fetchImpl ?? fetch;
  }

  private async acquire(host: string): Promise<void> {
    const hostCount = this.activeByHost.get(host) ?? 0;
    if (this.activeGlobal < this.maxGlobal && hostCount < this.maxPerHost) {
      this.activeGlobal++;
      this.activeByHost.set(host, hostCount + 1);
      return;
    }
    await new Promise<void>((resolve) => {
      this.waitQueue.push({ host, run: resolve });
    });
  }

  private release(host: string): void {
    this.activeGlobal = Math.max(0, this.activeGlobal - 1);
    const nextHost = Math.max(0, (this.activeByHost.get(host) ?? 1) - 1);
    if (nextHost === 0) this.activeByHost.delete(host);
    else this.activeByHost.set(host, nextHost);

    for (let i = 0; i < this.waitQueue.length; i++) {
      const candidate = this.waitQueue[i];
      const cCount = this.activeByHost.get(candidate.host) ?? 0;
      if (this.activeGlobal < this.maxGlobal && cCount < this.maxPerHost) {
        this.waitQueue.splice(i, 1);
        this.activeGlobal++;
        this.activeByHost.set(candidate.host, cCount + 1);
        candidate.run();
        break;
      }
    }
  }

  async getTextConditional(
    rawUrl: string,
    options?: { headers?: Record<string, string>; timeoutMs?: number }
  ): Promise<{ ok: boolean; status: number; body: string; notModified: boolean; url: string }> {
    const checked = validateSafeHttpUrl(rawUrl);
    if (!checked.ok) {
      throw new Error(`SSRF_BLOCKED: ${checked.reason}`);
    }
    const host = checked.url.hostname.toLowerCase();
    await this.acquire(host);
    try {
      const cached = this.conditionalCache.get(checked.url.toString());
      const reqHeaders: Record<string, string> = { ...(options?.headers ?? {}) };
      if (cached?.etag) reqHeaders['If-None-Match'] = cached.etag;
      if (cached?.lastModified) reqHeaders['If-Modified-Since'] = cached.lastModified;

      const res = await this.fetchFn(checked.url.toString(), {
        method: 'GET',
        headers: reqHeaders,
        signal: AbortSignal.timeout(options?.timeoutMs ?? 8000),
      });

      if (res.status === 304 && cached) {
        return {
          ok: true,
          status: 304,
          body: cached.body,
          notModified: true,
          url: checked.url.toString(),
        };
      }

      const body = await res.text();
      if (res.ok) {
        const etag = res.headers.get('etag') ?? undefined;
        const lastModified = res.headers.get('last-modified') ?? undefined;
        if (etag || lastModified) {
          if (this.conditionalCache.size >= this.maxCacheEntries) {
            const oldestKey = this.conditionalCache.keys().next().value;
            if (oldestKey) this.conditionalCache.delete(oldestKey);
          }
          this.conditionalCache.set(checked.url.toString(), {
            etag,
            lastModified,
            body,
            cachedAt: Date.now(),
          });
        }
      }

      return {
        ok: res.ok,
        status: res.status,
        body,
        notModified: false,
        url: checked.url.toString(),
      };
    } finally {
      this.release(host);
    }
  }
}

export const RETENTION_PROTECTED_TABLES = new Set([
  'analyzed_predictions',
  'betpulse_tickets',
  'betpulse_ticket_legs',
  'daily_reports',
  'daily_immutable_reports',
  'safety_audit_logs',
  'settlement_corrections',
  'schema_migrations',
]);

export function buildRetentionDeleteStatements(now: Date = new Date()): Array<{
  table: string;
  sql: string;
  cutoffIso: string;
}> {
  const isoMinusDays = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const dateMinusDays = (days: number) => isoMinusDays(days).slice(0, 10);

  return [
    {
      table: 'odds_snapshots',
      sql: 'DELETE FROM odds_snapshots WHERE expires_at < ?',
      cutoffIso: isoMinusDays(7),
    },
    {
      table: 'raw_predictions',
      sql: 'DELETE FROM raw_predictions WHERE date_key < ?',
      cutoffIso: dateMinusDays(30),
    },
    {
      table: 'result_logs',
      sql: 'DELETE FROM result_logs WHERE checked_at < ?',
      cutoffIso: isoMinusDays(45),
    },
    {
      table: 'sportybet_request_logs',
      sql: 'DELETE FROM sportybet_request_logs WHERE created_at < ?',
      cutoffIso: isoMinusDays(30),
    },
    {
      table: 'custom_tickets',
      sql: 'DELETE FROM custom_tickets WHERE expires_at < ?',
      cutoffIso: isoMinusDays(7),
    },
    {
      table: 'background_jobs',
      sql: `DELETE FROM background_jobs WHERE status IN ('SUCCEEDED', 'FAILED', 'CANCELLED') AND finished_at IS NOT NULL AND finished_at < ?`,
      cutoffIso: isoMinusDays(14),
    },
  ];
}

export async function runStorageRetentionCleanup(options?: {
  now?: Date;
  dryRun?: boolean;
}): Promise<{
  ok: boolean;
  dryRun: boolean;
  deletedCounts: Record<string, number>;
  preservedTables: string[];
}> {
  const statements = buildRetentionDeleteStatements(options?.now);
  const dryRun = options?.dryRun === true || !isPostgresConfigured();
  const deletedCounts: Record<string, number> = {};

  for (const st of statements) {
    if (RETENTION_PROTECTED_TABLES.has(st.table)) {
      throw new Error(`Safety violation: attempted to prune protected table ${st.table}`);
    }
    if (dryRun) {
      deletedCounts[st.table] = 0;
      continue;
    }
    try {
      const res = await db.prepare(st.sql).run(st.cutoffIso);
      deletedCounts[st.table] = Number(res.changes ?? 0);
    } catch {
      deletedCounts[st.table] = 0;
    }
  }

  if (!dryRun) {
    await recordAuditEvent({
      eventType: 'STORAGE_RETENTION_CLEANUP',
      actor: 'system:maintenance',
      reason: 'Pruned expired transient snapshots/logs to stay within Supabase 500 MB free tier.',
      details: { deletedCounts },
    });
  }

  return {
    ok: true,
    dryRun,
    deletedCounts,
    preservedTables: Array.from(RETENTION_PROTECTED_TABLES),
  };
}

export function computeBackupChecksum(tables: Record<string, unknown[]>): string {
  const sortedKeys = Object.keys(tables).sort();
  const canonical = JSON.stringify(
    Object.fromEntries(sortedKeys.map((k) => [k, tables[k]]))
  );
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function verifyBackupPayloadRoundTrip(rawJson: string): {
  ok: boolean;
  checksumMatch: boolean;
  tableCounts: Record<string, number>;
  error?: string;
} {
  try {
    const parsed = JSON.parse(rawJson) as {
      exportedAt?: string;
      checksumSha256?: string;
      tables?: Record<string, unknown[]>;
    };
    if (!parsed || typeof parsed !== 'object' || !parsed.tables || typeof parsed.tables !== 'object') {
      return { ok: false, checksumMatch: false, tableCounts: {}, error: 'Missing tables map.' };
    }
    const tableCounts: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed.tables)) {
      if (!Array.isArray(v)) {
        return { ok: false, checksumMatch: false, tableCounts: {}, error: `Table "${k}" is not an array.` };
      }
      tableCounts[k] = v.length;
    }
    const computed = computeBackupChecksum(parsed.tables);
    const checksumMatch = parsed.checksumSha256 ? parsed.checksumSha256 === computed : true;
    return { ok: checksumMatch, checksumMatch, tableCounts };
  } catch (err) {
    return {
      ok: false,
      checksumMatch: false,
      tableCounts: {},
      error: err instanceof Error ? err.message : 'Invalid backup JSON.',
    };
  }
}
