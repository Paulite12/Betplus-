import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFootballPoissonMatrix,
  evaluateCandidateQuantitative,
} from './quantModels';
import type { DeduplicatedCandidate } from '../collectors/deduplicator';
import { before as __s44Before, after as __s44After } from 'node:test';
import { enableSyntheticTierAForTests, resetSyntheticTierAForTests } from '../testing/mockValidatedTierA';
__s44Before(() => enableSyntheticTierAForTests());
__s44After(() => resetSyntheticTierAForTests());


function makeCandidate(overrides: Partial<DeduplicatedCandidate> = {}): DeduplicatedCandidate {
  return {
    candidateKey: '2026-12-03::football::homefc::awayfc::match winner::homefc win (1)',
    fixtureKey: '2026-12-03::football::homefc::awayfc',
    dateKey: '2026-12-03',
    sport: 'Football',
    competition: 'England: Premier League',
    fixture: 'HomeFC vs AwayFC',
    homeTeam: 'HomeFC',
    awayTeam: 'AwayFC',
    startTime: '20:00',
    market: 'Match Winner',
    selection: 'HomeFC Win (1)',
    bestOdds: 2.15,
    sourceIds: ['everydaywinningtips'],
    sourceNames: ['Everyday Winning Tips'],
    sourceAttributions: [
      {
        sourceId: 'everydaywinningtips',
        sourceName: 'Everyday Winning Tips',
        sectionName: 'Home Wins',
        sectionUrl: 'https://example.com',
        originalSelection: '1',
        originalMarket: 'Match Winner',
        odds: 2.15,
        sourceConfidence: '55%',
        sourceWinProb: 0.55,
      },
    ],
    mergedContext: {
      criteriaNotes: [],
    },
    ...overrides,
  };
}

test('computeFootballPoissonMatrix produces normalized 1X2 probabilities and coherent totals', () => {
  const m = computeFootballPoissonMatrix(1.85, 0.95);
  const sum1x2 = m.homeWin + m.draw + m.awayWin;
  assert.ok(Math.abs(sum1x2 - 1) < 0.02, `1X2 sum ${sum1x2} should be ~1`);
  assert.ok(m.homeWin > m.awayWin);
  assert.ok(m.over15 > m.over25 && m.over25 > m.over35);
  assert.ok(Math.abs(m.dc1X - (m.homeWin + m.draw)) < 0.02);
});


test('football without match-specific stats or market data receives a neutral estimate and weak evidence score', () => {
  const result = evaluateCandidateQuantitative({
    candidate: makeCandidate({ bestOdds: undefined }),
  });
  assert.equal(result.estimatedProbability, 0.5);
  assert.equal(result.evidenceStrength, 0.16);
  assert.equal(result.hasCompleteStatisticalData, false);
  assert.equal(result.poissonMatrix, undefined);
  assert.equal(result.alternativeOptions.length, 0);
  assert.ok(result.risks.some((risk) => /no match-specific team statistics/i.test(risk)));
});

