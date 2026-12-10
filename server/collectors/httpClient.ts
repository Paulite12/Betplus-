import crypto from 'node:crypto';
import * as cheerio from 'cheerio';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

export interface RobotsRules {
  disallow: string[];
  sitemaps: string[];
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

export async function fetchRobotsTxt(baseUrl: string): Promise<RobotsRules> {
  try {
    const robotsUrl = new URL('/robots.txt', baseUrl).toString();
    const res = await fetchWithRetry(robotsUrl, { timeoutMs: 8000, retries: 1 });
    if ('error' in res || res.status >= 400) {
      return { disallow: [], sitemaps: [] };
    }
    const lines = res.html.split(/\r?\n/);
    let inWildcard = false;
    const disallow: string[] = [];
    const sitemaps: string[] = [];

    for (const rawLine of lines) {
      const line = rawLine.split('#')[0].trim();
      if (!line) continue;
      if (/^user-agent:\s*\*/i.test(line)) {
        inWildcard = true;
      } else if (/^user-agent:/i.test(line)) {
        inWildcard = false;
      } else if (inWildcard && /^disallow:/i.test(line)) {
        const p = line.replace(/^disallow:/i, '').trim();
        if (p) disallow.push(p);
      } else if (/^sitemap:/i.test(line)) {
        const sm = line.replace(/^sitemap:/i, '').trim();
        if (sm) sitemaps.push(sm);
      }
    }
    return { disallow, sitemaps };
  } catch {
    return { disallow: [], sitemaps: [] };
  }
}

export function isPathAllowedByRobots(urlStr: string, rules: RobotsRules): boolean {
  try {
    const u = new URL(urlStr);
    const pathname = u.pathname;
    for (const dis of rules.disallow) {
      if (dis === '/') return false;
      if (pathname.startsWith(dis)) return false;
    }
    return true;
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

/**
 * Discover same-origin URLs listed in robots.txt sitemaps (and the conventional
 * /sitemap.xml fallback). Sitemap indexes are followed with strict bounds so a
 * malformed or unexpectedly large sitemap cannot create an unbounded scan.
 * Callers must still apply their source-specific prediction-page filter.
 */
export async function discoverSitemapUrls(
  baseUrl: string,
  rules: RobotsRules,
  options: { maxSitemaps?: number; maxUrls?: number } = {}
): Promise<string[]> {
  const maxSitemaps = Math.max(1, Math.min(12, options.maxSitemaps ?? 6));
  const maxUrls = Math.max(1, Math.min(1000, options.maxUrls ?? 400));
  const origin = new URL(baseUrl).origin;
  const queue = [...rules.sitemaps, new URL('/sitemap.xml', baseUrl).toString()];
  const visitedSitemaps = new Set<string>();
  const discovered = new Set<string>();

  while (queue.length > 0 && visitedSitemaps.size < maxSitemaps && discovered.size < maxUrls) {
    const sitemapUrl = queue.shift()!;
    if (visitedSitemaps.has(sitemapUrl)) continue;
    visitedSitemaps.add(sitemapUrl);

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(sitemapUrl);
    } catch {
      continue;
    }
    if (parsedUrl.origin !== origin || !isPathAllowedByRobots(sitemapUrl, rules)) continue;

    const response = await fetchWithRetry(sitemapUrl, { timeoutMs: 9000, retries: 1 });
    if ('error' in response || response.status < 200 || response.status >= 300) continue;

    const $xml = cheerio.load(response.html, { xmlMode: true });
    const nestedSitemaps = $xml('sitemap > loc').map((_, el) => $xml(el).text().trim()).get();
    if (nestedSitemaps.length > 0) {
      for (const nested of nestedSitemaps) {
        if (queue.length + visitedSitemaps.size >= maxSitemaps) break;
        try {
          const absolute = new URL(nested, sitemapUrl).toString();
          if (new URL(absolute).origin === origin && !visitedSitemaps.has(absolute)) queue.push(absolute);
        } catch {
          // Ignore malformed sitemap entries.
        }
      }
      await politeDelay(80);
      continue;
    }

    const pageUrls = $xml('url > loc').map((_, el) => $xml(el).text().trim()).get();
    for (const pageUrl of pageUrls) {
      if (discovered.size >= maxUrls) break;
      try {
        const absolute = new URL(pageUrl, sitemapUrl);
        absolute.hash = '';
        if (absolute.origin !== origin || !/^https?:$/.test(absolute.protocol)) continue;
        const normalized = absolute.toString();
        if (isPathAllowedByRobots(normalized, rules)) discovered.add(normalized);
      } catch {
        // Ignore malformed sitemap entries.
      }
    }
    await politeDelay(80);
  }

  return Array.from(discovered);
}
