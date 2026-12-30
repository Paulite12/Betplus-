export type ActiveSourceId = 'everydaywinningtips' | 'bet360prediction';
// 'victorspredict' is permanently RETIRED and never scanned; kept in SourceId only for historical DB readability.
export type SourceId = ActiveSourceId | 'victorspredict';

export type ConfidenceLevel =
  | 'VERY STRONG'
  | 'STRONG'
  | 'MODERATE'
  | 'HIGH RISK'
  | 'SPECULATIVE'
  | 'SOURCE ONLY'
  | 'REJECTED'
  | 'VERY HIGH CONFIDENCE'
  | 'HIGH CONFIDENCE'
  | 'MODERATE CONFIDENCE'
  | 'RISKY';

export type DecisionStatus = 'PUBLISHED' | 'RISKY' | 'REJECTED' | 'SOURCE_ONLY';

export type SourceAgreementStatus =
  | 'AGREE_ALL'
  | 'AGREE_PARTIAL'
  | 'ALTERNATIVE_MARKET'
  | 'DISAGREE_SOURCES'
  | 'REJECTED';

export type PredictionStatus =
  | 'PENDING'
  | 'WON'
  | 'LOST'
  | 'VOID'
  | 'POSTPONED'
  | 'ABANDONED'
  | 'RESULT UNCONFIRMED'
  | 'PARTIALLY SETTLED';

export type ValueClassification =
  | 'HIGH_PROBABILITY'
  | 'GOOD_VALUE'
  | 'SPECULATIVE_ODDS'
  | 'LOW_VALUE';

export type SectionAccessStatus =
  | 'SCANNED'
  | 'EMPTY'
  | 'INACCESSIBLE_RESTRICTED'
  | 'INACCESSIBLE_ERROR'
  | 'BLOCKED_ROBOTS'
  | 'UNSCANNED';

export interface SectionAudit {
  url: string;
  sectionName: string;
  sportHint: string;
  categoryType: string;
  discoveredFrom: 'nav' | 'homepage' | 'sitemap' | 'sublink';
  status: SectionAccessStatus;
  httpStatus: number | null;
  rawCollected: number;
  validForToday: number;
  staleOrWrongDate: number;
  errorMessage?: string;
}

export interface SourceCoverageReport {
  sourceId: SourceId;
  sourceName: string;
  baseUrl: string;
  reachable: boolean;
  robotsAllowed: boolean;
  scanStatus: 'COMPLETE' | 'PARTIAL' | 'FAILED';
  coveragePercent?: number;
  sectionsDiscovered: number;
  sectionsAccessed: number;
  sectionsScanned: number;
  sectionsFailed: number;
  sectionsRestricted: number;
  sectionsUnscanned?: number;
  rawPredictionsCollected: number;
  uniqueFixturesCollected: number;
  marketsCollected: number;
  duplicateEntries: number;
  staleOrInvalidEntries: number;
  layoutFingerprint: string;
  layoutChanged: boolean;
  regressionAlerts?: string[];
  errorMessage?: string;
  sections: SectionAudit[];
}

export interface RawPrediction {
  id: string;
  dateKey: string;
  sourceId: SourceId;
  sourceName: string;
  sectionUrl: string;
  sectionName: string;
  sport: string;
  competition: string;
  fixture: string;
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  market: string;
  selection: string;
  odds: number | null;
  sourceConfidence: string | null;
  sourceWinProb: number | null;
  extraContext: {
    homeForm?: string[];
    awayForm?: string[];
    detailUrl?: string;
    criteriaNotes?: string[];
    probabilities1X2?: { home?: number; draw?: number; away?: number };
    statusTextOnSource?: string;
    sportClassification?: {
      status: 'IDENTIFIED' | 'UNKNOWN';
      confidence: 'HIGH' | 'MEDIUM' | 'LOW';
      reason: string;
      signals: string[];
      rawSourceSport?: string;
      rawSectionName?: string;
      rawLeague?: string;
    };
  };
  collectedAt: string;
  isDuplicate: boolean;
  duplicateOfId: string | null;
}

export type DataQualityLevel =
  | 'COMPLETE'
  | 'PARTIAL'
  | 'STALE'
  | 'MISSING'
  | 'SYNTHETIC_BLOCKED';

export type SettlementSupportStatus = 'SUPPORTED' | 'PARTIAL' | 'UNCONFIRMED';

export interface ModelEvaluationMetadata {
  sport: string;
  competition: string;
  fixtureKey: string;
  market: string;
  selection: string;
  modelProbability: number | null;
  sourcePublishedProbability: number | null;
  bookmakerImpliedProbability: number | null;
  modelVersion: string;
  validationStatus: ModelValidationStatus;
  dataQuality: DataQualityLevel;
  dataFreshness: {
    provider: string;
    fetchedAt?: string | null;
    isFresh: boolean;
    reason?: string;
  };
  estimatedUncertainty: number | null;
  settlementSupport: SettlementSupportStatus;
  settlementSupportReason: string;
  eligibilityOrRestrictionReason: string;
}

export interface SourceAttribution {
  sourceId: SourceId;
  sourceName: string;
  sectionName: string;
  sectionUrl: string;
  originalSelection: string;
  originalMarket: string;
  odds: number | null;
  sourceConfidence: string | null;
  sourceWinProb: number | null;
}

export type EvidenceLevel = 'L0' | 'L1' | 'L2' | 'L3';
export type QualificationTier = 'TIER_A' | 'TIER_B' | 'TIER_C';

export interface VerifiedSourceClaim {
  claimText: string;
  category: 'FORM' | 'SCORING' | 'TABLE_RANK' | 'H2H' | 'INJURY_LINEUP' | 'OTHER';
  status: 'VERIFIED' | 'CONTRADICTED' | 'UNVERIFIABLE';
  evidenceNote: string;
}

export interface ClaimVerificationSummary {
  verifiedCount: number;
  contradictedCount: number;
  unverifiableCount: number;
  hasContradiction: boolean;
  summary: string;
  claims: VerifiedSourceClaim[];
}

