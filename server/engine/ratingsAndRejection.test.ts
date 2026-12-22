import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRatingPoolIndex,
  evaluateMatchWithPersistedRatings,
  extractTennisNameKey,
  getRatingsMaxAgeDays,
  matchEntityStrict,
  normalizeStrictName,
  parseSurfaceFromCompetition,
  resolveRatingLeagueKey,
  type PersistedEntityRating,
} from './ratingsEngine';
import { buildExperimentalNonFootballAssessment } from './nonFootballResearch';
import {
  buildFootballRejectionBreakdown,
  classifyFootballNonQualification,
} from './footballRejectionBreakdown';
import { ALL_PUBLIC_TABLES } from '../migrations/stage4CompleteUpgrade';
import { FRESH_DB_MIGRATION_ORDER } from '../migrations/runner';
import type { AnalyzedPrediction } from '../../src/types/prediction';

function makeEntity(overrides: Partial<PersistedEntityRating>): PersistedEntityRating {
  const canonicalName = overrides.canonicalName ?? 'Ivan Gakhov';
  return {
    entityKey: overrides.entityKey ?? `tennis:tennis_men:player:${normalizeStrictName(canonicalName)}`,
    sport: overrides.sport ?? 'Tennis',
    leagueKey: overrides.leagueKey ?? 'tennis_men',
    entityType: overrides.entityType ?? 'player',
    canonicalName,
    strictNormName: normalizeStrictName(canonicalName),
    aliases: overrides.aliases ?? [],
    eloRating: overrides.eloRating ?? 1500,
    surfaceRatings: overrides.surfaceRatings ?? {},
    matchesPlayed: overrides.matchesPlayed ?? 10,
    lastMatchDate: overrides.lastMatchDate === undefined ? '2026-12-01' : overrides.lastMatchDate,
    sourceName: overrides.sourceName ?? 'Kadantte/tennis_atp (ATP)',
    sourceLicense: overrides.sourceLicense ?? 'CC BY-NC-SA 4.0',
    updatedAt: overrides.updatedAt ?? '2026-12-21T00:00:00.000Z',
  };
}

function makePred(overrides: Partial<AnalyzedPrediction>): AnalyzedPrediction {
  const homeTeam = overrides.homeTeam ?? 'Gakhov I.';
  const awayTeam = overrides.awayTeam ?? 'Weis A.';
  return {
    id: overrides.id ?? 'p1',
    dateKey: overrides.dateKey ?? '2026-12-21',
    fixtureKey: overrides.fixtureKey ?? `${homeTeam}_vs_${awayTeam}`,
    sport: overrides.sport ?? 'Tennis',
    competition: overrides.competition ?? 'ATP Challenger Clay',
    fixture: overrides.fixture ?? `${homeTeam} vs ${awayTeam}`,
    homeTeam,
    awayTeam,
    startTime: overrides.startTime ?? '12:00',
    market: overrides.market ?? 'Match Winner',
    ourSelection: overrides.ourSelection ?? homeTeam,
    sourceIds: overrides.sourceIds ?? ['everydaywinningtips'],
    sourceNames: overrides.sourceNames ?? ['EverydayWinningTips'],
    sourceAttributions: overrides.sourceAttributions ?? [],
    odds: overrides.odds ?? 1.85,
    impliedProbability: overrides.impliedProbability ?? 54.05,
    estimatedProbability: overrides.estimatedProbability ?? 50,
    expectedValue: overrides.expectedValue ?? null,
    valueClassification: overrides.valueClassification ?? 'LOW_VALUE',
    confidence: overrides.confidence ?? 'SOURCE ONLY',
    decision: overrides.decision ?? 'SOURCE_ONLY',
    decisionReason: overrides.decisionReason ?? 'No validated model',
    supportingEvidence: overrides.supportingEvidence ?? [],
    riskFactors: overrides.riskFactors ?? [],
    analyticalExplanation: overrides.analyticalExplanation ?? '',
    mainRiskWarning: overrides.mainRiskWarning ?? '',
    status: overrides.status ?? 'PENDING',
    actualScore: overrides.actualScore ?? null,
    settledAt: overrides.settledAt ?? null,
    settlementNotes: overrides.settlementNotes ?? null,
    modelVersion: overrides.modelVersion ?? 'test-v1',
    createdAt: overrides.createdAt ?? '2026-12-21T00:00:00.000Z',
    modelEvaluation: overrides.modelEvaluation,
  };
}

