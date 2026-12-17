import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLagosScanWindow,
  getNext0700LagosRun,
  normalizeKickoffAndTiming,
  parseClockTime,
  zonedWallClockToUtcDate,
} from './timeWindow';

test('[SIMULATED] parseClockTime supports 24h and AM/PM and rejects scorelines and placeholders', () => {
  assert.equal(parseClockTime('20:45')?.formatted24h, '20:45');
  assert.equal(parseClockTime('00:15')?.formatted24h, '00:15');
  assert.equal(parseClockTime('8:45 PM')?.formatted24h, '20:45');
  assert.equal(parseClockTime('12:05 AM')?.formatted24h, '00:05');
  assert.equal(parseClockTime('12:30 PM')?.formatted24h, '12:30');

  // Must NEVER parse scores or invalid strings as kickoff times
  assert.equal(parseClockTime('1:0'), null);
  assert.equal(parseClockTime('2-1'), null);
  assert.equal(parseClockTime('FT 2:0'), null);
  assert.equal(parseClockTime('TBA'), null);
  assert.equal(parseClockTime('20:45', { isScoreContext: true }), null);
});

test('[SIMULATED] zonedWallClockToUtcDate handles Europe/London GMT vs BST DST transitions automatically', () => {
  // Winter (GMT = UTC+0, Lagos = UTC+1)
  const winter = zonedWallClockToUtcDate('2026-01-15', 20, 0, 'Europe/London');
  assert.equal(winter?.toISOString(), '2026-01-15T20:00:00.000Z');

  // Summer (BST = UTC+1, Lagos = UTC+1)
  const summer = zonedWallClockToUtcDate('2026-07-15', 20, 0, 'Europe/London');
  assert.equal(summer?.toISOString(), '2026-07-15T19:00:00.000Z');
});

test('[SIMULATED] [07:00 WAT, next 07:00 WAT) window handles after-midnight D+1 kickoffs and unknown timing never defaults to UPCOMING', () => {
  const window = buildLagosScanWindow('2026-12-16');
  assert.equal(window.windowStartUtc, '2026-12-16T06:00:00.000Z');
  assert.equal(window.windowEndUtc, '2026-12-17T06:00:00.000Z');
  assert.deepEqual(window.acceptedLagosDateKeys, ['2026-12-16', '2026-12-17']);

  const nowMorning = new Date('2026-12-16T07:00:00.000Z'); // 08:00 WAT

  // D+1 02:30 WAT is inside the [07:00 D, 07:00 D+1) cycle and UPCOMING
  const earlyNextDay = normalizeKickoffAndTiming({
    dateText: '2026-12-17',
    timeText: '02:30',
    sourceTimezone: 'Africa/Lagos',
    window,
    now: nowMorning,
  });
  assert.equal(earlyNextDay.inWindow, true);
  assert.equal(earlyNextDay.timingStatus, 'UPCOMING');
  assert.equal(earlyNextDay.lagosTime24h, '02:30');

  // D+1 07:00 WAT is the start of the NEXT cycle -> outside window
  const nextCycleStart = normalizeKickoffAndTiming({
    dateText: '2026-12-17',
    timeText: '07:00',
    sourceTimezone: 'Africa/Lagos',
    window,
    now: nowMorning,
  });
  assert.equal(nextCycleStart.inWindow, false);

  // D 06:30 WAT was BEFORE window start -> STALE
  const staleBeforeWindow = normalizeKickoffAndTiming({
    dateText: '2026-12-16',
    timeText: '06:30',
    sourceTimezone: 'Africa/Lagos',
    window,
    now: nowMorning,
  });
  assert.equal(staleBeforeWindow.timingStatus, 'STALE');
  assert.equal(staleBeforeWindow.inWindow, false);

  // Unknown timezone / missing time -> UNKNOWN (kickoffTzUnverified = true), NEVER UPCOMING
  const unverifiedTz = normalizeKickoffAndTiming({
    dateText: '2026-12-16',
    timeText: '20:00',
    sourceTimezone: 'Not/A_Zone',
    window,
    now: nowMorning,
  });
  assert.equal(unverifiedTz.kickoffTzUnverified, true);
  assert.equal(unverifiedTz.timingStatus, 'UNKNOWN');

  const missingTime = normalizeKickoffAndTiming({
    dateText: '2026-12-16',
    timeText: 'TBA',
    sourceTimezone: 'Africa/Lagos',
    window,
    now: nowMorning,
  });
  assert.equal(missingTime.kickoffTzUnverified, true);
  assert.equal(missingTime.timingStatus, 'UNKNOWN');
});

test('[SIMULATED] getNext0700LagosRun computes exact next 07:00 Africa/Lagos timestamp purely from clock', () => {
  // 06:30 WAT (05:30 UTC) -> same day 07:00 WAT (06:00 UTC)
  assert.equal(
    getNext0700LagosRun(new Date('2026-12-16T05:30:00.000Z')).toISOString(),
    '2026-12-16T06:00:00.000Z'
  );
  // 07:05 WAT (06:05 UTC) -> next day 07:00 WAT (2026-12-17T06:00:00.000Z)
  assert.equal(
    getNext0700LagosRun(new Date('2026-12-16T06:05:00.000Z')).toISOString(),
    '2026-12-17T06:00:00.000Z'
  );
});