export interface AnalyzedPrediction {
  id: string;
  dateKey: string;
  fixtureKey: string;
  sport: string;
  competition: string;
  fixture: string;
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  market: string;
  ourSelection: string;
  sourceIds: SourceId[];
  sourceNames: string[];
  sourceAttributions: SourceAttribution[];
  odds: number | null;
  impliedProbability: number | null;
  estimatedProbability: number;
  expectedValue: number | null;
  valueClassification: ValueClassification;
  confidence: ConfidenceLevel;
  decision: DecisionStatus;
  decisionReason: string;
  supportingEvidence: string[];
  riskFactors: string[];
  analyticalExplanation: string;
  mainRiskWarning: string;
  status: PredictionStatus;
  actualScore: string | null;
  settledAt: string | null;
  settlementNotes: string | null;
  modelVersion: string;
  createdAt: string;
  sourceAgreement?: SourceAgreementStatus;
  methodology?: string;
  alternativeMarketsEvaluated?: Array<{
    market: string;
    selection: string;
    estimatedProbability: number;
    odds: number | null;
    note: string;
  }>;
  externalSignalsUsed?: string[];
  modelEvaluation?: ModelEvaluationMetadata;
  evidenceLevel?: EvidenceLevel;
  tier?: QualificationTier;
  calibrationLabel?: 'source-calibrated' | 'model-validated';
  sourceCalibration?: SourceCalibrationMeta | null;
  claimVerification?: ClaimVerificationSummary;
  pCons?: number | null;
  evCons?: number | null;
  uncertaintyLow?: number | null;
  uncertaintyHigh?: number | null;
  kickoffUtc?: string | null;
  revision?: number;
  isLatestRevision?: boolean;
  experimentalAssessment?: ExperimentalNonFootballAssessment | null;
}

export interface NonFootballBacktestMetrics {
  modelName: string;
  sampleSize: number;
  totalHistoricalMatches: number;
  hitRate: number;
  brierScore: number;
  logLoss: number;
  ece: number;
  baselineBrier: number;
  skillVsBaseline: number;
  deViggedBaselineAvailable: boolean;
  deViggedBaselineBrier: number | null;
  skillVsDeVigged: number | null;
  deViggedBaselineNote: string;
  minDate: string | null;
  maxDate: string | null;
}

export interface NonFootballSourceAuditEntry {
  sport: string;
  league: string;
  verifiedFreeSource: boolean;
  provider: string;
  termsStatus:
    | 'ALLOWED_WITH_ATTRIBUTION'
    | 'NON_COMMERCIAL_OPEN_DATA'
    | 'OPT_IN_UNOFFICIAL_FEED'
    | 'NO_VERIFIED_FREE_SOURCE';
  coverage: string;
  recency: string;
  terms: string;
  deViggedOddsAvailable: boolean;
  missingForValidation: string;
  matchKeywords: string[];
  evidenceLeagueKey: string | null;
}

export interface NonFootballResearchSourceRow extends NonFootballSourceAuditEntry {
  backtest: NonFootballBacktestMetrics | null;
}

export interface NonFootballResearchOverview {
  generatedAt: string | null;
  methodology: string;
  sources: NonFootballResearchSourceRow[];
}

export interface NonFootballMatchRatingDetail {
  matched: boolean;
  matchStatus: 'MATCHED' | 'STALE' | 'UNMATCHED_ENTITY' | 'AMBIGUOUS_ENTITY' | 'NO_DATASET';
  homeEntityName: string | null;
  awayEntityName: string | null;
  homeElo: number | null;
  awayElo: number | null;
  homeMatchesPlayed: number | null;
  awayMatchesPlayed: number | null;
  homeAsOfDate: string | null;
  awayAsOfDate: string | null;
  oldestAsOfDate: string | null;
  ageDays: number | null;
  maxAgeDays: number;
  surfaceUsed: string | null;
  homeAdvantageApplied: number | null;
  pHome: number | null;
  pAway: number | null;
  selectedDirection: 'HOME' | 'AWAY' | 'MATCH_WINNER_REFERENCE';
  independentProbability: number | null;
  sourceName: string | null;
  sourceLicense: string | null;
  note: string;
}

export interface ExperimentalNonFootballAssessment {
  badge:
    | 'Experimental (not validated)'
    | 'No independent data: source-only'
    | 'No independent data (stale)';
  hasIndependentData: boolean;
  leagueLabel: string;
  modelName: string | null;
  usesOdds: false;
  sourceName: string | null;
  termsStatus: NonFootballSourceAuditEntry['termsStatus'];
  terms: string | null;
  recencyNote: string | null;
  evidenceFor: string[];
  evidenceAgainst: string[];
  missingDataReason: string | null;
  ineligibleReason: string;
  backtest: NonFootballBacktestMetrics | null;
  matchRating?: NonFootballMatchRatingDetail | null;
}

export type FootballRejectionReasonCode =
  | 'MISSING_STATS_OR_DEFAULT_PROB'
  | 'AI_REVIEW_REJECTED'
  | 'NEGATIVE_EV'
  | 'HIGH_VARIANCE_RISKY'
  | 'MODEL_CONFLICT'
  | 'MARKET_UNMODELLED'
  | 'MODEL_TESTED_NOT_VALIDATED'
  | 'OTHER';

export interface FootballRejectionBreakdown {
  totalFootball: number;
  qualified: number;
  nonQualified: number;
  byDecision: {
    RISKY: number;
    SOURCE_ONLY: number;
    REJECTED: number;
  };
  reasons: Array<{
    code: FootballRejectionReasonCode;
    label: string;
    primaryCount: number;
    triggeredCount: number;
    sharePercent: number;
  }>;
  byMarket: Array<{
    market: string;
    count: number;
    topReasonCode: FootballRejectionReasonCode;
    topReasonLabel: string;
  }>;
}

