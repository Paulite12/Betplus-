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
  parseFlexibleDateKey,
  politeDelay,
} from './httpClient';

const SOURCE_ID = 'bet360prediction' as const;
const SOURCE_NAME = 'Bet360 Prediction';
const BASE_URL = 'https://bet360prediction.com';

const NON_PREDICTION_SLUGS = [
  '/contact-us',
  '/about-us',
  '/disclaimer',
  '/partners',
  '/privacy-policy',
  '/terms-and-conditions',
  '/testimonials',
  '/category/',
  '/author/',
  '/wp-json',
  '/xmlrpc.php',
  '/registration',
  '/soccer-prediction-sites',
  '/surest-football-prediction-site',
  '/bet-360-prediction',
];

const PREDICTION_URL_HINTS = [
  'home-win',
  'away-win',
  'over-',
  'under-',
  'gg-',
  'btts',
  'odds',
  'draws',
  'double-chance',
  'basketball',
  'tennis',
  'table-tennis',
  'hockey',
  'handball',
  'volleyball',
  'baseball',
  'rugby',
  'esports',
  'predictions',
  'prediction',
  'tips',
  'banker',
  'vip-packages',
  'login',
];

function isPredictionLink(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (!u.hostname.includes('bet360prediction.com')) return false;
    const p = u.pathname.toLowerCase();
    if (p === '/' || p === '') return true;
    if (isNonContentAssetPath(p)) return false;
    if (NON_PREDICTION_SLUGS.some((np) => p.includes(np))) return false;
    return PREDICTION_URL_HINTS.some((hint) => p.includes(hint));
  } catch {
    return false;
  }
}

function inferMeta(url: string, label: string): { sportHint: string; categoryType: string } {
  const low = `${url} ${label}`.toLowerCase();
  const sportHint = normalizeSport(undefined, low, '');
  let categoryType = 'Daily Predictions';
  if (low.includes('vip')) categoryType = 'VIP / Restricted';
  else if (low.includes('50-odds') || low.includes('accumulator')) categoryType = 'Accumulator';
  else if (low.includes('2-odds') || low.includes('3-odds') || low.includes('banker')) categoryType = 'Banker / Odds';
  else if (low.includes('double-chance')) categoryType = 'Double Chance';
  else if (low.includes('over-') || low.includes('under-')) categoryType = 'Over/Under';
  else if (low.includes('gg') || low.includes('btts')) categoryType = 'BTTS / GG';
  else if (low.includes('draw')) categoryType = 'Draw';
  else if (low.includes('home-win') || low.includes('away-win')) categoryType = 'Match Winner';
  else if (low.includes('league') || low.includes('liga')) categoryType = 'League Predictions';
  return { sportHint, categoryType };
}

export interface Bet360SectionParseResult {
  rawCollected: number;
  validForToday: number;
  staleOrWrongDate: number;
  staleOrInvalidEntries: number;
  duplicateEntries: number;
  predictions: RawPrediction[];
}

