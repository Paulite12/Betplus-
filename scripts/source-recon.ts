import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';

const USER_AGENT = 'BetPulseRecon/1.0 (+https://betpulse.local; read-only structure audit)';
const MAX_BYTES = 512 * 1024;
const SNAPSHOT_MAX_BYTES = 60 * 1024;
const TIMEOUT_MS = 12_000;
const POLITE_DELAY_MS = 350;

interface ReconTarget {
  sourceId: 'everydaywinningtips' | 'bet360prediction';
  name: string;
  baseUrl: string;
  allowedHosts: string[];
}

const TARGETS: ReconTarget[] = [
  {
    sourceId: 'everydaywinningtips',
    name: 'Everyday Winning Tips',
    baseUrl: 'https://www.everydaywinningtips.com.ng',
    allowedHosts: ['www.everydaywinningtips.com.ng', 'everydaywinningtips.com.ng'],
  },
  {
    sourceId: 'bet360prediction',
    name: 'Bet360 Prediction',
    baseUrl: 'https://bet360prediction.com',
    allowedHosts: ['bet360prediction.com', 'www.bet360prediction.com'],
  },
];

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAllowedHost(urlStr: string, allowedHosts: string[]): boolean {
  try {
    const u = new URL(urlStr);
    return (u.protocol === 'https:' || u.protocol === 'http:') && allowedHosts.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

async function safeFetch(
  url: string,
  allowedHosts: string[]
): Promise<{ ok: boolean; status: number | null; finalUrl: string; body: string; error?: string; headers: Record<string, string> }> {
  if (!isAllowedHost(url, allowedHosts)) {
    return { ok: false, status: null, finalUrl: url, body: '', error: 'SSRF guard rejected host', headers: {} };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'manual',
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc) {
        const nextUrl = new URL(loc, url).toString();
        if (!isAllowedHost(nextUrl, allowedHosts)) {
          return {
            ok: false,
            status: res.status,
            finalUrl: url,
            body: '',
            error: `Cross-host redirect blocked: ${nextUrl}`,
            headers: {},
          };
        }
        return safeFetch(nextUrl, allowedHosts);
      }
    }

    const buf = Buffer.from(await res.arrayBuffer());
    const sliced = buf.subarray(0, MAX_BYTES);
    const body = sliced.toString('utf8');
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      if (['content-type', 'date', 'server', 'retry-after'].includes(k.toLowerCase())) {
        headers[k.toLowerCase()] = v;
      }
    });
    return { ok: res.status >= 200 && res.status < 400, status: res.status, finalUrl: url, body, headers };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      status: null,
      finalUrl: url,
      body: '',
      error: err instanceof Error ? err.message : String(err),
      headers: {},
    };
  }
}

function sanitizeHtmlSnapshot(html: string, sourceUrl: string, capturedAt: string): string {
  const $ = cheerio.load(html);
  $('script, style, noscript, iframe, svg').remove();
  $('[style]').removeAttr('style');
  const header = `<!-- RECON SNAPSHOT | URL: ${sourceUrl} | CAPTURED_AT: ${capturedAt} | STATUS: LIVE_SANITIZED -->\n`;
  const cleaned = $.html().replace(/\s+\n/g, '\n');
  const maxBody = SNAPSHOT_MAX_BYTES - Buffer.byteLength(header, 'utf8');
  return header + cleaned.slice(0, maxBody);
}

