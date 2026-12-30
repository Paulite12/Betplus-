import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import type {
  AnalyzedPrediction,
  ConfidenceLevel,
  DecisionStatus,
  SourceAgreementStatus,
} from '../../src/types/prediction';
import type { DeduplicatedCandidate } from '../collectors/deduplicator';
import { ACTIVE_MODEL_VERSION, getSettledPredictionsForCalibration } from '../db';
import { isPostgresConfigured } from '../postgresDb';
import {
  calculateExpectedValue,
  calculateImpliedProbability,
  classifyConfidenceAndDecision,
  classifyValue,
  getLagosTimeMinutes,
  isFixtureAlreadyStarted,
} from '../logic/marketMath';
import { gatherExternalResearch, type ExternalFixtureResearch } from './externalResearch';
import { verifyCandidateClaims } from './claimVerifier';
import { classifyEvidenceAndTier } from './evidenceClassifier';
import type { ModelValidationStatus } from './modelCoverageMatrix';
import {
  evaluateCandidateQuantitative,
  type QuantModelEvaluation,
} from './quantModels';
import {
  evaluateSourceCalibratedTierB,
  loadCachedSourceCalibrationTable,
  type SourceCalibrationSegmentStats,
} from './sourceCalibration';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export interface GeminiStartupHealth {
  configured: boolean;
  verified: boolean;
  model: string;
  mode: 'GEMINI_ACTIVE' | 'TEMPLATE_FALLBACK';
  reason: string;
  checkedAt: string | null;
}

let geminiStartupHealth: GeminiStartupHealth = {
  configured: false,
  verified: false,
  model: DEFAULT_GEMINI_MODEL,
  mode: 'TEMPLATE_FALLBACK',
  reason: 'Not yet verified at startup; using quantitative template fallback.',
  checkedAt: null,
};

export function getConfiguredGeminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

export function getGeminiHealthStatus(): GeminiStartupHealth {
  return { ...geminiStartupHealth };
}

/**
 * Verifies the configured GEMINI_MODEL once at startup via models.get (zero generation quota).
 * On missing key, invalid/404 model, auth failure, or timeout, switches cleanly to TEMPLATE_FALLBACK.
 */
export async function verifyGeminiModelAtStartup(opts?: {
  model?: string;
  probeFn?: (model: string) => Promise<void>;
  hasApiKey?: boolean;
}): Promise<GeminiStartupHealth> {
  const model = (opts?.model ?? getConfiguredGeminiModel()).trim();
  const apiKey = process.env.GEMINI_API_KEY;
  const configured =
    opts?.hasApiKey ?? Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY' && apiKey.trim().length >= 10);
  const checkedAt = new Date().toISOString();

  if (!configured) {
    geminiStartupHealth = {
      configured: false,
      verified: false,
      model,
      mode: 'TEMPLATE_FALLBACK',
      reason: 'GEMINI_API_KEY not configured; using deterministic quantitative template fallback.',
      checkedAt,
    };
    console.warn(`[gemini] ${geminiStartupHealth.reason}`);
    return getGeminiHealthStatus();
  }

  try {
    if (opts?.probeFn) {
      await opts.probeFn(model);
    } else {
      const ai = getGeminiClient();
      if (!ai) {
        throw new Error('GEMINI_API_KEY unavailable');
      }
      await ai.models.get({ model });
    }
    geminiStartupHealth = {
      configured: true,
      verified: true,
      model,
      mode: 'GEMINI_ACTIVE',
      reason: `Verified Gemini model "${model}" at startup.`,
      checkedAt,
    };
    console.log(`[gemini] Verified model "${model}" — active for explanation layer.`);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const shortMsg = rawMsg.split('\n')[0].slice(0, 180);
    geminiStartupHealth = {
      configured: true,
      verified: false,
      model,
      mode: 'TEMPLATE_FALLBACK',
      reason: `Model "${model}" unavailable (${shortMsg}); using quantitative template fallback.`,
      checkedAt,
    };
    console.warn(`[gemini] ${geminiStartupHealth.reason}`);
  }

  return getGeminiHealthStatus();
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY' || apiKey.trim().length < 10) {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface GeminiBatchItemResult {
  candidateKey: string;
  probabilityAdjustment: number; // retained in response schema; must be 0 (quant model owns probability)
  hasAnalyticalConflict: boolean;
  hasUnresolvedRisk: boolean;
  sportFactorSummary: string;
  mainRiskWarning: string;
  recommendedDecision?: 'QUALIFY' | 'HIGH_RISK' | 'REJECT';
}

