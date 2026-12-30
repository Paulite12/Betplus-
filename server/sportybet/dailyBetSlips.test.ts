import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  AnalyzedPrediction,
  SportyBetVerificationRecord,
} from '../../src/types/prediction';
import {
  buildDailyFiveSlips,
  MAX_DAILY_SLIP_EVENT_EXPOSURE,
} from './dailyBetSlips';

function makePred(idx: number, odds: number, overrides: Partial<AnalyzedPrediction> = {}): AnalyzedPrediction {
  const id = `pred_${idx}`;
  return {
    id,
    dateKey: '2026-12-23',
    sport: 'Football',
    competition: 'England: Premier League',
    homeTeam: `Home${idx}`,
    awayTeam: `Away${idx}`,
    fixture: `Home${idx} vs Away${idx}`,
    startTime: '20:00',
    market: 'Match Winner',
    ourSelection: `Home${idx} Win (1)`,
    odds,
    estimatedProbability: Math.min(0.9, Math.max(0.25, 0.92 / odds)),
    impliedProbability: 1 / odds,
    expectedValue: -0.05,
    confidence: 'MODERATE',
    decision: 'SOURCE_ONLY',
    status: 'PENDING',
    sourceIds: ['src1'],
    sourceNames: ['Source 1'],
    reasoning: 'test',
    riskLevel: 'LOW',
    mainRiskWarning: '',
    modelName: 'test',
    analyzedAt: '2026-12-23T08:00:00.000Z',
    revision: 1,
    ...overrides,
  } as AnalyzedPrediction;
}

function makeVerif(idx: number, odds: number, pRaw: number, margin = 0.06): SportyBetVerificationRecord {
  return {
    id: `ver_${idx}`,
    dateKey: '2026-12-23',
    predictionId: `pred_${idx}`,
    fixture: `Home${idx} vs Away${idx}`,
    sport: 'Football',
    competition: 'England: Premier League',
    startTime: '20:00',
    market: 'Match Winner',
    selection: `Home${idx} Win (1)`,
    sourceOdds: odds,
    sportybetEventId: `sr:match:${1000 + idx}`,
    sportybetHomeTeam: `Home${idx}`,
    sportybetAwayTeam: `Away${idx}`,
    sportybetStartTime: '20:00',
    sportybetMarketId: '1',
    sportybetMarketDesc: '1X2',
    sportybetSpecifier: '',
    sportybetOutcomeId: '1',
    sportybetOutcomeDesc: 'Home',
    sportybetOdds: odds,
    oddsDeltaPercent: 0,
    matchConfidence: 1,
    matchDetails: 'exact',
    availabilityStatus: 'VERIFIED',
    marketProbability: pRaw,
    marketUncertainty: 0.04,
    marketPCons: Math.max(0.05, pRaw - 0.04),
    marketMargin: margin,
    expectedReturnPer100: Number((pRaw * odds * 100).toFixed(2)),
    pushProbability: 0,
    deVigMethod: 'STANDARD_BOOK',
    notes: 'ok',
    verifiedAt: '2026-12-23T08:00:00.000Z',
  };
}

