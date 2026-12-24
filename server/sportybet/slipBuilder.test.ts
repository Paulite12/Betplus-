import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AnalyzedPrediction,
  SportyBetSelectionApproval,
  SportyBetSlip,
  SportyBetVerificationRecord,
} from '../../src/types/prediction';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import {
  buildAllFiveSlips,
  calculateAccumulatorProbability,
  evaluateLiveSportyBetSelection,
  isSportyBetEligible,
  mapPredictionToSportyBetMarket,
  matchSportyBetEvent,
  matchSportyBetEventDetailed,
  normalizeCodeOutcomeStatus,
  revalidateSlipAtLiveOdds,
  settleSlipFromPredictions,
  validateSportyBetSlipSelection,
  type MatchedCandidate,
  type SportyBetRawEvent,
} from './slipBuilder';
import { evaluateShareResponseForBookingCode } from './sportybetClient';
import {
  refreshActiveSlipsOdds,
  retrySlipBookingCodeGeneration,
  validateSportyBetApprovalItems,
  verifyAllSportyBetHistoryCodes,
  verifyExistingOrManualBookingCode,
} from './deskService';
import { before as __s44Before, after as __s44After } from 'node:test';
import { enableSyntheticTierAForTests, resetSyntheticTierAForTests } from '../testing/mockValidatedTierA';
__s44Before(() => enableSyntheticTierAForTests());
__s44After(() => resetSyntheticTierAForTests());


function makePrediction(overrides: Partial<AnalyzedPrediction> = {}): AnalyzedPrediction {
  return {
    id: overrides.id ?? 'p1',
    dateKey: overrides.dateKey ?? '2099-12-03',
    fixtureKey: overrides.fixtureKey ?? '2099-12-03::football::tottenham::fulham',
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
    modelVersion: overrides.modelVersion ?? ACTIVE_MODEL_VERSION,
    createdAt: '2099-12-03T07:00:00.000Z',
    methodology:
      overrides.methodology !== undefined
        ? overrides.methodology
        : 'Football Dixon-Coles Bivariate Poisson + Elo Rating & Home/Away Split Model',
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

  const matched = matchSportyBetEvent(makePrediction({ dateKey: '2026-12-03' }), events);
  assert.equal(matched?.eventId, 'sr:match:100');

  const reversed = matchSportyBetEvent(
    makePrediction({ dateKey: '2026-12-03', homeTeam: 'Fulham', awayTeam: 'Tottenham' }),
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
      dateKey: '2026-12-03',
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
    ]),
    { approvedPredictionIds: new Set(['p1', 'p2', 'p12']) }
  );
  assert.equal(revalFail.allValid, false);
  assert.equal(revalFail.changed, true);
  assert.ok(revalFail.issues.some((msg) => /failed live EV/i.test(msg)));
  // Failed and missing selections must NEVER be silently kept in updatedSelections
  assert.equal(revalFail.updatedSelections.length, 0);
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
    approvedPredictionIds: new Set(['p1', 'p2']),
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

  // Pending when one leg WON and one leg PENDING (strict WON | LOST | PENDING)
  const partial = settleSlipFromPredictions(
    slip,
    new Map<string, AnalyzedPrediction>([
      ['p1', makePrediction({ id: 'p1', status: 'WON', actualScore: '2-0' })],
      ['p2', makePrediction({ id: 'p2', status: 'PENDING', actualScore: null })],
    ])
  );
  assert.equal(partial.settlementStatus, 'PENDING');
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
    approvedPredictionIds: new Set(['p1', 'p2', 'p3']),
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
    approvedPredictionIds: new Set(['a']),
  });
  assert.equal(slips[0].closestAlternative, false);
  assert.equal(slips[0].status, 'READY');
  assert.equal(slips[0].combinedOdds, 1.48);
});

// ============================================================
// STAGE 1 REGRESSION & SECURITY TESTS (1-10)
// ============================================================

