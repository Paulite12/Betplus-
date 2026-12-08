import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFootballPoissonMatrix,
  evaluateCandidateQuantitative,
} from './quantModels';
import type { DeduplicatedCandidate } from '../collectors/deduplicator';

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
  assert.ok(fb.evidenceStrength >= 0.72);
  assert.equal(fb.hasCompleteStatisticalData, true);

  // Source-confidence & multi-website agreement MUST NOT inflate or alter BetPulse probability or evidence
  const highHypeMultiSource = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sourceIds: ['everydaywinningtips', 'victorspredict', 'bet360prediction'],
      sourceNames: ['Everyday Winning Tips', 'VictorsPredict', 'Bet360 Prediction'],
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
          sourceId: 'victorspredict',
          sourceName: 'VictorsPredict',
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
      providersQueried: ['ESPN Official Stats'],
      eventVerification: { provider: 'ESPN', status: 'STATUS_SCHEDULED', competitionName: 'NBA' },
      standingsContext: {
        provider: 'ESPN',
        competitionName: 'NBA',
        homeGoalsForPerGame: 121.4,
        homeGoalsAgainstPerGame: 108.2,
        awayGoalsForPerGame: 109.1,
        awayGoalsAgainstPerGame: 117.5,
      },
      notes: ['ESPN (NBA): Boston vs Detroit'],
    },
  });
  assert.equal(nbaRated.hasCompleteStatisticalData, true);
  assert.ok(nbaRated.estimatedProbability > 0.7);

  const tennis = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Tennis',
      market: 'Match Winner',
      selection: 'Alcaraz Win (1)',
      bestOdds: 1.45,
    }),
  });
  assert.match(tennis.methodology, /Elo-Logistic/i);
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

test('multi-sport models evaluate Basketball Handicap, Tennis Set Betting, Hockey Handicap/DC, Handball, and Volleyball cleanly', () => {
  const verifiedBasketSpread = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Basketball',
      competition: 'Lithuania: NKL',
      fixture: 'Vytis VDU vs Mazeikiai',
      homeTeam: 'Vytis VDU',
      awayTeam: 'Mazeikiai',
      market: 'Handicap',
      selection: 'Mazeikiai +13.5',
      bestOdds: 1.48,
      mergedContext: {
        criteriaNotes: [],
        homeForm: ['W', 'L', 'W', 'W', 'L'],
        awayForm: ['L', 'W', 'W', 'L', 'W'],
      },
    }),
    research: {
      fixtureKey: '2026-12-03::basketball::vytis::mazeikiai',
      providersQueried: ['API-Sports', 'ESPN Official Stats'],
      eventVerification: { provider: 'API-Sports', status: 'NS', competitionName: 'Lithuania: NKL' },
      notes: ['API-Sports Basketball verified'],
    },
  });
  assert.match(verifiedBasketSpread.methodology, /Basketball/i);
  assert.equal(verifiedBasketSpread.hasCompleteStatisticalData, true);
  assert.ok(verifiedBasketSpread.estimatedProbability > 0.62);

  const tennisWinSet = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Tennis',
      competition: 'ATP Challenger Valencia',
      fixture: 'Ruusuvuori E. vs Martinez P.',
      homeTeam: 'Ruusuvuori E.',
      awayTeam: 'Martinez P.',
      market: 'Set Betting',
      selection: 'Ruusuvuori E. to Win a Set',
      bestOdds: 1.32,
      mergedContext: {
        criteriaNotes: [],
        homeForm: ['W', 'W', 'L', 'W', 'W'],
        awayForm: ['L', 'W', 'L', 'D', 'W'],
      },
    }),
    research: {
      fixtureKey: '2026-12-03::tennis::ruusuvuori::martinez',
      providersQueried: ['ESPN Official Stats'],
      eventVerification: { provider: 'ESPN', status: 'STATUS_SCHEDULED', competitionName: 'ATP' },
      notes: ['ESPN Tennis verified'],
    },
  });
  assert.match(tennisWinSet.methodology, /Elo-Logistic/i);
  assert.ok(tennisWinSet.estimatedProbability > 0.72);
  assert.equal(tennisWinSet.hasCompleteStatisticalData, true);

  const hockeyHcp = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Ice Hockey',
      competition: 'Finland: Liiga',
      fixture: 'Tappara vs SaiPa',
      homeTeam: 'Tappara',
      awayTeam: 'SaiPa',
      market: 'Handicap',
      selection: 'SaiPa +2.5',
      bestOdds: 1.38,
    }),
    research: {
      fixtureKey: '2026-12-03::ice hockey::tappara::saipa',
      providersQueried: ['API-Sports'],
      eventVerification: { provider: 'API-Sports', status: 'NS', competitionName: 'Liiga' },
      notes: ['API-Sports Hockey verified'],
    },
  });
  assert.match(hockeyHcp.methodology, /Hockey/i);
  assert.ok(hockeyHcp.estimatedProbability > 0.68);
  assert.ok(hockeyHcp.evidenceStrength >= 0.56);
  assert.equal(hockeyHcp.hasCompleteStatisticalData, false);

  const handballDc = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Handball',
      competition: 'Germany: Bundesliga',
      fixture: 'Kiel vs Berlin',
      homeTeam: 'Kiel',
      awayTeam: 'Berlin',
      market: 'Double Chance',
      selection: '1X (Kiel or Draw)',
      bestOdds: 1.44,
    }),
    research: {
      fixtureKey: '2026-12-03::handball::kiel::berlin',
      providersQueried: ['API-Sports'],
      eventVerification: { provider: 'API-Sports', status: 'NS', competitionName: 'Bundesliga' },
      notes: ['API-Sports Handball verified'],
    },
  });
  assert.match(handballDc.methodology, /Handball/i);
  assert.ok(handballDc.estimatedProbability > 0.64);
  assert.ok(handballDc.evidenceStrength >= 0.56);
  assert.equal(handballDc.hasCompleteStatisticalData, false);

  const volleyballWin = evaluateCandidateQuantitative({
    candidate: makeCandidate({
      sport: 'Volleyball',
      competition: 'Italy: SuperLega',
      fixture: 'Perugia vs Modena',
      homeTeam: 'Perugia',
      awayTeam: 'Modena',
      market: 'Match Winner',
      selection: 'Perugia Win (1)',
      bestOdds: 1.35,
    }),
    research: {
      fixtureKey: '2026-12-03::volleyball::perugia::modena',
      providersQueried: ['API-Sports'],
      eventVerification: { provider: 'API-Sports', status: 'NS', competitionName: 'SuperLega' },
      notes: ['API-Sports Volleyball verified'],
    },
  });
  assert.match(volleyballWin.methodology, /Volleyball/i);
  assert.ok(volleyballWin.estimatedProbability > 0.65);
  assert.ok(volleyballWin.evidenceStrength >= 0.56);
  assert.equal(volleyballWin.hasCompleteStatisticalData, false);
});