test('buildDailyFiveSlips generates all 5 daily categories and enforces <= 2 slips per match', () => {
  const now = new Date('2026-12-23T09:00:00.000Z'); // 10:00 WAT
  const oddsList = [
    1.22, 1.25, 1.32, 1.38, 1.42, 1.46, 1.5, 1.55, 1.6, 1.65, 1.72, 1.8, 1.9, 2.0,
    1.28, 1.35, 1.48, 1.52,
  ];
  const predictions = oddsList.map((o, i) => makePred(i + 1, o));
  const verifications = oddsList.map((o, i) =>
    makeVerif(i + 1, o, Math.min(0.88, 0.94 / o), 0.06)
  );

  const res = buildDailyFiveSlips({
    dateKey: '2026-12-23',
    verifications,
    predictions,
    maxSelectionsCap: 12,
    maxEventExposure: MAX_DAILY_SLIP_EVENT_EXPOSURE,
    now,
  });

  assert.equal(res.tickets.length, 7);
  assert.deepEqual(
    res.tickets.map((t) => String(t.targetTier)),
    [
      'DAILY_BEST_SELECTION',
      'DAILY_TWO_ODDS',
      'DAILY_THREE_TO_FIVE_ODDS',
      'DAILY_TEN_ODDS',
      'DAILY_MAXIMUM_ODDS',
      'DAILY_HUNDRED_ODDS',
      'DAILY_JACKPOT',
    ]
  );

  // Cashout slips and 100 Odds should build cleanly on a healthy 18-match slate,
  // while ₦100 Jackpot stands down (UNAVAILABLE) because 18 matches @ 1.22–2.00 cannot hit 10,000x.
  for (const t of res.tickets) {
    if (String(t.targetTier) === 'DAILY_JACKPOT') {
      assert.equal(t.status, 'UNAVAILABLE');
      assert.equal(t.legs.length, 0);
      assert.match(t.shortfallReason ?? '', /Standby/i);
      continue;
    }
    assert.ok(t.legs.length >= 1, `${t.targetTier} should have >= 1 leg`);
    // No duplicate event inside a single slip
    const events = t.legs.map((l) => l.sportybetEventId);
    assert.equal(new Set(events).size, events.length, `${t.targetTier} has duplicate event`);
  }

  // HARD ANTI-CONCENTRATION RULE: no single game in more than 2 cashout slips
  assert.ok(res.maxExposureObserved <= 2, `Expected max exposure <= 2, got ${res.maxExposureObserved}`);
  for (const e of res.eventExposure) {
    assert.ok(e.count <= 2, `${e.fixture} appeared in ${e.count} slips`);
  }
});

test('buildDailyFiveSlips stops reusing a match after 2 cashout slips even on a tiny 2-game slate', () => {
  const now = new Date('2026-12-23T09:00:00.000Z');
  const predictions = [makePred(1, 1.45), makePred(2, 1.55)];
  const verifications = [
    makeVerif(1, 1.45, 0.65, 0.06),
    makeVerif(2, 1.55, 0.6, 0.06),
    // Dust odds and rejected picks must be ignored
    makeVerif(3, 1.01, 0.92, 0.07),
  ];
  predictions.push(makePred(3, 1.01));

  const res = buildDailyFiveSlips({
    dateKey: '2026-12-23',
    verifications,
    predictions,
    maxEventExposure: 2,
    now,
  });

  assert.ok(res.maxExposureObserved <= 2, `Tiny slate violated cap: ${res.maxExposureObserved}`);
  for (const t of res.tickets) {
    assert.ok(t.legs.every((l) => l.odds >= 1.05));
  }
  const hundred = res.tickets.find((t) => String(t.targetTier) === 'DAILY_HUNDRED_ODDS')!;
  const jackpot = res.tickets.find((t) => String(t.targetTier) === 'DAILY_JACKPOT')!;
  assert.equal(hundred.status, 'UNAVAILABLE');
  assert.equal(hundred.legs.length, 0);
  assert.match(hundred.shortfallReason ?? '', /Standby/i);
  assert.equal(jackpot.status, 'UNAVAILABLE');
  assert.equal(jackpot.legs.length, 0);
  assert.match(jackpot.shortfallReason ?? '', /Standby/i);
});

