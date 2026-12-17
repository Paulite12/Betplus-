import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import type {
  RawPrediction,
  SectionAudit,
  SourceCoverageReport,
  SourceId,
} from '../../src/types/prediction';
import { getSourceFingerprint, saveSourceFingerprint } from '../db';
import { ensureStage3SchemaAndSeed } from '../migrations/stage3Collection';
import { isPostgresConfigured, postgresDb as db } from '../postgresDb';
import {
  canonicalSelectionKey,
  getLagosDateKey,
} from '../logic/marketMath';
import { normalizeMarketStructured, type StructuredCanonicalMarket } from '../logic/marketNormalization';
import { classifySport, type ClassifySportResult } from '../logic/sportClassification';
import {
  buildCanonicalEventKey,
  canonicalTeamKey,
  canonicalTeamName,
  deterministicTeamId,
  extractTeamQualifiers,
  matchMatchupsWithContext,
  normalizeTeamName,
} from '../logic/teamIdentity';
import {
  buildLagosScanWindow,
  isValidIsoDateKey,
  normalizeKickoffAndTiming,
  shiftDateKey,
  type ScanWindowBounds,
  type TimingStatus,
} from '../logic/timeWindow';
import {
  isNonContentAssetPath,
  isPathAllowedByRobots,
  parseRobotsTxt,
  politeDelay,
  type RobotsRules,
} from './httpClient';
import type {
  AdapterParseResult,
  SectionDescriptor,
  SourceAdapter,
  VerbatimRawExtraction,
} from './sourceAdapter';
import {
  assertUrlNotRetiredHost,
  getSourceRegistryEntry,
  isHostAllowedForSource,
  isSourceRetired,
  type PredictionSourceRecord,
} from './sourceRegistry';

const SCANNER_USER_AGENT =
  'BetPulseCollector/3.0 (+https://betpulse.local/bot; sports-verification-research)';

export interface HttpFetchResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  finalUrl: string;
  bytes: number;
  durationMs: number;
  errorClass?:
    | 'TIMEOUT'
    | 'NETWORK'
    | 'HTTP_429'
    | 'HTTP_4XX'
    | 'HTTP_5XX'
    | 'SSRF_BLOCKED'
    | 'SIZE_EXCEEDED'
    | 'RETIRED_SOURCE';
  errorMessage?: string;
}

export type HttpFetcher = (
  url: string,
  options: { timeoutMs: number; maxBytes: number; userAgent: string }
) => Promise<HttpFetchResponse>;

export interface NormalizedStage3Record {
  id: string;
  rawSourceId: string;
  scanRunId: string;
  sourceId: SourceId;
  dateKey: string;
  eventKey: string | null;
  sport: string;
  sportStatus: ClassifySportResult['status'];
  sportConfidence: ClassifySportResult['confidence'];
  sportEvidence: string[];
  competitionNormalized: string;
  homeTeamId: string | null;
  awayTeamId: string | null;
  homeTeamName: string;
  awayTeamName: string;
  kickoffUtc: string | null;
  kickoffLagos: string | null;
  kickoffTzUnverified: boolean;
  timingStatus: TimingStatus;
  marketCanonical: StructuredCanonicalMarket;
  oddsValue: number | null;
  publishedProbability: number | null;
  normalizationStatus: 'OK' | 'AMBIGUOUS' | 'INVALID' | 'UNPARSED';
  verificationStatuses: string[];
  notes: string;
  evidence: string[];
}

export interface ScanPageAuditRecord {
  scanRunId: string;
  sourceId: SourceId;
  sectionUrl: string;
  pageUrl: string;
  httpStatus: number | null;
  bytes: number;
  durationMs: number;
  predictionsFound: number;
  errorClass: string | null;
  errorMessage: string | null;
  contentHash: string | null;
  fetchedAt: string;
}

export interface ScanSectionSummaryRecord {
  scanRunId: string;
  sourceId: SourceId;
  sectionUrl: string;
  sectionLabel: string;
  rawSportLabel: string | null;
  classifiedSport: string | null;
  kind: string;
  discoveredFrom: string;
  status:
    | 'SCANNED'
    | 'EMPTY'
    | 'INACCESSIBLE_RESTRICTED'
    | 'INACCESSIBLE_ERROR'
    | 'BLOCKED_ROBOTS'
    | 'UNSCANNED';
  pagesAttempted: number;
  pagesSucceeded: number;
  pagesFailed: number;
  predictionsExtracted: number;
  unparsedCount: number;
  invalidCount: number;
  capTruncated: boolean;
  errorClass: string | null;
  reason: string | null;
}

export interface SourceScanResult {
  scanRunId: string;
  dateKey: string;
  window: ScanWindowBounds;
  coverageReports: SourceCoverageReport[];
  rawPredictions: RawPrediction[];
  verbatimExtractions: VerbatimRawExtraction[];
  normalizedRecords: NormalizedStage3Record[];
  sectionRecords: ScanSectionSummaryRecord[];
  pageRecords: ScanPageAuditRecord[];
}

function normalizeUrlForVisit(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = '';
    // Keep query parameters sorted for deterministic pagination loop detection
    const entries = Array.from(u.searchParams.entries()).sort(([a], [b]) => a.localeCompare(b));
    u.search = '';
    for (const [k, v] of entries) u.searchParams.append(k, v);
    return u.toString();
  } catch {
    return rawUrl;
  }
}

export function parseRetryAfterMs(headerVal: string | undefined, nowMs: number = Date.now()): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  if (/^\d+$/.test(trimmed)) {
    const sec = Number(trimmed);
    return Number.isFinite(sec) ? Math.min(15_000, Math.max(100, sec * 1000)) : null;
  }
  const ts = Date.parse(trimmed);
  if (!Number.isNaN(ts)) {
    const diff = ts - nowMs;
    if (diff > 0) return Math.min(15_000, diff);
  }
  return null;
}

/**
 * Safe SSRF-guarded HTTP fetcher:
 *  - Refuses retired hosts immediately before opening any socket.
 *  - Uses `redirect: 'manual'` and validates every redirect target against `source.allowedHosts`.
 *  - Enforces byte size cap and strict timeout.
 */
export function createSafeSourceFetcher(
  source: PredictionSourceRecord,
  injectedFetcher?: HttpFetcher
): HttpFetcher {
  return async (url, options) => {
    try {
      assertUrlNotRetiredHost(url);
    } catch (err) {
      return {
        status: 0,
        headers: {},
        body: '',
        finalUrl: url,
        bytes: 0,
        durationMs: 0,
        errorClass: 'RETIRED_SOURCE',
        errorMessage: err instanceof Error ? err.message : 'Retired source blocked',
      };
    }

    if (!isHostAllowedForSource(url, source)) {
      return {
        status: 0,
        headers: {},
        body: '',
        finalUrl: url,
        bytes: 0,
        durationMs: 0,
        errorClass: 'SSRF_BLOCKED',
        errorMessage: `Host not in allowlist for source ${source.id}: ${url}`,
      };
    }

    if (injectedFetcher) {
      const res = await injectedFetcher(url, options);
      if (res.finalUrl && !isHostAllowedForSource(res.finalUrl, source)) {
        return {
          ...res,
          body: '',
          errorClass: 'SSRF_BLOCKED',
          errorMessage: `Redirected outside allowed host boundary: ${res.finalUrl}`,
        };
      }
      if (res.bytes > options.maxBytes) {
        return {
          ...res,
          body: '',
          errorClass: 'SIZE_EXCEEDED',
          errorMessage: `Response exceeded size limit (${res.bytes} > ${options.maxBytes})`,
        };
      }
      return res;
    }

    let currentUrl = url;
    const started = Date.now();
    for (let hop = 0; hop < 5; hop++) {
      assertUrlNotRetiredHost(currentUrl);
      if (!isHostAllowedForSource(currentUrl, source)) {
        return {
          status: 0,
          headers: {},
          body: '',
          finalUrl: currentUrl,
          bytes: 0,
          durationMs: Date.now() - started,
          errorClass: 'SSRF_BLOCKED',
          errorMessage: `Redirect blocked outside host boundary: ${currentUrl}`,
        };
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), options.timeoutMs);
      try {
        const res = await fetch(currentUrl, {
          headers: {
            'User-Agent': options.userAgent,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          redirect: 'manual',
          signal: controller.signal,
        });
        clearTimeout(timer);

        const headersObj: Record<string, string> = {};
        res.headers.forEach((v, k) => {
          headersObj[k.toLowerCase()] = v;
        });

        if (res.status >= 300 && res.status < 400 && headersObj.location) {
          const nextUrl = new URL(headersObj.location, currentUrl).toString();
          if (!isHostAllowedForSource(nextUrl, source)) {
            return {
              status: res.status,
              headers: headersObj,
              body: '',
              finalUrl: nextUrl,
              bytes: 0,
              durationMs: Date.now() - started,
              errorClass: 'SSRF_BLOCKED',
              errorMessage: `Cross-host redirect blocked: ${nextUrl}`,
            };
          }
          currentUrl = nextUrl;
          continue;
        }

        const contentLen = Number(headersObj['content-length'] ?? '0');
        if (Number.isFinite(contentLen) && contentLen > options.maxBytes) {
          return {
            status: res.status,
            headers: headersObj,
            body: '',
            finalUrl: currentUrl,
            bytes: contentLen,
            durationMs: Date.now() - started,
            errorClass: 'SIZE_EXCEEDED',
            errorMessage: `Content-Length ${contentLen} exceeded maxResponseBytes ${options.maxBytes}`,
          };
        }

        const buf = await res.arrayBuffer();
        const bytes = buf.byteLength;
        if (bytes > options.maxBytes) {
          return {
            status: res.status,
            headers: headersObj,
            body: '',
            finalUrl: currentUrl,
            bytes,
            durationMs: Date.now() - started,
            errorClass: 'SIZE_EXCEEDED',
            errorMessage: `Payload ${bytes} bytes exceeded maxResponseBytes ${options.maxBytes}`,
          };
        }

        const body = new TextDecoder('utf-8').decode(buf);
        const errorClass =
          res.status === 429
            ? 'HTTP_429'
            : res.status >= 500
              ? 'HTTP_5XX'
              : res.status >= 400
                ? 'HTTP_4XX'
                : undefined;

        return {
          status: res.status,
          headers: headersObj,
          body,
          finalUrl: currentUrl,
          bytes,
          durationMs: Date.now() - started,
          errorClass,
          errorMessage: errorClass ? `HTTP ${res.status}` : undefined,
        };
      } catch (err) {
        clearTimeout(timer);
        const isAbort = err instanceof Error && err.name === 'AbortError';
        return {
          status: 0,
          headers: {},
          body: '',
          finalUrl: currentUrl,
          bytes: 0,
          durationMs: Date.now() - started,
          errorClass: isAbort ? 'TIMEOUT' : 'NETWORK',
          errorMessage: err instanceof Error ? err.message : 'Network error',
        };
      }
    }

    return {
      status: 0,
      headers: {},
      body: '',
      finalUrl: currentUrl,
      bytes: 0,
      durationMs: Date.now() - started,
      errorClass: 'NETWORK',
      errorMessage: 'Too many redirects',
    };
  };
}

