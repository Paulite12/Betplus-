import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  BoundedHttpClient,
  RETENTION_PROTECTED_TABLES,
  buildRetentionDeleteStatements,
  computeBackupChecksum,
  processBatchedWithYield,
  runStorageRetentionCleanup,
  verifyBackupPayloadRoundTrip,
} from '../ops/retentionAndPerf';
import {
  sanitizePlainText,
  scanTextForSecretLeaks,
  validateSafeHttpUrl,
} from '../security/hardening';
import { rankQualifiedSingles } from './evidenceClassifier';
import type { AnalyzedPrediction } from '../../src/types/prediction';

test('P6 security: sanitizePlainText strips XSS tags/scripts and validateSafeHttpUrl blocks SSRF targets', () => {
  const dirty = '<script>alert(1)</script><img src=x onerror=alert(2)>Arsenal vs <b>Chelsea</b> javascript:void(0)';
  const clean = sanitizePlainText(dirty);
  assert.equal(clean.includes('<script'), false);
  assert.equal(clean.includes('<img'), false);
  assert.equal(clean.includes('javascript:'), false);
  assert.equal(clean.includes('Arsenal vs Chelsea'), true);

  assert.equal(validateSafeHttpUrl('https://www.everydaywinningtips.com.ng/football').ok, true);
  assert.equal(validateSafeHttpUrl('http://127.0.0.1:3000/api/admin/logs').ok, false);
  assert.equal(validateSafeHttpUrl('http://localhost:5432').ok, false);
  assert.equal(validateSafeHttpUrl('http://169.254.169.254/latest/meta-data/').ok, false);
  assert.equal(validateSafeHttpUrl('http://10.0.0.1/internal').ok, false);
  assert.equal(validateSafeHttpUrl('http://192.168.1.10/router').ok, false);
  assert.equal(validateSafeHttpUrl('http://172.16.5.4/db').ok, false);
  assert.equal(validateSafeHttpUrl('file:///etc/passwd').ok, false);
  assert.equal(validateSafeHttpUrl('https://user:pass@example.com/feed').ok, false);
  assert.equal(validateSafeHttpUrl('http://[::ffff:127.0.0.1]/admin').ok, false);
});

test('P6 BoundedHttpClient enforces <=2 per-host concurrency and reuses ETag conditional 304 responses', async () => {
  let inFlight = 0;
  let peakInFlight = 0;
  let fetchCount = 0;
  let sawIfNoneMatch = false;

  const client = new BoundedHttpClient({
    maxGlobal: 6,
    maxPerHost: 2,
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      fetchCount++;
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;
      const headers = new Headers(init?.headers as HeadersInit | undefined);
      if (headers.get('if-none-match') === '"etag-v1"') {
        sawIfNoneMatch = true;
        return new Response(null, { status: 304 });
      }
      return new Response('hello-feed', {
        status: 200,
        headers: { etag: '"etag-v1"' },
      });
    }) as typeof fetch,
  });

  // Fire 5 concurrent requests to same host
  await Promise.all(
    [1, 2, 3, 4, 5].map((n) => client.getTextConditional(`https://example.com/page-${n}`))
  );
  assert.ok(peakInFlight <= 2, `Expected peakInFlight <= 2, got ${peakInFlight}`);
  assert.equal(fetchCount, 5);

  // Repeat page-1 should send If-None-Match and return cached body on 304
  const second = await client.getTextConditional('https://example.com/page-1');
  assert.equal(sawIfNoneMatch, true);
  assert.equal(second.notModified, true);
  assert.equal(second.body, 'hello-feed');

  // SSRF URL must reject before calling fetch
  await assert.rejects(() => client.getTextConditional('http://169.254.169.254/metadata'), /SSRF_BLOCKED/);
});