export interface RatingsLeagueSummary {
  sport: string;
  leagueKey: string;
  entitiesCount: number;
  matchesApplied: number;
  latestMatchDate: string | null;
  oldestMatchDate: string | null;
  staleEntitiesCount: number;
  maxAgeDays: number;
  sourceLicense: string;
}

export interface BackfillPreviewReport {
  datesToScan: string[];
  unsettledAnalyzedCount: number;
  rawCandidateCount: number;
  bySport: Array<{
    sport: string;
    unsettledAnalyzed: number;
    rawCandidates: number;
    providerAvailable: boolean;
  }>;
  estimatedProviders: string[];
}

export interface SourceCalibrationMeta {
  label: 'source-calibrated';
  segmentKey: string;
  sourceId: string;
  sampleSize: number;
  wins: number;
  losses: number;
  rawHitRate: number;
  priorDeVigProbability: number;
  shrinkageK: number;
  posteriorMean: number;
  ciLow: number;
  ciHigh: number;
  evAtLowerBound: number | null;
  evAtMean: number | null;
  parentPoolRate?: number | null;
  parentSampleSize?: number;
  multipleComparisonsM?: number;
  zCritical?: number;
  ciLow95?: number;
  ciHigh95?: number;
  adjustedCiLow?: number;
  evAtLowerBound95?: number | null;
  evAtAdjustedLowerBound?: number | null;
  forwardSampleSize?: number;
  forwardHitRate?: number | null;
  demoted?: boolean;
  demotionReason?: string | null;
  splitSamplePassed?: boolean;
  backfilledCount?: number;
  settlementConfirmed: boolean;
  sportybetMappingAvailable: boolean;
}

export interface DailyReport {
  dateKey: string;
  displayDate: string;
  publishedAt: string;
  status: 'COMPLETE' | 'PARTIAL' | 'FAILED' | 'NOT_RUN';
  modelVersion: string;
  totalWebsitesScanned: number;
  totalSectionsDiscovered: number;
  totalSectionsScanned: number;
  totalRawCollected: number;
  totalUniqueFixtures: number;
  totalPublished: number;
  totalRisky: number;
  totalRejected: number;
  totalSourceOnly?: number;
  sportsCovered: string[];
  coverageReports: SourceCoverageReport[];
  regressionAlerts?: string[];
}

export interface ScanLogEntry {
  id: number;
  runId: string;
  dateKey: string;
  triggerType: 'SCHEDULED_7AM' | 'MANUAL' | 'RETRY' | 'RESULTS_CHECK' | 'STARTUP';
  status: 'STARTED' | 'COMPLETE' | 'PARTIAL' | 'FAILED';
  startedAt: string;
  finishedAt: string | null;
  summary: string;
  details: Record<string, unknown>;
  errorMessage: string | null;
}

export interface ResultVerificationLog {
  id: number;
  predictionId: string;
  dateKey: string;
  fixture: string;
  checkedAt: string;
  provider: string;
  outcomeStatus: PredictionStatus;
  actualScore: string | null;
  notes: string;
}

export interface ModelVersionInfo {
  version: string;
  createdAt: string;
  description: string;
  calibrationNotes: string;
  parameters: Record<string, unknown>;
}

export interface PerformanceBreakdownRow {
  key: string;
  total: number;
  won: number;
  lost: number;
  voided: number;
  pending: number;
  unconfirmed: number;
  settledNonVoid: number;
  winRate: number | null;
  avgEstimatedProb: number | null;
  avgImpliedProb: number | null;
  roiPercent: number | null;
  brierScore?: number | null;
  logLoss?: number | null;
  sampleSizeSufficient?: boolean;
  evaluationPeriod?: {
    fromDate: string | null;
    toDate: string | null;
  };
}

export interface RejectedOutcomeAuditRow {
  decision: string;
  total: number;
  settledNonVoid: number;
  won: number;
  lost: number;
  winRate: number | null;
  roiPercent: number | null;
  missedWinnersNote: string;
}

export interface PerformanceSummary {
  overall: {
    totalPredictions: number;
    won: number;
    lost: number;
    voided: number;
    pending: number;
    postponedOrAbandoned: number;
    unconfirmed: number;
    settledNonVoid: number;
    winRate: number | null;
    roiPercent: number | null;
    avgEstimatedProbability: number | null;
    brierScore: number | null;
    logLoss: number | null;
  };
  bySport: PerformanceBreakdownRow[];
  byCompetition: PerformanceBreakdownRow[];
  bySource: PerformanceBreakdownRow[];
  byMarket: PerformanceBreakdownRow[];
  byOddsRange?: PerformanceBreakdownRow[];
  byConfidence: PerformanceBreakdownRow[];
  byDate: Array<PerformanceBreakdownRow & { displayDate: string }>;
  byModelVersion: PerformanceBreakdownRow[];
  rejectedOutcomeAudit?: RejectedOutcomeAuditRow[];
  calibrationBuckets: Array<{
    bucketLabel: string;
    count: number;
    avgPredictedProb: number;
    actualWinRate: number | null;
  }>;
  sourceComparison: Array<{
    segment: string;
    sampleSize: number;
    won: number;
    lost: number;
    voided: number;
    pending: number;
    winRate: number | null;
    avgEstimatedProb: number | null;
    roiPercent: number | null;
  }>;
  betpulseVsSources?: Array<{
    website: string;
    websiteTotal: number;
    websiteSettled: number;
    websiteWinRate: number | null;
    websiteRoiPercent: number | null;
    betpulseSelectedTotal: number;
    betpulseSelectedSettled: number;
    betpulseWinRate: number | null;
    betpulseRoiPercent: number | null;
    rejectedTotal: number;
  }>;
  learningInsights: {
    sampleSizeSufficient: boolean;
    minimumSampleThreshold: number;
    settledCount: number;
    strongestSport: string | null;
    weakestMarket: string | null;
    calibrationDelta: number | null;
    recommendations: string[];
  };
}

