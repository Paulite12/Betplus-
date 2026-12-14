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

const SOURCE_ID = 'everydaywinningtips' as const;
const SOURCE_NAME = 'Everyday Winning Tips';
const BASE_URL = 'https://www.everydaywinningtips.com.ng';

const NON_PREDICTION_SLUGS = [
  '/contact-us',
  '/about-us',
  '/disclaimer',
  '/privacy-policy',
  '/term-and-condition',
  '/terms-and-conditions',
  '/category/',
  '/author/',
  '/wp-json',
  '/wp-admin',
  '/our-prediction-track-record',
  'betting-guide',
  'rising-contenders',
  'favorites-and-underdogs',
];

const PREDICTION_URL_HINTS = [
  'odds',
  'tip',
  'tips',
  'prediction',
  'over-',
  'under-',
  'double-chance',
  'straight-win',
  'gg-',
  'btts',
  'draw',
  'correct-score',
  'multibet',
  'single-bet',
  'basketball',
  'table-tennis',
  'tennis',
  'ice-hockey',
  'hockey',
  'handball',
  'volleyball',
  'baseball',
  'rugby',
  'esports',
  'banker',
];

function inferSectionMeta(url: string, label: string): { sportHint: string; categoryType: string } {
  const combined = `${url} ${label}`.toLowerCase();
  const sportHint = normalizeSport(undefined, combined, '');
  let categoryType = 'Daily Predictions';
  if (combined.includes('30-odds') || combined.includes('multibet') || combined.includes('accumulator')) {
    categoryType = 'Accumulator';
  } else if (combined.includes('correct-score')) {
    categoryType = 'Correct Score';
  } else if (combined.includes('double-chance')) {
    categoryType = 'Double Chance';
  } else if (combined.includes('over-') || combined.includes('under-')) {
    categoryType = 'Over/Under';
  } else if (combined.includes('gg') || combined.includes('btts')) {
    categoryType = 'BTTS / GG';
  } else if (combined.includes('draw')) {
    categoryType = 'Draw';
  } else if (combined.includes('banker') || combined.includes('single') || combined.includes('2-sure') || combined.includes('safe-2')) {
    categoryType = 'Banker / Single';
  } else if (combined.includes('straight-win') || combined.includes('home-win')) {
    categoryType = 'Match Winner';
  }
  return { sportHint, categoryType };
}

function isPredictionLink(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (!u.hostname.includes('everydaywinningtips.com.ng')) return false;
    const path = u.pathname.toLowerCase();
    if (path === '/' || path === '') return true;
    if (isNonContentAssetPath(path)) return false;
    if (NON_PREDICTION_SLUGS.some((slug) => path.includes(slug))) return false;
    return PREDICTION_URL_HINTS.some((hint) => path.includes(hint));
  } catch {
    return false;
  }
}

