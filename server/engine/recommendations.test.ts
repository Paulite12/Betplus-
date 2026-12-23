import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSourceTrackRecordMap,
  computeSourceReturnAdjustment,
  resolvePredictionSourceTrackRecord,
  type SettledLiftInputRow,
} from './measuredLift';
import { shouldAutoBuildDeskAfterScan } from './supportedLane';
import {
  classifySportAndCompetition,
  summarizeUnknownCompetitions,
} from '../logic/sportClassification';
import { parseEspnTennisScoreboard } from './resultsTracker';

test('shouldAutoBuildDeskAfterScan runs on Supported-enabled days even when totalPublished is zero', () => {
  assert.equal(
    shouldAutoBuildDeskAfterScan({ totalPublished: 3, totalAnalyzed: 50, supportedLaneEnabled: false }),
    true
  );
  assert.equal(
    shouldAutoBuildDeskAfterScan({ totalPublished: 0, totalAnalyzed: 164, supportedLaneEnabled: true }),
    true
  );
  assert.equal(
    shouldAutoBuildDeskAfterScan({ totalPublished: 0, totalAnalyzed: 164, supportedLaneEnabled: false }),
    false
  );
  assert.equal(
    shouldAutoBuildDeskAfterScan({ totalPublished: 0, totalAnalyzed: 0, supportedLaneEnabled: true }),
    false
  );
});

test('source track record applies Bayesian shrinkage and bounded ranking adjustment', () => {
  const rows: SettledLiftInputRow[] = [];
  // bet360prediction: 70 wins, 30 losses @ 1.50 -> +5% raw ROI, n=100
  for (let i = 0; i < 100; i++) {
    rows.push({
      id: `b360-${i}`,
      sourceIds: ['bet360prediction'],
      decision: 'SOURCE_ONLY',
      estimatedProbability: 0.65,
      odds: 1.5,
      status: i < 70 ? 'WON' : 'LOST',
    });
  }
  // victorspredict: 20 wins, 20 losses @ 1.50 -> -25% raw ROI, n=40
  for (let i = 0; i < 40; i++) {
    rows.push({
      id: `vp-${i}`,
      sourceIds: ['victorspredict'],
      decision: 'SOURCE_ONLY',
      estimatedProbability: 0.6,
      odds: 1.5,
      status: i < 20 ? 'WON' : 'LOST',
    });
  }
  // tiny_src: 3 wins, 0 losses @ 3.0 -> tiny sample n=3 must NOT dominate
  for (let i = 0; i < 3; i++) {
    rows.push({
      id: `tiny-${i}`,
      sourceIds: ['tiny_src'],
      decision: 'SOURCE_ONLY',
      estimatedProbability: 0.5,
      odds: 3.0,
      status: 'WON',
    });
  }

  const map = buildSourceTrackRecordMap(rows);
  const b360 = map.get('bet360prediction')!;
  const vp = map.get('victorspredict')!;
  const tiny = map.get('tiny_src')!;

  assert.equal(b360.sampleSize, 100);
  assert.equal(b360.hitRate, 0.7);
  assert.ok(b360.roi! > 0.04 && b360.roi! < 0.06);
  assert.ok(b360.shrunkRoi > 0 && b360.shrunkRoi < b360.roi!);

  assert.ok(vp.roi! < -0.2);
  assert.ok(vp.shrunkRoi < 0 && vp.shrunkRoi > vp.roi!);

  // Small sample (<5) gets 0 ranking adjustment
  assert.equal(computeSourceReturnAdjustment(tiny), 0);
  // Bounded adjustment stays within ±3.5 E[return]/100 units
  assert.ok(computeSourceReturnAdjustment(b360) > 0);
  assert.ok(computeSourceReturnAdjustment(b360) <= 3.5);
  assert.ok(computeSourceReturnAdjustment(vp) < 0);
  assert.ok(computeSourceReturnAdjustment(vp) >= -3.5);

  // resolvePredictionSourceTrackRecord prefers trusted sample (>=10) over tiny_src
  const resolved = resolvePredictionSourceTrackRecord(['tiny_src', 'bet360prediction'], map);
  assert.equal(resolved?.sourceId, 'bet360prediction');
});