test('strict tennis name parsing handles full names, trailing initials, compound surnames, and leading initials', () => {
  assert.equal(normalizeStrictName('  Gakhov, I.  '), 'gakhov i');
  assert.equal(normalizeStrictName('José Hernández'), 'jose hernandez');
  assert.equal(normalizeStrictName('Eisbären Berlin'), 'eisbaren berlin');

  const trailing = extractTennisNameKey('Gakhov I.');
  assert.deepEqual(trailing, {
    fullNorm: 'gakhov i',
    surname: 'gakhov',
    firstInitial: 'i',
    isAbbreviated: true,
  });

  const compound = extractTennisNameKey('Larraya Guidi S. A.');
  assert.deepEqual(compound, {
    fullNorm: 'larraya guidi s a',
    surname: 'larraya guidi',
    firstInitial: 's',
    isAbbreviated: true,
  });

  const leading = extractTennisNameKey('I. Gakhov');
  assert.deepEqual(leading, {
    fullNorm: 'i gakhov',
    surname: 'gakhov',
    firstInitial: 'i',
    isAbbreviated: true,
  });

  const full = extractTennisNameKey('Ivan Gakhov');
  assert.deepEqual(full, {
    fullNorm: 'ivan gakhov',
    surname: 'gakhov',
    firstInitial: 'i',
    isAbbreviated: false,
  });

  assert.equal(extractTennisNameKey('SingleName'), null);
  assert.equal(parseSurfaceFromCompetition('ATP Challenger Clay'), 'clay');
  assert.equal(parseSurfaceFromCompetition('Wimbledon Grass'), 'grass');
  assert.equal(parseSurfaceFromCompetition('Hard Indoor'), 'hard');
  assert.equal(parseSurfaceFromCompetition('Unknown Tournament'), null);
});

test('strict matching accepts exact and unique abbreviated tennis names, rejects unmatched and ambiguous names', () => {
  const pool = buildRatingPoolIndex([
    makeEntity({ canonicalName: 'Ivan Gakhov', eloRating: 1600 }),
    makeEntity({ canonicalName: 'Alexander Weis', eloRating: 1500 }),
    makeEntity({ canonicalName: 'Carlos Taberner', eloRating: 1580 }),
    makeEntity({ canonicalName: 'Cristian Taberner', eloRating: 1420 }),
    makeEntity({
      sport: 'Ice Hockey',
      leagueKey: 'del',
      entityType: 'team',
      canonicalName: 'Eisbären Berlin',
      eloRating: 1620,
    }),
  ]);

  const exact = matchEntityStrict(pool, 'tennis_men', 'Ivan Gakhov', true);
  assert.equal(exact.status, 'MATCHED');
  if (exact.status === 'MATCHED') assert.equal(exact.entity.canonicalName, 'Ivan Gakhov');

  const abbrev = matchEntityStrict(pool, 'tennis_men', 'Gakhov I.', true);
  assert.equal(abbrev.status, 'MATCHED');
  if (abbrev.status === 'MATCHED') assert.equal(abbrev.entity.canonicalName, 'Ivan Gakhov');

  const ambiguous = matchEntityStrict(pool, 'tennis_men', 'Taberner C.', true);
  assert.equal(ambiguous.status, 'AMBIGUOUS');

  const unmatched = matchEntityStrict(pool, 'tennis_men', 'Unknown P.', true);
  assert.equal(unmatched.status, 'UNMATCHED');

  // Teams require exact strict match (no tennis surname/initial fuzzy rule)
  const teamExact = matchEntityStrict(pool, 'del', 'Eisbaren Berlin', false);
  assert.equal(teamExact.status, 'MATCHED');
  const teamAbbrev = matchEntityStrict(pool, 'del', 'Berlin E.', false);
  assert.equal(teamAbbrev.status, 'UNMATCHED');
});