export async function collectEverydayWinningTips(
  dateKey: string,
  nowDateKey: string,
  onProgress?: (info: { stage: string; completedSections: number; totalSections: number }) => Promise<void> | void
): Promise<{
  coverage: SourceCoverageReport;
  rawPredictions: RawPrediction[];
}> {
  const robots = await fetchRobotsTxt(BASE_URL);
  if (!isPathAllowedByRobots(`${BASE_URL}/`, robots)) {
    return {
      coverage: buildRobotsBlockedCoverage(SOURCE_ID, SOURCE_NAME, BASE_URL),
      rawPredictions: [],
    };
  }
  const homepageRes = await fetchWithRetry(BASE_URL, { timeoutMs: 10000, retries: 1 });

  if ('error' in homepageRes || (homepageRes.status ?? 500) >= 400) {
    const errMsg = 'error' in homepageRes ? homepageRes.error : `HTTP ${homepageRes.status}`;
    return {
      coverage: {
        sourceId: SOURCE_ID,
        sourceName: SOURCE_NAME,
        baseUrl: BASE_URL,
        reachable: false,
        robotsAllowed: true,
        scanStatus: 'FAILED',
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
        errorMessage: `Homepage unreachable: ${errMsg}`,
        sections: [],
      },
      rawPredictions: [],
    };
  }

  const $home = cheerio.load(homepageRes.html);
  const fingerprint = computeLayoutFingerprint($home, [
    'article.fp-prediction-card',
    '.fp-tab-panel',
    '.fp-sport-menu a',
  ]);
  const prevFp = await getSourceFingerprint(SOURCE_ID);
  const layoutChanged = Boolean(prevFp && prevFp !== fingerprint);
  await saveSourceFingerprint(SOURCE_ID, fingerprint);

  const discoveredMap = new Map<string, { url: string; label: string; from: SectionAudit['discoveredFrom'] }>();
  discoveredMap.set(`${BASE_URL}/`, { url: `${BASE_URL}/`, label: 'Homepage Daily Tips', from: 'homepage' });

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
      const isNav = $home(el).closest('nav, header, .fp-sport-menu, .fp-segment-nav-scroll').length > 0;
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
  let duplicateEntries = 0;
  let staleOrInvalidEntries = 0;

  // Fetch pages in polite concurrent batches of 5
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
          sec.url === `${BASE_URL}/`
            ? homepageRes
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
    const { sportHint, categoryType } = inferSectionMeta(sec.url, sec.label);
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

    const $ = sec.url === `${BASE_URL}/` ? $home : cheerio.load(pageRes.html);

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
        errorMessage: 'Login/VIP paywall restriction detected; respected access control.',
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

    // Prefer .fp-tab-panel[data-tab="today"] if tabbed; otherwise scan cards whose data-fpx-date matches or isn't inside yesterday/tomorrow
    const todayPanels = $('.fp-tab-panel[data-tab="today"]');
    const cards =
      todayPanels.length > 0
        ? todayPanels.find('article.fp-prediction-card, article.fpx-card')
        : $('article.fp-prediction-card, article.fpx-card').filter((_, el) => {
            const parentTab = $(el).closest('.fp-tab-panel').attr('data-tab');
            return !parentTab || parentTab === 'today';
          });

    let secRaw = 0;
    let secValid = 0;
    let secStale = 0;

    cards.each((_, el) => {
      const card = $(el);
      const homeTeam = (card.attr('data-fpx-home') || card.find('.fpx-team-name').first().text()).trim();
      const awayTeam = (card.attr('data-fpx-away') || card.find('.fpx-team-name').last().text()).trim();
      const league = (card.attr('data-fpx-league') || card.find('.fpx-league').text()).replace(/\s+/g, ' ').trim();
      const rawPred = (card.attr('data-fpx-pred') || card.find('.fpx-pred-val, .fp-prediction-text').text()).trim();
      const rawOddsStr = (card.attr('data-fpx-odds') || '').trim();
      const startTime = (card.attr('data-fpx-time') || card.find('.fpx-time').text().replace(/[^\d:]/g, '')).trim() || 'TBA';
      const cardDate = (card.attr('data-fpx-date') || dateKey).trim();

      if (!homeTeam || !awayTeam || !rawPred) {
        staleOrInvalidEntries++;
        secStale++;
        return;
      }

      secRaw++;

      // Date check: skip cards belonging to another date or already settled/started
      if (cardDate && /^\d{4}-\d{2}-\d{2}$/.test(cardDate) && cardDate !== dateKey) {
        staleOrInvalidEntries++;
        secStale++;
        return;
      }

      const sport = normalizeSport(sportHint, sec.label, league);
      const { market, normalizedSelection } = normalizeMarketAndSelection(rawPred, sec.label, homeTeam, awayTeam);
      const oddsVal = rawOddsStr ? Number.parseFloat(rawOddsStr) : null;
      const odds = oddsVal && Number.isFinite(oddsVal) && oddsVal > 1 ? oddsVal : null;

      // Extract Win Chance, Confidence, and Form
      const cardText = card.text().replace(/\s+/g, ' ').trim();
      const winChanceMatch = cardText.match(/Win chance\s*(\d{1,3})%/i);
      const sourceWinProb = winChanceMatch ? Number(winChanceMatch[1]) / 100 : null;
      const confMatch = cardText.match(/Confidence\s*(Very high|High|Medium|Moderate|Low|Risky)/i);
      const sourceConfidence = confMatch ? confMatch[1] : null;

      const formItems: string[] = [];
      card.find('.fpx-form span, .fpx-form-badge').each((__, fEl) => {
        const t = $(fEl).text().trim();
        if (/^[WDL]$/i.test(t)) formItems.push(t.toUpperCase());
      });
      const homeForm = formItems.length >= 10 ? formItems.slice(0, 5) : undefined;
      const awayForm = formItems.length >= 10 ? formItems.slice(5, 10) : undefined;

      // Check within-source section duplicate using shared canonical team identity
      const homeKey = canonicalTeamKey(homeTeam);
      const awayKey = canonicalTeamKey(awayTeam);
      const dedupeSignature = `${homeKey}::${awayKey}::${canonicalSelectionKey(
        market,
        normalizedSelection,
        homeTeam,
        awayTeam
      )}`;
      const isDup = seenCardKeys.has(dedupeSignature);
      if (isDup) {
        duplicateEntries++;
      } else {
        seenCardKeys.add(dedupeSignature);
      }

      // Check if event is already started (recorded in raw, marked as stale in analysis if past kickoff)
      if (isFixtureAlreadyStarted(cardDate || dateKey, startTime, nowDateKey, nowMinutesLagos, 30)) {
        secStale++;
      } else {
        secValid++;
      }

      uniqueFixtureSet.add(`${sport}::${homeKey}::${awayKey}`);
      uniqueMarketSet.add(market);

      const baseId = crypto
        .createHash('sha1')
        .update(`${SOURCE_ID}|${dateKey}|${sec.url}|${homeTeam}|${awayTeam}|${rawPred}`)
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
        extraContext: {
          homeForm,
          awayForm,
        },
        collectedAt: new Date().toISOString(),
        isDuplicate: isDup,
        duplicateOfId: null,
      });
    });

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
    ...buildUnscannedSectionAudits(crawlResult.unscannedSections, inferSectionMeta)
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
