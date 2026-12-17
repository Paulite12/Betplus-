import { ACTIVE_POLICY_VERSION, evaluateEligibility } from '../server/engine/eligibilityService';
import { getAllValidationEvidenceRows } from '../server/engine/validationRegistry';
import { ACTIVE_MODEL_VERSION } from '../server/modelVersion';
import type { AnalyzedPrediction, OddsSnapshotRecord } from '../src/types/prediction';
import type { MatchedCandidate } from '../server/sportybet/slipBuilder';
import { toOddsSnapshotRecord } from '../server/sportybet/sportybetClient';
import {
  buildStage4Tickets,
  type TicketCandidateInput,
} from '../server/sportybet/ticketEngine';

const DEMO_DATE = '2099-12-20';
const DEMO_NOW = new Date('2099-12-20T09:00:00+01:00');

function makeDemoCandidate(params: {
  id: string;
  sport: string;
  competition: string;
  fixture: string;
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  market: string;
  selection: string;
  confidence: AnalyzedPrediction['confidence'];
  decision?: AnalyzedPrediction['decision'];
  estimatedProbability: number;
  liveOdds: number;
  availabilityStatus?: MatchedCandidate['availabilityStatus'];
  modelVersion?: string;
}): TicketCandidateInput {
  const decision = params.decision ?? 'PUBLISHED';
  const avail = params.availabilityStatus ?? 'VERIFIED';

  const pred: AnalyzedPrediction = {
    id: params.id,
    dateKey: DEMO_DATE,
    revision: 1,
    fixtureKey: `${DEMO_DATE}::${params.sport.toLowerCase()}::${params.homeTeam.toLowerCase()}::${params.awayTeam.toLowerCase()}`,
    sport: params.sport,
    competition: params.competition,
    fixture: params.fixture,
    homeTeam: params.homeTeam,
    awayTeam: params.awayTeam,
    startTime: params.startTime,
    market: params.market,
    ourSelection: params.selection,
    sourceIds: ['everydaywinningtips'],
    sourceNames: ['Everyday Winning Tips'],
    sourceAttributions: [
      {
        sourceId: 'everydaywinningtips',
        sourceName: 'Everyday Winning Tips',
        sectionName: params.sport,
        sectionUrl: 'https://www.everydaywinningtips.com.ng',
        originalSelection: params.selection,
        originalMarket: params.market,
        odds: params.liveOdds,
        sourceConfidence: null,
        sourceWinProb: params.estimatedProbability,
      },
    ],
    odds: params.liveOdds,
    confidence: params.confidence,
    estimatedProbability: params.estimatedProbability,
    impliedProbability: Number((1 / params.liveOdds).toFixed(4)),
    expectedValue: Number((params.estimatedProbability * params.liveOdds - 1).toFixed(4)),
    valueClassification: 'GOOD_VALUE',
    decision,
    decisionReason: decision === 'PUBLISHED' ? 'Verified Stage 2/4 model edge.' : 'Restricted by Stage 2 validation gate.',
    methodology: `${params.sport} empirical statistical calibration & out-of-sample Poisson/Gaussian evaluation`,
    supportingEvidence: ['Empirical site-split rates verified', 'Live SportyBet snapshot aligned'],
    riskFactors: [],
    analyticalExplanation: `Calibrated probability ${(params.estimatedProbability * 100).toFixed(1)}% vs live SportyBet ${params.liveOdds.toFixed(2)}.`,
    mainRiskWarning: 'Standard single-match variance applies.',
    sourceAgreement: 'AGREE_ALL',
    externalSignalsUsed: [],
    modelVersion: params.modelVersion ?? ACTIVE_MODEL_VERSION,
    status: 'PENDING',
    actualScore: null,
    settledAt: null,
    settlementNotes: null,
    createdAt: DEMO_NOW.toISOString(),
  };

  const matched: MatchedCandidate = {
    prediction: pred,
    sportybetEventId: `sr:demo:${params.id}`,
    sportybetHomeTeam: params.homeTeam,
    sportybetAwayTeam: params.awayTeam,
    sportybetStartTime: params.startTime,
    sportybetMarketId: '1',
    sportybetSpecifier: '',
    sportybetOutcomeId: '1',
    sportybetMarketDesc: params.market,
    sportybetOutcomeDesc: params.selection,
    sportybetOdds: params.liveOdds,
    oddsDeltaPercent: 0,
    availabilityStatus: avail,
    notes: 'Demo snapshot',
  };

  const snap: OddsSnapshotRecord = toOddsSnapshotRecord({
    dateKey: DEMO_DATE,
    predictionId: pred.id,
    sourceOdds: params.liveOdds,
    sportybetEventId: matched.sportybetEventId,
    sportybetMarketId: matched.sportybetMarketId,
    sportybetSpecifier: matched.sportybetSpecifier,
    sportybetOutcomeId: matched.sportybetOutcomeId,
    sportybetMarketDesc: matched.sportybetMarketDesc,
    sportybetOutcomeDesc: matched.sportybetOutcomeDesc,
    sportybetOdds: params.liveOdds,
    availabilityStatus: avail,
    fetchedAt: DEMO_NOW,
  });

  return {
    candidate: matched,
    oddsSnapshot: snap,
    approvalStatus: 'APPROVED',
  };
}