async function fetchWithBackoffAndJitter(
  url: string,
  fetcher: HttpFetcher,
  options: { timeoutMs: number; maxBytes: number; retries?: number; baseDelayMs?: number }
): Promise<HttpFetchResponse> {
  const retries = options.retries ?? 2;
  const baseDelay = options.baseDelayMs ?? 150;
  let lastRes: HttpFetchResponse | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetcher(url, {
      timeoutMs: options.timeoutMs,
      maxBytes: options.maxBytes,
      userAgent: SCANNER_USER_AGENT,
    });
    lastRes = res;

    // Never retry non-transient errors (SSRF, retired source, 4xx except 429, size exceeded)
    if (
      res.errorClass === 'SSRF_BLOCKED' ||
      res.errorClass === 'RETIRED_SOURCE' ||
      res.errorClass === 'SIZE_EXCEEDED' ||
      res.errorClass === 'HTTP_4XX'
    ) {
      return res;
    }

    const shouldRetry =
      attempt < retries &&
      (res.status === 429 ||
        res.status >= 500 ||
        res.errorClass === 'TIMEOUT' ||
        res.errorClass === 'NETWORK');
    if (!shouldRetry) return res;

    const retryAfter = parseRetryAfterMs(res.headers['retry-after']);
    const expDelay = baseDelay * Math.pow(2, attempt);
    const jitter = Math.floor(Math.random() * 60);
    await politeDelay(retryAfter ?? expDelay + jitter);
  }

  return lastRes!;
}

async function discoverSitemapUrls(
  baseUrl: string,
  robots: RobotsRules,
  fetcher: HttpFetcher,
  source: PredictionSourceRecord,
  isPredictionUrl: (url: string) => boolean
): Promise<string[]> {
  const candidateSitemaps = Array.from(
    new Set([
      ...robots.sitemaps,
      `${baseUrl.replace(/\/$/, '')}/sitemap_index.xml`,
      `${baseUrl.replace(/\/$/, '')}/sitemap.xml`,
    ])
  ).slice(0, 4);

  const discoveredUrls: string[] = [];
  const subSitemaps: string[] = [];

  const extractLocs = (xml: string): string[] => {
    const matches: string[] = [];
    const re = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml)) !== null) {
      matches.push(m[1].trim());
    }
    return matches;
  };

  const fetchedTop = await Promise.all(
    candidateSitemaps
      .filter((smUrl) => isHostAllowedForSource(smUrl, source))
      .map((smUrl) =>
        fetchWithBackoffAndJitter(smUrl, fetcher, {
          timeoutMs: Math.min(8000, source.requestBudget.timeoutMs),
          maxBytes: source.requestBudget.maxResponseBytes,
          retries: 1,
          baseDelayMs: 40,
        })
      )
  );

  for (const res of fetchedTop) {
    if (res.status >= 200 && res.status < 300 && res.body.includes('<loc>')) {
      for (const loc of extractLocs(res.body)) {
        if (loc.endsWith('.xml')) {
          if (subSitemaps.length < 5 && !subSitemaps.includes(loc)) subSitemaps.push(loc);
        } else if (isPredictionUrl(loc) && !isNonContentAssetPath(loc)) {
          discoveredUrls.push(loc);
        }
      }
    }
  }

  const fetchedSubs = await Promise.all(
    subSitemaps
      .slice(0, 4)
      .filter((subUrl) => isHostAllowedForSource(subUrl, source))
      .map((subUrl) =>
        fetchWithBackoffAndJitter(subUrl, fetcher, {
          timeoutMs: Math.min(8000, source.requestBudget.timeoutMs),
          maxBytes: source.requestBudget.maxResponseBytes,
          retries: 0,
          baseDelayMs: 40,
        })
      )
  );

  for (const res of fetchedSubs) {
    if (res.status >= 200 && res.status < 300 && res.body.includes('<loc>')) {
      for (const loc of extractLocs(res.body)) {
        if (!loc.endsWith('.xml') && isPredictionUrl(loc) && !isNonContentAssetPath(loc)) {
          discoveredUrls.push(loc);
        }
        if (discoveredUrls.length >= 60) break;
      }
    }
  }

  return Array.from(new Set(discoveredUrls)).slice(0, 60);
}

/**
 * Extracts generic WordPress/HTML pagination links (`rel="next"`, `/page/N/`, `?page=N`, Older/Next).
 */
export function extractPaginationNextUrls(html: string, currentUrl: string, baseUrl: string): string[] {
  const $ = cheerio.load(html);
  const candidates = new Set<string>();
  const currentNorm = normalizeUrlForVisit(currentUrl);

  const tryAdd = (href: string | undefined) => {
    if (!href) return;
    try {
      const abs = new URL(href, currentUrl);
      if (abs.origin !== new URL(baseUrl).origin) return;
      abs.hash = '';
      const norm = normalizeUrlForVisit(abs.toString());
      if (norm !== currentNorm) candidates.add(norm);
    } catch {
      // ignore invalid url
    }
  };

  $('link[rel="next"], a[rel="next"]').each((_, el) => tryAdd($(el).attr('href')));
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const txt = $(el).text().replace(/\s+/g, ' ').trim().toLowerCase();
    if (
      /\/page\/\d+\/?$/i.test(href) ||
      /[?&]page=\d+/i.test(href) ||
      /^(next|older|next page|»|>)$/i.test(txt)
    ) {
      if (/\/page\/\d+\/?|[?&]page=\d+/i.test(href)) {
        tryAdd(href);
      }
    }
  });

  return Array.from(candidates);
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const capped = Math.max(1, Math.min(8, limit));
  const results: R[] = new Array(items.length);
  let nextIdx = 0;

  async function runLane() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx]);
    }
  }

  const lanes = Array.from({ length: Math.min(capped, items.length) }, () => runLane());
  await Promise.all(lanes);
  return results;
}

interface PendingTeamRecord {
  id: string;
  canonicalName: string;
  sport: string;
  qualifiersJson: string;
}

interface PendingAliasRecord {
  id: string;
  teamId: string;
  aliasNormalized: string;
  sport: string;
  competitionHint: string | null;
}

