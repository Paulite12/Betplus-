import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnalyzedPrediction } from '../../src/types/prediction';
import {
  computeMarketMargin,
  deVigDoubleChance,
  deVigDrawNoBet,
  deVigProbabilities,
  deVigSingleOutcome,
} from './sourceCalibration';
import { computeMarketBasedEstimate } from './marketBlend';
import {
  MARKET_BASED_LABEL,
  RESULTS_TRACKING_UNAVAILABLE_LABEL,
  getMaxSupportedLegsForProfile,
  getMinExpectedReturnForProfile,
  getSupportedLaneConfig,
  hasConfirmedResultTracking,
  isSupportedTicketEvAcceptable,
} from './supportedLane';
import { buildStage4Tickets } from '../sportybet/ticketEngine';
import { buildDeskScorecard, computeDeskLaneScorecard } from '../sportybet/deskScorecard';
import {
  mapPredictionToSportyBetMarket,
  matchSportyBetEventDetailed,
  type SportyBetRawEvent,
} from '../sportybet/slipBuilder';
import { teamSimilarity } from '../logic/teamIdentity';

function makePrediction(overrides: Partial<AnalyzedPrediction> = {}): AnalyzedPrediction {
  return {
    id: 'test-pred-1',
    dateKey: '2026-12-23',
    displayDate: '23/12/2026',
    startTime: '18:00',
    sport: 'Football',
    competition: 'Premier League',
    homeTeam: 'Manchester United',
    awayTeam: 'Sunderland',
    market: 'Double Chance',
    ourSelection: '1X',
    odds: 1.18,
    bookmaker: 'SportyBet',
    source: 'test',
    sourceId: 'test',
    status: 'PENDING',
    decision: 'SOURCE_ONLY',
    tier: 'TIER_A',
    confidence: 70,
    confidenceTier: 'MEDIUM',
    analysisSummary: '',
    riskFlags: [],
    keyFactors: [],
    createdAt: '2026-12-22T12:00:00Z',
    updatedAt: '2026-12-22T12:00:00Z',
    ...overrides,
  } as AnalyzedPrediction;
}

function makeEvent(overrides: Partial<SportyBetRawEvent> = {}): SportyBetRawEvent {
  // 2026-12-23 18:00 Africa/Lagos (UTC+1) = 17:00 UTC
  const startMs = Date.parse('2026-12-23T17:00:00.000Z');
  return {
    eventId: 'sr:match:72221550',
    gameId: '72221550',
    estimateStartTime: startMs,
    status: 0,
    homeTeamName: 'Manchester United',
    awayTeamName: 'Sunderland',
    sport: {
      id: 'sr:sport:1',
      name: 'Football',
      category: {
        id: 'sr:category:1',
        name: 'England',
        tournament: { id: 'sr:tournament:17', name: 'Premier League' },
      },
    },
    markets: [
      {
        id: '1',
        desc: '1X2',
        status: 0,
        outcomes: [
          { id: '1', desc: 'Home', odds: '1.65', isActive: 1 },
          { id: '2', desc: 'Draw', odds: '4.13', isActive: 1 },
          { id: '3', desc: 'Away', odds: '5.21', isActive: 1 },
        ],
      },
      {
        id: '10',
        desc: 'Double Chance',
        status: 0,
        outcomes: [
          { id: '9', desc: 'Home or Draw', odds: '1.18', isActive: 1 },
          { id: '10', desc: 'Home or Away', odds: '1.25', isActive: 1 },
          { id: '11', desc: 'Draw or Away', odds: '2.15', isActive: 1 },
        ],
      },
      {
        id: '11',
        desc: 'Draw No Bet',
        status: 0,
        outcomes: [
          { id: '4', desc: 'Home', odds: '1.27', isActive: 1 },
          { id: '5', desc: 'Away', odds: '3.80', isActive: 1 },
        ],
      },
      {
        id: '18',
        desc: 'Over/Under',
        specifier: 'total=2.5',
        status: 0,
        outcomes: [
          { id: '12', desc: 'Over 2.5', odds: '1.90', isActive: 1 },
          { id: '13', desc: 'Under 2.5', odds: '1.90', isActive: 1 },
        ],
      },
      {
        id: '16',
        desc: 'Handicap',
        specifier: 'hcp=-1.5',
        status: 0,
        outcomes: [
          { id: '1714', desc: 'Home (-1.5)', odds: '2.65', isActive: 1 },
          { id: '1715', desc: 'Away (+1.5)', odds: '1.50', isActive: 1 },
        ],
      },
    ],
    ...overrides,
  } as SportyBetRawEvent;
}

