import test from 'node:test';
import assert from 'node:assert/strict';
import type { AnalyzedPrediction } from '../../src/types/prediction';
import {
  buildAllFiveSlips,
  calculateAccumulatorProbability,
  mapPredictionToSportyBetMarket,
  matchSportyBetEvent,
  matchSportyBetEventDetailed,
  settleSlipFromPredictions,
  type MatchedCandidate,
  type SportyBetRawEvent,
} from './slipBuilder';

function makePrediction(overrides: Partial<AnalyzedPrediction> = {}): AnalyzedPrediction {
  return {
    id: overrides.id ?? 'p1',
    dateKey: overrides.dateKey ?? '2026-12-03',
    fixtureKey: overrides.fixtureKey ?? '2026-12-03::football::tottenham::fulham',
    sport: overrides.sport ?? 'Football',
    competition: overrides.competition ?? 'England: Premier League',
    fixture: overrides.fixture ?? 'Tottenham vs Fulham',
    homeTeam: overrides.homeTeam ?? 'Tottenham',
    awayTeam: overrides.awayTeam ?? 'Fulham',
    startTime: overrides.startTime ?? '20:00',
    market: overrides.market ?? 'Match Winner',
    ourSelection: overrides.ourSelection ?? 'Tottenham Win (1)',
    sourceIds: ['everydaywinningtips'],
    sourceNames: ['Everyday Winning Tips'],
    sourceAttributions: [],
    odds: overrides.odds ?? 1.8,
    impliedProbability: 0.55,
    estimatedProbability: overrides.estimatedProbability ?? 0.62,
    expectedValue: 0.05,
    valueClassification: 'GOOD_VALUE',
    confidence: overrides.confidence ?? 'HIGH CONFIDENCE',
    decision: overrides.decision ?? 'PUBLISHED',
    decisionReason: 'Strong evidence',
    supportingEvidence: ['Home edge'],
    riskFactors: ['Variance'],
    analyticalExplanation: 'Home side favored on expected goals.',
    mainRiskWarning: 'Rotation risk',
    status: overrides.status ?? 'PENDING',
    actualScore: overrides.actualScore ?? null,
    settledAt: null,
    settlementNotes: null,
    modelVersion: 'v1.0.0-quant-lagos',
    createdAt: '2026-12-03T07:00:00.000Z',
    ...overrides,
  };
}

test('matchSportyBetEvent matches direct home/away teams on same date and rejects reversed fixtures', () => {
  const startMs = Date.UTC(2026, 11, 3, 19, 0, 0); // 20:00 WAT
  const events: SportyBetRawEvent[] = [
    {
      eventId: 'sr:match:100',
      estimateStartTime: startMs,
      status: 0,
      homeTeamName: 'Tottenham Hotspur',
      awayTeamName: 'Fulham FC',
      markets: [],
    },
    {
      eventId: 'sr:match:200',
      estimateStartTime: startMs,
      status: 0,
      homeTeamName: 'Arsenal',
      awayTeamName: 'Chelsea',
      markets: [],
    },
  ];

  const matched = matchSportyBetEvent(makePrediction(), events);
  assert.equal(matched?.eventId, 'sr:match:100');

  const reversed = matchSportyBetEvent(
    makePrediction({ homeTeam: 'Fulham', awayTeam: 'Tottenham' }),
    events
  );
  assert.equal(reversed, null);

  // Alias canonicalization matches Man Utd vs Manchester United with high confidence
  const aliasEvents: SportyBetRawEvent[] = [
    {
      eventId: 'sr:match:300',
      estimateStartTime: startMs,
      status: 0,
      homeTeamName: 'Manchester United',
      awayTeamName: 'Newcastle United',
      markets: [],
    },
  ];
  const aliasMatch = matchSportyBetEventDetailed(
    makePrediction({
      homeTeam: 'Man Utd',
      awayTeam: 'Newcastle Utd',
      fixture: 'Man Utd vs Newcastle Utd',
    }),
    aliasEvents
  );
  assert.equal(aliasMatch.event?.eventId, 'sr:match:300');
  assert.ok(aliasMatch.confidence >= 70);
});

