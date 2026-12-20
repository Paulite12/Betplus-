import type {
  ModelValidationStatus,
  SettlementSupportStatus,
  SportCoverageSpec,
} from '../../src/types/prediction';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import {
  auditEmpiricalValidationCandidate,
  evaluateValidationRecord,
  getSportEvidenceSummary,
} from './validationRegistry';

export type { ModelValidationStatus, SportCoverageSpec };

export const MINIMUM_EMPIRICAL_SAMPLE_THRESHOLD = 30;

function evidenceForSpec(sport: string): {
  validationStatus: ModelValidationStatus;
  deskPublishAllowed: boolean;
  settledSampleSize: number;
  evidenceStatus: 'VERIFIED' | 'PENDING_LIVE_SAMPLE' | 'UNVERIFIED';
  notes: string;
} {
  const s = getSportEvidenceSummary(sport);
  return {
    validationStatus: s.status,
    deskPublishAllowed: s.deskPublishAllowed,
    settledSampleSize: s.settledSampleSize,
    evidenceStatus: s.evidenceStatus,
    notes: s.notes,
  };
}

export const MODEL_COVERAGE_MATRIX: SportCoverageSpec[] = [
  {
    sport: 'Football',
    modelName: 'Football Dixon-Coles & Elo Engine',
    modelVersion: ACTIVE_MODEL_VERSION,
    statisticalMethod:
      'Dixon-Coles Bivariate Poisson (rho=-0.06, normalized 0..9x0..9 scoreline matrix + tail) + Team Elo Strength + Home/Away Venue Splits + Half-Goal Handicap Matrix',
    validationStatus: evidenceForSpec('Football').validationStatus,
    deskPublishAllowed: evidenceForSpec('Football').deskPublishAllowed,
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
      'Correct Score (scoreline matrix model TESTED only — excluded from Desk publication)',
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
    dataFreshnessPolicy: {
      maxAgeHours: 24,
      liveStatsFeedConnected: true,
      notes: 'Refreshed per scan from Football-Data.org, ESPN standings, and API-Sports.',
    },
    calibrationEvidence: {
      minimumSampleThreshold: MINIMUM_EMPIRICAL_SAMPLE_THRESHOLD,
      settledSampleSize: evidenceForSpec('Football').settledSampleSize,
      evidenceStatus: evidenceForSpec('Football').evidenceStatus,
      notes: evidenceForSpec('Football').notes,
    },
    settlementAvailability: {
      status: 'SUPPORTED',
      supportedRules: ['90m regulation FT settlement across 1X2, DC, DNB, BTTS, half-goal spreads & totals'],
      gaps: ['Half-time/period props and whole/quarter handicaps remain UNCONFIRMED'],
    },
    explicitRestrictionReason:
      'Lower-tier domestic leagues lacking Football-Data/ESPN standings and Correct Score remain excluded from Desk publication.',
    knownLimitations: [
      'Lower-tier/domestic leagues without Football-Data or ESPN standings stay SOURCE_ONLY.',
      'Correct Score computes true Dixon-Coles matrix probabilities under TESTED status and is excluded from SportyBet Desk.',
      'Starting XI lineups, late injuries, and red-card tactical shifts are not modelled.',
    ],
    testsPassed: [
      'quantModels.test.ts (Dixon-Coles matrix, splits, Correct Score matrix, source independence)',
      'sportModels.test.ts (half-goal football handicap & unsupported rejections)',
      'scanDiagnostics.test.ts (Stage 5 & Stage 7 filtering)',
    ],
  },
  {
    sport: 'Basketball',
    modelName: 'Basketball Pace-Efficiency Normal Distribution Engine',
    modelVersion: ACTIVE_MODEL_VERSION,
    statisticalMethod:
      'Pace-Adjusted Offensive/Defensive Efficiency + Overtime Adjustment + League-Calibrated Normal Margin/Total Distributions (sigma adjusted by league)',
    validationStatus: evidenceForSpec('Basketball').validationStatus,
    deskPublishAllowed: evidenceForSpec('Basketball').deskPublishAllowed,
    supportedCompetitionsLabel:
      'NBA (empirical backtest evaluated); WNBA & NCAA Men\'s Basketball (TESTED via ESPN standings); G League / Summer League / EuroLeague / ACB (SOURCE_ONLY)',
    supportedMarkets: [
      'Match Winner (incl. OT)',
      'Over/Under Points',
      'Handicap (half-point spreads)',
      'Team Total (O/U Points)',
    ],
    excludedMarkets: [
      'G League, Summer League, EuroLeague, ACB, NKL, and FIBA cups (not validated NBA scope)',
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
    dataFreshnessPolicy: {
      maxAgeHours: 24,
      liveStatsFeedConnected: true,
      notes: 'Live ESPN NBA/WNBA/NCAAM standings & scoreboard refreshed on every scan.',
    },
    calibrationEvidence: {
      minimumSampleThreshold: MINIMUM_EMPIRICAL_SAMPLE_THRESHOLD,
      settledSampleSize: evidenceForSpec('Basketball').settledSampleSize,
      evidenceStatus: evidenceForSpec('Basketball').evidenceStatus,
      notes: evidenceForSpec('Basketball').notes,
    },
    settlementAvailability: {
      status: 'SUPPORTED',
      supportedRules: ['Final NBA score including overtime supported for ML, half-point spreads, Team Total, and O/U Points'],
      gaps: ['Quarter/half markets remain UNCONFIRMED'],
    },
    explicitRestrictionReason:
      'Only full NBA regular/playoff games are Desk-eligible; G League, Summer League, WNBA, NCAAM, and European leagues stay excluded.',
    knownLimitations: [
      'NBA G League, NBA Summer League, EuroLeague, BBL, NKL, and FIBA cups must never be treated as validated NBA.',
      'WNBA and NCAA Men\'s Basketball models are TESTED only and excluded from SportyBet Desk until live settlement calibration finishes.',
      'Back-to-back fatigue and late star-player injury scratches are not automated.',
    ],
    testsPassed: [
      'quantModels.test.ts (NBA efficiency vs missing-form cap)',
      'sportModels.test.ts (Basketball spread, team totals, G-League/WNBA/NCAAM Desk gate)',
      'scanDiagnostics.test.ts (EuroLeague Stage 5 scope guard)',
    ],
  },
  {
    sport: 'Ice Hockey',
    modelName: 'Ice Hockey Independent Poisson / Skellam Engine',
    modelVersion: ACTIVE_MODEL_VERSION,
    statisticalMethod:
      'Independent Bivariate Poisson Scoring Grid (0..12 goals) + Explicit 60m Regulation 1X2 vs OT/Shootout Moneyline Split + Margin Matrix',
    validationStatus: evidenceForSpec('Ice Hockey').validationStatus,
    deskPublishAllowed: evidenceForSpec('Ice Hockey').deskPublishAllowed,
    supportedCompetitionsLabel: 'NHL (empirical backtest evaluated); KHL/SHL/DEL/AHL unsupported without team goal splits',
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
    dataFreshnessPolicy: {
      maxAgeHours: 24,
      liveStatsFeedConnected: true,
      notes: 'ESPN NHL standings & scoreboard queried live per run; starting goalie status not automated.',
    },
    calibrationEvidence: {
      minimumSampleThreshold: MINIMUM_EMPIRICAL_SAMPLE_THRESHOLD,
      settledSampleSize: evidenceForSpec('Ice Hockey').settledSampleSize,
      evidenceStatus: evidenceForSpec('Ice Hockey').evidenceStatus,
      notes: evidenceForSpec('Ice Hockey').notes,
    },
    settlementAvailability: {
      status: 'PARTIAL',
      supportedRules: ['60m regulation 1X2/DC/DNB when regulation score confirmed; explicit OT Moneyline when OT-inclusive score confirmed'],
      gaps: ['Feeds returning only final incl. OT leave regulation markets UNCONFIRMED; starting goaltender feeds absent'],
    },
    explicitRestrictionReason:
      'NHL validated for Desk with explicit regulation vs OT/SO settlement guards; European hockey leagues (KHL/SHL/DEL) stay excluded.',
    knownLimitations: [
      'Starting goaltender confirmation and MoneyPuck xG/shot metrics are not wired (MoneyPuck restricts commercial use).',
      'Regulation-time 1X2/DNB/DC stay RESULT UNCONFIRMED if post-game providers only supply OT-inclusive final scores.',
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
    modelVersion: ACTIVE_MODEL_VERSION,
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
      'Confirmed ATP/WTA fixture status (retirement/walkover risk remains unpriced)',
    ],
    freeDataSources: [
      'ESPN ATP/WTA Rankings (/apis/site/v2/sports/tennis/atp|wta/rankings)',
      'ESPN ATP/WTA Scoreboard (/apis/site/v2/sports/tennis/atp|wta/scoreboard)',
    ],
    dataFreshnessPolicy: {
      maxAgeHours: 24,
      liveStatsFeedConnected: true,
      notes: 'ESPN ATP/WTA rankings & scoreboards wired; Challengers/ITF lack full free feeds.',
    },
    calibrationEvidence: {
      minimumSampleThreshold: MINIMUM_EMPIRICAL_SAMPLE_THRESHOLD,
      settledSampleSize: 0,
      evidenceStatus: 'PENDING_LIVE_SAMPLE',
      notes: 'Surface dispersion and BO3/BO5 Markov recursion unit-tested; live calibration incomplete.',
    },
    settlementAvailability: {
      status: 'PARTIAL',
      supportedRules: ['Completed set scores settle Match Winner, Set Handicap, Set Betting, and O/U Sets'],
      gaps: ['Retirements & walkovers stay UNCONFIRMED; O/U Games cannot settle from set-score-only feeds'],
    },
    explicitRestrictionReason:
      'TESTED only: lacks serve/return hold-break splits and uniform retirement/walkover settlement guarantees.',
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
    modelVersion: ACTIVE_MODEL_VERSION,
    statisticalMethod:
      'Player Elo Logistic Scaling (parity factor s=520) + Exact Best-of-5 / Best-of-7 Set Binomial Distribution (no football/tennis assumptions)',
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
    dataFreshnessPolicy: {
      maxAgeHours: 12,
      liveStatsFeedConnected: false,
      notes: 'No free Table Tennis Elo/H2H feed is connected; live picks default to missing-data SOURCE_ONLY.',
    },
    calibrationEvidence: {
      minimumSampleThreshold: MINIMUM_EMPIRICAL_SAMPLE_THRESHOLD,
      settledSampleSize: 0,
      evidenceStatus: 'UNVERIFIED',
      notes: 'Mathematical BO5/BO7 set distribution tested synthetically; zero live statistical feed coverage.',
    },
    settlementAvailability: {
      status: 'UNCONFIRMED',
      supportedRules: ['Set-score match winner when verified'],
      gaps: ['No free Table Tennis scoreboard/settlement feed wired'],
    },
    explicitRestrictionReason:
      'TESTED mathematically only; no free Table Tennis rating or settlement feed is connected.',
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
    modelVersion: ACTIVE_MODEL_VERSION,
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
    dataFreshnessPolicy: {
      maxAgeHours: 24,
      liveStatsFeedConnected: false,
      notes: 'No free point-per-set statistics feed connected.',
    },
    calibrationEvidence: {
      minimumSampleThreshold: MINIMUM_EMPIRICAL_SAMPLE_THRESHOLD,
      settledSampleSize: 0,
      evidenceStatus: 'UNVERIFIED',
      notes: '6-state set probability normalization and point-total mixture tested; live stats feed absent.',
    },
    settlementAvailability: {
      status: 'PARTIAL',
      supportedRules: ['Set-score match winner and O/U Sets when set scores available'],
      gaps: ['Over/Under Points requires per-set point totals, remaining UNCONFIRMED from set-count scores alone'],
    },
    explicitRestrictionReason:
      'TESTED only: free APIs do not supply club volleyball points-per-set statistics.',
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
    modelVersion: ACTIVE_MODEL_VERSION,
    statisticalMethod:
      'High-Scoring Team Strength Efficiency (~28.5 g/team) + Overdispersed Normal Margin/Total Distribution with Simplex-Normalized 1X2 Draw Window',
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
    dataFreshnessPolicy: {
      maxAgeHours: 24,
      liveStatsFeedConnected: false,
      notes: 'API-Sports free tier provides fixture confirmation only without reliable cross-league scoring splits.',
    },
    calibrationEvidence: {
      minimumSampleThreshold: MINIMUM_EMPIRICAL_SAMPLE_THRESHOLD,
      settledSampleSize: 0,
      evidenceStatus: 'UNVERIFIED',
      notes: 'Simplex-normalized 1X2 probabilities and scale rejection tested synthetically.',
    },
    settlementAvailability: {
      status: 'PARTIAL',
      supportedRules: ['60m regulation score settlement when API-Sports returns final regulation score'],
      gaps: ['Knockout matches going to overtime require explicit regulation score check'],
    },
    explicitRestrictionReason:
      'TESTED only: free standings/goalkeeper save feeds are unavailable across major handball leagues.',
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
    modelVersion: ACTIVE_MODEL_VERSION,
    statisticalMethod:
      'Team Runs Scored/Allowed + Provenance-Tracked Starting Pitcher ERA Adjustment + Negative Binomial (r=4.2) Joint Run Matrix (0..18 runs)',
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
      'Verified team runs-for & runs-against per game (source & freshness tracked)',
      'Starting pitcher ERA with explicit source & freshness metadata when available (never treated as measured team form when absent)',
      'Confirmed fixture schedule via ESPN MLB or API-Sports Baseball',
    ],
    freeDataSources: [
      'ESPN MLB Standings (/apis/v2/sports/baseball/mlb/standings) & Scoreboard',
      'API-Sports Baseball v1 (100 req/day result & schedule verification)',
    ],
    dataFreshnessPolicy: {
      maxAgeHours: 12,
      liveStatsFeedConnected: true,
      notes: 'MLB team run rates wired via ESPN; starting pitcher ERA freshness is recorded per match and flagged if absent.',
    },
    calibrationEvidence: {
      minimumSampleThreshold: MINIMUM_EMPIRICAL_SAMPLE_THRESHOLD,
      settledSampleSize: 0,
      evidenceStatus: 'PENDING_LIVE_SAMPLE',
      notes: 'Negative Binomial run matrix and starting-pitcher ERA sensitivity tested; MLB live calibration pending.',
    },
    settlementAvailability: {
      status: 'PARTIAL',
      supportedRules: ['Final MLB score in runs (extra innings included) with doubleheader timestamp disambiguation'],
      gaps: ['F5/innings props remain UNCONFIRMED; rain-shortened games checked carefully'],
    },
    explicitRestrictionReason:
      'TESTED only: live starting-pitcher confirmation, bullpen fatigue, and weather/park factors are incomplete.',
    knownLimitations: [
      'Free feeds do not guarantee confirmed bullpen fatigue, batting order lineups, or weather/wind park factors.',
      'Absence of verified starting-pitcher ERA is explicitly flagged and never treated as complete measured performance.',
      'Status is TESTED; MLB predictions run shadow math transparently without entering SportyBet Desk.',
    ],
    testsPassed: [
      'sportModels.test.ts (NegBin mass conservation, pitcher ERA freshness & sensitivity, Run Line -1.5, missing stats block)',
      'baseballResults.test.ts (score settlement & doubleheader safety)',
    ],
  },
  {
    sport: 'Rugby',
    modelName: 'Rugby Cluster-Scoring Efficiency & Margin Engine',
    modelVersion: ACTIVE_MODEL_VERSION,
    statisticalMethod:
      'Team Points-For/Against Strength Model (~22.5 pts/team) + Cluster-Calibrated Normal Margin/Total Distribution with Simplex-Normalized 1X2 Draw Window',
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
    dataFreshnessPolicy: {
      maxAgeHours: 24,
      liveStatsFeedConnected: false,
      notes: 'Fixture existence only on free tier; automated club scoring splits not available.',
    },
    calibrationEvidence: {
      minimumSampleThreshold: MINIMUM_EMPIRICAL_SAMPLE_THRESHOLD,
      settledSampleSize: 0,
      evidenceStatus: 'UNVERIFIED',
      notes: 'Simplex-normalized 1X2 & cluster margin distributions unit-tested.',
    },
    settlementAvailability: {
      status: 'PARTIAL',
      supportedRules: ['80m FT score settlement via API-Sports Rugby (excludes AW/unconfirmed states)'],
      gaps: ['Half-time and try-scorer markets UNCONFIRMED'],
    },
    explicitRestrictionReason:
      'TESTED only: free automated standings feeds for rugby points-for/against splits are unavailable.',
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
    modelVersion: ACTIVE_MODEL_VERSION,
    statisticalMethod:
      'Independent 60-Minute Regulation Bivariate Poisson Scoring Grid (0..10 goals, completely separated from Ice Hockey) + 1X2 & Half-Goal Handicap Matrix',
    validationStatus: 'TESTED',
    deskPublishAllowed: false,
    supportedCompetitionsLabel: 'FIH Pro League, Hockey India League, Euro Hockey League, International (no free stats feed; TESTED only)',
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
      'Verified team GF/GA per 60-minute regulation match (strictly isolated from Ice Hockey NHL/KHL stats)',
    ],
    freeDataSources: [
      'None verified at zero cost (requires FIH/federation stats feed)',
    ],
    dataFreshnessPolicy: {
      maxAgeHours: 24,
      liveStatsFeedConnected: false,
      notes: 'No free FIH / Hockey India League live ratings feed connected.',
    },
    calibrationEvidence: {
      minimumSampleThreshold: MINIMUM_EMPIRICAL_SAMPLE_THRESHOLD,
      settledSampleSize: 0,
      evidenceStatus: 'UNVERIFIED',
      notes: '60m regulation Bivariate Poisson mass & Hockey India League disambiguation verified.',
    },
    settlementAvailability: {
      status: 'UNCONFIRMED',
      supportedRules: [],
      gaps: ['No verified free Field Hockey final-score settlement API connected'],
    },
    explicitRestrictionReason:
      'TESTED only: lacks free live FIH / Hockey India League statistical & settlement feeds.',
    knownLimitations: [
      'No public zero-cost API verified for live field hockey club or international ratings.',
      'Status is TESTED; excluded from SportyBet Desk.',
    ],
    testsPassed: [
      'sportModels.test.ts (Poisson mass sum, 1X2 vs DNB consistency, missing-stats rejection)',
    ],
  },
  {
    sport: 'Badminton',
    modelName: 'Badminton Unmodelled / Source-Only Boundary',
    modelVersion: ACTIVE_MODEL_VERSION,
    statisticalMethod: 'None validated — requires verified BWF player ratings, court speed, and match-retirement feeds',
    validationStatus: 'UNSUPPORTED',
    deskPublishAllowed: false,
    supportedCompetitionsLabel: 'BWF World Tour, All England, Thomas/Uber Cup (UNSUPPORTED / SOURCE_ONLY)',
    supportedMarkets: [],
    excludedMarkets: ['All Markets (Match Winner, Set/Game Totals, Handicap)'],
    statisticalDataRequirements: ['Verified BWF player Elo/world ranking & H2H match statistics'],
    freeDataSources: ['None connected in this runtime'],
    dataFreshnessPolicy: {
      maxAgeHours: 24,
      liveStatsFeedConnected: false,
      notes: 'No Badminton stats or scoreboard provider integrated.',
    },
    calibrationEvidence: {
      minimumSampleThreshold: MINIMUM_EMPIRICAL_SAMPLE_THRESHOLD,
      settledSampleSize: 0,
      evidenceStatus: 'UNVERIFIED',
      notes: 'No model implemented; retained strictly as UNSUPPORTED / SOURCE_ONLY.',
    },
    settlementAvailability: {
      status: 'UNCONFIRMED',
      supportedRules: [],
      gaps: ['No Badminton score settlement feed connected'],
    },
    explicitRestrictionReason:
      'UNSUPPORTED: No verified Badminton data feed, quantitative model, or automated settlement pipeline exists.',
    knownLimitations: [
      'All Badminton tips remain strictly SOURCE_ONLY and are never scored or promoted to SportyBet Desk.',
    ],
    testsPassed: ['sportClassification.test.ts (Badminton BWF classification & Desk block)'],
  },
  {
    sport: 'Esports',
    modelName: 'Esports Title-Specific Elo & BO1/BO3/BO5 Series Engine',
    modelVersion: ACTIVE_MODEL_VERSION,
    statisticalMethod:
      'Game-Calibrated Logistic Elo (Dota2 s=380 -> OpenDota wired; CS2/LoL/Valorant lack free Elo feed and stay SOURCE_ONLY) -> Exact BO1/BO3/BO5 Series Binomial Distribution',
    validationStatus: 'TESTED',
    deskPublishAllowed: false,
    supportedCompetitionsLabel:
      'Dota 2 (OpenDota Elo wired; TESTED only), CS2 / LoL / Valorant (SOURCE_ONLY — no free rating API), Other titles (UNSUPPORTED)',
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
    dataFreshnessPolicy: {
      maxAgeHours: 24,
      liveStatsFeedConnected: true,
      notes: 'OpenDota public team ratings wired for Dota 2 only; CS2/LoL/Valorant lack free rating feeds.',
    },
    calibrationEvidence: {
      minimumSampleThreshold: MINIMUM_EMPIRICAL_SAMPLE_THRESHOLD,
      settledSampleSize: 0,
      evidenceStatus: 'PENDING_LIVE_SAMPLE',
      notes: 'Dota 2 BO1/BO3/BO5 binomial math verified; non-Dota titles explicitly downgraded to SOURCE_ONLY.',
    },
    settlementAvailability: {
      status: 'PARTIAL',
      supportedRules: ['Series winner / map count when unambiguous'],
      gaps: ['No automated multi-title Esports result verification API connected; CS2/LoL/Valorant lack rating feeds'],
    },
    explicitRestrictionReason:
      'Dota 2 is TESTED only; CS2, LoL, and Valorant lack free verified rating feeds and remain SOURCE_ONLY.',
    knownLimitations: [
      'CS2, League of Legends, and Valorant lack verified zero-auth rating APIs in this runtime; OpenDota roster stand-ins and patch changes are not tracked.',
      'Status is TESTED for Dota 2 and SOURCE_ONLY for CS2/LoL/Valorant; excluded from SportyBet Desk.',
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
  'result & total goals',
]);

