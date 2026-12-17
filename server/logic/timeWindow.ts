/**
 * Stage 3 Time & Timezone Utilities (S3-5)
 *
 * Uses built-in IANA timezones via Intl.DateTimeFormat (never hardcoded fixed UTC offsets
 * for DST-observing zones like Europe/London). Handles 24-hour and AM/PM parsing,
 * disambiguates scores (e.g. "1:0" or score-context strings) from kickoff times,
 * builds the 07:00 Africa/Lagos -> next 07:00 Africa/Lagos scan window, and enforces
 * that unknown kickoffs are NEVER treated as not-started/upcoming.
 */

export const LAGOS_TIMEZONE = 'Africa/Lagos';

export type TimingStatus = 'UPCOMING' | 'STARTED' | 'STALE' | 'UNKNOWN';

export interface ParsedClockTime {
  hour: number;
  minute: number;
  formatted24h: string;
  formatDetected: '24H' | 'AMPM';
}

export interface NormalizedKickoffResult {
  kickoffUtc: string | null;
  kickoffLagosIso: string | null;
  lagosDateKey: string | null;
  lagosTime24h: string | null;
  kickoffTzUnverified: boolean;
  timingStatus: TimingStatus;
  inWindow: boolean | null;
  reason?: string;
}

export interface ScanWindowBounds {
  dateKey: string;
  windowStartUtc: string;
  windowEndUtc: string;
  acceptedLagosDateKeys: [string, string]; // [D, D+1] because D+1 00:00-06:59 WAT falls inside [07:00 D, 07:00 D+1)
}

export function isValidIsoDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y < 1900 || m < 1 || m > 12 || d < 1) return false;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return d <= days[m - 1];
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  if (!isValidIsoDateKey(dateKey)) return dateKey;
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