test('DAILY_JACKPOT chooses balanced higher-odds verified picks per match and hits 10,000x+ on a full slate', () => {
  const now = new Date('2026-12-23T09:00:00.000Z');
  const predictions: AnalyzedPrediction[] = [];
  const verifications: SportyBetVerificationRecord[] = [];
  // 24 distinct fixtures; each has a safe low-odds X2 (1.16) AND a reasonable higher-odds pick (1.72)
  for (let i = 1; i <= 24; i++) {
    const safeId = `pred_${i}_safe`;
    const bigId = `pred_${i}_big`;
    predictions.push(makePred(i, 1.16, { id: safeId, market: 'Double Chance', ourSelection: 'X2' }));
    predictions.push(makePred(i, 1.72, { id: bigId, market: 'Match Winner', ourSelection: `Home${i} Win (1)` }));
    verifications.push({
      ...makeVerif(i, 1.16, 0.81, 0.06),
      id: `ver_${i}_safe`,
      predictionId: safeId,
      market: 'Double Chance',
      selection: 'X2',
    });
    verifications.push({
      ...makeVerif(i, 1.72, 0.545, 0.06),
      id: `ver_${i}_big`,
      predictionId: bigId,
      market: 'Match Winner',
      selection: `Home${i} Win (1)`,
    });
  }

  const res = buildDailyFiveSlips({
    dateKey: '2026-12-23',
    verifications,
    predictions,
    maxSelectionsCap: 12, // cashout cap must NOT choke 100 Odds or ₦100 Jackpot
    maxEventExposure: 2,
    now,
  });

  const hundred = res.tickets.find((t) => String(t.targetTier) === 'DAILY_HUNDRED_ODDS')!;
  const jackpot = res.tickets.find((t) => String(t.targetTier) === 'DAILY_JACKPOT')!;
  const best = res.tickets.find((t) => String(t.targetTier) === 'DAILY_BEST_SELECTION')!;

  // Best Selection stays on safe low-odds pick (1.16)
  assert.ok(best.legs.every((l) => l.odds === 1.16), 'Best Selection should choose safer 1.16 pick');
  // 100 Odds and ₦100 Jackpot choose balanced higher-odds pick (1.72) and reach targets
  assert.equal(hundred.status, 'READY');
  assert.ok(hundred.combinedOdds >= 75 && hundred.combinedOdds <= 210);
  assert.equal(jackpot.status, 'READY');
  assert.ok(jackpot.combinedOdds >= 10000, `Expected jackpot >= 10,000x, got ${jackpot.combinedOdds}`);
  assert.ok(jackpot.legs.length > 12, 'Jackpot must exceed cashout maxSelectionsCap=12 when needed');
  assert.ok(jackpot.pNaive > 0, 'Jackpot probability must not round to 0');
  assert.ok(res.maxExposureObserved <= 2, 'Cashout exposure must remain <= 2');
});

test('DAILY_MAXIMUM_ODDS scales past 1,000x when enough reasonable verified matches exist while capping reuse <= 2', () => {
  const now = new Date('2026-12-23T09:00:00.000Z');
  const predictions: AnalyzedPrediction[] = [];
  const verifications: SportyBetVerificationRecord[] = [];
  // 22 distinct reasonable matches around 1.48–1.65 odds -> product >> 1,000x
  for (let i = 1; i <= 22; i++) {
    const odds = Number((1.48 + (i % 5) * 0.04).toFixed(2));
    predictions.push(makePred(i, odds));
    verifications.push(makeVerif(i, odds, Math.min(0.7, 0.94 / odds), 0.06));
  }

  const res = buildDailyFiveSlips({
    dateKey: '2026-12-23',
    verifications,
    predictions,
    maxSelectionsCap: 12, // must NOT choke Maximum Odds
    maxEventExposure: 2,
    now,
  });

  const maxSlip = res.tickets.find((t) => String(t.targetTier) === 'DAILY_MAXIMUM_ODDS')!;
  assert.equal(maxSlip.status, 'READY');
  assert.ok(maxSlip.combinedOdds >= 1000, `Expected Maximum Odds >= 1,000x, got ${maxSlip.combinedOdds}`);
  assert.ok(maxSlip.legs.length > 12, 'Maximum Odds must exceed cashout maxSelectionsCap=12 when slate supports it');
  assert.ok(res.maxExposureObserved <= 2, `Cashout exposure must remain <= 2, got ${res.maxExposureObserved}`);
});