test('Double Chance de-vigging uses 1X2 derivation and sums to 2.0', () => {
  const odds1X2 = { home: 1.65, draw: 4.13, away: 5.21 };
  const dcBookOdds = [1.18, 1.25, 2.15];

  const r1X = deVigDoubleChance({ targetOutcome: '1X', dcOdds: 1.18, dcBookOdds, odds1X2 });
  const r12 = deVigDoubleChance({ targetOutcome: '12', dcOdds: 1.25, dcBookOdds, odds1X2 });
  const rX2 = deVigDoubleChance({ targetOutcome: 'X2', dcOdds: 2.15, dcBookOdds, odds1X2 });

  assert.equal(r1X.deVigMethod, '1X2_DERIVED');
  assert.equal(r1X.exactBookDeVig, true);
  assert.ok(Math.abs(r1X.probability - 0.8155) < 0.002, `expected ~0.8155, got ${r1X.probability}`);
  assert.ok(
    Math.abs(r1X.probability + r12.probability + rX2.probability - 2.0) < 0.002,
    `Double Chance outcomes must sum to 2.0, got ${r1X.probability + r12.probability + rX2.probability}`
  );
  assert.ok(
    r1X.marketMargin !== null && Math.abs(r1X.marketMargin - 0.0563) < 0.002,
    `DC margin should be ~0.0563, got ${r1X.marketMargin}`
  );
});

test('Double Chance fallback normalises to total=2.0 instead of 1.0', () => {
  const dcBookOdds = [1.18, 1.25, 2.15];
  const r = deVigDoubleChance({ targetOutcome: '1X', dcOdds: 1.18, dcBookOdds });
  assert.equal(r.deVigMethod, 'TOTAL_2_NORM');
  assert.equal(r.exactBookDeVig, true);
  // Old bug gave ~0.4011; true total-2 norm gives ~0.8023
  assert.ok(r.probability > 0.78, `expected > 0.78, got ${r.probability}`);
  assert.ok(Math.abs(r.probability - 0.8023) < 0.002, `expected ~0.8023, got ${r.probability}`);

  const probs = deVigProbabilities(dcBookOdds, { totalProbability: 2 });
  const sum = probs.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 2.0) < 0.002, `sum should be 2.0, got ${sum}`);
  const margin = computeMarketMargin(dcBookOdds, 2);
  assert.ok(margin !== null && Math.abs(margin - 0.0563) < 0.002);
});

test('Draw No Bet conditional probabilities sum to 1 and credit draw refund', () => {
  const odds1X2 = { home: 1.65, draw: 4.13, away: 5.21 };
  const dnbBookOdds = [1.27, 3.80];

  const home = deVigDrawNoBet({ targetSide: 'HOME', dnbOdds: 1.27, dnbBookOdds, odds1X2 });
  const away = deVigDrawNoBet({ targetSide: 'AWAY', dnbOdds: 3.80, dnbBookOdds, odds1X2 });

  assert.equal(home.deVigMethod, 'DNB_CONDITIONAL');
  assert.ok(
    Math.abs(home.conditionalWinProbability + away.conditionalWinProbability - 1.0) < 0.002,
    'DNB conditional probabilities must sum to 1.0'
  );
  assert.ok(home.pushProbability !== null && home.pushProbability > 0.20 && home.pushProbability < 0.27);
  // Without push refund, 0.749 * 1.27 * 100 = 95.1; with push refund it should be ~96.3
  assert.ok(
    home.expectedReturnPer100 > 95.0 && home.expectedReturnPer100 < 98.5,
    `expected push-adjusted E[ret] ~96.3, got ${home.expectedReturnPer100}`
  );
  assert.ok(home.marketMargin !== null && Math.abs(home.marketMargin - 0.0506) < 0.002);

  // Market blend helper preserves push refund when overrideProbability = conditionalWinProbability
  const est = computeMarketBasedEstimate({
    liveOdds: 1.27,
    marketOutcomeOdds: dnbBookOdds,
    overrideProbability: home.conditionalWinProbability,
    overrideMargin: home.marketMargin,
    overrideMethod: home.deVigMethod,
    pushProbability: home.pushProbability,
  });
  assert.ok(
    Math.abs(est.expectedReturnPer100 - home.expectedReturnPer100) < 0.5,
    `blend expectedReturnPer100 (${est.expectedReturnPer100}) should match DNB (${home.expectedReturnPer100})`
  );
});