test('mapPredictionToSportyBetMarket maps exact markets and flags suspended/unavailable markets', () => {
  const ev: SportyBetRawEvent = {
    eventId: 'sr:match:100',
    estimateStartTime: Date.UTC(2026, 11, 3, 19, 0, 0),
    status: 0,
    homeTeamName: 'Tottenham',
    awayTeamName: 'Fulham',
    markets: [
      {
        id: '18',
        desc: 'Over/Under',
        specifier: 'total=1.5',
        status: 0,
        outcomes: [
          { id: '12', desc: 'Over 1.5', odds: '1.28', isActive: 1 },
          { id: '13', desc: 'Under 1.5', odds: '3.90', isActive: 1 },
        ],
      },
      {
        id: '29',
        desc: 'GG/NG',
        status: 1, // suspended
        outcomes: [
          { id: '74', desc: 'Yes', odds: '1.83', isActive: 0 },
          { id: '76', desc: 'No', odds: '1.98', isActive: 0 },
        ],
      },
    ],
  };

  const ouRes = mapPredictionToSportyBetMarket(
    makePrediction({ market: 'Over 1.5 Goals', ourSelection: 'Over 1.5 Goals', odds: 1.25 }),
    ev
  );
  assert.equal(ouRes.status, 'VERIFIED');
  assert.equal(ouRes.odds, 1.28);
  assert.equal(ouRes.specifier, 'total=1.5');
  assert.equal(ouRes.outcomeId, '12');

  const suspRes = mapPredictionToSportyBetMarket(
    makePrediction({ market: 'Both Teams To Score', ourSelection: 'BTTS Yes (GG)' }),
    ev
  );
  assert.equal(suspRes.status, 'SUSPENDED');
  assert.equal(suspRes.odds, null);

  const tennisEv: SportyBetRawEvent = {
    eventId: 'sr:match:999',
    estimateStartTime: Date.UTC(2026, 11, 3, 14, 0, 0),
    status: 0,
    homeTeamName: 'Vogt M.',
    awayTeamName: 'Tona M.',
    markets: [
      {
        id: '186',
        desc: 'Winner',
        status: 0,
        outcomes: [
          { id: '4', desc: 'Home', odds: '1.67', isActive: 1 },
          { id: '5', desc: 'Away', odds: '2.10', isActive: 1 },
        ],
      },
    ],
  };
  const winASetRes = mapPredictionToSportyBetMarket(
    makePrediction({
      sport: 'Tennis',
      homeTeam: 'Vogt M.',
      awayTeam: 'Tona M.',
      market: 'Match Winner',
      ourSelection: 'Vogt M. to Win a Set',
    }),
    tennisEv
  );
  assert.equal(winASetRes.status, 'MARKET_UNAVAILABLE');

  // Draw No Bet & 1st Half 1X2 mapping
  const dnbAndHtEv: SportyBetRawEvent = {
    eventId: 'sr:match:555',
    estimateStartTime: Date.UTC(2026, 11, 3, 19, 0, 0),
    status: 0,
    homeTeamName: 'Arsenal',
    awayTeamName: 'Chelsea',
    markets: [
      {
        id: '11',
        desc: 'Draw No Bet',
        status: 0,
        outcomes: [
          { id: '4', desc: 'Home', odds: '1.35', isActive: 1 },
          { id: '5', desc: 'Away', odds: '3.10', isActive: 1 },
        ],
      },
      {
        id: '60',
        desc: '1st Half - 1X2',
        status: 0,
        outcomes: [
          { id: '1', desc: 'Home', odds: '2.10', isActive: 1 },
          { id: '2', desc: 'Draw', odds: '2.30', isActive: 1 },
          { id: '3', desc: 'Away', odds: '4.50', isActive: 1 },
        ],
      },
    ],
  };

  const dnbRes = mapPredictionToSportyBetMarket(
    makePrediction({
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      market: 'Draw No Bet',
      ourSelection: 'Arsenal Draw No Bet',
      odds: 1.35,
    }),
    dnbAndHtEv
  );
  assert.equal(dnbRes.status, 'VERIFIED');
  assert.equal(dnbRes.marketId, '11');
  assert.equal(dnbRes.odds, 1.35);

  const htRes = mapPredictionToSportyBetMarket(
    makePrediction({
      homeTeam: 'Arsenal',
      awayTeam: 'Chelsea',
      market: '1st Half 1X2',
      ourSelection: 'Arsenal Win 1st Half',
      odds: 2.1,
    }),
    dnbAndHtEv
  );
  assert.equal(htRes.status, 'VERIFIED');
  assert.equal(htRes.marketId, '60');
  assert.equal(htRes.odds, 2.1);

  // Tennis Set Betting (192/193), Ice Hockey (406/412), Volleyball (186/237)
  const tennisSetEv: SportyBetRawEvent = {
    eventId: 'sr:match:700',
    estimateStartTime: Date.UTC(2026, 11, 3, 15, 0, 0),
    status: 0,
    homeTeamName: 'Ruusuvuori E.',
    awayTeamName: 'Martinez P.',
    markets: [
      {
        id: '192',
        desc: 'Home to win a set',
        status: 0,
        outcomes: [
          { id: '74', desc: 'Yes', odds: '1.30', isActive: 1 },
          { id: '76', desc: 'No', odds: '3.25', isActive: 1 },
        ],
      },
    ],
  };
  const setBetRes = mapPredictionToSportyBetMarket(
    makePrediction({
      sport: 'Tennis',
      homeTeam: 'Ruusuvuori E.',
      awayTeam: 'Martinez P.',
      market: 'Set Betting',
      ourSelection: 'Ruusuvuori E. to Win a Set',
      odds: 1.3,
    }),
    tennisSetEv
  );
  assert.equal(setBetRes.status, 'VERIFIED');
  assert.equal(setBetRes.marketId, '192');
  assert.equal(setBetRes.outcomeId, '74');
  assert.equal(setBetRes.odds, 1.3);

  const hockeyEv: SportyBetRawEvent = {
    eventId: 'sr:match:701',
    estimateStartTime: Date.UTC(2026, 11, 3, 18, 0, 0),
    status: 0,
    homeTeamName: 'Tappara',
    awayTeamName: 'SaiPa',
    markets: [
      {
        id: '406',
        desc: 'Winner (incl. overtime and penalties)',
        status: 0,
        outcomes: [
          { id: '4', desc: 'Home', odds: '1.42', isActive: 1 },
          { id: '5', desc: 'Away', odds: '2.75', isActive: 1 },
        ],
      },
      {
        id: '412',
        desc: 'Total (incl. overtime and penalties)',
        specifier: 'total=5.5',
        status: 0,
        outcomes: [
          { id: '12', desc: 'Over 5.5', odds: '1.85', isActive: 1 },
          { id: '13', desc: 'Under 5.5', odds: '1.90', isActive: 1 },
        ],
      },
    ],
  };
  const hockeyWin = mapPredictionToSportyBetMarket(
    makePrediction({
      sport: 'Ice Hockey',
      homeTeam: 'Tappara',
      awayTeam: 'SaiPa',
      market: 'Match Winner',
      ourSelection: 'Tappara Win (1)',
      odds: 1.42,
    }),
    hockeyEv
  );
  assert.equal(hockeyWin.status, 'VERIFIED');
  assert.equal(hockeyWin.marketId, '406');
  assert.equal(hockeyWin.odds, 1.42);

  const hockeyOu = mapPredictionToSportyBetMarket(
    makePrediction({
      sport: 'Ice Hockey',
      homeTeam: 'Tappara',
      awayTeam: 'SaiPa',
      market: 'Over 5.5 Goals',
      ourSelection: 'Over 5.5 Goals',
      odds: 1.85,
    }),
    hockeyEv
  );
  assert.equal(hockeyOu.status, 'VERIFIED');
  assert.equal(hockeyOu.marketId, '412');
  assert.equal(hockeyOu.odds, 1.85);

  const volleyEv: SportyBetRawEvent = {
    eventId: 'sr:match:702',
    estimateStartTime: Date.UTC(2026, 11, 3, 19, 0, 0),
    status: 0,
    homeTeamName: 'Perugia',
    awayTeamName: 'Modena',
    markets: [
      {
        id: '186',
        desc: 'Winner',
        status: 0,
        outcomes: [
          { id: '4', desc: 'Home', odds: '1.22', isActive: 1 },
          { id: '5', desc: 'Away', odds: '3.90', isActive: 1 },
        ],
      },
      {
        id: '237',
        desc: 'Point handicap',
        specifier: 'hcp=-12.5',
        status: 0,
        outcomes: [
          { id: '1714', desc: 'Home (-12.5)', odds: '1.85', isActive: 1 },
          { id: '1715', desc: 'Away (+12.5)', odds: '1.85', isActive: 1 },
        ],
      },
    ],
  };
  const volleyWin = mapPredictionToSportyBetMarket(
    makePrediction({
      sport: 'Volleyball',
      homeTeam: 'Perugia',
      awayTeam: 'Modena',
      market: 'Match Winner',
      ourSelection: 'Perugia Win (1)',
      odds: 1.22,
    }),
    volleyEv
  );
  assert.equal(volleyWin.status, 'VERIFIED');
  assert.equal(volleyWin.marketId, '186');
  assert.equal(volleyWin.odds, 1.22);

  const volleyHcp = mapPredictionToSportyBetMarket(
    makePrediction({
      sport: 'Volleyball',
      homeTeam: 'Perugia',
      awayTeam: 'Modena',
      market: 'Handicap',
      ourSelection: 'Modena +12.5',
      odds: 1.85,
    }),
    volleyEv
  );
  assert.equal(volleyHcp.status, 'VERIFIED');
  assert.equal(volleyHcp.marketId, '237');
  assert.equal(volleyHcp.odds, 1.85);
});

