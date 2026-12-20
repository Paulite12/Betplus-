import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSourceCalibrationTable,
  evaluateSourceCalibratedTierB,
  getTopCalibrationSegments,
  normalQuantile,
  resolveMultipleComparisonZ,
  type CalibrationInputRow,
} from './sourceCalibration';
import {
  LEAGUE_RESULTS_PROVIDER_MATRIX,
  parseOpenLigaDbHockeyMatches,
} from './resultsTracker';
import { getGeminiHealthStatus, verifyGeminiModelAtStartup } from './analyzer';

function buildChronologicalRows(params: {
  sourceId?: string;
  sport?: string;
  competition?: string;
  market?: string;
  odds?: number;
  pattern: Array<'WON' | 'LOST'>;
  isBackfilled?: boolean;
}): CalibrationInputRow[] {
  return params.pattern.map((status, idx) => {
    const day = String(idx + 1).padStart(2, '0');
    return {
      sourceIds: [params.sourceId ?? 'everydaywinningtips'] as CalibrationInputRow['sourceIds'],
      sport: params.sport ?? 'Basketball',
      competition: params.competition ?? 'Europe: EuroLeague',
      market: params.market ?? 'Match Winner',
      ourSelection: 'Home Win',
      odds: params.odds ?? 1.85,
      status,
      settledAt: `2026-11-${day}T21:00:00.000Z`,
      dateKey: `2026-11-${day}`,
      isBackfilled: params.isBackfilled ?? false,
    };
  });
}

test('multiple-comparison Bonferroni z tightens lower bound as testable segments M increase', () => {
  assert.ok(Math.abs(normalQuantile(0.975) - 1.96) < 0.005);
  const z1 = resolveMultipleComparisonZ(1);
  const z10 = resolveMultipleComparisonZ(10);
  const z25 = resolveMultipleComparisonZ(25);
  assert.equal(z1, 1.96);
  assert.ok(z10 > z1 + 0.7, `expected z(M=10)=${z10} > z(1)+0.7`);
  assert.ok(z25 > z10, `expected z(M=25)=${z25} > z(10)`);

  // Target segment: 21/30 wins (70%) at odds 1.85
  const pattern30: Array<'WON' | 'LOST'> = [
    ...Array<'WON'>(21).fill('WON'),
    ...Array<'LOST'>(9).fill('LOST'),
  ];
  const singleRows = buildChronologicalRows({
    competition: 'Europe: EuroLeague',
    pattern: pattern30,
    odds: 1.85,
  });
  // Add 14 other distinct testable segments (2 sources x 4 odds bands x 2 markets = 16 -> slice 14) so M = 15
  const manyRows = [...singleRows];
  const combos: Array<{ sourceId: string; market: string; odds: number; competition: string }> = [
    { sourceId: 'everydaywinningtips', market: 'Match Result (1X2)', odds: 1.3, competition: 'England: Premier League' },
    { sourceId: 'everydaywinningtips', market: 'Match Result (1X2)', odds: 1.85, competition: 'England: Premier League' },
    { sourceId: 'everydaywinningtips', market: 'Match Result (1X2)', odds: 2.4, competition: 'England: Premier League' },
    { sourceId: 'everydaywinningtips', market: 'Match Result (1X2)', odds: 3.4, competition: 'England: Premier League' },
    { sourceId: 'everydaywinningtips', market: 'Double Chance', odds: 1.3, competition: 'England: Premier League' },
    { sourceId: 'everydaywinningtips', market: 'Double Chance', odds: 1.85, competition: 'England: Premier League' },
    { sourceId: 'everydaywinningtips', market: 'Over/Under 2.5 Goals', odds: 1.85, competition: 'England: Premier League' },
    { sourceId: 'bet360prediction', market: 'Match Result (1X2)', odds: 1.3, competition: 'England: Premier League' },
    { sourceId: 'bet360prediction', market: 'Match Result (1X2)', odds: 1.85, competition: 'England: Premier League' },
    { sourceId: 'bet360prediction', market: 'Match Result (1X2)', odds: 2.4, competition: 'England: Premier League' },
    { sourceId: 'bet360prediction', market: 'Match Result (1X2)', odds: 3.4, competition: 'England: Premier League' },
    { sourceId: 'bet360prediction', market: 'Double Chance', odds: 1.3, competition: 'England: Premier League' },
    { sourceId: 'bet360prediction', market: 'Double Chance', odds: 1.85, competition: 'England: Premier League' },
    { sourceId: 'bet360prediction', market: 'Over/Under 2.5 Goals', odds: 1.85, competition: 'England: Premier League' },
  ];
  for (const c of combos) {
    manyRows.push(
      ...buildChronologicalRows({
        sourceId: c.sourceId,
        sport: 'Football',
        competition: c.competition,
        market: c.market,
        odds: c.odds,
        pattern: [...Array<'WON'>(13).fill('WON'), ...Array<'LOST'>(12).fill('LOST')],
      })
    );
  }

  const singleEst = evaluateSourceCalibratedTierB({
    sourceIds: ['everydaywinningtips'],
    sport: 'Basketball',
    competition: 'Europe: EuroLeague',
    market: 'Match Winner',
    selection: 'Home Win',
    odds: 1.85,
    calibrationTable: buildSourceCalibrationTable(singleRows),
  })!;
  const multiEst = evaluateSourceCalibratedTierB({
    sourceIds: ['everydaywinningtips'],
    sport: 'Basketball',
    competition: 'Europe: EuroLeague',
    market: 'Match Winner',
    selection: 'Home Win',
    odds: 1.85,
    calibrationTable: buildSourceCalibrationTable(manyRows),
  })!;

  assert.equal(singleEst.multipleComparisonsM, 1);
  assert.equal(multiEst.multipleComparisonsM, 15);
  assert.ok(multiEst.zCritical > singleEst.zCritical);
  assert.ok(
    multiEst.adjustedCiLow < singleEst.adjustedCiLow,
    `adjustedCiLow must tighten under M=15 (${multiEst.adjustedCiLow} vs ${singleEst.adjustedCiLow})`
  );
  assert.equal(multiEst.ciLow, multiEst.adjustedCiLow);
});