test('Stage 1 #1 & #2: booking code verification checks exact (eventId, marketId, specifier, outcomeId) identity and preserves verified slip on mismatch', async () => {
  const slipSelections = [
    {
      predictionId: 'p1',
      sport: 'Football',
      competition: 'England: Premier League',
      fixture: 'Tottenham vs Fulham',
      homeTeam: 'Tottenham',
      awayTeam: 'Fulham',
      startTime: '20:00',
      market: 'Over 2.5 Goals',
      ourSelection: 'Over 2.5 Goals',
      confidence: 'VERY STRONG' as const,
      estimatedProbability: 0.82,
      sourceOdds: 1.75,
      sportybetEventId: 'sr:match:100',
      sportybetMarketId: '18',
      sportybetSpecifier: 'total=2.5',
      sportybetOutcomeId: '12',
      sportybetMarketDesc: 'Over/Under',
      sportybetOutcomeDesc: 'Over 2.5',
      sportybetOdds: 1.75,
      oddsDeltaPercent: 0,
      reasonForSelection: 'Strong xG edge',
      riskNote: 'None',
      legStatus: 'PENDING' as const,
      actualScore: null,
    },
  ];

  // Exact identity match succeeds
  const exactMatch = evaluateShareResponseForBookingCode({
    shareCode: 'EXACT1',
    expectedSelections: slipSelections,
    data: {
      outcomes: [
        {
          eventId: 'sr:match:100',
          status: 0,
          markets: [
            {
              id: '18',
              specifier: 'total=2.5',
              status: 0,
              outcomes: [{ id: '12', odds: '1.78', isActive: 1 }],
            },
          ],
        },
      ],
    },
  });
  assert.equal(exactMatch.valid, true);
  assert.equal(exactMatch.combinedOdds, 1.78);

  // Same count (1 == 1) but different specifier (total=1.5 vs total=2.5) MUST reject!
  const wrongSpecifier = evaluateShareResponseForBookingCode({
    shareCode: 'BADSPEC',
    expectedSelections: slipSelections,
    data: {
      outcomes: [
        {
          eventId: 'sr:match:100',
          status: 0,
          markets: [
            {
              id: '18',
              specifier: 'total=1.5',
              status: 0,
              outcomes: [{ id: '12', odds: '1.30', isActive: 1 }],
            },
          ],
        },
      ],
    },
  });
  assert.equal(wrongSpecifier.valid, false);

  // Same count (1 == 1) but different eventId / outcomeId / extra leg MUST reject!
  const wrongOutcome = evaluateShareResponseForBookingCode({
    shareCode: 'BADOUT',
    expectedSelections: slipSelections,
    data: {
      outcomes: [
        {
          eventId: 'sr:match:100',
          status: 0,
          markets: [
            {
              id: '18',
              specifier: 'total=2.5',
              status: 0,
              outcomes: [{ id: '13', odds: '2.05', isActive: 1 }],
            },
          ],
        },
      ],
    },
  });
  assert.equal(wrongOutcome.valid, false);

  const wrongEventId = evaluateShareResponseForBookingCode({
    shareCode: 'BADEVT',
    expectedSelections: slipSelections,
    data: {
      outcomes: [
        {
          eventId: 'sr:match:200',
          status: 0,
          markets: [
            {
              id: '18',
              specifier: 'total=2.5',
              status: 0,
              outcomes: [{ id: '12', odds: '1.75', isActive: 1 }],
            },
          ],
        },
      ],
    },
  });
  assert.equal(wrongEventId.valid, false);

  const wrongMarketId = evaluateShareResponseForBookingCode({
    shareCode: 'BADMKT',
    expectedSelections: slipSelections,
    data: {
      outcomes: [
        {
          eventId: 'sr:match:100',
          status: 0,
          markets: [
            {
              id: '19',
              specifier: 'total=2.5',
              status: 0,
              outcomes: [{ id: '12', odds: '1.75', isActive: 1 }],
            },
          ],
        },
      ],
    },
  });
  assert.equal(wrongMarketId.valid, false);

  const extraLeg = evaluateShareResponseForBookingCode({
    shareCode: 'EXTRALEG',
    expectedSelections: slipSelections,
    data: {
      outcomes: [
        {
          eventId: 'sr:match:100',
          status: 0,
          markets: [
            {
              id: '18',
              specifier: 'total=2.5',
              status: 0,
              outcomes: [{ id: '12', odds: '1.75', isActive: 1 }],
            },
          ],
        },
        {
          eventId: 'sr:match:999',
          status: 0,
          markets: [
            {
              id: '1',
              specifier: '',
              status: 0,
              outcomes: [{ id: '1', odds: '1.50', isActive: 1 }],
            },
          ],
        },
      ],
    },
  });
  assert.equal(extraLeg.valid, false);

  // Mismatched manual code on an already-verified slip MUST reject and preserve verified slip data untouched
  let storedSlip: SportyBetSlip = {
    id: 'slip_verified_1',
    dateKey: '2099-12-03',
    displayDate: 'THURSDAY, DECEMBER 3, 2099',
    category: 'TWO_ODDS',
    categoryLabel: 'Top 2 Strong Picks',
    version: 1,
    isActive: true,
    status: 'READY',
    targetRangeLabel: 'Up to 2',
    combinedOdds: 1.75,
    estimatedProbability: 0.82,
    isCorrelated: false,
    correlationNotes: 'Independent',
    riskLevel: 'LOW',
    riskSummary: 'Approved',
    explanation: 'Verified',
    closestAlternative: false,
    selections: slipSelections,
    bookingCode: 'VERIF99',
    shareUrl: 'https://www.sportybet.com/ng/?shareCode=VERIF99',
    bookingCodeStatus: 'VERIFIED',
    bookingCodeVerifiedAt: '2099-12-03T07:30:00.000Z',
    bookingCodeError: null,
    settlementStatus: 'PENDING',
    settledAt: null,
    lastVerifiedAt: '2099-12-03T07:30:00.000Z',
    createdAt: '2099-12-03T07:30:00.000Z',
  };
  let updateCalled = false;

  const manualRes = await verifyExistingOrManualBookingCode(
    { code: 'WRONG1', slipId: storedSlip.id },
    {
      getSportyBetSlipById: async () => storedSlip,
      verifySportyBetBookingCode: async (code, expected) =>
        evaluateShareResponseForBookingCode({
          shareCode: code,
          expectedSelections: expected,
          data: {
            outcomes: [
              {
                eventId: 'sr:match:other',
                status: 0,
                markets: [
                  {
                    id: '1',
                    specifier: '',
                    status: 0,
                    outcomes: [{ id: '1', odds: '1.50', isActive: 1 }],
                  },
                ],
              },
            ],
          },
        }),
      updateSportyBetSlipFields: async (patch) => {
        updateCalled = true;
        storedSlip = { ...storedSlip, ...patch } as SportyBetSlip;
      },
      insertSportyBetRequestLog: async () => {},
    }
  );

  assert.equal(manualRes.ok, false);
  assert.equal(manualRes.valid, false);
  assert.equal(updateCalled, false, 'Verified slip must not be overwritten on mismatched manual check');
  assert.equal(manualRes.slip?.bookingCode, 'VERIF99');
  assert.equal(manualRes.slip?.bookingCodeStatus, 'VERIFIED');
  assert.equal(manualRes.slip?.combinedOdds, 1.75);
});

