import test from 'node:test';
import assert from 'node:assert/strict';
import type { ScanWindowBounds } from '../logic/timeWindow';
import type { SourceAdapter } from './sourceAdapter';
import {
  DEFAULT_SOURCE_REGISTRY,
  getActiveSourceIds,
  getSourceRegistryEntry,
  isHostAllowedForSource,
  isSourceRetired,
} from './sourceRegistry';
import { createSafeSourceFetcher, runSourceScan } from './sourceScanEngine';

test('[SIMULATED] source registry has exactly 2 ACTIVE sources and permanently RETIRED victorspredict', () => {
  const active = getActiveSourceIds();
  assert.deepEqual(active.sort(), ['bet360prediction', 'everydaywinningtips']);
  assert.equal(isSourceRetired('victorspredict'), true);
  assert.equal(isSourceRetired('everydaywinningtips'), false);
  assert.equal(isSourceRetired('bet360prediction'), false);

  const vp = getSourceRegistryEntry('victorspredict');
  assert.ok(vp);
  assert.equal(vp.status, 'RETIRED');
  assert.equal(vp.allowedHosts.length, 0);
  assert.equal(DEFAULT_SOURCE_REGISTRY.filter((s) => s.status === 'ACTIVE').length, 2);
});

test('[SIMULATED] createSafeSourceFetcher blocks retired hosts with zero network calls and rejects cross-host SSRF', async () => {
  const ewt = getSourceRegistryEntry('everydaywinningtips')!;
  let fetchCalls = 0;

  const safeFetch = createSafeSourceFetcher(ewt, async (url) => {
    fetchCalls++;
    if (url.includes('redirect-evil')) {
      return {
        status: 200,
        headers: {},
        body: '<html></html>',
        finalUrl: 'https://evil.internal.local/admin',
        bytes: 13,
        durationMs: 5,
      };
    }
    return {
      status: 200,
      headers: {},
      body: 'x'.repeat(200),
      finalUrl: url,
      bytes: 200,
      durationMs: 5,
    };
  });

  // Retired host must trigger RETIRED_SOURCE without calling underlying fetcher
  const vpRes = await safeFetch('https://www.victorspredict.com/today', {
    timeoutMs: 5000,
    maxBytes: 1000,
    userAgent: 'TestBot/1.0',
  });
  assert.equal(vpRes.errorClass, 'RETIRED_SOURCE');
  assert.equal(fetchCalls, 0);

  // Off-host URL rejected immediately
  const offHostRes = await safeFetch('http://169.254.169.254/latest/meta-data', {
    timeoutMs: 5000,
    maxBytes: 1000,
    userAgent: 'TestBot/1.0',
  });
  assert.equal(offHostRes.errorClass, 'SSRF_BLOCKED');
  assert.equal(fetchCalls, 0);

  // Redirect to external host blocked
  const ssrfRedirect = await safeFetch('https://www.everydaywinningtips.com.ng/redirect-evil', {
    timeoutMs: 5000,
    maxBytes: 1000,
    userAgent: 'TestBot/1.0',
  });
  assert.equal(ssrfRedirect.errorClass, 'SSRF_BLOCKED');
  assert.equal(ssrfRedirect.body, '');
  assert.equal(isHostAllowedForSource('https://www.victorspredict.com/', ewt), false);
});

test('[SIMULATED] runSourceScan ignores any retired adapter with zero HTTP calls', async () => {
  let calls = 0;
  const retiredAdapter: SourceAdapter = {
    id: 'victorspredict',
    name: 'VictorsPredict',
    baseUrl: 'https://www.victorspredict.com',
    sourceTimezone: 'Africa/Lagos',
    extractorVersion: 'retired',
    capabilities: {
      supportsSitemap: false,
      supportsPagination: false,
      supportsDetailFollowUp: false,
      supportsDatePages: false,
    },
    sectionSportMap: [],
    isPredictionUrl: () => true,
    discoverSections: () => [],
    parsePage: (_ctx: { url: string; html: string; section: never; window: ScanWindowBounds; httpStatus: number }) => ({
      extractions: [],
      nextPageUrls: [],
      detailUrlsToFollow: [],
      layoutFingerprint: '',
      isRestrictedPage: false,
      staleOrWrongDateCount: 0,
    }),
  };

  const result = await runSourceScan({
    adapters: [retiredAdapter],
    dateKey: '2026-12-16',
    persistToDb: false,
    fetcher: async () => {
      calls++;
      throw new Error('Should never fetch retired adapter');
    },
  });

  assert.equal(calls, 0);
  assert.equal(result.coverageReports.length, 0);
  assert.equal(result.rawPredictions.length, 0);
});