export interface ProviderStatus {
  id: string;
  name: string;
  envVar: string;
  configured: boolean;
  purpose: string;
  statusLabel: 'OPERATIONAL' | 'NOT CONFIGURED';
}

export type BackgroundJobType =
  | 'DAILY_SCAN'
  | 'SOURCE_RETRY'
  | 'RESULTS_CHECK'
  | 'SPORTYBET_VERIFY'
  | 'SPORTYBET_BUILD';

export type BackgroundJobStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED';

export interface BackgroundJobCheckpoint {
  completedSources?: SourceId[];
  currentSource?: SourceId | null;
  completedSections?: number;
  totalSections?: number;
  message?: string;
  details?: Record<string, unknown>;
}

export interface BackgroundJobRecord {
  id: string;
  jobType: BackgroundJobType;
  dateKey: string;
  idempotencyKey: string | null;
  status: BackgroundJobStatus;
  payload: Record<string, unknown>;
  checkpoint: BackgroundJobCheckpoint;
  progressPercent: number;
  currentStage: string;
  processedItems: number;
  totalItems: number;
  attempt: number;
  maxAttempts: number;
  runAfter: string;
  lockOwner: string | null;
  lockExpiresAt: string | null;
  resultSummary: string | null;
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}

export type SchedulerAuthorityMode = 'external' | 'in_process';

export interface SystemStatusResponse {
  lagosDateKey: string;
  lagosDisplayDate: string;
  lagosTimeFormatted: string;
  nextScheduledScan: string;
  schedulerActive: boolean;
  schedulerCron: string;
  schedulerAuthority?: SchedulerAuthorityMode;
  resultsCheckIntervalMinutes: number;
  isPipelineRunning: boolean;
  databaseConfigured?: boolean;
  activeJob?: BackgroundJobRecord | null;
  recentJobs?: BackgroundJobRecord[];
  lastSuccessfulScan: string | null;
  activeModelVersion: string;
  providers: ProviderStatus[];
  sportybetMaxSelections?: number;
  adminPasscodeRequired?: boolean;
}

export type SlipCategory =
  | 'BEST_SELECTIONS'
  | 'TWO_ODDS'
  | 'THREE_TO_SEVEN_ODDS'
  | 'TEN_ODDS'
  | 'MAXIMUM_ODDS';

export type SportyBetAvailabilityStatus =
  | 'VERIFIED'
  | 'ODDS_CHANGED'
  | 'MARKET_UNAVAILABLE'
  | 'SUSPENDED'
  | 'EVENT_NOT_FOUND'
  | 'UNVERIFIED';

export type BookingCodeStatus =
  | 'NONE'
  | 'QUEUED'
  | 'GENERATING'
  | 'VERIFIED'
  | 'GENERATED'
  | 'STALE'
  | 'EXPIRED'
  | 'INVALID'
  | 'PENDING'
  | 'FAILED'
  | 'UNAVAILABLE';

export type EventNotFoundReasonCode =
  | 'LEAGUE_NOT_LISTED'
  | 'KICKOFF_MISMATCH'
  | 'TEAM_ALIAS'
  | 'MARKET_NOT_OFFERED'
  | 'UNSUPPORTED_SPORT'
  | 'DATE_WINDOW_MISMATCH';

export type DeVigMethod =
  | '1X2_DERIVED'
  | 'TOTAL_2_NORM'
  | 'STANDARD_BOOK'
  | 'DNB_CONDITIONAL'
  | 'FALLBACK_OVERROUND';

export interface SportyBetVerificationRecord {
  id: string;
  dateKey: string;
  predictionId: string;
  fixture: string;
  sport: string;
  competition: string;
  startTime: string;
  market: string;
  selection: string;
  sourceOdds: number | null;
  sportybetEventId: string | null;
  sportybetHomeTeam: string | null;
  sportybetAwayTeam: string | null;
  sportybetStartTime: string | null;
  sportybetMarketId: string | null;
  sportybetMarketDesc: string | null;
  sportybetSpecifier: string | null;
  sportybetOutcomeId: string | null;
  sportybetOutcomeDesc: string | null;
  sportybetOdds: number | null;
  oddsDeltaPercent: number | null;
  matchConfidence?: number | null;
  matchDetails?: string | null;
  availabilityStatus: SportyBetAvailabilityStatus;
  notFoundReasonCode?: EventNotFoundReasonCode | null;
  marketOutcomeOdds?: number[];
  marketProbability?: number | null;
  marketUncertainty?: number | null;
  marketPCons?: number | null;
  marketMargin?: number | null;
  expectedReturnPer100?: number | null;
  pushProbability?: number | null;
  deVigMethod?: DeVigMethod | null;
  exactBookDeVig?: boolean;
  probabilitySource?: 'MODEL_BLEND' | 'MARKET_BASED' | 'MODEL_ONLY';
  blendWeight?: number | null;
  expectedLossRate?: number | null;
  notes: string;
  verifiedAt: string;
}

export interface SportyBetSlipSelection {
  predictionId: string;
  sport: string;
  competition: string;
  fixture: string;
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  market: string;
  ourSelection: string;
  confidence: ConfidenceLevel;
  estimatedProbability: number;
  sourceOdds: number | null;
  sportybetEventId: string;
  sportybetMarketId: string;
  sportybetSpecifier: string;
  sportybetOutcomeId: string;
  sportybetMarketDesc: string;
  sportybetOutcomeDesc: string;
  sportybetOdds: number;
  oddsDeltaPercent: number | null;
  reasonForSelection: string;
  riskNote: string;
  legStatus: PredictionStatus;
  actualScore: string | null;
}