test('Stage 1 #3, #4 & #5: retry/refresh block unapproved/ineligible/missing checks and recalculate EV on odds changes', async () => {
  const pred1 = makePrediction({
    id: 'p1',
    dateKey: '2099-12-03',
    startTime: '20:00',
    estimatedProbability: 0.82,
    confidence: 'VERY STRONG',
    odds: 1.5,
  });
  const pred2 = makePrediction({
    id: 'p2',
    dateKey: '2099-12-03',
    fixtureKey: '2099-12-03::football::arsenal::chelsea',
    fixture: 'Arsenal vs Chelsea',
    homeTeam: 'Arsenal',
    awayTeam: 'Chelsea',
    startTime: '21:00',
    estimatedProbability: 0.8,
    confidence: 'VERY STRONG',
    odds: 1.55,
  });

  const makeLiveEvent = (eventId: string, home: string, away: string, oddsStr: string): SportyBetRawEvent => ({
    eventId,
    estimateStartTime: Date.UTC(2099, 11, 3, 19, 0, 0),
    status: 0,
    homeTeamName: home,
    awayTeamName: away,
    markets: [
      {
        id: '1',
        desc: '1X2',
        status: 0,
        outcomes: [
          { id: '1', desc: 'Home', odds: oddsStr, isActive: 1 },
          { id: '2', desc: 'Draw', odds: '3.50', isActive: 1 },
          { id: '3', desc: 'Away', odds: '5.50', isActive: 1 },
        ],
      },
    ],
  });

  const baseSlip: SportyBetSlip = {
    id: 'slip_retry_1',
    dateKey: '2099-12-03',
    displayDate: 'THURSDAY, DECEMBER 3, 2099',
    category: 'TWO_ODDS',
    categoryLabel: 'Top 2 Strong Picks',
    version: 1,
    isActive: true,
    status: 'READY',
    targetRangeLabel: 'Up to 2',
    combinedOdds: 2.33,
    estimatedProbability: 0.656,
    isCorrelated: false,
    correlationNotes: 'Independent',
    riskLevel: 'MODERATE',
    riskSummary: 'Approved',
    explanation: 'Valid',
    closestAlternative: false,
    selections: [
      {
        predictionId: 'p1',
        sport: 'Football',
        competition: 'England: Premier League',
        fixture: 'Tottenham vs Fulham',
        homeTeam: 'Tottenham',
        awayTeam: 'Fulham',
        startTime: '20:00',
        market: 'Match Winner',
        ourSelection: 'Tottenham Win (1)',
        confidence: 'VERY STRONG',
        estimatedProbability: 0.82,
        sourceOdds: 1.5,
        sportybetEventId: 'sb:1',
        sportybetMarketId: '1',
        sportybetSpecifier: '',
        sportybetOutcomeId: '1',
        sportybetMarketDesc: '1X2',
        sportybetOutcomeDesc: 'Home',
        sportybetOdds: 1.5,
        oddsDeltaPercent: 0,
        reasonForSelection: 'Model edge',
        riskNote: 'None',
        legStatus: 'PENDING',
        actualScore: null,
      },
      {
        predictionId: 'p2',
        sport: 'Football',
        competition: 'England: Premier League',
        fixture: 'Arsenal vs Chelsea',
        homeTeam: 'Arsenal',
        awayTeam: 'Chelsea',
        startTime: '21:00',
        market: 'Match Winner',
        ourSelection: 'Arsenal Win (1)',
        confidence: 'VERY STRONG',
        estimatedProbability: 0.8,
        sourceOdds: 1.55,
        sportybetEventId: 'sb:2',
        sportybetMarketId: '1',
        sportybetSpecifier: '',
        sportybetOutcomeId: '1',
        sportybetMarketDesc: '1X2',
        sportybetOutcomeDesc: 'Home',
        sportybetOdds: 1.55,
        oddsDeltaPercent: 0,
        reasonForSelection: 'Model edge',
        riskNote: 'None',
        legStatus: 'PENDING',
        actualScore: null,
      },
    ],
    bookingCode: null,
    shareUrl: null,
    bookingCodeStatus: 'PENDING',
    bookingCodeVerifiedAt: null,
    bookingCodeError: null,
    settlementStatus: 'PENDING',
    settledAt: null,
    lastVerifiedAt: '2099-12-03T07:30:00.000Z',
    createdAt: '2099-12-03T07:30:00.000Z',
  };

  // #3: Retry when p2 lost user approval MUST reject and NOT call generateAndVerifySportyBetBookingCode
  let slipForRetry = { ...baseSlip };
  let mintCalled = false;
  const approvalsMissingP2 = new Map<string, SportyBetSelectionApproval>([
    ['p1', { dateKey: '2099-12-03', predictionId: 'p1', approvalStatus: 'APPROVED', note: null, updatedAt: '' }],
    ['p2', { dateKey: '2099-12-03', predictionId: 'p2', approvalStatus: 'REJECTED', note: null, updatedAt: '' }],
  ]);

  const retryRes = await retrySlipBookingCodeGeneration(slipForRetry.id, {
    getSportyBetSlipById: async () => slipForRetry,
    getAnalyzedPredictionsByDate: async () => [pred1, pred2],
    getSportyBetApprovalsByDate: async () => approvalsMissingP2,
    fetchSportyBetEventDetail: async (id) =>
      id === 'sb:1'
        ? makeLiveEvent('sb:1', 'Tottenham', 'Fulham', '1.50')
        : makeLiveEvent('sb:2', 'Arsenal', 'Chelsea', '1.55'),
    generateAndVerifySportyBetBookingCode: async () => {
      mintCalled = true;
      return {
        ok: true,
        shareCode: 'BYPASS',
        shareUrl: 'https://www.sportybet.com/ng/?shareCode=BYPASS',
        status: 'VERIFIED',
        verifiedCombinedOdds: 2.33,
        updatedOddsByKey: new Map(),
        error: null,
      };
    },
    updateSportyBetSlipFields: async (patch) => {
      slipForRetry = { ...slipForRetry, ...patch } as SportyBetSlip;
    },
    insertSportyBetRequestLog: async () => {},
    now: () => new Date('2099-12-03T06:00:00Z'),
  });

  assert.equal(retryRes.ok, false);
  assert.equal(mintCalled, false, 'Retry must NOT generate booking code when a leg is unapproved/rejected');
  assert.ok(retryRes.slip?.selections.every((s) => s.predictionId !== 'p2'), 'Rejected selection must be removed');

  // #4 & #5: refreshActiveSlipsOdds must drop leg with missing live verification AND drop leg whose odds crashed below EV threshold
  let slipForRefresh = { ...baseSlip };
  const approvalsBoth = new Map<string, SportyBetSelectionApproval>([
    ['p1', { dateKey: '2099-12-03', predictionId: 'p1', approvalStatus: 'APPROVED', note: null, updatedAt: '' }],
    ['p2', { dateKey: '2099-12-03', predictionId: 'p2', approvalStatus: 'APPROVED', note: null, updatedAt: '' }],
  ]);

  const refreshRes = await refreshActiveSlipsOdds('2099-12-03', {
    getActiveSportyBetSlipsByDate: async () => [slipForRefresh],
    getAnalyzedPredictionsByDate: async () => [pred1, pred2],
    getSportyBetApprovalsByDate: async () => approvalsBoth,
    // sb:1 odds dropped to 1.09 (0.82 * 1.09 - 1 = -10.6% < -3.5% threshold -> fail EV!)
    // sb:2 returns null (missing live verification -> MUST reject, never silently retain!)
    fetchSportyBetEventDetail: async (id) =>
      id === 'sb:1' ? makeLiveEvent('sb:1', 'Tottenham', 'Fulham', '1.09') : null,
    updateSportyBetSlipFields: async (patch) => {
      slipForRefresh = { ...slipForRefresh, ...patch } as SportyBetSlip;
    },
    insertSportyBetRequestLog: async () => {},
    now: () => new Date('2099-12-03T06:00:00Z'),
  });

  assert.equal(refreshRes.issues.length, 2);
  assert.equal(slipForRefresh.selections.length, 0);
  assert.equal(slipForRefresh.status, 'UNAVAILABLE');
});