function analyzeMarkup($: cheerio.CheerioAPI, baseUrl: string, allowedHosts: string[]) {
  const navLinks: Array<{ text: string; url: string }> = [];
  const categoryUrls = new Set<string>();
  const competitionUrls = new Set<string>();
  const datePatterns = new Set<string>();
  const paginationLinks = new Set<string>();
  const detailLinks = new Set<string>();
  const vipLinks = new Set<string>();
  const sportsMenuItems = new Set<string>();

  $('nav a[href], header a[href], .menu a[href], .fp-sport-menu a[href], .fp-segment-nav-scroll a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href) return;
    try {
      const abs = new URL(href, baseUrl).toString().split('#')[0];
      if (!isAllowedHost(abs, allowedHosts)) return;
      const text = $(el).text().replace(/\s+/g, ' ').trim();
      navLinks.push({ text: text.slice(0, 60), url: abs });
      if (/football|soccer|basketball|tennis|hockey|handball|volleyball|baseball|rugby|esports|badminton|table.?tennis/i.test(`${text} ${abs}`)) {
        sportsMenuItems.add(`${text || '(no text)'} -> ${abs}`);
      }
    } catch {
      // ignore
    }
  });

  $('a[href], link[rel="next"]').each((_, el) => {
    const href = $(el).attr('href');
    const rel = ($(el).attr('rel') ?? '').toLowerCase();
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (!href) return;
    let abs: string;
    try {
      abs = new URL(href, baseUrl).toString().split('#')[0];
    } catch {
      return;
    }
    if (!isAllowedHost(abs, allowedHosts)) return;
    const p = new URL(abs).pathname.toLowerCase();
    const q = new URL(abs).search.toLowerCase();

    if (p.includes('/category/')) categoryUrls.add(abs);
    if (/league|la-liga|premier-league|serie-a|bundesliga|ligue-1|champions-league|nba|nhl|atp|wta/i.test(p)) {
      competitionUrls.add(abs);
    }
    if (/today|tomorrow|yesterday|\d{4}-\d{2}-\d{2}|date=/i.test(`${p}${q} ${text}`)) {
      datePatterns.add(`${text || '(link)'} -> ${abs}`);
    }
    if (rel === 'next' || /\/page\/\d+|[?&]page=\d+/i.test(abs) || /^(next|older|load more|previous)/i.test(text)) {
      paginationLinks.add(`${rel || text || 'page'} -> ${abs}`);
    }
    if (/vip|login|register|pricing|subscription|membership/i.test(`${p} ${text}`)) {
      vipLinks.add(`${text || '(link)'} -> ${abs}`);
    }
    if (/vs-|prediction|tip|match/i.test(p) && p.split('/').filter(Boolean).length >= 2) {
      detailLinks.add(abs);
    }
  });

  $('[data-tab], .fp-tab-panel, [data-date], [data-fpx-date]').each((_, el) => {
    const tab = $(el).attr('data-tab');
    const dateAttr = $(el).attr('data-date') || $(el).attr('data-fpx-date');
    if (tab) datePatterns.add(`tab:${tab}`);
    if (dateAttr) datePatterns.add(`attr:${dateAttr}`);
  });

  const bodyText = $('body').text().replace(/\s+/g, ' ');
  const tzMatches = bodyText.match(/\b(WAT|UTC\s*[+-]\s*\d{1,2}|GMT\s*[+-]?\s*\d*|BST|CET|Africa\/Lagos|West Africa Time|London|Nigeria)\b/gi) ?? [];

  const sampleSelectors = [
    'article.fp-prediction-card',
    'article.fpx-card',
    '.fp-card.fp-rw2',
    '.rw2-time',
    '.rw2-odds-label',
    '.rw2-donut-text',
    '.fpx-time',
    '.fpx-pred-val',
    '[data-fpx-time]',
    '[data-fpx-odds]',
    '[data-fpx-date]',
    '[data-row-link]',
    'time[datetime]',
  ];
  const markupCounts: Record<string, number> = {};
  for (const sel of sampleSelectors) {
    const c = $(sel).length;
    if (c > 0) markupCounts[sel] = c;
  }

  return {
    title: $('title').text().trim(),
    navCount: navLinks.length,
    navSample: navLinks.slice(0, 30),
    sportsMenuItems: Array.from(sportsMenuItems).slice(0, 30),
    categoryUrls: Array.from(categoryUrls).slice(0, 30),
    competitionUrls: Array.from(competitionUrls).slice(0, 30),
    datePatterns: Array.from(datePatterns).slice(0, 25),
    paginationLinks: Array.from(paginationLinks).slice(0, 20),
    detailLinkSample: Array.from(detailLinks).slice(0, 15),
    vipLinks: Array.from(vipLinks).slice(0, 15),
    timezoneEvidence: Array.from(new Set(tzMatches)).slice(0, 20),
    markupCounts,
    passwordInputs: $('input[type="password"]').length,
  };
}

