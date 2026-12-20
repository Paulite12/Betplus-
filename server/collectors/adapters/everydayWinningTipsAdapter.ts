import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import type { ScanWindowBounds } from '../../logic/timeWindow';
import { normalizeKickoffAndTiming } from '../../logic/timeWindow';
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

const BASE_URL = 'https://www.everydaywinningtips.com.ng';

const NON_PREDICTION_SLUGS = [
  '/contact-us',
  '/about-us',
  '/disclaimer',
  '/privacy-policy',
  '/term-and-condition',
  '/terms-and-conditions',
  '/category/news',
  '/category/casino-game-guide',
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
  '/category/',
  '/vip',
  '/login',
];

const SECTION_SPORT_MAP: ReadonlyArray<{ pattern: RegExp; sport: string }> = [
  { pattern: /\/free-basketball-tips/i, sport: 'Basketball' },
  { pattern: /\/free-ice-hockey-prediction/i, sport: 'Ice Hockey' },
  { pattern: /\/daily-table-tennis-prediction/i, sport: 'Table Tennis' },
  { pattern: /\/(tennis|wta|atp)/i, sport: 'Tennis' },
  { pattern: /\/(volleyball)/i, sport: 'Volleyball' },
  { pattern: /\/(handball)/i, sport: 'Handball' },
  { pattern: /\/(baseball)/i, sport: 'Baseball' },
  { pattern: /\/(rugby)/i, sport: 'Rugby' },
  { pattern: /\/(esports)/i, sport: 'Esports' },
];

function classifySectionKind(url: string): SectionDescriptor['kind'] {
  const path = new URL(url).pathname.toLowerCase();
  if (path === '/' || path === '') return 'homepage';
  if (path.includes('/vip') || path.includes('/login')) return 'restricted';
  if (path.includes('/category/')) return 'category';
  if (SECTION_SPORT_MAP.some((m) => m.pattern.test(path))) return 'sport';
  if (/today|tomorrow|yesterday/i.test(path)) return 'date_page';
  return 'other';
}

function matchSectionSport(url: string): string | null {
  for (const entry of SECTION_SPORT_MAP) {
    if (entry.pattern.test(url)) return entry.sport;
  }
  return null;
}

export class EverydayWinningTipsAdapter implements SourceAdapter {
  readonly id = 'everydaywinningtips' as const;
  readonly name = 'Everyday Winning Tips';
  readonly baseUrl = BASE_URL;
  readonly sourceTimezone = 'Africa/Lagos';
  readonly extractorVersion = 'everydaywinningtips_v3';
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
      if (!u.hostname.toLowerCase().includes('everydaywinningtips.com.ng')) return false;
      const path = u.pathname.toLowerCase();
      if (path === '/' || path === '') return true;
      if (isNonContentAssetPath(path)) return false;
      if (NON_PREDICTION_SLUGS.some((slug) => path.includes(slug))) return false;
      return PREDICTION_URL_HINTS.some((hint) => path.includes(hint));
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

    addSection(`${BASE_URL}/`, 'Homepage Daily Tips', 'homepage');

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
        // ignore malformed href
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
      'article.fp-prediction-card',
      '.fp-tab-panel',
      '.fp-sport-menu a',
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

    // Scan active tabs ("today" & "tomorrow", plus untabbed cards) so 00:00-06:59 WAT D+1 events are included
    const cards = $('article.fp-prediction-card, article.fpx-card').filter((_, el) => {
      const parentTab = $(el).closest('.fp-tab-panel').attr('data-tab');
      return !parentTab || parentTab === 'today' || parentTab === 'tomorrow';
    });

    const extractions: VerbatimRawExtraction[] = [];
    const detailUrlsToFollow: string[] = [];
    let staleOrWrongDateCount = 0;

