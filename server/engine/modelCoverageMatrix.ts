export type ModelValidationStatus =
  | 'IMPLEMENTED'
  | 'TESTED'
  | 'VALIDATED'
  | 'PRODUCTION_READY';

export interface SportCoverageSpec {
  sport: string;
  modelName: string;
  statisticalMethod: string;
  validationStatus: ModelValidationStatus;
  deskPublishAllowed: boolean;
  supportedCompetitionsLabel: string;
  supportedMarkets: string[];
  excludedMarkets: string[];
  statisticalDataRequirements: string[];
  freeDataSources: string[];
  knownLimitations: string[];
  testsPassed: string[];
}

export const MODEL_COVERAGE_MATRIX: SportCoverageSpec[] = [
  {
    sport: 'Football',
    modelName: 'Football Dixon-Coles & Elo Engine',
    statisticalMethod:
      'Dixon-Coles Bivariate Poisson (rho=-0.06 low-score adjustment) + Team Elo Strength + Home/Away Site Splits + Half-Point Handicap Matrix',
    validationStatus: 'PRODUCTION_READY',
    deskPublishAllowed: true,
    supportedCompetitionsLabel:
      'Premier League, La Liga, Serie A, Bundesliga, Ligue 1, Championship, Eredivisie, Primeira Liga, UCL/UEL & ESPN/Football-Data covered leagues',
    supportedMarkets: [
      'Match Winner',
      'Match Result (1X2)',
      'Double Chance',
      'Draw No Bet',
      'Both Teams To Score',
      'Over/Under 0.5–3.5 Goals',
      'Team Total (O/U Goals)',
      'Handicap (half-goal lines)',
    ],
    excludedMarkets: [
      'Correct Score',
      'Result & Total Goals',
      '1st/2nd Half & Period Markets',
      'Win Either/Both Halves, Clean Sheet, Win to Nil',
      'Whole/Quarter Asian Handicaps',
    ],
    statisticalDataRequirements: [
      'Empirical team GF/GA per game (preferably Home/Away venue splits)',
      'Confirmed fixture status via Football-Data.org, API-Sports, or ESPN',
      'Recent verified 5-match form & independent bookmaker odds consensus (when available)',
    ],
    freeDataSources: [
      'Football-Data.org v4 free tier (12 competitions)',
      'ESPN public football scoreboards & standings',
      'The Odds API free tier (h2h + totals consensus)',
      'API-Sports Football v3 (100 req/day)',
    ],
    knownLimitations: [
      'Lower-tier/domestic leagues without Football-Data or ESPN standings stay SOURCE_ONLY.',
      'Starting XI lineups, late injuries, and red-card tactical shifts are not modelled.',
    ],
    testsPassed: [
      'quantModels.test.ts (Poisson matrix, splits, source independence)',
      'sportModels.test.ts (half-goal football handicap & unsupported rejections)',
      'scanDiagnostics.test.ts (Stage 5 & Stage 7 filtering)',
    ],
  },
  {
    sport: 'Basketball',
    modelName: 'Basketball Pace-Efficiency Normal Distribution Engine',
    statisticalMethod:
      'Pace-Adjusted Offensive/Defensive Efficiency + League-Calibrated Normal Margin/Total Distributions (σ adjusted by league)',
    validationStatus: 'VALIDATED',
    deskPublishAllowed: true,
    supportedCompetitionsLabel:
      'NBA (VALIDATED for Desk); WNBA & NCAA Men\'s Basketball (TESTED via ESPN standings — held SOURCE_ONLY pending settled sample validation)',
    supportedMarkets: [
      'Match Winner (incl. OT)',
      'Over/Under Points',
      'Handicap (half-point spreads)',
      'Team Total (O/U Points)',
    ],
    excludedMarkets: [
      'Non-covered European/minor leagues (e.g. EuroLeague without verified splits)',
      '1st Half / Quarter Markets',
      'Player Props',
      'Whole-number Spreads',
    ],
    statisticalDataRequirements: [
      'Verified team PPG & PAPG from ESPN standings/box-season metrics',
      'Confirmed event identity & schedule status via ESPN/API-Sports',
      'Recent team form (required for full statistical completeness / VERY STRONG)',
    ],
    freeDataSources: [
      'ESPN public basketball endpoints (NBA, WNBA, NCAAM)',
      'API-Sports Basketball v1 (100 req/day)',
      'The Odds API basketball_nba (optional)',
    ],
    knownLimitations: [
      'EuroLeague, BBL, NKL, and FIBA cups lack free verified team efficiency feeds.',
      'WNBA and NCAA Men\'s Basketball models are TESTED only and excluded from SportyBet Desk until live settlement calibration finishes.',
      'Back-to-back fatigue and late star-player injury scratches are not automated.',
    ],
    testsPassed: [
      'quantModels.test.ts (NBA efficiency vs missing-form cap)',
      'sportModels.test.ts (Basketball spread, team totals, WNBA/NCAAM Desk gate)',
      'scanDiagnostics.test.ts (EuroLeague Stage 5 scope guard)',
    ],
  },
  {
    sport: 'Ice Hockey',
    modelName: 'Ice Hockey Independent Poisson / Skellam Engine',
    statisticalMethod:
      'Independent Bivariate Poisson Scoring Grid (0..12 goals) + Regulation 1X2 & Exact OT Split + Margin Matrix',
    validationStatus: 'VALIDATED',
    deskPublishAllowed: true,
    supportedCompetitionsLabel: 'NHL (VALIDATED); KHL/SHL/DEL/AHL unsupported without team goal splits',
    supportedMarkets: [
      'Match Winner (incl. OT)',
      'Match Result (1X2 Regulation)',
      'Double Chance',
      'Draw No Bet',
      'Over/Under Goals (X.5)',
      'Handicap / Puck Line (half-goal)',
      'Team Total (O/U Goals)',
    ],
    excludedMarkets: [
      'Period Markets (1st/2nd/3rd Period)',
      'Player Shots / Anytime Scorer',
      'Whole-number Asian Puck Lines',
    ],
    statisticalDataRequirements: [
      'Verified NHL team GF/GA rates from ESPN NHL standings',
      'Confirmed NHL schedule/status via ESPN or API-Sports Hockey',
      'Recent verified team form for VERY STRONG tier',
    ],
    freeDataSources: [
      'ESPN public NHL endpoints',
      'API-Sports Hockey v1 (100 req/day)',
      'The Odds API icehockey_nhl (optional)',
    ],
    knownLimitations: [
      'Starting goaltender confirmation and MoneyPuck xG/shot metrics are not wired (MoneyPuck restricts commercial use).',
      'European leagues (KHL/SHL/DEL) remain excluded from published predictions.',
    ],
    testsPassed: [
      'quantModels.test.ts (NHL missing-stats neutrality)',
      'sportModels.test.ts (Hockey 1X2, OT Moneyline, Puck Line -1.5/-0.5, O/U)',
      'scanDiagnostics.test.ts (Non-NHL scope exclusion)',
    ],
  },
  {
    sport: 'Tennis',
    modelName: 'Tennis Elo/Ranking Surface & Best-of-N Set Markov Engine',
    statisticalMethod:
      'ATP/WTA Ranking Points & Elo Differential + Surface Dispersion (Clay/Grass/Hard) + Exact Best-of-3 / Best-of-5 Binomial Set Recursion',
    validationStatus: 'TESTED',
    deskPublishAllowed: false,
    supportedCompetitionsLabel: 'ATP & WTA Tour (rankings/scoreboard wired; TESTED only — held SOURCE_ONLY)',
    supportedMarkets: [
      'Match Winner',
      'Handicap (Set Handicap ±1.5, ±2.5)',
      'Over/Under Sets (2.5 / 3.5 / 4.5)',
      'Over/Under Games (surface-calibrated Normal)',
      'Set Betting (Exact Set Score / Win a Set)',
    ],
    excludedMarkets: [
      '1st/2nd Set Winner Props',
      'Player Aces / Double Faults / Tiebreak Props',
      'Exact Match Game Handicap without serve/return %',
    ],
    statisticalDataRequirements: [
      'Official ATP/WTA ranking points or player Elo ratings for BOTH players',
      'Match format (Best of 3 vs Best of 5) and court surface',
      'Confirmed ATP/WTA fixture status (retirement risk remains unpriced)',
    ],
    freeDataSources: [
      'ESPN ATP/WTA Rankings (/apis/site/v2/sports/tennis/atp|wta/rankings)',
      'ESPN ATP/WTA Scoreboard (/apis/site/v2/sports/tennis/atp|wta/scoreboard)',
    ],
    knownLimitations: [
      'No free real-time serve-hold/break-point % or pre-match injury/withdrawal feed; Jeff Sackmann datasets carry CC BY-NC-SA 4.0 non-commercial restrictions.',
      'Status is TESTED (not yet VALIDATED on settled BetPulse matches); excluded from SportyBet Desk.',
    ],
    testsPassed: [
      'sportModels.test.ts (BO3 vs BO5 calibration, Clay vs Grass compression, set handicap coherence, Desk block)',
      'quantModels.test.ts (no-research tennis stays neutral SOURCE_ONLY)',
    ],
  },
  {
    sport: 'Table Tennis',
    modelName: 'Table Tennis 11-Point Best-of-5/7 Set Markov Engine',
    statisticalMethod:
      'Player Elo Logistic Scaling (parity factor s=520) + Exact Best-of-5 / Best-of-7 Set Binomial Distribution',
    validationStatus: 'TESTED',
    deskPublishAllowed: false,
    supportedCompetitionsLabel: 'TT Cup, Setka Cup, WTT (no zero-cost verified stats API connected; TESTED only)',
    supportedMarkets: [
      'Match Winner',
      'Handicap (Set Handicap ±1.5, ±2.5)',
      'Over/Under Sets (3.5, 4.5, 5.5)',
      'Set Betting (Win a Set / Exact Set Score)',
    ],
    excludedMarkets: [
      'Individual Set Winners (1st/2nd Set)',
      'Total Points O/U (requires point-by-point rally rates)',
    ],
    statisticalDataRequirements: [
      'Verified player Elo/rating differential for both players',
      'Series length (BO5 vs BO7)',
    ],
    freeDataSources: [
      'None verified at zero cost (requires commercial WTT/Elo data feed or verified history store)',
    ],
    knownLimitations: [
      'No free API supplies live TT Cup / Setka Cup / WTT player Elo or head-to-head logs.',
      'Status is TESTED mathematically; live predictions remain strictly SOURCE_ONLY until a verified data feed is connected.',
    ],
    testsPassed: [
      'sportModels.test.ts (BO5 vs BO7 series probabilities, missing-rating rejection, extreme Elo bounds)',
    ],
  },
  {
    sport: 'Volleyball',
    modelName: 'Volleyball 6-State Best-of-5 Markov Set & Point Mixture Engine',
    statisticalMethod:
      'Set-Efficiency Normal Probit + 15-Point 5th-Set Variance Compression + Exact 6-State (3-0/3-1/3-2) Distribution & Conditional Point Total Mixture',
    validationStatus: 'TESTED',
    deskPublishAllowed: false,
    supportedCompetitionsLabel: 'CEV, PlusLiga, SuperLega, International (no free verified team stats API; TESTED only)',
    supportedMarkets: [
      'Match Winner',
      'Handicap (Set Handicap ±1.5, ±2.5)',
      'Over/Under Sets (3.5, 4.5)',
      'Over/Under Points',
      'Set Betting (Win a Set / Exact Set Score)',
    ],
    excludedMarkets: [
      'Individual Set Winners (1st/2nd Set)',
      'Player Kills/Blocks Props',
    ],
    statisticalDataRequirements: [
      'Verified volleyball points-per-set scored & conceded or validated set win% for both teams',
      'Must reject mismatched football goal averages or fixture-only stubs',
    ],
    freeDataSources: [
      'TheSportsDB (event existence only — insufficient for statistics)',
    ],
    knownLimitations: [
      'Neither ESPN nor free API-Sports tiers reliably expose club volleyball point/set statistics in this runtime.',
      'Status is TESTED; excluded from SportyBet Desk until empirical stats & settled calibration exist.',
    ],
    testsPassed: [
      'sportModels.test.ts (6-state set sum=1.0, 5th-set compression, football-stat rejection)',
      'quantModels.test.ts (Volleyball with stubbed 3.1 GF stays neutral)',
    ],
  },
  {
    sport: 'Handball',
    modelName: 'Handball Overdispersed Scoring & Strength Engine',
    statisticalMethod:
      'High-Scoring Team Strength Efficiency (μ≈28.5 g/team) + Overdispersed Normal Margin/Total Distribution (σ_m=5.4, σ_t=6.8) with Draw Window',
    validationStatus: 'TESTED',
    deskPublishAllowed: false,
    supportedCompetitionsLabel: 'EHF Champions League, Handball-Bundesliga, IHF (no free verified stats feed; TESTED only)',
    supportedMarkets: [
      'Match Winner',
      'Match Result (1X2)',
      'Double Chance',
      'Draw No Bet',
      'Handicap (half-goal spreads)',
      'Over/Under Goals (X.5)',
      'Team Total',
    ],
    excludedMarkets: [
      '1st/2nd Half Markets',
      'Player Goal Props',
      'Whole-number Handicaps',
    ],
    statisticalDataRequirements: [
      'Verified handball team goals-for & goals-against per game (realistic ~15–45 goal scale)',
      'Confirmed fixture identity via API-Sports Handball',
    ],
    freeDataSources: [
      'API-Sports Handball v1 (fixture & result verification only without paid/deep standings)',
    ],
    knownLimitations: [
      'Zero-cost standings/goalkeeper save % APIs are not available by default.',
      'Status is TESTED; excluded from SportyBet Desk.',
    ],
    testsPassed: [
      'sportModels.test.ts (1X2 sum=1.0, Double Chance, Handicap, scale check vs low football scores)',
    ],
  },
  {
    sport: 'Baseball',
    modelName: 'Baseball Starting-Pitcher & Negative Binomial Run Engine',
    statisticalMethod:
      'Team Runs Scored/Allowed + Starting Pitcher ERA Adjustment + Negative Binomial (r=4.2) Joint Run Matrix (0..18 runs)',
    validationStatus: 'TESTED',
    deskPublishAllowed: false,
    supportedCompetitionsLabel: 'MLB (ESPN standings wired; TESTED only), NPB/KBO (no free stats feed)',
    supportedMarkets: [
      'Match Winner (Moneyline incl. Extra Innings)',
      'Handicap / Run Line (half-run lines ±1.5, ±2.5)',
      'Over/Under Runs',
      'Team Total (O/U Runs)',
    ],
    excludedMarkets: [
      'First 5 Innings (F5) Markets',
      'Player Strikeouts / Home Run Props',
      'Same-team doubleheaders with ambiguous identity',
    ],
    statisticalDataRequirements: [
      'Verified team runs-for & runs-against per game',
      'Starting pitcher ERA adjustment (optional bonus; degrades gracefully with warning)',
      'Confirmed fixture schedule via ESPN MLB or API-Sports Baseball',
    ],
    freeDataSources: [
      'ESPN MLB Standings (/apis/v2/sports/baseball/mlb/standings) & Scoreboard',
      'API-Sports Baseball v1 (100 req/day result & schedule verification)',
    ],
    knownLimitations: [
      'Free feeds do not guarantee confirmed bullpen fatigue, batting order lineups, or weather/wind park factors.',
      'Status is TESTED; MLB predictions run shadow math transparently without entering SportyBet Desk.',
    ],
    testsPassed: [
      'sportModels.test.ts (NegBin mass conservation, pitcher ERA sensitivity, Run Line -1.5, missing stats block)',
      'baseballResults.test.ts (score settlement & doubleheader safety)',
    ],
  },
  {
    sport: 'Rugby',
    modelName: 'Rugby Cluster-Scoring Efficiency & Margin Engine',
    statisticalMethod:
      'Team Points-For/Against Strength Model (μ≈22.5 pts/team) + Cluster-Calibrated Normal Margin/Total Distribution (σ_m=13.8, σ_t=15.6)',
    validationStatus: 'TESTED',
    deskPublishAllowed: false,
    supportedCompetitionsLabel: 'Six Nations, URC, Premiership Rugby, Top 14, Super Rugby (no free verified stats; TESTED only)',
    supportedMarkets: [
      'Match Winner',
      'Match Result (1X2)',
      'Double Chance',
      'Draw No Bet',
      'Handicap (half-point spreads)',
      'Over/Under Points',
      'Team Total',
    ],
    excludedMarkets: [
      '1st Half Markets',
      'Try Scorer / Winning Margin Bands',
    ],
    statisticalDataRequirements: [
      'Verified team points-for and points-against per match (>= 8 pts/game scale)',
      'Confirmed fixture status via ESPN Rugby scoreboard or API-Sports Rugby',
    ],
    freeDataSources: [
      'ESPN Rugby Scoreboard (event confirmation only; standings endpoint unavailable)',
      'API-Sports Rugby v1 (100 req/day result verification)',
    ],
    knownLimitations: [
      'No zero-cost league standings API provides rugby scoring splits automatically.',
      'Status is TESTED; excluded from SportyBet Desk.',
    ],
    testsPassed: [
      'sportModels.test.ts (1X2 sum=1, spread symmetry, O/U points, missing stats rejection)',
      'rugbyResults.test.ts (FT/AET result settlement & AW exclusion)',
    ],
  },
  {
    sport: 'Field Hockey',
    modelName: 'Field Hockey 60-Minute Regulation Bivariate Poisson Engine',
    statisticalMethod:
      'Independent Bivariate Poisson Scoring Grid (0..10 goals, μ≈2.45 g/team) + Regulation 1X2 & Half-Goal Handicap Matrix',
    validationStatus: 'TESTED',
    deskPublishAllowed: false,
    supportedCompetitionsLabel: 'FIH Pro League, Euro Hockey League, International (no free verified stats; TESTED only)',
    supportedMarkets: [
      'Match Winner',
      'Match Result (1X2)',
      'Double Chance',
      'Draw No Bet',
      'Handicap (half-goal lines)',
      'Over/Under Goals (X.5)',
      'Team Total',
    ],
    excludedMarkets: [
      'Quarter Markets',
      'Penalty Corner / Card Props',
    ],
    statisticalDataRequirements: [
      'Verified team GF/GA per 60-minute regulation match',
    ],
    freeDataSources: [
      'None verified at zero cost (requires FIH/federation stats feed)',
    ],
    knownLimitations: [
      'No public zero-cost API verified for live field hockey club or international ratings.',
      'Status is TESTED; excluded from SportyBet Desk.',
    ],
    testsPassed: [
      'sportModels.test.ts (Poisson mass sum, 1X2 vs DNB consistency, missing-stats rejection)',
    ],
  },
  {
    sport: 'Esports',
    modelName: 'Esports Title-Specific Elo & BO1/BO3/BO5 Series Engine',
    statisticalMethod:
      'Game-Calibrated Logistic Elo (Dota2 s=380, CS2 s=400, LoL s=360, Valorant s=380) -> Per-Map Prob -> Exact BO1/BO3/BO5 Series Binomial Distribution',
    validationStatus: 'TESTED',
    deskPublishAllowed: false,
    supportedCompetitionsLabel: 'Dota 2 (OpenDota Elo wired; TESTED only), CS2 / LoL / Valorant (no zero-cost rating API; TESTED only)',
    supportedMarkets: [
      'Match Winner',
      'Handicap (Map Handicap ±1.5, ±2.5)',
      'Over/Under Maps (2.5 / 3.5 / 4.5)',
      'Map Betting (Win a Map / Exact Series Score)',
    ],
    excludedMarkets: [
      'First Blood / First Tower / First Roshan / Pistol Round Props',
      'Individual Map Kills / Duration Totals',
    ],
    statisticalDataRequirements: [
      'Verified game-specific team Elo ratings for BOTH rosters',
      'Series format (Best of 1, Best of 3, or Best of 5)',
    ],
    freeDataSources: [
      'OpenDota public API (/api/teams — zero-auth Dota 2 team Elo & win/loss)',
    ],
    knownLimitations: [
      'CS2, League of Legends, and Valorant lack verified zero-auth rating APIs in this runtime; OpenDota roster stand-ins and patch changes are not tracked.',
      'Status is TESTED; excluded from SportyBet Desk until live series validation completes.',
    ],
    testsPassed: [
      'sportModels.test.ts (BO1 vs BO3 vs BO5 amplification, CS2 vs LoL Elo sensitivity, missing Elo block)',
    ],
  },
];

