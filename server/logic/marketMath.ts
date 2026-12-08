import type {
  ConfidenceLevel,
  DecisionStatus,
  PredictionStatus,
  ValueClassification,
} from '../../src/types/prediction';

const LAGOS_TZ = 'Africa/Lagos';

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
    .replace(/\butd\b/g, 'united')
    .replace(/\bst\b/g, 'saint')
    .replace(/\bath\b/g, 'athletic')
    .trim()
    .replace(/\s+/g, ' ');
}

export function canonicalFixtureKey(
  dateKey: string,
  sport: string,
  homeTeam: string,
  awayTeam: string
): string {
  const h = normalizeTeamName(homeTeam);
  const a = normalizeTeamName(awayTeam);
  return `${dateKey}::${sport.toLowerCase()}::${h}::${a}`;
}

export function normalizeSport(
  sportHint: string | undefined,
  sectionName: string,
  league: string
): string {
  const leagueLow = (league || '').toLowerCase();

  // Check explicit league markers first so promoted football cards on sport pages are classified accurately
  if (leagueLow.includes('tt cup') || leagueLow.includes('setka cup') || leagueLow.includes('table tennis')) {
    return 'Table Tennis';
  }
  if (
    /\b(atp|wta|itf)\b/i.test(leagueLow) ||
    leagueLow.includes('challenger men') ||
    leagueLow.includes('challenger women') ||
    leagueLow.includes('grand slam')
  ) {
    return 'Tennis';
  }
  if (
    /\b(nba|wnba|euroleague|eurocup|vtb united|basket liga|tkbl|kvindebasketligaen|liga femenina|tb2l|cba|pro a|lnb|acb|w league)\b/i.test(
      leagueLow
    ) ||
    leagueLow.includes('basketball')
  ) {
    return 'Basketball';
  }
  if (
    /\b(nhl|ahl|ohl|whl|qmjhl|khl|shl|liiga|extraleague|maxa liga|hockeyettan|hockeyallsvenskan|alps hockey league)\b/i.test(
      leagueLow
    ) ||
    leagueLow.includes('ice hockey')
  ) {
    return 'Ice Hockey';
  }
  if (/\b(ehf|handbold|andebol|handball)\b/i.test(leagueLow)) {
    return 'Handball';
  }
  if (/\b(cev|plusliga|superlega|volleyball)\b/i.test(leagueLow)) {
    return 'Volleyball';
  }
  if (/\b(mlb|npb|kbo|baseball)\b/i.test(leagueLow)) {
    return 'Baseball';
  }
  if (leagueLow.includes('rugby')) {
    return 'Rugby';
  }
  if (leagueLow.includes('cricket')) {
    return 'Cricket';
  }
  const hasNonFootballMarker =
    /\b(basketball|basket|volleyball|handball|hockey|rugby|tennis|cricket|baseball|futsal|del|vhl|mhl|extraliga)\b/i.test(
      leagueLow
    );
  if (
    !hasNonFootballMarker &&
    (/\b(premier league|championship|league one|league two|national league|efl|fa cup|carabao|la liga|laliga|laliga2|segunda|serie a|serie b|coppa italia|bundesliga|2\. bundesliga|dfb pokal|ligue 1|ligue 2|coupe de france|eredivisie|eerste divisie|primeira liga|liga portugal|jupiler|pro league|super lig|premiership|champions league|europa league|conference league|uefa youth league|copa del rey|libertadores|sudamericana|brasileirao|mls|saudi pro league|npfl|caf champions)\b/i.test(
      leagueLow
    ) ||
      /\b(england|scotland|wales|ireland|spain|italy|germany|france|netherlands|portugal|belgium|turkey|greece|brazil|argentina|nigeria)\s*:\s*(premier|championship|league one|league two|national|serie [ab]|la ?liga|bundesliga|ligue [12]|eredivisie|primeira|super lig|premiership|copa|cup|segunda|primera)/i.test(
        leagueLow
      ))
  ) {
    return 'Football';
  }

  const combined = `${sportHint || ''} ${sectionName} ${league}`.toLowerCase();

  if (combined.includes('table tennis') || combined.includes('table-tennis') || combined.includes('tt cup') || combined.includes('setka cup')) {
    return 'Table Tennis';
  }
  if (combined.includes('ice hockey') || combined.includes('ice-hockey') || combined.includes('nhl') || combined.includes('khl') || combined.includes('shl')) {
    return 'Ice Hockey';
  }
  if (combined.includes('field hockey')) {
    return 'Field Hockey';
  }
  if (/\bhockey\b/.test(combined)) {
    return 'Ice Hockey';
  }
  if (combined.includes('basketball') || combined.includes('nba') || combined.includes('ncaa') || combined.includes('euroleague') || combined.includes('nkl') || combined.includes('acb')) {
    return 'Basketball';
  }
  if (combined.includes('tennis') || combined.includes('atp') || combined.includes('wta') || combined.includes('itf') || combined.includes('challenger men') || combined.includes('challenger women')) {
    return 'Tennis';
  }
  if (combined.includes('handball') || combined.includes('ehf')) {
    return 'Handball';
  }
  if (combined.includes('volleyball') || combined.includes('cev')) {
    return 'Volleyball';
  }
  if (combined.includes('baseball') || combined.includes('mlb') || combined.includes('npb')) {
    return 'Baseball';
  }
  if (combined.includes('rugby')) {
    return 'Rugby';
  }
  if (combined.includes('cricket')) {
    return 'Cricket';
  }
  if (combined.includes('esport') || combined.includes('dota') || combined.includes('cs2') || combined.includes('league of legends') || combined.includes('valorant')) {
    return 'Esports';
  }
  if (
    combined.includes('football') ||
    combined.includes('soccer') ||
    combined.includes('goals') ||
    combined.includes('btts') ||
    combined.includes('double chance') ||
    combined.includes('premier league') ||
    combined.includes('la liga') ||
    combined.includes('serie a') ||
    combined.includes('bundesliga') ||
    combined.includes('ligue 1') ||
    combined.includes('draw') ||
    combined.includes('home win') ||
    combined.includes('away win') ||
    combined.includes('correct score') ||
    combined.includes('odds')
  ) {
    return 'Football';
  }
  return sportHint?.trim() || 'Football';
}

