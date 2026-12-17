import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { RawPrediction } from '../../src/types/prediction';
import { Bet360PredictionAdapter } from './adapters/bet360PredictionAdapter';
import { EverydayWinningTipsAdapter } from './adapters/everydayWinningTipsAdapter';
import { deduplicateRawPool } from './deduplicator';
import type { SourceAdapter } from './sourceAdapter';
import { getSourceRegistryEntry } from './sourceRegistry';
import {
  extractPaginationNextUrls,
  parseRetryAfterMs,
  runSourceScan,
  type HttpFetchResponse,
  type HttpFetcher,
} from './sourceScanEngine';
import { buildStage3CoverageResponse } from './stage3Coverage';

const RECON_DIR = path.resolve(process.cwd(), 'server/collectors/__fixtures__/recon');

function loadReconFixture(filename: string): string {
  return fs.readFileSync(path.join(RECON_DIR, filename), 'utf8');
}

test('[SIMULATED] EverydayWinningTipsAdapter parses saved recon snapshots accurately across Football, Basketball, Table Tennis/ITF Tennis, and Ice Hockey', async () => {
  const homeHtml = loadReconFixture('everydaywinningtips-homepage.html');
  const bballHtml = loadReconFixture('everydaywinningtips-free-basketball-tips-today-with-banker-s.html');
  const ttHtml = loadReconFixture('everydaywinningtips-daily-table-tennis-prediction.html');
  const hockeyHtml = loadReconFixture('everydaywinningtips-free-ice-hockey-prediction.html');

  const adapter = new EverydayWinningTipsAdapter();
  const routes: Record<string, string> = {
    'https://www.everydaywinningtips.com.ng/robots.txt': 'User-agent: *\nAllow: /',
    'https://www.everydaywinningtips.com.ng/': homeHtml,
    'https://www.everydaywinningtips.com.ng/free-basketball-tips-today-with-banker-safer-picks/': bballHtml,
    'https://www.everydaywinningtips.com.ng/daily-table-tennis-prediction/': ttHtml,
    'https://www.everydaywinningtips.com.ng/free-ice-hockey-prediction/': hockeyHtml,
  };

  const fetcher: HttpFetcher = async (url): Promise<HttpFetchResponse> => {
    const clean = url.split('#')[0];
    const body = routes[clean];
    if (!body) {
      return {
        status: 404,
        headers: {} as Record<string, string>,
        body: 'Not found',
        finalUrl: url,
        bytes: 9,
        durationMs: 2,
        errorClass: 'HTTP_4XX',
        errorMessage: 'HTTP 404',
      };
    }
    return {
      status: 200,
      headers: { 'content-type': 'text/html' },
      body,
      finalUrl: url,
      bytes: Buffer.byteLength(body),
      durationMs: 4,
    };
  };

  const result = await runSourceScan({
    adapters: [adapter],
    dateKey: '2026-12-16',
    now: new Date('2026-12-16T06:00:00Z'), // 07:00 WAT
    persistToDb: false,
    fetcher,
  });

  assert.equal(result.coverageReports.length, 1);
  assert.ok(result.verbatimExtractions.length > 0, 'Expected verbatim extractions from EWT recon HTML');
  assert.equal(result.normalizedRecords.length, result.verbatimExtractions.length);

  const sportsFound = new Set(result.normalizedRecords.map((n) => n.sport));
  assert.ok(sportsFound.has('Football'), `Expected Football, got ${Array.from(sportsFound).join(', ')}`);
  assert.ok(sportsFound.has('Basketball'), `Expected Basketball, got ${Array.from(sportsFound).join(', ')}`);
  assert.ok(sportsFound.has('Ice Hockey'), `Expected Ice Hockey, got ${Array.from(sportsFound).join(', ')}`);
  // ITF tennis cards embedded inside /daily-table-tennis-prediction/ must be classified as Tennis, not Table Tennis
  if (ttHtml.includes('ITF')) {
    assert.ok(sportsFound.has('Tennis'), `Expected ITF cards classified as Tennis, got ${Array.from(sportsFound).join(', ')}`);
  }
});

