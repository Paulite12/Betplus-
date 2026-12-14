import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import type { SectionAudit, SourceCoverageReport, SourceId } from '../../src/types/prediction';

const USER_AGENT =
  'AegisQuantSportsBot/1.0 (+https://ais-dev.local; responsible-sports-research)';

export interface RobotsRules {
  allow: string[];
  disallow: string[];
  sitemaps: string[];
}

export function buildRobotsBlockedCoverage(
  sourceId: SourceId,
  sourceName: string,
  baseUrl: string,
  homepageUrl: string = `${baseUrl}/`
): SourceCoverageReport {
  return {
    sourceId,
    sourceName,
    baseUrl,
    reachable: true,
    robotsAllowed: false,
    scanStatus: 'FAILED',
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
    errorMessage: 'Homepage disallowed by robots.txt; no pages were fetched.',
    sections: [{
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
    }],
  };
}

export type DiscoveredPredictionSection = {
  url: string;
  label: string;
  from: 'nav' | 'homepage' | 'sitemap' | 'sublink';
};

type SectionPageResult<T extends DiscoveredPredictionSection> = {
  sec: T;
  pageRes: Awaited<ReturnType<typeof fetchWithRetry>> | null;
  blockedRobots: boolean;
};

export function isNonContentAssetPath(pathname: string): boolean {
  const p = pathname.toLowerCase();
  if (/\.(?:jpg|jpeg|png|webp|gif|svg|pdf|xml|css|js|ico|woff2?|mp4|mp3)$/i.test(p)) {
    return true;
  }
  return p.includes('/wp-content/') || p.includes('/wp-includes/') || /\/feed\/?$/i.test(p);
}

export function humanizeSectionLabel(rawText: string, pathname: string): string {
  const cleanedText = rawText.replace(/\s+/g, ' ').trim();
  if (cleanedText) return cleanedText.slice(0, 80);
  const slug = pathname
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .pop();
  if (!slug) return 'Homepage Tips';
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
    .slice(0, 80);
}

/**
 * Crawl links discovered on prediction sections, not just the homepage.
 * The crawl is deliberately bounded and obeys robots.txt for every request.
 */
export async function crawlLinkedPredictionSections<T extends DiscoveredPredictionSection>(
  initialResults: SectionPageResult<T>[],
  options: {
    baseUrl: string;
    robots: RobotsRules;
    isPredictionLink: (url: string) => boolean;
    maxDepth?: number;
    maxSections?: number;
    fetchPage?: typeof fetchWithRetry;
    onProgress?: (info: { completedSections: number; totalDiscovered: number; currentUrl?: string }) => Promise<void> | void;
  }
): Promise<{ pageResults: SectionPageResult<T>[]; limitReached: boolean; unscannedSections: T[] }> {
  const maxDepth = Math.max(0, Math.min(3, options.maxDepth ?? 2));
  const maxSections = Math.max(1, Math.min(150, options.maxSections ?? 100));
  const pageResults = [...initialResults];
  const fetchPage = options.fetchPage ?? fetchWithRetry;
  const knownUrls = new Set(initialResults.map((item) => item.sec.url));
  const unscannedSections: T[] = [];
  const unscannedUrlSet = new Set<string>();
  const addUnscanned = (sec: T) => {
    if (!unscannedUrlSet.has(sec.url)) {
      unscannedUrlSet.add(sec.url);
      unscannedSections.push(sec);
    }
  };
  let frontier = [...initialResults];
  let limitReached = false;

  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
    const discovered: T[] = [];
    for (const item of frontier) {
      if (!item.pageRes || 'error' in item.pageRes || item.pageRes.status >= 400) continue;
      const $ = cheerio.load(item.pageRes.html);
      $('a[href]').each((_, el) => {
        const href = $(el).attr('href');
        if (!href) return;
        let url: URL;
        try {
          url = new URL(href, options.baseUrl);
        } catch {
          return;
        }
        url.hash = '';
        if (url.origin !== new URL(options.baseUrl).origin) return;
        const absoluteUrl = url.toString();
        if (knownUrls.has(absoluteUrl) || isNonContentAssetPath(url.pathname) || !options.isPredictionLink(absoluteUrl)) return;
        knownUrls.add(absoluteUrl);
        const label = humanizeSectionLabel($(el).text(), url.pathname);
        const inNavigation = $(el).closest('nav, header, .fp-sport-menu, .fp-segment-nav-scroll').length > 0;
        discovered.push({
          url: absoluteUrl,
          label,
          from: inNavigation ? 'nav' : 'sublink',
        } as T);
      });
    }

    if (discovered.length === 0) break;
    const remaining = maxSections - pageResults.length;
    if (remaining <= 0) {
      limitReached = true;
      discovered.forEach(addUnscanned);
      break;
    }
    if (discovered.length > remaining) {
      limitReached = true;
      discovered.slice(remaining).forEach(addUnscanned);
    }
    const nextSections = discovered.slice(0, remaining);
    const nextResults: SectionPageResult<T>[] = [];

    for (let i = 0; i < nextSections.length; i += 2) {
      const batch = nextSections.slice(i, i + 2);
      const fetched = await Promise.all(
        batch.map(async (sec) => {
          if (!isPathAllowedByRobots(sec.url, options.robots)) {
            return { sec, pageRes: null, blockedRobots: true };
          }
          const pageRes = await fetchPage(sec.url, { timeoutMs: 9000, retries: 1 });
          return { sec, pageRes, blockedRobots: false };
        })
      );
      nextResults.push(...fetched);
      if (options.onProgress) {
        await options.onProgress({
          completedSections: pageResults.length + nextResults.length,
          totalDiscovered: pageResults.length + nextResults.length + unscannedSections.length,
          currentUrl: batch[batch.length - 1]?.url,
        });
      }
      await politeDelay(60);
    }

    pageResults.push(...nextResults);
    frontier = nextResults;
    if (limitReached) break;
  }

  // If the final fetched depth still links to unseen prediction pages, record them explicitly as UNSCANNED.
  if (maxDepth > 0 && frontier.length > 0) {
    for (const item of frontier) {
      if (!item.pageRes || 'error' in item.pageRes || item.pageRes.status >= 400) continue;
      const $ = cheerio.load(item.pageRes.html);
      $('a[href]').each((_, el) => {
        const href = $(el).attr('href');
        if (!href) return;
        try {
          const url = new URL(href, options.baseUrl);
          url.hash = '';
          const absoluteUrl = url.toString();
          if (
            url.origin === new URL(options.baseUrl).origin &&
            !knownUrls.has(absoluteUrl) &&
            !isNonContentAssetPath(url.pathname) &&
            options.isPredictionLink(absoluteUrl)
          ) {
            knownUrls.add(absoluteUrl);
            limitReached = true;
            const label = humanizeSectionLabel($(el).text(), url.pathname);
            const inNavigation = $(el).closest('nav, header, .fp-sport-menu, .fp-segment-nav-scroll').length > 0;
            addUnscanned({
              url: absoluteUrl,
              label,
              from: inNavigation ? 'nav' : 'sublink',
            } as T);
          }
        } catch {
          // Ignore malformed links.
        }
      });
    }
  }

  return { pageResults, limitReached, unscannedSections };
}