test('Stage 1 #6, #7, #8 & #9: validator rejects unknown/started kickoff, free-text competition spoofing, and forged confidence labels', () => {
  const now = new Date('2026-12-14T15:00:00+01:00'); // 15:00 WAT on 2026-12-14

  // #6: Unknown kickoff time cannot enter an approved slip
  const unknownKickoffPred = makePrediction({
    id: 'unk1',
    dateKey: '2026-12-14',
    startTime: '',
    estimatedProbability: 0.82,
    confidence: 'VERY STRONG',
  });
  assert.equal(
    validateSportyBetSlipSelection({
      prediction: unknownKickoffPred,
      liveOdds: 1.5,
      availabilityStatus: 'VERIFIED',
      approvalStatus: 'APPROVED',
      now,
    }).ok,
    false
  );
  assert.equal(
    validateSportyBetSlipSelection({
      prediction: { ...unknownKickoffPred, startTime: 'TBA' },
      liveOdds: 1.5,
      availabilityStatus: 'VERIFIED',
      approvalStatus: 'APPROVED',
      now,
    }).ok,
    false
  );

  // #7: Already-started fixtures (past time today or past date) are rejected
  const startedTodayPred = makePrediction({
    id: 'started1',
    dateKey: '2026-12-14',
    startTime: '14:30', // 30m before 15:00 WAT
    estimatedProbability: 0.82,
    confidence: 'VERY STRONG',
  });
  assert.equal(
    validateSportyBetSlipSelection({
      prediction: startedTodayPred,
      liveOdds: 1.5,
      availabilityStatus: 'VERIFIED',
      approvalStatus: 'APPROVED',
      now,
    }).ok,
    false
  );

  // Future kickoff passes
  const futurePred = makePrediction({
    id: 'fut1',
    dateKey: '2026-12-14',
    startTime: '17:00',
    estimatedProbability: 0.82,
    confidence: 'VERY STRONG',
  });
  assert.equal(
    validateSportyBetSlipSelection({
      prediction: futurePred,
      liveOdds: 1.5,
      availabilityStatus: 'VERIFIED',
      approvalStatus: 'APPROVED',
      now,
    }).ok,
    true
  );

  // #8: Unsupported competition cannot become eligible via misleading free text in externalSignalsUsed
  const spoofedAcb = makePrediction({
    id: 'spoof_acb',
    dateKey: '2026-12-14',
    startTime: '18:00',
    sport: 'Basketball',
    competition: 'Spain: ACB',
    estimatedProbability: 0.82,
    confidence: 'VERY STRONG',
    externalSignalsUsed: ['Matched alias USA: NBA standings context for testing'],
  });
  assert.equal(isSportyBetEligible(spoofedAcb, now), false);
  assert.equal(
    validateSportyBetSlipSelection({
      prediction: spoofedAcb,
      liveOdds: 1.5,
      availabilityStatus: 'VERIFIED',
      approvalStatus: 'APPROVED',
      now,
    }).ok,
    false
  );

  // #9: Forged confidence-tier label cannot bypass probability requirements
  const forgedVeryStrongOnLowProb = makePrediction({
    id: 'forged1',
    dateKey: '2026-12-14',
    startTime: '18:00',
    estimatedProbability: 0.48,
    confidence: 'VERY STRONG', // forged! 0.48 recalculates to HIGH RISK
  });
  const forgedLowRes = validateSportyBetSlipSelection({
    prediction: forgedVeryStrongOnLowProb,
    liveOdds: 2.5,
    availabilityStatus: 'VERIFIED',
    approvalStatus: 'APPROVED',
    now,
  });
  assert.equal(forgedLowRes.ok, false);
  assert.equal(forgedLowRes.tier, 'HIGH RISK');

  // Forged VERY STRONG on MODERATE probability (0.60) is capped to MODERATE -> fails negative-EV at 1.62 (-2.8%)
  const forgedVeryStrongOnModerate = makePrediction({
    id: 'forged2',
    dateKey: '2026-12-14',
    startTime: '18:00',
    estimatedProbability: 0.6,
    confidence: 'VERY STRONG',
  });
  const forgedModRes = evaluateLiveSportyBetSelection(forgedVeryStrongOnModerate, 1.62, { now });
  assert.equal(forgedModRes.tier, 'MODERATE');
  assert.equal(forgedModRes.ok, false);
});

