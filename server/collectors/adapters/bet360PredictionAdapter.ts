import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { shiftDateKey, type ScanWindowBounds } from '../../logic/timeWindow';
import {
  computeLayoutFingerprint,
  detectRestrictedAccess,
  humanizeSectionLabel,
  isNonContentAssetPath,
  parseFlexibleDateKey,
} from '../httpClient';
import type {
  AdapterParseResult,
  SectionDescriptor,
  SourceAdapter,
  VerbatimRawExtraction,
} from '../sourceAdapter';
import { extractPaginationNextUrls } from '../sourceScanEngine';

const BASE_URL = 'https://bet360prediction.com';

const NON_PREDICTION_SLUGS = [
  '/contact-us',
  '/about-us',
  '/disclaimer',
  '/partners',
  '/privacy-policy',
  '/terms-and-conditions',
  '/testimonials',
  '/category/blog-post',
  '/author/',
  '/wp-json',
  '/xmlrpc.php',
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
  'premier-league',
  'la-liga',
  'bundesliga',
  'serie-a',
  'ligue-1',
  'champions-league',
  'europa-league',
  'tips',
  'banker',
  'tomorrow',
  'today',
  '/category/betting-tips',
  '/category/expert-tips',
  '/category/football-match-previews',
  'vip-packages',
  '/login',
  '/registration',
];

const SECTION_SPORT_MAP: ReadonlyArray<{ pattern: RegExp; sport: string }> = [
  { pattern: /\/free-basketball-predictions/i, sport: 'Basketball' },
  { pattern: /\/free-tennis-predictions/i, sport: 'Tennis' },
  { pattern: /\/free-table-tennis/i, sport: 'Table Tennis' },
  { pattern: /\/free-ice-hockey/i, sport: 'Ice Hockey' },
  { pattern: /\/free-handball/i, sport: 'Handball' },
  { pattern: /\/free-volleyball/i, sport: 'Volleyball' },
  { pattern: /\/free-baseball/i, sport: 'Baseball' },
  { pattern: /\/free-rugby/i, sport: 'Rugby' },
  { pattern: /\/free-esports/i, sport: 'Esports' },
];

function matchSectionSport(url: string): string | null {
  for (const entry of SECTION_SPORT_MAP) {
    if (entry.pattern.test(url)) return entry.sport;
  }
  return null;
}

function classifySectionKind(url: string): SectionDescriptor['kind'] {
  const path = new URL(url).pathname.toLowerCase();
  if (path === '/' || path === '') return 'homepage';
  if (path.includes('/vip') || path.includes('/login') || path.includes('/registration')) return 'restricted';
  if (path.includes('/category/')) return 'category';
  if (SECTION_SPORT_MAP.some((m) => m.pattern.test(path))) return 'sport';
  if (/(premier-league|la-liga|bundesliga|serie-a|ligue-1|champions-league|europa-league)/.test(path)) {
    return 'competition';
  }
  if (/today|tomorrow|yesterday|fixtures-to-bet/i.test(path)) return 'date_page';
  return 'other';
}

export class Bet360PredictionAdapter implements SourceAdapter {
  readonly id = 'bet360prediction' as const;
  readonly name = 'Bet360 Prediction';
  readonly baseUrl = BASE_URL;
  readonly sourceTimezone = 'Africa/Lagos';
  readonly extractorVersion = 'bet360prediction_v3';
  readonly capabilities = {
    supportsSitemap: true,
    supportsPagination: true,
    supportsDetailFollowUp: true,
    supportsDatePages: true,
  };
  readonly sectionSportMap = SECTION_SPORT_MAP;

  isPredictionUrl(urlStr: string): boolean {
    try {
      const u = new URL(urlStr);
      if (!u.hostname.toLowerCase().includes('bet360prediction.com')) return false;
      const p = u.pathname.toLowerCase();
      if (p === '/' || p === '') return true;
      if (isNonContentAssetPath(p)) return false;
      if (NON_PREDICTION_SLUGS.some((np) => p.includes(np))) return false;
      return PREDICTION_URL_HINTS.some((hint) => p.includes(hint));
    } catch {
      return false;
    }
  }