export interface SportyBetSlip {
  id: string;
  dateKey: string;
  displayDate: string;
  category: SlipCategory;
  categoryLabel: string;
  version: number;
  isActive: boolean;
  status: 'READY' | 'PARTIAL' | 'UNAVAILABLE' | 'INSUFFICIENT_PICKS';
  targetRangeLabel: string;
  combinedOdds: number;
  estimatedProbability: number;
  isCorrelated: boolean;
  correlationNotes: string;
  riskLevel: 'LOW' | 'MODERATE' | 'ELEVATED' | 'HIGH';
  riskSummary: string;
  explanation: string;
  closestAlternative: boolean;
  selections: SportyBetSlipSelection[];
  bookingCode: string | null;
  shareUrl: string | null;
  bookingCodeStatus: BookingCodeStatus;
  bookingCodeVerifiedAt: string | null;
  bookingCodeError: string | null;
  settlementStatus: PredictionStatus;
  settledAt: string | null;
  lastVerifiedAt: string;
  createdAt: string;
  effectiveSettledOdds?: number | null;
  settledLegCount?: number;
  pendingLegCount?: number;
  riskProfile?: Stage4RiskProfile;
  targetTier?: Stage4TargetTier;
  approvalStatus?: SportyBetApprovalStatus;
  policyVersion?: string;
  modelVersion?: string;
  evCons?: number;
  pJoint?: number;
  pCons?: number;
}

export interface SportyBetRequestLog {
  id: number;
  dateKey: string;
  operation: string;
  endpoint: string;
  status: 'OK' | 'FAILED';
  httpStatus: number | null;
  bizCode: number | null;
  message: string;
  createdAt: string;
}

export type SportyBetApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface SportyBetSelectionApproval {
  dateKey: string;
  predictionId: string;
  approvalStatus: SportyBetApprovalStatus;
  note: string | null;
  updatedAt: string;
}

export interface BlockedSportMarketReadiness {
  sport: string;
  marketFamily: string;
  candidateCount: number;
  settledCount: number;
  minRequired: number;
  progressLabel: string;
  wins: number;
  losses: number;
  settlementConfirmed: boolean;
  settlementProviderAvailable: boolean;
  sportybetMappingAvailable: boolean;
  modelValidated: boolean;
  missingPieces: string[];
  missingPieceSummary: string;
  readinessStatus:
    | 'CALIBRATED_READY'
    | 'NEEDS_SETTLED_HISTORY'
    | 'MISSING_MAPPING'
    | 'MISSING_SETTLEMENT'
    | 'MISSING_MODEL';
}

export interface SportyBetDeskResponse {
  dateKey: string;
  displayDate: string;
  slips: SportyBetSlip[];
  versionHistory: SportyBetSlip[];
  verifications: SportyBetVerificationRecord[];
  unavailableVerifications: SportyBetVerificationRecord[];
  approvals?: Record<string, SportyBetSelectionApproval>;
  boundApprovals?: Record<string, BoundSelectionApproval>;
  candidateEvaluations?: CandidateEvaluationRecord[];
  stage4Tickets?: Stage4Ticket[];
  activePolicyVersion?: string;
  deskDiagnostics?: {
    autoBookingCodesEnabled: boolean;
    autoDeskEnabled: boolean;
    killSwitchActive: boolean;
    killSwitchReason: string;
    probeStatus: 'VERIFIED' | 'UNVERIFIED' | 'FAILED';
    probeError: string | null;
    probeCheckedAt: string | null;
    circuitBreakerState: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
    circuitBreakerError: string | null;
    qualifiedCandidatesCount: number;
    verifiedCandidatesCount: number;
    activeTicketsCount: number;
    mintedCodesCount: number;
    reasons: string[];
    blockedReadiness?: BlockedSportMarketReadiness[];
    unknownCompetitions?: Array<{
      competition: string;
      count: number;
      sports: string[];
      sampleFixture: string;
    }>;
    unmatchedReasonBreakdown?: Array<{
      code: string;
      count: number;
    }>;
  };
  summary: {
    totalChecked: number;
    verifiedCount: number;
    unavailableCount: number;
    approvedCount?: number;
    rejectedCount?: number;
    pendingApprovalCount?: number;
    lastVerifiedAt: string | null;
    maxSelectionsCap: number;
  };
}

export interface SportyBetCategoryPerformanceRow {
  category: SlipCategory;
  categoryLabel: string;
  totalSlips: number;
  won: number;
  lost: number;
  voided: number;
  pending: number;
  partiallySettled?: number;
  unconfirmed: number;
  winRate: number | null;
  avgCombinedOdds: number | null;
  avgEstProbability: number | null;
  roiPercent: number | null;
  riskProfile?: Stage4RiskProfile;
  targetTier?: Stage4TargetTier;
}

export interface SportyBetHistoryResponse {
  slips: SportyBetSlip[];
  totals: {
    totalTickets: number;
    won: number;
    lost: number;
    voided: number;
    partiallySettled: number;
    pending: number;
    unconfirmed: number;
  };
}

export type DiagnosticStageNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export type DiagnosticFailureCategory =
  | 'GENUINE_REJECTION'
  | 'MISSING_DATA'
  | 'UNSUPPORTED_MARKET'
  | 'STALE_FIXTURE'
  | 'DUPLICATE'
  | 'SYSTEM_ERROR';

export interface DiagnosticReasonEntry {
  code: string;
  label: string;
  category: DiagnosticFailureCategory;
  stage: DiagnosticStageNumber;
  detail: string;
}

export interface DiagnosticStageSummary {
  stage: DiagnosticStageNumber;
  name: string;
  description: string;
  enteredCount: number;
  passedCount: number;
  droppedCount: number;
  passRatePercent: number;
  dropRateOfTotalPercent: number;
}

export interface DiagnosticBreakdownRow {
  key: string;
  totalCollected: number;
  deskEligible: number;
  dropped: number;
  eligibleRatePercent: number;
  genuineRejections: number;
  missingData: number;
  unsupportedMarket: number;
  staleFixture: number;
  duplicates: number;
  systemErrors: number;
}

export interface DiagnosticReasonBreakdownRow {
  code: string;
  label: string;
  category: DiagnosticFailureCategory;
  stage: DiagnosticStageNumber;
  primaryDropCount: number;
  totalOccurrences: number;
  percentOfTotalCollected: number;
}