test('Stage 1 Approval Validation: POST /api/sportybet/approvals validator rejects missing/invalid verification, unknown kickoff, stale model, and spoofed competition', () => {
  const now = new Date('2026-12-14T15:00:00+01:00');
  const validPred = makePrediction({
    id: 'ok1',
    dateKey: '2026-12-14',
    startTime: '19:00',
    estimatedProbability: 0.82,
    confidence: 'VERY STRONG',
  });
  const staleModelPred = makePrediction({
    id: 'stale_model',
    dateKey: '2026-12-14',
    startTime: '19:00',
    estimatedProbability: 0.82,
    confidence: 'VERY STRONG',
    modelVersion: 'v1.0.0-old',
  });

  const makeVerif = (predId: string, overrides: Partial<SportyBetVerificationRecord> = {}): SportyBetVerificationRecord => ({
    id: `v_${predId}`,
    dateKey: '2026-12-14',
    predictionId: predId,
    fixture: 'Tottenham vs Fulham',
    sport: 'Football',
    competition: 'England: Premier League',
    startTime: '19:00',
    market: 'Match Winner',
    selection: 'Tottenham Win (1)',
    sourceOdds: 1.5,
    sportybetEventId: 'sb:1',
    sportybetHomeTeam: 'Tottenham',
    sportybetAwayTeam: 'Fulham',
    sportybetStartTime: '19:00',
    sportybetMarketId: '1',
    sportybetMarketDesc: '1X2',
    sportybetSpecifier: null,
    sportybetOutcomeId: '1',
    sportybetOutcomeDesc: 'Home',
    sportybetOdds: 1.5,
    oddsDeltaPercent: 0,
    availabilityStatus: 'VERIFIED',
    notes: 'Verified',
    verifiedAt: '2026-12-14T10:00:00.000Z',
    ...overrides,
  });

  const predMap = new Map([
    ['ok1', validPred],
    ['stale_model', staleModelPred],
  ]);

  // Missing verification record MUST reject approval
  const missingVerif = validateSportyBetApprovalItems({
    dateKey: '2026-12-14',
    rawItems: [{ predictionId: 'ok1', approvalStatus: 'APPROVED' }],
    predMap,
    verifMap: new Map(),
    now,
  });
  assert.equal(missingVerif.ok, false);

  // SUSPENDED verification MUST reject approval
  const suspendedVerif = validateSportyBetApprovalItems({
    dateKey: '2026-12-14',
    rawItems: [{ predictionId: 'ok1', approvalStatus: 'APPROVED' }],
    predMap,
    verifMap: new Map([['ok1', makeVerif('ok1', { availabilityStatus: 'SUSPENDED', sportybetOdds: null })]]),
    now,
  });
  assert.equal(suspendedVerif.ok, false);

  // Stale modelVersion MUST reject approval
  const staleRes = validateSportyBetApprovalItems({
    dateKey: '2026-12-14',
    rawItems: [{ predictionId: 'stale_model', approvalStatus: 'APPROVED' }],
    predMap,
    verifMap: new Map([['stale_model', makeVerif('stale_model')]]),
    now,
  });
  assert.equal(staleRes.ok, false);

  // Fully valid pending prediction with live verification passes
  const validRes = validateSportyBetApprovalItems({
    dateKey: '2026-12-14',
    rawItems: [{ predictionId: 'ok1', approvalStatus: 'APPROVED' }],
    predMap,
    verifMap: new Map([['ok1', makeVerif('ok1')]]),
    now,
  });
  assert.equal(validRes.ok, true);
});

