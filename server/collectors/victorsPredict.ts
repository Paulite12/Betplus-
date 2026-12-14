import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import type { RawPrediction, SectionAudit, SourceCoverageReport } from '../../src/types/prediction';
import { getSourceFingerprint, saveSourceFingerprint } from '../db';
import {
  canonicalSelectionKey,
  getLagosTimeMinutes,
  isFixtureAlreadyStarted,
  normalizeMarketAndSelection,
  normalizeSport,
} from '../logic/marketMath';
import { canonicalTeamKey } from '../logic/teamIdentity';
import {
  buildRobotsBlockedCoverage,
  buildUnscannedSectionAudits,
  crawlLinkedPredictionSections,
  computeLayoutFingerprint,
  detectRestrictedAccess,
  fetchRobotsTxt,
  fetchWithRetry,
  humanizeSectionLabel,
  isNonContentAssetPath,
  isPathAllowedByRobots,
  politeDelay,
} from './httpClient';

const SOURCE_ID = 'victorspredict' as const;
const SOURCE_NAME = 'VictorsPredict';
const BASE_URL = 'https://www.victorspredict.com';

const NON_PREDICTION_PATHS = [
  '/article',
  '/about-us',
  '/contact-us',
  '/betting-links',
  '/responsible-gambling-guide',
  '/mobile-app',
  '/sitemap',
  '/disclaimer',
  '/terms-and-conditions',
  '/partners',
  '/policy',
  '/leagues',
  '/predictions-for-tomorrow',
  '/monday-predictions',
  '/tuesday-predictions',
  '/wednesday-predictions',
  '/thursday-predictions',
  '/friday-predictions',
  '/saturday-predictions',
  '/sunday-predictions',
];

const PREDICTION_PATH_HINTS = [
  '/all-predictions',
  '/predictions-for-today',
  '/banker-of-the-day-predictions',
  '/2-odds-predictions',
  '/double-chance-predictions',
  '/over-1-5-goals-predictions',
  '/over-2-5-goals-predictions',
  '/super-single-predictions',
  '/both-team-to-score-predictions',
  '/o-u-3-5-goals-predictions',
  '/draw-predictions',
  '/home-win-predictions',
  '/away-win-predictions',
  '/basketball',
  '/hockey',
  '/handball',
  '/tennis',
  '/volleyball',
  '/table-tennis',
  '/baseball',
  '/rugby',
  '/esports',
  '/matches/',
];

function isPredictionLink(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (!u.hostname.includes('victorspredict.com')) return false;
    const p = u.pathname.toLowerCase();
    if (p === '/' || p === '') return true;
    if (isNonContentAssetPath(p)) return false;
    if (NON_PREDICTION_PATHS.some((np) => p.startsWith(np))) return false;
    return PREDICTION_PATH_HINTS.some((hint) => p.startsWith(hint) || p.includes('predictions'));
  } catch {
    return false;
  }
}

function inferMeta(url: string, label: string): { sportHint: string; categoryType: string } {
  const low = `${url} ${label}`.toLowerCase();
  const sportHint = normalizeSport(undefined, low, '');
  let categoryType = 'Daily Predictions';
  if (low.includes('banker')) categoryType = 'Banker';
  else if (low.includes('2-odds') || low.includes('super-single')) categoryType = 'Single / 2 Odds';
  else if (low.includes('double-chance')) categoryType = 'Double Chance';
  else if (low.includes('over-') || low.includes('o-u-')) categoryType = 'Over/Under';
  else if (low.includes('both-team')) categoryType = 'BTTS / GG';
  else if (low.includes('draw')) categoryType = 'Draw';
  else if (low.includes('home-win') || low.includes('away-win')) categoryType = 'Match Winner';
  else if (low.includes('/matches/')) categoryType = 'League Predictions';
  return { sportHint, categoryType };
}

