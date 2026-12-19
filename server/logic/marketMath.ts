import {
  canonicalTeamKey,
  extractTeamQualifiers,
  sameQualifiers,
  teamSimilarity,
  TEAM_MATCH_THRESHOLD,
} from './teamIdentity';
import type {
  ConfidenceLevel,
  DecisionStatus,
  PredictionStatus,
  SettlementSupportStatus,
  ValueClassification,
} from '../../src/types/prediction';
import {
  classifySportAndCompetition,
  type SportClassificationInput,
  type SportClassificationResult,
} from './sportClassification';
import { normalizeMarketStructured } from './marketNormalization';
import { getNext0700LagosRun, parseClockTime } from './timeWindow';

export { classifySportAndCompetition, type SportClassificationInput, type SportClassificationResult };

const LAGOS_TZ = 'Africa/Lagos';

export function isValidDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

export function getLagosDateKey(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: LAGOS_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

export function getLagosTimeMinutes(date: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: LAGOS_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return hour * 60 + minute;
}

export function formatLagosTime(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: LAGOS_TZ,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatLagosDisplayDate(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const utcMidday = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: LAGOS_TZ,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
    .format(utcMidday)
    .toUpperCase();
}

export function parseTimeToMinutes(timeStr: string | null | undefined): number | null {
  const parsed = parseClockTime(timeStr);
  if (!parsed) return null;
  return parsed.hour * 60 + parsed.minute;
}

export function isFixtureAlreadyStarted(
  fixtureDateKey: string,
  startTime: string | null | undefined,
  nowDateKey: string,
  nowMinutesLagos: number,
  graceMinutes: number = 10
): boolean {
  if (fixtureDateKey < nowDateKey) return true;
  if (fixtureDateKey > nowDateKey) return false;
  const startMin = parseTimeToMinutes(startTime);
  if (startMin === null) return false;
  return nowMinutesLagos > startMin + graceMinutes;
}

export function hasKnownFutureKickoff(
  fixtureDateKey: string | null | undefined,
  startTime: string | null | undefined,
  now: Date = new Date()
): { valid: boolean; reason?: string } {
  if (!fixtureDateKey || !isValidDateKey(fixtureDateKey)) {
    return { valid: false, reason: 'Fixture dateKey is missing or invalid.' };
  }
  const startMin = parseTimeToMinutes(startTime);
  if (startMin === null) {
    return { valid: false, reason: 'Fixture kickoff time is unknown or invalid.' };
  }
  const nowDateKey = getLagosDateKey(now);
  if (fixtureDateKey < nowDateKey) {
    return { valid: false, reason: `Fixture date ${fixtureDateKey} is in the past.` };
  }
  if (fixtureDateKey > nowDateKey) {
    return { valid: true };
  }
  const nowMinutesLagos = getLagosTimeMinutes(now);
  if (nowMinutesLagos >= startMin) {
    return {
      valid: false,
      reason: `Fixture kickoff (${startTime} WAT) is no longer in the future.`,
    };
  }
  return { valid: true };
}

export function getNext7AmLagosIso(now: Date = new Date()): string {
  return getNext0700LagosRun(now).toISOString();
}

export function normalizeTeamName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(fc|cf|sc|ac|as|us|cd|fk|sk|if|bk|afc|ssc|ud|rc|sd|ca|club)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function canonicalSelectionKey(
  market: string,
  selection: string,
  homeTeam: string,
  awayTeam: string
): string {
  const mkt = market.trim().toLowerCase();
  const sel = selection.trim().toLowerCase();
  const side = resolveSelectionSide(selection, homeTeam, awayTeam);
  if (!side) return `${mkt}::${sel}`;

  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let normalized = sel;
  for (const [team, label] of [
    [homeTeam, 'home'],
    [awayTeam, 'away'],
  ] as const) {
    const tLow = team.trim().toLowerCase();
    const tNorm = normalizeTeamName(team);
    for (const variant of new Set([tLow, tNorm].filter((v) => v.length >= 2))) {
      normalized = normalized.replace(new RegExp(`\\b${escapeRe(variant)}\\b`, 'g'), label);
    }
  }
  return `${mkt}::${side}::${normalized.replace(/\s+/g, ' ').trim()}`;
}

export function canonicalFixtureKey(
  dateKey: string,
  sport: string,
  homeTeam: string,
  awayTeam: string
): string {
  const h = canonicalTeamKey(homeTeam);
  const a = canonicalTeamKey(awayTeam);
  return `${dateKey}::${sport.toLowerCase()}::${h}::${a}`;
}

export function normalizeSport(
  sportHint: string | undefined,
  sectionName: string,
  league: string,
  extra?: { homeTeam?: string; awayTeam?: string; fixture?: string; rawMarket?: string; rawSelection?: string }
): string {
  return classifySportAndCompetition({
    sportHint,
    sectionName,
    league,
    homeTeam: extra?.homeTeam,
    awayTeam: extra?.awayTeam,
    fixture: extra?.fixture,
    rawMarket: extra?.rawMarket,
    rawSelection: extra?.rawSelection,
  }).sport;
}


const PERIOD_RE =
  /\b(?:1st|first|2nd|second|3rd|third|4th|fourth)\s*(?:half|period|quarter|set|map|innings?)\b|\b(?:first\s*5\s*innings|f5|map\s*\d+|set\s*\d+)\b/;

/** Period/half/quarter/innings/single-set/single-map markets require period scores; final scores are not enough. */
export function isPeriodMarket(market: string, selection: string = ''): boolean {
  const text = `${market} ${selection}`.toLowerCase();
  return PERIOD_RE.test(text) || /\bht\s*\/\s*ft\b|half\s*time/.test(text) || /^\s*(1st|2nd|3rd|4th)\s/.test(market.toLowerCase());
}

export function normalizeMarketAndSelection(
  rawSelection: string,
  sectionName: string,
  homeTeam: string,
  awayTeam: string
): { market: string; normalizedSelection: string } {
  const res = normalizeMarketStructured(rawSelection, sectionName, homeTeam, awayTeam);
  return {
    market: res.market,
    normalizedSelection: res.normalizedSelection,
  };
}

export function calculateImpliedProbability(decimalOdds: number | null): number | null {
  if (!decimalOdds || !Number.isFinite(decimalOdds) || decimalOdds <= 1.0) {
    return null;
  }
  return Number((1 / decimalOdds).toFixed(4));
}

export function calculateExpectedValue(
  estimatedProbability: number,
  decimalOdds: number | null
): number | null {
  if (!decimalOdds || !Number.isFinite(decimalOdds) || decimalOdds <= 1.0) {
    return null;
  }
  return Number((estimatedProbability * decimalOdds - 1).toFixed(4));
}

export function classifyValue(
  estimatedProbability: number,
  decimalOdds: number | null,
  expectedValue: number | null
): ValueClassification {
  if (expectedValue !== null && expectedValue >= 0.04) {
    if (estimatedProbability < 0.45 && (decimalOdds ?? 0) >= 2.4) {
      return 'SPECULATIVE_ODDS';
    }
    return 'GOOD_VALUE';
  }
  if (estimatedProbability >= 0.65 && (expectedValue === null || expectedValue >= -0.05)) {
    return 'HIGH_PROBABILITY';
  }
  if (estimatedProbability < 0.45 && (decimalOdds ?? 0) >= 2.5) {
    return 'SPECULATIVE_ODDS';
  }
  return 'LOW_VALUE';
}

export type NormalizedConfidenceTier =
  | 'VERY STRONG'
  | 'STRONG'
  | 'MODERATE'
  | 'HIGH RISK'
  | 'SOURCE ONLY'
  | 'REJECTED';

export function normalizeConfidenceTier(
  conf: ConfidenceLevel
): NormalizedConfidenceTier {
  switch (conf) {
    case 'VERY STRONG':
    case 'VERY HIGH CONFIDENCE':
      return 'VERY STRONG';
    case 'STRONG':
    case 'HIGH CONFIDENCE':
      return 'STRONG';
    case 'MODERATE':
    case 'MODERATE CONFIDENCE':
      return 'MODERATE';
    case 'HIGH RISK':
    case 'SPECULATIVE':
    case 'RISKY':
      return 'HIGH RISK';
    case 'SOURCE ONLY':
      return 'SOURCE ONLY';
    case 'REJECTED':
    default:
      return 'REJECTED';
  }
}

export function recalculateConfidenceTierFromProbability(
  estimatedProbability: number
): 'VERY STRONG' | 'STRONG' | 'MODERATE' | 'HIGH RISK' | 'REJECTED' | null {
  if (
    !Number.isFinite(estimatedProbability) ||
    estimatedProbability < 0.05 ||
    estimatedProbability > 0.95
  ) {
    return null;
  }
  if (estimatedProbability >= 0.78) return 'VERY STRONG';
  if (estimatedProbability >= 0.66) return 'STRONG';
  if (estimatedProbability >= 0.56) return 'MODERATE';
  if (estimatedProbability >= 0.44) return 'HIGH RISK';
  return 'REJECTED';
}

const TIER_RANK: Record<NormalizedConfidenceTier, number> = {
  'REJECTED': 0,
  'SOURCE ONLY': 1,
  'HIGH RISK': 2,
  'MODERATE': 3,
  'STRONG': 4,
  'VERY STRONG': 5,
};

export function minNormalizedConfidenceTier(
  a: NormalizedConfidenceTier,
  b: NormalizedConfidenceTier
): NormalizedConfidenceTier {
  return TIER_RANK[a] <= TIER_RANK[b] ? a : b;
}

export function classifyConfidenceAndDecision(params: {
  estimatedProbability: number;
  expectedValue: number | null;
  evidenceStrength: number; // 0 to 1
  hasConflict: boolean;
  isStaleOrInvalid: boolean;
  hasCompleteStatisticalData?: boolean;
  hasMarketModelCoverage?: boolean;
  isSportModelValidated?: boolean;
  marketImpliedProbability?: number | null;
  forceReject?: boolean;
}): { confidence: ConfidenceLevel; decision: DecisionStatus } {
  if (params.isStaleOrInvalid || params.forceReject) {
    return { confidence: 'REJECTED', decision: 'REJECTED' };
  }

  const {
    estimatedProbability: p,
    expectedValue: ev,
    evidenceStrength,
    hasConflict,
    hasCompleteStatisticalData = true,
    hasMarketModelCoverage = true,
    isSportModelValidated = true,
    marketImpliedProbability,
  } = params;

  if (!hasMarketModelCoverage || !isSportModelValidated) {
    return { confidence: 'SOURCE ONLY', decision: 'SOURCE_ONLY' };
  }

  const modelBookmakerGap =
    marketImpliedProbability !== null && marketImpliedProbability !== undefined
      ? p - marketImpliedProbability
      : 0;

  // 1. REJECTED: incoherent odds/value, deep negative EV, unverified noise, or severe unbacked divergence
  const hasStrongLowerProbValue =
    p >= 0.22 &&
    ev !== null &&
    ev >= 0.05 &&
    hasCompleteStatisticalData &&
    evidenceStrength >= 0.52 &&
    !hasConflict &&
    modelBookmakerGap <= 0.22;

  if (
    (!hasStrongLowerProbValue && p < 0.44) ||
    (ev !== null && ev < -0.08) ||
    evidenceStrength < 0.32 ||
    (hasConflict && p < 0.54) ||
    (modelBookmakerGap > 0.28 && !hasCompleteStatisticalData)
  ) {
    return { confidence: 'REJECTED', decision: 'REJECTED' };
  }

  // 2. HIGH RISK: unresolved conflict, thin empirical evidence, ANY negative EV (zero negative-EV tolerance), or unbacked low-prob pick
  if (
    hasConflict ||
    evidenceStrength < 0.44 ||
    (ev !== null && ev < 0) ||
    (!hasStrongLowerProbValue && p < 0.5) ||
    (!hasStrongLowerProbValue && p < 0.56 && (ev === null || ev < 0.03)) ||
    modelBookmakerGap > 0.24
  ) {
    return { confidence: 'HIGH RISK', decision: 'RISKY' };
  }

  // 3. VERY STRONG: high independent probability backed by complete statistical data, strong evidence, and non-negative EV
  if (
    p >= 0.78 &&
    hasCompleteStatisticalData &&
    evidenceStrength >= 0.66 &&
    (ev === null || ev >= 0) &&
    modelBookmakerGap <= 0.2
  ) {
    return { confidence: 'VERY STRONG', decision: 'PUBLISHED' };
  }

  // 4. STRONG: solid probability & reliable statistical evidence with non-negative EV
  if (
    p >= 0.66 &&
    evidenceStrength >= 0.52 &&
    (hasCompleteStatisticalData || evidenceStrength >= 0.6) &&
    (ev === null || ev >= 0) &&
    modelBookmakerGap <= 0.22
  ) {
    return { confidence: 'STRONG', decision: 'PUBLISHED' };
  }

  // 5. MODERATE: high-confidence threshold OR verified positive-EV market edge (no rigid universal 56% cutoff)
  if (
    (p >= 0.56 && (ev === null || ev >= 0)) ||
    (p >= 0.5 && ev !== null && ev >= 0.03) ||
    hasStrongLowerProbValue
  ) {
    return { confidence: 'MODERATE', decision: 'PUBLISHED' };
  }
  return { confidence: 'HIGH RISK', decision: 'RISKY' };
}

export type ScoreUnit = 'goals' | 'points' | 'runs' | 'sets' | 'games' | 'maps';
export type ScoreScope = 'REGULATION' | 'FINAL_INCL_OVERTIME';

// Sports whose standard main markets are settled on regulation time only (extra time / overtime /
// shoot-outs are excluded). For these, a score that includes overtime cannot settle a regulation market.
const REGULATION_TIME_SPORTS = new Set(['football', 'ice hockey', 'handball', 'field hockey', 'futsal', 'rugby']);
// Sports scored in sets / games / maps rather than goals / points.
const SET_SCORED_SPORTS = new Set(['tennis', 'table tennis', 'volleyball', 'badminton', 'esports']);

export function auditMarketSettlementSupport(
  sport: string,
  market: string,
  selection: string = ''
): { status: SettlementSupportStatus; reason: string } {
  const sLow = sport.trim().toLowerCase();
  const mLow = market.trim().toLowerCase();

  if (isPeriodMarket(market, selection)) {
    return {
      status: 'UNCONFIRMED',
      reason: `Period/half/quarter/set-specific market "${market}" lacks automated period-level feed settlement.`,
    };
  }

  if (/[+-]\d+(?:\.0|\.25|\.75)\b/.test(selection) || (mLow.includes('handicap') && /\b[+-]\d+\b/.test(selection) && !/\.\d/.test(selection))) {
    return {
      status: 'UNCONFIRMED',
      reason: 'Whole-number or quarter-line handicap conventions vary by bookmaker and are not auto-settled.',
    };
  }

  if (sLow === 'football') {
    if (
      mLow === 'correct score' ||
      mLow === 'match winner' ||
      mLow === 'match result (1x2)' ||
      mLow === 'double chance' ||
      mLow === 'draw no bet' ||
      mLow === 'both teams to score' ||
      mLow === 'handicap' ||
      mLow === 'team total' ||
      /^(over|under)\s+\d+(?:\.5)\s+goals$/i.test(mLow)
    ) {
      return {
        status: 'SUPPORTED',
        reason: 'Full-time 90-minute football score settlement verified via Football-Data / API-Sports / ESPN.',
      };
    }
    return { status: 'UNCONFIRMED', reason: `Football market "${market}" lacks automated score verification.` };
  }

  if (sLow === 'basketball') {
    if (
      mLow === 'match winner' ||
      mLow === 'match winner (incl. ot)' ||
      mLow === 'handicap' ||
      mLow === 'team total' ||
      /^(over|under)\s+\d+(?:\.5)\s+points$/i.test(mLow)
    ) {
      return {
        status: 'SUPPORTED',
        reason: 'Final basketball score (incl. OT) supported via ESPN / API-Sports for covered leagues.',
      };
    }
    return { status: 'UNCONFIRMED', reason: `Basketball market "${market}" lacks full automated settlement.` };
  }

  if (sLow === 'ice hockey') {
    if (mLow === 'match winner (incl. ot)' || mLow === 'moneyline') {
      return {
        status: 'PARTIAL',
        reason: 'OT/shootout-inclusive Ice Hockey Moneyline depends on providers clearly tagging regulation vs OT/SO scope.',
      };
    }
    if (mLow === 'match winner') {
      return {
        status: 'PARTIAL',
        reason: 'Ambiguous "Match Winner" (2-way ML vs regulation) stays UNCONFIRMED if game went to OT/SO without explicit scope.',
      };
    }
    if (
      mLow === 'match result (1x2)' ||
      mLow === 'double chance' ||
      mLow === 'draw no bet' ||
      mLow === 'handicap' ||
      mLow === 'team total' ||
      /^(over|under)\s+\d+(?:\.5)\s+goals$/i.test(mLow)
    ) {
      return {
        status: 'PARTIAL',
        reason: 'Regulation 60-minute score required; if a game goes to OT/SO and feed only exposes final incl. OT, settlement stays UNCONFIRMED.',
      };
    }
    return { status: 'UNCONFIRMED', reason: `Ice Hockey market "${market}" lacks settlement support.` };
  }

  if (sLow === 'tennis' || sLow === 'table tennis' || sLow === 'volleyball') {
    if (mLow === 'match winner' || mLow === 'set betting' || /^(over|under)\s+\d+(?:\.5)\s+sets$/i.test(mLow) || mLow === 'handicap') {
      return {
        status: 'PARTIAL',
        reason: `${sport} set-score settlement supported when unambiguous; retirements, walkovers, and game/point totals remain UNCONFIRMED without granular logs.`,
      };
    }
    return {
      status: 'UNCONFIRMED',
      reason: `${sport} market "${market}" requires point-by-point or game-level score feeds not reliably available.`,
    };
  }

  if (sLow === 'baseball') {
    if (mLow === 'match winner' || mLow === 'handicap' || mLow === 'team total' || /^(over|under)\s+\d+(?:\.5)\s+(runs|goals)$/i.test(mLow)) {
      return {
        status: 'PARTIAL',
        reason: 'MLB run scores supported (extra innings included); same-day doubleheaders with ambiguous timestamps stay UNCONFIRMED.',
      };
    }
    return { status: 'UNCONFIRMED', reason: `Baseball market "${market}" lacks settlement support.` };
  }

  if (sLow === 'handball' || sLow === 'rugby' || sLow === 'field hockey' || sLow === 'esports') {
    return {
      status: 'PARTIAL',
      reason: `${sport} lacks consistently verified free final-score feeds across all competitions; ambiguous feeds stay UNCONFIRMED.`,
    };
  }

  return {
    status: 'UNCONFIRMED',
    reason: `No verified automated settlement pipeline exists for ${sport} (${market}).`,
  };
}

function stripMarketSelectionNoise(sel: string): string {
  return sel
    .replace(/\((?:1|2|x|gg|ng)\)/gi, ' ')
    .replace(/\b(?:draw no bet|dnb|win to nil|to win either half|win either half|clean sheet|over|under|goals?|points?|runs?|sets?|maps?|games?|handicap|spread|run\s*line|puck\s*line|win|to win|yes|no|home|away|or draw)\b/gi, ' ')
    .replace(/[+-]\d+(?:\.\d+)?/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\b/g, ' ')
    .replace(/[&/,:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveSelectionSide(sel: string, homeTeam: string, awayTeam: string): 'home' | 'away' | null {
  const lowSel = sel.toLowerCase();
  const homeMarker = /\(1\)|\bhome\b/.test(lowSel);
  const awayMarker = /\(2\)|\baway\b/.test(lowSel);
  if (homeMarker && !awayMarker) return 'home';
  if (awayMarker && !homeMarker) return 'away';

  const cleanedSel = stripMarketSelectionNoise(sel);
  if (cleanedSel) {
    const simH = teamSimilarity(cleanedSel, homeTeam);
    const simA = teamSimilarity(cleanedSel, awayTeam);
    if (simH >= TEAM_MATCH_THRESHOLD && simH > simA + 0.1) return 'home';
    if (simA >= TEAM_MATCH_THRESHOLD && simA > simH + 0.1) return 'away';
  }

  const hLow = homeTeam.toLowerCase().trim();
  const aLow = awayTeam.toLowerCase().trim();
  const selQual = extractTeamQualifiers(sel).qualifiers;
  const hQualOk = sameQualifiers(selQual, extractTeamQualifiers(homeTeam).qualifiers);
  const aQualOk = sameQualifiers(selQual, extractTeamQualifiers(awayTeam).qualifiers);

  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const boundaryMatch = (haystack: string, needle: string): boolean => {
    if (!needle) return false;
    const re = new RegExp(`(?<![a-z0-9])${escapeRe(needle)}(?![a-z0-9])`, 'i');
    return re.test(haystack);
  };

  const hIn = hQualOk && boundaryMatch(lowSel, hLow);
  const aIn = aQualOk && boundaryMatch(lowSel, aLow);
  if (hIn && !aIn) return 'home';
  if (aIn && !hIn) return 'away';
  if (hIn && aIn) {
    if (hLow.length > aLow.length && boundaryMatch(hLow, aLow)) return 'home';
    if (aLow.length > hLow.length && boundaryMatch(aLow, hLow)) return 'away';
  }
  return null;
}

/**
 * Settles one market from a verified score. It never guesses:
 *  - retired / walkover / postponed / abandoned fixtures are not guessed;
 *  - period (half / period / quarter) markets need period scores and stay UNCONFIRMED;
 *  - set/game/map/runs-scored sports only settle markets that match the supplied score unit;
 *  - regulation-time sports refuse scores that include extra time / overtime / shootout
 *    (except explicitly OT-inclusive markets like Basketball or explicit Ice Hockey OT Moneyline);
 *  - ambiguous handicap conventions (whole or quarter lines) stay UNCONFIRMED.
 */
export function settlePredictionMarket(params: {
  market: string;
  selection: string;
  homeTeam: string;
  awayTeam: string;
  homeScore: number | null;
  awayScore: number | null;
  eventState?: 'FINISHED' | 'POSTPONED' | 'ABANDONED' | 'CANCELLED' | 'RETIRED' | 'WALKOVER' | 'UNCONFIRMED';
  sport?: string;
  scoreUnit?: ScoreUnit;
  scoreScope?: ScoreScope;
  wentToOvertime?: boolean;
}): { status: PredictionStatus; notes: string } {
  const { market, selection, homeTeam, awayTeam, homeScore, awayScore, eventState } = params;
  const sport = (params.sport ?? '').toLowerCase();

  if (eventState === 'POSTPONED') {
    return { status: 'POSTPONED', notes: 'Event postponed; no outcome is assumed until it is played or officially voided.' };
  }
  if (eventState === 'ABANDONED') {
    return { status: 'ABANDONED', notes: 'Event abandoned; no outcome is assumed. Settlement depends on the bookmaker rules.' };
  }
  if (eventState === 'CANCELLED') {
    return { status: 'VOID', notes: 'Event cancelled; selection voided.' };
  }
  if (eventState === 'RETIRED') {
    return {
      status: 'RESULT UNCONFIRMED',
      notes: 'Retirement recorded. Settlement depends on the bookmaker retirement rules, so no outcome is assumed.',
    };
  }
  if (eventState === 'WALKOVER') {
    return {
      status: 'RESULT UNCONFIRMED',
      notes: 'Walkover recorded. Bookmaker walkover settlement rules vary (void vs advance), so no outcome is assumed.',
    };
  }
  if (
    eventState === 'UNCONFIRMED' ||
    homeScore === null ||
    awayScore === null ||
    !Number.isFinite(homeScore) ||
    !Number.isFinite(awayScore)
  ) {
    return { status: 'RESULT UNCONFIRMED', notes: 'Verified final score could not be confirmed.' };
  }

  const defaultUnit: ScoreUnit = SET_SCORED_SPORTS.has(sport)
    ? sport === 'esports'
      ? 'maps'
      : 'sets'
    : sport === 'basketball' || sport === 'rugby' || sport === 'american football'
      ? 'points'
      : sport === 'baseball'
        ? 'runs'
        : 'goals';
  const unit: ScoreUnit = params.scoreUnit ?? defaultUnit;
  const sel = selection.toLowerCase();
  const mkt = market.toLowerCase();
  const hLow = homeTeam.toLowerCase().trim();
  const aLow = awayTeam.toLowerCase().trim();
  const unconfirmed = (why: string) => ({ status: 'RESULT UNCONFIRMED' as PredictionStatus, notes: why });

  // Period markets need period scores, which no configured provider supplies.
  if (isPeriodMarket(market, selection)) {
    return unconfirmed(`Period market "${market}: ${selection}" requires half/period score verification that is not available.`);
  }

  // Regulation-time sports vs explicitly OT-inclusive markets
  const isExplicitHockeyOtWinner =
    sport === 'ice hockey' &&
    (mkt.includes('incl. ot') || mkt.includes('moneyline') || mkt.includes('including overtime'));
  if (
    REGULATION_TIME_SPORTS.has(sport) &&
    params.wentToOvertime &&
    params.scoreScope !== 'REGULATION' &&
    !isExplicitHockeyOtWinner
  ) {
    return unconfirmed(
      'Match went beyond regulation time and only an overtime-inclusive score is available; regulation-time markets are not settled from it.'
    );
  }
  if (isExplicitHockeyOtWinner && params.wentToOvertime && params.scoreScope === 'REGULATION') {
    return unconfirmed(
      'OT-inclusive Ice Hockey Moneyline cannot be settled from regulation-only score when the match went to overtime/shootout.'
    );
  }

  const total = homeScore + awayScore;
  const isWinnerMarket =
    mkt === 'match winner' ||
    mkt === 'match winner (incl. ot)' ||
    mkt === 'match result (1x2)' ||
    mkt === 'double chance' ||
    mkt === 'draw no bet';

  // Set/game/map-scored sports: the supplied unit must match what the market measures.
  if (unit === 'sets' || unit === 'maps') {
    const unitNoun = unit === 'maps' ? 'maps' : 'sets';
    const isSetWinnerOrSetMarket =
      mkt === 'match winner' ||
      mkt === 'set betting' ||
      mkt === 'map betting' ||
      mkt === 'handicap' ||
      new RegExp(`^(over|under)\\s+\\d+(?:\\.\\d+)?\\s+${unitNoun}$`, 'i').test(mkt);
    if (!isSetWinnerOrSetMarket || /\b(games|points)\b/i.test(mkt)) {
      return unconfirmed(
        `Provider supplied ${unitNoun} scores (${homeScore}-${awayScore}); market "${market}" needs games/points totals, so it is not settled from ${unitNoun}.`
      );
    }
    if (mkt === 'set betting' || mkt === 'map betting') {
      const exactSetMatch = sel.match(/(\d+)\s*[-:]\s*(\d+)/);
      if (exactSetMatch) {
        const expH = Number(exactSetMatch[1]);
        const expA = Number(exactSetMatch[2]);
        return {
          status: homeScore === expH && awayScore === expA ? 'WON' : 'LOST',
          notes: `Final ${unitNoun} score ${homeScore}-${awayScore} vs predicted ${expH}-${expA}.`,
        };
      }
      return unconfirmed(`Set/Map betting "${selection}" requires exact set-score match.`);
    }
  } else if (unit === 'games') {
    if (isWinnerMarket || mkt === 'set betting' || mkt.includes('sets')) {
      return unconfirmed(
        `Provider supplied game totals (${homeScore}-${awayScore}); match/set outcomes are decided by sets and cannot be inferred from games.`
      );
    }
  } else if (sport === 'baseball' && unit !== 'runs' && unit !== 'points') {
    return unconfirmed(`Baseball market requires runs score unit; received incompatible unit "${unit}".`);
  }

  // 1. Correct Score
  const csMatch = sel.match(/^\s*(\d+)\s*[-:]\s*(\d+)\s*$/);
  if (mkt.includes('correct score') && csMatch) {
    const expH = Number(csMatch[1]);
    const expA = Number(csMatch[2]);
    return {
      status: homeScore === expH && awayScore === expA ? 'WON' : 'LOST',
      notes: `Final score ${homeScore}-${awayScore} vs predicted ${expH}-${expA}.`,
    };
  }

  // 2. Result & Total combo (e.g. "Alpha Win & Over 1.5")
  if (mkt.includes('result & total') || (sel.includes('&') && (sel.includes('over') || sel.includes('under')))) {
    const lineMatch = sel.match(/(over|under)\s*(\d+(?:\.\d+)?)/);
    if (lineMatch) {
      const threshold = Number(lineMatch[2]);
      if (Number.isInteger(threshold)) {
        return unconfirmed(`Combo with whole-number total line ${threshold} may push; not settled automatically.`);
      }
      const side = resolveSelectionSide(sel.replace(/(over|under)\s*\d+(?:\.\d+)?/g, ' '), hLow, aLow);
      if (!side) return unconfirmed(`Could not tell which team the combo "${selection}" refers to.`);
      const ouPass = lineMatch[1] === 'over' ? total > threshold : total < threshold;
      const resultPass = side === 'home' ? homeScore > awayScore : awayScore > homeScore;
      return {
        status: ouPass && resultPass ? 'WON' : 'LOST',
        notes: `Final score ${homeScore}-${awayScore} (total ${total}) for combo "${selection}".`,
      };
    }
  }

  // 3. Handicap: only half-point lines are settled (no push / Asian-vs-European ambiguity).
  const hcapMatch = sel.match(/([+-]\d+(?:\.\d+)?)/);
  if (mkt.includes('handicap') && hcapMatch) {
    const spread = Number(hcapMatch[1]);
    if (Math.abs(spread * 2 - Math.round(spread * 2)) > 1e-9 || Number.isInteger(spread) || Math.abs(spread % 1) !== 0.5) {
      return unconfirmed(`Handicap line ${spread} is a whole or quarter line; push/half-win rules vary by bookmaker market, so it is not settled automatically.`);
    }
    const side = resolveSelectionSide(sel, hLow, aLow);
    if (!side) return unconfirmed(`Could not tell which side the handicap "${selection}" refers to.`);
    const adjDiff = side === 'away' ? awayScore + spread - homeScore : homeScore + spread - awayScore;
    return {
      status: adjDiff > 0 ? 'WON' : 'LOST',
      notes: `Final score ${homeScore}-${awayScore} settled with ${spread} handicap.`,
    };
  }

  // 4. Team Total
  if (mkt.includes('team total')) {
    const ouMatch = sel.match(/(over|under)\s*(\d+(?:\.\d+)?)/);
    if (ouMatch) {
      const threshold = Number(ouMatch[2]);
      const side = resolveSelectionSide(sel.replace(/(over|under)\s*\d+(?:\.\d+)?/g, ' '), hLow, aLow);
      if (!side) return unconfirmed(`Could not tell which team the team total "${selection}" refers to.`);
      const teamScore = side === 'away' ? awayScore : homeScore;
      if (teamScore === threshold) return { status: 'VOID', notes: `Team total exact line push (${teamScore}).` };
      return {
        status: (ouMatch[1] === 'over' ? teamScore > threshold : teamScore < threshold) ? 'WON' : 'LOST',
        notes: `Team scored ${teamScore} (${homeScore}-${awayScore}) vs ${ouMatch[1]} ${threshold}.`,
      };
    }
  }

  // 5. Both Teams To Score
  if (mkt.includes('both teams to score') || /\bbtts\b/.test(sel) || sel === 'gg' || sel === 'ng') {
    const bothScored = homeScore > 0 && awayScore > 0;
    const isNo = /\bno\b/.test(sel) || /\bng\b/.test(sel);
    return {
      status: (isNo ? !bothScored : bothScored) ? 'WON' : 'LOST',
      notes: `Final score ${homeScore}-${awayScore}; ${bothScored ? 'both teams scored' : 'clean sheet kept'}.`,
    };
  }

  // 6. Over / Under Totals
  const ouMatch = sel.match(/\b(over|under)\s*(\d+(?:\.\d+)?)\b/);
  if (ouMatch && mkt !== 'team total') {
    const threshold = Number(ouMatch[2]);
    if (total === threshold) {
      return { status: 'VOID', notes: `Exact line push (${total} vs ${threshold}).` };
    }
    return {
      status: (ouMatch[1] === 'over' ? total > threshold : total < threshold) ? 'WON' : 'LOST',
      notes: `Final total ${total} (${homeScore}-${awayScore}) vs ${ouMatch[1]} ${threshold}.`,
    };
  }

  // 7. Double Chance
  if (mkt.includes('double chance') || /\b(1x|x2|12)\b/.test(sel)) {
    if (sel.includes('1x') || sel.includes('home or draw')) {
      return { status: homeScore >= awayScore ? 'WON' : 'LOST', notes: `Final score ${homeScore}-${awayScore} settled for 1X.` };
    }
    if (sel.includes('x2') || sel.includes('2x') || sel.includes('away or draw') || sel.includes('draw or')) {
      return { status: awayScore >= homeScore ? 'WON' : 'LOST', notes: `Final score ${homeScore}-${awayScore} settled for X2.` };
    }
    if (/\b12\b/.test(sel) || sel.includes('home or away')) {
      return { status: homeScore !== awayScore ? 'WON' : 'LOST', notes: `Final score ${homeScore}-${awayScore} settled for 12.` };
    }
  }

  // 7b. Props that need period / set data
  if (mkt.includes('win either half') || mkt.includes('win both halves') || mkt.includes('set betting')) {
    return unconfirmed(`Market "${market}: ${selection}" requires period/half/set score verification beyond the full-time score (${homeScore}-${awayScore}).`);
  }
  if (mkt.includes('win to nil')) {
    const side = resolveSelectionSide(sel, hLow, aLow);
    if (!side) return unconfirmed(`Could not tell which team "${selection}" refers to.`);
    const won = side === 'away' ? awayScore > homeScore && homeScore === 0 : homeScore > awayScore && awayScore === 0;
    return { status: won ? 'WON' : 'LOST', notes: `Final score ${homeScore}-${awayScore} settled for Win to Nil.` };
  }
  if (mkt.includes('clean sheet')) {
    const side = resolveSelectionSide(sel, hLow, aLow);
    if (!side) return unconfirmed(`Could not tell which team "${selection}" refers to.`);
    const clean = side === 'away' ? homeScore === 0 : awayScore === 0;
    const isNo = /\b(no|not)\b/.test(sel);
    return { status: (isNo ? !clean : clean) ? 'WON' : 'LOST', notes: `Final score ${homeScore}-${awayScore} settled for Clean Sheet.` };
  }
  if (mkt.includes('draw no bet') || /\bdnb\b/.test(sel)) {
    if (homeScore === awayScore) return { status: 'VOID', notes: `Draw No Bet push (${homeScore}-${awayScore}).` };
    const side = resolveSelectionSide(sel, hLow, aLow);
    if (!side) return unconfirmed(`Could not tell which team "${selection}" refers to.`);
    return {
      status: (side === 'away' ? awayScore > homeScore : homeScore > awayScore) ? 'WON' : 'LOST',
      notes: `Final score ${homeScore}-${awayScore} settled for Draw No Bet.`,
    };
  }

  // 8. Draw
  if (sel === 'draw (x)' || sel === 'draw' || sel === 'x') {
    return { status: homeScore === awayScore ? 'WON' : 'LOST', notes: `Final score ${homeScore}-${awayScore} settled for Draw.` };
  }

  // 9. Match Winner / 1X2
  if (
    mkt === 'match winner' ||
    mkt === 'match winner (incl. ot)' ||
    mkt === 'match result (1x2)' ||
    sel === 'home win' ||
    sel === 'away win' ||
    sel === '1' ||
    sel === '2' ||
    /\((1|2)\)/.test(sel)
  ) {
    const side = resolveSelectionSide(sel, hLow, aLow);
    if (side === 'home') {
      return { status: homeScore > awayScore ? 'WON' : 'LOST', notes: `Final score ${homeScore}-${awayScore} settled for ${homeTeam} Win.` };
    }
    if (side === 'away') {
      return { status: awayScore > homeScore ? 'WON' : 'LOST', notes: `Final score ${homeScore}-${awayScore} settled for ${awayTeam} Win.` };
    }
    if (sel === '1') return { status: homeScore > awayScore ? 'WON' : 'LOST', notes: `Final score ${homeScore}-${awayScore} settled for Home Win.` };
    if (sel === '2') return { status: awayScore > homeScore ? 'WON' : 'LOST', notes: `Final score ${homeScore}-${awayScore} settled for Away Win.` };
  }

  return unconfirmed(`Unrecognized market rule for "${market}: ${selection}" at score ${homeScore}-${awayScore}.`);
}