async function runRecon() {
  const capturedAt = new Date().toISOString();
  const fixtureDir = path.resolve('server/collectors/__fixtures__/recon');
  fs.mkdirSync(fixtureDir, { recursive: true });

  const report: Record<string, unknown> = {
    capturedAt,
    note: 'Read-only polite structure audit of approved Stage 3 sources.',
    sources: {},
  };

  for (const target of TARGETS) {
    console.log(`\n=== Recon: ${target.name} (${target.baseUrl}) ===`);
    const robotsUrl = `${target.baseUrl}/robots.txt`;
    const robotsRes = await safeFetch(robotsUrl, target.allowedHosts);
    await delay(POLITE_DELAY_MS);

    const sitemapCandidates = [`${target.baseUrl}/sitemap.xml`, `${target.baseUrl}/sitemap_index.xml`];
    const robotsSitemaps = (robotsRes.body.match(/^Sitemap:\s*(.+)$/gim) ?? []).map((l) =>
      l.replace(/^Sitemap:\s*/i, '').trim()
    );
    for (const sm of robotsSitemaps) {
      if (!sitemapCandidates.includes(sm)) sitemapCandidates.push(sm);
    }

    const sitemaps: Array<{ url: string; status: number | null; ok: boolean; error?: string; locCount: number; sampleLocs: string[] }> = [];
    for (const smUrl of sitemapCandidates.slice(0, 3)) {
      const smRes = await safeFetch(smUrl, target.allowedHosts);
      const locs = (smRes.body.match(/<loc>([^<]+)<\/loc>/gi) ?? []).map((m) =>
        m.replace(/<\/?loc>/gi, '').trim()
      );
      sitemaps.push({
        url: smUrl,
        status: smRes.status,
        ok: smRes.ok,
        error: smRes.error,
        locCount: locs.length,
        sampleLocs: locs.slice(0, 25),
      });
      await delay(POLITE_DELAY_MS);
    }

    const homeRes = await safeFetch(`${target.baseUrl}/`, target.allowedHosts);
    let homeAnalysis: ReturnType<typeof analyzeMarkup> | null = null;
    const sampledPages: Array<{ url: string; status: number | null; ok: boolean; title?: string; error?: string; markupCounts?: Record<string, number> }> = [];

    if (homeRes.ok && homeRes.body) {
      const $home = cheerio.load(homeRes.body);
      homeAnalysis = analyzeMarkup($home, target.baseUrl, target.allowedHosts);

      const snapshotPath = path.join(fixtureDir, `${target.sourceId}-homepage.html`);
      fs.writeFileSync(snapshotPath, sanitizeHtmlSnapshot(homeRes.body, homeRes.finalUrl, capturedAt), 'utf8');
      console.log(`Saved homepage snapshot: ${snapshotPath} (HTTP ${homeRes.status})`);

      // Sample up to 3 discovered sport/category/pagination URLs politely
      const probeUrls = Array.from(
        new Set([
          ...homeAnalysis.sportsMenuItems.map((s) => s.split(' -> ').pop() || ''),
          ...homeAnalysis.categoryUrls,
          ...homeAnalysis.competitionUrls,
        ])
      )
        .filter((u) => u && u !== `${target.baseUrl}/`)
        .slice(0, 4);

      for (let i = 0; i < probeUrls.length; i++) {
        await delay(POLITE_DELAY_MS);
        const subUrl = probeUrls[i];
        const subRes = await safeFetch(subUrl, target.allowedHosts);
        if (subRes.ok && subRes.body) {
          const $sub = cheerio.load(subRes.body);
          const subAnalysis = analyzeMarkup($sub, target.baseUrl, target.allowedHosts);
          sampledPages.push({
            url: subUrl,
            status: subRes.status,
            ok: true,
            title: subAnalysis.title,
            markupCounts: subAnalysis.markupCounts,
          });
          const slug = new URL(subUrl).pathname.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40) || `page-${i}`;
          fs.writeFileSync(
            path.join(fixtureDir, `${target.sourceId}-${slug}.html`),
            sanitizeHtmlSnapshot(subRes.body, subRes.finalUrl, capturedAt),
            'utf8'
          );
        } else {
          sampledPages.push({
            url: subUrl,
            status: subRes.status,
            ok: false,
            error: subRes.error ?? `HTTP ${subRes.status}`,
          });
        }
      }
    } else {
      console.log(`Homepage unreachable for ${target.name}: status=${homeRes.status} error=${homeRes.error ?? 'HTTP error'}`);
    }

    (report.sources as Record<string, unknown>)[target.sourceId] = {
      name: target.name,
      baseUrl: target.baseUrl,
      reachable: homeRes.ok,
      httpStatus: homeRes.status,
      error: homeRes.error ?? null,
      headers: homeRes.headers,
      robotsTxt: {
        status: robotsRes.status,
        ok: robotsRes.ok,
        error: robotsRes.error ?? null,
        preview: robotsRes.body.slice(0, 1200),
      },
      sitemaps,
      homeAnalysis,
      sampledPages,
    };
  }

  const reportPath = path.join(fixtureDir, 'recon-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(`\nRecon report written to ${reportPath}`);
}

void runRecon();