export function isValidIanaTimeZone(tz: string | null | undefined): tz is string {
  if (!tz || typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz.trim() }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/**
 * Parses a time string into 24-hour components without confusing scorelines ("1:0", "2-1", "FT 1:0")
 * for kickoff times. Accepts "20:45", "00:15", "8:45 PM", "12:10 AM", or ISO timestamps with offset.
 */
export function parseClockTime(
  rawTime: string | null | undefined,
  options?: { isScoreContext?: boolean }
): ParsedClockTime | null {
  if (!rawTime) return null;
  if (options?.isScoreContext) return null;

  const trimmed = rawTime.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  if (/^(tba|tbd|unknown|n\/a|pending|postponed|cancelled|abandoned|ft|ht|live)$/i.test(trimmed)) {
    return null;
  }
  // Never mistake hyphenated scorelines or FT/HT score tags for kickoff time
  if (/^\d{1,2}\s*-\s*\d{1,2}$/.test(trimmed) || /\b(ft|ht|et|pen|score)\b/i.test(trimmed)) {
    return null;
  }

  // ISO datetime string with explicit time
  const isoMatch = trimmed.match(/^\d{4}-\d{2}-\d{2}[T ](\d{2}):(\d{2})(?::\d{2})?/);
  if (isoMatch) {
    const hour = Number(isoMatch[1]);
    const minute = Number(isoMatch[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return {
        hour,
        minute,
        formatted24h: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
        formatDetected: '24H',
      };
    }
    return null;
  }

  // AM/PM format (e.g. "8:45 PM", "12:05 am", "01:00 PM")
  const ampmMatch = trimmed.match(/^(\d{1,2}):(\d{2})\s*(am|pm)(?:\b|$)/i);
  if (ampmMatch) {
    const rawHour = Number(ampmMatch[1]);
    const minute = Number(ampmMatch[2]);
    const meridiem = ampmMatch[3].toLowerCase();
    if (rawHour < 1 || rawHour > 12 || minute < 0 || minute > 59) return null;
    let hour = rawHour % 12;
    if (meridiem === 'pm') hour += 12;
    return {
      hour,
      minute,
      formatted24h: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      formatDetected: 'AMPM',
    };
  }

  // Strictly 2-digit minutes for 24-hour clock so "1:0" or "2:1" is NEVER accepted as a time
  const h24Match = trimmed.match(/^(\d{1,2}):(\d{2})(?:\s*(?:hrs?|wat|gmt|bst|cet|cest|utc))?$/i);
  if (h24Match) {
    const hour = Number(h24Match[1]);
    const minute = Number(h24Match[2]);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    return {
      hour,
      minute,
      formatted24h: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      formatDetected: '24H',
    };
  }

  return null;
}

/**
 * Formats a Date in any IANA timeZone into wall-clock parts using Intl.DateTimeFormat.
 */
function getZonedWallClockParts(
  date: Date,
  timeZone: string
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  let hour = get('hour');
  if (hour === 24) hour = 0;
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour,
    minute: get('minute'),
    second: get('second'),
  };
}

/**
 * Converts a local wall-clock timestamp (YYYY-MM-DD, HH:MM) in a verified IANA timezone
 * into the exact UTC Date instant (automatically accounting for DST like Europe/London BST vs GMT).
 */
export function zonedWallClockToUtcDate(
  dateKey: string,
  hour: number,
  minute: number,
  timeZone: string
): Date | null {
  if (!isValidIsoDateKey(dateKey) || !isValidIanaTimeZone(timeZone)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;

  const [year, month, day] = dateKey.split('-').map(Number);
  const desiredUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0);

  // Two-step fixed-point convergence guarantees exact DST resolution across transitions.
  let guess = new Date(desiredUtcMs);
  for (let i = 0; i < 3; i++) {
    const wall = getZonedWallClockParts(guess, timeZone);
    const actualAsUtcMs = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
    const diffMs = desiredUtcMs - actualAsUtcMs;
    if (diffMs === 0) break;
    guess = new Date(guess.getTime() + diffMs);
  }
  return guess;
}

export function formatUtcDateInZone(
  utcDate: Date,
  timeZone: string = LAGOS_TIMEZONE
): { dateKey: string; time24h: string; isoLocalApprox: string } {
  const p = getZonedWallClockParts(utcDate, timeZone);
  const dateKey = `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  const time24h = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  return {
    dateKey,
    time24h,
    isoLocalApprox: `${dateKey}T${time24h}:00`,
  };
}

/**
 * Builds the daily [07:00 Africa/Lagos of scanDateKey, 07:00 Africa/Lagos of next day) window.
 * Accepts events on D and early-morning D+1 (00:00..06:59 WAT) within that single 24h cycle.
 */
export function buildLagosScanWindow(scanDateKey: string): ScanWindowBounds {
  const nextDateKey = shiftDateKey(scanDateKey, 1);
  const startUtc = zonedWallClockToUtcDate(scanDateKey, 7, 0, LAGOS_TIMEZONE)!;
  const endUtc = zonedWallClockToUtcDate(nextDateKey, 7, 0, LAGOS_TIMEZONE)!;
  return {
    dateKey: scanDateKey,
    windowStartUtc: startUtc.toISOString(),
    windowEndUtc: endUtc.toISOString(),
    acceptedLagosDateKeys: [scanDateKey, nextDateKey],
  };
}

/**
 * Pure helper returning the next 07:00 Africa/Lagos run Date from an injectable `now` clock.
 */
export function getNext0700LagosRun(now: Date = new Date()): Date {
  const lagosNow = formatUtcDateInZone(now, LAGOS_TIMEZONE);
  const [hh, mm] = lagosNow.time24h.split(':').map(Number);
  const targetDateKey = hh * 60 + mm >= 7 * 60 ? shiftDateKey(lagosNow.dateKey, 1) : lagosNow.dateKey;
  return zonedWallClockToUtcDate(targetDateKey, 7, 0, LAGOS_TIMEZONE)!;
}

/**
 * Normalizes a prediction's raw date/time + timezone evidence into UTC, Africa/Lagos,
 * window containment, and timingStatus.
 * Unknown date/time/timezone NEVER defaults to UPCOMING/not-started!
 */
export function normalizeKickoffAndTiming(params: {
  dateText?: string | null;
  timeText?: string | null;
  isoDateTimeText?: string | null;
  sourceTimezone?: string | null;
  window: ScanWindowBounds;
  now?: Date;
  isScoreContext?: boolean;
}): NormalizedKickoffResult {
  const now = params.now ?? new Date();

  // 1. Prefer explicit ISO timestamp with offset / Z (e.g., <time datetime="2026-12-16T11:00:00+01:00">)
  if (params.isoDateTimeText) {
    const rawIso = params.isoDateTimeText.trim();
    const hasExplicitZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(rawIso);
    const parsed = new Date(rawIso);
    if (hasExplicitZone && !Number.isNaN(parsed.getTime())) {
      const lagos = formatUtcDateInZone(parsed, LAGOS_TIMEZONE);
      return evaluateUtcAgainstWindow(parsed, lagos.dateKey, lagos.time24h, false, params.window, now);
    }
  }

  // 2. Otherwise require explicit valid dateKey + parsed clock time + verified IANA timezone
  const dateKey = params.dateText?.trim() ?? '';
  if (!isValidIsoDateKey(dateKey)) {
    return {
      kickoffUtc: null,
      kickoffLagosIso: null,
      lagosDateKey: null,
      lagosTime24h: null,
      kickoffTzUnverified: true,
      timingStatus: 'UNKNOWN',
      inWindow: null,
      reason: 'Missing or invalid kickoff date.',
    };
  }

  const parsedTime = parseClockTime(params.timeText, { isScoreContext: params.isScoreContext });
  if (!parsedTime) {
    return {
      kickoffUtc: null,
      kickoffLagosIso: null,
      lagosDateKey: dateKey,
      lagosTime24h: null,
      kickoffTzUnverified: true,
      timingStatus: 'UNKNOWN',
      inWindow: null,
      reason: `Kickoff time missing or unparseable ("${params.timeText ?? ''}").`,
    };
  }

  if (!isValidIanaTimeZone(params.sourceTimezone)) {
    return {
      kickoffUtc: null,
      kickoffLagosIso: null,
      lagosDateKey: dateKey,
      lagosTime24h: null,
      kickoffTzUnverified: true,
      timingStatus: 'UNKNOWN',
      inWindow: null,
      reason: 'kickoff_tz_unverified: source timezone is missing or unverified.',
    };
  }

  const utcDate = zonedWallClockToUtcDate(dateKey, parsedTime.hour, parsedTime.minute, params.sourceTimezone);
  if (!utcDate) {
    return {
      kickoffUtc: null,
      kickoffLagosIso: null,
      lagosDateKey: null,
      lagosTime24h: null,
      kickoffTzUnverified: true,
      timingStatus: 'UNKNOWN',
      inWindow: null,
      reason: 'Failed to convert local kickoff to UTC.',
    };
  }

  const lagos = formatUtcDateInZone(utcDate, LAGOS_TIMEZONE);
  return evaluateUtcAgainstWindow(utcDate, lagos.dateKey, lagos.time24h, false, params.window, now);
}

function evaluateUtcAgainstWindow(
  utcDate: Date,
  lagosDateKey: string,
  lagosTime24h: string,
  kickoffTzUnverified: boolean,
  window: ScanWindowBounds,
  now: Date
): NormalizedKickoffResult {
  const utcMs = utcDate.getTime();
  const winStartMs = Date.parse(window.windowStartUtc);
  const winEndMs = Date.parse(window.windowEndUtc);
  const nowMs = now.getTime();
  const inWindow = utcMs >= winStartMs && utcMs < winEndMs;

  let timingStatus: TimingStatus;
  if (utcMs < winStartMs) {
    timingStatus = 'STALE';
  } else if (utcMs <= nowMs) {
    timingStatus = 'STARTED';
  } else {
    timingStatus = 'UPCOMING';
  }

  return {
    kickoffUtc: utcDate.toISOString(),
    kickoffLagosIso: `${lagosDateKey}T${lagosTime24h}:00+01:00`,
    lagosDateKey,
    lagosTime24h,
    kickoffTzUnverified,
    timingStatus,
    inWindow,
    reason: !inWindow ? `Kickoff ${lagosDateKey} ${lagosTime24h} WAT is outside scan window.` : undefined,
  };
}