test('evaluateCandidateQuantitative uses sport-specific methodology and preserves source-confidence independence', () => {
  const richResearch = {
    fixtureKey: '2026-12-03::football::homefc::awayfc',
    providersQueried: ['Football-Data.org', 'The Odds API'],
    standingsContext: {
      provider: 'Football-Data.org',
      competitionName: 'Premier League',
      homeRank: 4,
      homePlayed: 14,
      homePoints: 27,
      homeGoalsForPerGame: 1.9,
      homeGoalsAgainstPerGame: 1.0,
      homeSiteGoalsForPerGame: 2.1,
      homeSiteGoalsAgainstPerGame: 0.8,
      awayRank: 11,
      awayPlayed: 14,
      awayPoints: 18,
      awayGoalsForPerGame: 1.2,
      awayGoalsAgainstPerGame: 1.4,
      awaySiteGoalsForPerGame: 1.0,
      awaySiteGoalsAgainstPerGame: 1.6,
    },
    bookmakerConsensus: {
      bookmakerCount: 6,
      avgHomeOdds: 1.95,
      avgDrawOdds: 3.5,
      avgAwayOdds: 3.9,
      fairHomeProb: 0.488,
      fairDrawProb: 0.271,
      fairAwayProb: 0.241,
    },
    notes: ['Standings & odds loaded'],
  };

  const fb = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      mergedContext: {
        criteriaNotes: [],
        homeForm: ['W', 'W', 'D', 'W', 'W'],
        awayForm: ['L', 'D', 'L', 'W', 'L'],
      },
    }),
    research: richResearch,
  });

  assert.match(fb.methodology, /Dixon-Coles|Poisson/i);
  assert.ok(fb.poissonMatrix !== undefined);
  assert.ok(fb.alternativeOptions.length >= 6);
  assert.ok(fb.evidenceStrength >= 0.50);
  assert.equal(fb.hasCompleteStatisticalData, true);
  assert.equal(fb.hasMarketModelCoverage, true);

  const unmodelledFootballMarket = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      market: 'Win Either Half',
      selection: 'HomeFC to Win Either Half',
      bestOdds: 1.45,
    }),
    research: richResearch,
  });
  assert.equal(unmodelledFootballMarket.hasMarketModelCoverage, false);
  assert.equal(unmodelledFootballMarket.estimatedProbability, 0.5);
  assert.equal(unmodelledFootballMarket.hasCompleteStatisticalData, false);

  // Source-confidence & multi-website agreement MUST NOT inflate or alter BetPulse probability or evidence
  const highHypeMultiSource = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sourceIds: ['everydaywinningtips', 'bet360prediction'],
      sourceNames: ['Everyday Winning Tips', 'Bet360 Prediction'],
      sourceAttributions: [
        {
          sourceId: 'everydaywinningtips',
          sourceName: 'Everyday Winning Tips',
          sectionName: 'Home Wins',
          sectionUrl: 'https://example.com',
          originalSelection: '1',
          originalMarket: 'Match Winner',
          odds: 2.15,
          sourceConfidence: '99%',
          sourceWinProb: 0.99,
        },
        {
          sourceId: 'bet360prediction',
          sourceName: 'Bet360 Prediction',
          sectionName: 'Bankers',
          sectionUrl: 'https://example.com/2',
          originalSelection: '1',
          originalMarket: 'Match Winner',
          odds: 2.15,
          sourceConfidence: '100% SURE',
          sourceWinProb: 0.98,
        },
      ],
      mergedContext: {
        criteriaNotes: [],
        homeForm: ['W', 'W', 'D', 'W', 'W'],
        awayForm: ['L', 'D', 'L', 'W', 'L'],
      },
    }),
    research: richResearch,
  });

  const lowHypeSingleSource = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sourceIds: ['everydaywinningtips'],
      sourceNames: ['Everyday Winning Tips'],
      sourceAttributions: [
        {
          sourceId: 'everydaywinningtips',
          sourceName: 'Everyday Winning Tips',
          sectionName: 'Home Wins',
          sectionUrl: 'https://example.com',
          originalSelection: '1',
          originalMarket: 'Match Winner',
          odds: 2.15,
          sourceConfidence: 'Low (30%)',
          sourceWinProb: 0.3,
        },
      ],
      mergedContext: {
        criteriaNotes: [],
        homeForm: ['W', 'W', 'D', 'W', 'W'],
        awayForm: ['L', 'D', 'L', 'W', 'L'],
      },
    }),
    research: richResearch,
  });

  assert.equal(highHypeMultiSource.estimatedProbability, lowHypeSingleSource.estimatedProbability);
  assert.equal(highHypeMultiSource.evidenceStrength, lowHypeSingleSource.evidenceStrength);

  // Sport-specific non-football models remain strictly isolated from Football Poisson matrix
  const bball = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Basketball',
      market: 'Over 218.5 Points',
      selection: 'Over 218.5 Points',
      bestOdds: 1.88,
    }),
  });
  assert.match(bball.methodology, /Basketball/i);
  assert.equal(bball.poissonMatrix, undefined);

  const nbaRated = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Basketball',
      competition: 'USA: NBA',
      fixture: 'Boston Celtics vs Detroit Pistons',
      homeTeam: 'Boston Celtics',
      awayTeam: 'Detroit Pistons',
      market: 'Match Winner',
      selection: 'Boston Celtics Win (1)',
      bestOdds: 1.28,
    }),
    research: {
      fixtureKey: '2099-12-03::basketball::boston::detroit',
      providersQueried: ['ESPN public endpoints (unofficial)'],
      eventVerification: { provider: 'ESPN public endpoints (unofficial)', status: 'STATUS_SCHEDULED', competitionName: 'NBA' },
      standingsContext: {
        provider: 'ESPN public endpoints (unofficial)',
        competitionName: 'NBA',
        homeGoalsForPerGame: 121.4,
        homeGoalsAgainstPerGame: 108.2,
        awayGoalsForPerGame: 109.1,
        awayGoalsAgainstPerGame: 117.5,
      },
      notes: ['ESPN (NBA): Boston vs Detroit'],
    },
  });
  assert.equal(nbaRated.hasCompleteStatisticalData, false, 'basic scoring rates without verified recent form are not a complete profile');
  assert.ok(nbaRated.estimatedProbability > 0.7);

  const tennis = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Tennis',
      market: 'Match Winner',
      selection: 'Alcaraz Win (1)',
      bestOdds: 1.45,
    }),
  });
  assert.match(tennis.methodology, /Not Yet Validated/i);
  assert.equal(tennis.hasMarketModelCoverage, false);
  assert.equal(tennis.estimatedProbability, 0.5);
  assert.equal(tennis.poissonMatrix, undefined);

  const hockey = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Ice Hockey',
      market: 'Match Winner',
      selection: 'HomeFC Win (1)',
      bestOdds: 1.72,
    }),
  });
  assert.match(hockey.methodology, /Hockey/i);
  assert.equal(hockey.hasMarketModelCoverage, false);
  assert.equal(hockey.estimatedProbability, 0.5);
  assert.equal(hockey.poissonMatrix, undefined);

  // Missing statistical inputs & odds flags incomplete statistical data
  const bare = evaluateCandidateQuantitative({
    candidate: makeCandidate({ bestOdds: null }),
  });
  assert.equal(bare.hasCompleteStatisticalData, false);

  // Non-source markets in alternativeOptions must not fabricate synthetic odds
  const nonSourceOpts = fb.alternativeOptions.filter((o) => !o.isSourceProposed);
  assert.ok(nonSourceOpts.length > 0);
  assert.ok(nonSourceOpts.every((o) => o.odds === null));

  // Draw No Bet quantitative evaluation works directly from Poisson matrix
  const dnb = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      market: 'Draw No Bet',
      selection: 'HomeFC Draw No Bet',
      bestOdds: 1.55,
    }),
  });
  assert.ok(dnb.estimatedProbability > 0.4 && dnb.estimatedProbability < 0.9);
});

