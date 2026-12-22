import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import type { BacktestMetricRow } from '../engine/backtestHarness';
import { setRuntimeValidationEvidence } from '../engine/validationRegistry';
import { setRuntimeMarketBlendRows, type MarketBlendFitRow } from '../engine/marketBlend';

/**
 * Installs synthetic TEST-ONLY de-vigged-passing validation and blend rows
 * so downstream unit tests (approval binding, snapshot expiry, EV gates, beam search,
 * custom tickets, settlement) can verify their invariants independently of the real
 * empirical backtestEvidence.json / marketBlendParams.json artifacts (where Stage 4.4
 * honestly holds 0/16 families at Tier A and w=0).
 *
 * NEVER import this helper from production code.
 */
export function enableSyntheticTierAForTests(): void {
  const nowIso = '2099-01-01T00:00:00.000Z';
  const rows: BacktestMetricRow[] = [
    { sport: 'Football', competitionGroup: 'Premier League & Top European Leagues', marketFamily: 'Match Result (1X2)', validationStatus: 'PRODUCTION_READY' },
    { sport: 'Football', competitionGroup: 'Premier League & Top European Leagues', marketFamily: 'Double Chance', validationStatus: 'PRODUCTION_READY' },
    { sport: 'Football', competitionGroup: 'Premier League & Top European Leagues', marketFamily: 'Total Goals O/U', validationStatus: 'VALIDATED' },
    { sport: 'Football', competitionGroup: 'Premier League & Top European Leagues', marketFamily: 'Draw No Bet', validationStatus: 'PRODUCTION_READY' },
    { sport: 'Football', competitionGroup: 'Premier League & Top European Leagues', marketFamily: 'Team Total', validationStatus: 'PRODUCTION_READY' },
    { sport: 'Football', competitionGroup: 'Premier League & Top European Leagues', marketFamily: 'Handicap', validationStatus: 'PRODUCTION_READY' },
    { sport: 'Football', competitionGroup: 'Premier League & Top European Leagues', marketFamily: 'Result & Total Goals', validationStatus: 'PRODUCTION_READY' },
    { sport: 'Basketball', competitionGroup: 'USA: NBA', marketFamily: 'Match Winner (incl. OT)', validationStatus: 'VALIDATED' },
    { sport: 'Basketball', competitionGroup: 'USA: NBA', marketFamily: 'Total Points O/U', validationStatus: 'VALIDATED' },
    { sport: 'Basketball', competitionGroup: 'USA: NBA', marketFamily: 'Handicap', validationStatus: 'VALIDATED' },
    { sport: 'Ice Hockey', competitionGroup: 'USA: NHL', marketFamily: 'Match Winner (incl. OT)', validationStatus: 'VALIDATED' },
    { sport: 'Ice Hockey', competitionGroup: 'USA: NHL', marketFamily: 'Match Result (1X2)', validationStatus: 'VALIDATED' },
  ].map((r) => ({
    sport: r.sport,
    competitionGroup: r.competitionGroup,
    marketFamily: r.marketFamily,
    modelVersion: ACTIVE_MODEL_VERSION,
    datasetSource: 'synthetic-unit-test-only',
    sampleSize: 500,
    brierScore: 0.195,
    logLoss: 0.56,
    ece: 0.02,
    baselineBrier: 0.24,
    deViggedBaselineBrier: 0.20,
    deViggedSampleSize: 500,
    skillVsDeVigged: 0.025,
    skillVsBaseline: 0.1875,
    validationStatus: r.validationStatus as BacktestMetricRow['validationStatus'],
    settlementConfirmed: true,
    evaluatedAt: nowIso,
    missingEvidenceSummary: 'Synthetic test fixture only.',
    calibrationBins: [],
  }));
  setRuntimeValidationEvidence(rows);

  const blends: MarketBlendFitRow[] = rows.map((r) => ({
    sport: r.sport,
    competitionGroup: r.competitionGroup,
    marketFamily: r.marketFamily,
    selectionSide: 'ALL',
    lineBucket: 'ALL',
    datasetSource: 'synthetic-unit-test-only',
    deViggedBaselineAvailable: true,
    sampleSize: 500,
    burnInSize: 100,
    oosSampleSize: 400,
    modelOnlyBrier: 0.195,
    marketOnlyBrier: 0.20,
    walkForwardBlendBrier: 0.193,
    skillModelVsMarket: 0.025,
    skillBlendVsMarket: 0.035,
    fittedWeight: 0.4,
    activeWeight: 0.4,
    useBlend: true,
    residualStdError: 0.439,
    avgWalkForwardWeight: 0.4,
    note: 'Synthetic test fixture only.',
  }));
  setRuntimeMarketBlendRows(blends);
}

export function resetSyntheticTierAForTests(): void {
  setRuntimeValidationEvidence([]);
  setRuntimeMarketBlendRows(null);
}