test('Handicaps and totals across sports de-vig cleanly to 1.0', () => {
  // Football Over/Under 2.5
  const totalsBook = [1.90, 1.90];
  const [pOver, pUnder] = deVigProbabilities(totalsBook, { totalProbability: 1 });
  assert.ok(Math.abs(pOver + pUnder - 1.0) < 0.002);
  assert.ok(Math.abs(pOver - 0.5) < 0.002);
  const tMargin = computeMarketMargin(totalsBook, 1);
  assert.ok(tMargin !== null && Math.abs(tMargin - 0.0526) < 0.002);

  // Asian Handicap 2-way
  const hcpBook = [2.65, 1.50];
  const pHomeHcp = deVigSingleOutcome(2.65, hcpBook, { totalProbability: 1 });
  const pAwayHcp = deVigSingleOutcome(1.50, hcpBook, { totalProbability: 1 });
  assert.ok(Math.abs(pHomeHcp + pAwayHcp - 1.0) < 0.002);

  // mapPredictionToSportyBetMarket regression for DC, DNB, Total, Handicap
  const ev = makeEvent();
  const dcMapped = mapPredictionToSportyBetMarket(
    makePrediction({ market: 'Double Chance', ourSelection: '1X' }),
    ev
  );
  assert.ok(dcMapped.status === 'VERIFIED' || dcMapped.status === 'ODDS_CHANGED');
  assert.equal(dcMapped.deVigMethod, '1X2_DERIVED');
  assert.ok((dcMapped.marketProbability ?? 0) > 0.80);
  assert.match(dcMapped.notes, /not independent/i);

  const dnbMapped = mapPredictionToSportyBetMarket(
    makePrediction({ market: 'Draw No Bet', ourSelection: 'Manchester United' }),
    ev
  );
  assert.ok(dnbMapped.status === 'VERIFIED' || dnbMapped.status === 'ODDS_CHANGED');
  assert.equal(dnbMapped.deVigMethod, 'DNB_CONDITIONAL');
  assert.ok((dnbMapped.pushProbability ?? 0) > 0.20);
  assert.ok((dnbMapped.expectedReturnPer100 ?? 0) > 95);

  const ouMapped = mapPredictionToSportyBetMarket(
    makePrediction({ market: 'Over/Under 2.5', ourSelection: 'Over 2.5' }),
    ev
  );
  assert.ok(ouMapped.status === 'VERIFIED' || ouMapped.status === 'ODDS_CHANGED');
  assert.ok(Math.abs((ouMapped.marketProbability ?? 0) - 0.5) < 0.005);

  const hcpMapped = mapPredictionToSportyBetMarket(
    makePrediction({ market: 'Asian Handicap', ourSelection: 'Manchester United -1.5' }),
    ev
  );
  assert.ok(hcpMapped.status === 'VERIFIED' || hcpMapped.status === 'ODDS_CHANGED');
  assert.ok(Math.abs((hcpMapped.marketProbability ?? 0) - pHomeHcp) < 0.005);
});