test('calculateAccumulatorProbability multiplies independent probabilities and penalizes correlation', () => {
  const indep = calculateAccumulatorProbability([
    { estimatedProbability: 0.7, competition: 'La Liga', sport: 'Football', fixtureKey: 'f1' },
    { estimatedProbability: 0.6, competition: 'NBA', sport: 'Basketball', fixtureKey: 'f2' },
  ]);
  assert.equal(indep.isCorrelated, false);
  assert.equal(indep.probability, 0.42);

  const sameFixture = calculateAccumulatorProbability([
    { estimatedProbability: 0.7, competition: 'La Liga', sport: 'Football', fixtureKey: 'f1' },
    { estimatedProbability: 0.6, competition: 'La Liga', sport: 'Football', fixtureKey: 'f1' },
  ]);
  assert.equal(sameFixture.isCorrelated, true);
  assert.ok(sameFixture.probability < 0.42);
});

test('buildAllFiveSlips allows VERY STRONG predictions only and strictly excludes STRONG, MODERATE, HIGH RISK, and REJECTED', () => {
  const mkCandidate = (
    idx: number,
    sport: string,
    odds: number,
    prob: number,
    conf: AnalyzedPrediction['confidence'] = 'VERY STRONG',
    decision: AnalyzedPrediction['decision'] = 'PUBLISHED',
    avail: MatchedCandidate['availabilityStatus'] = 'VERIFIED',
    dateKeyOverride: string = '2099-12-03'
  ): MatchedCandidate => ({
    prediction: makePrediction({
      id: `p${idx}`,
      dateKey: dateKeyOverride,
      fixtureKey: `${dateKeyOverride}::${sport.toLowerCase()}::h${idx}::a${idx}`,
      sport,
      competition: `League ${idx}`,
      fixture: `Home${idx} vs Away${idx}`,
      homeTeam: `Home${idx}`,
      awayTeam: `Away${idx}`,
      estimatedProbability: prob,
      confidence: conf,
      decision,
      odds,
    }),
    sportybetEventId: `sr:match:${idx}`,
    sportybetHomeTeam: `Home${idx}`,
    sportybetAwayTeam: `Away${idx}`,
    sportybetStartTime: '18:00',
    sportybetMarketId: '1',
    sportybetSpecifier: '',
    sportybetOutcomeId: '1',
    sportybetMarketDesc: '1X2',
    sportybetOutcomeDesc: 'Home',
    sportybetOdds: odds,
    oddsDeltaPercent: 0,
    availabilityStatus: avail,
    notes: 'Verified',
  });

  const pool: MatchedCandidate[] = [
    mkCandidate(1, 'Football', 1.42, 0.84, 'VERY STRONG', 'PUBLISHED'),
    mkCandidate(2, 'Basketball', 1.41, 0.82, 'VERY STRONG', 'PUBLISHED'),
    mkCandidate(3, 'Tennis', 1.55, 0.81, 'VERY STRONG', 'PUBLISHED'),
    mkCandidate(4, 'Ice Hockey', 1.65, 0.8, 'VERY STRONG', 'PUBLISHED'),
    mkCandidate(5, 'Handball', 1.7, 0.79, 'VERY STRONG', 'PUBLISHED'),
    // STRONG, MODERATE, HIGH RISK & REJECTED MUST NEVER enter any SportyBet Desk section
    mkCandidate(6, 'Football', 1.55, 0.72, 'STRONG', 'PUBLISHED'),
    mkCandidate(12, 'Football', 1.6, 0.62, 'MODERATE', 'PUBLISHED'),
    mkCandidate(7, 'Football', 1.85, 0.54, 'HIGH RISK', 'RISKY'),
    mkCandidate(8, 'Football', 1.9, 0.35, 'REJECTED', 'REJECTED'),
    mkCandidate(9, 'Football', 1.5, 0.82, 'VERY STRONG', 'PUBLISHED', 'MARKET_UNAVAILABLE'),
    {
      ...mkCandidate(10, 'Football', 1.7, 0.82, 'VERY STRONG', 'PUBLISHED'),
      prediction: makePrediction({
        id: 'p10',
        dateKey: '2099-12-03',
        fixtureKey: '2099-12-03::football::h10::a10',
        confidence: 'VERY STRONG',
        estimatedProbability: 0.82,
        status: 'WON',
        odds: 1.7,
      }),
    },
    mkCandidate(11, 'Football', 1.45, 0.84, 'VERY STRONG', 'PUBLISHED', 'VERIFIED', '2020-01-01'),
  ];

  const slips = buildAllFiveSlips({
    dateKey: '2099-12-03',
    matchedCandidates: pool,
    maxSelectionsCap: 5,
  });

  assert.equal(slips.length, 5);
  const twoOdds = slips.find((s) => s.category === 'TWO_ODDS')!;
  assert.ok(twoOdds.combinedOdds >= 1.8 && twoOdds.combinedOdds <= 2.2);

  const threeSeven = slips.find((s) => s.category === 'THREE_TO_SEVEN_ODDS')!;
  assert.ok(threeSeven.combinedOdds >= 3.0 && threeSeven.combinedOdds <= 7.0);

  // Max eligible VERY STRONG product (1.42 * 1.41 * 1.55 * 1.65 * 1.70 = 8.71) reaches 10 Odds lower bound cleanly
  const tenOdds = slips.find((s) => s.category === 'TEN_ODDS')!;
  assert.equal(tenOdds.status, 'READY');
  assert.ok(tenOdds.combinedOdds >= 8.5 && tenOdds.combinedOdds <= 12.0);

  const maxOdds = slips.find((s) => s.category === 'MAXIMUM_ODDS')!;
  assert.equal(maxOdds.selections.length, 5);
  assert.equal(maxOdds.riskLevel, 'HIGH');

  // Strict guard: STRONG (p6), MODERATE (p12), HIGH RISK (p7), REJECTED (p8), UNAVAILABLE (p9), SETTLED (p10), STARTED (p11) must NEVER enter any slip
  for (const s of slips) {
    assert.ok(
      s.selections.every(
        (l) => !['p6', 'p7', 'p8', 'p9', 'p10', 'p11', 'p12'].includes(l.predictionId)
      ),
      `Slip ${s.category} leaked non-VERY STRONG or invalid leg`
    );
    assert.ok(
      s.selections.every((l) => l.confidence === 'VERY STRONG'),
      `Slip ${s.category} contained non-VERY STRONG leg`
    );
  }
});

