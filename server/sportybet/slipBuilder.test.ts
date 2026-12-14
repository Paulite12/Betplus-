import test from 'node:test';
import assert from 'node:assert/strict';
import type { AnalyzedPrediction } from '../../src/types/prediction';
import {
  buildAllFiveSlips,
  calculateAccumulatorProbability,
  evaluateLiveSportyBetSelection,
  isSportyBetEligible,
  mapPredictionToSportyBetMarket,
  matchSportyBetEvent,
  matchSportyBetEventDetailed,
  revalidateSlipAtLiveOdds,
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

  const handicapRes = mapPredictionToSportyBetMarket(
    makePrediction({
      market: 'Handicap',
      ourSelection: 'Arsenal -1.5',
    }),
    ev
  );
  assert.equal(handicapRes.status, 'MARKET_UNAVAILABLE');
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

test('buildAllFiveSlips prioritizes VERY STRONG and STRONG, allows justified positive-EV MODERATE, and enforces user approvals', () => {
  const mkCandidate = (
    idx: number,
    sport: string,
    odds: number,
    prob: number,
    conf: AnalyzedPrediction['confidence'] = 'VERY STRONG',
    decision: AnalyzedPrediction['decision'] = 'PUBLISHED',
    avail: MatchedCandidate['availabilityStatus'] = 'VERIFIED',
    dateKeyOverride: string = '2099-12-03',
    competitionOverride?: string,
    marketOverride?: string
  ): MatchedCandidate => ({
    prediction: makePrediction({
      id: `p${idx}`,
      dateKey: dateKeyOverride,
      fixtureKey: `${dateKeyOverride}::${sport.toLowerCase()}::h${idx}::a${idx}`,
      sport,
      competition:
        competitionOverride ??
        (sport === 'Basketball'
          ? 'USA: NBA'
          : sport === 'Ice Hockey'
            ? 'USA: NHL'
            : `Premier League ${idx}`),
      fixture: `Home${idx} vs Away${idx}`,
      homeTeam: `Home${idx}`,
      awayTeam: `Away${idx}`,
      market: marketOverride ?? 'Match Winner',
      ourSelection: `Home${idx} Win (1)`,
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
    mkCandidate(1, 'Football', 1.42, 0.81, 'VERY STRONG', 'PUBLISHED'),
    mkCandidate(2, 'Basketball', 1.41, 0.79, 'VERY STRONG', 'PUBLISHED', 'VERIFIED', '2099-12-03', 'USA: NBA'),
    mkCandidate(3, 'Ice Hockey', 1.55, 0.72, 'STRONG', 'PUBLISHED', 'VERIFIED', '2099-12-03', 'USA: NHL'),
    mkCandidate(4, 'Football', 1.65, 0.68, 'STRONG', 'PUBLISHED', 'VERIFIED', '2099-12-03', 'Spain: La Liga'),
    // Justified MODERATE (p=0.60, odds=1.70 -> EV=+2%) IS eligible as fallback
    mkCandidate(5, 'Basketball', 1.7, 0.6, 'MODERATE', 'PUBLISHED', 'VERIFIED', '2099-12-03', 'USA: NBA'),
    // Unjustified MODERATE (p=0.58, odds=1.25 -> EV=-27.5%) MUST be excluded by live-odds EV guard
    mkCandidate(6, 'Football', 1.25, 0.58, 'MODERATE', 'PUBLISHED'),
    // HIGH RISK, SOURCE ONLY, & REJECTED MUST NEVER enter any SportyBet Desk section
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
    mkCandidate(12, 'Football', 1.44, 0.85, 'VERY STRONG', 'PUBLISHED', 'ODDS_CHANGED'),
    mkCandidate(13, 'Football', 1.6, 0.5, 'SOURCE ONLY', 'SOURCE_ONLY'),
    // Defense-in-depth bypass attempts: TESTED sports / non-NBA / non-NHL / unsupported markets forged as PUBLISHED
    mkCandidate(14, 'Tennis', 1.55, 0.81, 'VERY STRONG', 'PUBLISHED', 'VERIFIED', '2099-12-03', 'ATP Tour'),
    mkCandidate(15, 'Handball', 1.55, 0.81, 'VERY STRONG', 'PUBLISHED', 'VERIFIED', '2099-12-03', 'EHF Champions League'),
    mkCandidate(16, 'Basketball', 1.55, 0.81, 'VERY STRONG', 'PUBLISHED', 'VERIFIED', '2099-12-03', 'Spain: ACB'),
    mkCandidate(17, 'Football', 2.1, 0.81, 'VERY STRONG', 'PUBLISHED', 'VERIFIED', '2099-12-03', 'Premier League', 'Correct Score'),
  ];

  assert.equal(isSportyBetEligible(pool[4].prediction), true);
  assert.equal(isSportyBetEligible(pool[12].prediction), false);
  assert.equal(isSportyBetEligible(pool[13].prediction), false, 'TESTED Tennis cannot bypass Desk eligibility');
  assert.equal(isSportyBetEligible(pool[14].prediction), false, 'TESTED Handball cannot bypass Desk eligibility');
  assert.equal(isSportyBetEligible(pool[15].prediction), false, 'Non-NBA Basketball cannot bypass Desk eligibility');
  assert.equal(isSportyBetEligible(pool[16].prediction), false, 'Unsupported Football Correct Score cannot bypass Desk eligibility');
  assert.equal(evaluateLiveSportyBetSelection(pool[4].prediction, 1.7).ok, true);
  assert.equal(evaluateLiveSportyBetSelection(pool[5].prediction, 1.25).ok, false);

  // Without user approvals when approval gating is enforced, slips remain awaiting approval
  const unapprovedSlips = buildAllFiveSlips({
    dateKey: '2099-12-03',
    matchedCandidates: pool,
    maxSelectionsCap: 6,
    approvedPredictionIds: new Set<string>(),
  });
  for (const s of unapprovedSlips) {
    assert.equal(s.status, 'INSUFFICIENT_PICKS');
    assert.equal(s.selections.length, 0);
    assert.match(s.explanation, /explicit user approval/i);
  }

  // With approvals for eligible picks (plus attempts to approve excluded/TESTED picks), only live-value eligible validated picks enter
  const slips = buildAllFiveSlips({
    dateKey: '2099-12-03',
    matchedCandidates: pool,
    maxSelectionsCap: 6,
    approvedPredictionIds: new Set(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p12', 'p13', 'p14', 'p15', 'p16', 'p17']),
  });

  assert.equal(slips.length, 5);
  const twoOdds = slips.find((s) => s.category === 'TWO_ODDS')!;
  assert.equal(twoOdds.selections.length, 2);
  // VERY STRONG legs (p1, p2, p12) must outrank STRONG and MODERATE
  assert.ok(twoOdds.selections.every((l) => ['p1', 'p2', 'p12'].includes(l.predictionId)));
  assert.ok(twoOdds.explanation.includes('information only'));

  const threeSeven = slips.find((s) => s.category === 'THREE_TO_SEVEN_ODDS')!;
  assert.equal(threeSeven.selections.length, 6);
  // Ranked by tier: VERY STRONG first, then STRONG, then justified MODERATE (p5) last
  assert.equal(threeSeven.selections[threeSeven.selections.length - 1].predictionId, 'p5');

  const maxOdds = slips.find((s) => s.category === 'MAXIMUM_ODDS')!;
  assert.equal(maxOdds.selections.length, 6);
  assert.equal(maxOdds.riskLevel, 'HIGH');

  // Strict guard: Negative-EV MODERATE (p6), HIGH RISK (p7), REJECTED (p8), UNAVAILABLE (p9), SETTLED (p10), STARTED (p11), SOURCE_ONLY (p13), & forged TESTED/unmodelled rows (p14..p17) NEVER enter
  for (const s of slips) {
    assert.ok(
      s.selections.every(
        (l) => !['p6', 'p7', 'p8', 'p9', 'p10', 'p11', 'p13', 'p14', 'p15', 'p16', 'p17'].includes(l.predictionId)
      ),
      `Slip ${s.category} leaked excluded tier/EV/status/started/unvalidated leg`
    );
  }

  // Revalidating slip at dropped live odds catches live EV failure without treating source odds as live odds
  const revalFail = revalidateSlipAtLiveOdds(
    twoOdds,
    new Map([
      [
        'p1',
        {
          prediction: pool[0].prediction,
          mapped: {
            status: 'ODDS_CHANGED',
            marketId: '1',
            specifier: '',
            outcomeId: '1',
            marketDesc: '1X2',
            outcomeDesc: 'Home',
            odds: 1.08, // EV drops well below -3.5%
            notes: 'Odds crashed',
          },
        },
      ],
    ])
  );
  assert.equal(revalFail.allValid, false);
  assert.equal(revalFail.changed, true);
  assert.ok(revalFail.issues.some((msg) => /failed live EV/i.test(msg)));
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

test('TWO_ODDS returns the best single qualified pick without forcing a second leg to reach target odds', () => {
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
  assert.equal(slips[0].closestAlternative, false);
  assert.equal(slips[0].status, 'READY');
  assert.equal(slips[0].combinedOdds, 1.48);
});