test('Market predictions are not blocked and games are shared evenly across all 7 slips', () => {
  const now = new Date('2026-12-23T09:00:00.000Z');
  // Part 1: On a focused 4-game slate containing Draw (X), Match Winner, Basketball +17.5, and BTTS Yes,
  // NONE should be blocked purely by market type.
  const marketPreds: AnalyzedPrediction[] = [
    makePred(1, 3.0, { market: 'Match Winner', ourSelection: 'Draw (X)' }),
    makePred(2, 1.85, { market: 'Match Winner', ourSelection: 'Samsunspor Win (1)' }),
    makePred(3, 1.28, { sport: 'Basketball', market: 'Handicap', ourSelection: 'Miami Heat +17.5' }),
    makePred(4, 1.65, { market: 'Both Teams To Score', ourSelection: 'BTTS Yes (GG)' }),
  ];
  const marketVerifs: SportyBetVerificationRecord[] = [
    { ...makeVerif(1, 3.0, 0.31, 0.06), market: 'Match Winner', selection: 'Draw (X)' },
    { ...makeVerif(2, 1.85, 0.506, 0.06), market: 'Match Winner', selection: 'Samsunspor Win (1)' },
    { ...makeVerif(3, 1.28, 0.74, 0.05), sport: 'Basketball', market: 'Handicap', selection: 'Miami Heat +17.5' },
    { ...makeVerif(4, 1.65, 0.57, 0.06), market: 'Both Teams To Score', selection: 'BTTS Yes (GG)' },
  ];
  const smallRes = buildDailyFiveSlips({
    dateKey: '2026-12-23',
    verifications: marketVerifs,
    predictions: marketPreds,
    maxEventExposure: 2,
    now,
  });
  const smallPickedIds = new Set(smallRes.tickets.flatMap((t) => t.legs.map((l) => l.predictionId)));
  for (const id of ['pred_1', 'pred_2', 'pred_3', 'pred_4']) {
    assert.ok(smallPickedIds.has(id), `${id} should remain eligible and not be market-blocked`);
  }

  // Part 2: On a 40-game slate, games are shared well and shuffled across ALL 7 slips
  const predictions = [...marketPreds];
  const verifications = [...marketVerifs];
  for (let i = 5; i <= 40; i++) {
    const odds = Number((1.28 + (i % 7) * 0.08).toFixed(2));
    predictions.push(makePred(i, odds));
    verifications.push(makeVerif(i, odds, Math.min(0.82, 0.94 / odds), 0.06));
  }

  const res = buildDailyFiveSlips({
    dateKey: '2026-12-23',
    verifications,
    predictions,
    maxEventExposure: 2,
    now,
  });

  // Cashout cap stays <= 2 and cross-slip sharing spreads games cleanly across a 40-game slate
  assert.ok(res.maxExposureObserved <= 2, `Cashout exposure must stay <= 2, got ${res.maxExposureObserved}`);
  assert.ok(
    res.maxTotalExposureObserved <= 3,
    `Total exposure across ALL 7 slips should stay well-shared on a 40-match slate, got ${res.maxTotalExposureObserved}`
  );

  // 100 Odds and ₦100 Jackpot should NOT simply duplicate each other when plenty of games exist
  const hundredIds = new Set(
    res.tickets.find((t) => String(t.targetTier) === 'DAILY_HUNDRED_ODDS')!.legs.map((l) => l.sportybetEventId)
  );
  const jackpotIds = new Set(
    res.tickets.find((t) => String(t.targetTier) === 'DAILY_JACKPOT')!.legs.map((l) => l.sportybetEventId)
  );
  let overlap = 0;
  for (const id of hundredIds) {
    if (jackpotIds.has(id)) overlap++;
  }
  assert.ok(
    overlap < hundredIds.size,
    `100 Odds (${hundredIds.size}) and Jackpot (${jackpotIds.size}) should shuffle games instead of copying identical sets (overlap=${overlap})`
  );
});

