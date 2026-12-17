import { TEAM_MATCH_THRESHOLD, teamSimilarity } from './teamIdentity';

export type MarketLineType = 'HALF' | 'WHOLE' | 'QUARTER' | 'NONE';

export type CanonicalMarketFamily =
  | 'MATCH_RESULT'
  | 'DOUBLE_CHANCE'
  | 'DRAW_NO_BET'
  | 'TOTAL'
  | 'TEAM_TOTAL'
  | 'HANDICAP'
  | 'BTTS'
  | 'CORRECT_SCORE'
  | 'RESULT_AND_TOTAL'
  | 'SET_BETTING'
  | 'MAP_BETTING'
  | 'PERIOD_MARKET'
  | 'PROP'
  | 'UNPARSED';

export type CanonicalMarketScope = 'FULL_MATCH' | 'REGULATION' | 'INCL_OT' | 'PERIOD';
export type CanonicalMarketUnit = 'GOALS' | 'POINTS' | 'RUNS' | 'SETS' | 'GAMES' | 'MAPS' | 'NONE';

export type CanonicalDirection =
  | 'OVER'
  | 'UNDER'
  | 'HOME'
  | 'AWAY'
  | 'DRAW'
  | 'HOME_OR_DRAW'
  | 'AWAY_OR_DRAW'
  | 'HOME_OR_AWAY'
  | 'YES'
  | 'NO'
  | 'EXACT_SCORE'
  | 'NONE';

export interface StructuredCanonicalMarket {
  marketFamily: CanonicalMarketFamily;
  scope: CanonicalMarketScope;
  unit: CanonicalMarketUnit;
  line: number | null;
  lineType: MarketLineType;
  direction: CanonicalDirection;
  teamSide: 'HOME' | 'AWAY' | 'BOTH' | 'NEUTRAL' | 'NONE';
  period: string | null;
  status: 'OK' | 'UNPARSED';
  reason?: string;
  /** Display market name preserved for Stage 1/2/UI compatibility */
  market: string;
  /** Display selection string preserved for Stage 1/2/UI compatibility */
  normalizedSelection: string;
}

export function classifyLineType(line: number | null): MarketLineType {
  if (line === null || !Number.isFinite(line)) return 'NONE';
  const frac = Math.abs(Math.round((Math.abs(line) % 1) * 100) / 100);
  if (frac === 0) return 'WHOLE';
  if (Math.abs(frac - 0.5) < 1e-6) return 'HALF';
  if (Math.abs(frac - 0.25) < 1e-6 || Math.abs(frac - 0.75) < 1e-6) return 'QUARTER';
  return 'HALF';
}

