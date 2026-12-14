import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRobotsBlockedCoverage,
  buildUnscannedSectionAudits,
  crawlLinkedPredictionSections,
  humanizeSectionLabel,
  isNonContentAssetPath,
  isPathAllowedByRobots,
  parseRobotsTxt,
} from './httpClient';

function makeInitialPage(html: string) {
  return [
    {
      sec: {
        url: 'https://example.com/',
        label: 'Homepage',
        from: 'homepage' as const,
      },
      pageRes: {
        status: 200,
        html,
        finalUrl: 'https://example.com/',
      },
      blockedRobots: false,
    },
  ];
}

test('bounded section crawl marks coverage partial when the section cap is reached', async () => {
  const result = await crawlLinkedPredictionSections(makeInitialPage(
    '<a href="/predictions/page/2">Page 2</a>'
  ), {
    baseUrl: 'https://example.com',
    robots: { allow: [], disallow: [], sitemaps: [] },
    isPredictionLink: (url) => url.includes('/predictions'),
    maxDepth: 1,
    maxSections: 1,
  });

  assert.equal(result.limitReached, true);
  assert.equal(result.pageResults.length, 1);
  assert.equal(result.unscannedSections.length, 1);
  assert.equal(result.unscannedSections[0].url, 'https://example.com/predictions/page/2');
});

test('bounded section crawl respects robots.txt and ignores off-site links', async () => {
  const result = await crawlLinkedPredictionSections(makeInitialPage(
    '<a href="/predictions/handball">Handball</a><a href="https://other.example/predictions">Other site</a>'
  ), {
    baseUrl: 'https://example.com',
    robots: { allow: [], disallow: ['/predictions'], sitemaps: [] },
    isPredictionLink: (url) => url.includes('/predictions'),
    maxDepth: 1,
    maxSections: 10,
  });

  assert.equal(result.limitReached, false);
  assert.equal(result.pageResults.length, 2);
  assert.equal(result.pageResults[1].blockedRobots, true);
  assert.equal(result.pageResults[1].sec.url, 'https://example.com/predictions/handball');
});

test('bounded section crawl reports partial coverage when deeper links remain beyond its depth limit', async () => {
  const result = await crawlLinkedPredictionSections(makeInitialPage(
    '<a href="/predictions/page/2">Page 2</a>'
  ), {
    baseUrl: 'https://example.com',
    robots: { allow: [], disallow: [], sitemaps: [] },
    isPredictionLink: (url) => url.includes('/predictions'),
    maxDepth: 1,
    maxSections: 10,
    fetchPage: async (url) => ({
      status: 200,
      html: '<a href="/predictions/page/3">Page 3</a>',
      finalUrl: url,
    }),
  });

  assert.equal(result.pageResults.length, 2);
  assert.equal(result.limitReached, true);
  assert.equal(result.unscannedSections.length, 1);
  assert.equal(result.unscannedSections[0].url, 'https://example.com/predictions/page/3');

  const unscannedAudits = buildUnscannedSectionAudits(result.unscannedSections, () => ({
    sportHint: 'Football',
    categoryType: 'Daily Predictions',
  }));
  assert.equal(unscannedAudits.length, 1);
  assert.equal(unscannedAudits[0].status, 'UNSCANNED');
});

test('robots-blocked homepage produces an explicit failed coverage record without pretending it was scanned', () => {
  const coverage = buildRobotsBlockedCoverage(
    'everydaywinningtips',
    'Everyday Winning Tips',
    'https://example.com'
  );

  assert.equal(coverage.robotsAllowed, false);
  assert.equal(coverage.scanStatus, 'FAILED');
  assert.equal(coverage.sectionsDiscovered, 1);
  assert.equal(coverage.sectionsScanned, 0);
  assert.equal(coverage.sections[0].status, 'BLOCKED_ROBOTS');
});

test('robots parser applies the matching bot group and the longest allow exception', () => {
  const rules = parseRobotsTxt(
    'User-agent: *\nDisallow: /private\n\nUser-agent: AegisQuantSportsBot\nDisallow: /predictions\nAllow: /predictions/public'
  );

  assert.equal(isPathAllowedByRobots('https://example.com/private/page', rules), true, 'a matching bot-specific group overrides the wildcard group');
  assert.equal(isPathAllowedByRobots('https://example.com/predictions/private', rules), false);
  assert.equal(isPathAllowedByRobots('https://example.com/predictions/public/today', rules), true);
  assert.equal(isPathAllowedByRobots('https://example.com/public', rules), true);
  const wildcardRules = parseRobotsTxt('User-agent: *\nDisallow: /private');
  assert.equal(isPathAllowedByRobots('https://example.com/private/page', wildcardRules), false);
});

test('isNonContentAssetPath skips images, wp-content, and RSS feeds; humanizeSectionLabel cleans image-only anchors', () => {
  assert.equal(isNonContentAssetPath('/wp-content/uploads/2026/12/banner.webp'), true);
  assert.equal(isNonContentAssetPath('/predictions/football/feed/'), true);
  assert.equal(isNonContentAssetPath('/banker-of-the-day/'), false);
  assert.equal(humanizeSectionLabel('', '/over-1-5-goals/'), 'Over 1 5 Goals');
  assert.equal(humanizeSectionLabel('  NBA  Tips ', '/basketball-tips/'), 'NBA Tips');
});