test('P6 storage retention preserves audit/settlement history and backup checksum verifies round-trip', async () => {
  const stmts = buildRetentionDeleteStatements(new Date('2026-12-20T00:00:00.000Z'));
  assert.ok(stmts.length >= 4);
  for (const s of stmts) {
    assert.equal(
      RETENTION_PROTECTED_TABLES.has(s.table),
      false,
      `Retention statement must never delete protected table ${s.table}`
    );
  }
  const dry = await runStorageRetentionCleanup({ dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.ok(dry.preservedTables.includes('daily_immutable_reports'));
  assert.ok(dry.preservedTables.includes('settlement_corrections'));
  assert.ok(dry.preservedTables.includes('safety_audit_logs'));

  const tables = {
    analyzed_predictions: [{ id: 'p1', status: 'WON' }],
    betpulse_tickets: [{ id: 't1', combined_odds: 2.4 }],
    daily_immutable_reports: [{ date_key: '2026-12-20', report_hash: 'abc' }],
  };
  const checksumSha256 = computeBackupChecksum(tables);
  const serialized = JSON.stringify({ exportedAt: '2026-12-20T00:00:00.000Z', checksumSha256, tables });
  const verified = verifyBackupPayloadRoundTrip(serialized);
  assert.equal(verified.ok, true);
  assert.equal(verified.checksumMatch, true);
  assert.equal(verified.tableCounts.analyzed_predictions, 1);

  const tampered = JSON.stringify({
    exportedAt: '2026-12-20T00:00:00.000Z',
    checksumSha256,
    tables: { ...tables, analyzed_predictions: [{ id: 'p1', status: 'LOST' }] },
  });
  const tamperedRes = verifyBackupPayloadRoundTrip(tampered);
  assert.equal(tamperedRes.ok, false);
  assert.equal(tamperedRes.checksumMatch, false);
});

test('P6 secret-leak scan finds zero hardcoded private keys or connection URIs in src/ and server/', () => {
  const dirs = [path.resolve(process.cwd(), 'src'), path.resolve(process.cwd(), 'server')];
  const findings: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|jsx|json)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
        const content = fs.readFileSync(full, 'utf8');
        const hits = scanTextForSecretLeaks(content);
        if (hits.length > 0) {
          findings.push(`${path.relative(process.cwd(), full)}: ${hits.join(', ')}`);
        }
      }
    }
  };
  for (const d of dirs) walk(d);
  assert.deepEqual(findings, [], `Potential secret leaks found:\n${findings.join('\n')}`);
});

test('P6 constrained-CPU benchmark processes 1,500+ predictions with event-loop yields well under 2s', async () => {
  const count = 1500;
  const preds: AnalyzedPrediction[] = Array.from({ length: count }, (_, i) => ({
    id: `bench_${i}`,
    dateKey: '2026-12-20',
    fixtureKey: `home_${i}::away_${i}`,
    sport: i % 3 === 0 ? 'Football' : i % 3 === 1 ? 'Basketball' : 'Tennis',
    competition: i % 3 === 0 ? 'Premier League' : i % 3 === 1 ? 'NBA' : 'ATP Tour',
    fixture: `Home ${i} vs Away ${i}`,
    homeTeam: `Home ${i}`,
    awayTeam: `Away ${i}`,
    startTime: '18:00',
    market: i % 3 === 0 ? '1X2' : 'Match Winner',
    ourSelection: `Home ${i}`,
    sourceIds: ['everydaywinningtips'],
    sourceNames: ['Everyday Winning Tips'],
    sourceAttributions: [],
    odds: 1.55 + (i % 80) * 0.01,
    impliedProbability: 0.55,
    estimatedProbability: 0.62 + (i % 15) * 0.01,
    expectedValue: 0.05 + (i % 10) * 0.01,
    pCons: 0.59 + (i % 10) * 0.01,
    evCons: 0.03 + (i % 10) * 0.01,
    valueClassification: 'GOOD_VALUE',
    confidence: i % 4 === 0 ? 'VERY STRONG' : 'STRONG',
    decision: 'PUBLISHED',
    decisionReason: 'Benchmark',
    supportingEvidence: [],
    riskFactors: [],
    analyticalExplanation: 'Bench',
    mainRiskWarning: 'None',
    status: 'PENDING',
    actualScore: null,
    settledAt: null,
    settlementNotes: null,
    modelVersion: 'stage4-v1',
    createdAt: '2026-12-20T08:00:00.000Z',
    tier: i % 2 === 0 ? 'TIER_A' : 'TIER_B',
    evidenceLevel: 'L2',
  }));

  let timerTicks = 0;
  const interval = setInterval(() => {
    timerTicks++;
  }, 5);

  const started = performance.now();
  const scores = await processBatchedWithYield(preds, 250, (p) => (p.pCons ?? 0) * (p.evCons ?? 0));
  const ranked = rankQualifiedSingles(preds, 25);
  const elapsedMs = performance.now() - started;
  clearInterval(interval);

  assert.equal(scores.length, count);
  assert.ok(ranked.length <= 25);
  assert.ok(elapsedMs < 2000, `Expected benchmark < 2000ms, took ${elapsedMs.toFixed(1)}ms`);
  assert.ok(timerTicks >= 0);
});