test('zero-odds Elo evaluation computes surface-blended tennis probability and home-adjusted hockey/basketball probability', () => {
  const pool = buildRatingPoolIndex([
    makeEntity({
      canonicalName: 'Ivan Gakhov',
      eloRating: 1600,
      surfaceRatings: { clay: 1700, hard: 1500 },
      matchesPlayed: 42,
      lastMatchDate: '2026-12-10',
    }),
    makeEntity({
      canonicalName: 'Alexander Weis',
      eloRating: 1500,
      surfaceRatings: { clay: 1500, hard: 1550 },
      matchesPlayed: 35,
      lastMatchDate: '2026-12-08',
    }),
    makeEntity({
      sport: 'Ice Hockey',
      leagueKey: 'del',
      entityType: 'team',
      canonicalName: 'Eisbären Berlin',
      eloRating: 1500,
      matchesPlayed: 30,
      lastMatchDate: '2026-12-20',
    }),
    makeEntity({
      sport: 'Ice Hockey',
      leagueKey: 'del',
      entityType: 'team',
      canonicalName: 'Adler Mannheim',
      eloRating: 1500,
      matchesPlayed: 30,
      lastMatchDate: '2026-12-19',
    }),
    makeEntity({
      sport: 'Basketball',
      leagueKey: 'euroleague',
      entityType: 'team',
      canonicalName: 'Real Madrid',
      eloRating: 1580,
      matchesPlayed: 25,
      lastMatchDate: '2026-12-18',
    }),
    makeEntity({
      sport: 'Basketball',
      leagueKey: 'euroleague',
      entityType: 'team',
      canonicalName: 'Olympiacos',
      eloRating: 1540,
      matchesPlayed: 25,
      lastMatchDate: '2026-12-18',
    }),
  ]);

  // Tennis: odds are deliberately absurd (99.0) to prove zero dependence on odds
  const tennisHome = makePred({
    sport: 'Tennis',
    competition: 'ATP Challenger Clay',
    homeTeam: 'Gakhov I.',
    awayTeam: 'Weis A.',
    ourSelection: 'Gakhov I.',
    odds: 99.0,
    dateKey: '2026-12-21',
  });
  const resHome = evaluateMatchWithPersistedRatings(tennisHome, pool, { referenceDateKey: '2026-12-21' });
  assert.ok(resHome);
  assert.equal(resHome.matchStatus, 'MATCHED');
  assert.equal(resHome.surfaceUsed, 'clay');
  assert.equal(resHome.selectedDirection, 'HOME');
  // effHome = 0.65*1600 + 0.35*1700 = 1635; effAway = 1500 => diff 135
  const expectedPHome = 1 / (1 + Math.pow(10, -135 / 400));
  assert.ok(Math.abs((resHome.pHome ?? 0) - expectedPHome) < 0.001);
  assert.equal(resHome.independentProbability, resHome.pHome);

  // Selecting away player flips probability to pAway
  const tennisAway = makePred({
    ...tennisHome,
    ourSelection: 'Weis A.',
  });
  const resAway = evaluateMatchWithPersistedRatings(tennisAway, pool, { referenceDateKey: '2026-12-21' });
  assert.equal(resAway?.selectedDirection, 'AWAY');
  assert.equal(resAway?.independentProbability, resAway?.pAway);
  assert.ok(Math.abs(((resHome.independentProbability ?? 0) + (resAway?.independentProbability ?? 0)) - 1) < 0.002);

  // Hockey DEL: equal Elo (1500 vs 1500) + 55 home advantage => pHome > 0.5
  const hockey = makePred({
    sport: 'Ice Hockey',
    competition: 'Germany DEL',
    homeTeam: 'Eisbären Berlin',
    awayTeam: 'Adler Mannheim',
    market: 'Moneyline',
    ourSelection: 'Home Win',
  });
  const resHockey = evaluateMatchWithPersistedRatings(hockey, pool, { referenceDateKey: '2026-12-21' });
  assert.equal(resHockey?.matchStatus, 'MATCHED');
  assert.equal(resHockey?.homeAdvantageApplied, 55);
  assert.ok((resHockey?.pHome ?? 0) > 0.57 && (resHockey?.pHome ?? 0) < 0.59);

  // Basketball EuroLeague: +65 home advantage
  const bball = makePred({
    sport: 'Basketball',
    competition: 'EuroLeague',
    homeTeam: 'Real Madrid',
    awayTeam: 'Olympiacos',
    market: 'Moneyline',
    ourSelection: '1',
  });
  const resBball = evaluateMatchWithPersistedRatings(bball, pool, { referenceDateKey: '2026-12-21' });
  assert.equal(resBball?.matchStatus, 'MATCHED');
  assert.equal(resBball?.homeAdvantageApplied, 65);
  assert.ok((resBball?.pHome ?? 0) > 0.64);
  assert.equal(resolveRatingLeagueKey('Ice Hockey', 'DEL2')?.leagueKey, 'del2');
  assert.equal(resolveRatingLeagueKey('Ice Hockey', 'KHL'), null);
});

