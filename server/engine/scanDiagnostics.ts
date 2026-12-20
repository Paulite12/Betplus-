import type {
  AnalyzedPrediction,
  DailyReport,
  DiagnosticBreakdownRow,
  DiagnosticExampleRecord,
  DiagnosticFailureCategory,
  DiagnosticReasonBreakdownRow,
  DiagnosticReasonEntry,
  DiagnosticRecordTrace,
  DiagnosticStageNumber,
  DiagnosticStageSummary,
  RawPrediction,
  ScanDiagnosticsReport,
} from '../../src/types/prediction';
import {
  canonicalFixtureKey,
  canonicalSelectionKey,
  isFixtureAlreadyStarted,
  isValidDateKey,
  normalizeConfidenceTier,
} from '../logic/marketMath';
import type { CandidateDiagnosticMeta } from './analyzer';
import {
  getEffectiveSportValidationStatus,
  getSportCoverageSpec,
  isCompetitionSupportedForSport,
  isDeskPublicationAllowedForStatus,
  isMarketSupportedForSport,
} from './modelCoverageMatrix';

export const DIAGNOSTIC_STAGES: Array<{
  stage: DiagnosticStageNumber;
  name: string;
  description: string;
}> = [
  {
    stage: 1,
    name: 'Collection',
    description: 'Raw predictions collected from source sections and stored without corruption.',
  },
  {
    stage: 2,
    name: 'Data extraction and normalization',
    description: 'Valid teams, market, selection, and recognized sport identified.',
  },
  {
    stage: 3,
    name: 'Fixture and date validation',
    description: 'Matches target Lagos date and event has not started, settled, or been postponed.',
  },
  {
    stage: 4,
    name: 'Duplicate detection',
    description: 'Cross-section and cross-source duplicates consolidated into unique fixture+market candidates.',
  },
  {
    stage: 5,
    name: 'Sport and market support',
    description: 'Sport, competition scope, and exact market have a validated BetPulse quantitative model.',
  },
  {
    stage: 6,
    name: 'Odds and probability validation',
    description: 'Quoted decimal odds and computed model probabilities are valid and finite.',
  },
  {
    stage: 7,
    name: 'Model coverage',
    description: 'External providers supplied match-specific team ratings/standings and event verification.',
  },
  {
    stage: 8,
    name: 'Confidence classification',
    description: 'Clears minimum statistical probability, EV, and evidence rejection floors.',
  },
  {
    stage: 9,
    name: 'Risk and eligibility checks',
    description: 'Passes Desk risk rules (excludes HIGH RISK variance, unresolved conflicts, or negative-value traps).',
  },
  {
    stage: 10,
    name: 'Final Desk Eligible decision',
    description: 'Qualified under VERY STRONG, STRONG, or MODERATE for Daily Slate & SportyBet Desk.',
  },
];

const STAGE_NAME_MAP = new Map<DiagnosticStageNumber, string>(
  DIAGNOSTIC_STAGES.map((s) => [s.stage, s.name])
);

// Sport/competition/market coverage is governed centrally by ./modelCoverageMatrix.ts

function pct(num: number, den: number): number {
  if (den <= 0) return 0;
  return Number(((num / den) * 100).toFixed(1));
}

function buildAnalyzedLookup(
  analyzedPredictions: AnalyzedPrediction[]
): {
  byCandidateKey: Map<string, AnalyzedPrediction>;
  byFixtureAndMarket: Map<string, AnalyzedPrediction>;
} {
  const byCandidateKey = new Map<string, AnalyzedPrediction>();
  const byFixtureAndMarket = new Map<string, AnalyzedPrediction>();

  for (const a of analyzedPredictions) {
    const candKey = `${a.fixtureKey}::${canonicalSelectionKey(
      a.market,
      a.ourSelection,
      a.homeTeam,
      a.awayTeam
    )}`;
    if (!byCandidateKey.has(candKey)) {
      byCandidateKey.set(candKey, a);
    }
    const fmKey = `${a.fixtureKey}::${a.market.toLowerCase()}::${a.ourSelection.toLowerCase()}`;
    if (!byFixtureAndMarket.has(fmKey)) {
      byFixtureAndMarket.set(fmKey, a);
    }
  }
  return { byCandidateKey, byFixtureAndMarket };
}

function inferMetaFromAnalyzed(
  raw: RawPrediction,
  analyzed: AnalyzedPrediction | undefined,
  dateKey: string
): CandidateDiagnosticMeta {
  if (!analyzed) {
    return {
      candidateKey: '',
      alreadySettledOnSite: Boolean(
        raw.extraContext?.statusTextOnSource &&
          /won|lost|ft|finished|postponed|cancelled|abandoned/i.test(raw.extraContext.statusTextOnSource)
      ),
      alreadyStarted: false,
      hasMarketModelCoverage: false,
      hasCompleteStatisticalData: false,
      hasEmpiricalTeamStats: false,
      evidenceStrength: 0.16,
      marketImpliedFair: null,
      marketConflictDetected: false,
      aiConflict: false,
      aiUnresolvedRisk: false,
      aiForceReject: false,
    };
  }

  const reason = analyzed.decisionReason || '';
  const risksJoined = (analyzed.riskFactors ?? []).join(' | ');
  const signalsJoined = (analyzed.supportingEvidence ?? []).join(' | ');
  const alreadySettledOnSite =
    /already reported event as completed|postponed/i.test(reason) ||
    Boolean(
      raw.extraContext?.statusTextOnSource &&
        /won|lost|ft|finished/i.test(raw.extraContext.statusTextOnSource)
    );
  const alreadyStarted =
    /scheduled start time .* already passed/i.test(reason) ||
    (analyzed.status === 'VOID' &&
      analyzed.decision === 'REJECTED' &&
      !alreadySettledOnSite &&
      /kickoff elapsed/i.test(analyzed.analyticalExplanation || ''));

  const hasPoissonOrRatingSignal =
    /Dixon-Coles Poisson|Team Elo differential|NBA pace-efficiency|NBA rating differential|Hockey Poisson scoring|Basketball form-efficiency|Pace-efficiency|Spread Normal|Elo Surface|Set Markov|Overdispersed Scoring|Negative Binomial|Cluster-Scoring|Title-Specific Elo|60-Minute Regulation/i.test(
      signalsJoined
    );
  const missingEmpiricalFlag =
    /no match-specific team statistics|generic league-prior poisson output was not used|limited to nba|limited to nhl|not yet validated/i.test(
      `${risksJoined} ${signalsJoined}`
    );

  const hasEmpiricalTeamStats =
    analyzed.decision === 'PUBLISHED'
      ? true
      : hasPoissonOrRatingSignal && !missingEmpiricalFlag;

  const hasMarketModelCoverage = analyzed.decision !== 'SOURCE_ONLY';
  const hasCompleteStatisticalData =
    analyzed.decision === 'PUBLISHED' &&
    !/incomplete statistical profile/i.test(risksJoined);

  const evStrMatch = reason.match(/(\d{1,3})%\s+empirical evidence/i);
  const evFloorMatch = reason.match(/empirical evidence strength\s+(\d{1,3})%/i);
  const evidenceStrength = evStrMatch
    ? Number(evStrMatch[1]) / 100
    : evFloorMatch
      ? Number(evFloorMatch[1]) / 100
      : hasEmpiricalTeamStats
        ? 0.62
        : 0.16;

  return {
    candidateKey: '',
    alreadySettledOnSite,
    alreadyStarted,
    settledStatusLabel: raw.extraContext?.statusTextOnSource,
    hasMarketModelCoverage,
    hasCompleteStatisticalData,
    hasEmpiricalTeamStats,
    evidenceStrength,
    marketImpliedFair: analyzed.impliedProbability,
    marketConflictDetected: /conflict|diverges|divergence/i.test(`${reason} ${risksJoined}`),
    aiConflict: /analytical or bookmaker conflict/i.test(reason),
    aiUnresolvedRisk: analyzed.decision === 'RISKY',
    aiForceReject: /independent AI & statistical review rejected/i.test(reason),
  };
}