test('prediction-site form alone is not counted as independent statistical evidence', () => {
  const result = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      mergedContext: {
        criteriaNotes: [],
        homeForm: ['W', 'W', 'W', 'W', 'W'],
        awayForm: ['L', 'L', 'L', 'L', 'L'],
      },
    }),
  });

  assert.equal(result.estimatedProbability, 0.5);
  assert.equal(result.evidenceStrength, 0.16);
  assert.equal(result.hasCompleteStatisticalData, false);
  assert.equal(result.poissonMatrix, undefined);
});

test('sports without a validated independent model stay neutral and below the publication evidence floor', () => {
  const result = evaluateCandidateQuantitative({
    candidate: makeCandidate({ sport: 'Volleyball', bestOdds: 1.25 }),
    research: {
      fixtureKey: '2026-12-03::volleyball::homefc::awayfc',
      providersQueried: ['Fixture verification only'],
      eventVerification: { provider: 'Fixture verification only', status: 'SCHEDULED' },
      standingsContext: {
        provider: 'Fixture verification only',
        competitionName: 'National League',
        homeGoalsForPerGame: 3.1,
        homeGoalsAgainstPerGame: 1.2,
        awayGoalsForPerGame: 2.7,
        awayGoalsAgainstPerGame: 1.5,
      },
      notes: [],
    },
  });

  assert.equal(result.estimatedProbability, 0.5);
  assert.equal(result.evidenceStrength, 0.16);
  assert.equal(result.hasCompleteStatisticalData, false);
  assert.match(result.methodology, /Not Yet Validated/i);
});


test('prediction-site 1X2 percentages cannot change BetPulse model probability', () => {
  const research = {
    fixtureKey: '2026-12-03::football::homefc::awayfc',
    providersQueried: ['Football-Data.org'],
    eventVerification: { provider: 'Football-Data.org', status: 'SCHEDULED' },
    standingsContext: {
      provider: 'Football-Data.org',
      competitionName: 'England: Premier League',
      homeGoalsForPerGame: 1.9,
      homeGoalsAgainstPerGame: 0.9,
      awayGoalsForPerGame: 1.1,
      awayGoalsAgainstPerGame: 1.6,
      homePlayed: 10,
      awayPlayed: 10,
      homePoints: 22,
      awayPoints: 12,
    },
    notes: [],
  } as any;
  const sourceA = evaluateCandidateQuantitative({
    candidate: makeCandidate({ mergedContext: { criteriaNotes: [], probabilities1X2: { home: 0.9, draw: 0.05, away: 0.05 } } }),
    research,
  });
  const sourceB = evaluateCandidateQuantitative({
    candidate: makeCandidate({ mergedContext: { criteriaNotes: [], probabilities1X2: { home: 0.05, draw: 0.05, away: 0.9 } } }),
    research,
  });
  assert.equal(sourceA.estimatedProbability, sourceB.estimatedProbability);

  const baseline = evaluateCandidateQuantitative({ candidate: makeCandidate(), research });
  assert.equal(baseline.estimatedProbability, sourceA.estimatedProbability);
});