export function buildUnscannedSectionAudits<T extends DiscoveredPredictionSection>(
  unscanned: T[],
  inferMeta: (url: string, label: string) => { sportHint: string; categoryType: string },
  reason: string = 'Left unscanned because bounded crawl reached depth or section limit.'
): SectionAudit[] {
  return unscanned.map((sec) => {
    const { sportHint, categoryType } = inferMeta(sec.url, sec.label);
    return {
      url: sec.url,
      sectionName: sec.label,
      sportHint,
      categoryType,
      discoveredFrom: sec.from,
      status: 'UNSCANNED',
      httpStatus: null,
      rawCollected: 0,
      validForToday: 0,
      staleOrWrongDate: 0,
      errorMessage: reason,
    };
  });
}

const MONTH_INDEX: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

export function parseFlexibleDateKey(raw: string | undefined | null, fallbackDateKey: string): string {
  const text = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return fallbackDateKey;
  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const refYear = fallbackDateKey.slice(0, 4);
  const dmyYear = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/);
  if (dmyYear) {
    return `${dmyYear[3]}-${dmyYear[2].padStart(2, '0')}-${dmyYear[1].padStart(2, '0')}`;
  }
  const dmyShort = text.match(/\b(\d{1,2})[/-](\d{1,2})\b/);
  if (dmyShort) {
    return `${refYear}-${dmyShort[2].padStart(2, '0')}-${dmyShort[1].padStart(2, '0')}`;
  }
  const monDay = text.match(/\b([a-z]{3})\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?\b/i);
  if (monDay && MONTH_INDEX[monDay[1].toLowerCase()]) {
    return `${monDay[3] ?? refYear}-${MONTH_INDEX[monDay[1].toLowerCase()]}-${monDay[2].padStart(2, '0')}`;
  }
  const dayMon = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})(?:,?\s*(\d{4}))?\b/i);
  if (dayMon && MONTH_INDEX[dayMon[2].toLowerCase()]) {
    return `${dayMon[3] ?? refYear}-${MONTH_INDEX[dayMon[2].toLowerCase()]}-${dayMon[1].padStart(2, '0')}`;
  }
  return fallbackDateKey;
}

export async function fetchWithRetry(
  url: string,
  options: { timeoutMs?: number; retries?: number } = {}
): Promise<{ status: number; html: string; finalUrl: string } | { status: number | null; error: string }> {
  const timeoutMs = options.timeoutMs ?? 15000;
  const retries = options.retries ?? 2;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        redirect: 'follow',
        signal: controller.signal,
      });
      clearTimeout(timer);
      const html = await res.text();
      return { status: res.status, html, finalUrl: res.url };
    } catch (err) {
      clearTimeout(timer);
      if (attempt === retries) {
        return {
          status: null,
          error: err instanceof Error ? err.message : 'Network error',
        };
      }
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  return { status: null, error: 'Fetch failed' };
}