async function runGeminiBatchEvaluation(
  ai: GoogleGenAI,
  batch: Array<{
    candidate: DeduplicatedCandidate;
    baseProb: number;
    hasCompleteData: boolean;
    methodology: string;
    signals: string[];
    risks: string[];
  }>
): Promise<Map<string, GeminiBatchItemResult>> {
  const results = new Map<string, GeminiBatchItemResult>();
  if (batch.length === 0) return results;

  // Note: NEVER leak original website confidence or agreement count into AI evaluation
  const payload = batch.map((b) => ({
    candidateKey: b.candidate.candidateKey,
    sport: b.candidate.sport,
    competition: b.candidate.competition,
    fixture: b.candidate.fixture,
    startTime: b.candidate.startTime,
    market: b.candidate.market,
    selection: b.candidate.selection,
    bookmakerOrMarketOdds: b.candidate.bestOdds,
    quantitativeEstimatedProb: b.baseProb,
    hasCompleteStatisticalData: b.hasCompleteData,
    methodology: b.methodology,
    verifiedSignals: b.signals.slice(0, 6),
    identifiedDataGapsOrRisks: b.risks.slice(0, 3),
  }));

  try {
    const response = await ai.models.generateContent({
      model: getConfiguredGeminiModel(),
      contents: `Independently evaluate each sports prediction on its EXACT original market and selection (${batch.length} candidates).
Apply strict sport-specific reasoning:
- Football: goals/xG proxies, attacking & defensive rates, home/away splits, Elo strength gap, competition context, fixture congestion/rotation.
- Basketball: offensive/defensive ratings, pace, scoring efficiency, rebounds/turnovers, spread/total variance.
- Tennis / Table Tennis: player Elo, surface profile, serve/return edges, recent form, H2H, retirement risk.
- Ice Hockey / Handball: shot-rates, goaltending/defensive efficiency, scoring variance.

Evidence-Based 5-Tier Classification & Integrity Rules:
1. Evaluate ONLY the exact original market and selection. NEVER suggest replacement markets, alternative bets, or unrelated fixtures.
2. BetPulse classifies every prediction across five evidence-based tiers (VERY STRONG, STRONG, MODERATE, HIGH RISK, REJECTED) using statistical merit, market realism, and risk—NOT a rigid percentage threshold.
3. Set recommendedDecision="QUALIFY" when the original market/selection has coherent statistical backing without major unresolved contradictions (whether VERY STRONG, STRONG, or MODERATE).
4. Set hasUnresolvedRisk=true and recommendedDecision="HIGH_RISK" if severe match volatility, missing critical context, or an unresolved analytical/market conflict undermines reliability. Set recommendedDecision="REJECT" only when the bet has weak/incoherent probability, negative value with poor backing, or fatal contradictions.
5. Do not change the quantitative probability. Always return probabilityAdjustment=0; Gemini is an explanation and risk-review layer only.
6. NEVER invent statistics, injuries, suspensions, lineups, or probabilities not present in verifiedSignals. If data is missing, state so honestly.
7. Provide a concise 1-2 sentence sportFactorSummary (main evidence/findings) and a clear 1-sentence mainRiskWarning.

Candidates JSON:
${JSON.stringify(payload)}`,
      config: {
        systemInstruction:
          'You are an institutional quantitative sports analyst evaluating exact original betting markets across five evidence-based risk tiers. Return strictly structured JSON without inventing facts or hyping outcomes.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              candidateKey: { type: Type.STRING },
              probabilityAdjustment: { type: Type.NUMBER },
              hasAnalyticalConflict: { type: Type.BOOLEAN },
              hasUnresolvedRisk: { type: Type.BOOLEAN },
              sportFactorSummary: { type: Type.STRING },
              mainRiskWarning: { type: Type.STRING },
              recommendedDecision: { type: Type.STRING },
            },
            required: [
              'candidateKey',
              'probabilityAdjustment',
              'hasAnalyticalConflict',
              'hasUnresolvedRisk',
              'sportFactorSummary',
              'mainRiskWarning',
            ],
          },
        },
      },
    });

    const text = (response.text ?? '[]').trim();
    const parsed = JSON.parse(text) as GeminiBatchItemResult[];
    for (const item of parsed) {
      if (item && item.candidateKey) {
        results.set(item.candidateKey, item);
      }
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    let cleanMsg = rawMsg;
    try {
      const parsedErr = JSON.parse(rawMsg) as { error?: { code?: number; status?: string; message?: string } };
      if (parsedErr?.error?.message) {
        const firstLine = parsedErr.error.message.split('\n')[0];
        cleanMsg = `${parsedErr.error.code ?? ''} ${parsedErr.error.status ?? ''}: ${firstLine}`.trim();
      }
    } catch {
      // keep rawMsg
    }
    console.warn('[analyzer] Gemini batch evaluation fallback:', cleanMsg);
    throw new Error(cleanMsg);
  }

  return results;
}