export async function runSourceScan(options: {
  adapters: SourceAdapter[];
  dateKey?: string;
  triggerType?: string;
  resumeFromRunId?: string;
  fetcher?: HttpFetcher;
  now?: Date;
  persistToDb?: boolean;
  onProgress?: (info: {
    sourceId: SourceId;
    stage: string;
    completedSections: number;
    totalSections: number;
  }) => Promise<void> | void;
}): Promise<SourceScanResult> {
  const now = options.now ?? new Date();
  const dateKey = options.dateKey ?? getLagosDateKey(now);
  const window = buildLagosScanWindow(dateKey);
  const scanRunId =
    options.resumeFromRunId ?? `scan_${dateKey}_${crypto.randomUUID().slice(0, 8)}`;
  const shouldPersist = (options.persistToDb ?? true) && isPostgresConfigured();

  if (shouldPersist) {
    await ensureStage3SchemaAndSeed();
    await db
      .prepare(
        `INSERT INTO scan_runs (
          id, date_key, window_start_utc, window_end_utc, trigger_type, status,
          sources_requested_json, checkpoint_json, started_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          status = 'RUNNING',
          error_message = NULL`
      )
      .run(
        scanRunId,
        dateKey,
        window.windowStartUtc,
        window.windowEndUtc,
        options.triggerType ?? 'MANUAL',
        'RUNNING',
        JSON.stringify(options.adapters.map((a) => a.id)),
        JSON.stringify({ resumed: Boolean(options.resumeFromRunId) }),
        now.toISOString()
      );
  }

  // Load previously fetched pages if resuming an interrupted run
  const completedPagesBySource = new Map<string, Set<string>>();
  if (shouldPersist && options.resumeFromRunId) {
    const prevPages = (await db
      .prepare(`SELECT source_id, page_url FROM scan_pages WHERE scan_run_id = ? AND error_class IS NULL`)
      .all(scanRunId)) as Array<{ source_id: string; page_url: string }>;
    for (const row of prevPages) {
      const set = completedPagesBySource.get(row.source_id) ?? new Set<string>();
      set.add(normalizeUrlForVisit(row.page_url));
      completedPagesBySource.set(row.source_id, set);
    }
  }

  const allCoverage: SourceCoverageReport[] = [];
  const allRawPredictions: RawPrediction[] = [];
  const allVerbatim: VerbatimRawExtraction[] = [];
  const allNormalized: NormalizedStage3Record[] = [];
  const allSections: ScanSectionSummaryRecord[] = [];
  const allPages: ScanPageAuditRecord[] = [];

  const activeAdapters = options.adapters.filter((adapter) => {
    if (isSourceRetired(adapter.id)) return false;
    const rec = getSourceRegistryEntry(adapter.id);
    return Boolean(rec && rec.status === 'ACTIVE');
  });

  const scanSingleAdapter = async (adapter: SourceAdapter) => {
    const adapterCoverage: SourceCoverageReport[] = [];
    const adapterRaw: RawPrediction[] = [];
    const adapterVerbatim: VerbatimRawExtraction[] = [];
    const adapterNormalized: NormalizedStage3Record[] = [];
    const adapterSections: ScanSectionSummaryRecord[] = [];
    const adapterPages: ScanPageAuditRecord[] = [];
    const adapterTeamMap = new Map<string, PendingTeamRecord>();
    const adapterAliasMap = new Map<string, PendingAliasRecord>();

    const sourceRecord = getSourceRegistryEntry(adapter.id)!;
    try {
    const fetcher = createSafeSourceFetcher(sourceRecord, options.fetcher);
    const budget = sourceRecord.requestBudget;
    const completedBeforeResume = completedPagesBySource.get(adapter.id) ?? new Set<string>();
    const visitedUrls = new Set<string>(completedBeforeResume);
    const pageFetchCache = new Map<string, Promise<HttpFetchResponse>>();

    const cachedFetch = (targetUrl: string, retries: number, baseDelayMs: number): Promise<HttpFetchResponse> => {
      const normUrl = normalizeUrlForVisit(targetUrl);
      const existing = pageFetchCache.get(normUrl);
      if (existing) return existing;
      const promise = (async () => {
        if (budget.politeDelayMs > 0) await politeDelay(budget.politeDelayMs);
        return fetchWithBackoffAndJitter(normUrl, fetcher, {
          timeoutMs: budget.timeoutMs,
          maxBytes: budget.maxResponseBytes,
          retries,
          baseDelayMs,
        });
      })();
      pageFetchCache.set(normUrl, promise);
      return promise;
    };

    // 1. Check robots.txt
    const robotsUrl = `${adapter.baseUrl.replace(/\/$/, '')}/robots.txt`;
    const robotsRes = await fetchWithBackoffAndJitter(robotsUrl, fetcher, {
      timeoutMs: Math.min(6000, budget.timeoutMs),
      maxBytes: budget.maxResponseBytes,
      retries: 1,
      baseDelayMs: 40,
    });
    const robots: RobotsRules =
      robotsRes.status >= 200 && robotsRes.status < 300
        ? parseRobotsTxt(robotsRes.body)
        : { allow: [], disallow: [], sitemaps: [] };

    const homepageUrl = normalizeUrlForVisit(`${adapter.baseUrl.replace(/\/$/, '')}/`);
    if (!isPathAllowedByRobots(homepageUrl, robots)) {
      const blockedCov: SourceCoverageReport = {
        sourceId: adapter.id,
        sourceName: adapter.name,
        baseUrl: adapter.baseUrl,
        reachable: true,
        robotsAllowed: false,
        scanStatus: 'FAILED',
        coveragePercent: 0,
        sectionsDiscovered: 1,
        sectionsAccessed: 0,
        sectionsScanned: 0,
        sectionsFailed: 0,
        sectionsRestricted: 1,
        sectionsUnscanned: 0,
        rawPredictionsCollected: 0,
        uniqueFixturesCollected: 0,
        marketsCollected: 0,
        duplicateEntries: 0,
        staleOrInvalidEntries: 0,
        layoutFingerprint: '',
        layoutChanged: false,
        errorMessage: 'Homepage disallowed by robots.txt; zero prediction pages fetched.',
        sections: [
          {
            url: homepageUrl,
            sectionName: 'Homepage',
            sportHint: 'All sports',
            categoryType: 'Homepage',
            discoveredFrom: 'homepage',
            status: 'BLOCKED_ROBOTS',
            httpStatus: null,
            rawCollected: 0,
            validForToday: 0,
            staleOrWrongDate: 0,
            errorMessage: 'Disallowed by robots.txt',
          },
        ],
      };
      adapterCoverage.push(blockedCov);
      return {
        adapterCoverage,
        adapterRaw,
        adapterVerbatim,
        adapterNormalized,
        adapterSections,
        adapterPages,
        adapterTeamMap,
        adapterAliasMap,
      };
    }

    // 2. Fetch homepage
    const homeRes = await fetchWithBackoffAndJitter(homepageUrl, fetcher, {
      timeoutMs: budget.timeoutMs,
      maxBytes: budget.maxResponseBytes,
      retries: 2,
      baseDelayMs: 80,
    });
    pageFetchCache.set(homepageUrl, Promise.resolve(homeRes));

    const homePageRecord: ScanPageAuditRecord = {
      scanRunId,
      sourceId: adapter.id,
      sectionUrl: homepageUrl,
      pageUrl: homepageUrl,
      httpStatus: homeRes.status || null,
      bytes: homeRes.bytes,
      durationMs: homeRes.durationMs,
      predictionsFound: 0,
      errorClass: homeRes.errorClass ?? null,
      errorMessage: homeRes.errorMessage ?? null,
      contentHash: homeRes.body
        ? crypto.createHash('sha1').update(homeRes.body).digest('hex').slice(0, 16)
        : null,
      fetchedAt: now.toISOString(),
    };

    if (homeRes.errorClass || homeRes.status >= 400 || !homeRes.body) {
      adapterPages.push(homePageRecord);
      adapterCoverage.push({
        sourceId: adapter.id,
        sourceName: adapter.name,
        baseUrl: adapter.baseUrl,
        reachable: false,
        robotsAllowed: true,
        scanStatus: 'FAILED',
        coveragePercent: 0,
        sectionsDiscovered: 0,
        sectionsAccessed: 0,
        sectionsScanned: 0,
        sectionsFailed: 1,
        sectionsRestricted: 0,
        sectionsUnscanned: 0,
        rawPredictionsCollected: 0,
        uniqueFixturesCollected: 0,
        marketsCollected: 0,
        duplicateEntries: 0,
        staleOrInvalidEntries: 0,
        layoutFingerprint: '',
        layoutChanged: false,
        errorMessage: `Homepage unreachable: ${homeRes.errorMessage ?? `HTTP ${homeRes.status}`}`,
        sections: [],
      });
      return {
        adapterCoverage,
        adapterRaw,
        adapterVerbatim,
        adapterNormalized,
        adapterSections,
        adapterPages,
        adapterTeamMap,
        adapterAliasMap,
      };
    }

    // 3. Discover sections from homepage, nav, category/comp links, and sitemaps
    const sitemapUrls = adapter.capabilities.supportsSitemap
      ? await discoverSitemapUrls(adapter.baseUrl, robots, fetcher, sourceRecord, (u) =>
          adapter.isPredictionUrl(u)
        )
      : [];

    const discoveredSections = adapter.discoverSections({
      homepageHtml: homeRes.body,
      sitemapUrls,
      window,
    });

    // Deduplicate sections cleanly
    const sectionMap = new Map<string, SectionDescriptor>();
    for (const sec of discoveredSections) {
      const normUrl = normalizeUrlForVisit(sec.url);
      if (!sectionMap.has(normUrl)) {
        sectionMap.set(normUrl, { ...sec, url: normUrl });
      }
    }
    if (!sectionMap.has(homepageUrl)) {
      sectionMap.set(homepageUrl, {
        url: homepageUrl,
        label: 'Homepage',
        kind: 'homepage',
        discoveredFrom: 'homepage',
      });
    }

    const sectionList = Array.from(sectionMap.values());
    const maxTotalPages = Math.max(1, budget.maxTotalPagesPerScan || 200);
    let totalPagesFetched = 0;

    let layoutFingerprint = '';
    const sectionAudits: SectionAudit[] = [];
    const seenCardKeys = new Set<string>();
    const uniqueFixtures = new Set<string>();
    const uniqueMarkets = new Set<string>();
    let sourceDuplicates = 0;
    let sourceStaleOrInvalid = 0;
    let sectionsCompleted = 0;

    // 4. Process sections concurrently up to host budget
    const processSection = async (sec: SectionDescriptor) => {
      if (!isPathAllowedByRobots(sec.url, robots)) {
        const audit: SectionAudit = {
          url: sec.url,
          sectionName: sec.label,
          sportHint: sec.explicitSport ?? 'Unknown',
          categoryType: sec.categoryType ?? sec.kind,
          discoveredFrom: sec.discoveredFrom === 'pagination' ? 'sublink' : sec.discoveredFrom,
          status: 'BLOCKED_ROBOTS',
          httpStatus: null,
          rawCollected: 0,
          validForToday: 0,
          staleOrWrongDate: 0,
          errorMessage: 'Disallowed by robots.txt',
        };
        sectionAudits.push(audit);
        adapterSections.push({
          scanRunId,
          sourceId: adapter.id,
          sectionUrl: sec.url,
          sectionLabel: sec.label,
          rawSportLabel: sec.explicitSport ?? null,
          classifiedSport: sec.explicitSport ?? null,
          kind: sec.kind,
          discoveredFrom: sec.discoveredFrom,
          status: 'BLOCKED_ROBOTS',
          pagesAttempted: 0,
          pagesSucceeded: 0,
          pagesFailed: 0,
          predictionsExtracted: 0,
          unparsedCount: 0,
          invalidCount: 0,
          capTruncated: false,
          errorClass: 'ROBOTS_BLOCKED',
          reason: 'Disallowed by robots.txt',
        });
        sectionsCompleted++;
        return;
      }

      if (totalPagesFetched >= maxTotalPages) {
        sectionAudits.push({
          url: sec.url,
          sectionName: sec.label,
          sportHint: sec.explicitSport ?? 'Unknown',
          categoryType: sec.categoryType ?? sec.kind,
          discoveredFrom: sec.discoveredFrom === 'pagination' ? 'sublink' : sec.discoveredFrom,
          status: 'UNSCANNED',
          httpStatus: null,
          rawCollected: 0,
          validForToday: 0,
          staleOrWrongDate: 0,
          errorMessage: 'Max scan page budget reached.',
        });
        adapterSections.push({
          scanRunId,
          sourceId: adapter.id,
          sectionUrl: sec.url,
          sectionLabel: sec.label,
          rawSportLabel: sec.explicitSport ?? null,
          classifiedSport: sec.explicitSport ?? null,
          kind: sec.kind,
          discoveredFrom: sec.discoveredFrom,
          status: 'UNSCANNED',
          pagesAttempted: 0,
          pagesSucceeded: 0,
          pagesFailed: 0,
          predictionsExtracted: 0,
          unparsedCount: 0,
          invalidCount: 0,
          capTruncated: true,
          errorClass: 'BUDGET_CAPPED',
          reason: 'Max total page budget reached',
        });
        sectionsCompleted++;
        return;
      }

      const maxPagesForSec = Math.max(1, budget.maxPagesPerSection || 6);
      const pageQueue: string[] = [sec.url];
      const sectionVisited = new Set<string>();
      let pagesAttempted = 0;
      let pagesSucceeded = 0;
      let pagesFailed = 0;
      let secRawCount = 0;
      let secValidCount = 0;
      let secStaleCount = 0;
      let secUnparsed = 0;
      let secInvalid = 0;
      let capTruncated = false;
      let lastHttpStatus: number | null = null;
      let lastErrorClass: string | null = null;
      let lastErrorMessage: string | null = null;
      let isRestricted = false;
      let consecutiveEmptyPages = 0;

      while (pageQueue.length > 0) {
        if (pagesAttempted >= maxPagesForSec || totalPagesFetched >= maxTotalPages) {
          capTruncated = true;
          break;
        }
        const pageUrl = normalizeUrlForVisit(pageQueue.shift()!);
        if (sectionVisited.has(pageUrl)) continue;
        sectionVisited.add(pageUrl);

        if (
          options.resumeFromRunId &&
          pageUrl !== homepageUrl &&
          completedBeforeResume.has(pageUrl)
        ) {
          continue;
        }
        if (pageUrl !== homepageUrl && visitedUrls.has(pageUrl) && pageUrl !== sec.url) {
          continue;
        }
        visitedUrls.add(pageUrl);
        pagesAttempted++;
        totalPagesFetched++;

        const res = pageUrl === homepageUrl ? homeRes : await cachedFetch(pageUrl, 2, 80);

        lastHttpStatus = res.status || null;
        const pageHash = res.body
          ? crypto.createHash('sha1').update(res.body).digest('hex').slice(0, 16)
          : null;

        if (res.errorClass === 'HTTP_4XX' && (res.status === 401 || res.status === 403)) {
          isRestricted = true;
          lastErrorClass = 'RESTRICTED';
          lastErrorMessage = `HTTP ${res.status} restricted access`;
          adapterPages.push({
            scanRunId,
            sourceId: adapter.id,
            sectionUrl: sec.url,
            pageUrl,
            httpStatus: res.status,
            bytes: res.bytes,
            durationMs: res.durationMs,
            predictionsFound: 0,
            errorClass: 'RESTRICTED',
            errorMessage: lastErrorMessage,
            contentHash: pageHash,
            fetchedAt: now.toISOString(),
          });
          break;
        }

        if (res.errorClass || res.status >= 400 || !res.body) {
          pagesFailed++;
          lastErrorClass = res.errorClass ?? 'HTTP_ERROR';
          lastErrorMessage = res.errorMessage ?? `HTTP ${res.status}`;
          adapterPages.push({
            scanRunId,
            sourceId: adapter.id,
            sectionUrl: sec.url,
            pageUrl,
            httpStatus: res.status || null,
            bytes: res.bytes,
            durationMs: res.durationMs,
            predictionsFound: 0,
            errorClass: lastErrorClass,
            errorMessage: lastErrorMessage,
            contentHash: pageHash,
            fetchedAt: now.toISOString(),
          });
          continue;
        }

        const parsed: AdapterParseResult = adapter.parsePage({
          url: pageUrl,
          html: res.body,
          section: sec,
          window,
          httpStatus: res.status,
        });

        if (pageUrl === homepageUrl && parsed.layoutFingerprint) {
          layoutFingerprint = parsed.layoutFingerprint;
        }

        if (parsed.isRestrictedPage) {
          isRestricted = true;
          lastErrorClass = 'RESTRICTED';
          lastErrorMessage = 'VIP/login paywall restriction detected; access control respected.';
          adapterPages.push({
            scanRunId,
            sourceId: adapter.id,
            sectionUrl: sec.url,
            pageUrl,
            httpStatus: res.status,
            bytes: res.bytes,
            durationMs: res.durationMs,
            predictionsFound: 0,
            errorClass: 'RESTRICTED',
            errorMessage: lastErrorMessage,
            contentHash: pageHash,
            fetchedAt: now.toISOString(),
          });
          break;
        }

        pagesSucceeded++;
        adapterPages.push({
          scanRunId,
          sourceId: adapter.id,
          sectionUrl: sec.url,
          pageUrl,
          httpStatus: res.status,
          bytes: res.bytes,
          durationMs: res.durationMs,
          predictionsFound: parsed.extractions.length,
          errorClass: null,
          errorMessage: null,
          contentHash: pageHash,
          fetchedAt: now.toISOString(),
        });

        // Follow bounded detail pages in parallel for extractions missing odds / time / probability
        if (adapter.capabilities.supportsDetailFollowUp && adapter.parseDetailPage) {
          const detailFollowUps = parsed.extractions
            .filter(
              (ex) =>
                ex.detailUrl &&
                (!ex.oddsText || !ex.timeText || !ex.probabilityText) &&
                isHostAllowedForSource(ex.detailUrl, sourceRecord) &&
                isPathAllowedByRobots(ex.detailUrl, robots)
            )
            .slice(0, 6);

          if (detailFollowUps.length > 0 && totalPagesFetched < maxTotalPages) {
            const room = Math.max(0, maxTotalPages - totalPagesFetched);
            const batchDetails = detailFollowUps.slice(0, room);
            totalPagesFetched += batchDetails.length;
            await Promise.all(
              batchDetails.map(async (ex) => {
                if (!ex.detailUrl) return;
                const dRes = await cachedFetch(ex.detailUrl, 1, 50);
                if (dRes.status >= 200 && dRes.status < 300 && dRes.body) {
                  const patch = adapter.parseDetailPage!({
                    url: ex.detailUrl,
                    html: dRes.body,
                    parentExtraction: ex,
                    window,
                  });
                  Object.assign(ex, {
                    ...patch,
                    oddsText: ex.oddsText ?? patch.oddsText ?? null,
                    timeText: ex.timeText ?? patch.timeText ?? null,
                    probabilityText: ex.probabilityText ?? patch.probabilityText ?? null,
                  });
                }
              })
            );
          }
        }

        secRawCount += parsed.extractions.length;
        secStaleCount += parsed.staleOrWrongDateCount;
        sourceStaleOrInvalid += parsed.staleOrWrongDateCount;

        let allOldArchive = parsed.extractions.length > 0;
        const archiveCutoffDateKey = shiftDateKey(dateKey, -(budget.maxArchiveDays || 7));

        for (const ext of parsed.extractions) {
          adapterVerbatim.push(ext);
          const processed = normalizeAndRecordExtraction({
            extraction: ext,
            adapter,
            scanRunId,
            dateKey,
            window,
            now,
            seenCardKeys,
            teamMap: adapterTeamMap,
            aliasMap: adapterAliasMap,
          });

          if (processed.rawPrediction) {
            adapterRaw.push(processed.rawPrediction);
            if (processed.rawPrediction.isDuplicate) sourceDuplicates++;
            uniqueFixtures.add(
              `${processed.normalized.sport}::${canonicalTeamKey(ext.homeTeamText)}::${canonicalTeamKey(ext.awayTeamText)}`
            );
            uniqueMarkets.add(processed.normalized.marketCanonical.market);
          }

          adapterNormalized.push(processed.normalized);
          if (processed.normalized.normalizationStatus === 'UNPARSED') secUnparsed++;
          if (processed.normalized.normalizationStatus === 'INVALID') secInvalid++;

          if (processed.normalized.timingStatus === 'UPCOMING') {
            secValidCount++;
          } else if (
            processed.normalized.timingStatus === 'STALE' ||
            processed.normalized.timingStatus === 'STARTED'
          ) {
            secStaleCount++;
          }

          if (!ext.dateText || ext.dateText >= archiveCutoffDateKey) {
            allOldArchive = false;
          }
        }

        if (parsed.extractions.length === 0) {
          consecutiveEmptyPages++;
        } else {
          consecutiveEmptyPages = 0;
        }

        if (consecutiveEmptyPages >= 2 || allOldArchive) {
          break;
        }

        if (adapter.capabilities.supportsPagination) {
          const detectedPagination = extractPaginationNextUrls(res.body, pageUrl, adapter.baseUrl);
          const nextUrls = Array.from(new Set([...parsed.nextPageUrls, ...detectedPagination]));
          for (const nu of nextUrls) {
            const normNu = normalizeUrlForVisit(nu);
            if (!sectionVisited.has(normNu) && !pageQueue.includes(normNu)) {
              pageQueue.push(normNu);
            }
          }
        }
      }

      const secStatus: ScanSectionSummaryRecord['status'] = isRestricted
        ? 'INACCESSIBLE_RESTRICTED'
        : pagesSucceeded === 0 && pagesFailed > 0
          ? 'INACCESSIBLE_ERROR'
          : secRawCount > 0
            ? 'SCANNED'
            : 'EMPTY';

      sectionAudits.push({
        url: sec.url,
        sectionName: sec.label,
        rawCollected: secRawCount,
        validForToday: secValidCount,
        staleOrWrongDate: secStaleCount,
        sportHint: sec.explicitSport ?? 'Unknown',
        categoryType: sec.categoryType ?? sec.kind,
        discoveredFrom: sec.discoveredFrom === 'pagination' ? 'sublink' : sec.discoveredFrom,
        status: secStatus,
        httpStatus: lastHttpStatus,
        errorMessage: lastErrorMessage ?? undefined,
      });

      adapterSections.push({
        scanRunId,
        sourceId: adapter.id,
        sectionUrl: sec.url,
        sectionLabel: sec.label,
        rawSportLabel: sec.explicitSport ?? null,
        classifiedSport: sec.explicitSport ?? null,
        kind: sec.kind,
        discoveredFrom: sec.discoveredFrom,
        status: secStatus,
        pagesAttempted,
        pagesSucceeded,
        pagesFailed,
        predictionsExtracted: secRawCount,
        unparsedCount: secUnparsed,
        invalidCount: secInvalid,
        capTruncated,
        errorClass: lastErrorClass,
        reason: lastErrorMessage,
      });

      sectionsCompleted++;
      if (
        options.onProgress &&
        (sectionsCompleted === 1 || sectionsCompleted % 6 === 0 || sectionsCompleted === sectionList.length)
      ) {
        void Promise.resolve(
          options.onProgress({
            sourceId: adapter.id,
            stage: 'SCANNING_SECTION',
            completedSections: sectionsCompleted,
            totalSections: sectionList.length,
          })
        ).catch(() => undefined);
      }
    };

    await runWithConcurrency(
      sectionList,
      budget.maxConcurrencyPerHost,
      (sec) => processSection(sec)
    );

    const prevFp = shouldPersist ? await getSourceFingerprint(adapter.id).catch(() => null) : null;
    if (shouldPersist && layoutFingerprint) {
      await saveSourceFingerprint(adapter.id, layoutFingerprint).catch(() => undefined);
    }

    const layoutChanged = Boolean(prevFp && layoutFingerprint && prevFp !== layoutFingerprint);
    const sectionsDiscovered = sectionAudits.length;
    const sectionsScanned = sectionAudits.filter(
      (s) => s.status === 'SCANNED' || s.status === 'EMPTY'
    ).length;
    const sectionsFailed = sectionAudits.filter((s) => s.status === 'INACCESSIBLE_ERROR').length;
    const sectionsRestricted = sectionAudits.filter(
      (s) => s.status === 'INACCESSIBLE_RESTRICTED' || s.status === 'BLOCKED_ROBOTS'
    ).length;
    const sectionsUnscanned = sectionAudits.filter((s) => s.status === 'UNSCANNED').length;
    const coveragePercent =
      sectionsDiscovered > 0
        ? Number(((sectionsScanned / sectionsDiscovered) * 100).toFixed(1))
        : 0;

    adapterCoverage.push({
      sourceId: adapter.id,
      sourceName: adapter.name,
      baseUrl: adapter.baseUrl,
      reachable: true,
      robotsAllowed: true,
      scanStatus:
        sectionsFailed === 0 && sectionsRestricted === 0 && sectionsUnscanned === 0 && sectionsScanned > 0
          ? 'COMPLETE'
          : sectionsScanned > 0
            ? 'PARTIAL'
            : 'FAILED',
      coveragePercent,
      sectionsDiscovered,
      sectionsAccessed: sectionsScanned + sectionsRestricted,
      sectionsScanned,
      sectionsFailed,
      sectionsRestricted,
      sectionsUnscanned,
      rawPredictionsCollected: adapterRaw.length,
      uniqueFixturesCollected: uniqueFixtures.size,
      marketsCollected: uniqueMarkets.size,
      duplicateEntries: sourceDuplicates,
      staleOrInvalidEntries: sourceStaleOrInvalid,
      layoutFingerprint,
      layoutChanged,
      sections: sectionAudits,
    });

    return {
      adapterCoverage,
      adapterRaw,
      adapterVerbatim,
      adapterNormalized,
      adapterSections,
      adapterPages,
      adapterTeamMap,
      adapterAliasMap,
    };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      adapterCoverage.push({
        sourceId: adapter.id,
        sourceName: adapter.name,
        baseUrl: adapter.baseUrl,
        reachable: false,
        robotsAllowed: true,
        scanStatus: 'FAILED',
        coveragePercent: 0,
        sectionsDiscovered: 0,
        sectionsAccessed: 0,
        sectionsScanned: 0,
        sectionsFailed: 1,
        sectionsRestricted: 0,
        sectionsUnscanned: 0,
        rawPredictionsCollected: 0,
        uniqueFixturesCollected: 0,
        marketsCollected: 0,
        duplicateEntries: 0,
        staleOrInvalidEntries: 0,
        layoutFingerprint: '',
        layoutChanged: false,
        errorMessage,
        sections: [],
      });
      return {
        adapterCoverage,
        adapterRaw,
        adapterVerbatim,
        adapterNormalized,
        adapterSections,
        adapterPages,
        adapterTeamMap,
        adapterAliasMap,
      };
    }
  };

  const adapterOutputs = await Promise.all(activeAdapters.map(scanSingleAdapter));
  const mergedTeamMap = new Map<string, PendingTeamRecord>();
  const mergedAliasMap = new Map<string, PendingAliasRecord>();

  for (const out of adapterOutputs) {
    allCoverage.push(...out.adapterCoverage);
    allRawPredictions.push(...out.adapterRaw);
    allVerbatim.push(...out.adapterVerbatim);
    allNormalized.push(...out.adapterNormalized);
    allSections.push(...out.adapterSections);
    allPages.push(...out.adapterPages);
    for (const [k, v] of out.adapterTeamMap) mergedTeamMap.set(k, v);
    for (const [k, v] of out.adapterAliasMap) mergedAliasMap.set(k, v);
  }

  // Cross-card conflict detection (e.g. same event with conflicting kickoff or reversed home/away)
  detectNormalizedConflicts(allNormalized);

  if (shouldPersist) {
    await persistStage3Batch({
      scanRunId,
      allSections,
      allPages,
      allVerbatim,
      allNormalized,
      teams: Array.from(mergedTeamMap.values()),
      aliases: Array.from(mergedAliasMap.values()),
      nowIso: now.toISOString(),
    });
  }

  return {
    scanRunId,
    dateKey,
    window,
    coverageReports: allCoverage,
    rawPredictions: allRawPredictions,
    verbatimExtractions: allVerbatim,
    normalizedRecords: allNormalized,
    sectionRecords: allSections,
    pageRecords: allPages,
  };
}