function unitLabelToEnum(unitLabel: string): CanonicalMarketUnit {
  const low = unitLabel.toLowerCase();
  if (low.startsWith('goal')) return 'GOALS';
  if (low.startsWith('point')) return 'POINTS';
  if (low.startsWith('run')) return 'RUNS';
  if (low.startsWith('set')) return 'SETS';
  if (low.startsWith('game')) return 'GAMES';
  if (low.startsWith('map')) return 'MAPS';
  return 'NONE';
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

function inferDefaultUnit(sectionLow: string, low: string): 'Goals' | 'Points' | 'Runs' | 'Sets' | 'Games' | 'Maps' {
  if (/\bsets?\b/.test(low)) return 'Sets';
  if (/\bmaps?\b/.test(low)) return 'Maps';
  if (/\bruns?\b/.test(low)) return 'Runs';
  if (/\bgames?\b/.test(low)) return 'Games';
  if (/\bpoints?\b/.test(low)) return 'Points';
  if (/\bgoals?\b/.test(low)) return 'Goals';
  if (/\b(basketball|nba|wnba|ncaa|rugby)\b/.test(sectionLow)) return 'Points';
  if (/\b(baseball|mlb|npb|kbo)\b/.test(sectionLow)) return 'Runs';
  if (/\b(tennis)\b/.test(sectionLow) && !/\btable\s*tennis\b/.test(sectionLow)) return 'Games';
  if (/\b(volleyball|table\s*tennis)\b/.test(sectionLow)) return 'Sets';
  if (/\b(esports?|dota|cs2|valorant|lol)\b/.test(sectionLow)) return 'Maps';
  return 'Goals';
}

function matchTeamSideExplicit(
  low: string,
  homeTeam: string,
  awayTeam: string
): 'HOME' | 'AWAY' | null {
  const hLow = homeTeam.toLowerCase().trim();
  const aLow = awayTeam.toLowerCase().trim();
  const hasH = hLow.length >= 2 && low.includes(hLow);
  const hasA = aLow.length >= 2 && low.includes(aLow);
  if (hasH && !hasA) return 'HOME';
  if (hasA && !hasH) return 'AWAY';
  if (hasH && hasA) {
    return hLow.length >= aLow.length ? 'HOME' : 'AWAY';
  }
  if (/\bhome\b|\(1\)/.test(low)) return 'HOME';
  if (/\baway\b|\(2\)/.test(low)) return 'AWAY';
  return null;
}

/**
 * Structured canonical market & selection normalizer (S3-7).
 * Fixes scoreline-as-handicap bugs (e.g. "Arsenal to win 2-0" is NEVER Handicap -0),
 * preserves half/whole/quarter lines distinctly, and returns status: 'UNPARSED'
 * with a reason when a prediction string cannot be parsed cleanly.
 */
export function normalizeMarketStructured(
  rawSelection: string,
  sectionName: string,
  homeTeam: string,
  awayTeam: string,
  rawMarketHint?: string
): StructuredCanonicalMarket {
  const s = (rawSelection ?? '').trim();
  const hint = (rawMarketHint ?? '').trim();
  const combinedInput = hint && !s.toLowerCase().includes(hint.toLowerCase()) ? `${hint}: ${s}` : s;
  const low = s.toLowerCase();
  const hintLow = hint.toLowerCase();
  const hLow = homeTeam.toLowerCase().trim();
  const aLow = awayTeam.toLowerCase().trim();
  const sectionLow = (sectionName ?? '').toLowerCase();

  if (!s) {
    return {
      marketFamily: 'UNPARSED',
      scope: 'FULL_MATCH',
      unit: 'NONE',
      line: null,
      lineType: 'NONE',
      direction: 'NONE',
      teamSide: 'NONE',
      period: null,
      status: 'UNPARSED',
      reason: 'Empty raw selection string.',
      market: 'Unparsed Market',
      normalizedSelection: '',
    };
  }

  // 1. Period/quarter/innings/single-set/single-map markets
  const isFullMatchSetOrMapBetting = /\b(to win a set|win a set|set betting|to win a map|win a map|map betting)\b/i.test(
    `${sectionLow} ${low}`
  );
  const periodLabel = isFullMatchSetOrMapBetting
    ? null
    : formatPeriodLabel(sectionLow) ?? formatPeriodLabel(low) ?? formatPeriodLabel(hintLow);

  if (periodLabel) {
    const periodOu = low.match(/\b(over|under)\s*(\d+(?:\.\d+)?)(?:\s*(sets?|maps?|runs?|games?|points?|goals?))?/i);
    if (periodOu) {
      const sideWord = periodOu[1][0].toUpperCase() + periodOu[1].slice(1).toLowerCase();
      const lineNum = Number(periodOu[2]);
      const lineStr = periodOu[2];
      const uRaw = (periodOu[3] || '').toLowerCase();
      const unitStr = uRaw.startsWith('run') || /run|inning|f5/i.test(`${sectionLow} ${low}`)
        ? 'Runs'
        : uRaw.startsWith('point') || /point|quarter|basketball/i.test(`${sectionLow} ${low}`)
          ? 'Points'
          : uRaw.startsWith('game')
            ? 'Games'
            : uRaw.startsWith('set')
              ? 'Sets'
              : uRaw.startsWith('map')
                ? 'Maps'
                : 'Goals';
      return {
        marketFamily: 'TOTAL',
        scope: 'PERIOD',
        unit: unitLabelToEnum(unitStr),
        line: lineNum,
        lineType: classifyLineType(lineNum),
        direction: sideWord === 'Over' ? 'OVER' : 'UNDER',
        teamSide: 'NEUTRAL',
        period: periodLabel,
        status: 'OK',
        market: `${periodLabel} ${sideWord} ${lineStr} ${unitStr}`,
        normalizedSelection: `${sideWord} ${lineStr} ${unitStr}`,
      };
    }
    if (/1x2|result|winner|match odds/i.test(`${sectionLow} ${low} ${hintLow}`)) {
      return {
        marketFamily: 'PERIOD_MARKET',
        scope: 'PERIOD',
        unit: 'NONE',
        line: null,
        lineType: 'NONE',
        direction: matchTeamSideExplicit(low, homeTeam, awayTeam) ?? (low === 'x' || low.includes('draw') ? 'DRAW' : 'NONE'),
        teamSide: matchTeamSideExplicit(low, homeTeam, awayTeam) ?? 'NEUTRAL',
        period: periodLabel,
        status: 'OK',
        market: `${periodLabel} 1X2`,
        normalizedSelection: s,
      };
    }
    return {
      marketFamily: 'PERIOD_MARKET',
      scope: 'PERIOD',
      unit: 'NONE',
      line: null,
      lineType: 'NONE',
      direction: 'NONE',
      teamSide: 'NONE',
      period: periodLabel,
      status: 'OK',
      market: `${periodLabel} Market`,
      normalizedSelection: s,
    };
  }

  // 2. Correct Score — including "<Team> to win 2-0" / "Correct Score (1-3)" / "2:1"
  // MUST execute BEFORE Handicap so "-0" inside "2-0" is NEVER parsed as Handicap -0!
  const exactScoreMatch = s.match(/^\s*(?:correct\s*score\s*)?\(?\s*(\d{1,2})\s*[-:]\s*(\d{1,2})\s*\)?\s*$/i);
  const embeddedScoreMatch =
    low.includes('correct score') || sectionLow.includes('correct score') || hintLow.includes('correct score')
      ? s.match(/(\d{1,2})\s*[-:]\s*(\d{1,2})/)
      : null;
  const teamToWinScoreMatch =
    !low.includes('over') && !low.includes('under') && !/\b(handicap|spread|run\s*line|puck\s*line)\b/i.test(`${low} ${hintLow}`)
      ? s.match(/\b(?:to\s+win|wins?)\s+(\d{1,2})\s*[-:]\s*(\d{1,2})\b/i)
      : null;

  if (exactScoreMatch || embeddedScoreMatch) {
    const cs = (exactScoreMatch ?? embeddedScoreMatch)!;
    return {
      marketFamily: 'CORRECT_SCORE',
      scope: 'FULL_MATCH',
      unit: 'GOALS',
      line: null,
      lineType: 'NONE',
      direction: 'EXACT_SCORE',
      teamSide: 'NONE',
      period: null,
      status: 'OK',
      market: 'Correct Score',
      normalizedSelection: `${cs[1]}-${cs[2]}`,
    };
  }

  if (teamToWinScoreMatch) {
    const first = Number(teamToWinScoreMatch[1]);
    const second = Number(teamToWinScoreMatch[2]);
    const explicitSide = matchTeamSideExplicit(low, homeTeam, awayTeam);
    const high = Math.max(first, second);
    const lowVal = Math.min(first, second);
    const formattedScore =
      explicitSide === 'AWAY' ? `${lowVal}-${high}` : `${high}-${lowVal}`;
    return {
      marketFamily: 'CORRECT_SCORE',
      scope: 'FULL_MATCH',
      unit: 'GOALS',
      line: null,
      lineType: 'NONE',
      direction: 'EXACT_SCORE',
      teamSide: explicitSide ?? 'NONE',
      period: null,
      status: 'OK',
      market: 'Correct Score',
      normalizedSelection: formattedScore,
    };
  }

  // 3. Combo: Home/Away + Over/Under
  if (low.includes('and over') || low.includes('& over') || low.includes('and under') || low.includes('& under')) {
    const lineMatch = low.match(/(over|under)\s*(\d+(?:\.\d+)?)/i);
    if (lineMatch) {
      const ouDir = lineMatch[1][0].toUpperCase() + lineMatch[1].slice(1).toLowerCase();
      const lineNum = Number(lineMatch[2]);
      const ou = `${ouDir} ${lineMatch[2]}`;
      const stripLine = low.replace(/(over|under)\s*\d+(?:\.\d+)?/gi, ' ');
      let comboSide: 'HOME' | 'AWAY' | null = null;
      if (aLow && low.includes(aLow)) comboSide = 'AWAY';
      else if (hLow && low.includes(hLow)) comboSide = 'HOME';
      else if (/\b1\b/.test(stripLine) || stripLine.includes('home')) comboSide = 'HOME';
      else if (/\b2\b/.test(stripLine) || stripLine.includes('away')) comboSide = 'AWAY';

      if (comboSide) {
        const teamName = comboSide === 'HOME' ? homeTeam : awayTeam;
        return {
          marketFamily: 'RESULT_AND_TOTAL',
          scope: 'FULL_MATCH',
          unit: 'GOALS',
          line: lineNum,
          lineType: classifyLineType(lineNum),
          direction: ouDir === 'Over' ? 'OVER' : 'UNDER',
          teamSide: comboSide,
          period: null,
          status: 'OK',
          market: 'Result & Total Goals',
          normalizedSelection: `${teamName} Win & ${ou}`,
        };
      }
    }
  }

  // 4. Handicap / Spread / Run Line / Puck Line
  // Strictly requires a standalone signed number NOT preceded by a digit (so "2-0" cannot match "-0")
  const signedLineMatch = s.match(/(?<![0-9])([+-]\d+(?:\.\d+)?)\s*(?:handicap|ah|spread|run\s*line|puck\s*line|sets?|maps?|games?|points?|goals?)?/i);
  const explicitHandicapKeyword = /\b(handicap|asian\s*handicap|spread|run\s*line|puck\s*line)\b/i.test(`${low} ${hintLow} ${sectionLow}`);
  if (
    signedLineMatch &&
    !low.includes('over') &&
    !low.includes('under') &&
    !/\d{1,2}\s*[-:]\s*\d{1,2}/.test(low)
  ) {
    const valStr = signedLineMatch[1];
    const lineNum = Number(valStr);
    const side = matchTeamSideExplicit(low, homeTeam, awayTeam);
    const normalizedSel =
      side === 'AWAY'
        ? `${awayTeam} ${valStr}`
        : side === 'HOME'
          ? `${homeTeam} ${valStr}`
          : s;
    const unitStr = /\bset/i.test(low)
      ? 'SETS'
      : /\bmap/i.test(low)
        ? 'MAPS'
        : /\bgame/i.test(low)
          ? 'GAMES'
          : unitLabelToEnum(inferDefaultUnit(sectionLow, low));
    return {
      marketFamily: 'HANDICAP',
      scope: /\b(basketball|nba|wnba|mlb|baseball)\b/.test(sectionLow) ? 'INCL_OT' : 'FULL_MATCH',
      unit: unitStr,
      line: lineNum,
      lineType: classifyLineType(lineNum),
      direction: side ?? 'NONE',
      teamSide: side ?? 'NONE',
      period: null,
      status: 'OK',
      market: 'Handicap',
      normalizedSelection: normalizedSel,
    };
  }
  if (explicitHandicapKeyword && !signedLineMatch) {
    return {
      marketFamily: 'UNPARSED',
      scope: 'FULL_MATCH',
      unit: 'NONE',
      line: null,
      lineType: 'NONE',
      direction: 'NONE',
      teamSide: 'NONE',
      period: null,
      status: 'UNPARSED',
      reason: `Handicap label present without a signed line in "${combinedInput}".`,
      market: 'Handicap',
      normalizedSelection: s,
    };
  }

  // 5. Team Over/Under e.g. "Burgan to Score Over 1.5 Goals"
  const teamOverMatch = low.match(/(?:to score|team)\s*(over|under)\s*(\d+(?:\.\d+)?)(?:\s*(goals?|points?|runs?))?/i);
  if (teamOverMatch) {
    const dirWord = teamOverMatch[1][0].toUpperCase() + teamOverMatch[1].slice(1);
    const lineNum = Number(teamOverMatch[2]);
    const ou = `${dirWord} ${teamOverMatch[2]}`;
    const isAway = Boolean(aLow && low.includes(aLow)) || /\baway\b/.test(low);
    const unitStr = unitLabelToEnum(teamOverMatch[3] || inferDefaultUnit(sectionLow, low));
    return {
      marketFamily: 'TEAM_TOTAL',
      scope: 'FULL_MATCH',
      unit: unitStr,
      line: lineNum,
      lineType: classifyLineType(lineNum),
      direction: dirWord.toUpperCase() === 'OVER' ? 'OVER' : 'UNDER',
      teamSide: isAway ? 'AWAY' : 'HOME',
      period: null,
      status: 'OK',
      market: 'Team Total',
      normalizedSelection: `${isAway ? awayTeam : homeTeam} ${ou}`,
    };
  }

  // 6. Both Teams to Score
  if (
    low === 'gg' ||
    low === 'btts' ||
    low === 'btts yes' ||
    low === 'both teams to score' ||
    low.includes('both teams to score - yes') ||
    low.includes('yes (gg)')
  ) {
    return {
      marketFamily: 'BTTS',
      scope: 'REGULATION',
      unit: 'GOALS',
      line: null,
      lineType: 'NONE',
      direction: 'YES',
      teamSide: 'BOTH',
      period: null,
      status: 'OK',
      market: 'Both Teams To Score',
      normalizedSelection: 'BTTS Yes (GG)',
    };
  }
  if (low === 'ng' || low === 'btts no' || low.includes('no goal') || low.includes('both teams to score - no')) {
    return {
      marketFamily: 'BTTS',
      scope: 'REGULATION',
      unit: 'GOALS',
      line: null,
      lineType: 'NONE',
      direction: 'NO',
      teamSide: 'BOTH',
      period: null,
      status: 'OK',
      market: 'Both Teams To Score',
      normalizedSelection: 'BTTS No (NG)',
    };
  }

  // 7. Props / Draw No Bet / Set & Map Betting / Half-time
  if (low.includes('win either half')) {
    return {
      marketFamily: 'PROP',
      scope: 'PERIOD',
      unit: 'GOALS',
      line: null,
      lineType: 'NONE',
      direction: matchTeamSideExplicit(low, homeTeam, awayTeam) ?? 'NONE',
      teamSide: matchTeamSideExplicit(low, homeTeam, awayTeam) ?? 'NONE',
      period: 'Either Half',
      status: 'OK',
      market: 'Win Either Half',
      normalizedSelection: s,
    };
  }
  if (low.includes('win both halves')) {
    return {
      marketFamily: 'PROP',
      scope: 'PERIOD',
      unit: 'GOALS',
      line: null,
      lineType: 'NONE',
      direction: matchTeamSideExplicit(low, homeTeam, awayTeam) ?? 'NONE',
      teamSide: matchTeamSideExplicit(low, homeTeam, awayTeam) ?? 'NONE',
      period: 'Both Halves',
      status: 'OK',
      market: 'Win Both Halves',
      normalizedSelection: s,
    };
  }
  if (low.includes('win to nil')) {
    return {
      marketFamily: 'PROP',
      scope: 'REGULATION',
      unit: 'GOALS',
      line: null,
      lineType: 'NONE',
      direction: matchTeamSideExplicit(low, homeTeam, awayTeam) ?? 'NONE',
      teamSide: matchTeamSideExplicit(low, homeTeam, awayTeam) ?? 'NONE',
      period: null,
      status: 'OK',
      market: 'Win to Nil',
      normalizedSelection: s,
    };
  }
  if (low.includes('clean sheet')) {
    return {
      marketFamily: 'PROP',
      scope: 'REGULATION',
      unit: 'GOALS',
      line: null,
      lineType: 'NONE',
      direction: /\bno\b/.test(low) ? 'NO' : 'YES',
      teamSide: matchTeamSideExplicit(low, homeTeam, awayTeam) ?? 'NONE',
      period: null,
      status: 'OK',
      market: 'Clean Sheet',
      normalizedSelection: s,
    };
  }
  if (/\b(win a set|win 1st set|win 2nd set|1st set|2nd set|set betting)\b/i.test(low)) {
    return {
      marketFamily: 'SET_BETTING',
      scope: 'FULL_MATCH',
      unit: 'SETS',
      line: null,
      lineType: 'NONE',
      direction: 'NONE',
      teamSide: matchTeamSideExplicit(low, homeTeam, awayTeam) ?? 'NONE',
      period: null,
      status: 'OK',
      market: 'Set Betting',
      normalizedSelection: s,
    };
  }
  if (/\b(win a map|win 1 map|win 1st map|map betting)\b/i.test(low)) {
    return {
      marketFamily: 'MAP_BETTING',
      scope: 'FULL_MATCH',
      unit: 'MAPS',
      line: null,
      lineType: 'NONE',
      direction: 'NONE',
      teamSide: matchTeamSideExplicit(low, homeTeam, awayTeam) ?? 'NONE',
      period: null,
      status: 'OK',
      market: 'Map Betting',
      normalizedSelection: s,
    };
  }
  if (low.includes('draw no bet') || /\bdnb\b/i.test(low)) {
    const side = matchTeamSideExplicit(low, homeTeam, awayTeam);
    return {
      marketFamily: 'DRAW_NO_BET',
      scope: 'REGULATION',
      unit: 'GOALS',
      line: null,
      lineType: 'NONE',
      direction: side ?? 'NONE',
      teamSide: side ?? 'NONE',
      period: null,
      status: 'OK',
      market: 'Draw No Bet',
      normalizedSelection: side === 'AWAY' ? `${awayTeam} DNB` : side === 'HOME' ? `${homeTeam} DNB` : s,
    };
  }
  if (/\b(1st half|first half|2nd half|second half|half time|ht\/ft)\b/i.test(low)) {
    return {
      marketFamily: 'PERIOD_MARKET',
      scope: 'PERIOD',
      unit: 'NONE',
      line: null,
      lineType: 'NONE',
      direction: 'NONE',
      teamSide: 'NONE',
      period: 'Half Time',
      status: 'OK',
      market: 'Half Time Market',
      normalizedSelection: s,
    };
  }

  // 8. Double Chance
  if (low === '1x' || low === 'home or draw' || (hLow && low === `${hLow} or draw`) || low === '1 or x') {
    return {
      marketFamily: 'DOUBLE_CHANCE',
      scope: 'REGULATION',
      unit: 'NONE',
      line: null,
      lineType: 'NONE',
      direction: 'HOME_OR_DRAW',
      teamSide: 'HOME',
      period: null,
      status: 'OK',
      market: 'Double Chance',
      normalizedSelection: `1X (${homeTeam} or Draw)`,
    };
  }
  if (low === 'x2' || low === '2x' || low === 'away or draw' || (aLow && low === `${aLow} or draw`) || low === 'draw or away') {
    return {
      marketFamily: 'DOUBLE_CHANCE',
      scope: 'REGULATION',
      unit: 'NONE',
      line: null,
      lineType: 'NONE',
      direction: 'AWAY_OR_DRAW',
      teamSide: 'AWAY',
      period: null,
      status: 'OK',
      market: 'Double Chance',
      normalizedSelection: `X2 (Draw or ${awayTeam})`,
    };
  }
  if (
    low === '12' ||
    low === 'home or away' ||
    low === '1 or 2' ||
    (hLow && aLow && (low === `${hLow} or ${aLow}` || low === `${aLow} or ${hLow}`))
  ) {
    return {
      marketFamily: 'DOUBLE_CHANCE',
      scope: 'REGULATION',
      unit: 'NONE',
      line: null,
      lineType: 'NONE',
      direction: 'HOME_OR_AWAY',
      teamSide: 'BOTH',
      period: null,
      status: 'OK',
      market: 'Double Chance',
      normalizedSelection: `12 (${homeTeam} or ${awayTeam})`,
    };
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
          return {
            marketFamily: 'DOUBLE_CHANCE',
            scope: 'REGULATION',
            unit: 'NONE',
            line: null,
            lineType: 'NONE',
            direction: 'HOME_OR_DRAW',
            teamSide: 'HOME',
            period: null,
            status: 'OK',
            market: 'Double Chance',
            normalizedSelection: `1X (${homeTeam} or Draw)`,
          };
        }
        if (simA >= TEAM_MATCH_THRESHOLD && simA > simH) {
          return {
            marketFamily: 'DOUBLE_CHANCE',
            scope: 'REGULATION',
            unit: 'NONE',
            line: null,
            lineType: 'NONE',
            direction: 'AWAY_OR_DRAW',
            teamSide: 'AWAY',
            period: null,
            status: 'OK',
            market: 'Double Chance',
            normalizedSelection: `X2 (Draw or ${awayTeam})`,
          };
        }
      } else {
        const directMatch =
          teamSimilarity(p1, homeTeam) >= TEAM_MATCH_THRESHOLD &&
          teamSimilarity(p2, awayTeam) >= TEAM_MATCH_THRESHOLD;
        const swappedMatch =
          teamSimilarity(p1, awayTeam) >= TEAM_MATCH_THRESHOLD &&
          teamSimilarity(p2, homeTeam) >= TEAM_MATCH_THRESHOLD;
        if (directMatch || swappedMatch) {
          return {
            marketFamily: 'DOUBLE_CHANCE',
            scope: 'REGULATION',
            unit: 'NONE',
            line: null,
            lineType: 'NONE',
            direction: 'HOME_OR_AWAY',
            teamSide: 'BOTH',
            period: null,
            status: 'OK',
            market: 'Double Chance',
            normalizedSelection: `12 (${homeTeam} or ${awayTeam})`,
          };
        }
      }
    }
  }

  // 9. Over / Under Totals (preserving Goals / Points / Runs / Sets / Games / Maps and HALF/WHOLE/QUARTER line types)
  const ouMatch = low.match(/\b(over|under)\s*(\d+(?:\.\d+)?)(?:\s*(sets?|maps?|runs?|games?|points?|goals?))?\b/);
  if (ouMatch) {
    const side = ouMatch[1] === 'over' ? 'Over' : 'Under';
    const lineStr = ouMatch[2];
    const lineNum = Number(lineStr);
    const unitRaw = (ouMatch[3] || '').toLowerCase();
    const unitStr = unitRaw.startsWith('set')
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
      marketFamily: 'TOTAL',
      scope: /\b(basketball|nba|wnba|mlb|baseball)\b/.test(sectionLow) ? 'INCL_OT' : 'FULL_MATCH',
      unit: unitLabelToEnum(unitStr),
      line: lineNum,
      lineType: classifyLineType(lineNum),
      direction: side === 'Over' ? 'OVER' : 'UNDER',
      teamSide: 'NEUTRAL',
      period: null,
      status: 'OK',
      market: `${side} ${lineStr} ${unitStr}`,
      normalizedSelection: `${side} ${lineStr} ${unitStr}`,
    };
  }

  // 10. Draw
  if (low === 'x' || low === 'draw' || low === 'tie') {
    return {
      marketFamily: 'MATCH_RESULT',
      scope: 'REGULATION',
      unit: 'NONE',
      line: null,
      lineType: 'NONE',
      direction: 'DRAW',
      teamSide: 'NEUTRAL',
      period: null,
      status: 'OK',
      market: 'Match Result (1X2)',
      normalizedSelection: 'Draw (X)',
    };
  }

  // 11. Home / Away Win
  if (
    low === '1' ||
    low === 'home' ||
    low === 'home win' ||
    low === `${hLow} to win` ||
    low === `${hLow} win` ||
    (hLow && low === hLow)
  ) {
    return {
      marketFamily: 'MATCH_RESULT',
      scope: /\b(incl\.?\s*ot|moneyline)\b/i.test(`${sectionLow} ${hintLow}`) ? 'INCL_OT' : 'FULL_MATCH',
      unit: 'NONE',
      line: null,
      lineType: 'NONE',
      direction: 'HOME',
      teamSide: 'HOME',
      period: null,
      status: 'OK',
      market: 'Match Winner',
      normalizedSelection: `${homeTeam} Win (1)`,
    };
  }

  if (
    low === '2' ||
    low === 'away' ||
    low === 'away win' ||
    low === `${aLow} to win` ||
    low === `${aLow} win` ||
    (aLow && low === aLow)
  ) {
    return {
      marketFamily: 'MATCH_RESULT',
      scope: /\b(incl\.?\s*ot|moneyline)\b/i.test(`${sectionLow} ${hintLow}`) ? 'INCL_OT' : 'FULL_MATCH',
      unit: 'NONE',
      line: null,
      lineType: 'NONE',
      direction: 'AWAY',
      teamSide: 'AWAY',
      period: null,
      status: 'OK',
      market: 'Match Winner',
      normalizedSelection: `${awayTeam} Win (2)`,
    };
  }

  // Team similarity check on bare team name / "<team> to win"
  const toWinClean = low.replace(/\bto\s+win\b/g, '').trim();
  if (toWinClean && homeTeam && awayTeam) {
    const simH = teamSimilarity(toWinClean, homeTeam);
    const simA = teamSimilarity(toWinClean, awayTeam);
    if (simH >= TEAM_MATCH_THRESHOLD && simH > simA + 0.1) {
      return {
        marketFamily: 'MATCH_RESULT',
        scope: 'FULL_MATCH',
        unit: 'NONE',
        line: null,
        lineType: 'NONE',
        direction: 'HOME',
        teamSide: 'HOME',
        period: null,
        status: 'OK',
        market: 'Match Winner',
        normalizedSelection: `${homeTeam} Win (1)`,
      };
    }
    if (simA >= TEAM_MATCH_THRESHOLD && simA > simH + 0.1) {
      return {
        marketFamily: 'MATCH_RESULT',
        scope: 'FULL_MATCH',
        unit: 'NONE',
        line: null,
        lineType: 'NONE',
        direction: 'AWAY',
        teamSide: 'AWAY',
        period: null,
        status: 'OK',
        market: 'Match Winner',
        normalizedSelection: `${awayTeam} Win (2)`,
      };
    }
  }

  if (low.includes('to win')) {
    return {
      marketFamily: 'MATCH_RESULT',
      scope: 'FULL_MATCH',
      unit: 'NONE',
      line: null,
      lineType: 'NONE',
      direction: 'NONE',
      teamSide: 'NONE',
      period: null,
      status: 'OK',
      market: 'Match Winner',
      normalizedSelection: s,
    };
  }

  // Fallback for Stage 2 compatibility display + Stage 3 UNPARSED status
  const cleanFallback = (sectionName ?? '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    marketFamily: 'UNPARSED',
    scope: 'FULL_MATCH',
    unit: 'NONE',
    line: null,
    lineType: 'NONE',
    direction: 'NONE',
    teamSide: 'NONE',
    period: null,
    status: 'UNPARSED',
    reason: `Unrecognized market/selection pattern: "${s}"`,
    market: cleanFallback || 'General Market',
    normalizedSelection: s,
  };
}