test('settleSlipFromPredictions settles accumulator as LOST when any single leg loses', () => {
  const slips = buildAllFiveSlips({
    dateKey: '2099-12-03',
    matchedCandidates: [
      {
        prediction: makePrediction({
          id: 'p1',
          dateKey: '2099-12-03',
          fixtureKey: 'f1',
          confidence: 'VERY STRONG',
          estimatedProbability: 0.87,
        }),
        sportybetEventId: 'e1',
        sportybetHomeTeam: 'H1',
        sportybetAwayTeam: 'A1',
        sportybetStartTime: '15:00',
        sportybetMarketId: '1',
        sportybetSpecifier: '',
        sportybetOutcomeId: '1',
        sportybetMarketDesc: '1X2',
        sportybetOutcomeDesc: 'Home',
        sportybetOdds: 1.42,
        oddsDeltaPercent: 0,
        availabilityStatus: 'VERIFIED',
        notes: 'ok',
      },
      {
        prediction: makePrediction({
          id: 'p2',
          dateKey: '2099-12-03',
          fixtureKey: 'f2',
          confidence: 'VERY STRONG',
          estimatedProbability: 0.86,
        }),
        sportybetEventId: 'e2',
        sportybetHomeTeam: 'H2',
        sportybetAwayTeam: 'A2',
        sportybetStartTime: '17:00',
        sportybetMarketId: '1',
        sportybetSpecifier: '',
        sportybetOutcomeId: '1',
        sportybetMarketDesc: '1X2',
        sportybetOutcomeDesc: 'Home',
        sportybetOdds: 1.42,
        oddsDeltaPercent: 0,
        availabilityStatus: 'VERIFIED',
        notes: 'ok',
      },
    ],
    maxSelectionsCap: 10,
    onlyCategory: 'TWO_ODDS',
  });

  const slip = slips[0];
  const map = new Map<string, AnalyzedPrediction>([
    ['p1', makePrediction({ id: 'p1', status: 'WON', actualScore: '2-0' })],
    ['p2', makePrediction({ id: 'p2', status: 'LOST', actualScore: '0-1' })],
  ]);

  const settled = settleSlipFromPredictions(slip, map);
  assert.equal(settled.settlementStatus, 'LOST');
  assert.equal(settled.updatedSelections[0].legStatus, 'WON');
  assert.equal(settled.updatedSelections[1].legStatus, 'LOST');
  assert.equal(settled.effectiveSettledOdds, 0);

  // Partially settled when one leg WON and one leg PENDING
  const partial = settleSlipFromPredictions(
    slip,
    new Map<string, AnalyzedPrediction>([
      ['p1', makePrediction({ id: 'p1', status: 'WON', actualScore: '2-0' })],
      ['p2', makePrediction({ id: 'p2', status: 'PENDING', actualScore: null })],
    ])
  );
  assert.equal(partial.settlementStatus, 'PARTIALLY SETTLED');
  assert.equal(partial.settledLegCount, 1);
  assert.equal(partial.pendingLegCount, 1);

  // Void leg recalculates effective odds across winning legs
  const voidAdj = settleSlipFromPredictions(
    slip,
    new Map<string, AnalyzedPrediction>([
      ['p1', makePrediction({ id: 'p1', status: 'WON', actualScore: '2-0' })],
      ['p2', makePrediction({ id: 'p2', status: 'VOID', actualScore: null })],
    ])
  );
  assert.equal(voidAdj.settlementStatus, 'WON');
  assert.equal(voidAdj.effectiveSettledOdds, 1.42);

  // LOST 2-leg/3-leg accumulator tracks pending legs until all remaining matches finish
  const threeLegSlip = buildAllFiveSlips({
    dateKey: '2099-12-03',
    matchedCandidates: ['p1', 'p2', 'p3'].map((id, i) => ({
      prediction: makePrediction({
        id,
        dateKey: '2099-12-03',
        fixtureKey: `f${i + 1}`,
        confidence: 'VERY STRONG',
        estimatedProbability: 0.87,
        odds: 1.5,
      }),
      sportybetEventId: `e${i + 1}`,
      sportybetHomeTeam: `H${i + 1}`,
      sportybetAwayTeam: `A${i + 1}`,
      sportybetStartTime: '18:00',
      sportybetMarketId: '1',
      sportybetSpecifier: '',
      sportybetOutcomeId: '1',
      sportybetMarketDesc: '1X2',
      sportybetOutcomeDesc: 'Home',
      sportybetOdds: 1.5,
      oddsDeltaPercent: 0,
      availabilityStatus: 'VERIFIED',
      notes: 'ok',
    })),
    maxSelectionsCap: 10,
    onlyCategory: 'MAXIMUM_ODDS',
  })[0];

  const lostWithPending = settleSlipFromPredictions(
    threeLegSlip,
    new Map<string, AnalyzedPrediction>([
      ['p1', makePrediction({ id: 'p1', status: 'LOST', actualScore: '0-2' })],
      ['p2', makePrediction({ id: 'p2', status: 'PENDING', actualScore: null })],
      ['p3', makePrediction({ id: 'p3', status: 'WON', actualScore: '2-0' })],
    ])
  );
  assert.equal(lostWithPending.settlementStatus, 'LOST');
  assert.equal(lostWithPending.pendingLegCount, 1);
  assert.equal(lostWithPending.settledLegCount, 2);

  const lostAfterAllSettled = settleSlipFromPredictions(
    {
      ...threeLegSlip,
      selections: lostWithPending.updatedSelections,
      settlementStatus: lostWithPending.settlementStatus,
    },
    new Map<string, AnalyzedPrediction>([
      ['p1', makePrediction({ id: 'p1', status: 'LOST', actualScore: '0-2' })],
      ['p2', makePrediction({ id: 'p2', status: 'WON', actualScore: '3-1' })],
      ['p3', makePrediction({ id: 'p3', status: 'WON', actualScore: '2-0' })],
    ])
  );
  assert.equal(lostAfterAllSettled.settlementStatus, 'LOST');
  assert.equal(lostAfterAllSettled.pendingLegCount, 0);
  assert.equal(lostAfterAllSettled.settledLegCount, 3);
  assert.equal(
    lostAfterAllSettled.updatedSelections.find((l) => l.predictionId === 'p2')?.legStatus,
    'WON'
  );
});