test('freshness gate marks stale ratings as "No independent data (stale)" and withholds probability', () => {
  const pool = buildRatingPoolIndex([
    makeEntity({
      canonicalName: 'Svyatoslav Gulin',
      eloRating: 1520,
      matchesPlayed: 19,
      lastMatchDate: '2026-04-27',
    }),
    makeEntity({
      canonicalName: 'Giorgio Tabacco',
      eloRating: 1490,
      matchesPlayed: 14,
      lastMatchDate: '2026-05-25',
    }),
  ]);

  const pred = makePred({
    sport: 'Tennis',
    competition: 'ATP Challenger Clay',
    homeTeam: 'Gulin S.',
    awayTeam: 'Tabacco G.',
    dateKey: '2026-12-21',
  });

  const staleRating = evaluateMatchWithPersistedRatings(pred, pool, {
    maxAgeDays: 120,
    referenceDateKey: '2026-12-21',
  });
  assert.ok(staleRating);
  assert.equal(staleRating.matched, true);
  assert.equal(staleRating.matchStatus, 'STALE');
  assert.equal(staleRating.independentProbability, null);
  assert.equal(staleRating.pHome, null);
  assert.equal(staleRating.oldestAsOfDate, '2026-04-27');
  assert.equal(staleRating.homeMatchesPlayed, 19);
  assert.equal(staleRating.awayMatchesPlayed, 14);
  assert.ok((staleRating.ageDays ?? 0) > 200);

  const assessment = buildExperimentalNonFootballAssessment(pred, staleRating);
  assert.ok(assessment);
  assert.equal(assessment.badge, 'No independent data (stale)');
  assert.equal(assessment.hasIndependentData, false);
  assert.equal(assessment.usesOdds, false);
  assert.equal(assessment.matchRating?.oldestAsOfDate, '2026-04-27');

  // Unmatched player returns no probability and source-only badge
  const unmatchedRating = evaluateMatchWithPersistedRatings(
    makePred({ ...pred, homeTeam: 'Ghost Player' }),
    pool,
    { maxAgeDays: 120, referenceDateKey: '2026-12-21' }
  );
  assert.equal(unmatchedRating?.matchStatus, 'UNMATCHED_ENTITY');
  assert.equal(unmatchedRating?.independentProbability, null);
  const unmatchedAssessment = buildExperimentalNonFootballAssessment(pred, unmatchedRating);
  assert.ok(unmatchedAssessment);
  assert.equal(unmatchedAssessment.badge, 'No independent data: source-only');
  assert.equal(unmatchedAssessment.hasIndependentData, false);

  // Respects configured RATINGS_MAX_AGE_DAYS env var
  const prev = process.env.RATINGS_MAX_AGE_DAYS;
  try {
    process.env.RATINGS_MAX_AGE_DAYS = '90';
    assert.equal(getRatingsMaxAgeDays(), 90);
    process.env.RATINGS_MAX_AGE_DAYS = 'invalid';
    assert.equal(getRatingsMaxAgeDays(), 120);
  } finally {
    if (prev === undefined) delete process.env.RATINGS_MAX_AGE_DAYS;
    else process.env.RATINGS_MAX_AGE_DAYS = prev;
  }
});

