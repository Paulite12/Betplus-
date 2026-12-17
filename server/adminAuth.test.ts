import test from 'node:test';
import assert from 'node:assert/strict';
import type { BackgroundJobRecord } from '../src/types/prediction';
import {
  canBypassMissingAdminPasscode,
  getAdminAuthFailure,
  sanitizePublicBackgroundJob,
} from './adminAuth';

test('getAdminAuthFailure fails closed in production and undefined/staging envs, allows explicit dev bypass only outside production, and uses timing-safe passcode check', () => {
  // Production MUST fail closed when ADMIN_PASSCODE is missing, even if dev bypass flag is set
  assert.equal(
    getAdminAuthFailure({
      configuredPasscode: '',
      providedPasscode: '',
      nodeEnv: 'production',
      allowDevBypass: true,
    }),
    'NOT_CONFIGURED'
  );
  assert.equal(
    canBypassMissingAdminPasscode({ nodeEnv: 'production', allowDevBypass: true }),
    false
  );

  // Unset or unknown NODE_ENV MUST also fail closed when passcode is missing
  assert.equal(
    getAdminAuthFailure({
      configuredPasscode: undefined,
      providedPasscode: undefined,
      nodeEnv: undefined,
      allowDevBypass: true,
    }),
    'NOT_CONFIGURED'
  );
  assert.equal(
    getAdminAuthFailure({
      configuredPasscode: undefined,
      providedPasscode: undefined,
      nodeEnv: 'development',
      allowDevBypass: false,
    }),
    'NOT_CONFIGURED'
  );

  // Explicit development/test opt-in works only outside production
  assert.equal(
    getAdminAuthFailure({
      configuredPasscode: undefined,
      providedPasscode: undefined,
      nodeEnv: 'development',
      allowDevBypass: true,
    }),
    null
  );

  // Empty, whitespace, mismatched-length, and wrong passcodes all fail as INVALID
  assert.equal(
    getAdminAuthFailure({
      configuredPasscode: 'secret-pass-123',
      providedPasscode: '',
      nodeEnv: 'production',
    }),
    'INVALID'
  );
  assert.equal(
    getAdminAuthFailure({
      configuredPasscode: 'secret-pass-123',
      providedPasscode: 'short',
      nodeEnv: 'development',
      allowDevBypass: true,
    }),
    'INVALID'
  );
  assert.equal(
    getAdminAuthFailure({
      configuredPasscode: 'secret-pass-123',
      providedPasscode: 'secret-pass-124',
      nodeEnv: 'production',
    }),
    'INVALID'
  );

  // Exact match (with surrounding whitespace trimmed) succeeds
  assert.equal(
    getAdminAuthFailure({
      configuredPasscode: 'secret-pass-123',
      providedPasscode: '  secret-pass-123  ',
      nodeEnv: 'production',
    }),
    null
  );
});

test('sanitizePublicBackgroundJob strips worker lockOwner, payload, checkpoint details, and raw internal errors', () => {
  const rawJob: BackgroundJobRecord = {
    id: 'job_1',
    jobType: 'DAILY_SCAN',
    dateKey: '2099-12-03',
    idempotencyKey: 'daily-scan:2099-12-03:manual',
    status: 'FAILED',
    payload: { triggerType: 'MANUAL', secretHint: 'internal-only' },
    checkpoint: {
      completedSources: ['everydaywinningtips'],
      currentSource: 'bet360prediction',
      completedSections: 4,
      totalSections: 10,
      message: 'Scanning sections',
      details: { stack: 'Error: connect ECONNREFUSED 10.0.0.5:5432' },
    },
    progressPercent: 40,
    currentStage: 'FAILED',
    processedItems: 4,
    totalItems: 10,
    attempt: 2,
    maxAttempts: 2,
    runAfter: '2099-12-03T07:00:00.000Z',
    lockOwner: 'worker_98421_ab12cd',
    lockExpiresAt: '2099-12-03T07:05:00.000Z',
    resultSummary: null,
    errorMessage: 'password authentication failed for user "postgres" at 10.1.2.3',
    createdAt: '2099-12-03T07:00:00.000Z',
    startedAt: '2099-12-03T07:00:01.000Z',
    finishedAt: '2099-12-03T07:01:00.000Z',
    updatedAt: '2099-12-03T07:01:00.000Z',
  };

  const sanitized = sanitizePublicBackgroundJob(rawJob);
  assert.equal(sanitized.lockOwner, null);
  assert.equal(sanitized.lockExpiresAt, null);
  assert.equal(sanitized.idempotencyKey, null);
  assert.deepEqual(sanitized.payload, {});
  assert.equal(sanitized.checkpoint.details, undefined);
  assert.equal(sanitized.checkpoint.message, 'Scanning sections');
  assert.ok(!sanitized.errorMessage?.includes('postgres'));
  assert.ok(!sanitized.errorMessage?.includes('10.1.2.3'));
  assert.equal(sanitized.errorMessage, 'Background job failed. Check server logs with admin access.');
});