export interface DiagnosticExampleRecord {
  rawId: string;
  sourceId: SourceId;
  sourceName: string;
  sport: string;
  competition: string;
  fixture: string;
  startTime: string;
  market: string;
  selection: string;
  odds: number | null;
  estimatedProbability: number | null;
  expectedValue: number | null;
  firstFailedStage: DiagnosticStageNumber;
  firstFailedStageName: string;
  primaryCategory: DiagnosticFailureCategory;
  primaryReasonCode: string;
  primaryReasonLabel: string;
  explanation: string;
  reasons: DiagnosticReasonEntry[];
}

export interface DiagnosticRecordTrace {
  rawId: string;
  candidateKey: string | null;
  sourceId: SourceId;
  sourceName: string;
  sectionName: string;
  sport: string;
  competition: string;
  fixture: string;
  startTime: string;
  market: string;
  selection: string;
  odds: number | null;
  estimatedProbability: number | null;
  expectedValue: number | null;
  confidence: ConfidenceLevel | null;
  decision: DecisionStatus | 'DUPLICATE_MERGED' | 'DROPPED';
  outcome: 'DESK_ELIGIBLE' | 'DUPLICATE_MERGED' | 'EXCLUDED';
  firstFailedStage: DiagnosticStageNumber | null;
  primaryCategory: DiagnosticFailureCategory | null;
  rejectionReasons: DiagnosticReasonEntry[];
  explanation: string;
}

export interface ScanDiagnosticsReport {
  dateKey: string;
  generatedAt: string;
  modelVersion: string;
  reconstructedFromStoredData: boolean;
  reconciliation: {
    reportedTotalRawCollected: number;
    totalRecordsTraced: number;
    collectorPreFilterDropped: number;
    storageRowDiscrepancy: number;
    totalDeskEligible: number;
    totalExcludedOrMerged: number;
    isReconciled: boolean;
    notes: string[];
  };
  stages: DiagnosticStageSummary[];
  categoryTotals: Record<DiagnosticFailureCategory, number>;
  bySource: DiagnosticBreakdownRow[];
  bySport: DiagnosticBreakdownRow[];
  byMarket: DiagnosticBreakdownRow[];
  byRejectionReason: DiagnosticReasonBreakdownRow[];
  examples: DiagnosticExampleRecord[];
  systemIssues: Array<{
    severity: 'ERROR' | 'WARNING';
    scope: 'SOURCE' | 'PROVIDER' | 'STORAGE' | 'COLLECTOR';
    title: string;
    detail: string;
  }>;
  records?: DiagnosticRecordTrace[];
}

export type ModelValidationStatus =
  | 'IMPLEMENTED'
  | 'TESTED'
  | 'SOURCE_ONLY'
  | 'VALIDATED'
  | 'PRODUCTION_READY'
  | 'UNSUPPORTED';

export interface SportCoverageSpec {
  sport: string;
  modelName: string;
  modelVersion?: string;
  statisticalMethod: string;
  validationStatus: ModelValidationStatus;
  deskPublishAllowed: boolean;
  supportedCompetitionsLabel: string;
  supportedMarkets: string[];
  excludedMarkets: string[];
  statisticalDataRequirements: string[];
  freeDataSources: string[];
  dataFreshnessPolicy?: {
    maxAgeHours: number;
    liveStatsFeedConnected: boolean;
    notes: string;
  };
  calibrationEvidence?: {
    minimumSampleThreshold: number;
    settledSampleSize: number;
    evidenceStatus: 'VERIFIED' | 'PENDING_LIVE_SAMPLE' | 'UNVERIFIED';
    notes: string;
  };
  settlementAvailability?: {
    status: SettlementSupportStatus;
    supportedRules: string[];
    gaps: string[];
  };
  explicitRestrictionReason?: string;
  knownLimitations: string[];
  testsPassed: string[];
}

export interface ModelCoverageResponse {
  modelVersion: string;
  sports: SportCoverageSpec[];
}

export interface Stage3RegistrySourceDto {
  id: SourceId;
  name: string;
  baseUrl: string;
  adapterId: string;
  status: 'ACTIVE' | 'RETIRED';
  sourceTimezone: string;
  robotsPolicy: string;
  notes?: string;
}

export interface Stage3SectionCoverageRow {
  sectionUrl: string;
  sectionLabel: string;
  rawSportLabel: string | null;
  classifiedSport: string | null;
  kind: string;
  status: string;
  pagesAttempted: number;
  pagesSucceeded: number;
  pagesFailed: number;
  predictionsExtracted: number;
  unparsedCount: number;
  invalidCount: number;
  capTruncated: boolean;
  errorClass: string | null;
  reason: string | null;
}

export interface Stage3SportCoverageRow {
  sport: string;
  sectionsCount: number;
  predictionsExtracted: number;
  normalizedOk: number;
  unparsedCount: number;
  invalidCount: number;
  ambiguousCount: number;
  conflictsCount: number;
  staleCount: number;
}

export interface Stage3SourceCoverageSummary {
  sourceId: SourceId;
  sourceName: string;
  status: 'ACTIVE' | 'RETIRED';
  sectionsDiscovered: number;
  sectionsScanned: number;
  sectionsFailed: number;
  sectionsRestricted: number;
  pagesAttempted: number;
  pagesSucceeded: number;
  pagesFailed: number;
  predictionsExtracted: number;
  normalizedOk: number;
  unparsedCount: number;
  invalidCount: number;
  ambiguousCount: number;
  conflictsCount: number;
  staleCount: number;
  duplicatesCount: number;
  summaryText: string;
  sections: Stage3SectionCoverageRow[];
  bySport: Stage3SportCoverageRow[];
}

export interface Stage3CoverageApiResponse {
  scanRunId: string | null;
  dateKey: string;
  windowStartUtc: string | null;
  windowEndUtc: string | null;
  status: string;
  sources: Stage3SourceCoverageSummary[];
  totals: {
    sectionsDiscovered: number;
    sectionsScanned: number;
    pagesAttempted: number;
    pagesSucceeded: number;
    predictionsExtracted: number;
    normalizedOk: number;
    unparsedCount: number;
    invalidCount: number;
  };
}

