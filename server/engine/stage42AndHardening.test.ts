import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  NON_FOOTBALL_SOURCE_AUDIT,
  buildExperimentalNonFootballAssessment,
  getNonFootballResearchOverview,
  runWalkForwardEloBacktest,
} from './nonFootballResearch';
import {
  invalidateSourceCalibrationCache,
  loadCachedSourceCalibrationTable,
  registerCalibrationInvalidationListener,
  type CalibrationInputRow,
} from './sourceCalibration';
import { getAdminAuthFailure } from '../adminAuth';

describe('Stage 4.2 non-football zero-odds research & hardening', () => {
  it('runs chronological zero-odds walk-forward Elo and supports optional de-vigged baseline', () => {
    const matches = [
      // Team A dominates both home & away; Team B beats Team C both home & away
      { date: '2026-01-01', homeId: 'A', awayId: 'C', homeScore: 2, awayScore: 0 },
      { date: '2026-01-02', homeId: 'C', awayId: 'A', homeScore: 0, awayScore: 2 },
      { date: '2026-01-03', homeId: 'A', awayId: 'B', homeScore: 2, awayScore: 0 },
      { date: '2026-01-04', homeId: 'B', awayId: 'A', homeScore: 0, awayScore: 2 },
      { date: '2026-01-05', homeId: 'B', awayId: 'C', homeScore: 2, awayScore: 1 },
      { date: '2026-01-06', homeId: 'C', awayId: 'B', homeScore: 1, awayScore: 2 },
      { date: '2026-01-07', homeId: 'A', awayId: 'C', homeScore: 2, awayScore: 0 },
      { date: '2026-01-08', homeId: 'C', awayId: 'A', homeScore: 0, awayScore: 2 },
      { date: '2026-01-09', homeId: 'A', awayId: 'B', homeScore: 2, awayScore: 0 },
      { date: '2026-01-10', homeId: 'B', awayId: 'A', homeScore: 0, awayScore: 2 },
      { date: '2026-01-11', homeId: 'B', awayId: 'C', homeScore: 2, awayScore: 1 },
      { date: '2026-01-12', homeId: 'C', awayId: 'B', homeScore: 1, awayScore: 2 },
      { date: '2026-01-13', homeId: 'A', awayId: 'C', homeScore: 2, awayScore: 0 },
      { date: '2026-01-14', homeId: 'C', awayId: 'A', homeScore: 0, awayScore: 2 },
      { date: '2026-01-15', homeId: 'B', awayId: 'A', homeScore: 0, awayScore: 2 },
      { date: '2026-01-16', homeId: 'C', awayId: 'B', homeScore: 1, awayScore: 2 },
    ];
    const withoutOdds = runWalkForwardEloBacktest(matches, { burnInGames: 2 });
    assert.ok(withoutOdds.sampleSize > 0);
    assert.ok(withoutOdds.hitRate > 0.7);
    assert.ok(withoutOdds.brierScore < withoutOdds.baselineBrier);
    assert.equal(withoutOdds.deViggedBaselineAvailable, false);
    assert.equal(withoutOdds.deViggedBaselineBrier, null);

    const withOdds = runWalkForwardEloBacktest(matches, {
      burnInGames: 2,
      deViggedHomeProb: matches.map(() => 0.55),
    });
    assert.equal(withOdds.deViggedBaselineAvailable, true);
    assert.ok(withOdds.deViggedBaselineBrier !== null);
    assert.ok(withOdds.skillVsDeVigged !== null);
  });

  it('labels verified-source leagues as Experimental (not validated) and unverified leagues as source-only without altering Football or eligibility', () => {
    const football = buildExperimentalNonFootballAssessment({
      sport: 'Football',
      competition: 'England: Premier League',
      market: '1X2',
      decision: 'PUBLISHED',
      tier: 'TIER_A',
    });
    assert.equal(football, null);

    const challenger = buildExperimentalNonFootballAssessment({
      sport: 'Tennis',
      competition: 'CHALLENGER MEN - SINGLES: Guanzate',
      market: 'Match Winner',
      decision: 'SOURCE_ONLY',
      tier: 'TIER_C',
    });
    assert.ok(challenger);
    assert.equal(challenger.badge, 'Experimental (not validated)');
    assert.equal(challenger.usesOdds, false);
    assert.equal(challenger.hasIndependentData, true);
    assert.ok(challenger.backtest && challenger.backtest.sampleSize > 1000);
    assert.ok(challenger.evidenceFor.length > 0);
    assert.ok(challenger.evidenceAgainst.length > 0);
    assert.ok(challenger.ineligibleReason.length > 0);

    const itfMen = buildExperimentalNonFootballAssessment({
      sport: 'Tennis',
      competition: 'ITF MEN - SINGLES: M25 Punta Cana 3',
      market: 'Match Winner',
      decision: 'SOURCE_ONLY',
      tier: 'TIER_C',
    });
    assert.ok(itfMen);
    assert.equal(itfMen.badge, 'Experimental (not validated)');

    const acb = buildExperimentalNonFootballAssessment({
      sport: 'Basketball',
      competition: 'Spain: ACB',
      market: 'Match Winner',
      decision: 'SOURCE_ONLY',
      tier: 'TIER_C',
    });
    assert.ok(acb);
    assert.equal(acb.badge, 'No independent data: source-only');
    assert.equal(acb.hasIndependentData, false);
    assert.ok(acb.missingDataReason && acb.missingDataReason.length > 0);

    const khl = buildExperimentalNonFootballAssessment({
      sport: 'Ice Hockey',
      competition: 'Russia: KHL',
      market: '1X2',
      decision: 'SOURCE_ONLY',
      tier: 'TIER_C',
    });
    assert.ok(khl);
    assert.equal(khl.badge, 'No independent data: source-only');

    const itfWomen = buildExperimentalNonFootballAssessment({
      sport: 'Tennis',
      competition: 'ITF WOMEN - SINGLES: W15 Monastir 36',
      market: 'Match Winner',
      decision: 'SOURCE_ONLY',
      tier: 'TIER_C',
    });
    assert.ok(itfWomen);
    assert.equal(itfWomen.badge, 'No independent data: source-only');
  });

  it('covers all requested non-football leagues in the source audit overview', () => {
    const overview = getNonFootballResearchOverview();
    const labels = NON_FOOTBALL_SOURCE_AUDIT.map((r) => r.league.toLowerCase());
    for (const required of ['atp', 'wta', 'challenger', 'itf', 'euroleague', 'acb', 'bbl', 'cba', 'khl', 'del2', 'swiss']) {
      assert.ok(
        labels.some((l) => l.includes(required)),
        `Expected source audit to include league matching "${required}"`
      );
    }
    assert.ok(overview.sources.length >= 12);
    assert.ok(overview.sources.every((s) => s.coverage && s.recency && s.terms && s.missingForValidation));
  });

  it('caches calibration table and fires invalidation listeners', async () => {
    let calls = 0;
    let listenerFired = 0;
    let active = true;
    registerCalibrationInvalidationListener(() => {
      if (active) listenerFired += 1;
    });
    try {
      invalidateSourceCalibrationCache();
      listenerFired = 0;
      const sampleRows: CalibrationInputRow[] = [
        {
          sourceIds: ['everydaywinningtips'],
          sport: 'Football',
          competition: 'England: Premier League',
          market: '1X2',
          ourSelection: 'Home Win',
          odds: 1.85,
          status: 'WON',
          settledAt: '2026-12-20T20:00:00.000Z',
        },
      ];
      const loader = async () => {
        calls += 1;
        return sampleRows;
      };
      const first = await loadCachedSourceCalibrationTable(loader, { ttlMs: 60_000 });
      const second = await loadCachedSourceCalibrationTable(loader, { ttlMs: 60_000 });
      assert.equal(calls, 1);
      assert.equal(first, second);

      invalidateSourceCalibrationCache();
      assert.equal(listenerFired, 1);
      await loadCachedSourceCalibrationTable(loader, { ttlMs: 60_000 });
      assert.equal(calls, 2);
    } finally {
      active = false;
    }
  });

  it('guards /api/diagnostics/calibration-segments behind requireAdminIfConfigured and enforces admin passcode', () => {
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    const idx = serverSrc.indexOf("'/api/diagnostics/calibration-segments'");
    assert.ok(idx !== -1, 'Expected /api/diagnostics/calibration-segments route');
    const snippet = serverSrc.slice(idx, idx + 120);
    assert.ok(
      snippet.includes('requireAdminIfConfigured'),
      'Expected /api/diagnostics/calibration-segments to require admin auth'
    );
    // Ensure unconditional getSettledPredictionsForCalibration() is no longer placed in Promise.all
    const handlerEnd = serverSrc.indexOf("'/api/admin/backfill-history'", idx);
    const handlerBody = serverSrc.slice(idx, handlerEnd);
    assert.ok(
      handlerBody.includes('loadCachedSourceCalibrationTable('),
      'Expected handler to use loadCachedSourceCalibrationTable'
    );

    assert.equal(
      getAdminAuthFailure({
        configuredPasscode: 'secret123',
        providedPasscode: undefined,
        nodeEnv: 'production',
      }),
      'INVALID'
    );
    assert.equal(
      getAdminAuthFailure({
        configuredPasscode: 'secret123',
        providedPasscode: 'secret123',
        nodeEnv: 'production',
      }),
      null
    );
  });
});