function registerPendingTeam(
  sport: string,
  rawName: string,
  competitionHint: string | undefined,
  teamMap: Map<string, PendingTeamRecord>,
  aliasMap: Map<string, PendingAliasRecord>
): string {
  const canonicalName = canonicalTeamKey(rawName) || rawName.toLowerCase().trim();
  const teamId = deterministicTeamId(sport, rawName);
  const aliasNorm = normalizeTeamName(rawName) || canonicalName;

  const teamKey = `${sport}::${canonicalName}`;
  if (!teamMap.has(teamKey)) {
    teamMap.set(teamKey, {
      id: teamId,
      canonicalName,
      sport,
      qualifiersJson: JSON.stringify(extractTeamQualifiers(rawName).qualifiers),
    });
  }

  const aliasId = `al_${crypto
    .createHash('sha1')
    .update(`${teamId}::${aliasNorm}::${sport}`)
    .digest('hex')
    .slice(0, 14)}`;
  const aliasKey = `${aliasNorm}::${sport}::${teamId}`;
  if (!aliasMap.has(aliasKey)) {
    aliasMap.set(aliasKey, {
      id: aliasId,
      teamId,
      aliasNormalized: aliasNorm,
      sport,
      competitionHint: competitionHint ?? null,
    });
  }

  return teamId;
}