test('unsupported football markets and unvalidated sports are never marked model-covered', () => {
  const unsupportedFootball = evaluateCandidateQuantitative({
    candidate: makeCandidate({ market: 'Result & Total Goals', selection: 'HomeFC Win & Over 4.5', bestOdds: 1.25 }),
  });
  assert.equal(unsupportedFootball.hasMarketModelCoverage, false);
  assert.equal(unsupportedFootball.estimatedProbability, 0.5);

  const unknownSport = evaluateCandidateQuantitative({ candidate: makeCandidate({ sport: 'Unknown' }) });
  assert.equal(unknownSport.hasMarketModelCoverage, false);
  assert.equal(unknownSport.estimatedProbability, 0.5);
  assert.equal(unknownSport.modelEvaluation.modelProbability, null);
});

test('Football Correct Score uses calibrated Dixon-Coles scoreline matrix (no synthetic 0.24) and stays TESTED', () => {
  const m = computeFootballPoissonMatrix(1.65, 1.15);
  const gridSum = Object.values(m.scorelineProbabilities).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(gridSum - 1) < 1e-4, `Scoreline grid sum ${gridSum} must equal 1.0`);

  const research = {
    fixtureKey: '2026-12-03::football::homefc::awayfc',
    fetchedAt: '2026-12-03T06:55:00.000Z',
    providersQueried: ['Football-Data.org'],
    eventVerification: { provider: 'Football-Data.org', status: 'SCHEDULED' },
    standingsContext: {
      provider: 'Football-Data.org',
      competitionName: 'Premier League',
      homeGoalsForPerGame: 1.8,
      homeGoalsAgainstPerGame: 0.9,
      awayGoalsForPerGame: 1.0,
      awayGoalsAgainstPerGame: 1.5,
      homePlayed: 14,
      awayPlayed: 14,
      homePoints: 28,
      awayPoints: 16,
    },
    notes: ['Standings loaded'],
  };

  const cs10 = evaluateCandidateQuantitative({
    candidate: makeCandidate({ market: 'Correct Score', selection: '1-0', bestOdds: 7.5 }),
    research,
  });
  assert.equal(cs10.validationStatus, 'TESTED');
  assert.equal(cs10.isModelValidated, false);
  assert.equal(cs10.hasMarketModelCoverage, false);
  assert.ok(cs10.modelEvaluation.modelProbability !== null);
  assert.notEqual(cs10.modelEvaluation.modelProbability, 0.24);
  assert.ok(
    cs10.modelEvaluation.modelProbability! > 0.04 && cs10.modelEvaluation.modelProbability! < 0.2,
    `Expected realistic 1-0 Dixon-Coles probability, got ${cs10.modelEvaluation.modelProbability}`
  );
  assert.equal(cs10.modelEvaluation.dataFreshness.isFresh, true);
  assert.equal(cs10.modelEvaluation.settlementSupport, 'SUPPORTED');

  // Without empirical team stats, Correct Score stays null (no generic prior fabricated)
  const csNoStats = evaluateCandidateQuantitative({
    candidate: makeCandidate({ market: 'Correct Score', selection: '2-1', bestOdds: 8.5 }),
  });
  assert.equal(csNoStats.modelEvaluation.modelProbability, null);
  assert.equal(csNoStats.modelEvaluation.dataQuality, 'MISSING');
});

test('modelEvaluation keeps source, bookmaker, and model probabilities separate and excludes G League / Badminton', () => {
  const gLeague = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Basketball',
      competition: 'NBA G League',
      fixture: 'South Bay vs Santa Cruz',
      homeTeam: 'South Bay',
      awayTeam: 'Santa Cruz',
      market: 'Match Winner',
      selection: 'South Bay Win (1)',
      bestOdds: 1.65,
    }),
  });
  assert.equal(gLeague.isModelValidated, false);
  assert.equal(gLeague.validationStatus, 'SOURCE_ONLY');
  assert.equal(gLeague.modelEvaluation.modelProbability, null);
  assert.equal(gLeague.modelEvaluation.sourcePublishedProbability, 0.55);
  assert.ok(gLeague.modelEvaluation.bookmakerImpliedProbability !== null);

  const badminton = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Badminton',
      competition: 'BWF World Tour',
      fixture: 'Player A vs Player B',
      homeTeam: 'Player A',
      awayTeam: 'Player B',
      market: 'Match Winner',
      selection: 'Player A Win (1)',
      bestOdds: 1.5,
    }),
  });
  assert.equal(badminton.validationStatus, 'UNSUPPORTED');
  assert.equal(badminton.isModelValidated, false);
  assert.equal(badminton.modelEvaluation.modelProbability, null);
});