export function buildScanDiagnostics(params: {
  report: DailyReport;
  rawPredictions: RawPrediction[];
  analyzedPredictions: AnalyzedPrediction[];
  diagnosticMeta?: Map<string, CandidateDiagnosticMeta>;
  externalStats?: {
    oddsApiMatched: number;
    footballDataMatched: number;
    apiSportsMatched: number;
    espnMatched?: number;
    providerWarnings?: string[];
  };
  geminiError?: string | null;
  reconstructedFromStoredData?: boolean;
  includeRecordTraces?: boolean;
}): ScanDiagnosticsReport {
  const {
    report,
    rawPredictions,
    analyzedPredictions,
    diagnosticMeta,
    externalStats,
    geminiError,
    reconstructedFromStoredData = !diagnosticMeta,
    includeRecordTraces = true,
  } = params;

  const dateKey = report.dateKey;
  const { byCandidateKey, byFixtureAndMarket } = buildAnalyzedLookup(analyzedPredictions);
  const isLegacyStrict85 = (report.modelVersion ?? '').startsWith('v2.1');

  const stageEntered = new Map<DiagnosticStageNumber, number>();
  const stageDropped = new Map<DiagnosticStageNumber, number>();
  for (const s of DIAGNOSTIC_STAGES) {
    stageEntered.set(s.stage, 0);
    stageDropped.set(s.stage, 0);
  }

  const categoryTotals: Record<DiagnosticFailureCategory, number> = {
    GENUINE_REJECTION: 0,
    MISSING_DATA: 0,
    UNSUPPORTED_MARKET: 0,
    STALE_FIXTURE: 0,
    DUPLICATE: 0,
    SYSTEM_ERROR: 0,
  };

  const reasonStats = new Map<
    string,
    {
      code: string;
      label: string;
      category: DiagnosticFailureCategory;
      stage: DiagnosticStageNumber;
      primaryDropCount: number;
      totalOccurrences: number;
    }
  >();

  const bumpReasonStats = (
    reasons: DiagnosticReasonEntry[],
    primaryCode: string | null
  ) => {
    const seenCodes = new Set<string>();
    for (const r of reasons) {
      if (seenCodes.has(r.code)) continue;
      seenCodes.add(r.code);
      const prev = reasonStats.get(r.code) ?? {
        code: r.code,
        label: r.label,
        category: r.category,
        stage: r.stage,
        primaryDropCount: 0,
        totalOccurrences: 0,
      };
      prev.totalOccurrences += 1;
      if (primaryCode === r.code) {
        prev.primaryDropCount += 1;
      }
      reasonStats.set(r.code, prev);
    }
  };

  // Pre-compute canonical raw record ID for each Stage 4 candidate key so multi-source
  // duplicates of a PUBLISHED pick don't count multiple times in Desk Eligible.
  const canonicalRawIdByCandKey = new Map<string, string>();
  const sortedForCanonical = [...rawPredictions].sort((a, b) => {
    const aDup = a.isDuplicate ? 1 : 0;
    const bDup = b.isDuplicate ? 1 : 0;
    return aDup - bDup;
  });
  for (const raw of sortedForCanonical) {
    const missingTeamOrSel =
      !raw.homeTeam?.trim() || !raw.awayTeam?.trim() || !raw.selection?.trim();
    const unknownSport = raw.sport === 'Unknown';
    const rawUrlPathMarket = /^\//.test(raw.market);
    const invalidDate = !isValidDateKey(raw.dateKey);
    const wrongDate = raw.dateKey !== dateKey;
    if (
      !raw.id ||
      !raw.sourceId ||
      missingTeamOrSel ||
      unknownSport ||
      rawUrlPathMarket ||
      invalidDate ||
      wrongDate
    ) {
      continue;
    }
    const fKey = canonicalFixtureKey(raw.dateKey, raw.sport, raw.homeTeam, raw.awayTeam);
    const candKey = `${fKey}::${canonicalSelectionKey(
      raw.market,
      raw.selection,
      raw.homeTeam,
      raw.awayTeam
    )}`;
    if (!canonicalRawIdByCandKey.has(candKey)) {
      canonicalRawIdByCandKey.set(candKey, raw.id);
    }
  }

  const seenOverallCandidates = new Set<string>();
  const traces: DiagnosticRecordTrace[] = [];

  for (const raw of rawPredictions) {
    const fKey = canonicalFixtureKey(raw.dateKey, raw.sport, raw.homeTeam, raw.awayTeam);
    const candKey = `${fKey}::${canonicalSelectionKey(
      raw.market,
      raw.selection,
      raw.homeTeam,
      raw.awayTeam
    )}`;
    const fmKey = `${fKey}::${raw.market.toLowerCase()}::${raw.selection.toLowerCase()}`;
    const analyzed =
      byCandidateKey.get(candKey) ?? byFixtureAndMarket.get(fmKey);

    const meta =
      (diagnosticMeta && diagnosticMeta.get(candKey)) ??
      inferMetaFromAnalyzed(raw, analyzed, dateKey);

    const isCanonicalWinner = canonicalRawIdByCandKey.get(candKey) === raw.id;
    const analyzedPublished =
      analyzed?.decision === 'PUBLISHED' &&
      (!isLegacyStrict85 ||
        (normalizeConfidenceTier(analyzed.confidence) === 'VERY STRONG' &&
          analyzed.estimatedProbability >= 0.85));

    const reasons: DiagnosticReasonEntry[] = [];
    const addReason = (r: DiagnosticReasonEntry) => {
      if (!reasons.some((existing) => existing.code === r.code)) {
        reasons.push(r);
      }
    };

    // Stage 1: Collection integrity
    const missingRawIdentity = !raw.id || !raw.sourceId;
    if (missingRawIdentity) {
      addReason({
        code: 'COLLECTOR_PAYLOAD_CORRUPT',
        label: 'Incomplete collector record metadata',
        category: 'SYSTEM_ERROR',
        stage: 1,
        detail: 'Collected raw entry lacked required record identifier or source attribution.',
      });
    }

    // Stage 2: Data extraction and normalization
    const missingTeamOrSel =
      !raw.homeTeam?.trim() || !raw.awayTeam?.trim() || !raw.selection?.trim();
    const unknownSport = raw.sport === 'Unknown' && !analyzedPublished;
    const rawUrlPathMarket = /^\//.test(raw.market) && !analyzedPublished;

    if (missingTeamOrSel) {
      addReason({
        code: 'MISSING_EXTRACTED_FIELDS',
        label: 'Missing team or selection field',
        category: 'MISSING_DATA',
        stage: 2,
        detail: 'Parser extracted incomplete team names or empty selection text.',
      });
    }
    if (unknownSport) {
      addReason({
        code: 'SPORT_NOT_RECOGNIZED',
        label: 'Sport unmapped during normalization',
        category: 'MISSING_DATA',
        stage: 2,
        detail: `Could not identify sport from section "${raw.sectionName}" or league "${raw.competition}".`,
      });
    }
    if (rawUrlPathMarket) {
      addReason({
        code: 'UNNORMALIZED_MARKET_PATH',
        label: 'Unnormalized raw section path used as market',
        category: 'SYSTEM_ERROR',
        stage: 2,
        detail: `Market fell back to raw path "${raw.market}" instead of a canonical market type.`,
      });
    }

    // Stage 3: Fixture and date validation
    const invalidDate = !isValidDateKey(raw.dateKey);
    const wrongDate = raw.dateKey !== dateKey;
    const settledOnFeed = meta.alreadySettledOnSite && !analyzedPublished;
    const alreadyStarted = meta.alreadyStarted && !analyzedPublished;

    if (invalidDate) {
      addReason({
        code: 'INVALID_FIXTURE_DATE',
        label: 'Invalid fixture date format',
        category: 'MISSING_DATA',
        stage: 3,
        detail: `Date key "${raw.dateKey}" is not a valid calendar date.`,
      });
    } else if (wrongDate) {
      addReason({
        code: 'WRONG_SCAN_DATE',
        label: 'Fixture date does not match target date',
        category: 'STALE_FIXTURE',
        stage: 3,
        detail: `Card date ${raw.dateKey} differs from scan edition date ${dateKey}.`,
      });
    }
    if (settledOnFeed) {
      addReason({
        code: 'EVENT_ALREADY_SETTLED_OR_POSTPONED',
        label: 'Event already completed, postponed, or cancelled',
        category: 'STALE_FIXTURE',
        stage: 3,
        detail: `Source/feed status "${meta.settledStatusLabel ?? 'FINISHED'}" before publication.`,
      });
    }
    if (alreadyStarted) {
      addReason({
        code: 'KICKOFF_ALREADY_ELAPSED',
        label: 'Kickoff time passed prior to scan',
        category: 'STALE_FIXTURE',
        stage: 3,
        detail: `Scheduled start (${raw.startTime} WAT) had already started before scan run.`,
      });
    }

    // Stage 4: Duplicate detection
    const failedBeforeStage4 = reasons.some((r) => r.stage <= 3);
    const isDuplicateSeenOverall = raw.isDuplicate || seenOverallCandidates.has(candKey);
    seenOverallCandidates.add(candKey);

    const isPrimaryDuplicateDrop =
      !failedBeforeStage4 &&
      canonicalRawIdByCandKey.has(candKey) &&
      !isCanonicalWinner;

    if (isPrimaryDuplicateDrop || (isDuplicateSeenOverall && !isCanonicalWinner)) {
      addReason({
        code: 'DUPLICATE_CONSOLIDATED',
        label: 'Duplicate fixture/market consolidated',
        category: 'DUPLICATE',
        stage: 4,
        detail: `Duplicate prediction for ${raw.fixture} (${raw.market}: ${raw.selection}) merged into canonical candidate.`,
      });
    }

    const isPublishedEligible = analyzedPublished && isCanonicalWinner && !failedBeforeStage4;

    // Stages 5-10 run on unique candidates (not already dropped as Stage 4 duplicates or Stages 1-3 errors)
    if (!isPrimaryDuplicateDrop) {
      const sportLow = raw.sport.toLowerCase();
      const coverageSpec = getSportCoverageSpec(raw.sport);
      const validationStatus = getEffectiveSportValidationStatus(
        raw.sport,
        raw.competition,
        undefined,
        raw.market
      );
      const isDeskValidatedSport = isDeskPublicationAllowedForStatus(validationStatus);
      const isSupportedComp = isCompetitionSupportedForSport(
        raw.sport,
        raw.competition
      );
      const marketSupported = isMarketSupportedForSport(raw.sport, raw.market);

      if (!coverageSpec && !unknownSport && !isPublishedEligible) {
        addReason({
          code: 'UNSUPPORTED_SPORT_MODEL',
          label: `No quantitative model for ${raw.sport}`,
          category: 'UNSUPPORTED_MARKET',
          stage: 5,
          detail: `${raw.sport} is retained as source-only until an independent sport-specific model is connected.`,
        });
      } else if (sportLow === 'basketball' && !isPublishedEligible) {
        const isValidatedNba =
          /\bnba\b/i.test(raw.competition) &&
          !/\b(wnba|g\s*-?\s*league|summer\s+league)\b/i.test(raw.competition);
        if (!isValidatedNba) {
          if (isSupportedComp) {
            addReason({
              code: 'UNVALIDATED_SPORT_MODEL',
              label: `Basketball (${raw.competition}) model is TESTED (not yet validated for Desk)`,
              category: 'UNSUPPORTED_MARKET',
              stage: 5,
              detail: `${raw.competition} runs shadow Pace-Efficiency math under TESTED status and is excluded from SportyBet Desk until live calibration completes.`,
            });
          } else {
            addReason({
              code: 'NON_NBA_BASKETBALL_SCOPE',
              label: 'Non-NBA basketball league unsupported',
              category: 'UNSUPPORTED_MARKET',
              stage: 5,
              detail: `Validated Basketball Desk scope covers NBA only; "${raw.competition}" lacks verified pace/rating coverage.`,
            });
          }
        }
        if (!marketSupported) {
          addReason({
            code: 'UNSUPPORTED_BASKETBALL_MARKET',
            label: `Unsupported basketball market (${raw.market})`,
            category: 'UNSUPPORTED_MARKET',
            stage: 5,
            detail:
              'Basketball model covers Match Winner, Half-Point Spread/Handicap, Team Total, and full-game Points totals only.',
          });
        }
      } else if (sportLow === 'ice hockey' && !isPublishedEligible) {
        if (!isSupportedComp) {
          addReason({
            code: 'NON_NHL_HOCKEY_SCOPE',
            label: 'Non-NHL ice hockey league unsupported',
            category: 'UNSUPPORTED_MARKET',
            stage: 5,
            detail: `Ice Hockey Desk scope covers NHL only; "${raw.competition}" lacks validated rating feeds.`,
          });
        }
        if (!marketSupported) {
          addReason({
            code: 'UNSUPPORTED_HOCKEY_MARKET',
            label: `Unsupported hockey market (${raw.market})`,
            category: 'UNSUPPORTED_MARKET',
            stage: 5,
            detail:
              'Ice Hockey model covers Match Winner (incl. OT), 1X2 Regulation, Double Chance, Draw No Bet, Puck Line, Team Total, and O/U Goals only.',
          });
        }
      } else if (sportLow === 'football' && !isPublishedEligible) {
        if (raw.market.trim().toLowerCase() === 'correct score') {
          addReason({
            code: 'UNVALIDATED_SPORT_MODEL',
            label: 'Football Correct Score model is TESTED (excluded from Desk)',
            category: 'UNSUPPORTED_MARKET',
            stage: 5,
            detail:
              'Correct Score computes verified Dixon-Coles 0..9x0..9 scoreline probabilities in TESTED status and remains excluded from SportyBet Desk.',
          });
        } else if (
          raw.market.trim().toLowerCase() === 'both teams to score' &&
          analyzed?.decision === 'SOURCE_ONLY'
        ) {
          addReason({
            code: 'UNVALIDATED_SPORT_MODEL',
            label: 'Football BTTS model is TESTED (skill <= 0 vs baseline; excluded from Desk)',
            category: 'UNSUPPORTED_MARKET',
            stage: 5,
            detail:
              'Both Teams To Score is held at TESTED status (out-of-sample Brier skill <= 0) and excluded from SportyBet Desk until improved.',
          });
        } else if (!marketSupported) {
          addReason({
            code: 'UNSUPPORTED_FOOTBALL_MARKET',
            label: `Unsupported football market (${raw.market})`,
            category: 'UNSUPPORTED_MARKET',
            stage: 5,
            detail: `No validated Dixon-Coles probability distribution exists for exact market "${raw.market}".`,
          });
        }
      } else if (coverageSpec && !isDeskValidatedSport && !unknownSport && !isPublishedEligible) {
        addReason({
          code: 'UNVALIDATED_SPORT_MODEL',
          label: `${raw.sport} quantitative model is ${validationStatus} (excluded from Desk)`,
          category: 'UNSUPPORTED_MARKET',
          stage: 5,
          detail: `${raw.sport} (${coverageSpec.modelName}) is ${validationStatus} and remains SOURCE_ONLY until live statistical calibration and data coverage are validated.`,
        });
        if (!marketSupported) {
          addReason({
            code: 'UNSUPPORTED_SPORT_MARKET',
            label: `Unsupported ${raw.sport} market (${raw.market})`,
            category: 'UNSUPPORTED_MARKET',
            stage: 5,
            detail: `${raw.sport} market "${raw.market}" is excluded even under shadow calibration.`,
          });
        }
      }

      if (
        !isPublishedEligible &&
        !unknownSport &&
        !reasons.some((r) => r.stage === 5) &&
        analyzed?.decision === 'SOURCE_ONLY' &&
        !meta.hasMarketModelCoverage &&
        !/no match-specific team statistics|generic league-prior/i.test(
          `${analyzed.decisionReason} ${(analyzed.riskFactors ?? []).join(' ')} ${(analyzed.supportingEvidence ?? []).join(' ')}`
        )
      ) {
        addReason({
          code: 'UNSUPPORTED_SELECTION_VARIANT',
          label: `Unmodelled market/selection (${raw.market}: ${raw.selection})`,
          category: 'UNSUPPORTED_MARKET',
          stage: 5,
          detail:
            analyzed.decisionReason ||
            `Selection "${raw.selection}" under "${raw.market}" lacks a validated quantitative probability mapping.`,
        });
      }

      // Stage 6: Odds and probability validation
      const invalidOdds =
        raw.odds !== null && (!Number.isFinite(raw.odds) || raw.odds <= 1.0);
      const invalidProb =
        analyzed !== undefined &&
        (!Number.isFinite(analyzed.estimatedProbability) ||
          analyzed.estimatedProbability <= 0 ||
          analyzed.estimatedProbability >= 1);

      if (invalidOdds) {
        addReason({
          code: 'INVALID_DECIMAL_ODDS',
          label: 'Invalid or non-positive decimal odds',
          category: 'MISSING_DATA',
          stage: 6,
          detail: `Quoted odds "${raw.odds}" must exceed 1.00 to compute implied probability and EV.`,
        });
      }
      if (invalidProb) {
        addReason({
          code: 'INVALID_MODEL_PROBABILITY',
          label: 'Invalid computed probability value',
          category: 'SYSTEM_ERROR',
          stage: 6,
          detail: 'Model probability output fell outside valid numeric bounds (0, 1).',
        });
      }

      // Stage 7: Model coverage (external statistical data availability)
      const missingStatsOnSupportedMarket =
        isDeskValidatedSport &&
        !reasons.some((r) => r.stage === 5) &&
        !meta.hasEmpiricalTeamStats &&
        !isPublishedEligible;

      if (missingStatsOnSupportedMarket) {
        addReason({
          code: 'MISSING_EMPIRICAL_TEAM_STATS',
          label: 'No match-specific team statistics from external feeds',
          category: 'MISSING_DATA',
          stage: 7,
          detail: `League/teams (${raw.competition}: ${raw.fixture}) had no matched standings or scoring splits from Football-Data, API-Sports, or ESPN.`,
        });
      }

      // Also attach missing odds as secondary diagnostic context when pick was rejected/risky without odds
      if (raw.odds === null && !isPublishedEligible) {
        addReason({
          code: 'NO_QUOTED_ODDS_AVAILABLE',
          label: 'No bookmaker decimal odds quoted on source',
          category: 'MISSING_DATA',
          stage: 6,
          detail: 'Source published prediction without decimal odds; EV edge could not be verified.',
        });
      }

      // Stage 8 & 9 & 10: Confidence, Risk, Eligibility
      if (analyzed && !isPublishedEligible) {
        const p = analyzed.estimatedProbability;
        const ev = analyzed.expectedValue;
        const modelGap =
          meta.marketImpliedFair !== null ? p - meta.marketImpliedFair : 0;

        if (
          analyzed.decision === 'REJECTED' &&
          !alreadyStarted &&
          !settledOnFeed &&
          !missingStatsOnSupportedMarket
        ) {
          if (meta.aiForceReject) {
            addReason({
              code: 'AI_ANALYTICAL_REJECTION',
              label: 'Independent statistical & AI review rejected pick',
              category: 'GENUINE_REJECTION',
              stage: 8,
              detail: analyzed.mainRiskWarning || analyzed.decisionReason,
            });
          }
          if (p < 0.44) {
            addReason({
              code: 'LOW_MODEL_PROBABILITY',
              label: 'Model probability below 44% floor',
              category: 'GENUINE_REJECTION',
              stage: 8,
              detail: `Estimated probability ${(p * 100).toFixed(1)}% is too low to qualify.`,
            });
          }
          if (ev !== null && ev < -0.1) {
            addReason({
              code: 'SEVERE_NEGATIVE_EV',
              label: 'Expected value below -10% rejection threshold',
              category: 'GENUINE_REJECTION',
              stage: 8,
              detail: `Computed EV ${(ev * 100).toFixed(1)}% at odds ${analyzed.odds?.toFixed(2) ?? '—'} offers deeply negative long-term return.`,
            });
          }
          if (meta.evidenceStrength < 0.32) {
            addReason({
              code: 'BELOW_MINIMUM_EVIDENCE_FLOOR',
              label: 'Empirical evidence below 32% rejection floor',
              category: 'MISSING_DATA',
              stage: 8,
              detail: `Empirical evidence score ${(meta.evidenceStrength * 100).toFixed(0)}% failed minimum evidence requirement.`,
            });
          }
          if ((meta.marketConflictDetected || meta.aiConflict) && p < 0.54) {
            addReason({
              code: 'CONFLICT_WITH_LOW_PROBABILITY',
              label: 'Analytical/market conflict with sub-54% probability',
              category: 'GENUINE_REJECTION',
              stage: 8,
              detail: `Model probability ${(p * 100).toFixed(1)}% conflicted with market/analytical signals.`,
            });
          }
          if (modelGap > 0.28 && !meta.hasCompleteStatisticalData) {
            addReason({
              code: 'UNBACKED_MODEL_MARKET_DIVERGENCE',
              label: 'Extreme model-vs-market divergence (>28%) without complete stats',
              category: 'GENUINE_REJECTION',
              stage: 8,
              detail: `Model estimate diverged +${(modelGap * 100).toFixed(1)}% above implied market odds without full stats.`,
            });
          }
          if (!reasons.some((r) => r.stage === 8)) {
            addReason({
              code: 'CONFIDENCE_FLOOR_REJECTED',
              label: 'Failed confidence classification threshold',
              category: 'GENUINE_REJECTION',
              stage: 8,
              detail: analyzed.decisionReason,
            });
          }
        }

        // Stage 9: Risk & Eligibility checks (HIGH RISK exclusions)
        if (analyzed.decision === 'RISKY') {
          if (p < 0.5) {
            addReason({
              code: 'SUB_50_PROBABILITY_HIGH_RISK',
              label: 'Probability below 50% coin-flip threshold',
              category: 'GENUINE_REJECTION',
              stage: 9,
              detail: `Model probability ${(p * 100).toFixed(1)}% carries excessive outcome variance.`,
            });
          } else if (p < 0.56 && (ev === null || ev < 0.03)) {
            addReason({
              code: 'MODERATE_PROB_WITHOUT_VALUE_EDGE',
              label: 'Probability 50–55.9% without +3% EV edge',
              category: 'GENUINE_REJECTION',
              stage: 9,
              detail: `Model probability ${(p * 100).toFixed(1)}% with EV ${ev !== null ? `${(ev * 100).toFixed(1)}%` : 'unavailable'} failed MODERATE qualification.`,
            });
          }
          if (ev !== null && ev < -0.055) {
            addReason({
              code: 'NEGATIVE_VALUE_HIGH_RISK',
              label: 'Negative EV below -5.5% Desk threshold',
              category: 'GENUINE_REJECTION',
              stage: 9,
              detail: `Computed EV ${(ev * 100).toFixed(1)}% at odds ${analyzed.odds?.toFixed(2) ?? '—'} is priced too short.`,
            });
          }
          if (meta.evidenceStrength < 0.44) {
            addReason({
              code: 'THIN_EVIDENCE_HIGH_RISK',
              label: 'Empirical evidence below 44% Desk floor',
              category: 'MISSING_DATA',
              stage: 9,
              detail: `Evidence score ${(meta.evidenceStrength * 100).toFixed(0)}% is below 44% required for Desk qualification.`,
            });
          }
          if (meta.marketConflictDetected || meta.aiConflict || meta.aiUnresolvedRisk) {
            addReason({
              code: 'UNRESOLVED_MARKET_OR_RISK_CONFLICT',
              label: 'Unresolved bookmaker or analytical conflict',
              category: 'GENUINE_REJECTION',
              stage: 9,
              detail: analyzed.mainRiskWarning || analyzed.decisionReason,
            });
          }
          if (modelGap > 0.24) {
            addReason({
              code: 'BOOKMAKER_DIVERGENCE_HIGH_RISK',
              label: 'Bookmaker price divergence >24% above implied odds',
              category: 'GENUINE_REJECTION',
              stage: 9,
              detail: `Model (${(p * 100).toFixed(1)}%) diverges strongly from market implied (${((meta.marketImpliedFair ?? 0) * 100).toFixed(1)}%).`,
            });
          }
          if (!reasons.some((r) => r.stage === 9)) {
            addReason({
              code: 'HIGH_RISK_DESK_EXCLUSION',
              label: 'Classified HIGH RISK — excluded from SportyBet Desk',
              category: 'GENUINE_REJECTION',
              stage: 9,
              detail: analyzed.decisionReason,
            });
          }
        }

        // Stage 10: Legacy 85% gate or missing analysis row fallback
        if (analyzed.decision === 'PUBLISHED' && !isPublishedEligible) {
          addReason({
            code: 'LEGACY_85_THRESHOLD_FILTER',
            label: 'Filtered by legacy v2.1 85% strict cutoff',
            category: 'GENUINE_REJECTION',
            stage: 10,
            detail: `Model ${report.modelVersion} restricted Desk eligibility to VERY STRONG picks >= 85%.`,
          });
        }
      } else if (!analyzed && !isPublishedEligible && !failedBeforeStage4) {
        addReason({
          code: 'ANALYSIS_RECORD_MISSING',
          label: 'No matching analyzed prediction persisted',
          category: 'SYSTEM_ERROR',
          stage: 10,
          detail: `Candidate key ${candKey} was not found in analyzed_predictions for ${dateKey}.`,
        });
      }
    }

    // Determine exact primary exit stage (1..10) so funnel reconciles 100%
    let primaryReason: DiagnosticReasonEntry | null = null;
    if (!isPublishedEligible) {
      const blockingReasons = reasons.filter(
        (r) =>
          r.code !== 'NO_QUOTED_ODDS_AVAILABLE' &&
          (r.stage !== 4 || isPrimaryDuplicateDrop)
      );
      blockingReasons.sort((a, b) => a.stage - b.stage);
      if (blockingReasons[0]) {
        primaryReason = blockingReasons[0];
      } else if (reasons[0]) {
        primaryReason = reasons[0];
      } else {
        primaryReason = {
          code: 'UNCLASSIFIED_EXCLUSION',
          label: 'Excluded prior to Desk qualification',
          category: 'SYSTEM_ERROR',
          stage: 10,
          detail: analyzed?.decisionReason ?? 'Record did not reach Desk Eligible status.',
        };
        addReason(primaryReason);
      }
    }

    const firstFailedStage = primaryReason ? primaryReason.stage : null;
    for (const s of DIAGNOSTIC_STAGES) {
      if (firstFailedStage === null || s.stage <= firstFailedStage) {
        stageEntered.set(s.stage, (stageEntered.get(s.stage) ?? 0) + 1);
      }
      if (firstFailedStage === s.stage) {
        stageDropped.set(s.stage, (stageDropped.get(s.stage) ?? 0) + 1);
      }
    }

    if (primaryReason) {
      categoryTotals[primaryReason.category] += 1;
    }
    bumpReasonStats(reasons, primaryReason?.code ?? null);

    const outcome: DiagnosticRecordTrace['outcome'] = isPublishedEligible
      ? 'DESK_ELIGIBLE'
      : primaryReason?.category === 'DUPLICATE'
        ? 'DUPLICATE_MERGED'
        : 'EXCLUDED';

    traces.push({
      rawId: raw.id,
      candidateKey: candKey,
      sourceId: raw.sourceId,
      sourceName: raw.sourceName,
      sectionName: raw.sectionName,
      sport: raw.sport,
      competition: raw.competition,
      fixture: raw.fixture,
      startTime: raw.startTime,
      market: raw.market,
      selection: raw.selection,
      odds: raw.odds,
      estimatedProbability: analyzed ? analyzed.estimatedProbability : null,
      expectedValue: analyzed ? analyzed.expectedValue : null,
      confidence: analyzed ? analyzed.confidence : null,
      decision: analyzed
        ? analyzed.decision
        : outcome === 'DUPLICATE_MERGED'
          ? 'DUPLICATE_MERGED'
          : 'DROPPED',
      outcome,
      firstFailedStage,
      primaryCategory: primaryReason?.category ?? null,
      rejectionReasons: reasons,
      explanation: isPublishedEligible
        ? analyzed!.decisionReason
        : primaryReason!.detail,
    });
  }

  // Handle historical DB storage discrepancy (e.g., 694 raw collected vs 693 rows saved prior to ID-collision fix)
  const storageRowDiscrepancy = Math.max(
    0,
    report.totalRawCollected - rawPredictions.length
  );
  for (let i = 0; i < storageRowDiscrepancy; i++) {
    const syntheticReason: DiagnosticReasonEntry = {
      code: 'RAW_STORAGE_ID_COLLISION',
      label: 'Raw row skipped by DB duplicate ID constraint',
      category: 'SYSTEM_ERROR',
      stage: 1,
      detail: `Collector counted ${report.totalRawCollected} raw entries, but ${rawPredictions.length} unique row IDs were persisted due to an identical section/fixture/tip hash.`,
    };
    stageEntered.set(1, (stageEntered.get(1) ?? 0) + 1);
    stageDropped.set(1, (stageDropped.get(1) ?? 0) + 1);
    categoryTotals.SYSTEM_ERROR += 1;
    bumpReasonStats([syntheticReason], syntheticReason.code);

    traces.push({
      rawId: `missing_raw_${i + 1}`,
      candidateKey: null,
      sourceId: 'bet360prediction',
      sourceName: 'Collector Storage Discrepancy',
      sectionName: 'Unknown Section',
      sport: 'Unknown',
      competition: 'Unknown',
      fixture: `Unpersisted Raw Entry #${i + 1}`,
      startTime: 'TBA',
      market: 'Unknown',
      selection: 'Unknown',
      odds: null,
      estimatedProbability: null,
      expectedValue: null,
      confidence: null,
      decision: 'DROPPED',
      outcome: 'EXCLUDED',
      firstFailedStage: 1,
      primaryCategory: 'SYSTEM_ERROR',
      rejectionReasons: [syntheticReason],
      explanation: syntheticReason.detail,
    });
  }

  const totalRecordsTraced = traces.length;
  const stages: DiagnosticStageSummary[] = DIAGNOSTIC_STAGES.map((s) => {
    const entered = stageEntered.get(s.stage) ?? 0;
    const dropped = stageDropped.get(s.stage) ?? 0;
    const passed = Math.max(0, entered - dropped);
    return {
      stage: s.stage,
      name: s.name,
      description: s.description,
      enteredCount: entered,
      passedCount: passed,
      droppedCount: dropped,
      passRatePercent: pct(passed, entered),
      dropRateOfTotalPercent: pct(dropped, totalRecordsTraced),
    };
  });

  const buildBreakdown = (
    keyFn: (t: DiagnosticRecordTrace) => string
  ): DiagnosticBreakdownRow[] => {
    const groups = new Map<string, DiagnosticRecordTrace[]>();
    for (const t of traces) {
      const k = keyFn(t) || 'Unknown';
      const arr = groups.get(k) ?? [];
      arr.push(t);
      groups.set(k, arr);
    }
    return Array.from(groups.entries())
      .map(([key, list]) => {
        const deskEligible = list.filter((x) => x.outcome === 'DESK_ELIGIBLE').length;
        const dropped = list.length - deskEligible;
        return {
          key,
          totalCollected: list.length,
          deskEligible,
          dropped,
          eligibleRatePercent: pct(deskEligible, list.length),
          genuineRejections: list.filter((x) => x.primaryCategory === 'GENUINE_REJECTION').length,
          missingData: list.filter((x) => x.primaryCategory === 'MISSING_DATA').length,
          unsupportedMarket: list.filter((x) => x.primaryCategory === 'UNSUPPORTED_MARKET').length,
          staleFixture: list.filter((x) => x.primaryCategory === 'STALE_FIXTURE').length,
          duplicates: list.filter((x) => x.primaryCategory === 'DUPLICATE').length,
          systemErrors: list.filter((x) => x.primaryCategory === 'SYSTEM_ERROR').length,
        };
      })
      .sort((a, b) => b.totalCollected - a.totalCollected || a.key.localeCompare(b.key));
  };

  const bySource = buildBreakdown((t) => t.sourceName);
  const bySport = buildBreakdown((t) => t.sport);
  const byMarket = buildBreakdown((t) => t.market);

  const byRejectionReason: DiagnosticReasonBreakdownRow[] = Array.from(reasonStats.values())
    .map((r) => ({
      ...r,
      percentOfTotalCollected: pct(r.totalOccurrences, totalRecordsTraced),
    }))
    .sort((a, b) => b.primaryDropCount - a.primaryDropCount || b.totalOccurrences - a.totalOccurrences);

  // Pick diverse illustrative examples across categories & failed stages (up to 4 per reason/category, capped at 30)
  const examples: DiagnosticExampleRecord[] = [];
  const seenExampleBucket = new Map<string, number>();
  const sortedFailed = traces
    .filter((t) => t.outcome !== 'DESK_ELIGIBLE' && t.firstFailedStage !== null)
    .sort((a, b) => {
      // Surface analytical rejections, missing data, unsupported markets, and system errors first before plain duplicates
      const priority = (cat: DiagnosticFailureCategory | null): number => {
        switch (cat) {
          case 'GENUINE_REJECTION':
            return 1;
          case 'MISSING_DATA':
            return 2;
          case 'UNSUPPORTED_MARKET':
            return 3;
          case 'STALE_FIXTURE':
            return 4;
          case 'SYSTEM_ERROR':
            return 5;
          default:
            return 6;
        }
      };
      return (
        priority(a.primaryCategory) - priority(b.primaryCategory) ||
        (b.rejectionReasons.length - a.rejectionReasons.length) ||
        a.fixture.localeCompare(b.fixture)
      );
    });

  for (const t of sortedFailed) {
    if (examples.length >= 30) break;
    const primary = t.rejectionReasons.find((r) => r.stage === t.firstFailedStage) ?? t.rejectionReasons[0];
    if (!primary || !t.firstFailedStage || !t.primaryCategory) continue;
    const bucketKey = `${t.primaryCategory}::${primary.code}`;
    const count = seenExampleBucket.get(bucketKey) ?? 0;
    if (count >= 3) continue;
    seenExampleBucket.set(bucketKey, count + 1);

    examples.push({
      rawId: t.rawId,
      sourceId: t.sourceId,
      sourceName: t.sourceName,
      sport: t.sport,
      competition: t.competition,
      fixture: t.fixture,
      startTime: t.startTime,
      market: t.market,
      selection: t.selection,
      odds: t.odds,
      estimatedProbability: t.estimatedProbability,
      expectedValue: t.expectedValue,
      firstFailedStage: t.firstFailedStage,
      firstFailedStageName: STAGE_NAME_MAP.get(t.firstFailedStage) ?? `Stage ${t.firstFailedStage}`,
      primaryCategory: t.primaryCategory,
      primaryReasonCode: primary.code,
      primaryReasonLabel: primary.label,
      explanation: t.explanation,
      reasons: t.rejectionReasons,
    });
  }

  // System, source coverage & provider issues
  const systemIssues: ScanDiagnosticsReport['systemIssues'] = [];
  for (const cov of report.coverageReports) {
    if (!cov.reachable || cov.scanStatus === 'FAILED') {
      systemIssues.push({
        severity: 'ERROR',
        scope: 'SOURCE',
        title: `${cov.sourceName} scan failed (${cov.errorMessage || 'unreachable'})`,
        detail: `${cov.rawPredictionsCollected} raw collected; ${cov.sectionsFailed} failed section(s), ${cov.sectionsRestricted} restricted.`,
      });
    } else if (cov.scanStatus === 'PARTIAL' || cov.sectionsFailed > 0 || (cov.sectionsUnscanned ?? 0) > 0) {
      systemIssues.push({
        severity: 'WARNING',
        scope: 'SOURCE',
        title: `${cov.sourceName} partial scan (${cov.coveragePercent ?? 0}% section coverage)`,
        detail: `${cov.sectionsScanned}/${cov.sectionsDiscovered} scanned, ${cov.sectionsRestricted} restricted/VIP, ${cov.sectionsUnscanned ?? 0} unscanned, ${cov.sectionsFailed} failed.`,
      });
    }
  }
  for (const warn of externalStats?.providerWarnings ?? []) {
    systemIssues.push({
      severity: 'WARNING',
      scope: 'PROVIDER',
      title: 'External stats/odds provider warning',
      detail: warn,
    });
  }
  if (geminiError) {
    systemIssues.push({
      severity: 'WARNING',
      scope: 'PROVIDER',
      title: 'Gemini AI qualitative review fallback',
      detail: geminiError,
    });
  }
  if (storageRowDiscrepancy > 0) {
    systemIssues.push({
      severity: 'WARNING',
      scope: 'STORAGE',
      title: `${storageRowDiscrepancy} raw record discrepancy between collector total and DB rows`,
      detail: `Daily report logged ${report.totalRawCollected} raw collected while ${rawPredictions.length} raw rows were persisted (likely historical SHA-1 ID collision prior to collision fix).`,
    });
  }

  const collectorPreFilterDropped = report.coverageReports.reduce(
    (sum, cov) => sum + (cov.staleOrInvalidEntries ?? 0),
    0
  );
  const totalDeskEligible = stages[9]?.passedCount ?? 0;
  const totalDroppedAcrossStages = stages.reduce((sum, s) => sum + s.droppedCount, 0);
  const isReconciled =
    stages[0]?.enteredCount === totalRecordsTraced &&
    totalDeskEligible + totalDroppedAcrossStages === totalRecordsTraced;

  const reconciliationNotes: string[] = [];
  if (collectorPreFilterDropped > 0) {
    reconciliationNotes.push(
      `Collectors discarded ${collectorPreFilterDropped} HTML cards before RawPrediction creation (missing fields or wrong/non-target date).`
    );
  }
  if (reconstructedFromStoredData) {
    reconciliationNotes.push(
      'Diagnostics reconstructed deterministically from stored daily_reports, raw_predictions, and analyzed_predictions.'
    );
  }
  if (totalDeskEligible === 0 && totalRecordsTraced > 0) {
    const topCategory = (Object.entries(categoryTotals) as Array<[DiagnosticFailureCategory, number]>)
      .sort((a, b) => b[1] - a[1])[0];
    reconciliationNotes.push(
      `Zero Desk Eligible picks: ${totalRecordsTraced} records were excluded or consolidated; leading drop category was ${topCategory[0]} (${topCategory[1]} records, ${pct(topCategory[1], totalRecordsTraced)}%).`
    );
  }

  return {
    dateKey,
    generatedAt: new Date().toISOString(),
    modelVersion: report.modelVersion,
    reconstructedFromStoredData,
    reconciliation: {
      reportedTotalRawCollected: report.totalRawCollected,
      totalRecordsTraced,
      collectorPreFilterDropped,
      storageRowDiscrepancy,
      totalDeskEligible,
      totalExcludedOrMerged: totalDroppedAcrossStages,
      isReconciled,
      notes: reconciliationNotes,
    },
    stages,
    categoryTotals,
    bySource,
    bySport,
    byMarket,
    byRejectionReason,
    examples,
    systemIssues,
    ...(includeRecordTraces ? { records: traces } : {}),
  };
}

function escapeCsvCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function serializeDiagnosticsToCsv(report: ScanDiagnosticsReport): string {
  const lines: string[] = [];
  lines.push(
    [
      'raw_id',
      'date_key',
      'source',
      'section',
      'sport',
      'competition',
      'fixture',
      'start_time_wat',
      'market',
      'selection',
      'quoted_odds',
      'estimated_probability',
      'expected_value',
      'confidence',
      'decision',
      'outcome',
      'first_failed_stage',
      'first_failed_stage_name',
      'primary_category',
      'all_rejection_reasons',
      'explanation',
    ].join(',')
  );

  for (const r of report.records ?? []) {
    const failedStageName = r.firstFailedStage
      ? STAGE_NAME_MAP.get(r.firstFailedStage) ?? ''
      : '';
    const reasonCodes = r.rejectionReasons
      .map((x) => `[S${x.stage}:${x.category}] ${x.code}`)
      .join(' | ');
    lines.push(
      [
        r.rawId,
        report.dateKey,
        r.sourceName,
        r.sectionName,
        r.sport,
        r.competition,
        r.fixture,
        r.startTime,
        r.market,
        r.selection,
        r.odds ?? '',
        r.estimatedProbability !== null ? r.estimatedProbability.toFixed(4) : '',
        r.expectedValue !== null ? r.expectedValue.toFixed(4) : '',
        r.confidence ?? '',
        r.decision,
        r.outcome,
        r.firstFailedStage ?? '',
        failedStageName,
        r.primaryCategory ?? '',
        reasonCodes,
        r.explanation,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  return lines.join('\n');
}