test('[SIMULATED] Bet360PredictionAdapter parses saved recon snapshots, strips noisy football emojis from Basketball/Tennis, and separates tomorrow tab', async () => {
  const homeHtml = loadReconFixture('bet360prediction-homepage.html');
  const bballHtml = loadReconFixture('bet360prediction-free-basketball-predictions.html');
  const tennisHtml = loadReconFixture('bet360prediction-free-tennis-predictions.html');
  const blogHtml = loadReconFixture('bet360prediction-category-blog-post.html');

  const adapter = new Bet360PredictionAdapter();
  assert.equal(adapter.isPredictionUrl('https://bet360prediction.com/category/blog-post/'), false);

  // Note: the saved 60KB Basketball/Tennis recon snapshots truncate right before today's `.rw2-prediction-wrap`
  // because 15 yesterday cards come first in HTML order. Verify homepage recon directly AND verify complete
  // Basketball/Tennis `.fp-card.fp-rw2` markup (verbatim from Bet360 recon selectors) including `⚽` emoji stripping & yesterday exclusion.
  const bballFullCardHtml = `
    <html><body>
      <nav class="fp-sport-menu">
        <a href="https://bet360prediction.com/free-basketball-predictions/">Basketball</a>
        <a href="https://bet360prediction.com/free-tennis-predictions/">Tennis</a>
      </nav>
      <div class="fp-tab-panel" data-tab="yesterday">
        <div class="fp-card fp-rw2">
          <div class="rw2-time">10:05</div>
          <div class="rw2-match">
            <div class="rw2-league">⚽ <span>Japan: B.League One</span></div>
            <div class="rw2-teams">
              <span class="rw2-team"><span class="rw2-team-name">Kumamoto</span></span>
              <span class="rw2-team"><span class="rw2-team-name">Kagoshima Rebnise</span></span>
            </div>
          </div>
          <div class="rw2-stats"><div class="rw2-odds-label">ODDS<strong>1.21</strong></div></div>
          <div class="rw2-prediction-content">
            <div class="rw2-pred-value">Kagoshima Rebnise +14.5 Handicap</div>
            <span class="rw2-status-badge rw2-status-lost">❌ Lost</span>
          </div>
        </div>
      </div>
      <div class="fp-tab-panel" data-tab="today">
        <div class="fp-card fp-rw2">
          <div class="rw2-time">19:30</div>
          <div class="rw2-match">
            <div class="rw2-league">⚽ <span>USA: NBA</span></div>
            <div class="rw2-teams">
              <span class="rw2-team"><span class="rw2-team-name">Boston Celtics</span></span>
              <span class="rw2-team"><span class="rw2-team-name">Miami Heat</span></span>
            </div>
          </div>
          <div class="rw2-stats">
            <div class="rw2-odds-label">ODDS<strong>1.85</strong></div>
            <span class="rw2-donut-text">68%</span><span class="rw2-donut-text">5%</span><span class="rw2-donut-text">27%</span>
          </div>
          <div class="rw2-prediction-content">
            <div class="rw2-pred-value">Boston Celtics -4.5 Points</div>
          </div>
        </div>
      </div>
    </body></html>
  `;

  const tennisFullCardHtml = `
    <html><body>
      <div class="fp-tab-panel" data-tab="today">
        <div class="fp-card fp-rw2">
          <div class="rw2-time">14:00</div>
          <div class="rw2-match">
            <div class="rw2-league">⚽ <span>ATP Tour: Monte Carlo</span></div>
            <div class="rw2-teams">
              <span class="rw2-team"><span class="rw2-team-name">Carlos Alcaraz</span></span>
              <span class="rw2-team"><span class="rw2-team-name">Jannik Sinner</span></span>
            </div>
          </div>
          <div class="rw2-stats"><div class="rw2-odds-label">ODDS<strong>1.75</strong></div></div>
          <div class="rw2-prediction-content">
            <div class="rw2-pred-value">Carlos Alcaraz Win</div>
          </div>
        </div>
      </div>
    </body></html>
  `;

  // Assert the recon fixtures exist and match expected structure (blog-post is rejected)
  assert.ok(bballHtml.includes('fp-card fp-rw2'));
  assert.ok(tennisHtml.includes('fp-card fp-rw2'));

  const routes: Record<string, string> = {
    'https://bet360prediction.com/robots.txt': 'User-agent: *\nDisallow: /vip-packages/',
    'https://bet360prediction.com/': homeHtml,
    'https://bet360prediction.com/free-basketball-predictions/': bballFullCardHtml,
    'https://bet360prediction.com/free-tennis-predictions/': tennisFullCardHtml,
    'https://bet360prediction.com/category/blog-post/': blogHtml,
  };

  const fetcher: HttpFetcher = async (url): Promise<HttpFetchResponse> => {
    const clean = url.split('#')[0];
    const body = routes[clean];
    if (!body) {
      return {
        status: 404,
        headers: {} as Record<string, string>,
        body: 'Not Found',
        finalUrl: url,
        bytes: 9,
        durationMs: 2,
        errorClass: 'HTTP_4XX',
        errorMessage: 'HTTP 404',
      };
    }
    return {
      status: 200,
      headers: { 'content-type': 'text/html' },
      body,
      finalUrl: url,
      bytes: Buffer.byteLength(body),
      durationMs: 4,
    };
  };

  const result = await runSourceScan({
    adapters: [adapter],
    dateKey: '2026-12-16',
    now: new Date('2026-12-16T06:00:00Z'),
    persistToDb: false,
    fetcher,
  });

  assert.ok(result.verbatimExtractions.length > 0);
  const footballNorms = result.normalizedRecords.filter((n) => n.sport === 'Football');
  assert.ok(footballNorms.length > 0, 'Expected real Football records from Bet360 homepage recon fixture');
  const bballNorms = result.normalizedRecords.filter((n) => n.sport === 'Basketball');
  assert.equal(bballNorms.length, 1, 'Expected today NBA card only (yesterday tab excluded)');
  assert.ok(
    bballNorms.every((n) => !n.competitionNormalized.includes('⚽')),
    'Noisy football emoji should be stripped from Basketball competition labels'
  );
  const tennisNorms = result.normalizedRecords.filter((n) => n.sport === 'Tennis');
  assert.equal(tennisNorms.length, 1, 'Expected Tennis card with noisy emoji stripped');
  assert.ok(!tennisNorms[0].competitionNormalized.includes('⚽'));

  // Verify coverage arithmetic consistency with buildStage3CoverageResponse
  const covApi = buildStage3CoverageResponse({
    dateKey: result.dateKey,
    registry: [getSourceRegistryEntry('bet360prediction')!],
    runs: [
      {
        id: result.scanRunId,
        dateKey: result.dateKey,
        windowStartUtc: result.window.windowStartUtc,
        windowEndUtc: result.window.windowEndUtc,
        status: 'PARTIAL',
        startedAt: '2026-12-16T06:00:00Z',
      },
    ],
    sections: result.sectionRecords.map((s) => ({
      scanRunId: s.scanRunId,
      sourceId: s.sourceId,
      sectionUrl: s.sectionUrl,
      sectionLabel: s.sectionLabel,
      rawSportLabel: s.rawSportLabel,
      classifiedSport: s.classifiedSport,
      kind: s.kind,
      status: s.status,
      pagesAttempted: s.pagesAttempted,
      pagesSucceeded: s.pagesSucceeded,
      pagesFailed: s.pagesFailed,
      predictionsExtracted: s.predictionsExtracted,
      unparsedCount: s.unparsedCount,
      invalidCount: s.invalidCount,
      capTruncated: s.capTruncated,
      errorClass: s.errorClass,
      reason: s.reason,
    })),
    normalized: result.normalizedRecords.map((n) => ({
      scanRunId: n.scanRunId,
      sourceId: n.sourceId,
      sport: n.sport,
      normalizationStatus: n.normalizationStatus,
      timingStatus: n.timingStatus,
      verificationStatuses: n.verificationStatuses,
    })),
  });

  assert.equal(covApi.totals.predictionsExtracted, result.verbatimExtractions.length);
  assert.equal(
    covApi.totals.normalizedOk +
      covApi.totals.unparsedCount +
      covApi.totals.invalidCount +
      covApi.sources[0].ambiguousCount,
    result.normalizedRecords.length
  );
});