test('partial pooling shrinks strong small league slice toward weaker parent source x sport x marketFamily rate', () => {
  const strongChild = buildChronologicalRows({
    competition: 'Europe: EuroLeague',
    odds: 1.85,
    pattern: [...Array<'WON'>(24).fill('WON'), ...Array<'LOST'>(4).fill('LOST')],
  });
  // Two weak sibling leagues drive parent pool rate below priorDeVig (50.8%) -> (24+5+5)/(28+30+30) = 38.6%
  const weakSiblingA = buildChronologicalRows({
    competition: 'Spain: ACB',
    odds: 1.85,
    pattern: [...Array<'WON'>(5).fill('WON'), ...Array<'LOST'>(25).fill('LOST')],
  });
  const weakSiblingB = buildChronologicalRows({
    competition: 'Germany: BBL',
    odds: 1.85,
    pattern: [...Array<'WON'>(5).fill('WON'), ...Array<'LOST'>(25).fill('LOST')],
  });

  const withoutParent = evaluateSourceCalibratedTierB({
    sourceIds: ['everydaywinningtips'],
    sport: 'Basketball',
    competition: 'Europe: EuroLeague',
    market: 'Match Winner',
    selection: 'Home Win',
    odds: 1.85,
    calibrationTable: buildSourceCalibrationTable(strongChild),
  })!;
  const withParent = evaluateSourceCalibratedTierB({
    sourceIds: ['everydaywinningtips'],
    sport: 'Basketball',
    competition: 'Europe: EuroLeague',
    market: 'Match Winner',
    selection: 'Home Win',
    odds: 1.85,
    calibrationTable: buildSourceCalibrationTable([...strongChild, ...weakSiblingA, ...weakSiblingB]),
  })!;

  assert.ok(withParent.parentSampleSize > withoutParent.parentSampleSize);
  assert.ok((withParent.parentPoolRate ?? 1) < withParent.priorDeVigProbability);
  assert.ok(
    withParent.posteriorMean < withoutParent.posteriorMean,
    `partial pooling must pull posteriorMean down toward weaker parent (${withParent.posteriorMean} vs ${withoutParent.posteriorMean})`
  );
});

