export type SourceId = 'everydaywinningtips' | 'victorspredict' | 'bet360prediction';

export type ConfidenceLevel =
  | 'VERY STRONG'
  | 'STRONG'
  | 'MODERATE'
  | 'HIGH RISK'
  | 'SPECULATIVE'
  | 'REJECTED'
  | 'VERY HIGH CONFIDENCE'
  | 'HIGH CONFIDENCE'
  | 'MODERATE CONFIDENCE'
  | 'RISKY';

export type DecisionStatus = 'PUBLISHED' | 'RISKY' | 'REJECTED';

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
  | 'BLOCKED_ROBOTS';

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
  };
  collectedAt: string;
  isDuplicate: boolean;
  duplicateOfId: string | null;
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
  revision?: number;
  isLatestRevision?: boolean;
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
  byConfidence: PerformanceBreakdownRow[];
  byDate: Array<PerformanceBreakdownRow & { displayDate: string }>;
  byModelVersion: PerformanceBreakdownRow[];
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

export interface SystemStatusResponse {
  lagosDateKey: string;
  lagosDisplayDate: string;
  lagosTimeFormatted: string;
  nextScheduledScan: string;
  schedulerActive: boolean;
  schedulerCron: string;
  resultsCheckIntervalMinutes: number;
  isPipelineRunning: boolean;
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
  | 'VERIFIED'
  | 'GENERATED'
  | 'PENDING'
  | 'FAILED'
  | 'UNAVAILABLE';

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

export interface SportyBetDeskResponse {
  dateKey: string;
  displayDate: string;
  slips: SportyBetSlip[];
  versionHistory: SportyBetSlip[];
  verifications: SportyBetVerificationRecord[];
  unavailableVerifications: SportyBetVerificationRecord[];
  summary: {
    totalChecked: number;
    verifiedCount: number;
    unavailableCount: number;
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