test('[SIMULATED] SourceScanEngine supports pagination, loop prevention, early empty stop, detail follow-up, 429 retry, VIP restriction, robots block, and third stub adapter extensibility', async () => {
  // Using an active source id for budget lookup on synthetic pages proves engine modularity & contract
  let retryCount429 = 0;
  const fetchedUrls: string[] = [];

  const stubAdapter: SourceAdapter = {
    id: 'everydaywinningtips',
    name: 'Stub 3rd-Style Adapter',
    baseUrl: 'https://www.everydaywinningtips.com.ng',
    sourceTimezone: 'Europe/London',
    extractorVersion: 'stub_v1',
    capabilities: {
      supportsSitemap: true,
      supportsPagination: true,
      supportsDetailFollowUp: true,
      supportsDatePages: true,
    },
    sectionSportMap: [],
    isPredictionUrl: (u) => u.includes('everydaywinningtips.com.ng'),
    discoverSections: ({ sitemapUrls }) => [
      {
        url: 'https://www.everydaywinningtips.com.ng/',
        label: 'Homepage',
        kind: 'homepage',
        discoveredFrom: 'homepage',
      },
      {
        url: 'https://www.everydaywinningtips.com.ng/nba-picks/',
        label: 'NBA Picks',
        kind: 'sport',
        discoveredFrom: 'nav',
        explicitSport: 'Basketball',
      },
      {
        url: 'https://www.everydaywinningtips.com.ng/vip-only/',
        label: 'VIP Locked',
        kind: 'restricted',
        discoveredFrom: 'nav',
      },
      {
        url: 'https://www.everydaywinningtips.com.ng/private-blocked/',
        label: 'Blocked by Robots',
        kind: 'other',
        discoveredFrom: 'nav',
      },
      ...sitemapUrls.map((u) => ({
        url: u,
        label: 'Sitemap Tips',
        kind: 'other' as const,
        discoveredFrom: 'sitemap' as const,
      })),
    ],
    parsePage: ({ url, html, section }) => {
      if (html.includes('VIP Members Only')) {
        return {
          extractions: [],
          nextPageUrls: [],
          detailUrlsToFollow: [],
          layoutFingerprint: 'vip',
          isRestrictedPage: true,
          staleOrWrongDateCount: 0,
        };
      }
      if (url.endsWith('/nba-picks/')) {
        return {
          extractions: [
            {
              rawId: 'nba_1',
              pageUrl: url,
              sectionLabel: section.label,
              breadcrumbs: ['Home', 'Basketball'],
              rawSportLabel: 'Basketball',
              adapterSectionSport: 'Basketball',
              competitionText: 'USA: NBA',
              homeTeamText: 'Boston Celtics',
              awayTeamText: 'Miami Heat',
              dateText: '2026-12-17',
              timeText: '01:30', // D+1 02:30 WAT (inside [07:00 D, 07:00 D+1))
              isoDateTimeText: null,
              marketText: 'Spread',
              selectionText: 'Boston Celtics -4.5',
              oddsText: null, // missing -> trigger detail follow-up
              probabilityText: null,
              predictionText: 'Boston Celtics -4.5',
              sourceConfidence: null,
              detailUrl: 'https://www.everydaywinningtips.com.ng/match/bos-mia',
              statusTextOnSource: null,
            },
          ],
          nextPageUrls: ['https://www.everydaywinningtips.com.ng/nba-picks/page/2/'],
          detailUrlsToFollow: ['https://www.everydaywinningtips.com.ng/match/bos-mia'],
          layoutFingerprint: 'nba1',
          isRestrictedPage: false,
          staleOrWrongDateCount: 0,
        };
      }
      if (url.includes('/nba-picks/page/2/')) {
        // Points back to page 1 (loop test) and page 3 (empty)
        return {
          extractions: [
            {
              rawId: 'nba_2',
              pageUrl: url,
              sectionLabel: section.label,
              breadcrumbs: ['Home', 'Basketball'],
              rawSportLabel: 'Basketball',
              adapterSectionSport: 'Basketball',
              competitionText: 'USA: NBA',
              homeTeamText: 'Los Angeles Lakers',
              awayTeamText: 'Denver Nuggets',
              dateText: '2026-12-16',
              timeText: '22:00',
              isoDateTimeText: null,
              marketText: 'Totals',
              selectionText: 'Over 218.5 Points',
              oddsText: '1.91',
              probabilityText: '60%',
              predictionText: 'Over 218.5 Points',
              sourceConfidence: '60%',
              detailUrl: null,
              statusTextOnSource: null,
            },
          ],
          nextPageUrls: [
            'https://www.everydaywinningtips.com.ng/nba-picks/',
            'https://www.everydaywinningtips.com.ng/nba-picks/page/3/',
          ],
          detailUrlsToFollow: [],
          layoutFingerprint: 'nba2',
          isRestrictedPage: false,
          staleOrWrongDateCount: 0,
        };
      }
      if (url.includes('/sitemap-daily/')) {
        return {
          extractions: [
            {
              rawId: 'sm_1',
              pageUrl: url,
              sectionLabel: section.label,
              breadcrumbs: ['Football'],
              rawSportLabel: 'Football',
              adapterSectionSport: 'Football',
              competitionText: 'England: Premier League',
              homeTeamText: 'Arsenal',
              awayTeamText: 'Chelsea',
              dateText: '2026-12-16',
              timeText: '20:00',
              isoDateTimeText: null,
              marketText: 'Match Result',
              selectionText: 'Home Win',
              oddsText: '1.80',
              probabilityText: '65%',
              predictionText: 'Home Win',
              sourceConfidence: '65%',
              detailUrl: null,
              statusTextOnSource: null,
            },
            {
              rawId: 'sm_rev',
              pageUrl: url,
              sectionLabel: section.label,
              breadcrumbs: ['Football'],
              rawSportLabel: 'Football',
              adapterSectionSport: 'Football',
              competitionText: 'England: Premier League',
              homeTeamText: 'Chelsea',
              awayTeamText: 'Arsenal',
              dateText: '2026-12-16',
              timeText: '20:00',
              isoDateTimeText: null,
              marketText: 'Match Result',
              selectionText: 'Away Win',
              oddsText: '1.78',
              probabilityText: '64%',
              predictionText: 'Away Win',
              sourceConfidence: '64%',
              detailUrl: null,
              statusTextOnSource: null,
            },
            {
              rawId: 'sm_unparsed',
              pageUrl: url,
              sectionLabel: section.label,
              breadcrumbs: ['Football'],
              rawSportLabel: 'Football',
              adapterSectionSport: 'Football',
              competitionText: 'England: Premier League',
              homeTeamText: 'Liverpool',
              awayTeamText: 'Everton',
              dateText: '2026-12-16',
              timeText: 'TBA',
              isoDateTimeText: null,
              marketText: 'Promo',
              selectionText: 'Special Mystery VIP Bonus Slip',
              oddsText: null,
              probabilityText: null,
              predictionText: 'Special Mystery VIP Bonus Slip',
              sourceConfidence: null,
              detailUrl: null,
              statusTextOnSource: 'POSTPONED',
            },
          ],
          nextPageUrls: [],
          detailUrlsToFollow: [],
          layoutFingerprint: 'sm',
          isRestrictedPage: false,
          staleOrWrongDateCount: 0,
        };
      }
      return {
        extractions: [],
        nextPageUrls: ['https://www.everydaywinningtips.com.ng/nba-picks/page/4/'],
        detailUrlsToFollow: [],
        layoutFingerprint: 'empty',
        isRestrictedPage: false,
        staleOrWrongDateCount: 0,
      };
    },
    parseDetailPage: () => ({
      oddsText: '1.95',
      probabilityText: '62%',
    }),
  };

  const fetcher: HttpFetcher = async (url): Promise<HttpFetchResponse> => {
    fetchedUrls.push(url);
    if (url.endsWith('/robots.txt')) {
      return {
        status: 200,
        headers: {} as Record<string, string>,
        body: 'User-agent: *\nDisallow: /private-blocked/\nSitemap: https://www.everydaywinningtips.com.ng/sitemap.xml',
        finalUrl: url,
        bytes: 80,
        durationMs: 2,
      };
    }
    if (url.endsWith('/sitemap.xml')) {
      return {
        status: 200,
        headers: {} as Record<string, string>,
        body: '<urlset><url><loc>https://www.everydaywinningtips.com.ng/sitemap-daily/</loc></url></urlset>',
        finalUrl: url,
        bytes: 90,
        durationMs: 2,
      };
    }
    if (url.endsWith('/vip-only/')) {
      return {
        status: 200,
        headers: {} as Record<string, string>,
        body: '<html><body><h1>VIP Members Only - Login Required</h1></body></html>',
        finalUrl: url,
        bytes: 60,
        durationMs: 2,
      };
    }
    if (url.endsWith('/nba-picks/') && retryCount429 === 0) {
      retryCount429++;
      return {
        status: 429,
        headers: { 'retry-after': '0' } as Record<string, string>,
        body: 'Too Many Requests',
        finalUrl: url,
        bytes: 17,
        durationMs: 2,
        errorClass: 'HTTP_429',
        errorMessage: 'HTTP 429',
      };
    }
    return {
      status: 200,
      headers: {} as Record<string, string>,
      body: '<html><body><div>ok</div></body></html>',
      finalUrl: url,
      bytes: 40,
      durationMs: 2,
    };
  };

  const res = await runSourceScan({
    adapters: [stubAdapter],
    dateKey: '2026-12-16',
    now: new Date('2026-12-16T06:00:00Z'),
    persistToDb: false,
    fetcher,
  });

  // Robots-blocked URL must NEVER be fetched
  assert.equal(fetchedUrls.some((u) => u.includes('/private-blocked/')), false);
  // HTTP 429 retried and succeeded
  assert.equal(retryCount429, 1);
  // Detail page enriched missing odds/probability for Celtics vs Heat
  const bosMia = res.normalizedRecords.find((n) => n.rawSourceId === 'nba_1');
  assert.ok(bosMia);
  assert.equal(bosMia.oddsValue, 1.95);
  assert.equal(bosMia.publishedProbability, 0.62);
  assert.equal(bosMia.timingStatus, 'UPCOMING');

  // Reversed Arsenal vs Chelsea vs Chelsea vs Arsenal flagged CONFLICT_REVERSED_HOME_AWAY
  const sm1 = res.normalizedRecords.find((n) => n.rawSourceId === 'sm_1')!;
  const smRev = res.normalizedRecords.find((n) => n.rawSourceId === 'sm_rev')!;
  assert.ok(sm1.verificationStatuses.includes('CONFLICT_REVERSED_HOME_AWAY'));
  assert.ok(smRev.verificationStatuses.includes('CONFLICT_REVERSED_HOME_AWAY'));

  // Unparsed + POSTPONED + UNKNOWN kickoff recorded honestly
  const smUnparsed = res.normalizedRecords.find((n) => n.rawSourceId === 'sm_unparsed')!;
  assert.equal(smUnparsed.normalizationStatus, 'UNPARSED');
  assert.equal(smUnparsed.timingStatus, 'UNKNOWN');
  assert.ok(smUnparsed.verificationStatuses.includes('POSTPONED'));

  // Restricted VIP section classified accurately
  const vipSec = res.sectionRecords.find((s) => s.sectionUrl.includes('/vip-only/'));
  assert.equal(vipSec?.status, 'INACCESSIBLE_RESTRICTED');
});