function normalizeAndRecordExtraction(params: {
  extraction: VerbatimRawExtraction;
  adapter: SourceAdapter;
  scanRunId: string;
  dateKey: string;
  window: ScanWindowBounds;
  now: Date;
  seenCardKeys: Set<string>;
  teamMap: Map<string, PendingTeamRecord>;
  aliasMap: Map<string, PendingAliasRecord>;
}): { rawPrediction: RawPrediction | null; normalized: NormalizedStage3Record } {
  const { extraction: ex, adapter, scanRunId, dateKey, window, now, seenCardKeys, teamMap, aliasMap } =
    params;

  const isScoreContext = /\bscoreline|final score|result\b/i.test(ex.marketText || '');
  const timing = normalizeKickoffAndTiming({
    dateText: ex.dateText,
    timeText: ex.timeText,
    isoDateTimeText: ex.isoDateTimeText,
    sourceTimezone: adapter.sourceTimezone,
    window,
    now,
    isScoreContext,
  });

  const marketStructured = normalizeMarketStructured(
    ex.selectionText || ex.predictionText,
    ex.sectionLabel,
    ex.homeTeamText,
    ex.awayTeamText,
    ex.marketText
  );

  const sportClass = classifySport({
    adapterSectionSport: ex.adapterSectionSport,
    breadcrumbs: ex.breadcrumbs,
    sportHint: ex.rawSportLabel,
    sectionName: ex.sectionLabel,
    league: ex.competitionText,
    homeTeam: ex.homeTeamText,
    awayTeam: ex.awayTeamText,
    fixture: `${ex.homeTeamText} vs ${ex.awayTeamText}`,
    rawMarket: marketStructured.market,
    rawSelection: marketStructured.normalizedSelection,
  });

  const verificationStatuses: string[] = [];
  const evidence: string[] = [...sportClass.evidence];

  const oddsNum = ex.oddsText ? Number.parseFloat(ex.oddsText) : null;
  const oddsValue = oddsNum && Number.isFinite(oddsNum) && oddsNum > 1 ? oddsNum : null;
  if (oddsValue === null) verificationStatuses.push('MISSING_ODDS');

  const probNum = ex.probabilityText ? Number.parseFloat(ex.probabilityText.replace('%', '')) : null;
  const publishedProbability =
    probNum !== null && Number.isFinite(probNum)
      ? probNum > 1
        ? Number((probNum / 100).toFixed(4))
        : Number(probNum.toFixed(4))
      : null;

  if (timing.kickoffTzUnverified || timing.timingStatus === 'UNKNOWN') {
    verificationStatuses.push('UNKNOWN_KICKOFF');
  } else if (timing.timingStatus === 'STALE') {
    verificationStatuses.push('STALE');
  } else if (timing.timingStatus === 'STARTED') {
    verificationStatuses.push('STARTED');
  }
  if (timing.inWindow === false) verificationStatuses.push('OUTSIDE_WINDOW');

  if (ex.statusTextOnSource && /\b(postponed|pst)\b/i.test(ex.statusTextOnSource)) {
    verificationStatuses.push('POSTPONED');
  } else if (ex.statusTextOnSource && /\b(cancelled|canceled|canc)\b/i.test(ex.statusTextOnSource)) {
    verificationStatuses.push('CANCELLED');
  } else if (ex.statusTextOnSource && /\b(abandoned|abd|suspended)\b/i.test(ex.statusTextOnSource)) {
    verificationStatuses.push('ABANDONED');
  } else if (ex.statusTextOnSource && /\b(won|lost|ft|finished)\b/i.test(ex.statusTextOnSource)) {
    verificationStatuses.push('STALE_ALREADY_SETTLED');
  }

  let homeTeamId: string | null = null;
  let awayTeamId: string | null = null;
  if (ex.homeTeamText && ex.awayTeamText) {
    homeTeamId = registerPendingTeam(sportClass.sport, ex.homeTeamText, ex.competitionText, teamMap, aliasMap);
    awayTeamId = registerPendingTeam(sportClass.sport, ex.awayTeamText, ex.competitionText, teamMap, aliasMap);
  } else {
    verificationStatuses.push('MISSING_TEAMS');
  }

  const effectiveDateKey = timing.lagosDateKey ?? ex.dateText ?? dateKey;
  const eventKey =
    homeTeamId && awayTeamId
      ? buildCanonicalEventKey({
          sport: sportClass.sport,
          competitionNormalized: ex.competitionText || 'General Competition',
          kickoffUtc: timing.kickoffUtc,
          dateKey: effectiveDateKey,
          homeTeamId,
          awayTeamId,
        })
      : null;

  let normalizationStatus: NormalizedStage3Record['normalizationStatus'] = 'OK';
  if (!ex.homeTeamText || !ex.awayTeamText) {
    normalizationStatus = 'INVALID';
  } else if (sportClass.status === 'AMBIGUOUS') {
    normalizationStatus = 'AMBIGUOUS';
  } else if (marketStructured.status === 'UNPARSED') {
    normalizationStatus = 'UNPARSED';
    verificationStatuses.push('UNPARSED_MARKET');
  } else if (sportClass.status === 'UNKNOWN') {
    normalizationStatus = 'AMBIGUOUS';
    verificationStatuses.push('UNKNOWN_SPORT');
  }

  const homeKey = canonicalTeamKey(ex.homeTeamText || '');
  const awayKey = canonicalTeamKey(ex.awayTeamText || '');
  const dedupeSig = `${homeKey}::${awayKey}::${canonicalSelectionKey(
    marketStructured.market,
    marketStructured.normalizedSelection,
    ex.homeTeamText,
    ex.awayTeamText
  )}`;
  const isDup = seenCardKeys.has(dedupeSig);
  if (isDup) {
    verificationStatuses.push('DUPLICATE_WITHIN_SOURCE');
  } else {
    seenCardKeys.add(dedupeSig);
  }

  const normId = `norm_${crypto.createHash('sha1').update(`${scanRunId}::${ex.rawId}`).digest('hex').slice(0, 16)}`;

  const normalized: NormalizedStage3Record = {
    id: normId,
    rawSourceId: ex.rawId,
    scanRunId,
    sourceId: adapter.id,
    dateKey: effectiveDateKey,
    eventKey,
    sport: sportClass.sport,
    sportStatus: sportClass.status,
    sportConfidence: sportClass.confidence,
    sportEvidence: sportClass.evidence,
    competitionNormalized: ex.competitionText || 'General Competition',
    homeTeamId,
    awayTeamId,
    homeTeamName: ex.homeTeamText,
    awayTeamName: ex.awayTeamText,
    kickoffUtc: timing.kickoffUtc,
    kickoffLagos: timing.kickoffLagosIso,
    kickoffTzUnverified: timing.kickoffTzUnverified,
    timingStatus: timing.timingStatus,
    marketCanonical: marketStructured,
    oddsValue,
    publishedProbability,
    normalizationStatus,
    verificationStatuses,
    notes: marketStructured.reason ?? timing.reason ?? '',
    evidence,
  };

  const isWithinWindowOrDate =
    timing.inWindow === true ||
    (timing.inWindow === null &&
      (!ex.dateText || !isValidIsoDateKey(ex.dateText) || ex.dateText === dateKey));

  let rawPrediction: RawPrediction | null = null;
  if (ex.homeTeamText && ex.awayTeamText && (ex.selectionText || ex.predictionText) && isWithinWindowOrDate) {
    rawPrediction = {
      id: ex.rawId,
      dateKey,
      sourceId: adapter.id,
      sourceName: adapter.name,
      sectionUrl: ex.pageUrl,
      sectionName: ex.sectionLabel,
      sport: sportClass.sport,
      competition: ex.competitionText || 'General Competition',
      fixture: `${ex.homeTeamText} vs ${ex.awayTeamText}`,
      homeTeam: ex.homeTeamText,
      awayTeam: ex.awayTeamText,
      startTime: timing.lagosTime24h ?? 'TBA',
      market: marketStructured.market,
      selection: marketStructured.normalizedSelection || ex.selectionText || ex.predictionText,
      odds: oddsValue,
      sourceConfidence: ex.sourceConfidence,
      sourceWinProb: publishedProbability,
      extraContext: {
        homeForm: ex.homeForm,
        awayForm: ex.awayForm,
        detailUrl: ex.detailUrl ?? undefined,
        probabilities1X2: ex.probabilities1X2,
        statusTextOnSource: ex.statusTextOnSource ?? undefined,
        sportClassification: {
          status:
            sportClass.status === 'UNKNOWN' || sportClass.status === 'AMBIGUOUS'
              ? 'UNKNOWN'
              : 'IDENTIFIED',
          confidence: sportClass.confidence,
          reason: sportClass.evidence.join('; '),
          signals: sportClass.evidence,
          rawSourceSport: ex.rawSportLabel ?? undefined,
          rawSectionName: ex.sectionLabel,
          rawLeague: ex.competitionText || undefined,
        },
      },
      collectedAt: now.toISOString(),
      isDuplicate: isDup,
      duplicateOfId: null,
    };
  }

  return { rawPrediction, normalized };
}