test('Greece: Elite League classifies as Basketball while EIHL Elite League remains Ice Hockey', () => {
  assert.equal(
    classifySportAndCompetition({ competition: 'Greece: Elite League' }).sport,
    'Basketball'
  );
  assert.equal(
    classifySportAndCompetition({ competition: 'Greek A2' }).sport,
    'Basketball'
  );
  assert.equal(
    classifySportAndCompetition({ competition: 'Elite League' }).sport,
    'Ice Hockey'
  );
  assert.equal(
    classifySportAndCompetition({ competition: 'United Kingdom: Elite League' }).sport,
    'Ice Hockey'
  );
});

test('summarizeUnknownCompetitions aggregates only unknown/ambiguous leagues descending', () => {
  const summary = summarizeUnknownCompetitions([
    { sport: 'Unknown', competition: 'Mystery League A', fixture: 'X vs Y' },
    { sport: 'Unknown', competition: 'Mystery League A', fixture: 'Z vs W' },
    { sport: 'Unknown', competition: 'Mystery Cup B', fixture: 'P vs Q' },
    { sport: 'Football', competition: 'Premier League', fixture: 'A vs B' },
  ]);
  assert.equal(summary.length, 2);
  assert.equal(summary[0].competition, 'Mystery League A');
  assert.equal(summary[0].count, 2);
  assert.equal(summary[1].competition, 'Mystery Cup B');
  assert.equal(summary[1].count, 1);
});

test('parseEspnTennisScoreboard emits completed date-matched singles in both orders and skips doubles/retirements', () => {
  const out = parseEspnTennisScoreboard(
    {
      events: [
        {
          name: 'Roland Garros',
          groupings: [
            {
              grouping: { displayName: "Men's Singles" },
              competitions: [
                {
                  date: '2025-06-08T13:00Z',
                  status: { type: { name: 'STATUS_FINAL', completed: true } },
                  competitors: [
                    {
                      homeAway: 'home',
                      winner: false,
                      athlete: { displayName: 'Jannik Sinner' },
                      linescores: [{ value: 6 }, { value: 7 }, { value: 4 }],
                    },
                    {
                      homeAway: 'away',
                      winner: true,
                      athlete: { displayName: 'Carlos Alcaraz' },
                      linescores: [{ value: 4 }, { value: 5 }, { value: 6 }],
                    },
                  ],
                },
                {
                  // Wrong date inside tournament bundle
                  date: '2025-06-01T10:00Z',
                  status: { type: { name: 'STATUS_FINAL', completed: true } },
                  competitors: [
                    { homeAway: 'home', winner: true, athlete: { displayName: 'Old A' }, linescores: [{ value: 6 }] },
                    { homeAway: 'away', winner: false, athlete: { displayName: 'Old B' }, linescores: [{ value: 2 }] },
                  ],
                },
                {
                  // Retired match should be skipped
                  date: '2025-06-08T15:00Z',
                  status: { type: { name: 'STATUS_RETIRED', completed: true } },
                  competitors: [
                    { homeAway: 'home', winner: true, athlete: { displayName: 'Ret A' }, linescores: [{ value: 3 }] },
                    { homeAway: 'away', winner: false, athlete: { displayName: 'Ret B' }, linescores: [{ value: 1 }] },
                  ],
                },
              ],
            },
            {
              grouping: { displayName: "Men's Doubles" },
              competitions: [
                {
                  date: '2025-06-08T11:00Z',
                  status: { type: { name: 'STATUS_FINAL', completed: true } },
                  competitors: [
                    { homeAway: 'home', winner: true, team: { displayName: 'Pair A' }, linescores: [{ value: 6 }] },
                    { homeAway: 'away', winner: false, team: { displayName: 'Pair B' }, linescores: [{ value: 4 }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    '2025-06-08',
    'ATP'
  );

  assert.equal(out.size, 2);
  const fwd = out.get('tennis::jannik sinner::carlos alcaraz');
  const rev = out.get('tennis::carlos alcaraz::jannik sinner');
  assert.equal(fwd?.eventState, 'FINISHED');
  assert.equal(fwd?.homeScore, 2);
  assert.equal(fwd?.awayScore, 1);
  assert.equal(rev?.homeScore, 1);
  assert.equal(rev?.awayScore, 2);
  assert.equal(out.get('tennis::old a::old b'), undefined);
  assert.equal(out.get('tennis::ret a::ret b'), undefined);
  assert.equal(out.get('tennis::pair a::pair b'), undefined);
});