  discoverSections(ctx: {
    homepageHtml: string;
    sitemapUrls: string[];
    window: ScanWindowBounds;
  }): SectionDescriptor[] {
    const $ = cheerio.load(ctx.homepageHtml);
    const map = new Map<string, SectionDescriptor>();

    const addSection = (
      absUrl: string,
      label: string,
      discoveredFrom: SectionDescriptor['discoveredFrom']
    ) => {
      const cleanUrl = absUrl.split('#')[0];
      if (!this.isPredictionUrl(cleanUrl) || map.has(cleanUrl)) return;
      const pathname = new URL(cleanUrl).pathname;
      const kind = classifySectionKind(cleanUrl);
      map.set(cleanUrl, {
        url: cleanUrl,
        label: label || humanizeSectionLabel('', pathname),
        kind,
        discoveredFrom,
        explicitSport: matchSectionSport(cleanUrl),
        categoryType: kind,
        isRestrictedHint: kind === 'restricted',
      });
    };

    addSection(`${BASE_URL}/`, 'Homepage Today Tips', 'homepage');

    $('a[href]').each((_, el) => {
      const href = $(el).attr('href');
      if (!href) return;
      try {
        const abs = new URL(href, BASE_URL).toString();
        const isNav =
          $(el).closest('nav, header, .fp-sport-menu, .fp-segment-nav-scroll').length > 0;
        const label = humanizeSectionLabel($(el).text(), new URL(abs).pathname);
        addSection(abs, label, isNav ? 'nav' : 'sublink');
      } catch {
        // ignore
      }
    });

    for (const smUrl of ctx.sitemapUrls) {
      try {
        const label = humanizeSectionLabel('', new URL(smUrl).pathname);
        addSection(smUrl, label, 'sitemap');
      } catch {
        // ignore
      }
    }

    return Array.from(map.values());
  }