function main() {
  console.log(`\n=== BetPulse AI Stage 4 Multi-Sport Ticket Engine Demo (${ACTIVE_POLICY_VERSION} / ${ACTIVE_MODEL_VERSION}) ===\n`);

  const validationRows = getAllValidationEvidenceRows();
  console.log('Empirical Validation Registry Summary:');
  for (const r of validationRows) {
    console.log(
      `  - ${r.sport.padEnd(11)} | ${r.competitionGroup.padEnd(18)} | ${r.marketFamily.padEnd(20)} | ${r.validationStatus.padEnd(16)} | n=${String(r.sampleSize).padStart(4)} | Brier=${r.brierScore ?? '—'} | ECE=${r.ece ?? '—'}`
    );
  }

  const demoPool: TicketCandidateInput[] = [
    // Validated Multi-Sport Eligible Candidates (NBA + NHL + Football)
    makeDemoCandidate({
      id: 'nba_bos_nyk',
      sport: 'Basketball',
      competition: 'USA: NBA',
      fixture: 'Boston Celtics vs New York Knicks',
      homeTeam: 'Boston Celtics',
      awayTeam: 'New York Knicks',
      startTime: '21:30',
      market: 'Moneyline',
      selection: 'Boston Celtics Win',
      confidence: 'VERY STRONG',
      estimatedProbability: 0.79,
      liveOdds: 1.44,
    }),
    makeDemoCandidate({
      id: 'nhl_edm_van',
      sport: 'Ice Hockey',
      competition: 'USA: NHL',
      fixture: 'Edmonton Oilers vs Vancouver Canucks',
      homeTeam: 'Edmonton Oilers',
      awayTeam: 'Vancouver Canucks',
      startTime: '20:00',
      market: '1X2 Regulation',
      selection: 'Edmonton Oilers Win (1)',
      confidence: 'STRONG',
      estimatedProbability: 0.69,
      liveOdds: 1.72,
    }),
    makeDemoCandidate({
      id: 'fb_ars_bri',
      sport: 'Football',
      competition: 'England: Premier League',
      fixture: 'Arsenal vs Brighton',
      homeTeam: 'Arsenal',
      awayTeam: 'Brighton',
      startTime: '17:30',
      market: 'Double Chance',
      selection: 'Arsenal or Draw (1X)',
      confidence: 'VERY STRONG',
      estimatedProbability: 0.84,
      liveOdds: 1.28,
    }),
    makeDemoCandidate({
      id: 'fb_fcb_sev',
      sport: 'Football',
      competition: 'Spain: La Liga',
      fixture: 'Barcelona vs Sevilla',
      homeTeam: 'Barcelona',
      awayTeam: 'Sevilla',
      startTime: '20:00',
      market: 'Over 1.5 Goals',
      selection: 'Over 1.5 Goals',
      confidence: 'VERY STRONG',
      estimatedProbability: 0.81,
      liveOdds: 1.32,
    }),
    makeDemoCandidate({
      id: 'nba_den_lal',
      sport: 'Basketball',
      competition: 'USA: NBA',
      fixture: 'Denver Nuggets vs Los Angeles Lakers',
      homeTeam: 'Denver Nuggets',
      awayTeam: 'Los Angeles Lakers',
      startTime: '22:00',
      market: 'Total Points Over/Under',
      selection: 'Over 219.5 Points',
      confidence: 'STRONG',
      estimatedProbability: 0.66,
      liveOdds: 1.85,
    }),
    makeDemoCandidate({
      id: 'fb_int_nap',
      sport: 'Football',
      competition: 'Italy: Serie A',
      fixture: 'Inter Milan vs Napoli',
      homeTeam: 'Inter Milan',
      awayTeam: 'Napoli',
      startTime: '19:45',
      market: 'Match Winner',
      selection: 'Inter Milan Win (1)',
      confidence: 'MODERATE',
      estimatedProbability: 0.60,
      liveOdds: 1.88,
    }),
    // Intentional Fail-Closed Exclusions to verify Rejection Explanations:
    makeDemoCandidate({
      id: 'fb_btts_test',
      sport: 'Football',
      competition: 'Germany: Bundesliga',
      fixture: 'Bayern Munich vs RB Leipzig',
      homeTeam: 'Bayern Munich',
      awayTeam: 'RB Leipzig',
      startTime: '18:30',
      market: 'BTTS',
      selection: 'Both Teams to Score Yes',
      confidence: 'STRONG',
      estimatedProbability: 0.72,
      liveOdds: 1.65,
    }),
    makeDemoCandidate({
      id: 'nhl_total_test',
      sport: 'Ice Hockey',
      competition: 'USA: NHL',
      fixture: 'Toronto Maple Leafs vs Montreal Canadiens',
      homeTeam: 'Toronto Maple Leafs',
      awayTeam: 'Montreal Canadiens',
      startTime: '21:00',
      market: 'Total Goals',
      selection: 'Over 5.5 Goals',
      confidence: 'STRONG',
      estimatedProbability: 0.70,
      liveOdds: 1.75,
    }),
    makeDemoCandidate({
      id: 'fb_neg_ev',
      sport: 'Football',
      competition: 'England: Premier League',
      fixture: 'Liverpool vs Wolves',
      homeTeam: 'Liverpool',
      awayTeam: 'Wolves',
      startTime: '16:00',
      market: 'Match Winner',
      selection: 'Liverpool Win (1)',
      confidence: 'VERY STRONG',
      estimatedProbability: 0.82,
      liveOdds: 1.18, // 0.799 * 1.18 = 0.94 -> negative EV!
    }),
  ];

  // Double-check every negative EV check fails closed
  const negEvEval = evaluateEligibility({
    prediction: demoPool[demoPool.length - 1].candidate.prediction,
    liveOdds: 1.18,
    availabilityStatus: 'VERIFIED',
    oddsSnapshot: demoPool[demoPool.length - 1].oddsSnapshot,
    requireLiveOdds: true,
    requireUserApproval: false,
    requireFutureKickoff: true,
    now: DEMO_NOW,
  });
  console.log(`\nFail-Closed Sanity Check on negative-EV leg: ok=${negEvEval.ok} (${negEvEval.reasonCodes.join(', ')})`);

  const built = buildStage4Tickets({
    dateKey: DEMO_DATE,
    candidates: demoPool,
    maxSelectionsCap: 12,
    requireUserApproval: false,
    now: DEMO_NOW,
  });

  console.log(`\nCandidate Pool: ${built.retainedCount} RETAINED, ${built.rejectedCount} EXCLUDED`);
  console.log('Tickets Generated (3 Risk Profiles x 4 Target Tiers):');

  for (const t of built.tickets) {
    const sports = Array.from(new Set(t.legs.map((l) => l.sport))).join(', ') || 'None';
    console.log(
      `\n[${t.riskProfile} · ${t.targetTier}] status=${t.status} | legs=${t.legs.length} (${sports}) | odds=${t.combinedOdds.toFixed(2)}x | pNaive=${(t.pNaive * 100).toFixed(1)}% -> pJoint=${(t.pJoint * 100).toFixed(1)}% (haircut ${t.correlationHaircut.toFixed(3)}x) | EV=${(t.expectedValue * 100).toFixed(1)}%`
    );
    if (t.shortfallReason) {
      console.log(`  Shortfall: ${t.shortfallReason}`);
    }
    for (const l of t.legs) {
      console.log(`    • [${l.sport}] ${l.fixture} — ${l.market}: ${l.selection} @ ${l.odds.toFixed(2)} (pCons ${(l.pCons * 100).toFixed(1)}%)`);
    }
    if (t.rejectedAlternatives.length > 0) {
      console.log(`  Top Rejected Alternatives (${t.rejectedAlternatives.length}):`);
      for (const alt of t.rejectedAlternatives.slice(0, 3)) {
        console.log(`    - [${alt.disposition}] ${alt.fixture} (${alt.market}): ${alt.reasonText}`);
      }
    }
  }
}

main();