export function getSportCoverageSpec(sport: string): SportCoverageSpec | null {
  return MATRIX_BY_SPORT.get(sport.trim().toLowerCase()) ?? null;
}

export function isDeskPublicationAllowedForStatus(status: ModelValidationStatus): boolean {
  return evaluateValidationRecordStatusCheck(status);
}

function evaluateValidationRecordStatusCheck(status: ModelValidationStatus): boolean {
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
    if (/\b(g\s*-?\s*league|summer\s+league|euroleague|eurocup|acb|nkl|bbl|fiba)\b/i.test(compCombined)) {
      return false;
    }
    return /\b(nba|wnba|ncaa\s+(?:men'?s?\s+)?basketball|mens-college-basketball)\b/i.test(
      compCombined
    );
  }
  if (sportLow === 'ice hockey') {
    return /\bnhl\b/i.test(compCombined);
  }
  const spec = MATRIX_BY_SPORT.get(sportLow);
  return Boolean(spec && spec.validationStatus !== 'UNSUPPORTED');
}

export function getEffectiveSportValidationStatus(
  sport: string,
  competition: string = '',
  standingsCompetitionName?: string,
  market?: string
): ModelValidationStatus {
  return evaluateValidationRecord({
    sport,
    competition,
    standingsCompetitionName,
    market,
  }).status;
}

