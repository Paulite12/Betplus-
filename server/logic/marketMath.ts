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
  ValueClassification,
} from '../../src/types/prediction';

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
  if (!timeStr) return null;
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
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

export function getNext7AmLagosIso(now: Date = new Date()): string {
  const currentKey = getLagosDateKey(now);
  const currentMin = getLagosTimeMinutes(now);
  const [y, m, d] = currentKey.split('-').map(Number);
  // Africa/Lagos is UTC+1 year-round (no DST)
  const targetDayOffset = currentMin >= 7 * 60 ? 1 : 0;
  const targetUtc = new Date(Date.UTC(y, m - 1, d + targetDayOffset, 6, 0, 0));
  return targetUtc.toISOString();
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
  league: string
): string {
  const combined = `${sportHint || ''} ${sectionName} ${league}`.toLowerCase();

  if (/\b(table tennis|tt cup|setka cup|wtt)\b/.test(combined)) return 'Table Tennis';
  if (/\b(field hockey|fih pro league|euro hockey league)\b/.test(combined)) return 'Field Hockey';
  if (/\b(ice hockey|nhl|khl|shl|ahl|liiga|del)\b/.test(combined) || /\bhockey\b/.test(combined)) return 'Ice Hockey';
  if (/\b(volleyball|cev|plusliga|superlega)\b/.test(combined)) return 'Volleyball';
  if (/\b(handball|ehf|ihf|handball-?bundesliga)\b/.test(combined)) return 'Handball';
  if (/\b(baseball|mlb|npb|kbo)\b/.test(combined)) return 'Baseball';
  if (/\b(rugby|six nations|super rugby|premiership rugby|top 14|united rugby championship|\burc\b)\b/.test(combined)) return 'Rugby';
  if (/\b(esports?|dota\s*2?|cs2|cs:go|counter[- ]strike|league of legends|\blol\b|\blck\b|\blpl\b|\blec\b|valorant|\bvct\b)\b/.test(combined)) return 'Esports';
  if (/\b(tennis|atp|wta|itf|challenger men|challenger women|wimbledon|roland garros|us open|australian open)\b/.test(combined)) return 'Tennis';

  // NCAA alone is ambiguous; do not silently classify American football as basketball.
  if (/\bncaa\s+(?:men'?s?\s+)?basketball\b/.test(combined) || /\b(basketball|nba|euroleague|nkl|acb|wnba|ncb)\b/.test(combined)) {
    return 'Basketball';
  }
  if (
    /\bncaa\s+(?:american\s+)?football\b/.test(combined) ||
    /\b(football|soccer|epl|premier league|championship|league one|league two|la liga|laliga|laliga\s*2|segunda division|serie a|serie b|bundesliga|2\.?\s*bundesliga|3\.?\s*liga|ligue 1|ligue 2|eredivisie|primeira liga|liga portugal|mls|major league soccer|uefa champions league|europa league|conference league|fa cup|copa del rey|copa america|world cup|afcon|africa cup of nations|jupiler|pro league|superliga|super league|super lig|division profesional|primera [abc]|primera division|liga pro|ekstraklasa|allsvenskan|eliteserien|friendly international|international friendlies|welsh cup|premiership|brasileirao|liga mx|npfl|goals|btts|double chance|correct score)\b/.test(
      combined
    )
  ) {
    return 'Football';
  }

  return 'Unknown';
}


const PERIOD_RE =
  /\b(?:1st|first|2nd|second|3rd|third|4th|fourth)\s*(?:half|period|quarter|set|map|innings?)\b|\b(?:first\s*5\s*innings|f5|map\s*\d+|set\s*\d+)\b/;

/** Period/half/quarter/innings/single-set/single-map markets require period scores; final scores are not enough. */
export function isPeriodMarket(market: string, selection: string = ''): boolean {
  const text = `${market} ${selection}`.toLowerCase();
  return PERIOD_RE.test(text) || /\bht\s*\/\s*ft\b|half\s*time/.test(text) || /^\s*(1st|2nd|3rd|4th)\s/.test(market.toLowerCase());
}

function formatPeriodLabel(text: string): string | null {
  const f5Match = text.match(/\b(first\s*5\s*innings|f5)\b/i);
  if (f5Match) return 'First 5 Innings';
  const ordMatch = text.match(
    /\b(1st|first|2nd|second|3rd|third|4th|fourth)\s*(half|quarter|period|set|map|innings?)\b/i
  );
  if (ordMatch) {
    const ordLow = ordMatch[1].toLowerCase();
    const ord =
      ordLow === '1st' || ordLow === 'first'
        ? '1st'
        : ordLow === '2nd' || ordLow === 'second'
          ? '2nd'
          : ordLow === '3rd' || ordLow === 'third'
            ? '3rd'
            : '4th';
    const unitRaw = ordMatch[2].toLowerCase();
    const unit = unitRaw.startsWith('inning')
      ? 'Inning'
      : unitRaw[0].toUpperCase() + unitRaw.slice(1);
    return `${ord} ${unit}`;
  }
  const numSubMatch = text.match(/\b(map|set)\s*(\d+)\b/i);
  if (numSubMatch) {
    const u = numSubMatch[1][0].toUpperCase() + numSubMatch[1].slice(1).toLowerCase();
    return `${u} ${numSubMatch[2]}`;
  }
  return null;
}

export function normalizeMarketAndSelection(
  rawSelection: string,
  sectionName: string,
  homeTeam: string,
  awayTeam: string
): { market: string; normalizedSelection: string } {
  const s = rawSelection.trim();
  const low = s.toLowerCase();
  const hLow = homeTeam.toLowerCase().trim();
  const aLow = awayTeam.toLowerCase().trim();

  // Period/quarter/innings/single-set/single-map markets must never fall through to full-match models or mappings.
  const sectionLow = sectionName.toLowerCase();
  const isFullMatchSetOrMapBetting = /\b(to win a set|win a set|set betting|to win a map|win a map|map betting)\b/i.test(
    `${sectionLow} ${low}`
  );
  const periodLabel = isFullMatchSetOrMapBetting
    ? null
    : formatPeriodLabel(sectionLow) ?? formatPeriodLabel(low);
  if (periodLabel) {
    const periodOu = low.match(/\b(over|under)\s*(\d+(?:\.\d+)?)(?:\s*(sets?|maps?|runs?|games?|points?|goals?))?/i);
    if (periodOu) {
      const side = periodOu[1][0].toUpperCase() + periodOu[1].slice(1).toLowerCase();
      const line = periodOu[2];
      const uRaw = (periodOu[3] || '').toLowerCase();
      const unit = uRaw.startsWith('run') || /run|inning|f5/i.test(`${sectionLow} ${low}`)
        ? 'Runs'
        : uRaw.startsWith('point') || /point|quarter|basketball/i.test(`${sectionLow} ${low}`)
          ? 'Points'
          : uRaw.startsWith('game')
            ? 'Games'
            : 'Goals';
      return {
        market: `${periodLabel} ${side} ${line} ${unit}`,
        normalizedSelection: `${side} ${line} ${unit}`,
      };
    }
    if (/1x2|result|winner|match odds/i.test(`${sectionLow} ${low}`)) {
      return { market: `${periodLabel} 1X2`, normalizedSelection: s };
    }
    return { market: `${periodLabel} Market`, normalizedSelection: s };
  }

  // Correct Score e.g. "2-1", "2:1", "Correct Score (1-3)", "Correct Score 2-0"
  const exactScoreMatch = s.match(/^\s*(?:correct\s*score\s*)?\(?\s*(\d{1,2})\s*[-:]\s*(\d{1,2})\s*\)?\s*$/i);
  const embeddedScoreMatch =
    low.includes('correct score') || sectionLow.includes('correct score')
      ? s.match(/(\d{1,2})\s*[-:]\s*(\d{1,2})/)
      : null;
  const csMatch = exactScoreMatch ?? embeddedScoreMatch;
  if (csMatch) {
    return {
      market: 'Correct Score',
      normalizedSelection: `${csMatch[1]}-${csMatch[2]}`,
    };
  }

  // Combo: Home/Away + Over/Under
  if ((low.includes('and over') || low.includes('& over') || low.includes('and under'))) {
    const line = low.match(/(over|under)\s*(\d+(?:\.\d+)?)/i);
    if (line) {
      const ou = `${line[1][0].toUpperCase()}${line[1].slice(1).toLowerCase()} ${line[2]}`;
      const stripLine = low.replace(/(over|under)\s*\d+(?:\.\d+)?/gi, ' ');
      if (aLow && low.includes(aLow)) {
        return { market: 'Result & Total Goals', normalizedSelection: `${awayTeam} Win & ${ou}` };
      }
      if (hLow && low.includes(hLow)) {
        return { market: 'Result & Total Goals', normalizedSelection: `${homeTeam} Win & ${ou}` };
      }
      if (/\b1\b/.test(stripLine) || stripLine.includes('home')) {
        return { market: 'Result & Total Goals', normalizedSelection: `${homeTeam} Win & ${ou}` };
      }
      if (/\b2\b/.test(stripLine) || stripLine.includes('away')) {
        return { market: 'Result & Total Goals', normalizedSelection: `${awayTeam} Win & ${ou}` };
      }
    }
  }

  // Handicap / Spread / Run Line / Puck Line e.g. "Mazeikiai +13.5 Handicap" or "Home -1.5"
  const hcapMatch = s.match(/([+-]\d+(?:\.\d+)?)\s*(?:handicap|ah|spread|run\s*line|puck\s*line|sets?|maps?)?/i);
  if (
    /\b(handicap|run\s*line|puck\s*line)\b/i.test(low) ||
    (hcapMatch && (low.includes('+') || low.includes('-')) && !low.includes('over') && !low.includes('under'))
  ) {
    const val = hcapMatch?.[1] ?? '';
    if (low.includes(aLow) || low.includes('away')) {
      return { market: 'Handicap', normalizedSelection: `${awayTeam} ${val}`.trim() };
    }
    if (low.includes(hLow) || low.includes('home')) {
      return { market: 'Handicap', normalizedSelection: `${homeTeam} ${val}`.trim() };
    }
    return { market: 'Handicap', normalizedSelection: s };
  }

  // Team Over/Under e.g. "Burgan to Score Over 1.5 Goals"
  const teamOverMatch = low.match(/(?:to score|team)\s*(over|under)\s*(\d+(?:\.\d+)?)/i);
  if (teamOverMatch) {
    const ou = `${teamOverMatch[1][0].toUpperCase()}${teamOverMatch[1].slice(1)} ${teamOverMatch[2]}`;
    if (low.includes(aLow)) {
      return { market: 'Team Total', normalizedSelection: `${awayTeam} ${ou}` };
    }
    return { market: 'Team Total', normalizedSelection: `${homeTeam} ${ou}` };
  }

  // Both Teams to Score
  if (
    low === 'gg' ||
    low === 'btts' ||
    low === 'btts yes' ||
    low === 'both teams to score' ||
    low.includes('both teams to score - yes') ||
    low.includes('yes (gg)')
  ) {
    return { market: 'Both Teams To Score', normalizedSelection: 'BTTS Yes (GG)' };
  }
  if (low === 'ng' || low === 'btts no' || low.includes('no goal') || low.includes('both teams to score - no')) {
    return { market: 'Both Teams To Score', normalizedSelection: 'BTTS No (NG)' };
  }

  // Period / Prop markets that must NOT be misclassified as Full-Time Match Winner
  if (low.includes('win either half')) {
    return { market: 'Win Either Half', normalizedSelection: s };
  }
  if (low.includes('win both halves')) {
    return { market: 'Win Both Halves', normalizedSelection: s };
  }
  if (low.includes('win to nil')) {
    return { market: 'Win to Nil', normalizedSelection: s };
  }
  if (low.includes('clean sheet')) {
    return { market: 'Clean Sheet', normalizedSelection: s };
  }
  if (/\b(win a set|win 1st set|win 2nd set|1st set|2nd set|set betting)\b/i.test(low)) {
    return { market: 'Set Betting', normalizedSelection: s };
  }
  if (/\b(win a map|win 1 map|win 1st map|map betting)\b/i.test(low)) {
    return { market: 'Map Betting', normalizedSelection: s };
  }
  if (low.includes('draw no bet') || /\bdnb\b/i.test(low)) {
    if (aLow && low.includes(aLow)) {
      return { market: 'Draw No Bet', normalizedSelection: `${awayTeam} DNB` };
    }
    if (hLow && low.includes(hLow)) {
      return { market: 'Draw No Bet', normalizedSelection: `${homeTeam} DNB` };
    }
    return { market: 'Draw No Bet', normalizedSelection: s };
  }
  if (/\b(1st half|first half|2nd half|second half|half time|ht\/ft)\b/i.test(low)) {
    return { market: 'Half Time Market', normalizedSelection: s };
  }

  // Double Chance (supports codes, generic phrases, and exact team names e.g. "Lyon or Marseille")
  if (low === '1x' || low === 'home or draw' || (hLow && low === `${hLow} or draw`) || low === '1 or x') {
    return { market: 'Double Chance', normalizedSelection: `1X (${homeTeam} or Draw)` };
  }
  if (low === 'x2' || low === '2x' || low === 'away or draw' || (aLow && low === `${aLow} or draw`) || low === 'draw or away') {
    return { market: 'Double Chance', normalizedSelection: `X2 (Draw or ${awayTeam})` };
  }
  if (
    low === '12' ||
    low === 'home or away' ||
    low === '1 or 2' ||
    (hLow && aLow && (low === `${hLow} or ${aLow}` || low === `${aLow} or ${hLow}`))
  ) {
    return { market: 'Double Chance', normalizedSelection: `12 (${homeTeam} or ${awayTeam})` };
  }
  if (low.includes(' or ') && !low.includes('over') && !low.includes('under')) {
    const parts = low.split(/\s+or\s+/).map((p) => p.trim()).filter(Boolean);
    if (parts.length === 2) {
      const [p1, p2] = parts;
      if (p1 === 'draw' || p2 === 'draw') {
        const teamPart = p1 === 'draw' ? p2 : p1;
        const simH = teamSimilarity(teamPart, homeTeam);
        const simA = teamSimilarity(teamPart, awayTeam);
        if (simH >= TEAM_MATCH_THRESHOLD && simH > simA) {
          return { market: 'Double Chance', normalizedSelection: `1X (${homeTeam} or Draw)` };
        }
        if (simA >= TEAM_MATCH_THRESHOLD && simA > simH) {
          return { market: 'Double Chance', normalizedSelection: `X2 (Draw or ${awayTeam})` };
        }
      } else {
        const directMatch =
          teamSimilarity(p1, homeTeam) >= TEAM_MATCH_THRESHOLD &&
          teamSimilarity(p2, awayTeam) >= TEAM_MATCH_THRESHOLD;
        const swappedMatch =
          teamSimilarity(p1, awayTeam) >= TEAM_MATCH_THRESHOLD &&
          teamSimilarity(p2, homeTeam) >= TEAM_MATCH_THRESHOLD;
        if (directMatch || swappedMatch) {
          return { market: 'Double Chance', normalizedSelection: `12 (${homeTeam} or ${awayTeam})` };
        }
      }
    }
  }

  // Over / Under Totals (preserve Sets, Maps, Runs, Games, Points, or Goals unit)
  const ouMatch = low.match(/\b(over|under)\s*(\d+(?:\.\d+)?)(?:\s*(sets?|maps?|runs?|games?|points?|goals?))?\b/);
  if (ouMatch) {
    const side = ouMatch[1] === 'over' ? 'Over' : 'Under';
    const line = ouMatch[2];
    const unitRaw = (ouMatch[3] || '').toLowerCase();
    const unit = unitRaw.startsWith('set')
      ? 'Sets'
      : unitRaw.startsWith('map')
        ? 'Maps'
        : unitRaw.startsWith('run')
          ? 'Runs'
          : unitRaw.startsWith('game')
            ? 'Games'
            : unitRaw.startsWith('point') || low.includes('point')
              ? 'Points'
              : unitRaw.startsWith('goal')
                ? 'Goals'
                : /\b(basketball|nba|wnba|ncaa|rugby)\b/.test(sectionLow)
                  ? 'Points'
                  : /\b(baseball|mlb)\b/.test(sectionLow)
                    ? 'Runs'
                    : 'Goals';
    return {
      market: `${side} ${line} ${unit}`,
      normalizedSelection: `${side} ${line} ${unit}`,
    };
  }

  // Draw
  if (low === 'x' || low === 'draw' || low === 'tie') {
    return { market: 'Match Result (1X2)', normalizedSelection: 'Draw (X)' };
  }

  // Home / Away Win
  if (
    low === '1' ||
    low === 'home' ||
    low === 'home win' ||
    low === `${hLow} to win` ||
    low === `${hLow} win` ||
    (hLow && low === hLow)
  ) {
    return { market: 'Match Winner', normalizedSelection: `${homeTeam} Win (1)` };
  }

  if (
    low === '2' ||
    low === 'away' ||
    low === 'away win' ||
    low === `${aLow} to win` ||
    low === `${aLow} win` ||
    (aLow && low === aLow)
  ) {
    return { market: 'Match Winner', normalizedSelection: `${awayTeam} Win (2)` };
  }

  // Generic Team Win matching
  if (low.includes('to win')) {
    return { market: 'Match Winner', normalizedSelection: s };
  }

  const cleanFallback = sectionName
    .replace(/^\/+|\/+$/g, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { market: cleanFallback || 'General Market', normalizedSelection: s };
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

export function normalizeConfidenceTier(
  conf: ConfidenceLevel
): 'VERY STRONG' | 'STRONG' | 'MODERATE' | 'HIGH RISK' | 'SOURCE ONLY' | 'REJECTED' {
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

  // 1. REJECTED: incoherent odds/value, weak probability, unverified low-evidence noise, or severe unbacked divergence
  if (
    p < 0.44 ||
    (ev !== null && ev < -0.1) ||
    evidenceStrength < 0.32 ||
    (hasConflict && p < 0.54) ||
    (modelBookmakerGap > 0.28 && !hasCompleteStatisticalData)
  ) {
    return { confidence: 'REJECTED', decision: 'REJECTED' };
  }

  // 2. HIGH RISK: unresolved conflict, thin empirical evidence, negative-value borderline odds, or volatile sub-56% risk profile
  if (
    hasConflict ||
    evidenceStrength < 0.44 ||
    p < 0.5 ||
    (p < 0.56 && (ev === null || ev < 0.03)) ||
    (ev !== null && ev < -0.055) ||
    modelBookmakerGap > 0.24
  ) {
    return { confidence: 'HIGH RISK', decision: 'RISKY' };
  }

  // 3. VERY STRONG: high independent probability backed by complete statistical data, strong evidence, and clean market alignment
  if (
    p >= 0.78 &&
    hasCompleteStatisticalData &&
    evidenceStrength >= 0.66 &&
    (ev === null || ev >= -0.035) &&
    modelBookmakerGap <= 0.2
  ) {
    return { confidence: 'VERY STRONG', decision: 'PUBLISHED' };
  }

  // 4. STRONG: solid probability & reliable statistical evidence with manageable variance
  if (
    p >= 0.66 &&
    evidenceStrength >= 0.52 &&
    (hasCompleteStatisticalData || evidenceStrength >= 0.6) &&
    (ev === null || ev >= -0.045) &&
    modelBookmakerGap <= 0.22
  ) {
    return { confidence: 'STRONG', decision: 'PUBLISHED' };
  }

  // 5. MODERATE: require either a 56% estimate or a genuine positive-value edge.
  if (p >= 0.56 || (p >= 0.5 && ev !== null && ev >= 0.03)) {
    return { confidence: 'MODERATE', decision: 'PUBLISHED' };
  }
  return { confidence: 'HIGH RISK', decision: 'RISKY' };
}

export type ScoreUnit = 'goals' | 'points' | 'sets' | 'games';
export type ScoreScope = 'REGULATION' | 'FINAL_INCL_OVERTIME';

// Sports whose standard main markets are settled on regulation time only (extra time / overtime /
// shoot-outs are excluded). For these, a score that includes overtime cannot settle a normal market.
const REGULATION_TIME_SPORTS = new Set(['football', 'ice hockey', 'handball', 'field hockey', 'futsal']);
// Sports scored in sets / games rather than goals / points.
const SET_SCORED_SPORTS = new Set(['tennis', 'table tennis', 'volleyball', 'badminton']);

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
 *  - retired / postponed / abandoned fixtures are not assigned an outcome;
 *  - period (half / period / quarter) markets need period scores and stay UNCONFIRMED;
 *  - set/game-scored sports only settle markets that match the supplied score unit;
 *  - regulation-time sports refuse scores that include extra time / overtime / penalties;
 *  - ambiguous handicap conventions (whole or quarter lines) stay UNCONFIRMED.
 */
export function settlePredictionMarket(params: {
  market: string;
  selection: string;
  homeTeam: string;
  awayTeam: string;
  homeScore: number | null;
  awayScore: number | null;
  eventState?: 'FINISHED' | 'POSTPONED' | 'ABANDONED' | 'CANCELLED' | 'RETIRED' | 'UNCONFIRMED';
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
  if (
    eventState === 'UNCONFIRMED' ||
    homeScore === null ||
    awayScore === null ||
    !Number.isFinite(homeScore) ||
    !Number.isFinite(awayScore)
  ) {
    return { status: 'RESULT UNCONFIRMED', notes: 'Verified final score could not be confirmed.' };
  }

  const unit: ScoreUnit = params.scoreUnit ?? (SET_SCORED_SPORTS.has(sport) ? 'sets' : sport === 'basketball' ? 'points' : 'goals');
  const sel = selection.toLowerCase();
  const mkt = market.toLowerCase();
  const hLow = homeTeam.toLowerCase().trim();
  const aLow = awayTeam.toLowerCase().trim();
  const unconfirmed = (why: string) => ({ status: 'RESULT UNCONFIRMED' as PredictionStatus, notes: why });

  // Period markets need period scores, which no configured provider supplies.
  if (isPeriodMarket(market, selection)) {
    return unconfirmed(`Period market "${market}: ${selection}" requires half/period score verification that is not available.`);
  }

  // Regulation-time sports: an extra-time / overtime inclusive score must not settle standard markets.
  if (REGULATION_TIME_SPORTS.has(sport) && params.wentToOvertime && params.scoreScope !== 'REGULATION') {
    return unconfirmed('Match went beyond regulation time and only an overtime-inclusive score is available; regulation-time markets are not settled from it.');
  }

  const total = homeScore + awayScore;
  const isWinnerMarket =
    mkt === 'match winner' || mkt === 'match result (1x2)' || mkt === 'double chance' || mkt === 'draw no bet';

  // Set/game-scored sports: the supplied unit must match what the market measures.
  if (unit === 'sets') {
    if (!(mkt === 'match winner')) {
      return unconfirmed(`Provider supplied set scores (${homeScore}-${awayScore}); market "${market}" needs games/points totals, so it is not settled from sets.`);
    }
  } else if (unit === 'games') {
    if (isWinnerMarket) {
      return unconfirmed(`Provider supplied game totals (${homeScore}-${awayScore}); the match winner is decided by sets and is not inferred from games.`);
    }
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
  if (mkt === 'match winner' || mkt === 'match result (1x2)' || sel === 'home win' || sel === 'away win' || sel === '1' || sel === '2' || /\((1|2)\)/.test(sel)) {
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