test('SportyBet Codes History strictly marks WON, LOST, or PENDING (never VOID/PARTIALLY SETTLED/RESULT UNCONFIRMED)', () => {
  assert.equal(normalizeCodeOutcomeStatus('WON'), 'WON');
  assert.equal(normalizeCodeOutcomeStatus('LOST'), 'LOST');
  assert.equal(normalizeCodeOutcomeStatus('PARTIALLY SETTLED'), 'PENDING');
  assert.equal(normalizeCodeOutcomeStatus('VOID'), 'PENDING');
  assert.equal(normalizeCodeOutcomeStatus('POSTPONED'), 'PENDING');
  assert.equal(normalizeCodeOutcomeStatus('ABANDONED'), 'PENDING');
  assert.equal(normalizeCodeOutcomeStatus('RESULT UNCONFIRMED'), 'PENDING');
  assert.equal(normalizeCodeOutcomeStatus(null), 'PENDING');

  const slips = buildAllFiveSlips({
    dateKey: '2099-12-03',
    matchedCandidates: ['p1', 'p2'].map((id, idx) => ({
      prediction: makePrediction({
        id,
        dateKey: '2099-12-03',
        fixtureKey: `f_strict_${idx}`,
        confidence: 'VERY STRONG',
        estimatedProbability: 0.86,
      }),
      sportybetEventId: `e_strict_${idx}`,
      sportybetHomeTeam: `H${idx}`,
      sportybetAwayTeam: `A${idx}`,
      sportybetStartTime: '18:00',
      sportybetMarketId: '1',
      sportybetSpecifier: '',
      sportybetOutcomeId: '1',
      sportybetMarketDesc: '1X2',
      sportybetOutcomeDesc: 'Home',
      sportybetOdds: 1.42,
      oddsDeltaPercent: 0,
      availabilityStatus: 'VERIFIED',
      notes: 'ok',
    })),
    maxSelectionsCap: 10,
    onlyCategory: 'TWO_ODDS',
    approvedPredictionIds: new Set(['p1', 'p2']),
  });
  const slip = slips[0];

  // All VOID -> PENDING
  const allVoid = settleSlipFromPredictions(
    slip,
    new Map<string, AnalyzedPrediction>([
      ['p1', makePrediction({ id: 'p1', status: 'VOID' })],
      ['p2', makePrediction({ id: 'p2', status: 'POSTPONED' })],
    ])
  );
  assert.equal(allVoid.settlementStatus, 'PENDING');

  // One WON + one RESULT UNCONFIRMED -> PENDING
  const unconfirmed = settleSlipFromPredictions(
    slip,
    new Map<string, AnalyzedPrediction>([
      ['p1', makePrediction({ id: 'p1', status: 'WON', actualScore: '2-0' })],
      ['p2', makePrediction({ id: 'p2', status: 'RESULT UNCONFIRMED' })],
    ])
  );
  assert.equal(unconfirmed.settlementStatus, 'PENDING');
});