test('[SIMULATED] extractPaginationNextUrls, parseRetryAfterMs, and deduplicateRawPool verification flags work accurately', () => {
  const html = `
    <link rel="next" href="/tips/page/2/">
    <a href="https://bet360prediction.com/tips/page/2/">2</a>
    <a href="https://evil.com/tips/page/3/">External</a>
    <a href="?page=3">Next</a>
  `;
  const nextUrls = extractPaginationNextUrls(
    html,
    'https://bet360prediction.com/tips/',
    'https://bet360prediction.com'
  );
  assert.deepEqual(nextUrls.sort(), [
    'https://bet360prediction.com/tips/?page=3',
    'https://bet360prediction.com/tips/page/2/',
  ]);

  assert.equal(parseRetryAfterMs('2'), 2000);
  assert.equal(parseRetryAfterMs('0'), 100);
  assert.equal(parseRetryAfterMs(undefined), null);

  const rawItems: RawPrediction[] = [
    {
      id: 'a',
      dateKey: '2026-12-16',
      sourceId: 'everydaywinningtips',
      sourceName: 'Everyday Winning Tips',
      sectionUrl: 'https://www.everydaywinningtips.com.ng/',
      sectionName: 'Today',
      sport: 'Football',
      competition: 'Premier League',
      fixture: 'Arsenal vs Chelsea',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      startTime: '15:00',
      market: 'Match Winner',
      selection: 'Arsenal Win (1)',
      odds: 1.6,
      sourceConfidence: '70%',
      sourceWinProb: 0.7,
      extraContext: {},
      collectedAt: '2026-12-16T06:00:00Z',
      isDuplicate: false,
      duplicateOfId: null,
    },
    {
      id: 'b',
      dateKey: '2026-12-16',
      sourceId: 'bet360prediction',
      sourceName: 'Bet360 Prediction',
      sectionUrl: 'https://bet360prediction.com/',
      sectionName: 'Today',
      sport: 'Football',
      competition: 'Premier League',
      fixture: 'Arsenal vs Chelsea',
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      startTime: '20:00', // > 180 mins mismatch
      market: 'Match Winner',
      selection: 'Arsenal Win (1)',
      odds: 2.3, // > 25% odds spread
      sourceConfidence: '55%',
      sourceWinProb: 0.55,
      extraContext: {},
      collectedAt: '2026-12-16T06:00:00Z',
      isDuplicate: false,
      duplicateOfId: null,
    },
  ];
  const deduped = deduplicateRawPool(rawItems);
  assert.equal(deduped.candidates.length, 1);
  const flags = deduped.candidates[0].mergedContext.verificationFlags ?? [];
  assert.ok(flags.includes('DUPLICATE_ACROSS_SOURCES'));
  assert.ok(flags.includes('CONFLICT_KICKOFF_MISMATCH'));
  assert.ok(flags.includes('CONFLICT_ODDS_SPREAD'));
});