/**
 * Flags CONFLICTs across normalized records (same teams reversed home/away,
 * or same matchup with >3h kickoff discrepancy).
 * Indexed by canonical team token so it runs in near-linear time instead of O(N^2).
 */
export function detectNormalizedConflicts(records: NormalizedStage3Record[]): void {
  const tokenIndex = new Map<string, number[]>();

  const getTeamTokens = (name: string) =>
    canonicalTeamName(name)
      .split(' ')
      .filter((t) => t.length >= 2);

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (!r.homeTeamName || !r.awayTeamName) continue;
    const sportLow = r.sport.toLowerCase();
    const tokens = new Set([...getTeamTokens(r.homeTeamName), ...getTeamTokens(r.awayTeamName)]);
    for (const tok of tokens) {
      const k = `${sportLow}::${tok}`;
      const arr = tokenIndex.get(k);
      if (arr) arr.push(i);
      else tokenIndex.set(k, [i]);

      if (sportLow !== 'unknown') {
        const uk = `unknown::${tok}`;
        const uArr = tokenIndex.get(uk);
        if (uArr) uArr.push(i);
        else tokenIndex.set(uk, [i]);
      }
    }
  }

  const comparedPairs = new Set<string>();
  for (let i = 0; i < records.length; i++) {
    const a = records[i];
    if (!a.homeTeamName || !a.awayTeamName) continue;
    const sportLow = a.sport.toLowerCase();
    const tokens = new Set([...getTeamTokens(a.homeTeamName), ...getTeamTokens(a.awayTeamName)]);
    const candidateIndices = new Set<number>();

    for (const tok of tokens) {
      for (const j of tokenIndex.get(`${sportLow}::${tok}`) ?? []) {
        if (j > i) candidateIndices.add(j);
      }
      if (sportLow === 'unknown') {
        for (const j of tokenIndex.get(`unknown::${tok}`) ?? []) {
          if (j > i) candidateIndices.add(j);
        }
      }
    }

    for (const j of candidateIndices) {
      const pairKey = `${i}:${j}`;
      if (comparedPairs.has(pairKey)) continue;
      comparedPairs.add(pairKey);

      const b = records[j];
      if (!b.homeTeamName || !b.awayTeamName) continue;

      const cmp = matchMatchupsWithContext({
        sportA: a.sport,
        competitionA: a.competitionNormalized,
        homeA: a.homeTeamName,
        awayA: a.awayTeamName,
        sportB: b.sport,
        competitionB: b.competitionNormalized,
        homeB: b.homeTeamName,
        awayB: b.awayTeamName,
      });

      if (cmp.status === 'REVERSED') {
        if (!a.verificationStatuses.includes('CONFLICT_REVERSED_HOME_AWAY')) {
          a.verificationStatuses.push('CONFLICT_REVERSED_HOME_AWAY');
        }
        if (!b.verificationStatuses.includes('CONFLICT_REVERSED_HOME_AWAY')) {
          b.verificationStatuses.push('CONFLICT_REVERSED_HOME_AWAY');
        }
      } else if (cmp.status === 'MATCH' && a.kickoffUtc && b.kickoffUtc) {
        const diffMs = Math.abs(Date.parse(a.kickoffUtc) - Date.parse(b.kickoffUtc));
        if (diffMs > 3 * 3600 * 1000) {
          if (!a.verificationStatuses.includes('CONFLICT_KICKOFF_MISMATCH')) {
            a.verificationStatuses.push('CONFLICT_KICKOFF_MISMATCH');
          }
          if (!b.verificationStatuses.includes('CONFLICT_KICKOFF_MISMATCH')) {
            b.verificationStatuses.push('CONFLICT_KICKOFF_MISMATCH');
          }
        }
      }
    }
  }
}