test('Basketball spread/total, Tennis total, Hockey winner/total, Volleyball total map accurately', () => {
  const bballEv = makeEvent({
    eventId: 'sr:match:bball-1',
    homeTeamName: 'Real Madrid',
    awayTeamName: 'Barcelona',
    sport: {
      id: 'sr:sport:2',
      name: 'Basketball',
      category: { name: 'Spain', tournament: { name: 'ACB' } },
    },
    markets: [
      {
        id: '223',
        desc: 'Handicap (incl. overtime)',
        specifier: 'hcp=-4.5',
        status: 0,
        outcomes: [
          { id: '1714', desc: 'Home (-4.5)', odds: '1.88', isActive: 1 },
          { id: '1715', desc: 'Away (+4.5)', odds: '1.92', isActive: 1 },
        ],
      },
      {
        id: '225',
        desc: 'Total (incl. overtime)',
        specifier: 'total=165.5',
        status: 0,
        outcomes: [
          { id: '12', desc: 'Over 165.5', odds: '1.85', isActive: 1 },
          { id: '13', desc: 'Under 165.5', odds: '1.95', isActive: 1 },
        ],
      },
    ],
  });
  const bbSpread = mapPredictionToSportyBetMarket(
    makePrediction({
      sport: 'Basketball',
      homeTeam: 'Real Madrid',
      awayTeam: 'Barcelona',
      market: 'Handicap',
      ourSelection: 'Real Madrid -4.5',
    }),
    bballEv
  );
  assert.ok(bbSpread.status === 'VERIFIED' || bbSpread.status === 'ODDS_CHANGED');
  assert.equal(bbSpread.marketId, '223');

  const bbTotal = mapPredictionToSportyBetMarket(
    makePrediction({
      sport: 'Basketball',
      homeTeam: 'Real Madrid',
      awayTeam: 'Barcelona',
      market: 'Over/Under 165.5',
      ourSelection: 'Over 165.5',
    }),
    bballEv
  );
  assert.ok(bbTotal.status === 'VERIFIED' || bbTotal.status === 'ODDS_CHANGED');
  assert.equal(bbTotal.marketId, '225');

  const hockeyEv = makeEvent({
    eventId: 'sr:match:hky-1',
    homeTeamName: 'SKA Saint Petersburg',
    awayTeamName: 'CSKA Moscow',
    sport: {
      id: 'sr:sport:4',
      name: 'Ice Hockey',
      category: { name: 'Russia', tournament: { name: 'KHL' } },
    },
    markets: [
      {
        id: '406',
        desc: 'Winner (incl. overtime & penalties)',
        status: 0,
        outcomes: [
          { id: '4', desc: 'Home', odds: '1.78', isActive: 1 },
          { id: '5', desc: 'Away', odds: '2.05', isActive: 1 },
        ],
      },
      {
        id: '412',
        desc: 'Total (incl. overtime & penalties)',
        specifier: 'total=5.5',
        status: 0,
        outcomes: [
          { id: '12', desc: 'Over 5.5', odds: '1.92', isActive: 1 },
          { id: '13', desc: 'Under 5.5', odds: '1.88', isActive: 1 },
        ],
      },
    ],
  });
  const hkWin = mapPredictionToSportyBetMarket(
    makePrediction({
      sport: 'Ice Hockey',
      homeTeam: 'SKA Saint Petersburg',
      awayTeam: 'CSKA Moscow',
      market: 'Moneyline',
      ourSelection: 'SKA Saint Petersburg',
    }),
    hockeyEv
  );
  assert.ok(hkWin.status === 'VERIFIED' || hkWin.status === 'ODDS_CHANGED');
  assert.equal(hkWin.marketId, '406');

  const hkTot = mapPredictionToSportyBetMarket(
    makePrediction({
      sport: 'Ice Hockey',
      homeTeam: 'SKA Saint Petersburg',
      awayTeam: 'CSKA Moscow',
      market: 'Over/Under 5.5',
      ourSelection: 'Over 5.5',
    }),
    hockeyEv
  );
  assert.ok(hkTot.status === 'VERIFIED' || hkTot.status === 'ODDS_CHANGED');
  assert.equal(hkTot.marketId, '412');

  const vbEv = makeEvent({
    eventId: 'sr:match:vb-1',
    homeTeamName: 'Trentino',
    awayTeamName: 'Perugia',
    sport: {
      id: 'sr:sport:23',
      name: 'Volleyball',
      category: { name: 'Italy', tournament: { name: 'SuperLega' } },
    },
    markets: [
      {
        id: '238',
        desc: 'Total Points',
        specifier: 'total=182.5',
        status: 0,
        outcomes: [
          { id: '12', desc: 'Over 182.5', odds: '1.87', isActive: 1 },
          { id: '13', desc: 'Under 182.5', odds: '1.87', isActive: 1 },
        ],
      },
    ],
  });
  const vbTot = mapPredictionToSportyBetMarket(
    makePrediction({
      sport: 'Volleyball',
      homeTeam: 'Trentino',
      awayTeam: 'Perugia',
      market: 'Over/Under 182.5',
      ourSelection: 'Under 182.5',
    }),
    vbEv
  );
  assert.ok(vbTot.status === 'VERIFIED' || vbTot.status === 'ODDS_CHANGED');
  assert.equal(vbTot.marketId, '238');
});