  parsePage(ctx: {
    url: string;
    html: string;
    section: SectionDescriptor;
    window: ScanWindowBounds;
    httpStatus: number;
  }): AdapterParseResult {
    const $ = cheerio.load(ctx.html);
    const layoutFingerprint = computeLayoutFingerprint($, [
      '.fp-card.fp-rw2',
      '.fp-tab-panel',
      '.rw2-prediction-content',
    ]);

    if (detectRestrictedAccess($, ctx.html, ctx.httpStatus, ctx.url)) {
      return {
        extractions: [],
        nextPageUrls: [],
        detailUrlsToFollow: [],
        layoutFingerprint,
        isRestrictedPage: true,
        staleOrWrongDateCount: 0,
      };
    }

    const breadcrumbs = $(
      'nav.breadcrumb a, .breadcrumbs a, .yoast-breadcrumbs a, [aria-label="breadcrumb"] a'
    )
      .map((_, el) => $(el).text().replace(/\s+/g, ' ').trim())
      .get()
      .filter(Boolean);

    // Include today, tomorrow (for 00:00-06:59 WAT D+1 after-midnight events), and untabbed cards
    const cards = $('.fp-card.fp-rw2, article.fp-prediction-card').filter((_, el) => {
      const parentTab = $(el).closest('.fp-tab-panel').attr('data-tab');
      return !parentTab || parentTab === 'today' || parentTab === 'tomorrow';
    });

    const isTomorrowSectionPage = /tomorrow/i.test(ctx.url);
    const extractions: VerbatimRawExtraction[] = [];
    const detailUrlsToFollow: string[] = [];
    let staleOrWrongDateCount = 0;

    cards.each((_, el) => {
      const card = $(el);
      const parentTab = card.closest('.fp-tab-panel').attr('data-tab');
      const timeText =
        card.find('.rw2-time').text().replace(/\s+/g, ' ').trim() ||
        card.attr('data-fpx-time') ||
        null;
      const isoDateTimeText =
        card.find('time[datetime]').first().attr('datetime')?.trim() || null;

      const rawCardDate =
        card.attr('data-fpx-date') ||
        card.attr('data-date') ||
        card.closest('[data-date]').attr('data-date') ||
        isoDateTimeText ||
        card.find('.rw2-date, .fp-date, time').first().text().trim() ||
        '';

      const defaultDateForCard =
        parentTab === 'tomorrow' || isTomorrowSectionPage
          ? shiftDateKey(ctx.window.dateKey, 1)
          : ctx.window.dateKey;
      const dateText = parseFlexibleDateKey(rawCardDate, defaultDateForCard);

      // Strip leading noisy emoji icons (Bet360 prepends ⚽ to Basketball & Tennis leagues)
      const competitionText = (
        card.find('.rw2-league span').text().replace(/\s+/g, ' ').trim() ||
        card.attr('data-fpx-league') ||
        ''
      )
        .replace(/^[\u{1F300}-\u{1FAFF}\u26BD\u26BE\u26F3]\s*/u, '')
        .trim();

      const teams = card
        .find('.rw2-team-name')
        .map((__, t) => $(t).text().trim())
        .get()
        .filter(Boolean);
      const homeTeamText = teams[0] || card.attr('data-fpx-home') || '';
      const awayTeamText = teams[1] || card.attr('data-fpx-away') || '';
      const predictionText =
        card.find('.rw2-pred-value').text().replace(/\s+/g, ' ').trim() ||
        card.attr('data-fpx-pred') ||
        '';
      const oddsText =
        card.find('.rw2-odds-label strong').text().trim() ||
        card.attr('data-fpx-odds') ||
        null;

      // Capture real recon status selectors (.rw2-status-badge, .rw2-result-score) alongside legacy selectors
      const statusTextOnSource =
        card
          .find('.rw2-status-badge, .rw2-result-score, .rw2-score, .rw2-result, .rw2-status')
          .text()
          .replace(/\s+/g, ' ')
          .trim() || null;

      const donutNums = card
        .find('.rw2-donut-text')
        .map((__, d) => Number.parseFloat($(d).text().trim()))
        .get()
        .filter((n) => Number.isFinite(n));
      const probabilities1X2 =
        donutNums.length >= 3
          ? { home: donutNums[0], draw: donutNums[1], away: donutNums[2] }
          : undefined;

      if (!homeTeamText || !awayTeamText || !predictionText) {
        staleOrWrongDateCount++;
        return;
      }

      if (parentTab === 'yesterday') {
        staleOrWrongDateCount++;
        return;
      }

      const detailHref = card.find('a[href*="prediction"], a[href*="match"]').first().attr('href');
      let detailUrl: string | null = null;
      if (detailHref) {
        try {
          detailUrl = new URL(detailHref, ctx.url).toString();
        } catch {
          detailUrl = null;
        }
      }

      let probabilityText: string | null = null;
      if (probabilities1X2) {
        const predLow = predictionText.toLowerCase();
        if (predLow === '1' || predLow === 'home' || predLow === homeTeamText.toLowerCase()) {
          probabilityText = `${probabilities1X2.home}%`;
        } else if (predLow === '2' || predLow === 'away' || predLow === awayTeamText.toLowerCase()) {
          probabilityText = `${probabilities1X2.away}%`;
        } else if (predLow === 'x' || predLow === 'draw') {
          probabilityText = `${probabilities1X2.draw}%`;
        } else if (predLow === '1x') {
          probabilityText = `${Math.min(95, (probabilities1X2.home ?? 0) + (probabilities1X2.draw ?? 0))}%`;
        } else if (predLow === 'x2') {
          probabilityText = `${Math.min(95, (probabilities1X2.away ?? 0) + (probabilities1X2.draw ?? 0))}%`;
        }
      }

      const rawId = crypto
        .createHash('sha1')
        .update(
          `${this.id}|${ctx.url}|${dateText}|${homeTeamText}|${awayTeamText}|${predictionText}|${extractions.length}`
        )
        .digest('hex')
        .slice(0, 16);

      if (detailUrl && (!oddsText || !timeText || !probabilityText)) {
        detailUrlsToFollow.push(detailUrl);
      }

      extractions.push({
        rawId,
        pageUrl: ctx.url,
        sectionLabel: ctx.section.label,
        breadcrumbs,
        rawSportLabel: ctx.section.explicitSport ?? null,
        adapterSectionSport: ctx.section.explicitSport ?? null,
        competitionText,
        homeTeamText,
        awayTeamText,
        dateText,
        timeText,
        isoDateTimeText,
        marketText: ctx.section.categoryType ?? ctx.section.label,
        selectionText: predictionText,
        oddsText,
        probabilityText,
        predictionText,
        sourceConfidence: probabilityText,
        detailUrl,
        statusTextOnSource,
        probabilities1X2,
        extraPayload: {
          tabPanel: parentTab ?? null,
        },
      });
    });

    const nextPageUrls = extractPaginationNextUrls(ctx.html, ctx.url, BASE_URL);

    return {
      extractions,
      nextPageUrls,
      detailUrlsToFollow: Array.from(new Set(detailUrlsToFollow)),
      layoutFingerprint,
      isRestrictedPage: false,
      staleOrWrongDateCount,
    };
  }

  parseDetailPage(ctx: {
    url: string;
    html: string;
    parentExtraction: VerbatimRawExtraction;
    window: ScanWindowBounds;
  }): Partial<VerbatimRawExtraction> {
    const $ = cheerio.load(ctx.html);
    const bodyText = $('body').text().replace(/\s+/g, ' ');
    const oddsMatch = bodyText.match(/(?:odds|price)\s*:?\s*(\d+\.\d{2})/i);
    const probMatch = bodyText.match(/(?:probability|win\s*chance)\s*:?\s*(\d{1,3})%/i);
    const timeMatch = $('time[datetime]').first().attr('datetime') || bodyText.match(/\b(\d{2}:\d{2})\b/)?.[1];

    return {
      oddsText: ctx.parentExtraction.oddsText ?? oddsMatch?.[1] ?? null,
      probabilityText: ctx.parentExtraction.probabilityText ?? (probMatch ? `${probMatch[1]}%` : null),
      isoDateTimeText: ctx.parentExtraction.isoDateTimeText ?? ($('time[datetime]').first().attr('datetime') || null),
      timeText: ctx.parentExtraction.timeText ?? timeMatch ?? null,
    };
  }
}
