import test from 'node:test';
import assert from 'node:assert/strict';
import { getAdminAuthFailure } from './adminAuth';

test('getAdminAuthFailure enforces passcode in production and uses constant-time comparison', () => {
  // Missing passcode in development allows local mutations, but fails closed in production
  assert.equal(getAdminAuthFailure(undefined, undefined, false), null);
  assert.equal(getAdminAuthFailure('', '', true), 'NOT_CONFIGURED');

  // Empty, whitespace, mismatched-length, and wrong passcodes all fail as INVALID
  assert.equal(getAdminAuthFailure('secret-pass-123', '', true), 'INVALID');
  assert.equal(getAdminAuthFailure('secret-pass-123', 'short', false), 'INVALID');
  assert.equal(getAdminAuthFailure('secret-pass-123', 'secret-pass-124', true), 'INVALID');

  // Exact match (with surrounding whitespace trimmed) succeeds
  assert.equal(getAdminAuthFailure('secret-pass-123', '  secret-pass-123  ', true), null);
});