test('verifyAllSportyBetHistoryCodes verifies pre-kickoff share codes, flags mismatches safely, and preserves post-kickoff/settled codes', async () => {
  const makeSelection = (predId: string, eventId: string, startTime: string, legStatus: 'PENDING' | 'WON' = 'PENDING') => ({
    predictionId: predId,
    sport: 'Football',
    competition: 'England: Premier League',
    fixture: 'Team A vs Team B',
    homeTeam: 'Team A',
    awayTeam: 'Team B',
    startTime,
    market: 'Match Winner',
    ourSelection: 'Team A Win (1)',
    confidence: 'VERY STRONG' as const,
    estimatedProbability: 0.84,
    sourceOdds: 1.5,
    sportybetEventId: eventId,
    sportybetMarketId: '1',
    sportybetSpecifier: '',
    sportybetOutcomeId: '1',
    sportybetMarketDesc: '1X2',
    sportybetOutcomeDesc: 'Home',
    sportybetOdds: 1.5,
    oddsDeltaPercent: 0,
    reasonForSelection: 'Edge',
    riskNote: 'None',
    legStatus,
    actualScore: legStatus === 'WON' ? '2-0' : null,
  });

  const makeSlip = (overrides: Partial<SportyBetSlip>): SportyBetSlip => ({
    id: 'slip_h1',
    dateKey: '2026-12-16',
    displayDate: 'WEDNESDAY, DECEMBER 16, 2026',
    category: 'TWO_ODDS',
    categoryLabel: 'Top 2 Strong Picks',
    version: 1,
    isActive: true,
    status: 'READY',
    targetRangeLabel: 'Up to 2',
    combinedOdds: 1.5,
    estimatedProbability: 0.84,
    isCorrelated: false,
    correlationNotes: 'Independent',
    riskLevel: 'LOW',
    riskSummary: 'Approved',
    explanation: 'Verified',
    closestAlternative: false,
    selections: [makeSelection('p1', 'sr:e1', '20:00')],
    bookingCode: 'CODEOK1',
    shareUrl: 'https://www.sportybet.com/ng/?shareCode=CODEOK1',
    bookingCodeStatus: 'VERIFIED',
    bookingCodeVerifiedAt: '2026-12-16T07:00:00.000Z',
    bookingCodeError: null,
    settlementStatus: 'PENDING',
    settledAt: null,
    lastVerifiedAt: '2026-12-16T07:00:00.000Z',
    createdAt: '2026-12-16T07:00:00.000Z',
    ...overrides,
  });

  const slipsStore = new Map<string, SportyBetSlip>([
    // 1) Pre-kickoff valid share match
    ['s_ok', makeSlip({ id: 's_ok', bookingCode: 'CODEOK1', selections: [makeSelection('p1', 'sr:e1', '20:00')] })],
    // 2) Pre-kickoff mismatch on already-VERIFIED slip -> preserve VERIFIED + bookingCode, record error
    ['s_mismatch', makeSlip({ id: 's_mismatch', bookingCode: 'CODEMIS1', selections: [makeSelection('p2', 'sr:e2', '21:00')] })],
    // 3) Post-kickoff / already started -> must NOT call share verify (SportyBet drops expired codes), preserve verified
    ['s_started', makeSlip({ id: 's_started', bookingCode: 'CODEOLD1', selections: [makeSelection('p3', 'sr:e3', '10:00')] })],
    // 4) Already settled WON -> must NOT call share verify, preserve status
    ['s_won', makeSlip({ id: 's_won', isActive: false, settlementStatus: 'WON', bookingCode: 'CODEWON1', selections: [makeSelection('p4', 'sr:e4', '20:00', 'WON')] })],
  ]);

  const shareCheckedCodes: string[] = [];
  let resultsCheckTriggered = false;
  let syncCalled = false;

  const res = await verifyAllSportyBetHistoryCodes(
    { triggerResultsCheck: true },
    {
      now: () => new Date('2026-12-16T14:00:00+01:00'),
      runResultsVerification: async () => {
        resultsCheckTriggered = true;
        return { checked: 0, settled: 0, unconfirmed: 0, stillPending: 0 };
      },
      syncActiveTicketsSettlement: async () => {
        syncCalled = true;
        return 1;
      },
      getSportyBetHistorySlipsForVerification: async () => Array.from(slipsStore.values()),
      verifySportyBetBookingCode: async (code) => {
        shareCheckedCodes.push(code);
        if (code === 'CODEOK1') {
          return {
            valid: true,
            shareCode: 'CODEOK1',
            shareUrl: 'https://www.sportybet.com/ng/?shareCode=CODEOK1',
            combinedOdds: 1.55,
            outcomeCount: 1,
            unavailableCount: 0,
            message: 'Verified exact match',
            updatedOddsByKey: new Map<string, number>(),
          };
        }
        return {
          valid: false,
          shareCode: code,
          shareUrl: `https://www.sportybet.com/ng/?shareCode=${code}`,
          combinedOdds: null,
          outcomeCount: 1,
          unavailableCount: 1,
          message: 'Selection mismatch on SportyBet share endpoint',
          updatedOddsByKey: new Map<string, number>(),
        };
      },
      updateStage4TicketBookingFields: async (patch) => {
        const cur = slipsStore.get(patch.id)!;
        const { lastRefreshedAt, ...rest } = patch;
        slipsStore.set(patch.id, {
          ...cur,
          ...rest,
          ...(lastRefreshedAt !== undefined && lastRefreshedAt !== null
            ? { lastVerifiedAt: lastRefreshedAt }
            : {}),
        } as SportyBetSlip);
      },
      insertSportyBetRequestLog: async () => {},
      getSportyBetAllTimeHistory: async () => ({
        slips: Array.from(slipsStore.values()),
        totals: {
          totalTickets: 4,
          won: 1,
          lost: 0,
          voided: 0,
          partiallySettled: 0,
          pending: 3,
          unconfirmed: 0,
        },
      }),
    }
  );

  assert.equal(resultsCheckTriggered, true);
  assert.equal(syncCalled, true);
  assert.equal(res.checkedCodes, 4);
  assert.equal(res.preKickoffVerifiedCount, 1);
  assert.equal(res.preKickoffMismatchCount, 1);
  assert.equal(res.postKickoffOrSettledCount, 2);
  assert.deepEqual(shareCheckedCodes.sort(), ['CODEMIS1', 'CODEOK1']);

  assert.equal(slipsStore.get('s_ok')?.combinedOdds, 1.55);
  assert.equal(slipsStore.get('s_ok')?.bookingCodeError, null);
  // Pre-kickoff mismatch must preserve previously verified snapshot while surfacing warning
  assert.equal(slipsStore.get('s_mismatch')?.bookingCodeStatus, 'VERIFIED');
  assert.equal(slipsStore.get('s_mismatch')?.bookingCode, 'CODEMIS1');
  assert.ok(slipsStore.get('s_mismatch')?.bookingCodeError?.includes('Selection mismatch'));
  // Post-kickoff / settled preserved cleanly
  assert.equal(slipsStore.get('s_started')?.bookingCodeStatus, 'VERIFIED');
  assert.equal(slipsStore.get('s_won')?.settlementStatus, 'WON');
});