test('respects seedCashoutExposure & protectedTierKeys and spreads picks across leagues', () => {
  const now = new Date('2026-12-23T09:00:00.000Z');
  // 8 matches across 4 leagues (LeagueA has slightly better raw margin, but other leagues are comparable)
  const predictions: AnalyzedPrediction[] = [];
  const verifications: SportyBetVerificationRecord[] = [];
  const leagues = ['League A', 'League B', 'League C', 'League D'];
  for (let i = 1; i <= 8; i++) {
    const comp = i <= 5 ? 'League A' : leagues[(i - 4) % leagues.length];
    const odds = 1.62;
    const pRaw = i <= 5 ? 0.585 : 0.58;
    predictions.push(makePred(i, odds, { competition: comp }));
    verifications.push({ ...makeVerif(i, odds, pRaw, 0.06), competition: comp });
  }

  // Event 1001 and 1002 are already locked in 2 protected cashout slips -> must NOT be selected again in cashout slips
  const seedCashoutExposure = new Map<string, number>([
    ['sr:match:1001', 2],
    ['sr:match:1002', 2],
  ]);
  const seedAllSlipExposure = new Map<string, number>([
    ['sr:match:1001', 2],
    ['sr:match:1002', 2],
  ]);
  const protectedTierKeys = new Set<string>(['DAILY_BEST_SELECTION', 'DAILY_TWO_ODDS']);

  const res = buildDailyFiveSlips({
    dateKey: '2026-12-23',
    verifications,
    predictions,
    maxEventExposure: 2,
    seedCashoutExposure,
    seedAllSlipExposure,
    protectedTierKeys,
    now,
  });

  // Protected tiers are omitted from regeneration output
  assert.ok(!res.tickets.some((t) => String(t.targetTier) === 'DAILY_BEST_SELECTION'));
  assert.ok(!res.tickets.some((t) => String(t.targetTier) === 'DAILY_TWO_ODDS'));

  // Cashout slips must NOT reuse already-capped sr:match:1001 or sr:match:1002
  for (const t of res.tickets) {
    if (String(t.targetTier) === 'DAILY_HUNDRED_ODDS' || String(t.targetTier) === 'DAILY_JACKPOT') continue;
    for (const l of t.legs) {
      assert.ok(
        l.sportybetEventId !== 'sr:match:1001' && l.sportybetEventId !== 'sr:match:1002',
        `${t.targetTier} reused already-protected capped event ${l.sportybetEventId}`
      );
    }
  }

  // Competition correlation check: DAILY_THREE_TO_FIVE_ODDS (3 legs) should NOT take all 3 from League A when other leagues exist
  const midSlip = res.tickets.find((t) => String(t.targetTier) === 'DAILY_THREE_TO_FIVE_ODDS')!;
  const leagueACount = midSlip.legs.filter((l) => l.competition === 'League A').length;
  assert.ok(
    leagueACount <= 2,
    `Expected <= 2 League A legs in 3-5 Odds slip when other leagues exist, got ${leagueACount}`
  );
});

test('refuses high-vig (>9% margin) filler legs and holds back big-odds tickets when margin or probability fails release gate', () => {
  const now = new Date('2026-12-23T09:00:00.000Z');
  const predictions: AnalyzedPrediction[] = [];
  const verifications: SportyBetVerificationRecord[] = [];

  // 20 fixtures with heavy bookmaker vigorish (10.5% margin) — must NOT populate big-odds or cashout slips
  for (let i = 1; i <= 20; i++) {
    predictions.push(makePred(i, 1.75, { competition: `League ${i}` }));
    verifications.push({
      ...makeVerif(i, 1.75, 0.51, 0.105),
      competition: `League ${i}`,
    });
  }
  // Plus 3 clean low-margin fixtures (5.5% margin)
  for (let i = 21; i <= 23; i++) {
    predictions.push(makePred(i, 1.45, { competition: `Clean League ${i}` }));
    verifications.push({
      ...makeVerif(i, 1.45, 0.65, 0.055),
      competition: `Clean League ${i}`,
    });
  }

  const res = buildDailyFiveSlips({
    dateKey: '2026-12-23',
    verifications,
    predictions,
    maxEventExposure: 2,
    now,
  });

  // Zero tickets may contain a 10.5% margin filler leg
  for (const t of res.tickets) {
    for (const l of t.legs) {
      assert.ok(
        (l.marketMargin ?? 0) <= 0.09,
        `${t.targetTier} included high-vig leg ${l.fixture} (margin ${l.marketMargin})`
      );
    }
  }

  // Big-odds slips MUST stay on standby rather than forcing weak or padded picks
  const hundred = res.tickets.find((t) => String(t.targetTier) === 'DAILY_HUNDRED_ODDS')!;
  const jackpot = res.tickets.find((t) => String(t.targetTier) === 'DAILY_JACKPOT')!;
  assert.equal(hundred.status, 'UNAVAILABLE');
  assert.equal(hundred.legs.length, 0);
  assert.equal(jackpot.status, 'UNAVAILABLE');
  assert.equal(jackpot.legs.length, 0);

  // Best Selection and 2 Odds still work cleanly using the 3 low-margin fixtures
  const best = res.tickets.find((t) => String(t.targetTier) === 'DAILY_BEST_SELECTION')!;
  const twoOdds = res.tickets.find((t) => String(t.targetTier) === 'DAILY_TWO_ODDS')!;
  assert.equal(best.status, 'READY');
  assert.equal(twoOdds.status, 'READY');
});