// ============================================================
// STAGE 4: MULTI-SPORT TICKET ENGINE, SNAPSHOTS & ELIGIBILITY
// ============================================================

export type EligibilityDisposition =
  | 'RETAINED'
  | 'DOWNGRADED'
  | 'REJECTED'
  | 'SOURCE_ONLY'
  | 'AWAITING_VERIFICATION';

export type EligibilityReasonCode =
  | 'ELIGIBLE'
  | 'MISSING_PREDICTION'
  | 'DECISION_NOT_PUBLISHED'
  | 'STATUS_NOT_PENDING'
  | 'MODEL_VERSION_MISMATCH'
  | 'MISSING_OR_STALE_MODEL_EVIDENCE'
  | 'UNVALIDATED_MODEL_OR_MARKET'
  | 'UNSUPPORTED_COMPETITION'
  | 'UNCONFIRMED_SETTLEMENT'
  | 'PERIOD_MARKET_EXCLUDED'
  | 'MISSING_SPORTYBET_MAPPING'
  | 'ODDS_SNAPSHOT_MISSING'
  | 'ODDS_SNAPSHOT_EXPIRED'
  | 'MARKET_UNAVAILABLE_OR_SUSPENDED'
  | 'UNKNOWN_OR_STARTED_KICKOFF'
  | 'INVALID_PROBABILITY'
  | 'CONFIDENCE_FLOOR_FAILED'
  | 'NEGATIVE_EV_AT_LIVE_ODDS'
  | 'LOW_DATA_QUALITY'
  | 'HIGH_DIVERGENCE'
  | 'FORGED_OR_MISSING_METHODOLOGY'
  | 'DISAGREEING_SOURCES'
  | 'AWAITING_USER_APPROVAL'
  | 'APPROVAL_BINDING_MISMATCH';

export type Stage4RiskProfile = 'LOW_RISK' | 'MODERATE_RISK' | 'CALCULATED_RISK';

export type Stage4TargetTier = 'TWO_ODDS' | 'THREE_TO_SEVEN_ODDS' | 'TEN_ODDS' | 'MAX_REASONABLE';

export interface OddsSnapshotRecord {
  id: string;
  dateKey: string;
  predictionId: string;
  sportybetEventId: string;
  sportybetMarketId: string;
  sportybetSpecifier: string;
  sportybetOutcomeId: string;
  sportybetMarketDesc: string;
  sportybetOutcomeDesc: string;
  sportybetOdds: number;
  sourceOdds: number | null;
  availabilityStatus: SportyBetAvailabilityStatus;
  marketOutcomeOdds?: number[];
  marketProbability?: number | null;
  marketUncertainty?: number | null;
  marketMargin?: number | null;
  expectedReturnPer100?: number | null;
  pushProbability?: number | null;
  deVigMethod?: DeVigMethod | null;
  exactBookDeVig?: boolean;
  fetchedAt: string;
  expiresAt: string;
}

export interface BoundSelectionApproval extends SportyBetSelectionApproval {
  predictionRevision: number;
  oddsSnapshotId: string | null;
  policyVersion: string;
}

export interface CandidateEvaluationRecord {
  id: string;
  dateKey: string;
  predictionId: string;
  predictionRevision: number;
  sport: string;
  competition: string;
  fixture: string;
  marketFamily: string;
  lineType: string;
  selection: string;
  pRaw: number | null;
  pCons: number | null;
  pPrior: number | null;
  shrinkageWeight: number | null;
  dataQualityScore: number;
  modelReliability: number;
  evRaw: number | null;
  evCons: number | null;
  validationStatus: ModelValidationStatus;
  disposition: EligibilityDisposition;
  reasonCodes: EligibilityReasonCode[];
  explanation: string;
  policyVersion: string;
  oddsSnapshotId: string | null;
  createdAt: string;
}

export type TicketLane = 'VALUE' | 'SUPPORTED';

export interface Stage4TicketLeg {
  id: string;
  ticketId: string;
  legOrder: number;
  predictionId: string;
  predictionRevision: number;
  sport: string;
  competition: string;
  fixture: string;
  startTime: string;
  market: string;
  selection: string;
  pRaw: number;
  pCons: number;
  odds: number;
  oddsSnapshotId: string;
  sportybetEventId: string;
  sportybetMarketId: string;
  sportybetSpecifier: string;
  sportybetOutcomeId: string;
  correlationGroup: string;
  legExplanation: string;
  lane?: TicketLane;
  laneLabel?: string | null;
  expectedLossRate?: number | null;
  legEvRaw?: number | null;
  legEvCons?: number | null;
  probabilitySource?: 'MODEL_BLEND' | 'MARKET_BASED' | 'MODEL_ONLY';
  probabilityLabel?: string | null;
  marketProbability?: number | null;
  marketUncertainty?: number | null;
  marketMargin?: number | null;
  expectedReturnPer100?: number | null;
  hitProbability?: number | null;
  pushProbability?: number | null;
  deVigMethod?: DeVigMethod | null;
  blendWeight?: number | null;
  resultsTrackingAvailable?: boolean;
  resultsTrackingNote?: string | null;
}

export interface DeskLaneScorecard {
  lane: TicketLane;
  sampleSize: number;
  wins: number;
  losses: number;
  pendingCount: number;
  voidCount: number;
  predictedHitRate: number | null;
  actualHitRate: number | null;
  calibrationGap: number | null;
  brierScore: number | null;
  roi: number | null;
  excludedUntrackedCount?: number;
}

export interface DeskScorecardResponse {
  generatedAt: string;
  supportedLaneEnabled: boolean;
  supportedLaneFlagOn: boolean;
  supportedLaneAutoDisabled: boolean;
  supportedLaneAutoDisableReason: string | null;
  thresholds: {
    minSettledForAutoDisable: number;
    maxBrierScore: number;
    minRoi: number;
    maxCalibrationGap: number;
  };
  lanes: {
    VALUE: DeskLaneScorecard;
    SUPPORTED: DeskLaneScorecard;
  };
}