export function normalizeMarketAndSelection(
  rawSelection: string,
  sectionName: string,
  homeTeam: string,
  awayTeam: string,
  sportHint?: string
): { market: string; normalizedSelection: string } {
  const s = rawSelection.trim();
  const low = s.toLowerCase();
  const hLow = homeTeam.toLowerCase().trim();
  const aLow = awayTeam.toLowerCase().trim();

  // Correct Score e.g. "2-1" or "2:1"
  const csMatch = s.match(/^\s*(\d{1,2})\s*[-:]\s*(\d{1,2})\s*$/);
  if (csMatch || sectionName.toLowerCase().includes('correct score')) {
    if (csMatch) {
      return {
        market: 'Correct Score',
        normalizedSelection: `${csMatch[1]}-${csMatch[2]}`,
      };
    }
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

  // Handicap / Spread e.g. "Mazeikiai +13.5 Handicap" or "Home -1.5"
  const hcapMatch = s.match(/([+-]\d+(?:\.\d+)?)\s*(?:handicap|ah|spread)?/i);
  if (low.includes('handicap') || (hcapMatch && (low.includes('+') || low.includes('-')) && !low.includes('over') && !low.includes('under'))) {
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

  // Double Chance (including slash formats like Home/Away, Draw/Away, Home/Draw)
  if (
    low === '1x' ||
    low === 'home or draw' ||
    low === 'home/draw' ||
    low === 'draw/home' ||
    low === '1/x' ||
    (hLow && low === `${hLow} or draw`) ||
    low === '1 or x'
  ) {
    return { market: 'Double Chance', normalizedSelection: `1X (${homeTeam} or Draw)` };
  }
  if (
    low === 'x2' ||
    low === '2x' ||
    low === 'away or draw' ||
    low === 'draw/away' ||
    low === 'away/draw' ||
    low === 'x/2' ||
    (aLow && low === `${aLow} or draw`) ||
    low === 'draw or away'
  ) {
    return { market: 'Double Chance', normalizedSelection: `X2 (Draw or ${awayTeam})` };
  }
  if (
    low === '12' ||
    low === 'home or away' ||
    low === 'home/away' ||
    low === '1/2' ||
    low === '1 or 2'
  ) {
    return { market: 'Double Chance', normalizedSelection: `12 (${homeTeam} or ${awayTeam})` };
  }

  // Over / Under Totals
  const ouMatch = low.match(/\b(over|under)\s*(\d+(?:\.\d+)?)\b/);
  if (ouMatch) {
    const side = ouMatch[1] === 'over' ? 'Over' : 'Under';
    const line = ouMatch[2];
    const lineNum = Number(line);
    const spLow = (sportHint || '').toLowerCase();
    const unit =
      low.includes('point') || spLow === 'basketball' || lineNum >= 60
        ? 'Points'
        : low.includes('set') || (spLow === 'volleyball' && lineNum <= 5.5)
          ? 'Sets'
          : low.includes('game') || (spLow === 'tennis' && lineNum >= 10)
            ? 'Games'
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

  return { market: sectionName || 'General Market', normalizedSelection: s };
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
): 'VERY STRONG' | 'STRONG' | 'MODERATE' | 'HIGH RISK' | 'REJECTED' {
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
    marketImpliedProbability,
  } = params;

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
    (hasCompleteStatisticalData || evidenceStrength >= 0.56) &&
    (ev === null || ev >= -0.045) &&
    modelBookmakerGap <= 0.22
  ) {
    return { confidence: 'STRONG', decision: 'PUBLISHED' };
  }

  // 5. MODERATE: evidence-supported selection (either >=56% probability or >=50% with positive expected value >= +3%)
  return { confidence: 'MODERATE', decision: 'PUBLISHED' };
}

export function settlePredictionMarket(params: {
  market: string;
  selection: string;
  homeTeam: string;
  awayTeam: string;
  homeScore: number | null;
  awayScore: number | null;
  periodScores?: Array<{ home: number; away: number }>;
  eventState?: 'FINISHED' | 'POSTPONED' | 'ABANDONED' | 'CANCELLED' | 'RETIRED' | 'UNCONFIRMED';
  sport?: string;
}): { status: PredictionStatus; notes: string } {
  const {
    market,
    selection,
    homeTeam,
    awayTeam,
    homeScore,
    awayScore,
    periodScores,
    eventState,
    sport,
  } = params;

  if (eventState === 'POSTPONED') {
    return { status: 'POSTPONED', notes: 'Event postponed; awaiting official rescheduling or void settlement.' };
  }
  if (eventState === 'ABANDONED') {
    return { status: 'ABANDONED', notes: 'Event abandoned before official completion.' };
  }
  if (eventState === 'CANCELLED') {
    return { status: 'VOID', notes: 'Event cancelled; selection voided.' };
  }
  if (eventState === 'RETIRED' && sport?.toLowerCase() === 'tennis') {
    return {
      status: 'VOID',
      notes: 'Tennis retirement recorded; voided under standard full-match settlement rules unless bookmaker confirms otherwise.',
    };
  }
  if (eventState === 'UNCONFIRMED' || homeScore === null || awayScore === null || !Number.isFinite(homeScore) || !Number.isFinite(awayScore)) {
    return { status: 'RESULT UNCONFIRMED', notes: 'Verified final score could not be confirmed.' };
  }

  const total = homeScore + awayScore;
  const sel = selection.toLowerCase();
  const mkt = market.toLowerCase();
  const hLow = homeTeam.toLowerCase();
  const aLow = awayTeam.toLowerCase();

  // 1. Correct Score
  const csMatch = sel.match(/^\s*(\d+)\s*[-:]\s*(\d+)\s*$/);
  if (mkt.includes('correct score') && csMatch) {
    const expH = Number(csMatch[1]);
    const expA = Number(csMatch[2]);
    const won = homeScore === expH && awayScore === expA;
    return {
      status: won ? 'WON' : 'LOST',
      notes: `Final score ${homeScore}-${awayScore} vs predicted ${expH}-${expA}.`,
    };
  }

  // 2. Result & Total Goals combo (e.g., "Italy U19 W Win & Over 1.5")
  if (mkt.includes('result & total') || (sel.includes('&') && (sel.includes('over') || sel.includes('under')))) {
    const lineMatch = sel.match(/(over|under)\s*(\d+(?:\.\d+)?)/);
    if (lineMatch) {
      const threshold = Number(lineMatch[2]);
      const ouPass = lineMatch[1] === 'over' ? total > threshold : total < threshold;
      const isHomePick = sel.includes(hLow) || sel.includes('home') || sel.includes('(1)');
      const isAwayPick = sel.includes(aLow) || sel.includes('away') || sel.includes('(2)');
      const resultPass = isHomePick ? homeScore > awayScore : isAwayPick ? awayScore > homeScore : false;
      const won = ouPass && resultPass;
      return {
        status: won ? 'WON' : 'LOST',
        notes: `Final score ${homeScore}-${awayScore} (total ${total}) for combo "${selection}".`,
      };
    }
  }

  // 3. Handicap
  const hcapMatch = sel.match(/([+-]\d+(?:\.\d+)?)/);
  if (mkt.includes('handicap') && hcapMatch) {
    const spread = Number(hcapMatch[1]);
    const isAwaySide = sel.includes(aLow) || sel.includes('away');
    const adjDiff = isAwaySide ? awayScore + spread - homeScore : homeScore + spread - awayScore;
    if (adjDiff === 0) {
      return { status: 'VOID', notes: `Handicap push (${homeScore}-${awayScore} with ${spread} spread).` };
    }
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
      const teamScore = sel.includes(aLow) ? awayScore : homeScore;
      const won = ouMatch[1] === 'over' ? teamScore > threshold : teamScore < threshold;
      return {
        status: won ? 'WON' : 'LOST',
        notes: `Team scored ${teamScore} (${homeScore}-${awayScore}) vs ${ouMatch[1]} ${threshold}.`,
      };
    }
  }

  // 5. Both Teams To Score
  if (mkt.includes('both teams to score') || sel.includes('btts') || sel === 'gg' || sel === 'ng') {
    const bothScored = homeScore > 0 && awayScore > 0;
    const isNo = sel.includes('no') || sel === 'ng';
    const won = isNo ? !bothScored : bothScored;
    return {
      status: won ? 'WON' : 'LOST',
      notes: `Final score ${homeScore}-${awayScore}; ${bothScored ? 'both teams scored' : 'clean sheet kept'}.`,
    };
  }

  // 6. Over / Under Totals
  const ouMatch = sel.match(/\b(over|under)\s*(\d+(?:\.\d+)?)\b/);
  if (ouMatch && !sel.includes('or')) {
    const threshold = Number(ouMatch[2]);
    if (total === threshold) {
      return { status: 'VOID', notes: `Exact line push (${total} vs ${threshold}).` };
    }
    const won = ouMatch[1] === 'over' ? total > threshold : total < threshold;
    return {
      status: won ? 'WON' : 'LOST',
      notes: `Final total ${total} (${homeScore}-${awayScore}) vs ${ouMatch[1]} ${threshold}.`,
    };
  }

  // 7. Double Chance
  if (mkt.includes('double chance') || /\b(1x|x2|12)\b/.test(sel)) {
    if (sel.includes('1x') || sel.includes('home or draw')) {
      return {
        status: homeScore >= awayScore ? 'WON' : 'LOST',
        notes: `Final score ${homeScore}-${awayScore} settled for 1X.`,
      };
    }
    if (sel.includes('x2') || sel.includes('2x') || sel.includes('away or draw') || sel.includes('draw or')) {
      return {
        status: awayScore >= homeScore ? 'WON' : 'LOST',
        notes: `Final score ${homeScore}-${awayScore} settled for X2.`,
      };
    }
    if (sel.includes('12') || sel.includes('home or away')) {
      return {
        status: homeScore !== awayScore ? 'WON' : 'LOST',
        notes: `Final score ${homeScore}-${awayScore} settled for 12.`,
      };
    }
  }

  // 7b. Period/Prop Markets (use half/set period scores when available; otherwise leave UNCONFIRMED)
  if (mkt.includes('set betting') || sel.includes('win a set')) {
    const isAway = sel.includes(aLow) || sel.includes('(2)') || sel.includes('away');
    const setsWon = isAway ? awayScore : homeScore;
    if (sel.includes('win a set') || sel.includes('at least 1 set')) {
      const won = setsWon >= 1;
      return {
        status: won ? 'WON' : 'LOST',
        notes: `Final set score ${homeScore}-${awayScore} (${setsWon} set(s) won).`,
      };
    }
  }

  if (mkt.includes('win either half') && periodScores && periodScores.length >= 2) {
    const isAway = sel.includes(aLow) || sel.includes('(2)') || sel.includes('away');
    const p1 = periodScores[0];
    const p2 = periodScores[1];
    const won = isAway
      ? p1.away > p1.home || p2.away > p2.home
      : p1.home > p1.away || p2.home > p2.away;
    return {
      status: won ? 'WON' : 'LOST',
      notes: `Halves ${p1.home}-${p1.away}, ${p2.home}-${p2.away} (FT ${homeScore}-${awayScore}) settled for Win Either Half.`,
    };
  }

  if (mkt.includes('win both halves') && periodScores && periodScores.length >= 2) {
    const isAway = sel.includes(aLow) || sel.includes('(2)') || sel.includes('away');
    const p1 = periodScores[0];
    const p2 = periodScores[1];
    const won = isAway
      ? p1.away > p1.home && p2.away > p2.home
      : p1.home > p1.away && p2.home > p2.away;
    return {
      status: won ? 'WON' : 'LOST',
      notes: `Halves ${p1.home}-${p1.away}, ${p2.home}-${p2.away} (FT ${homeScore}-${awayScore}) settled for Win Both Halves.`,
    };
  }

  if ((mkt.includes('1st half') || mkt.includes('half time')) && periodScores && periodScores.length >= 1) {
    const h1 = periodScores[0];
    if (sel.includes('draw') || sel === 'x') {
      return {
        status: h1.home === h1.away ? 'WON' : 'LOST',
        notes: `1st Half score ${h1.home}-${h1.away} settled for HT Draw.`,
      };
    }
    const isAway = sel.includes(aLow) || sel.includes('(2)') || sel.includes('away');
    const won = isAway ? h1.away > h1.home : h1.home > h1.away;
    return {
      status: won ? 'WON' : 'LOST',
      notes: `1st Half score ${h1.home}-${h1.away} settled for HT result.`,
    };
  }

  if (
    mkt.includes('win either half') ||
    mkt.includes('win both halves') ||
    mkt.includes('half time') ||
    mkt.includes('set betting')
  ) {
    return {
      status: 'RESULT UNCONFIRMED',
      notes: `Market "${market}: ${selection}" requires period/half/set score verification beyond full-time total (${homeScore}-${awayScore}).`,
    };
  }
  if (mkt.includes('win to nil')) {
    const isAway = sel.includes(aLow) || sel.includes('(2)') || sel.includes('away');
    const won = isAway ? awayScore > homeScore && homeScore === 0 : homeScore > awayScore && awayScore === 0;
    return {
      status: won ? 'WON' : 'LOST',
      notes: `Final score ${homeScore}-${awayScore} settled for Win to Nil.`,
    };
  }
  if (mkt.includes('clean sheet')) {
    const isAway = sel.includes(aLow) || sel.includes('away');
    const clean = isAway ? homeScore === 0 : awayScore === 0;
    const isNo = sel.includes('no') || sel.includes('not');
    const won = isNo ? !clean : clean;
    return {
      status: won ? 'WON' : 'LOST',
      notes: `Final score ${homeScore}-${awayScore} settled for Clean Sheet.`,
    };
  }
  if (mkt.includes('draw no bet') || /\bdnb\b/.test(sel)) {
    if (homeScore === awayScore) {
      return { status: 'VOID', notes: `Draw No Bet push (${homeScore}-${awayScore}).` };
    }
    const isAway = sel.includes(aLow) || sel.includes('(2)') || sel.includes('away');
    const won = isAway ? awayScore > homeScore : homeScore > awayScore;
    return {
      status: won ? 'WON' : 'LOST',
      notes: `Final score ${homeScore}-${awayScore} settled for Draw No Bet.`,
    };
  }

  // 8. Draw
  if (sel === 'draw (x)' || sel === 'draw' || sel === 'x') {
    return {
      status: homeScore === awayScore ? 'WON' : 'LOST',
      notes: `Final score ${homeScore}-${awayScore} settled for Draw.`,
    };
  }

  // 9. Match Winner / 1X2
  if (sel.includes('(1)') || sel.includes(hLow) || sel === 'home win' || sel === '1') {
    return {
      status: homeScore > awayScore ? 'WON' : 'LOST',
      notes: `Final score ${homeScore}-${awayScore} settled for ${homeTeam} Win.`,
    };
  }
  if (sel.includes('(2)') || sel.includes(aLow) || sel === 'away win' || sel === '2') {
    return {
      status: awayScore > homeScore ? 'WON' : 'LOST',
      notes: `Final score ${homeScore}-${awayScore} settled for ${awayTeam} Win.`,
    };
  }

  return {
    status: 'RESULT UNCONFIRMED',
    notes: `Unrecognized market rule for "${market}: ${selection}" at score ${homeScore}-${awayScore}.`,
  };
}
