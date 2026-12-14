import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyExpiredRunningJob,
  computeProgressPercent,
  computeRetryDelayMs,
  computeRetryRunAfterIso,
  isJobTerminal,
  mergeJobCheckpoint,
} from './jobQueue';

test('computeProgressPercent clamps between 0 and 100 safely', () => {
  assert.equal(computeProgressPercent(0, 0), 0);
  assert.equal(computeProgressPercent(-2, 10), 0);
  assert.equal(computeProgressPercent(3, 10), 30);
  assert.equal(computeProgressPercent(15, 10), 100);
});

test('computeRetryDelayMs uses bounded exponential backoff', () => {
  assert.equal(computeRetryDelayMs(1), 15_000);
  assert.equal(computeRetryDelayMs(2), 30_000);
  assert.equal(computeRetryDelayMs(3), 60_000);
  assert.equal(computeRetryDelayMs(4), 120_000);
  assert.equal(computeRetryDelayMs(8), 120_000);
});

test('computeRetryRunAfterIso shifts timestamp forward by retry delay', () => {
  const base = Date.UTC(2026, 11, 13, 7, 0, 0);
  assert.equal(computeRetryRunAfterIso(base, 1), new Date(base + 15_000).toISOString());
  assert.equal(computeRetryRunAfterIso(base, 2), new Date(base + 30_000).toISOString());
});

test('isJobTerminal distinguishes active from finished states', () => {
  assert.equal(isJobTerminal('QUEUED'), false);
  assert.equal(isJobTerminal('RUNNING'), false);
  assert.equal(isJobTerminal('SUCCEEDED'), true);
  assert.equal(isJobTerminal('FAILED'), true);
  assert.equal(isJobTerminal('CANCELLED'), true);
});

test('mergeJobCheckpoint preserves completedSources and merges detail maps', () => {
  const merged = mergeJobCheckpoint(
    {
      completedSources: ['everydaywinningtips'],
      currentSource: 'victorspredict',
      completedSections: 10,
      details: { a: 1 },
    },
    {
      completedSources: ['victorspredict', 'everydaywinningtips'],
      currentSource: 'bet360prediction',
      completedSections: 18,
      details: { b: 2 },
    }
  );

  assert.deepEqual(merged.completedSources, ['everydaywinningtips', 'victorspredict']);
  assert.equal(merged.currentSource, 'bet360prediction');
  assert.equal(merged.completedSections, 18);
  assert.deepEqual(merged.details, { a: 1, b: 2 });
});

test('classifyExpiredRunningJob re-queues retryable leases and fails exhausted ones', () => {
  const nowMs = Date.UTC(2026, 11, 13, 7, 5, 0);
  const requeued = classifyExpiredRunningJob({ attempt: 1, maxAttempts: 2, nowMs });
  assert.equal(requeued.nextStatus, 'QUEUED');
  assert.equal(requeued.runAfter, new Date(nowMs + 15_000).toISOString());

  const failed = classifyExpiredRunningJob({ attempt: 2, maxAttempts: 2, nowMs });
  assert.equal(failed.nextStatus, 'FAILED');
  assert.equal(failed.runAfter, new Date(nowMs).toISOString());
});