export interface MeasuredLiftMetrics {
  sampleSize: number;
  wins: number;
  losses: number;
  hitRate: number | null;
  brierScore: number | null;
  roi: number | null;
  avgOdds: number | null;
}

export interface MeasuredLiftSourceRow {
  sourceId: string;
  allPicks: MeasuredLiftMetrics;
  retainedPicks: MeasuredLiftMetrics;
  /** Positive means retained beats all picks. */
  hitRateLift: number | null;
  /** Positive means retained has lower (better) Brier score than all picks. */
  brierLift: number | null;
  /** Positive means retained has higher flat-unit ROI than all picks. */
  roiLift: number | null;
  hasMeasuredPositiveLift: boolean;
  note: string;
}

export interface MeasuredLiftResponse {
  generatedAt: string;
  includeBackfilled: boolean;
  totalSettledPredictions: number;
  totalRetainedSettled: number;
  overall: {
    allPicks: MeasuredLiftMetrics;
    retainedPicks: MeasuredLiftMetrics;
    hitRateLift: number | null;
    brierLift: number | null;
    roiLift: number | null;
  };
  bySource: MeasuredLiftSourceRow[];
}

export interface RejectedAlternativeRecord {
  id: string;
  ticketId: string;
  predictionId: string;
  fixture: string;
  sport: string;
  market: string;
  selection: string;
  disposition: EligibilityDisposition;
  reasonCodes: EligibilityReasonCode[];
  reasonText: string;
  scoreDelta: number | null;
}

export interface Stage4Ticket {
  id: string;
  dateKey: string;
  riskProfile: Stage4RiskProfile;
  targetTier: Stage4TargetTier;
  version: number;
  isActive: boolean;
  status: 'READY' | 'PARTIAL' | 'SHORTFALL' | 'UNAVAILABLE';
  combinedOdds: number;
  pNaive: number;
  pJoint: number;
  pCons?: number;
  pAllLose?: number;
  uncertaintyLow?: number;
  uncertaintyHigh?: number;
  correlationHaircut: number;
  expectedValue: number;
  evCons?: number;
  expectedReturnPer100?: number | null;
  avgMarketMargin?: number | null;
  maxMarketMargin?: number | null;
  hitProbability?: number | null;
  evidenceQuality?: string;
  supportedLegCount?: number;
  expiresAt?: string | null;
  lastRefreshedAt?: string | null;
  refreshCadenceMinutes?: number | null;
  driftStatus?: 'OK' | 'DRIFTED' | 'DISQUALIFIED';
  legSetHash?: string | null;
  shortfallReason: string | null;
  explanation: string;
  policyVersion: string;
  modelVersion: string;
  bookingCode: string | null;
  shareUrl: string | null;
  bookingCodeStatus: BookingCodeStatus;
  bookingCodeVerifiedAt: string | null;
  bookingCodeError: string | null;
  settlementStatus: PredictionStatus;
  approvalStatus?: SportyBetApprovalStatus;
  snapshotBundleHash?: string;
  legs: Stage4TicketLeg[];
  rejectedAlternatives: RejectedAlternativeRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface RankedSingleCandidate {
  predictionId: string;
  sport: string;
  competition: string;
  fixture: string;
  startTime: string;
  market: string;
  selection: string;
  odds: number;
  pRaw: number;
  pCons: number;
  evRaw: number;
  evCons: number;
  expectedReturnPer100?: number | null;
  marketMargin?: number | null;
  marketUncertainty?: number | null;
  pushProbability?: number | null;
  deVigMethod?: DeVigMethod | null;
  probabilitySource?: 'MODEL_BLEND' | 'MARKET_BASED' | 'MODEL_ONLY';
  probabilityLabel?: string | null;
  lane?: TicketLane;
  evidenceLevel: EvidenceLevel;
  tier: QualificationTier;
  compositeScore: number;
  explanation: string;
  mainRiskWarning: string;
  resultsTrackingAvailable?: boolean;
  resultsTrackingNote?: string | null;
  sourceIds?: string[];
  sourceTrackRecord?: {
    sourceId: string;
    sampleSize: number;
    hitRate: number | null;
    roi: number | null;
    shrunkRoi: number;
  } | null;
}

export interface CustomTicketRecord {
  id: string;
  parentTicketId: string;
  dateKey: string;
  riskProfile: Stage4RiskProfile;
  targetTier: Stage4TargetTier;
  version: number;
  status: 'ACTIVE' | 'EXPIRED' | 'INVALIDATED' | 'SINGLE_FALLBACK';
  removedLegIds: string[];
  legs: Stage4TicketLeg[];
  metrics: {
    combinedOdds: number;
    pNaive: number;
    pJoint: number;
    pCons: number;
    pAllLose: number;
    correlationHaircut: number;
    expectedValue: number;
    evCons: number;
    uncertaintyLow: number;
    uncertaintyHigh: number;
    riskLabel: string;
  };
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ModelValidationRegistryRow {
  id: string;
  sport: string;
  competitionGroup: string;
  marketFamily: string;
  selectionSide?: string;
  lineBucket?: string;
  modelVersion: string;
  status: ModelValidationStatus;
  sampleSize: number;
  brierScore: number | null;
  deViggedBaselineBrier?: number | null;
  logLoss: number | null;
  calibrationEce: number | null;
  skillVsBaseline: number | null;
  bootstrapCiLow?: number | null;
  bootstrapCiHigh?: number | null;
  settlementConfirmed: boolean;
  missingEvidenceSummary: string;
  updatedAt: string;
}

export interface MarketRegistryRow {
  id: string;
  sport: string;
  canonicalMarketFamily: string;
  defaultLineType: string;
  settlementRuleId: string;
  settlementConfirmed: boolean;
  sportybetMappingAvailable: boolean;
  notes: string;
  updatedAt: string;
}