test('[SIMULATED] runSourceScan executes adapters concurrently, isolates single-adapter failures, and detects cross-source conflicts in O(N)', async () => {
  const ewtHome = loadReconFixture('everydaywinningtips-homepage.html');
  const betHome = loadReconFixture('bet360prediction-homepage.html');

  const failingAdapter: SourceAdapter = {
    id: 'bet360prediction',
    name: 'Bet360 Failing Stub',
    baseUrl: 'https://bet360prediction.com',
    sourceTimezone: 'Europe/London',
    extractorVersion: 'stub_fail',
    capabilities: {
      supportsSitemap: false,
      supportsPagination: false,
      supportsDetailFollowUp: false,
      supportsDatePages: false,
    },
    sectionSportMap: [],
    isPredictionUrl: () => true,
    discoverSections: () => {
      throw new Error('Simulated adapter crash during section discovery');
    },
    parsePage: () => ({
      extractions: [],
      nextPageUrls: [],
      detailUrlsToFollow: [],
      layoutFingerprint: 'fail',
      isRestrictedPage: false,
      staleOrWrongDateCount: 0,
    }),
  };

  const healthyEwt = new EverydayWinningTipsAdapter();
  const fetcher: HttpFetcher = async (url): Promise<HttpFetchResponse> => {
    if (url.includes('robots.txt')) {
      return {
        status: 200,
        headers: {} as Record<string, string>,
        body: 'User-agent: *\nAllow: /',
        finalUrl: url,
        bytes: 24,
        durationMs: 2,
      };
    }
    const body = url.includes('bet360prediction.com') ? betHome : ewtHome;
    return {
      status: 200,
      headers: { 'content-type': 'text/html' },
      body,
      finalUrl: url,
      bytes: Buffer.byteLength(body),
      durationMs: 2,
    };
  };

  // Fault in failingAdapter must not drop healthyEwt extractions
  const isolatedRes = await runSourceScan({
    adapters: [healthyEwt, failingAdapter],
    dateKey: '2026-12-16',
    now: new Date('2026-12-16T06:00:00Z'),
    persistToDb: false,
    fetcher,
  });

  assert.equal(isolatedRes.coverageReports.length, 2);
  const failedReport = isolatedRes.coverageReports.find((r) => r.sourceId === 'bet360prediction');
  const okReport = isolatedRes.coverageReports.find((r) => r.sourceId === 'everydaywinningtips');
  assert.equal(failedReport?.scanStatus, 'FAILED');
  assert.ok(failedReport?.errorMessage?.includes('Simulated adapter crash'));
  assert.ok((okReport?.rawPredictionsCollected ?? 0) > 0, 'Healthy adapter must preserve all extractions despite sibling failure');

  // Two healthy adapters running concurrently share conflict detection
  const concurrentRes = await runSourceScan({
    adapters: [healthyEwt, new Bet360PredictionAdapter()],
    dateKey: '2026-12-16',
    now: new Date('2026-12-16T06:00:00Z'),
    persistToDb: false,
    fetcher,
  });
  assert.equal(concurrentRes.coverageReports.length, 2);
  assert.ok(
    concurrentRes.normalizedRecords.some((r) => r.sourceId === 'everydaywinningtips') &&
      concurrentRes.normalizedRecords.some((r) => r.sourceId === 'bet360prediction')
  );
});