test('TWO_ODDS provides closest justified alternative when 1.80-2.20 is unreachable cleanly with VERY STRONG picks', () => {
  const mk = (id: string, odds: number): MatchedCandidate => ({
    prediction: makePrediction({
      id,
      dateKey: '2099-12-03',
      fixtureKey: `2099-12-03::football::${id}::away`,
      confidence: 'VERY STRONG',
      estimatedProbability: 0.87,
      decision: 'PUBLISHED',
      odds,
    }),
    sportybetEventId: `sr:${id}`,
    sportybetHomeTeam: id,
    sportybetAwayTeam: 'Away',
    sportybetStartTime: '18:00',
    sportybetMarketId: '1',
    sportybetSpecifier: '',
    sportybetOutcomeId: '1',
    sportybetMarketDesc: '1X2',
    sportybetOutcomeDesc: 'Home',
    sportybetOdds: odds,
    oddsDeltaPercent: 0,
    availabilityStatus: 'VERIFIED',
    notes: 'Verified',
  });

  const slips = buildAllFiveSlips({
    dateKey: '2099-12-03',
    matchedCandidates: [mk('a', 1.48)],
    maxSelectionsCap: 5,
    onlyCategory: 'TWO_ODDS',
  });
  assert.equal(slips[0].closestAlternative, true);
  assert.equal(slips[0].status, 'PARTIAL');
  assert.equal(slips[0].combinedOdds, 1.48);
});