const MATRIX_BY_SPORT = new Map<string, SportCoverageSpec>(
  MODEL_COVERAGE_MATRIX.map((spec) => [spec.sport.toLowerCase(), spec])
);

const FOOTBALL_SUPPORTED_MARKETS = new Set([
  'match winner',
  'match result (1x2)',
  'double chance',
  'both teams to score',
  'over 0.5 goals',
  'over 1.5 goals',
  'under 1.5 goals',
  'over 2.5 goals',
  'under 2.5 goals',
  'over 3.5 goals',
  'under 3.5 goals',
  'draw no bet',
  'team total',
  'handicap',
]);

export function getSportCoverageSpec(sport: string): SportCoverageSpec | null {
  return MATRIX_BY_SPORT.get(sport.trim().toLowerCase()) ?? null;
}

export function isDeskPublicationAllowedForStatus(status: ModelValidationStatus): boolean {
  return status === 'VALIDATED' || status === 'PRODUCTION_READY';
}

export function isCompetitionSupportedForSport(
  sport: string,
  competition: string,
  standingsCompetitionName?: string
): boolean {
  const sportLow = sport.trim().toLowerCase();
  const compCombined = `${competition} ${standingsCompetitionName ?? ''}`;

  if (sportLow === 'football') {
    return true; // gated by empirical standings availability at Stage 7
  }
  if (sportLow === 'basketball') {
    return /\b(nba|wnba|ncaa\s+(?:men'?s?\s+)?basketball|mens-college-basketball)\b/i.test(
      compCombined
    );
  }
  if (sportLow === 'ice hockey') {
    return /\bnhl\b/i.test(compCombined);
  }
  return Boolean(MATRIX_BY_SPORT.has(sportLow));
}

export function getEffectiveSportValidationStatus(
  sport: string,
  competition: string = '',
  standingsCompetitionName?: string
): ModelValidationStatus {
  const sportLow = sport.trim().toLowerCase();
  const compCombined = `${competition} ${standingsCompetitionName ?? ''}`;

  if (sportLow === 'football') return 'PRODUCTION_READY';
  if (sportLow === 'basketball') {
    if (/\bnba\b/i.test(compCombined) && !/\bwnba\b/i.test(compCombined)) {
      return 'VALIDATED';
    }
    return 'TESTED';
  }
  if (sportLow === 'ice hockey') {
    if (/\bnhl\b/i.test(compCombined)) {
      return 'VALIDATED';
    }
    return 'TESTED';
  }
  const spec = MATRIX_BY_SPORT.get(sportLow);
  return spec ? spec.validationStatus : 'IMPLEMENTED';
}

export function isMarketSupportedForSport(sport: string, market: string): boolean {
  const sportLow = sport.trim().toLowerCase();
  const mkt = market.trim().toLowerCase();

  // Period/half/quarter/innings/single-set/single-map markets and props are never full-match supported
  if (
    /\b(?:1st|first|2nd|second|3rd|third|4th|fourth)\s*(?:half|period|quarter|set|map|innings?)\b|\b(?:first\s*5\s*innings|f5|half\s*time|ht\s*\/\s*ft|map\s*\d+|set\s*\d+)\b/i.test(
      mkt
    )
  ) {
    return false;
  }

  switch (sportLow) {
    case 'football':
      return FOOTBALL_SUPPORTED_MARKETS.has(mkt);
    case 'basketball':
      return (
        mkt === 'match winner' ||
        mkt === 'handicap' ||
        mkt === 'team total' ||
        /^(over|under)\s+\d+(?:\.5)\s+points$/i.test(mkt)
      );
    case 'ice hockey':
      return (
        mkt === 'match winner' ||
        mkt === 'match result (1x2)' ||
        mkt === 'double chance' ||
        mkt === 'draw no bet' ||
        mkt === 'handicap' ||
        mkt === 'team total' ||
        /^(over|under)\s+\d+(?:\.5)\s+goals$/i.test(mkt)
      );
    case 'tennis':
      return (
        mkt === 'match winner' ||
        mkt === 'handicap' ||
        mkt === 'set betting' ||
        /^(over|under)\s+\d+(?:\.5)\s+(sets|games)$/i.test(mkt)
      );
    case 'table tennis':
      return (
        mkt === 'match winner' ||
        mkt === 'handicap' ||
        mkt === 'set betting' ||
        /^(over|under)\s+\d+(?:\.5)\s+sets$/i.test(mkt)
      );
    case 'volleyball':
      return (
        mkt === 'match winner' ||
        mkt === 'handicap' ||
        mkt === 'set betting' ||
        /^(over|under)\s+\d+(?:\.5)\s+(sets|points)$/i.test(mkt)
      );
    case 'handball':
      return (
        mkt === 'match winner' ||
        mkt === 'match result (1x2)' ||
        mkt === 'double chance' ||
        mkt === 'draw no bet' ||
        mkt === 'handicap' ||
        mkt === 'team total' ||
        /^(over|under)\s+\d+(?:\.5)\s+goals$/i.test(mkt)
      );
    case 'baseball':
      return (
        mkt === 'match winner' ||
        mkt === 'handicap' ||
        mkt === 'team total' ||
        /^(over|under)\s+\d+(?:\.5)\s+(runs|goals)$/i.test(mkt)
      );
    case 'rugby':
      return (
        mkt === 'match winner' ||
        mkt === 'match result (1x2)' ||
        mkt === 'double chance' ||
        mkt === 'draw no bet' ||
        mkt === 'handicap' ||
        mkt === 'team total' ||
        /^(over|under)\s+\d+(?:\.5)\s+points$/i.test(mkt)
      );
    case 'field hockey':
      return (
        mkt === 'match winner' ||
        mkt === 'match result (1x2)' ||
        mkt === 'double chance' ||
        mkt === 'draw no bet' ||
        mkt === 'handicap' ||
        mkt === 'team total' ||
        /^(over|under)\s+\d+(?:\.5)\s+goals$/i.test(mkt)
      );
    case 'esports':
      return (
        mkt === 'match winner' ||
        mkt === 'handicap' ||
        mkt === 'set betting' ||
        mkt === 'map betting' ||
        /^(over|under)\s+\d+(?:\.5)\s+(maps|sets)$/i.test(mkt)
      );
    default:
      return false;
  }
}