test('automatic forward-window demotion blocks a segment whose recent chronological results collapse', () => {
  // Overall 21/30 (70% wins) looks great in aggregate, BUT last 9 chronological results are 1W/8L
  const collapsedPattern: Array<'WON' | 'LOST'> = [
    ...Array<'WON'>(20).fill('WON'),
    'LOST',
    'LOST',
    'LOST',
    'LOST',
    'WON',
    'LOST',
    'LOST',
    'LOST',
    'LOST',
    'LOST',
  ];
  const table = buildSourceCalibrationTable(
    buildChronologicalRows({
      competition: 'Europe: EuroLeague',
      odds: 1.9,
      pattern: collapsedPattern,
      isBackfilled: true,
    })
  );

  const est = evaluateSourceCalibratedTierB({
    sourceIds: ['everydaywinningtips'],
    sport: 'Basketball',
    competition: 'Europe: EuroLeague',
    market: 'Match Winner',
    selection: 'Home Win',
    odds: 1.9,
    calibrationTable: table,
  })!;

  assert.equal(est.demoted, true);
  assert.equal(est.eligible, false);
  assert.equal(est.splitSamplePassed, false);
  assert.match(est.reason, /DEMOTED/i);
  assert.equal(est.backfilledCount, 30);

  const top = getTopCalibrationSegments(table, { limit: 10 });
  assert.equal(top.length, 1);
  assert.equal(top[0].sampleSize, 30);
  assert.equal(top[0].demoted, true);
  assert.equal(top[0].eligible, false);
  assert.equal(top[0].backfilledCount, 30);
  assert.ok(top[0].breakEvenProb !== null && Math.abs(top[0].breakEvenProb - 1 / 1.9) < 0.001);
});

test('parseOpenLigaDbHockeyMatches keeps only finished games with ODbL 1.0 attribution and detects overtime', () => {
  const parsed = parseOpenLigaDbHockeyMatches(
    [
      {
        matchID: 1,
        matchDateTimeUTC: '2026-12-18T18:30:00Z',
        matchIsFinished: true,
        team1: { teamName: 'Eisbären Berlin' },
        team2: { teamName: 'Nürnberg Ice Tigers' },
        matchResults: [
          { pointsTeam1: 1, pointsTeam2: 0, resultTypeID: 1, resultTypeKind: 'HalfTime' },
          { pointsTeam1: 4, pointsTeam2: 3, resultTypeID: 2, resultTypeKind: 'After90Minutes' },
        ],
        goals: [{ isOvertime: true }],
      },
      {
        matchID: 2,
        matchDateTimeUTC: '2026-12-18T19:00:00Z',
        matchIsFinished: false,
        team1: { teamName: 'Adler Mannheim' },
        team2: { teamName: 'Red Bull München' },
        matchResults: [{ pointsTeam1: 2, pointsTeam2: 2, resultTypeID: 1 }],
      },
    ],
    '2026-12-18',
    'del'
  );

  assert.equal(parsed.size, 1);
  const entry = Array.from(parsed.values())[0];
  assert.equal(entry.homeScore, 4);
  assert.equal(entry.awayScore, 3);
  assert.equal(entry.wentToOvertime, true);
  assert.equal(entry.scoreScope, 'FINAL_INCL_OVERTIME');
  assert.match(entry.provider, /OpenLigaDB DEL \(ODbL 1\.0\)/);

  // Confirm matrix honestly documents all 7 requested leagues
  const labels = LEAGUE_RESULTS_PROVIDER_MATRIX.map((l) => l.league).join(' | ');
  for (const required of ['ACB', 'BBL', 'CBA', 'EuroLeague', 'KHL', 'DEL2', 'Challenger']) {
    assert.ok(labels.includes(required), `Provider audit matrix missing ${required}`);
  }
});

test('verifyGeminiModelAtStartup marks GEMINI_ACTIVE when probe passes and TEMPLATE_FALLBACK when missing or failing', async () => {
  const missing = await verifyGeminiModelAtStartup({
    model: 'gemini-3.5-flash-lite',
    hasApiKey: false,
  });
  assert.equal(missing.mode, 'TEMPLATE_FALLBACK');
  assert.equal(missing.verified, false);

  const ok = await verifyGeminiModelAtStartup({
    model: 'gemini-3.5-flash-lite',
    hasApiKey: true,
    probeFn: async () => {},
  });
  assert.equal(ok.mode, 'GEMINI_ACTIVE');
  assert.equal(ok.verified, true);
  assert.equal(getGeminiHealthStatus().model, 'gemini-3.5-flash-lite');

  const broken = await verifyGeminiModelAtStartup({
    model: 'nonexistent-model-xyz',
    hasApiKey: true,
    probeFn: async () => {
      throw new Error('404 NOT_FOUND: Model not found');
    },
  });
  assert.equal(broken.mode, 'TEMPLATE_FALLBACK');
  assert.equal(broken.verified, false);
  assert.match(broken.reason, /404 NOT_FOUND/i);
});