export function parseRobotsTxt(content: string): RobotsRules {
  const groups: Array<{ agents: string[]; allow: string[]; disallow: string[] }> = [];
  const sitemaps: string[] = [];
  let agents: string[] = [];
  let allow: string[] = [];
  let disallow: string[] = [];
  let groupHasRules = false;

  const finishGroup = () => {
    if (agents.length > 0) groups.push({ agents, allow, disallow });
    agents = [];
    allow = [];
    disallow = [];
    groupHasRules = false;
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;

    if (/^user-agent:/i.test(line)) {
      if (groupHasRules) finishGroup();
      const agent = line.replace(/^user-agent:/i, '').trim().toLowerCase();
      if (agent) agents.push(agent);
      continue;
    }

    if (/^sitemap:/i.test(line)) {
      const sitemap = line.replace(/^sitemap:/i, '').trim();
      if (sitemap) sitemaps.push(sitemap);
      continue;
    }

    if (/^allow:/i.test(line)) {
      const rule = line.replace(/^allow:/i, '').trim();
      if (rule && agents.length > 0) {
        allow.push(rule);
        groupHasRules = true;
      }
      continue;
    }

    if (/^disallow:/i.test(line)) {
      const rule = line.replace(/^disallow:/i, '').trim();
      if (rule && agents.length > 0) {
        disallow.push(rule);
        groupHasRules = true;
      }
    }
  }
  finishGroup();

  const botToken = USER_AGENT.split('/')[0].toLowerCase();
  const specificMatches = groups
    .map((group) => ({
      group,
      specificity: Math.max(
        0,
        ...group.agents
          .filter((agent) => agent !== '*' && botToken.startsWith(agent))
          .map((agent) => agent.length)
      ),
    }))
    .filter((entry) => entry.specificity > 0);
  const selectedGroups = specificMatches.length > 0
    ? specificMatches.filter((entry) => entry.specificity === Math.max(...specificMatches.map((entry) => entry.specificity))).map((entry) => entry.group)
    : groups.filter((group) => group.agents.includes('*'));

  return {
    allow: selectedGroups.flatMap((group) => group.allow),
    disallow: selectedGroups.flatMap((group) => group.disallow),
    sitemaps,
  };
}

export async function fetchRobotsTxt(baseUrl: string): Promise<RobotsRules> {
  try {
    const robotsUrl = new URL('/robots.txt', baseUrl).toString();
    const res = await fetchWithRetry(robotsUrl, { timeoutMs: 8000, retries: 1 });
    if ('error' in res || res.status >= 400) {
      return { allow: [], disallow: [], sitemaps: [] };
    }
    return parseRobotsTxt(res.html);
  } catch {
    return { allow: [], disallow: [], sitemaps: [] };
  }
}

export function isPathAllowedByRobots(urlStr: string, rules: RobotsRules): boolean {
  try {
    const pathname = new URL(urlStr).pathname;
    const matchingRules = [
      ...rules.disallow
        .filter((rule) => pathname.startsWith(rule))
        .map((rule) => ({ rule, allowed: false })),
      ...rules.allow
        .filter((rule) => pathname.startsWith(rule))
        .map((rule) => ({ rule, allowed: true })),
    ].sort((a, b) => b.rule.length - a.rule.length || Number(b.allowed) - Number(a.allowed));

    return matchingRules.length === 0 || matchingRules[0].allowed;
  } catch {
    return false;
  }
}

export function detectRestrictedAccess($: cheerio.CheerioAPI, html: string, status: number, url: string): boolean {
  if (status === 401 || status === 403) return true;
  const cardSelector = '.fp-prediction-card, .fp-card, #predictions-desktop-rows > div, [data-row-link]';
  const lowUrl = url.toLowerCase();
  if (lowUrl.includes('/vip') || lowUrl.includes('/login') || lowUrl.includes('/register') || lowUrl.includes('/subscription')) {
    // Only treat as restricted if there are no public prediction cards on the page
    const cardCount = $(cardSelector).length;
    if (cardCount === 0) return true;
  }
  const hasPasswordInput = $('input[type="password"]').length > 0;
  const cardCount = $(cardSelector).length;
  if (hasPasswordInput && cardCount === 0 && /subscribe|vip|unlock|member|paywall/i.test(html)) {
    return true;
  }
  return false;
}

export function computeLayoutFingerprint($: cheerio.CheerioAPI, selectors: string[]): string {
  const counts = selectors.map((sel) => `${sel}:${$(sel).length}`).join('|');
  const navCount = $('nav a, header a').length;
  return crypto.createHash('sha256').update(`${counts}|nav:${navCount}`).digest('hex').slice(0, 12);
}

export function politeDelay(ms: number = 120): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