test('matchSportyBetEventDetailed rescues unique league+kickoff-verified city/year aliases and rejects ambiguous/qualifier mismatches', () => {
  const startMs = Date.UTC(2026, 11, 24, 14, 0, 0); // 15:00 WAT
  const events: SportyBetRawEvent[] = [
    {
      eventId: 'sr:match:tur1',
      estimateStartTime: startMs,
      status: 0,
      homeTeamName: 'Goztepe Izmir',
      awayTeamName: 'Corum FK',
      sport: {
        id: 'sr:sport:1',
        name: 'Football',
        category: { name: 'Turkey', tournament: { name: 'Turkish Cup' } },
      },
      markets: [],
    },
    {
      eventId: 'sr:match:aba1',
      estimateStartTime: Date.UTC(2026, 11, 24, 17, 0, 0), // 18:00 WAT
      status: 0,
      homeTeamName: 'KK Basket Zivinice',
      awayTeamName: 'Kk Primorje Hn 1945',
      sport: {
        id: 'sr:sport:2',
        name: 'Basketball',
        category: { name: 'Europe', tournament: { name: 'ABA League 2' } },
      },
      markets: [],
    },
    {
      eventId: 'sr:match:khl1',
      estimateStartTime: Date.UTC(2026, 11, 24, 15, 0, 0), // 16:00 WAT
      status: 0,
      homeTeamName: 'HC Lada Togliatti',
      awayTeamName: 'Avtomobilist Yekaterinburg',
      sport: {
        id: 'sr:sport:4',
        name: 'Ice Hockey',
        category: { name: 'Russia', tournament: { name: 'KHL' } },
      },
      markets: [],
    },
  ];

  // Single-side city suffix rescue (Goztepe -> Goztepe Izmir, Corum == Corum FK)
  const goztepe = matchSportyBetEventDetailed(
    makePrediction({
      dateKey: '2026-12-24',
      startTime: '15:00',
      sport: 'Football',
      competition: 'Turkey: Turkish Cup - Qualification',
      homeTeam: 'Goztepe',
      awayTeam: 'Corum',
    }),
    events
  );
  assert.equal(goztepe.event?.eventId, 'sr:match:tur1');
  assert.ok(goztepe.confidence >= 70);

  // Founding-year + extra token rescue in Basketball
  const aba = matchSportyBetEventDetailed(
    makePrediction({
      dateKey: '2026-12-24',
      startTime: '18:00',
      sport: 'Basketball',
      competition: 'Europe: ABA League 2',
      homeTeam: 'Basket Zivinice',
      awayTeam: 'Primorje',
    }),
    events
  );
  assert.equal(aba.event?.eventId, 'sr:match:aba1');

  // Ice Hockey hc prefix + single-side extra tokens on both sides
  const khl = matchSportyBetEventDetailed(
    makePrediction({
      dateKey: '2026-12-24',
      startTime: '16:00',
      sport: 'Ice Hockey',
      competition: 'Russia: KHL',
      homeTeam: 'Lada',
      awayTeam: 'Yekaterinburg',
    }),
    events
  );
  assert.equal(khl.event?.eventId, 'sr:match:khl1');

  // Safety guard: qualifier mismatch (Women vs senior) MUST still return null
  const womenMismatch = matchSportyBetEventDetailed(
    makePrediction({
      dateKey: '2026-12-24',
      startTime: '15:00',
      sport: 'Football',
      competition: 'Turkey: Turkish Cup - Qualification',
      homeTeam: 'Goztepe W',
      awayTeam: 'Corum W',
    }),
    events
  );
  assert.equal(womenMismatch.event, null);

  // Safety guard: wrong league must NOT trigger subset rescue
  const wrongLeague = matchSportyBetEventDetailed(
    makePrediction({
      dateKey: '2026-12-24',
      startTime: '15:00',
      sport: 'Football',
      competition: 'Mars: Galaxy League',
      homeTeam: 'Goztepe',
      awayTeam: 'Corum',
    }),
    events
  );
  assert.equal(wrongLeague.event, null);
});