async function execMultiRowInsert(
  prefixSql: string,
  rows: unknown[][],
  suffixSql: string,
  chunkSize: number = 200
): Promise<void> {
  if (rows.length === 0) return;
  const colsPerRow = rows[0].length;
  const maxRowsByPgLimit = Math.max(1, Math.floor(60_000 / Math.max(1, colsPerRow)));
  const effectiveChunk = Math.min(chunkSize, maxRowsByPgLimit);
  const singleRowPlaceholder = `(${new Array(colsPerRow).fill('?').join(', ')})`;

  for (let i = 0; i < rows.length; i += effectiveChunk) {
    const slice = rows.slice(i, i + effectiveChunk);
    const valuesSql = slice.map(() => singleRowPlaceholder).join(', ');
    const flatParams: unknown[] = [];
    for (const r of slice) {
      flatParams.push(...r);
    }
    await db.prepare(`${prefixSql} VALUES ${valuesSql} ${suffixSql}`).run(...flatParams);
  }
}

async function persistStage3Batch(params: {
  scanRunId: string;
  allSections: ScanSectionSummaryRecord[];
  allPages: ScanPageAuditRecord[];
  allVerbatim: VerbatimRawExtraction[];
  allNormalized: NormalizedStage3Record[];
  teams: PendingTeamRecord[];
  aliases: PendingAliasRecord[];
  nowIso: string;
}): Promise<void> {
  if (!isPostgresConfigured()) return;

  await db.transaction(async () => {
    // 1. Teams & Aliases (batch upserted once per scan)
    await execMultiRowInsert(
      `INSERT INTO teams (id, canonical_name, sport, country, qualifiers_json, created_at)`,
      params.teams.map((t) => [t.id, t.canonicalName, t.sport, null, t.qualifiersJson, params.nowIso]),
      `ON CONFLICT (canonical_name, sport) DO NOTHING`
    );

    await execMultiRowInsert(
      `INSERT INTO team_aliases (id, team_id, alias_normalized, sport, competition_hint, country_hint, created_at)`,
      params.aliases.map((a) => [a.id, a.teamId, a.aliasNormalized, a.sport, a.competitionHint, null, params.nowIso]),
      `ON CONFLICT (alias_normalized, sport, team_id) DO NOTHING`
    );

    // 2. Scan pages (deduplicated by (scanRunId, sourceId, pageUrl))
    const uniquePageMap = new Map<string, ScanPageAuditRecord>();
    for (const p of params.allPages) {
      uniquePageMap.set(`${p.scanRunId}::${p.sourceId}::${p.pageUrl}`, p);
    }
    const pageRows = Array.from(uniquePageMap.values()).map((page) => {
      const pageId = `pg_${crypto.createHash('sha1').update(`${page.scanRunId}::${page.sourceId}::${page.pageUrl}`).digest('hex').slice(0, 16)}`;
      return [
        pageId,
        page.scanRunId,
        page.sourceId,
        page.sectionUrl,
        page.pageUrl,
        page.httpStatus,
        page.bytes,
        page.durationMs,
        page.predictionsFound,
        page.errorClass,
        page.errorMessage,
        page.contentHash,
        page.fetchedAt,
      ];
    });
    await execMultiRowInsert(
      `INSERT INTO scan_pages (
        id, scan_run_id, source_id, section_url, page_url, http_status,
        bytes, duration_ms, predictions_found, error_class, error_message, content_hash, fetched_at
      )`,
      pageRows,
      `ON CONFLICT (scan_run_id, source_id, page_url) DO UPDATE SET
        http_status = excluded.http_status,
        bytes = excluded.bytes,
        duration_ms = excluded.duration_ms,
        predictions_found = excluded.predictions_found,
        error_class = excluded.error_class,
        error_message = excluded.error_message,
        content_hash = excluded.content_hash,
        fetched_at = excluded.fetched_at`
    );

    // 3. Scan sections (deduplicated by (scanRunId, sourceId, sectionUrl))
    const uniqueSectionMap = new Map<string, ScanSectionSummaryRecord>();
    for (const s of params.allSections) {
      uniqueSectionMap.set(`${s.scanRunId}::${s.sourceId}::${s.sectionUrl}`, s);
    }
    const sectionRows = Array.from(uniqueSectionMap.values()).map((s) => {
      const secId = `sec_${crypto.createHash('sha1').update(`${s.scanRunId}::${s.sourceId}::${s.sectionUrl}`).digest('hex').slice(0, 16)}`;
      return [
        secId,
        s.scanRunId,
        s.sourceId,
        s.sectionUrl,
        s.sectionLabel,
        s.rawSportLabel,
        s.classifiedSport,
        s.kind,
        s.discoveredFrom,
        s.status,
        s.pagesAttempted,
        s.pagesSucceeded,
        s.pagesFailed,
        s.predictionsExtracted,
        s.unparsedCount,
        s.invalidCount,
        s.capTruncated ? 1 : 0,
        s.errorClass,
        s.reason,
        params.nowIso,
      ];
    });
    await execMultiRowInsert(
      `INSERT INTO scan_sections (
        id, scan_run_id, source_id, section_url, section_label, raw_sport_label,
        classified_sport, kind, discovered_from, status, pages_attempted, pages_succeeded,
        pages_failed, predictions_extracted, unparsed_count, invalid_count, cap_truncated,
        error_class, reason, updated_at
      )`,
      sectionRows,
      `ON CONFLICT (scan_run_id, source_id, section_url) DO UPDATE SET
        status = excluded.status,
        pages_attempted = excluded.pages_attempted,
        pages_succeeded = excluded.pages_succeeded,
        pages_failed = excluded.pages_failed,
        predictions_extracted = excluded.predictions_extracted,
        unparsed_count = excluded.unparsed_count,
        invalid_count = excluded.invalid_count,
        cap_truncated = excluded.cap_truncated,
        error_class = excluded.error_class,
        reason = excluded.reason,
        updated_at = excluded.updated_at`
    );

    // 4. Raw verbatim source predictions
    const normByRawId = new Map(params.allNormalized.map((n) => [n.rawSourceId, n]));
    const rawRows = params.allVerbatim.map((ex) => {
      const norm = normByRawId.get(ex.rawId);
      const sourceId = norm?.sourceId ?? 'everydaywinningtips';
      const contentHash = crypto
        .createHash('sha1')
        .update(JSON.stringify([ex.pageUrl, ex.homeTeamText, ex.awayTeamText, ex.marketText, ex.selectionText, ex.dateText, ex.timeText]))
        .digest('hex')
        .slice(0, 16);
      return [
        ex.rawId,
        params.scanRunId,
        sourceId,
        ex.pageUrl,
        ex.sectionLabel,
        ex.rawSportLabel,
        ex.competitionText,
        ex.dateText,
        ex.timeText,
        ex.marketText,
        ex.selectionText,
        ex.oddsText,
        ex.probabilityText,
        ex.predictionText,
        params.nowIso,
        'v3',
        contentHash,
        JSON.stringify(ex.extraPayload ?? {}),
      ];
    });
    await execMultiRowInsert(
      `INSERT INTO raw_source_predictions (
        id, scan_run_id, source_id, page_url, section_label, raw_sport_label,
        competition_text, date_text, time_text, market_text, selection_text,
        odds_text, probability_text, prediction_text, extraction_timestamp,
        extractor_version, content_hash, raw_payload_json
      )`,
      rawRows,
      `ON CONFLICT (id) DO NOTHING`
    );

    // 5. Normalized Stage 3 records
    const normRows = params.allNormalized.map((n) => [
      n.id,
      n.rawSourceId,
      n.scanRunId,
      n.sourceId,
      n.dateKey,
      n.eventKey,
      n.sport,
      n.sportStatus,
      n.sportConfidence,
      JSON.stringify(n.sportEvidence),
      n.competitionNormalized,
      n.homeTeamId,
      n.awayTeamId,
      n.homeTeamName,
      n.awayTeamName,
      n.kickoffUtc,
      n.kickoffLagos,
      n.kickoffTzUnverified ? 1 : 0,
      n.timingStatus,
      JSON.stringify(n.marketCanonical),
      n.oddsValue,
      n.publishedProbability,
      n.normalizationStatus,
      JSON.stringify(n.verificationStatuses),
      n.notes,
      JSON.stringify(n.evidence),
      params.nowIso,
    ]);
    await execMultiRowInsert(
      `INSERT INTO normalized_predictions (
        id, raw_source_id, scan_run_id, source_id, date_key, event_key,
        sport, sport_status, sport_confidence, sport_evidence_json, competition_normalized,
        home_team_id, away_team_id, home_team_name, away_team_name,
        kickoff_utc, kickoff_lagos, kickoff_tz_unverified, timing_status,
        market_canonical_json, odds_value, published_probability,
        normalization_status, verification_statuses_json, notes, evidence_json, created_at
      )`,
      normRows,
      `ON CONFLICT (raw_source_id) DO NOTHING`
    );

    // 6. Verification events
    const verifRows: unknown[][] = [];
    for (const n of params.allNormalized) {
      for (const code of n.verificationStatuses) {
        const evId = `vev_${crypto.createHash('sha1').update(`${n.id}::${code}`).digest('hex').slice(0, 16)}`;
        verifRows.push([
          evId,
          n.id,
          n.eventKey,
          code,
          code.startsWith('CONFLICT') || code === 'STALE' ? 'WARN' : 'INFO',
          n.notes || code,
          JSON.stringify({ sourceId: n.sourceId, sport: n.sport }),
          params.nowIso,
        ]);
      }
    }
    await execMultiRowInsert(
      `INSERT INTO verification_events (
        id, normalized_prediction_id, event_key, status_code, severity, reason, details_json, created_at
      )`,
      verifRows,
      `ON CONFLICT (id) DO NOTHING`
    );

    const anyFailed = params.allSections.some(
      (s) => s.status === 'INACCESSIBLE_ERROR' || s.status === 'INACCESSIBLE_RESTRICTED' || s.status === 'UNSCANNED'
    );
    const anyScanned = params.allSections.some((s) => s.status === 'SCANNED' || s.status === 'EMPTY');
    const finalStatus = anyScanned ? (anyFailed ? 'PARTIAL' : 'COMPLETE') : 'FAILED';

    await db
      .prepare(`UPDATE scan_runs SET status = ?, finished_at = ? WHERE id = ?`)
      .run(finalStatus, params.nowIso, params.scanRunId);
  });
}