test('DAILY_HUNDRED_ODDS and DAILY_JACKPOT hold back when average leg probability is below release gate', () => {
  const now = new Date('2026-12-23T09:00:00.000Z');
  const predictions: AnalyzedPrediction[] = [];
  const verifications: SportyBetVerificationRecord[] = [];

  // 22 low-margin long-shots (odds 2.60, pRaw 0.36 -> hits huge odds, low avg hit probability)
  for (let i = 1; i <= 22; i++) {
    predictions.push(makePred(i, 2.6, { competition: `League ${i}` }));
    verifications.push({
      ...makeVerif(i, 2.6, 0.36, 0.064),
      competition: `League ${i}`,
    });
  }

  const res = buildDailyFiveSlips({
    dateKey: '2026-12-23',
    verifications,
    predictions,
    maxEventExposure: 2,
    now,
  });

  const hundred = res.tickets.find((t) => String(t.targetTier) === 'DAILY_HUNDRED_ODDS')!;
  const jackpot = res.tickets.find((t) => String(t.targetTier) === 'DAILY_JACKPOT')!;
  assert.equal(hundred.status, 'UNAVAILABLE');
  assert.equal(hundred.legs.length, 0);
  assert.match(hundred.shortfallReason ?? '', /avg hit prob/i);
  assert.equal(jackpot.status, 'UNAVAILABLE');
  assert.equal(jackpot.legs.length, 0);
  assert.match(jackpot.shortfallReason ?? '', /avg hit prob/i);
});

test('DAILY_MAXIMUM_ODDS prioritizes high-probability picks and refuses sub-55% legs during extension beyond 10x', () => {
  const now = new Date('2026-12-23T09:00:00.000Z');
  const predictions: AnalyzedPrediction[] = [];
  const verifications: SportyBetVerificationRecord[] = [];

  // 8 strong high-probability picks (odds 1.48, pRaw 0.64, margin 0.055) -> product 1.48^8 = 23.0x (> 10x)
  for (let i = 1; i <= 8; i++) {
    predictions.push(makePred(i, 1.48, { competition: `Top League ${i}` }));
    verifications.push({
      ...makeVerif(i, 1.48, 0.64, 0.055),
      competition: `Top League ${i}`,
    });
  }
  // 8 lower-probability picks (odds 1.95, pRaw 0.48, margin 0.065) -> must NOT be added during extension
  for (let i = 9; i <= 16; i++) {
    predictions.push(makePred(i, 1.95, { competition: `Risky League ${i}` }));
    verifications.push({
      ...makeVerif(i, 1.95, 0.48, 0.065),
      competition: `Risky League ${i}`,
    });
  }

  const res = buildDailyFiveSlips({
    dateKey: '2026-12-23',
    verifications,
    predictions,
    maxEventExposure: 2,
    now,
  });

  const maxSlip = res.tickets.find((t) => String(t.targetTier) === 'DAILY_MAXIMUM_ODDS')!;
  assert.equal(maxSlip.status, 'READY');
  assert.ok(maxSlip.legs.length >= 6, `Expected >= 6 high-prob legs, got ${maxSlip.legs.length}`);
  assert.ok(
    maxSlip.legs.every((l) => l.pRaw >= 0.55),
    `DAILY_MAXIMUM_ODDS included sub-55% leg(s): ${maxSlip.legs.map((l) => `${l.fixture}:${l.pRaw}`).join(', ')}`
  );
  const avgProb = maxSlip.legs.reduce((a, l) => a + l.pRaw, 0) / maxSlip.legs.length;
  assert.ok(avgProb >= 0.62, `Expected avg probability >= 62%, got ${(avgProb * 100).toFixed(1)}%`);
});