async function fetchDetailCriteria(detailUrl: string): Promise<{
  criteriaNotes: string[];
  probabilities1X2?: { home?: number; draw?: number; away?: number };
}> {
  try {
    const res = await fetchWithRetry(detailUrl, { timeoutMs: 8000, retries: 0 });
    if ('error' in res || res.status >= 400) return { criteriaNotes: [] };
    const $ = cheerio.load(res.html);
    const notes: string[] = [];
    $('li, p').each((_, el) => {
      const txt = $(el).text().replace(/\s+/g, ' ').trim();
      if (
        txt.length > 20 &&
        txt.length < 220 &&
        (/\d+ of .* last \d+/.test(txt) || /season .* score|concede|home games|away games/i.test(txt))
      ) {
        if (!notes.includes(txt)) notes.push(txt);
      }
    });
    const text = $.text().replace(/\s+/g, ' ');
    const probMatch = text.match(/(\d{1,2})%\s+[A-Za-z0-9 .'-]+\s+(\d{1,2})%\s+Draw\s+(\d{1,2})%/i);
    const probabilities1X2 = probMatch
      ? { home: Number(probMatch[1]), draw: Number(probMatch[2]), away: Number(probMatch[3]) }
      : undefined;
    return { criteriaNotes: notes.slice(0, 6), probabilities1X2 };
  } catch {
    return { criteriaNotes: [] };
  }
}

function parseCol0DateAndTime(
  rawCol0: string,
  dateKey: string
): { rowDateKey: string; startTime: string } {
  const cleaned = rawCol0.replace(/\s+/g, ' ').trim();
  const refYear = dateKey.slice(0, 4);

  // Case 1: HH:MM kickoff time
  if (/^\d{1,2}:\d{2}$/.test(cleaned)) {
    return { rowDateKey: dateKey, startTime: cleaned };
  }

  // Case 2: DD/MM e.g. "04/12"
  const ddmm = cleaned.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (ddmm) {
    const dd = ddmm[1].padStart(2, '0');
    const mm = ddmm[2].padStart(2, '0');
    return { rowDateKey: `${refYear}-${mm}-${dd}`, startTime: 'TBA' };
  }

  // Case 3: Month Name + Day e.g. "Dec 5" or "5 Dec"
  const MONTHS: Record<string, string> = {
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
  const monDay = cleaned.match(/^([a-z]{3})\s+(\d{1,2})$/i);
  if (monDay && MONTHS[monDay[1].toLowerCase()]) {
    return {
      rowDateKey: `${refYear}-${MONTHS[monDay[1].toLowerCase()]}-${monDay[2].padStart(2, '0')}`,
      startTime: 'TBA',
    };
  }

  return { rowDateKey: dateKey, startTime: cleaned || 'TBA' };
}

export async function collectVictorsPredict(
  dateKey: string,
  nowDateKey: string,
  onProgress?: (info: { stage: string; completedSections: number; totalSections: number }) => Promise<void> | void
): Promise<{
  coverage: SourceCoverageReport;
  rawPredictions: RawPrediction[];
}> {
  const robots = await fetchRobotsTxt(BASE_URL);
  if (!isPathAllowedByRobots(`${BASE_URL}/all-predictions`, robots)) {
    return {
      coverage: buildRobotsBlockedCoverage(SOURCE_ID, SOURCE_NAME, BASE_URL, `${BASE_URL}/all-predictions`),
      rawPredictions: [],
    };
  }
  const homeRes = await fetchWithRetry(`${BASE_URL}/all-predictions`, { timeoutMs: 15000, retries: 2 });

  if ('error' in homeRes || (homeRes.status ?? 500) >= 400) {
    const errMsg = 'error' in homeRes ? homeRes.error : `HTTP ${homeRes.status}`;
    return {
      coverage: {
        sourceId: SOURCE_ID,
        sourceName: SOURCE_NAME,
        baseUrl: BASE_URL,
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
        errorMessage: `Site unreachable: ${errMsg}`,
        sections: [],
      },
      rawPredictions: [],
    };
  }

  const $home = cheerio.load(homeRes.html);
  const fingerprint = computeLayoutFingerprint($home, [
    '#predictions-desktop-rows > div',
    '[data-row-link]',
    'header nav a',
  ]);
  const prevFp = await getSourceFingerprint(SOURCE_ID);
  const layoutChanged = Boolean(prevFp && prevFp !== fingerprint);
  await saveSourceFingerprint(SOURCE_ID, fingerprint);

  const discoveredMap = new Map<string, { url: string; label: string; from: SectionAudit['discoveredFrom'] }>();
  discoveredMap.set(`${BASE_URL}/all-predictions`, {
    url: `${BASE_URL}/all-predictions`,
    label: 'All Predictions',
    from: 'nav',
  });

  // Always check core sport sections even if nav changes slightly, plus dynamically discovered links
  const seedPaths = [
    { path: '/predictions-for-today', label: "Today's Predictions" },
    { path: '/banker-of-the-day-predictions', label: 'Banker of the Day' },
    { path: '/2-odds-predictions', label: 'Free 2 Odds' },
    { path: '/double-chance-predictions', label: 'Double Chance' },
    { path: '/over-1-5-goals-predictions', label: 'Over 1.5 Goals' },
    { path: '/over-2-5-goals-predictions', label: 'Over 2.5 Goals' },
    { path: '/super-single-predictions', label: 'Super Single' },
    { path: '/both-team-to-score-predictions', label: 'BTTS / GG' },
    { path: '/o-u-3-5-goals-predictions', label: 'O/U 3.5 Goals' },
    { path: '/draw-predictions', label: 'Draw Predictions' },
    { path: '/home-win-predictions', label: 'Home Win' },
    { path: '/away-win-predictions', label: 'Away Win' },
    { path: '/basketball', label: 'Basketball' },
    { path: '/hockey', label: 'Ice Hockey' },
    { path: '/handball', label: 'Handball' },
  ];
  for (const sp of seedPaths) {
    const abs = `${BASE_URL}${sp.path}`;
    discoveredMap.set(abs, { url: abs, label: sp.label, from: 'nav' });
  }

  $home('a[href]').each((_, el) => {
    const href = $home(el).attr('href');
    if (!href) return;
    let abs: string;
    try {
      abs = new URL(href, BASE_URL).toString().split('#')[0];
    } catch {
      return;
    }
    if (!isPredictionLink(abs)) return;
    if (!discoveredMap.has(abs)) {
      const label = humanizeSectionLabel($home(el).text(), new URL(abs).pathname);
      const isNav = $home(el).closest('nav, header').length > 0;
      discoveredMap.set(abs, { url: abs, label, from: isNav ? 'nav' : 'sublink' });
    }
  });

  const discoveredList = Array.from(discoveredMap.values());
  const sectionAudits: SectionAudit[] = [];
  const rawPredictions: RawPrediction[] = [];
  const nowMinutesLagos = getLagosTimeMinutes();
  const seenCardKeys = new Set<string>();
  const uniqueFixtureSet = new Set<string>();
  const uniqueMarketSet = new Set<string>();
  const detailCache = new Map<string, Awaited<ReturnType<typeof fetchDetailCriteria>>>();
  let duplicateEntries = 0;
  let staleOrInvalidEntries = 0;

  const pageResults: Array<{
    sec: (typeof discoveredList)[number];
    pageRes: Awaited<ReturnType<typeof fetchWithRetry>> | null;
    blockedRobots: boolean;
  }> = [];

  for (let i = 0; i < discoveredList.length; i += 2) {
    const batch = discoveredList.slice(i, i + 2);
    const results = await Promise.all(
      batch.map(async (sec) => {
        if (!isPathAllowedByRobots(sec.url, robots)) {
          return { sec, pageRes: null, blockedRobots: true };
        }
        const pageRes =
          sec.url === `${BASE_URL}/all-predictions`
            ? homeRes
            : await fetchWithRetry(sec.url, { timeoutMs: 9000, retries: 1 });
        return { sec, pageRes, blockedRobots: false };
      })
    );
    pageResults.push(...results);
    await politeDelay(60);
  }

  const crawlResult = await crawlLinkedPredictionSections(pageResults, {
    baseUrl: BASE_URL,
    robots,
    isPredictionLink,
    maxDepth: 2,
    maxSections: 100,
    onProgress: onProgress
      ? ({ completedSections, totalDiscovered }) =>
          onProgress({ stage: 'FETCHING_SECTIONS', completedSections, totalSections: totalDiscovered })
      : undefined,
  });
  pageResults.splice(0, pageResults.length, ...crawlResult.pageResults);
  const crawlLimitReached = crawlResult.limitReached;

  // Controlled retry pass for transient network/5xx/429 section failures
  for (let i = 0; i < pageResults.length; i++) {
    const item = pageResults[i];
    if (item.blockedRobots || !item.pageRes) continue;
    const isTransientErr =
      'error' in item.pageRes || item.pageRes.status >= 500 || item.pageRes.status === 429;
    if (isTransientErr) {
      await politeDelay(250);
      item.pageRes = await fetchWithRetry(item.sec.url, { timeoutMs: 11000, retries: 1 });
    }
  }

  for (const { sec, pageRes, blockedRobots } of pageResults) {
    const { sportHint, categoryType } = inferMeta(sec.url, sec.label);
    if (blockedRobots || !pageRes) {
      sectionAudits.push({
        url: sec.url,
        sectionName: sec.label,
        sportHint,
        categoryType,
        discoveredFrom: sec.from,
        status: 'BLOCKED_ROBOTS',
        httpStatus: null,
        rawCollected: 0,
        validForToday: 0,
        staleOrWrongDate: 0,
        errorMessage: 'Disallowed by robots.txt',
      });
      continue;
    }

    if ('error' in pageRes) {
      sectionAudits.push({
        url: sec.url,
        sectionName: sec.label,
        sportHint,
        categoryType,
        discoveredFrom: sec.from,
        status: 'INACCESSIBLE_ERROR',
        httpStatus: pageRes.status,
        rawCollected: 0,
        validForToday: 0,
        staleOrWrongDate: 0,
        errorMessage: pageRes.error,
      });
      continue;
    }

    const $ = sec.url === `${BASE_URL}/all-predictions` ? $home : cheerio.load(pageRes.html);

    if (detectRestrictedAccess($, pageRes.html, pageRes.status, sec.url)) {
      sectionAudits.push({
        url: sec.url,
        sectionName: sec.label,
        sportHint,
        categoryType,
        discoveredFrom: sec.from,
        status: 'INACCESSIBLE_RESTRICTED',
        httpStatus: pageRes.status,
        rawCollected: 0,
        validForToday: 0,
        staleOrWrongDate: 0,
        errorMessage: 'Restricted access detected.',
      });
      continue;
    }

    if (pageRes.status >= 400) {
      sectionAudits.push({
        url: sec.url,
        sectionName: sec.label,
        sportHint,
        categoryType,
        discoveredFrom: sec.from,
        status: 'INACCESSIBLE_ERROR',
        httpStatus: pageRes.status,
        rawCollected: 0,
        validForToday: 0,
        staleOrWrongDate: 0,
        errorMessage: `HTTP ${pageRes.status}`,
      });
      continue;
    }

    const desktopRows = $('#predictions-desktop-rows > div');
    const rows = desktopRows.length > 0 ? desktopRows : $('div.md\\:block [data-row-link], [data-row-link]');
    let secRaw = 0;
    let secValid = 0;
    let secStale = 0;

    const rowArray = rows.toArray();
    for (const rowEl of rowArray) {
      const row = $(rowEl);
      const children = row.children();
      if (children.length < 5) continue;

      const rawCol0 = children.eq(0).text().replace(/\s+/g, ' ').trim() || 'TBA';
      const { rowDateKey, startTime } = parseCol0DateAndTime(rawCol0, dateKey);
      const league = children.eq(1).text().replace(/\s+/g, ' ').trim();
      const matchContainer = children.eq(2);
      const teamNames = matchContainer
        .find('span.font-semibold')
        .map((_, s) => $(s).text().trim())
        .get()
        .filter(Boolean);

      const homeTeam = teamNames[0] || '';
      const awayTeam = teamNames[1] || '';
      const rawTip = children.eq(3).text().replace(/\s+/g, ' ').trim();
      const rawOddsStr = children.eq(4).text().replace(/\s+/g, ' ').trim();
      const rawConfStr = children.eq(5).text().replace(/\s+/g, ' ').trim();

      if (!homeTeam || !awayTeam || !rawTip) {
        staleOrInvalidEntries++;
        secStale++;
        continue;
      }

      if (rowDateKey !== dateKey) {
        staleOrInvalidEntries++;
        secStale++;
        continue;
      }

      secRaw++;

      const sport = normalizeSport(sportHint, sec.label, league);
      const { market, normalizedSelection } = normalizeMarketAndSelection(rawTip, sec.label, homeTeam, awayTeam);
      const oddsVal = Number.parseFloat(rawOddsStr);
      const odds = oddsVal && Number.isFinite(oddsVal) && oddsVal > 1 ? oddsVal : null;
      const confMatch = rawConfStr.match(/(\d{1,3})%/);
      const sourceWinProb = confMatch ? Number(confMatch[1]) / 100 : null;
      const sourceConfidence = rawConfStr || null;

      // Enrich with detail view criteria (bounded to first 12 unique detail URLs per run for politeness)
      const detailPath = row.attr('data-row-link');
      let extraContext: RawPrediction['extraContext'] = {};
      if (detailPath) {
        const detailUrl = new URL(detailPath, BASE_URL).toString();
        if (!detailCache.has(detailUrl) && detailCache.size < 12) {
          detailCache.set(detailUrl, await fetchDetailCriteria(detailUrl));
          await politeDelay(60);
        }
        const cached = detailCache.get(detailUrl);
        if (cached) {
          extraContext = {
            detailUrl,
            criteriaNotes: cached.criteriaNotes,
            probabilities1X2: cached.probabilities1X2,
          };
        } else {
          extraContext = { detailUrl };
        }
      }

      const homeKey = canonicalTeamKey(homeTeam);
      const awayKey = canonicalTeamKey(awayTeam);
      const dedupeSignature = `${homeKey}::${awayKey}::${canonicalSelectionKey(
        market,
        normalizedSelection,
        homeTeam,
        awayTeam
      )}`;
      const isDup = seenCardKeys.has(dedupeSignature);
      if (isDup) duplicateEntries++;
      else seenCardKeys.add(dedupeSignature);

      if (isFixtureAlreadyStarted(rowDateKey, startTime, nowDateKey, nowMinutesLagos, 30)) {
        secStale++;
      } else {
        secValid++;
      }

      uniqueFixtureSet.add(`${sport}::${homeKey}::${awayKey}`);
      uniqueMarketSet.add(market);

      const baseId = crypto
        .createHash('sha1')
        .update(`${SOURCE_ID}|${dateKey}|${sec.url}|${homeTeam}|${awayTeam}|${rawTip}`)
        .digest('hex')
        .slice(0, 16);
      const sameIdCount = rawPredictions.filter((p) => p.id === baseId || p.id.startsWith(`${baseId}_`)).length;
      const id = sameIdCount === 0 ? baseId : `${baseId}_${sameIdCount}`;

      rawPredictions.push({
        id,
        dateKey,
        sourceId: SOURCE_ID,
        sourceName: SOURCE_NAME,
        sectionUrl: sec.url,
        sectionName: sec.label,
        sport,
        competition: league || 'General Competition',
        fixture: `${homeTeam} vs ${awayTeam}`,
        homeTeam,
        awayTeam,
        startTime,
        market,
        selection: normalizedSelection,
        odds,
        sourceConfidence,
        sourceWinProb,
        extraContext,
        collectedAt: new Date().toISOString(),
        isDuplicate: isDup,
        duplicateOfId: null,
      });
    }

    sectionAudits.push({
      url: sec.url,
      sectionName: sec.label,
      sportHint,
      categoryType,
      discoveredFrom: sec.from,
      status: secRaw > 0 ? 'SCANNED' : 'EMPTY',
      httpStatus: pageRes.status,
      rawCollected: secRaw,
      validForToday: secValid,
      staleOrWrongDate: secStale,
    });
  }

  sectionAudits.push(
    ...buildUnscannedSectionAudits(crawlResult.unscannedSections, inferMeta)
  );

  const sectionsScanned = sectionAudits.filter((s) => s.status === 'SCANNED' || s.status === 'EMPTY').length;
  const sectionsFailed = sectionAudits.filter((s) => s.status === 'INACCESSIBLE_ERROR').length;
  const sectionsRestricted = sectionAudits.filter(
    (s) => s.status === 'INACCESSIBLE_RESTRICTED' || s.status === 'BLOCKED_ROBOTS'
  ).length;
  const sectionsUnscanned = sectionAudits.filter((s) => s.status === 'UNSCANNED').length;
  const sectionsDiscovered = sectionAudits.length;
  const coveragePercent =
    sectionsDiscovered > 0 ? Number(((sectionsScanned / sectionsDiscovered) * 100).toFixed(1)) : 0;
  const scanStatus: SourceCoverageReport['scanStatus'] =
    sectionsFailed === 0 &&
    sectionsRestricted === 0 &&
    sectionsUnscanned === 0 &&
    sectionsScanned > 0 &&
    !crawlLimitReached
      ? 'COMPLETE'
      : sectionsScanned > 0
        ? 'PARTIAL'
        : 'FAILED';

  return {
    coverage: {
      sourceId: SOURCE_ID,
      sourceName: SOURCE_NAME,
      baseUrl: BASE_URL,
      reachable: true,
      robotsAllowed: true,
      scanStatus,
      coveragePercent,
      sectionsDiscovered,
      sectionsAccessed: sectionsScanned + sectionsRestricted,
      sectionsScanned,
      sectionsFailed,
      sectionsRestricted,
      sectionsUnscanned,
      rawPredictionsCollected: rawPredictions.length,
      uniqueFixturesCollected: uniqueFixtureSet.size,
      marketsCollected: uniqueMarketSet.size,
      duplicateEntries,
      staleOrInvalidEntries,
      layoutFingerprint: fingerprint,
      layoutChanged,
      ...(crawlLimitReached || sectionsUnscanned > 0
        ? {
            errorMessage: `Bounded section crawl left ${sectionsUnscanned} discovered section(s) unscanned; coverage is partial.`,
          }
        : {}),
      sections: sectionAudits,
    },
    rawPredictions,
  };
}