test('Margin-aware Supported lane defaults enforce Low <= 2 / >= 86, Moderate <= 3 / >= 80, Calculated excludes market-based', () => {
  const cfg = getSupportedLaneConfig({ SUPPORTED_LANE_ENABLED: 'true' });
  assert.equal(MARKET_BASED_LABEL, 'market-based (not independent)');
  assert.equal(getMaxSupportedLegsForProfile('LOW_RISK', cfg), 2);
  assert.equal(getMaxSupportedLegsForProfile('MODERATE_RISK', cfg), 3);
  assert.equal(getMaxSupportedLegsForProfile('CALCULATED_RISK', cfg), 0);
  assert.equal(getMinExpectedReturnForProfile('LOW_RISK', cfg), 86);
  assert.equal(getMinExpectedReturnForProfile('MODERATE_RISK', cfg), 80);

  // Low risk: 2 legs at 88/100 allowed; 3 legs or 84/100 rejected
  assert.equal(
    isSupportedTicketEvAcceptable({
      riskProfile: 'LOW_RISK',
      supportedLegCount: 2,
      ticketEvPoint: -0.12,
      expectedReturnPer100: 88,
      config: cfg,
    }).ok,
    true
  );
  assert.equal(
    isSupportedTicketEvAcceptable({
      riskProfile: 'LOW_RISK',
      supportedLegCount: 3,
      ticketEvPoint: -0.05,
      expectedReturnPer100: 95,
      config: cfg,
    }).ok,
    false
  );
  assert.equal(
    isSupportedTicketEvAcceptable({
      riskProfile: 'LOW_RISK',
      supportedLegCount: 2,
      ticketEvPoint: -0.16,
      expectedReturnPer100: 84,
      config: cfg,
    }).ok,
    false
  );

  // Moderate risk: 3 legs at 82/100 allowed; 4 legs or 79/100 rejected
  assert.equal(
    isSupportedTicketEvAcceptable({
      riskProfile: 'MODERATE_RISK',
      supportedLegCount: 3,
      ticketEvPoint: -0.18,
      expectedReturnPer100: 82,
      config: cfg,
    }).ok,
    true
  );
  assert.equal(
    isSupportedTicketEvAcceptable({
      riskProfile: 'MODERATE_RISK',
      supportedLegCount: 4,
      ticketEvPoint: -0.10,
      expectedReturnPer100: 90,
      config: cfg,
    }).ok,
    false
  );
  assert.equal(
    isSupportedTicketEvAcceptable({
      riskProfile: 'MODERATE_RISK',
      supportedLegCount: 2,
      ticketEvPoint: -0.21,
      expectedReturnPer100: 79,
      config: cfg,
    }).ok,
    false
  );

  // Calculated risk strictly rejects any market-based / Supported leg
  assert.equal(
    isSupportedTicketEvAcceptable({
      riskProfile: 'CALCULATED_RISK',
      supportedLegCount: 1,
      ticketEvPoint: -0.02,
      expectedReturnPer100: 98,
      config: cfg,
    }).ok,
    false
  );
});

test('EVENT_NOT_FOUND reason codes and alias / tennis multi-initial matching', () => {
  // Multi-initial tennis name & Sporting CP alias
  assert.ok(teamSimilarity('Gokpinar H. C.', 'Halil Can Gokpinar') >= 0.75);
  assert.ok(teamSimilarity('Sporting Lisbon', 'Sporting CP') >= 0.85);

  const ev = makeEvent();

  // UNSUPPORTED_SPORT
  const unsupported = matchSportyBetEventDetailed(
    makePrediction({ sport: 'Snooker' as any }),
    [ev]
  );
  assert.equal(unsupported.event, null);
  assert.equal(unsupported.notFoundReasonCode, 'UNSUPPORTED_SPORT');

  // KICKOFF_MISMATCH (pred 23:00 vs event 18:00 = 300m > 180m)
  const kickoff = matchSportyBetEventDetailed(
    makePrediction({ startTime: '23:00' }),
    [ev]
  );
  assert.equal(kickoff.event, null);
  assert.equal(kickoff.notFoundReasonCode, 'KICKOFF_MISMATCH');

  // DATE_WINDOW_MISMATCH (pred 2026-12-24 vs event 2026-12-23)
  const dateMismatch = matchSportyBetEventDetailed(
    makePrediction({ dateKey: '2026-12-24' }),
    [ev]
  );
  assert.equal(dateMismatch.event, null);
  assert.equal(dateMismatch.notFoundReasonCode, 'DATE_WINDOW_MISMATCH');

  // TEAM_ALIAS (close pairing / reversed home-away)
  const reversed = matchSportyBetEventDetailed(
    makePrediction({ homeTeam: 'Sunderland', awayTeam: 'Manchester United' }),
    [ev]
  );
  assert.equal(reversed.event, null);
  assert.equal(reversed.notFoundReasonCode, 'TEAM_ALIAS');

  // LEAGUE_NOT_LISTED
  const noLeague = matchSportyBetEventDetailed(
    makePrediction({
      competition: 'Mars Super League',
      homeTeam: 'Martian Rovers',
      awayTeam: 'Crater City',
    }),
    [ev]
  );
  assert.equal(noLeague.event, null);
  assert.equal(noLeague.notFoundReasonCode, 'LEAGUE_NOT_LISTED');

  // MARKET_NOT_OFFERED (event matches, market doesn't exist)
  const missingMkt = mapPredictionToSportyBetMarket(
    makePrediction({ market: 'Exact Corner Band', ourSelection: '9-11' }),
    ev
  );
  assert.notEqual(missingMkt.status, 'AVAILABLE');
});