export function parseBet360SectionHtml(params: {
  html: string;
  sectionUrl: string;
  sectionName: string;
  sportHint: string;
  dateKey: string;
  nowDateKey: string;
  nowMinutesLagos: number;
  seenCardKeys: Set<string>;
}): Bet360SectionParseResult {
  const $ = cheerio.load(params.html);
  const todayPanels = $('.fp-tab-panel[data-tab="today"]');
  const cards =
    todayPanels.length > 0
      ? todayPanels.find('.fp-card.fp-rw2, article.fp-prediction-card')
      : $('.fp-card.fp-rw2, article.fp-prediction-card').filter((_, el) => {
          const parentTab = $(el).closest('.fp-tab-panel').attr('data-tab');
          return !parentTab || parentTab === 'today';
        });

  let secRaw = 0;
  let secValid = 0;
  let secStale = 0;
  let staleOrInvalidEntries = 0;
  let duplicateEntries = 0;
  const predictions: RawPrediction[] = [];

  cards.each((_, el) => {
    const card = $(el);
    const startTime =
      card.find('.rw2-time').text().replace(/\s+/g, ' ').trim() ||
      card.attr('data-fpx-time') ||
      'TBA';
    const rawCardDate =
      card.attr('data-fpx-date') ||
      card.attr('data-date') ||
      card.closest('[data-date]').attr('data-date') ||
      card.find('.rw2-date, .fp-date, time[datetime]').first().attr('datetime') ||
      card.find('.rw2-date, .fp-date, time').first().text().trim() ||
      '';
    const cardDate = parseFlexibleDateKey(rawCardDate, params.dateKey);

    const league =
      card.find('.rw2-league span').text().replace(/\s+/g, ' ').trim() ||
      card.attr('data-fpx-league') ||
      '';
    const teams = card
      .find('.rw2-team-name')
      .map((__, t) => $(t).text().trim())
      .get()
      .filter(Boolean);
    const homeTeam = teams[0] || card.attr('data-fpx-home') || '';
    const awayTeam = teams[1] || card.attr('data-fpx-away') || '';
    const rawPred =
      card.find('.rw2-pred-value').text().replace(/\s+/g, ' ').trim() ||
      card.attr('data-fpx-pred') ||
      '';
    const oddsText =
      card.find('.rw2-odds-label strong').text().trim() || card.attr('data-fpx-odds') || '';
    const statusTextOnSource = card
      .find('.rw2-score, .rw2-result, .rw2-status')
      .text()
      .replace(/\s+/g, ' ')
      .trim();

    const donutNums = card
      .find('.rw2-donut-text')
      .map((__, d) => Number.parseFloat($(d).text().trim()))
      .get()
      .filter((n) => Number.isFinite(n));
    const probabilities1X2 =
      donutNums.length >= 3
        ? { home: donutNums[0], draw: donutNums[1], away: donutNums[2] }
        : undefined;

    if (!homeTeam || !awayTeam || !rawPred) {
      staleOrInvalidEntries++;
      secStale++;
      return;
    }

    secRaw++;

    if (cardDate !== params.dateKey) {
      staleOrInvalidEntries++;
      secStale++;
      return;
    }

    const sport = normalizeSport(params.sportHint, params.sectionName, league);
    const { market, normalizedSelection } = normalizeMarketAndSelection(
      rawPred,
      params.sectionName,
      homeTeam,
      awayTeam
    );
    const oddsVal = Number.parseFloat(oddsText);
    const odds = oddsVal && Number.isFinite(oddsVal) && oddsVal > 1 ? oddsVal : null;

    let sourceWinProb: number | null = null;
    if (probabilities1X2) {
      if (normalizedSelection.includes('(1)')) sourceWinProb = (probabilities1X2.home ?? 0) / 100;
      else if (normalizedSelection.includes('(2)')) sourceWinProb = (probabilities1X2.away ?? 0) / 100;
      else if (normalizedSelection.includes('(X)')) sourceWinProb = (probabilities1X2.draw ?? 0) / 100;
      else if (normalizedSelection.includes('1X')) {
        sourceWinProb = Math.min(0.95, ((probabilities1X2.home ?? 0) + (probabilities1X2.draw ?? 0)) / 100);
      } else if (normalizedSelection.includes('X2')) {
        sourceWinProb = Math.min(0.95, ((probabilities1X2.away ?? 0) + (probabilities1X2.draw ?? 0)) / 100);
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
    const isDup = params.seenCardKeys.has(dedupeSignature);
    if (isDup) duplicateEntries++;
    else params.seenCardKeys.add(dedupeSignature);

    const alreadySettledOnSite = /won|lost/i.test(statusTextOnSource);
    if (
      alreadySettledOnSite ||
      isFixtureAlreadyStarted(cardDate, startTime, params.nowDateKey, params.nowMinutesLagos, 30)
    ) {
      secStale++;
    } else {
      secValid++;
    }

    const baseId = crypto
      .createHash('sha1')
      .update(`${SOURCE_ID}|${params.dateKey}|${params.sectionUrl}|${homeTeam}|${awayTeam}|${rawPred}`)
      .digest('hex')
      .slice(0, 16);
    const sameIdCount = predictions.filter((p) => p.id === baseId || p.id.startsWith(`${baseId}_`)).length;
    const id = sameIdCount === 0 ? baseId : `${baseId}_${sameIdCount}`;

    predictions.push({
      id,
      dateKey: params.dateKey,
      sourceId: SOURCE_ID,
      sourceName: SOURCE_NAME,
      sectionUrl: params.sectionUrl,
      sectionName: params.sectionName,
      sport,
      competition: league || 'General Competition',
      fixture: `${homeTeam} vs ${awayTeam}`,
      homeTeam,
      awayTeam,
      startTime,
      market,
      selection: normalizedSelection,
      odds,
      sourceConfidence: sourceWinProb ? `${Math.round(sourceWinProb * 100)}%` : null,
      sourceWinProb,
      extraContext: {
        probabilities1X2,
        statusTextOnSource: statusTextOnSource || undefined,
      },
      collectedAt: new Date().toISOString(),
      isDuplicate: isDup,
      duplicateOfId: null,
    });
  });

  return {
    rawCollected: secRaw,
    validForToday: secValid,
    staleOrWrongDate: secStale,
    staleOrInvalidEntries,
    duplicateEntries,
    predictions,
  };
}

export async function collectBet360Prediction(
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
  const homeRes = await fetchWithRetry(`${BASE_URL}/`, { timeoutMs: 10000, retries: 1 });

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
    '.fp-card.fp-rw2',
    '.fp-tab-panel',
    '.rw2-prediction-content',
  ]);
  const prevFp = await getSourceFingerprint(SOURCE_ID);
  const layoutChanged = Boolean(prevFp && prevFp !== fingerprint);
  await saveSourceFingerprint(SOURCE_ID, fingerprint);

  const discoveredMap = new Map<string, { url: string; label: string; from: SectionAudit['discoveredFrom'] }>();
  discoveredMap.set(`${BASE_URL}/`, { url: `${BASE_URL}/`, label: 'Homepage Today Tips', from: 'homepage' });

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
        errorMessage: 'Restricted VIP/login page; access controls respected.',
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

    const parsedSection = parseBet360SectionHtml({
      html: pageRes.html,
      sectionUrl: sec.url,
      sectionName: sec.label,
      sportHint,
      dateKey,
      nowDateKey,
      nowMinutesLagos,
      seenCardKeys,
    });
    staleOrInvalidEntries += parsedSection.staleOrInvalidEntries;
    duplicateEntries += parsedSection.duplicateEntries;
    for (const p of parsedSection.predictions) {
      uniqueFixtureSet.add(`${p.sport}::${canonicalTeamKey(p.homeTeam)}::${canonicalTeamKey(p.awayTeam)}`);
      uniqueMarketSet.add(p.market);
      rawPredictions.push(p);
    }

    sectionAudits.push({
      url: sec.url,
      sectionName: sec.label,
      sportHint,
      categoryType,
      discoveredFrom: sec.from,
      status: parsedSection.rawCollected > 0 ? 'SCANNED' : 'EMPTY',
      httpStatus: pageRes.status,
      rawCollected: parsedSection.rawCollected,
      validForToday: parsedSection.validForToday,
      staleOrWrongDate: parsedSection.staleOrWrongDate,
    });
  }

  sectionAudits.push(...buildUnscannedSectionAudits(crawlResult.unscannedSections, inferMeta));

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