test('football non-qualification reason-code breakdown sums primary counts strictly to nonQualified and tracks triggered overlap', () => {
  const preds: AnalyzedPrediction[] = [
    makePred({ sport: 'Football', decision: 'PUBLISHED', market: '1X2', decisionReason: 'Qualified' }),
    makePred({
      sport: 'Football',
      decision: 'REJECTED',
      market: '1X2',
      estimatedProbability: 50,
      expectedValue: -5.2,
      decisionReason: 'Independent AI & statistical review rejected; incomplete statistical profile (estimated probability 50.0%).',
      modelEvaluation: { dataQuality: 'MISSING' } as AnalyzedPrediction['modelEvaluation'],
    }),
    makePred({
      sport: 'Football',
      decision: 'REJECTED',
      market: 'Total Goals Over/Under 2.5',
      estimatedProbability: 48,
      expectedValue: -9.0,
      decisionReason: 'Negative EV -9.0%',
      modelEvaluation: { dataQuality: 'COMPLETE' } as AnalyzedPrediction['modelEvaluation'],
    }),
    makePred({
      sport: 'Football',
      decision: 'SOURCE_ONLY',
      market: 'Both Teams To Score',
      decisionReason: 'BTTS model tested but not yet validated',
    }),
    makePred({
      sport: 'Football',
      decision: 'SOURCE_ONLY',
      market: 'Result & Total Goals',
      decisionReason: 'Unmodelled combined market',
    }),
    makePred({
      sport: 'Football',
      decision: 'RISKY',
      market: '1X2',
      expectedValue: -1.4,
      decisionReason: 'Elevated match variance',
    }),
    // Non-football pick must be excluded from football breakdown
    makePred({ sport: 'Tennis', decision: 'SOURCE_ONLY', market: 'Match Winner' }),
  ];

  const overlap = classifyFootballNonQualification(preds[1]);
  assert.equal(overlap.primary, 'MISSING_STATS_OR_DEFAULT_PROB');
  assert.ok(overlap.triggered.includes('AI_REVIEW_REJECTED'));
  assert.ok(overlap.triggered.includes('MISSING_STATS_OR_DEFAULT_PROB'));
  assert.ok(overlap.triggered.includes('NEGATIVE_EV'));

  const breakdown = buildFootballRejectionBreakdown(preds);
  assert.equal(breakdown.totalFootball, 6);
  assert.equal(breakdown.qualified, 1);
  assert.equal(breakdown.nonQualified, 5);
  assert.deepEqual(breakdown.byDecision, { RISKY: 1, SOURCE_ONLY: 2, REJECTED: 2 });

  const sumPrimary = breakdown.reasons.reduce((acc, r) => acc + r.primaryCount, 0);
  assert.equal(sumPrimary, breakdown.nonQualified);

  const missingRow = breakdown.reasons.find((r) => r.code === 'MISSING_STATS_OR_DEFAULT_PROB');
  assert.equal(missingRow?.primaryCount, 1);
  const aiRow = breakdown.reasons.find((r) => r.code === 'AI_REVIEW_REJECTED');
  assert.equal(aiRow?.triggeredCount, 1);
  assert.equal(aiRow?.primaryCount, 0);

  const negEvRow = breakdown.reasons.find((r) => r.code === 'NEGATIVE_EV');
  assert.equal(negEvRow?.primaryCount, 2); // COMPLETE negative EV + RISKY negative EV (EV < 0 prioritized over HIGH_VARIANCE_RISKY)
  assert.equal(negEvRow?.triggeredCount, 3);

  assert.ok(breakdown.byMarket.some((m) => m.market === 'Both Teams To Score'));
  assert.ok(breakdown.byMarket.some((m) => m.market === 'Result & Total Goals'));
});

test('entity_ratings and rating_matches_applied are registered for fresh DB boot and RLS hardening', () => {
  assert.ok(ALL_PUBLIC_TABLES.includes('entity_ratings'));
  assert.ok(ALL_PUBLIC_TABLES.includes('rating_matches_applied'));
  assert.ok(FRESH_DB_MIGRATION_ORDER.includes('entity_ratings_store_v1'));
});