/**
 * Evidence-driven empirical audit gate:
 * Ensures a model or market can never be treated as VALIDATED solely from high output probability.
 * Requires verified live statistical feed, settlement support, and sufficient settled sample size.
 */
export function assessEmpiricalValidationStatus(params: {
  sport: string;
  competition?: string;
  market?: string;
  settledSampleSize: number;
  brierScore: number | null;
  logLoss: number | null;
  hasLiveStatsFeed: boolean;
  settlementSupport: SettlementSupportStatus;
  minimumSampleThreshold?: number;
}): {
  empiricalStatus: ModelValidationStatus;
  meetsSampleThreshold: boolean;
  reason: string;
} {
  return auditEmpiricalValidationCandidate(params);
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
      // Note: Correct Score has a TESTED Dixon-Coles scoreline matrix model,
      // but remains excluded from validated Desk publication until calibrated.
      return FOOTBALL_SUPPORTED_MARKETS.has(mkt);
    case 'basketball':
      return (
        mkt === 'match winner' ||
        mkt === 'match winner (incl. ot)' ||
        mkt === 'handicap' ||
        mkt === 'team total' ||
        /^(over|under)\s+\d+(?:\.5)\s+points$/i.test(mkt)
      );
    case 'ice hockey':
      return (
        mkt === 'match winner' ||
        mkt === 'match winner (incl. ot)' ||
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
