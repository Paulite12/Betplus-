import assert from 'node:assert/strict';
import test from 'node:test';
import { isDailyScanDueForLagosSlot } from '../scheduler';

test('isDailyScanDueForLagosSlot enforces 07:00 Africa/Lagos (UTC+1) boundary and idempotent slot keys', () => {
  // 05:59 UTC == 06:59 Africa/Lagos -> NOT due yet
  const before = isDailyScanDueForLagosSlot(new Date('2026-12-20T05:59:00.000Z'));
  assert.equal(before.due, false);
  assert.equal(before.dateKey, '2026-12-20');
  assert.equal(before.lagosHour, 6);
  assert.equal(before.lagosMinute, 59);
  assert.equal(before.idempotencyKey, 'daily-scan:2026-12-20:slot-0700');

  // 06:00 UTC == 07:00 Africa/Lagos -> DUE!
  const atSeven = isDailyScanDueForLagosSlot(new Date('2026-12-20T06:00:00.000Z'));
  assert.equal(atSeven.due, true);
  assert.equal(atSeven.dateKey, '2026-12-20');
  assert.equal(atSeven.lagosHour, 7);
  assert.equal(atSeven.idempotencyKey, 'daily-scan:2026-12-20:slot-0700');

  // Repeated tick inside same slot when scan already ran/queued -> NOT due (once per slot)
  const repeatSameSlot = isDailyScanDueForLagosSlot(new Date('2026-12-20T08:45:00.000Z'), {
    hasScanForSlot: true,
  });
  assert.equal(repeatSameSlot.due, false);
  assert.equal(repeatSameSlot.idempotencyKey, atSeven.idempotencyKey);

  // Next Lagos day at 07:00 WAT -> new slot key, DUE again!
  const nextDay = isDailyScanDueForLagosSlot(new Date('2026-12-21T06:00:00.000Z'));
  assert.equal(nextDay.due, true);
  assert.equal(nextDay.dateKey, '2026-12-21');
  assert.equal(nextDay.idempotencyKey, 'daily-scan:2026-12-21:slot-0700');
  assert.notEqual(nextDay.idempotencyKey, atSeven.idempotencyKey);
});