function isFatalGeminiError(msg: string): boolean {
  return /429|403|401|RESOURCE_EXHAUSTED|PERMISSION_DENIED|UNAUTHENTICATED|API_KEY/i.test(msg);
}

export interface CandidateDiagnosticMeta {
  candidateKey: string;
  alreadySettledOnSite: boolean;
  alreadyStarted: boolean;
  settledStatusLabel?: string;
  hasMarketModelCoverage: boolean;
  hasCompleteStatisticalData: boolean;
  hasEmpiricalTeamStats: boolean;
  validationStatus?: ModelValidationStatus;
  isModelValidated?: boolean;
  evidenceStrength: number;
  marketImpliedFair: number | null;
  marketConflictDetected: boolean;
  aiConflict: boolean;
  aiUnresolvedRisk: boolean;
  aiForceReject: boolean;
}

export async function analyzeCandidates(
  candidates: DeduplicatedCandidate[],
  dateKey: string,
  nowDateKey: string,
  options?: {
    calibrationTable?: Map<string, SourceCalibrationSegmentStats>;
    forceRefreshCalibration?: boolean;
  }
): Promise<{
  analyzed: AnalyzedPrediction[];
  geminiUsed: boolean;
  geminiError: string | null;
  diagnosticMeta: Map<string, CandidateDiagnosticMeta>;
  externalStats?: {
    oddsApiMatched: number;
    footballDataMatched: number;
    apiSportsMatched: number;
    espnMatched?: number;
    providerWarnings?: string[];
  };
}> {
  const nowMinutesLagos = getLagosTimeMinutes();

  // Build (or reuse TTL-cached) BetPulse source-calibration table from settled WON/LOST history
  let calibrationTable: Map<string, SourceCalibrationSegmentStats> =
    options?.calibrationTable ?? new Map();
  if (!options?.calibrationTable && isPostgresConfigured()) {
    try {
      calibrationTable = await loadCachedSourceCalibrationTable(
        getSettledPredictionsForCalibration,
        { forceRefresh: options?.forceRefreshCalibration }
      );
    } catch (err) {
      console.warn('[analyzer] Source calibration cache warning:', err);
    }
  }

  // Gather genuine external statistical/standings/bookmaker consensus research strictly for candidate pool fixtures
  let researchMap = new Map<string, ExternalFixtureResearch>();
  let externalStats: {
    oddsApiMatched: number;
    footballDataMatched: number;
    apiSportsMatched: number;
    espnMatched?: number;
    providerWarnings?: string[];
  } = { oddsApiMatched: 0, footballDataMatched: 0, apiSportsMatched: 0, espnMatched: 0 };
  try {
    const resReport = await gatherExternalResearch(dateKey, candidates);
    researchMap = resReport.byFixture;
    externalStats = {
      ...resReport.stats,
      ...(resReport.providerWarnings.length > 0
        ? { providerWarnings: resReport.providerWarnings }
        : {}),
    };
  } catch (err) {
    console.warn('[analyzer] External research warning:', err);
  }

  const geminiHealth = getGeminiHealthStatus();
  const useTemplateFallback = geminiHealth.checkedAt !== null && geminiHealth.mode === 'TEMPLATE_FALLBACK';
  const ai = useTemplateFallback ? null : getGeminiClient();
  let geminiUsed = false;
  let geminiError: string | null = ai
    ? null
    : useTemplateFallback
      ? geminiHealth.reason
      : 'GEMINI_API_KEY not configured on server; quantitative baseline active.';

  const activeBatch: Array<{
    candidate: DeduplicatedCandidate;
    quant: QuantModelEvaluation;
    claimVerification: ReturnType<typeof verifyCandidateClaims>;
  }> = [];

  const staleResults: AnalyzedPrediction[] = [];
  const diagnosticMeta = new Map<string, CandidateDiagnosticMeta>();

  for (const cand of candidates) {
    const research = researchMap.get(cand.fixtureKey);
    const alreadySettledOnSite = Boolean(
      (cand.mergedContext.statusTextOnSource &&
        /won|lost|ft|finished/i.test(cand.mergedContext.statusTextOnSource)) ||
        (research?.eventVerification?.status &&
          /^(FINISHED|POSTPONED|CANCELLED|ABANDONED|FT|PST|CANC|ABD)$/i.test(
            research.eventVerification.status
          ))
    );
    const alreadyStarted = isFixtureAlreadyStarted(
      cand.dateKey,
      cand.startTime,
      nowDateKey,
      nowMinutesLagos,
      20
    );

    const quant = evaluateCandidateQuantitative({
      candidate: cand,
      research,
    });
    const claimVerification = verifyCandidateClaims(cand, research);
    if (claimVerification.hasContradiction) {
      for (const c of claimVerification.claims.filter((x) => x.status === 'CONTRADICTED')) {
        quant.risks.push(`Source claim contradicted: ${c.evidenceNote}`);
      }
    }
    const impliedProbability = calculateImpliedProbability(cand.bestOdds);

    if (alreadySettledOnSite || alreadyStarted) {
      const expectedValue = calculateExpectedValue(quant.estimatedProbability, cand.bestOdds);
      diagnosticMeta.set(cand.candidateKey, {
        candidateKey: cand.candidateKey,
        alreadySettledOnSite,
        alreadyStarted,
        settledStatusLabel:
          research?.eventVerification?.status ?? cand.mergedContext.statusTextOnSource,
        hasMarketModelCoverage: quant.hasMarketModelCoverage,
        hasCompleteStatisticalData: quant.hasCompleteStatisticalData,
        hasEmpiricalTeamStats: !quant.risks.some((r) =>
          /no match-specific team statistics|limited to nba|limited to nhl|not yet validated/i.test(r)
        ),
        validationStatus: quant.validationStatus,
        isModelValidated: quant.isModelValidated,
        evidenceStrength: quant.evidenceStrength,
        marketImpliedFair: quant.marketImpliedFair,
        marketConflictDetected: quant.marketConflictDetected,
        aiConflict: false,
        aiUnresolvedRisk: false,
        aiForceReject: false,
      });
      const id = crypto
        .createHash('sha1')
        .update(`${dateKey}|${cand.fixtureKey}|${cand.market}|${cand.selection}`)
        .digest('hex')
        .slice(0, 16);

      staleResults.push({
        id,
        dateKey,
        fixtureKey: cand.fixtureKey,
        sport: cand.sport,
        competition: cand.competition,
        fixture: cand.fixture,
        homeTeam: cand.homeTeam,
        awayTeam: cand.awayTeam,
        startTime: cand.startTime,
        market: cand.market,
        ourSelection: cand.selection,
        sourceIds: cand.sourceIds,
        sourceNames: cand.sourceNames,
        sourceAttributions: cand.sourceAttributions,
        odds: cand.bestOdds,
        impliedProbability,
        estimatedProbability: quant.estimatedProbability,
        expectedValue,
        valueClassification: classifyValue(quant.estimatedProbability, cand.bestOdds, expectedValue),
        confidence: 'REJECTED',
        decision: 'REJECTED',
        decisionReason: alreadySettledOnSite
          ? `Rejected: source or live feed already reported event as completed/postponed (${research?.eventVerification?.status ?? cand.mergedContext.statusTextOnSource}).`
          : `Rejected: scheduled start time (${cand.startTime} WAT) had already passed prior to analysis.`,
        supportingEvidence: quant.signals,
        riskFactors: ['Event already started, postponed, or completed before pre-match publication window.'],
        analyticalExplanation:
          'Excluded during pre-match verification because kickoff elapsed or event status is no longer open pre-match.',
        mainRiskWarning: 'Stale or in-progress fixture excluded to preserve pre-match integrity.',
        status: 'VOID',
        actualScore: null,
        settledAt: null,
        settlementNotes: null,
        modelVersion: ACTIVE_MODEL_VERSION,
        createdAt: new Date().toISOString(),
        sourceAgreement: 'REJECTED',
        methodology: quant.methodology,
        alternativeMarketsEvaluated: [],
        externalSignalsUsed: quant.externalSignalsUsed,
        modelEvaluation: quant.modelEvaluation,
        evidenceLevel: 'L0',
        tier: 'TIER_C',
        claimVerification: claimVerification.summary,
        pCons: quant.stage4Quant?.pCons ?? null,
        evCons: quant.stage4Quant?.evCons ?? null,
        uncertaintyLow: quant.stage4Quant?.uncertaintyLow ?? null,
        uncertaintyHigh: quant.stage4Quant?.uncertaintyHigh ?? null,
      });
      continue;
    }

    activeBatch.push({ candidate: cand, quant, claimVerification });
  }

  // Sort purely by independent statistical evidence strength (not source website count);
  // skip Gemini review for unsupported markets so they stay clearly source-only without spending quota.
  const prioritizedForGemini = [...activeBatch]
    .filter((item) => item.quant.hasMarketModelCoverage)
    .sort((a, b) => {
      const scoreA = a.quant.evidenceStrength + a.quant.estimatedProbability;
      const scoreB = b.quant.evidenceStrength + b.quant.estimatedProbability;
      return scoreB - scoreA;
    });

  const aiInsights = new Map<string, GeminiBatchItemResult>();
  if (ai && prioritizedForGemini.length > 0) {
    const batchSize = 30;
    const batches: Array<typeof activeBatch> = [];
    for (let i = 0; i < prioritizedForGemini.length; i += batchSize) {
      batches.push(prioritizedForGemini.slice(i, i + batchSize));
    }

    let abortedGemini = false;
    for (let i = 0; i < batches.length && !abortedGemini; i += 3) {
      const slice = batches.slice(i, i + 3);
      const settledBatches = await Promise.allSettled(
        slice.map((b) =>
          runGeminiBatchEvaluation(
            ai,
            b.map((x) => ({
              candidate: x.candidate,
              baseProb: x.quant.estimatedProbability,
              hasCompleteData: x.quant.hasCompleteStatisticalData,
              methodology: x.quant.methodology,
              signals: x.quant.signals,
              risks: x.quant.risks,
            }))
          )
        )
      );
      for (const res of settledBatches) {
        if (res.status === 'fulfilled') {
          for (const [k, v] of res.value.entries()) {
            aiInsights.set(k, v);
          }
        } else {
          const msg = res.reason instanceof Error ? res.reason.message : String(res.reason);
          if (!geminiError) {
            geminiError = `${msg} (sport-specific quantitative models active)`;
          }
          if (isFatalGeminiError(msg)) {
            abortedGemini = true;
          }
        }
      }
    }

    geminiUsed = aiInsights.size > 0;
    if (!geminiUsed && !geminiError) {
      geminiError = 'Gemini evaluation returned empty responses; sport-specific quantitative models preserved.';
    }
  }

  const fixtureSourceCount = new Map<string, Set<string>>();
  for (const item of activeBatch) {
    const set = fixtureSourceCount.get(item.candidate.fixtureKey) ?? new Set<string>();
    item.candidate.sourceIds.forEach((s) => set.add(s));
    fixtureSourceCount.set(item.candidate.fixtureKey, set);
  }

  const analyzedActive: AnalyzedPrediction[] = [];

  for (const item of activeBatch) {
    const { candidate: cand, quant, claimVerification } = item;
    const aiRes = aiInsights.get(cand.candidateKey);

    // Gemini may explain risks or reject a candidate, but it cannot modify the model probability.
    const estimatedProbability = Number(quant.estimatedProbability.toFixed(4));
    const chosenMarket = cand.market;
    const chosenSelection = cand.selection;
    const chosenOdds = cand.bestOdds;

    const impliedProbability = calculateImpliedProbability(chosenOdds);
    const expectedValue = calculateExpectedValue(estimatedProbability, chosenOdds);
    const hasConflict = Boolean(
      quant.marketConflictDetected ||
        claimVerification.hasContradiction ||
        aiRes?.hasAnalyticalConflict ||
        aiRes?.hasUnresolvedRisk ||
        aiRes?.recommendedDecision === 'HIGH_RISK'
    );
    const forceReject = aiRes?.recommendedDecision === 'REJECT';

    const totalSourcesOnFixture = fixtureSourceCount.get(cand.fixtureKey)?.size ?? cand.sourceIds.length;
    let sourceAgreement: SourceAgreementStatus =
      cand.sourceIds.length === totalSourcesOnFixture && totalSourcesOnFixture > 0
        ? 'AGREE_ALL'
        : 'AGREE_PARTIAL';

    const valueClassification = classifyValue(estimatedProbability, chosenOdds, expectedValue);

    const { confidence, decision } = classifyConfidenceAndDecision({
      estimatedProbability: quant.stage4Quant?.pCons ?? estimatedProbability,
      expectedValue: quant.stage4Quant?.evCons ?? expectedValue,
      evidenceStrength: quant.evidenceStrength,
      hasConflict,
      isStaleOrInvalid: false,
      hasCompleteStatisticalData: quant.hasCompleteStatisticalData,
      hasMarketModelCoverage: quant.hasMarketModelCoverage,
      isSportModelValidated: quant.isModelValidated,
      marketImpliedProbability: quant.marketImpliedFair,
      forceReject,
    });

    const sourceCalibration = evaluateSourceCalibratedTierB({
      sourceIds: cand.sourceIds,
      sport: cand.sport,
      competition: cand.competition,
      market: chosenMarket,
      selection: chosenSelection,
      odds: chosenOdds,
      calibrationTable,
    });

    const hasEmpiricalStats = !quant.risks.some((r) =>
      /no match-specific team statistics|limited to nba|limited to nhl|not yet validated/i.test(r)
    );
    const evidenceClass = classifyEvidenceAndTier({
      isModelValidated: quant.isModelValidated,
      hasMarketModelCoverage: quant.hasMarketModelCoverage,
      hasCompleteStatisticalData: quant.hasCompleteStatisticalData,
      hasEmpiricalTeamStats: hasEmpiricalStats,
      dataQuality: quant.modelEvaluation.dataQuality,
      dataFreshnessIsFresh: quant.modelEvaluation.dataFreshness.isFresh,
      hasClaimContradiction: claimVerification.hasContradiction,
      marketConflictDetected: quant.marketConflictDetected,
      hasAnalyticalConflict: Boolean(aiRes?.hasAnalyticalConflict),
      stage4Quant: quant.stage4Quant,
      sourceCalibration,
    });

    const isSourceCalibratedTierB =
      evidenceClass.calibrationLabel === 'source-calibrated' &&
      evidenceClass.qualificationTier === 'TIER_B' &&
      Boolean(sourceCalibration?.eligible) &&
      !forceReject &&
      !claimVerification.hasContradiction;

    const effectiveConfidence: ConfidenceLevel = isSourceCalibratedTierB
      ? 'MODERATE'
      : confidence;
    const effectiveDecision: DecisionStatus = isSourceCalibratedTierB
      ? 'PUBLISHED'
      : decision;
    const effectiveEstProb = isSourceCalibratedTierB && sourceCalibration
      ? sourceCalibration.posteriorMean
      : estimatedProbability;
    const effectiveEv = isSourceCalibratedTierB && sourceCalibration
      ? sourceCalibration.evAtMean
      : expectedValue;

    if (effectiveDecision === 'REJECTED') {
      sourceAgreement = 'DISAGREE_SOURCES';
    }

    let decisionReason: string;
    const evText = effectiveEv !== null ? `, EV ${(effectiveEv * 100).toFixed(1)}%` : '';
    const probPct = `${(effectiveEstProb * 100).toFixed(1)}%`;
    const evStrPct = `${(quant.evidenceStrength * 100).toFixed(0)}%`;

    if (isSourceCalibratedTierB && sourceCalibration) {
      decisionReason = `QUALIFIED (source-calibrated Tier B): ${sourceCalibration.reason}`;
    } else if (effectiveDecision === 'SOURCE_ONLY') {
      decisionReason = !quant.isModelValidated
        ? `SOURCE-ONLY (Model ${quant.validationStatus} — Not Yet Validated): ${cand.sport} (${cand.competition}) ${chosenMarket} uses ${quant.methodology} in shadow calibration mode only and is excluded from published picks and SportyBet Desk until live statistical validation is completed.`
        : `SOURCE-ONLY (Not Model-Qualified): ${cand.sport} / ${chosenMarket} lacks a validated quantitative probability model or verified statistical inputs on BetPulse. Retained as source-site reference only; excluded from published picks and SportyBet Desk.`;
    } else if (effectiveDecision === 'PUBLISHED') {
      decisionReason = `QUALIFIED (${effectiveConfidence}): ${quant.methodology} estimates ${probPct} with ${evStrPct} empirical evidence (${
        quant.hasCompleteStatisticalData ? 'complete statistical profile' : 'verified multi-signal profile'
      })${evText}. Eligible for SportyBet Desk.`;
    } else {
      const reasons: string[] = [];
      if (forceReject) {
        reasons.push('independent AI & statistical review rejected selection');
      }
      if (estimatedProbability < 0.56) {
        reasons.push(`estimated probability ${probPct} carries elevated outcome variance`);
      }
      if (!quant.hasCompleteStatisticalData) {
        reasons.push('incomplete statistical profile');
      }
      if (quant.evidenceStrength < 0.44) {
        reasons.push(`empirical evidence strength ${evStrPct} below qualification floor`);
      }
      if (hasConflict) {
        reasons.push('unresolved analytical or bookmaker conflict');
      }
      if (quant.marketImpliedFair !== null && estimatedProbability - quant.marketImpliedFair > 0.24) {
        reasons.push(
          `market implied ${(quant.marketImpliedFair * 100).toFixed(1)}% diverges from model (${probPct})`
        );
      }
      if (expectedValue !== null && expectedValue < -0.055) {
        reasons.push(`negative EV ${(expectedValue * 100).toFixed(1)}%`);
      }
      decisionReason =
        decision === 'RISKY'
          ? `HIGH RISK (Excluded from SportyBet Desk): ${reasons.join('; ') || 'elevated match variance'}.`
          : `REJECTED (Excluded from SportyBet Desk): ${reasons.join('; ') || 'insufficient statistical edge'}.`;
    }

    const rawSignal = quant.signals[0]
      ? quant.signals[0].replace(/\.+$/, '')
      : 'quantitative model & market consensus';
    const analyticalExplanation =
      aiRes?.sportFactorSummary ||
      `${cand.sport} ${chosenMarket} analysis for ${cand.fixture} (${cand.competition}): ${(
        estimatedProbability * 100
      ).toFixed(1)}% probability via ${quant.methodology} (${rawSignal}).`;

    const mainRiskWarning =
      aiRes?.mainRiskWarning ||
      quant.risks[0] ||
      'Outcome subject to pre-match team news and in-game variance.';

    const id = crypto
      .createHash('sha1')
      .update(`${dateKey}|${cand.fixtureKey}|${chosenMarket}|${chosenSelection}`)
      .digest('hex')
      .slice(0, 16);

    diagnosticMeta.set(cand.candidateKey, {
      candidateKey: cand.candidateKey,
      alreadySettledOnSite: false,
      alreadyStarted: false,
      hasMarketModelCoverage: quant.hasMarketModelCoverage,
      hasCompleteStatisticalData: quant.hasCompleteStatisticalData,
      hasEmpiricalTeamStats: !quant.risks.some((r) =>
        /no match-specific team statistics|limited to nba|limited to nhl|not yet validated/i.test(r)
      ),
      validationStatus: quant.validationStatus,
      isModelValidated: quant.isModelValidated,
      evidenceStrength: quant.evidenceStrength,
      marketImpliedFair: quant.marketImpliedFair,
      marketConflictDetected: quant.marketConflictDetected,
      aiConflict: Boolean(aiRes?.hasAnalyticalConflict),
      aiUnresolvedRisk: Boolean(aiRes?.hasUnresolvedRisk || aiRes?.recommendedDecision === 'HIGH_RISK'),
      aiForceReject: forceReject,
    });

    analyzedActive.push({
      id,
      dateKey,
      fixtureKey: cand.fixtureKey,
      sport: cand.sport,
      competition: cand.competition,
      fixture: cand.fixture,
      homeTeam: cand.homeTeam,
      awayTeam: cand.awayTeam,
      startTime: cand.startTime,
      market: chosenMarket,
      ourSelection: chosenSelection,
      sourceIds: cand.sourceIds,
      sourceNames: cand.sourceNames,
      sourceAttributions: cand.sourceAttributions,
      odds: chosenOdds,
      impliedProbability,
      estimatedProbability: effectiveEstProb,
      expectedValue: effectiveEv,
      valueClassification,
      confidence: effectiveConfidence,
      decision: effectiveDecision,
      decisionReason,
      supportingEvidence: (() => {
        const base =
          isSourceCalibratedTierB && sourceCalibration
            ? [sourceCalibration.reason, ...quant.signals]
            : [...quant.signals];
        if (cand.sourceIds.length >= 2) {
          base.push(
            `Repeated across ${cand.sourceIds.length} source sites — treated as one research lead only (no source-count probability boost).`
          );
        }
        return base;
      })(),
      riskFactors: quant.risks,
      analyticalExplanation,
      mainRiskWarning,
      status: 'PENDING',
      actualScore: null,
      settledAt: null,
      settlementNotes: null,
      modelVersion: ACTIVE_MODEL_VERSION,
      createdAt: new Date().toISOString(),
      sourceAgreement,
      methodology: quant.methodology,
      alternativeMarketsEvaluated: quant.alternativeOptions.slice(0, 6).map((a) => ({
        market: a.market,
        selection: a.selection,
        estimatedProbability: a.estimatedProbability,
        odds: a.odds,
        note: a.note,
      })),
      externalSignalsUsed: quant.externalSignalsUsed,
      modelEvaluation: quant.modelEvaluation,
      evidenceLevel: evidenceClass.evidenceLevel,
      tier: evidenceClass.qualificationTier,
      calibrationLabel: isSourceCalibratedTierB ? 'source-calibrated' : evidenceClass.calibrationLabel,
      sourceCalibration: isSourceCalibratedTierB && sourceCalibration
        ? {
            label: 'source-calibrated',
            segmentKey: sourceCalibration.segmentKey,
            sourceId: sourceCalibration.sourceId,
            sampleSize: sourceCalibration.sampleSize,
            wins: sourceCalibration.wins,
            losses: sourceCalibration.losses,
            rawHitRate: sourceCalibration.rawHitRate,
            priorDeVigProbability: sourceCalibration.priorDeVigProbability,
            shrinkageK: sourceCalibration.shrinkageK,
            posteriorMean: sourceCalibration.posteriorMean,
            ciLow: sourceCalibration.ciLow,
            ciHigh: sourceCalibration.ciHigh,
            evAtLowerBound: sourceCalibration.evAtLowerBound,
            evAtMean: sourceCalibration.evAtMean,
            parentPoolRate: sourceCalibration.parentPoolRate,
            parentSampleSize: sourceCalibration.parentSampleSize,
            multipleComparisonsM: sourceCalibration.multipleComparisonsM,
            zCritical: sourceCalibration.zCritical,
            ciLow95: sourceCalibration.ciLow95,
            ciHigh95: sourceCalibration.ciHigh95,
            adjustedCiLow: sourceCalibration.adjustedCiLow,
            evAtLowerBound95: sourceCalibration.evAtLowerBound95,
            evAtAdjustedLowerBound: sourceCalibration.evAtAdjustedLowerBound,
            forwardSampleSize: sourceCalibration.forwardSampleSize,
            forwardHitRate: sourceCalibration.forwardHitRate,
            demoted: sourceCalibration.demoted,
            demotionReason: sourceCalibration.demotionReason,
            splitSamplePassed: sourceCalibration.splitSamplePassed,
            backfilledCount: sourceCalibration.backfilledCount,
            settlementConfirmed: sourceCalibration.settlementConfirmed,
            sportybetMappingAvailable: sourceCalibration.sportybetMappingAvailable,
          }
        : undefined,
      claimVerification: claimVerification.summary,
      pCons: isSourceCalibratedTierB && sourceCalibration
        ? sourceCalibration.ciLow
        : quant.stage4Quant?.pCons ?? null,
      evCons: isSourceCalibratedTierB && sourceCalibration
        ? sourceCalibration.evAtLowerBound
        : quant.stage4Quant?.evCons ?? null,
      uncertaintyLow: isSourceCalibratedTierB && sourceCalibration
        ? sourceCalibration.ciLow
        : quant.stage4Quant?.uncertaintyLow ?? null,
      uncertaintyHigh: isSourceCalibratedTierB && sourceCalibration
        ? sourceCalibration.ciHigh
        : quant.stage4Quant?.uncertaintyHigh ?? null,
    });
  }

  return {
    analyzed: [...analyzedActive, ...staleResults],
    geminiUsed,
    geminiError,
    diagnosticMeta,
    externalStats,
  };
}