    cards.each((_, el) => {
      const card = $(el);
      const homeTeamText = (
        card.attr('data-fpx-home') || card.find('.fpx-team-name').first().text()
      ).trim();
      const awayTeamText = (
        card.attr('data-fpx-away') || card.find('.fpx-team-name').last().text()
      ).trim();
      const competitionText = (
        card.attr('data-fpx-league') || card.find('.fpx-league').text()
      )
        .replace(/\s+/g, ' ')
        .trim();
      const predictionText = (
        card.attr('data-fpx-pred') ||
        card.find('.fpx-pred-val, .fp-prediction-text').text()
      )
        .replace(/\s+/g, ' ')
        .trim();
      const oddsText = (card.attr('data-fpx-odds') || '').trim() || null;

      const timeEl = card.find('time[datetime], .fpx-time').first();
      const isoDateTimeText = card.find('time[datetime]').first().attr('datetime')?.trim() || null;
      const rawTimeAttr = card.attr('data-fpx-time')?.trim();
      const timeText =
        rawTimeAttr ||
        timeEl.text().replace(/\s+/g, ' ').trim() ||
        null;

      const rawCardDate = (
        card.attr('data-fpx-date') ||
        isoDateTimeText?.slice(0, 10) ||
        ''
      ).trim();
      const dateText = rawCardDate
        ? parseFlexibleDateKey(rawCardDate, ctx.window.dateKey)
        : ctx.window.dateKey;

      const detailHref = card.find('a.fpx-detail-link, a.fp-card-link, a[href*="match"]').first().attr('href');
      let detailUrl: string | null = null;
      if (detailHref) {
        try {
          detailUrl = new URL(detailHref, ctx.url).toString();
        } catch {
          detailUrl = null;
        }
      }

      if (!homeTeamText || !awayTeamText || !predictionText) {
        staleOrWrongDateCount++;
        return;
      }

      const timing = normalizeKickoffAndTiming({
        dateText,
        timeText,
        isoDateTimeText,
        sourceTimezone: this.sourceTimezone,
        window: ctx.window,
      });

      // Track non-window dates cleanly in staleOrWrongDateCount while still extracting card for audit transparency
      if (timing.inWindow === false && dateText !== ctx.window.dateKey) {
        staleOrWrongDateCount++;
      }

      const cardText = card.text().replace(/\s+/g, ' ').trim();
      const winChanceMatch = cardText.match(/Win chance\s*(\d{1,3})%/i);
      const probabilityText = winChanceMatch ? `${winChanceMatch[1]}%` : null;
      const confMatch = cardText.match(
        /Confidence\s*(Very high|High|Medium|Moderate|Low|Risky)/i
      );
      const sourceConfidence = confMatch ? confMatch[1] : null;
      const statusTextOnSource = card
        .find('.fpx-status, .fp-status-badge')
        .text()
        .replace(/\s+/g, ' ')
        .trim() || null;

      const formItems: string[] = [];
      card.find('.fpx-form span, .fpx-form-badge').each((__, fEl) => {
        const t = $(fEl).text().trim();
        if (/^[WDL]$/i.test(t)) formItems.push(t.toUpperCase());
      });
      const homeForm = formItems.length >= 10 ? formItems.slice(0, 5) : undefined;
      const awayForm = formItems.length >= 10 ? formItems.slice(5, 10) : undefined;

      // EWT's /daily-table-tennis-prediction/ page often embeds ITF Tennis cards under "Tennis" nav label.
      // Let explicit ITF/ATP/WTA competitions avoid forcing Table Tennis via adapterSectionSport.
      let adapterSectionSport = ctx.section.explicitSport ?? null;
      if (
        adapterSectionSport === 'Table Tennis' &&
        /\b(itf|atp|wta|wimbledon|roland garros|australian open|us open|challenger\s+(?:men|women)\s*-\s*(?:singles|doubles))\b/i.test(
          competitionText
        )
      ) {
        adapterSectionSport = null;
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
        rawSportLabel: adapterSectionSport,
        adapterSectionSport,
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
        sourceConfidence,
        detailUrl,
        statusTextOnSource,
        homeForm,
        awayForm,
        extraPayload: {
          dataFpxId: card.attr('data-fpx-id') ?? null,
          tabPanel: card.closest('.fp-tab-panel').attr('data-tab') ?? null,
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
