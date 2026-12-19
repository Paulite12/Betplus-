import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { verifySchedulerToken } from '../adminAuth';
import {
  assertAutomationAllowed,
  getSafetyControls,
  listRecentAuditEvents,
  recordBreakerFailure,
  recordBreakerSuccess,
  resetCircuitBreaker,
  resetMemorySafetyStateForTests,
  setKillSwitch,
  updateFeatureFlags,
} from './controlPlane';

test('kill switch stops automated desk, booking codes, and refreshes with audit trail', async () => {
  resetMemorySafetyStateForTests();
  await updateFeatureFlags({
    patch: { auto_booking_codes_enabled: true },
    actor: 'test',
  });
  let check = await assertAutomationAllowed('AUTO_DESK');
  assert.equal(check.allowed, true);
  assert.equal((await assertAutomationAllowed('AUTO_BOOKING_CODES')).allowed, true);

  await setKillSwitch({ active: true, reason: 'Emergency verification pause', actor: 'admin' });
  check = await assertAutomationAllowed('AUTO_DESK');
  assert.equal(check.allowed, false);
  assert.equal(check.safeMode, true);
  assert.equal((await assertAutomationAllowed('AUTO_BOOKING_CODES')).allowed, false);
  assert.equal((await assertAutomationAllowed('REFRESH')).allowed, false);

  await setKillSwitch({ active: false, reason: 'Resolved', actor: 'admin' });
  assert.equal((await assertAutomationAllowed('AUTO_DESK')).allowed, true);

  const audits = await listRecentAuditEvents(10);
  assert.ok(audits.some((a) => a.eventType === 'KILL_SWITCH_ENABLED'));
  assert.ok(audits.some((a) => a.eventType === 'KILL_SWITCH_DISABLED'));
});

test('sportybet circuit breaker trips after failures, auto-pauses booking codes, and resets cleanly', async () => {
  resetMemorySafetyStateForTests();
  await updateFeatureFlags({
    patch: { auto_booking_codes_enabled: true },
    actor: 'test',
  });

  await recordBreakerFailure({ name: 'sportybet_api', errorMessage: 'HTTP 429 rate limited' });
  await recordBreakerFailure({ name: 'sportybet_api', errorMessage: 'HTTP 429 rate limited' });
  const tripped = await recordBreakerFailure({ name: 'sportybet_api', errorMessage: 'HTTP 429 rate limited' });

  assert.equal(tripped.state, 'OPEN');
  assert.equal(tripped.autoPaused, true);
  const controls = await getSafetyControls();
  assert.equal(controls.flags.auto_booking_codes_enabled, false);

  const allowed = await assertAutomationAllowed('AUTO_BOOKING_CODES');
  assert.equal(allowed.allowed, false);

  const reset = await resetCircuitBreaker({ name: 'sportybet_api', actor: 'admin' });
  assert.equal(reset.state, 'CLOSED');
  assert.equal(reset.failureCount, 0);

  await recordBreakerSuccess('sportybet_api');
});

test('verifySchedulerToken validates X-Scheduler-Token and Bearer tokens in constant time', () => {
  assert.equal(
    verifySchedulerToken({ configuredToken: undefined, providedHeader: 'abc' }).ok,
    false
  );
  assert.equal(
    verifySchedulerToken({ configuredToken: 'secret-token-123', providedHeader: 'wrong' }).ok,
    false
  );
  assert.equal(
    verifySchedulerToken({ configuredToken: 'secret-token-123', providedHeader: 'secret-token-123' }).ok,
    true
  );
  assert.equal(
    verifySchedulerToken({
      configuredToken: 'secret-token-123',
      providedHeader: undefined,
      providedBearer: 'Bearer secret-token-123',
    }).ok,
    true
  );
});

test('codebase contains ZERO automatic bet placement, stake submission, or SportyBet login flows', () => {
  const forbiddenPatterns = [
    /placeBet\s*\(/i,
    /submitBet\s*\(/i,
    /sportybetLogin/i,
    /sportybetPassword/i,
    /placeRealOrder/i,
    /\/api\/real-sports\/order\/place/i,
    /\/api\/orders\/place/i,
  ];
  const scanDirs = [path.resolve(process.cwd(), 'server'), path.resolve(process.cwd(), 'src')];
  const violations: string[] = [];

  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
        const content = fs.readFileSync(full, 'utf8');
        for (const pat of forbiddenPatterns) {
          if (pat.test(content)) {
            violations.push(`${full} matched ${pat.source}`);
          }
        }
      }
    }
  }

  for (const d of scanDirs) {
    if (fs.existsSync(d)) walk(d);
  }
  assert.deepEqual(violations, [], `Forbidden auto-betting patterns found: ${violations.join(', ')}`);
});