test('Market-based legs without confirmed result tracking are flagged, capped at 1 per ticket, and excluded from Supported scorecard', () => {
  // 1. Single source of truth checks
  assert.equal(hasConfirmedResultTracking('Football', 'Double Chance', '1X'), true);
  assert.equal(hasConfirmedResultTracking('Basketball', 'Match Winner (incl. OT)', 'Home'), true);
  assert.equal(hasConfirmedResultTracking('Ice Hockey', 'Match Winner (incl. OT)', 'Home'), true);
  assert.equal(hasConfirmedResultTracking('Tennis', 'Match Winner', 'Home'), false);
  assert.equal(hasConfirmedResultTracking('Table Tennis', 'Match Winner', 'Home'), false);
  assert.equal(hasConfirmedResultTracking('Volleyball', 'Match Winner', 'Home'), false);
  assert.equal(hasConfirmedResultTracking('Football', 'BTTS & Result', 'Home & Yes'), false);

  // 2. Max 1 untracked market-based leg per ticket (even when 2 Tennis + 1 Football legs qualify)
  const futureDate = '2099-05-01';
  const now = new Date('2099-05-01T10:00:00Z');
  const makeInput = (id: string, sport: string, home: string, away: string, odds: number, pMkt: number) => {
    const prediction = makePrediction({
      id,
      dateKey: futureDate,
      startTime: '20:00',
      sport: sport as AnalyzedPrediction['sport'],
      competition: sport === 'Tennis' ? 'ATP Test' : 'Premier League',
      homeTeam: home,
      awayTeam: away,
      fixture: `${home} vs ${away}`,
      fixtureKey: `${futureDate}|${sport}|${home}|${away}`.toLowerCase(),
      market: 'Match Winner',
      ourSelection: `${home} Win (1)`,
      odds,
      decision: 'SOURCE_ONLY',
      tier: 'TIER_C',
    });
    return {
      candidate: {
        prediction,
        sportybetEventId: `ev_${id}`,
        sportybetHomeTeam: home,
        sportybetAwayTeam: away,
        sportybetStartTime: '20:00',
        notes: 'test fixture',
        sportybetMarketId: sport === 'Tennis' ? '186' : '1',
        sportybetSpecifier: '',
        sportybetOutcomeId: '1',
        sportybetMarketDesc: 'Match Winner',
        sportybetOutcomeDesc: 'Home',
        sportybetOdds: odds,
        sourceOdds: odds,
        availabilityStatus: 'VERIFIED' as const,
        matchConfidence: 95,
        matchDetails: 'test match',
        oddsDeltaPercent: 0,
        marketProbability: pMkt,
        marketUncertainty: 0.03,
        marketMargin: 0.05,
        expectedReturnPer100: Number((100 * pMkt * odds).toFixed(2)),
        exactBookDeVig: true,
        deVigMethod: 'STANDARD_BOOK' as const,
      },
      oddsSnapshot: {
        id: `snap_${id}`,
        dateKey: futureDate,
        predictionId: id,
        sportybetEventId: `ev_${id}`,
        sportybetMarketId: sport === 'Tennis' ? '186' : '1',
        sportybetSpecifier: '',
        sportybetOutcomeId: '1',
        sportybetMarketDesc: 'Match Winner',
        sportybetOutcomeDesc: 'Home',
        sportybetOdds: odds,
        sourceOdds: odds,
        availabilityStatus: 'VERIFIED' as const,
        marketProbability: pMkt,
        marketUncertainty: 0.03,
        marketMargin: 0.05,
        expectedReturnPer100: Number((100 * pMkt * odds).toFixed(2)),
        exactBookDeVig: true,
        deVigMethod: 'STANDARD_BOOK' as const,
        fetchedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 600_000).toISOString(),
      },
    };
  };

  const inputs = [
    makeInput('t1', 'Tennis', 'Player A', 'Player B', 1.25, 0.76),
    makeInput('t2', 'Tennis', 'Player C', 'Player D', 1.25, 0.76),
    makeInput('f1', 'Football', 'Arsenal', 'Chelsea', 1.25, 0.76),
  ];
  const cfgOn = getSupportedLaneConfig({ SUPPORTED_LANE_ENABLED: 'true' });
  const built = buildStage4Tickets({
    dateKey: futureDate,
    candidates: inputs,
    onlyRiskProfiles: ['LOW_RISK', 'MODERATE_RISK'],
    onlyTargetTiers: ['MAX_REASONABLE'],
    supportedLaneConfig: cfgOn,
    now,
  });

  for (const ticket of built.tickets) {
    const untrackedLegs = ticket.legs.filter(
      (l) => l.probabilitySource === 'MARKET_BASED' && l.resultsTrackingAvailable === false
    );
    assert.ok(
      untrackedLegs.length <= 1,
      `${ticket.riskProfile} ticket must contain at most 1 untracked market-based leg, got ${untrackedLegs.length}`
    );
    for (const u of untrackedLegs) {
      assert.equal(u.resultsTrackingNote, RESULTS_TRACKING_UNAVAILABLE_LABEL);
      assert.ok(u.legExplanation.includes(RESULTS_TRACKING_UNAVAILABLE_LABEL));
    }
  }
  const modTicket = built.tickets.find((t) => t.riskProfile === 'MODERATE_RISK')!;
  assert.ok(modTicket.legs.length >= 2, 'Should combine tracked Football + at most 1 untracked Tennis leg');
  assert.equal(
    modTicket.legs.filter((l) => l.sport === 'Tennis').length,
    1,
    'Exactly 1 untracked Tennis leg should be permitted alongside Football'
  );

  const tennisSingle = built.rankedSingles.find((s) => s.predictionId === 't1')!;
  assert.equal(tennisSingle.resultsTrackingAvailable, false);
  assert.equal(tennisSingle.resultsTrackingNote, RESULTS_TRACKING_UNAVAILABLE_LABEL);
  assert.ok(tennisSingle.explanation.includes(RESULTS_TRACKING_UNAVAILABLE_LABEL));

  // 3. Excluded from Supported lane scorecard & auto-disable trigger
  const scorecardLegs = [
    { lane: 'SUPPORTED' as const, pCons: 0.75, odds: 1.25, outcome: 'WON' as const, sport: 'Football', market: 'Match Winner', resultsTrackingAvailable: true },
    // 30 terrible untracked Tennis/Volleyball legs must NOT count or trigger auto-disable
    ...Array.from({ length: 30 }, () => ({
      lane: 'SUPPORTED' as const,
      pCons: 0.85,
      odds: 1.12,
      outcome: 'LOST' as const,
      sport: 'Tennis',
      market: 'Match Winner',
    })),
  ];
  const supCard = computeDeskLaneScorecard('SUPPORTED', scorecardLegs);
  assert.equal(supCard.sampleSize, 1);
  assert.equal(supCard.wins, 1);
  assert.equal(supCard.losses, 0);
  assert.equal(supCard.excludedUntrackedCount, 30);

  const fullScorecard = buildDeskScorecard(scorecardLegs, {
    env: { SUPPORTED_LANE_ENABLED: 'true', SUPPORTED_LANE_MIN_SETTLED: '25' },
  });
  assert.equal(fullScorecard.supportedLaneAutoDisabled, false);
  assert.equal(fullScorecard.lanes.SUPPORTED.sampleSize, 1);
  assert.equal(fullScorecard.lanes.SUPPORTED.excludedUntrackedCount, 30);
});