test('buildAllFiveSlips never places two legs with the same sportybetEventId on the same slip', () => {
  const mkDup = (id: string, fixtureKey: string, odds: number): MatchedCandidate => ({
    prediction: makePrediction({
      id,
      dateKey: '2099-12-08',
      fixtureKey,
      fixture: 'Manchester Utd vs RB Leipzig',
      homeTeam: 'Manchester Utd',
      awayTeam: 'RB Leipzig',
      confidence: 'VERY STRONG',
      estimatedProbability: 0.85,
      decision: 'PUBLISHED',
      odds,
    }),
    sportybetEventId: 'sr:match:74166064',
    sportybetHomeTeam: 'Manchester United',
    sportybetAwayTeam: 'RB Leipzig',
    sportybetStartTime: '20:00',
    sportybetMarketId: '18',
    sportybetSpecifier: 'total=2.5',
    sportybetOutcomeId: '12',
    sportybetMarketDesc: 'Over/Under',
    sportybetOutcomeDesc: 'Over 2.5',
    sportybetOdds: odds,
    oddsDeltaPercent: 0,
    availabilityStatus: 'VERIFIED',
    notes: 'Verified',
  });

  const slips = buildAllFiveSlips({
    dateKey: '2099-12-08',
    matchedCandidates: [
      mkDup('p-utd', '2099-12-08::football::manchester utd::rb leipzig', 1.6),
      mkDup('p-united', '2099-12-08::football::manchester united::rb leipzig', 1.6),
    ],
    maxSelectionsCap: 10,
  });

  for (const s of slips) {
    const eventIds = s.selections.map((l) => l.sportybetEventId);
    assert.equal(
      new Set(eventIds).size,
      eventIds.length,
      `Slip ${s.category} duplicated sportybetEventId`
    );
  }
});
