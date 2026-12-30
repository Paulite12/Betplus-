import crypto from 'node:crypto';
import type {
  AnalyzedPrediction,
  BookingCodeStatus,
  BoundSelectionApproval,
  CandidateEvaluationRecord,
  OddsSnapshotRecord,
  RankedSingleCandidate,
  SlipCategory,
  SportyBetApprovalStatus,
  SportyBetHistoryResponse,
  SportyBetSlip,
  SportyBetSlipSelection,
  SportyBetVerificationRecord,
  Stage4RiskProfile,
  Stage4TargetTier,
  Stage4Ticket,
} from '../../src/types/prediction';
import {
  batchSetSportyBetApprovals,
  batchUpsertBoundSelectionApprovals,
  getActiveSportyBetSlipsByDate,
  getActiveStage4TicketsByDate,
  getAnalyzedPredictionsByDate,
  getBoundSelectionApprovalsByDate,
  getCandidateEvaluationsByDate,
  getLatestOddsSnapshotsByDate,
  getNextStage4TicketVersionMap,
  getSetting,
  getSettledPredictionsForCalibration,
  getSettledPredictionsForLift,
  getSportyBetAllTimeHistory,
  getSportyBetApprovalsByDate,
  getSportyBetHistorySlipsForVerification,
  getSportyBetSlipById,
  getSportyBetVerificationsByDate,
  getStage4TicketById,
  insertSportyBetRequestLog,
  saveCandidateEvaluations,
  saveOddsSnapshots,
  saveSportyBetVerifications,
  saveStage4TicketsVersioned,
  setSetting,
  setStage4TicketApproval,
  syncActiveTicketsSettlement,
  updateSportyBetSlipFields,
  updateStage4TicketBookingFields,
} from '../db';
import { buildSourceTrackRecordMap } from '../engine/measuredLift';
import {
  ACTIVE_POLICY_RULES,
  ACTIVE_POLICY_VERSION,
  evaluateEligibility,
  isOddsSnapshotFresh,
  toCandidateEvaluationRecord,
} from '../engine/eligibilityService';
import {
  evaluateSourceCalibratedTierB,
  loadCachedSourceCalibrationTable,
  type SourceCalibrationSegmentStats,
} from '../engine/sourceCalibration';
import {
  evaluateSupportedLaneEligibility,
  getSupportedLaneConfig,
} from '../engine/supportedLane';
import { loadSupportedLaneAutoDisableState } from './deskScorecard';
import { rankQualifiedSingles } from '../engine/evidenceClassifier';
import { runResultsVerification } from '../engine/resultsTracker';
import { assertAutomationAllowed, recordAuditEvent } from '../safety/controlPlane';
import {
  getLagosDateKey,
  getLagosTimeMinutes,
  isFixtureAlreadyStarted,
  minNormalizedConfidenceTier,
  normalizeConfidenceTier,
  recalculateConfidenceTierFromProbability,
} from '../logic/marketMath';
import {
  getLatestCapabilityProbe,
  SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
  type CapabilityProbeRecord,
} from './capabilityProbe';
import {
  calculateAccumulatorProbability,
  mapPredictionToSportyBetMarket,
  revalidateSlipAtLiveOdds,
  validateSportyBetSlipSelection,
  type MatchedCandidate,
} from './slipBuilder';
import {
  fetchSportyBetEventDetail,
  generateAndVerifySportyBetBookingCode,
  makeSportyBetSelectionKey,
  toOddsSnapshotRecord,
  verifyPredictionsOnSportyBet,
  verifySportyBetBookingCode,
} from './sportybetClient';
import {
  buildStage4Tickets,
  buildTicketSnapshotBundleHash,
  computeAdaptiveRefreshSchedule,
  computeLegSetHash,
  RISK_PROFILE_CONFIG,
  type TicketCandidateInput,
} from './ticketEngine';
import {
  buildDailyFiveSlips,
  isDailyAutoSlipTicket,
  MIN_DAILY_SLIP_ODDS,
  type EventExposureEntry,
} from './dailyBetSlips';

export async function getSportyBetMaxSelectionsCap(): Promise<number> {
  const val = Number(await getSetting('sportybet_max_selections', '12'));
  return Number.isFinite(val) && val >= 3 && val <= 25 ? val : 12;
}

export async function setSportyBetMaxSelectionsCap(cap: number): Promise<number> {
  const clamped = Math.max(3, Math.min(25, Math.round(cap)));
  await setSetting('sportybet_max_selections', String(clamped));
  return clamped;
}

function buildVerificationRecords(
  dateKey: string,
  verification: Awaited<ReturnType<typeof verifyPredictionsOnSportyBet>>
): SportyBetVerificationRecord[] {
  const nowIso = new Date().toISOString();
  return [
    ...verification.matchedCandidates.map((m) => ({
      id: crypto.createHash('sha1').update(`${dateKey}|${m.prediction.id}`).digest('hex').slice(0, 16),
      dateKey,
      predictionId: m.prediction.id,
      fixture: m.prediction.fixture,
      sport: m.prediction.sport,
      competition: m.prediction.competition,
      startTime: m.prediction.startTime,
      market: m.prediction.market,
      selection: m.prediction.ourSelection,
      sourceOdds: m.prediction.odds,
      sportybetEventId: m.sportybetEventId,
      sportybetHomeTeam: m.sportybetHomeTeam,
      sportybetAwayTeam: m.sportybetAwayTeam,
      sportybetStartTime: m.sportybetStartTime,
      sportybetMarketId: m.sportybetMarketId,
      sportybetMarketDesc: m.sportybetMarketDesc,
      sportybetSpecifier: m.sportybetSpecifier || null,
      sportybetOutcomeId: m.sportybetOutcomeId,
      sportybetOutcomeDesc: m.sportybetOutcomeDesc,
      sportybetOdds: m.sportybetOdds,
      oddsDeltaPercent: m.oddsDeltaPercent,
      matchConfidence: m.matchConfidence ?? null,
      matchDetails: m.matchDetails ?? null,
      availabilityStatus: m.availabilityStatus,
      notFoundReasonCode: null,
      marketOutcomeOdds: m.marketOutcomeOdds,
      marketProbability: m.marketProbability ?? null,
      marketUncertainty: m.marketUncertainty ?? null,
      marketMargin: m.marketMargin ?? null,
      expectedReturnPer100: m.expectedReturnPer100 ?? null,
      pushProbability: m.pushProbability ?? null,
      deVigMethod: m.deVigMethod ?? null,
      marketPCons:
        typeof m.marketProbability === 'number' && typeof m.marketUncertainty === 'number'
          ? Number(Math.max(0.01, Math.min(0.98, m.marketProbability - m.marketUncertainty)).toFixed(4))
          : null,
      exactBookDeVig: m.exactBookDeVig,
      probabilitySource: typeof m.marketProbability === 'number' ? ('MARKET_BASED' as const) : undefined,
      blendWeight: typeof m.marketProbability === 'number' ? 0 : null,
      expectedLossRate:
        typeof m.marketProbability === 'number' && typeof m.marketUncertainty === 'number'
          ? Number(
              Math.max(
                0,
                Math.min(
                  1,
                  1 -
                    Math.max(0.01, Math.min(0.98, m.marketProbability - m.marketUncertainty)) -
                    (m.pushProbability ?? 0)
                )
              ).toFixed(4)
            )
          : null,
      notes: m.notes,
      verifiedAt: nowIso,
    })),
    ...verification.unavailableRecords.map((u) => ({
      id: crypto.createHash('sha1').update(`${dateKey}|${u.prediction.id}`).digest('hex').slice(0, 16),
      dateKey,
      predictionId: u.prediction.id,
      fixture: u.prediction.fixture,
      sport: u.prediction.sport,
      competition: u.prediction.competition,
      startTime: u.prediction.startTime,
      market: u.prediction.market,
      selection: u.prediction.ourSelection,
      sourceOdds: u.prediction.odds,
      sportybetEventId: u.sportybetEventId,
      sportybetHomeTeam: u.sportybetHomeTeam,
      sportybetAwayTeam: u.sportybetAwayTeam,
      sportybetStartTime: u.sportybetStartTime,
      sportybetMarketId: u.sportybetMarketId,
      sportybetMarketDesc: u.sportybetMarketDesc,
      sportybetSpecifier: u.sportybetSpecifier,
      sportybetOutcomeId: u.sportybetOutcomeId,
      sportybetOutcomeDesc: u.sportybetOutcomeDesc,
      sportybetOdds: null,
      oddsDeltaPercent: null,
      matchConfidence: u.matchConfidence,
      matchDetails: u.matchDetails,
      availabilityStatus: u.availabilityStatus,
      notFoundReasonCode: u.notFoundReasonCode ?? null,
      notes: u.notes,
      verifiedAt: nowIso,
    })),
  ];
}

export async function verifySportyBetCandidatesForDate(dateKey?: string): Promise<{
  ok: boolean;
  dateKey: string;
  sportybetReachable: boolean;
  verifiedCount: number;
  unavailableCount: number;
  verifications: SportyBetVerificationRecord[];
  message: string;
}> {
  const targetDateKey = dateKey ?? getLagosDateKey();
  const predictions = await getAnalyzedPredictionsByDate(targetDateKey);
  if (predictions.length === 0) {
    return {
      ok: false,
      dateKey: targetDateKey,
      sportybetReachable: true,
      verifiedCount: 0,
      unavailableCount: 0,
      verifications: [],
      message: `No BetPulse predictions found for ${targetDateKey}. Run the daily prediction scan first.`,
    };
  }

  const onLog = (entry: Parameters<typeof insertSportyBetRequestLog>[0] extends infer T ? Omit<T, 'dateKey'> : never) => {
    void insertSportyBetRequestLog({ dateKey: targetDateKey, ...entry }).catch((error) =>
      console.warn('[sportybet] request log write failed:', error)
    );
  };

  const verification = await verifyPredictionsOnSportyBet({
    predictions,
    dateKey: targetDateKey,
    onLog,
  });

  const verificationRecords = buildVerificationRecords(targetDateKey, verification);
  await saveSportyBetVerifications(targetDateKey, verificationRecords);
  if (verification.oddsSnapshots.length > 0) {
    await saveOddsSnapshots(verification.oddsSnapshots);
  }

  // Persist Stage 4 candidate evaluation ledger for ALL predictions on the date (fail-closed visibility)
  const snapByPred = new Map<string, OddsSnapshotRecord>(
    verification.oddsSnapshots.map((s) => [s.predictionId, s])
  );
  const verifByPred = new Map<string, SportyBetVerificationRecord>(
    verificationRecords.map((v) => [v.predictionId, v])
  );
  const [boundApprovals, calibrationTable] = await Promise.all([
    getBoundSelectionApprovalsByDate(targetDateKey),
    loadCachedSourceCalibrationTable(getSettledPredictionsForCalibration).catch(
      () => new Map<string, SourceCalibrationSegmentStats>()
    ),
  ]);
  const now = new Date();
  const evalRecords: CandidateEvaluationRecord[] = predictions.map((pred) => {
    const snap = snapByPred.get(pred.id) ?? null;
    const verif = verifByPred.get(pred.id);
    const liveOdds = snap?.sportybetOdds ?? verif?.sportybetOdds ?? null;
    const sourceCalibration = evaluateSourceCalibratedTierB({
      sourceIds: pred.sourceIds,
      sport: pred.sport,
      competition: pred.competition,
      market: pred.market,
      selection: pred.ourSelection,
      odds: liveOdds ?? pred.odds,
      calibrationTable,
    });
    const evalRes = evaluateEligibility({
      prediction: pred,
      liveOdds,
      availabilityStatus: snap?.availabilityStatus ?? verif?.availabilityStatus ?? null,
      oddsSnapshot: snap,
      oddsSnapshotId: snap?.id ?? null,
      boundApproval: boundApprovals.get(pred.id) ?? null,
      sourceCalibration,
      requireLiveOdds: true,
      requireUserApproval: false,
      requireFutureKickoff: true,
      now,
    });
    return toCandidateEvaluationRecord({
      prediction: pred,
      evaluation: evalRes,
      oddsSnapshotId: snap?.id ?? null,
      createdAt: now.toISOString(),
    });
  });
  await saveCandidateEvaluations(evalRecords);

  return {
    ok: verification.sportybetReachable,
    dateKey: targetDateKey,
    sportybetReachable: verification.sportybetReachable,
    verifiedCount: verification.matchedCandidates.length,
    unavailableCount: verification.unavailableRecords.length,
    verifications: await getSportyBetVerificationsByDate(targetDateKey),
    message: verification.sportybetReachable
      ? `Checked ${verificationRecords.length} model-qualified candidate(s): ${verification.matchedCandidates.length} available on SportyBet Nigeria (${verification.unavailableRecords.length} unavailable). Review & approve picks before generating slips.`
      : 'SportyBet Nigeria feed could not be reached; candidate verification deferred.',
  };
}

export async function buildDailySportyBetDesk(params: {
  dateKey?: string;
  onlyCategory?: SlipCategory;
}): Promise<{
  ok: boolean;
  dateKey: string;
  sportybetReachable: boolean;
  awaitingApproval?: boolean;
  slips: SportyBetSlip[];
  verifiedCount: number;
  unavailableCount: number;
  message: string;
}> {
  const dateKey = params.dateKey ?? getLagosDateKey();
  const deskGate = await assertAutomationAllowed('AUTO_DESK');
  if (!deskGate.allowed) {
    return {
      ok: false,
      dateKey,
      sportybetReachable: true,
      slips: [],
      verifiedCount: 0,
      unavailableCount: 0,
      message: deskGate.reason || 'Automated SportyBet desk is paused by safety controls.',
    };
  }
  const predictions = await getAnalyzedPredictionsByDate(dateKey);

  if (predictions.length === 0) {
    return {
      ok: false,
      dateKey,
      sportybetReachable: true,
      slips: [],
      verifiedCount: 0,
      unavailableCount: 0,
      message: `No BetPulse predictions found for ${dateKey}. Run the daily prediction scan first.`,
    };
  }

  const onLog = (entry: Parameters<typeof insertSportyBetRequestLog>[0] extends infer T ? Omit<T, 'dateKey'> : never) => {
    void insertSportyBetRequestLog({ dateKey, ...entry }).catch((error) => console.warn('[sportybet] request log write failed:', error));
  };

  const verification = await verifyPredictionsOnSportyBet({
    predictions,
    dateKey,
    onLog,
  });

  const verificationRecords = buildVerificationRecords(dateKey, verification);
  await saveSportyBetVerifications(dateKey, verificationRecords);
  if (verification.oddsSnapshots.length > 0) {
    await saveOddsSnapshots(verification.oddsSnapshots);
  }

  const [approvals, boundApprovals, calibrationTable] = await Promise.all([
    getSportyBetApprovalsByDate(dateKey),
    getBoundSelectionApprovalsByDate(dateKey),
    loadCachedSourceCalibrationTable(getSettledPredictionsForCalibration).catch(
      () => new Map<string, SourceCalibrationSegmentStats>()
    ),
  ]);
  const snapByPred = new Map<string, OddsSnapshotRecord>(
    verification.oddsSnapshots.map((s) => [s.predictionId, s])
  );
  const now = new Date();
  const evalRecords: CandidateEvaluationRecord[] = predictions.map((pred) => {
    const snap = snapByPred.get(pred.id) ?? null;
    const liveOdds = snap?.sportybetOdds ?? null;
    const sourceCalibration = evaluateSourceCalibratedTierB({
      sourceIds: pred.sourceIds,
      sport: pred.sport,
      competition: pred.competition,
      market: pred.market,
      selection: pred.ourSelection,
      odds: liveOdds ?? pred.odds,
      calibrationTable,
    });
    const evalRes = evaluateEligibility({
      prediction: pred,
      liveOdds,
      availabilityStatus: snap?.availabilityStatus ?? null,
      oddsSnapshot: snap,
      oddsSnapshotId: snap?.id ?? null,
      approvalStatus: approvals.get(pred.id)?.approvalStatus ?? null,
      boundApproval: boundApprovals.get(pred.id) ?? null,
      sourceCalibration,
      requireLiveOdds: true,
      requireUserApproval: false,
      requireFutureKickoff: true,
      now,
    });
    return toCandidateEvaluationRecord({
      prediction: pred,
      evaluation: evalRes,
      oddsSnapshotId: snap?.id ?? null,
      createdAt: now.toISOString(),
    });
  });
  await saveCandidateEvaluations(evalRecords);

  let builtTicketCount = 0;
  let dailyCount = 0;
  let maxExposureObserved = 0;

  if (verification.sportybetReachable) {
    const maxSelectionsCap = await getSportyBetMaxSelectionsCap();
    const buildRes = await buildStage4TicketsForDate({
      dateKey,
      maxSelectionsCap,
      requireUserApproval: false,
      refreshFromSportyBet: false,
    }).catch((err) => {
      console.warn('[sportybet] ticket build warn:', err);
      return null;
    });

    const dailyRes = await buildDailyAutoSlipsForDate({ dateKey }).catch((err) => {
      console.warn('[sportybet] daily 5-slip auto-build warn:', err);
      return null;
    });

    builtTicketCount = buildRes?.tickets.length ?? 0;
    dailyCount = dailyRes?.tickets.filter((t) => t.legs.length > 0).length ?? 0;
    maxExposureObserved = dailyRes?.maxExposureObserved ?? 0;
  }

  await syncActiveTicketsSettlement(dateKey);
  await verifyAllSportyBetHistoryCodes({ dateKey, triggerResultsCheck: false }).catch((err) =>
    console.warn('[sportybet] post-build history code verification warn:', err)
  );

  return {
    ok: true,
    dateKey,
    sportybetReachable: verification.sportybetReachable,
    slips: [],
    verifiedCount: verification.matchedCandidates.length,
    unavailableCount: verification.unavailableRecords.length,
    message: verification.sportybetReachable
      ? `Verified ${verification.matchedCandidates.length} market(s) on SportyBet Nigeria, auto-built ${dailyCount} diversified daily bet slip(s) (max ${maxExposureObserved}/2 slips per match) and ${builtTicketCount} matrix ticket(s).`
      : 'SportyBet Nigeria could not be reached; existing launched slips, predictions, and booking codes were preserved.',
  };
}

export interface DeskServiceDeps {
  getActiveSportyBetSlipsByDate: typeof getActiveSportyBetSlipsByDate;
  getSportyBetSlipById: typeof getSportyBetSlipById;
  getSportyBetHistorySlipsForVerification: typeof getSportyBetHistorySlipsForVerification;
  getSportyBetAllTimeHistory: typeof getSportyBetAllTimeHistory;
  getAnalyzedPredictionsByDate: typeof getAnalyzedPredictionsByDate;
  getSportyBetApprovalsByDate: typeof getSportyBetApprovalsByDate;
  fetchSportyBetEventDetail: typeof fetchSportyBetEventDetail;
  generateAndVerifySportyBetBookingCode: typeof generateAndVerifySportyBetBookingCode;
  verifySportyBetBookingCode: typeof verifySportyBetBookingCode;
  updateSportyBetSlipFields: typeof updateSportyBetSlipFields;
  updateStage4TicketBookingFields: typeof updateStage4TicketBookingFields;
  insertSportyBetRequestLog: typeof insertSportyBetRequestLog;
  syncActiveTicketsSettlement: typeof syncActiveTicketsSettlement;
  runResultsVerification: typeof runResultsVerification;
  now: () => Date;
}

const DEFAULT_DESK_DEPS: DeskServiceDeps = {
  getActiveSportyBetSlipsByDate,
  getSportyBetSlipById,
  getSportyBetHistorySlipsForVerification,
  getSportyBetAllTimeHistory,
  getAnalyzedPredictionsByDate,
  getSportyBetApprovalsByDate,
  fetchSportyBetEventDetail,
  generateAndVerifySportyBetBookingCode,
  verifySportyBetBookingCode,
  updateSportyBetSlipFields,
  updateStage4TicketBookingFields,
  insertSportyBetRequestLog,
  syncActiveTicketsSettlement,
  runResultsVerification,
  now: () => new Date(),
};

export async function verifyAllSportyBetHistoryCodes(
  options: {
    dateKey?: string;
    triggerResultsCheck?: boolean;
  } = {},
  deps: Partial<DeskServiceDeps> = {}
): Promise<{
  ok: boolean;
  checkedCodes: number;
  preKickoffVerifiedCount: number;
  preKickoffMismatchCount: number;
  settledUpdated: number;
  postKickoffOrSettledCount: number;
  totals: SportyBetHistoryResponse['totals'];
  message: string;
}> {
  const d: DeskServiceDeps = { ...DEFAULT_DESK_DEPS, ...deps };
  if (options.triggerResultsCheck) {
    // Always verify ALL unsettled predictions across prior days + today so no past-day code stays PENDING
    await d.runResultsVerification(undefined).catch((err) =>
      console.warn('[sportybet] results check before code verification warn:', err)
    );
  }

  const settledUpdated = await d.syncActiveTicketsSettlement(undefined);
  const slips = await d.getSportyBetHistorySlipsForVerification({ dateKey: options.dateKey });

  const nowDate = d.now();
  const nowIso = nowDate.toISOString();
  const nowDateKey = getLagosDateKey(nowDate);
  const nowMinutes = getLagosTimeMinutes(nowDate);

  let checkedCodes = 0;
  let preKickoffVerifiedCount = 0;
  let preKickoffMismatchCount = 0;
  let postKickoffOrSettledCount = 0;

  const shareCheckCache = new Map<
    string,
    Awaited<ReturnType<typeof verifySportyBetBookingCode>>
  >();

  for (const slip of slips) {
    const code = slip.bookingCode?.trim();
    if (!code) continue;
    checkedCodes++;

    const logDateKey = slip.dateKey;
    const onLog = (entry: {
      operation: string;
      endpoint: string;
      status: 'OK' | 'FAILED';
      httpStatus: number | null;
      bizCode: number | null;
      message: string;
    }) => {
      void d.insertSportyBetRequestLog({ dateKey: logDateKey, ...entry }).catch((error) =>
        console.warn('[sportybet] request log write failed:', error)
      );
    };

    const isSettledOutcome =
      slip.settlementStatus === 'WON' || slip.settlementStatus === 'LOST';
    const hasStartedOrSettledLeg = slip.selections.some(
      (sel) =>
        sel.legStatus !== 'PENDING' ||
        isFixtureAlreadyStarted(slip.dateKey, sel.startTime, nowDateKey, nowMinutes, 0)
    );

    if (isSettledOutcome || hasStartedOrSettledLeg) {
      postKickoffOrSettledCount++;
      await d.updateStage4TicketBookingFields({
        id: slip.id,
        lastRefreshedAt: nowIso,
      });
      continue;
    }

    const selectionSig = slip.selections
      .map((sel) =>
        makeSportyBetSelectionKey({
          eventId: sel.sportybetEventId,
          marketId: sel.sportybetMarketId,
          specifier: sel.sportybetSpecifier,
          outcomeId: sel.sportybetOutcomeId,
        })
      )
      .join('|');
    const cacheKey = `${code}::${selectionSig}`;

    let check = shareCheckCache.get(cacheKey);
    if (!check) {
      check = await d.verifySportyBetBookingCode(code, slip.selections, onLog);
      shareCheckCache.set(cacheKey, check);
    }

    if (check.valid) {
      preKickoffVerifiedCount++;
      await d.updateStage4TicketBookingFields({
        id: slip.id,
        bookingCode: check.shareCode,
        shareUrl: check.shareUrl,
        combinedOdds: check.combinedOdds ?? slip.combinedOdds,
        bookingCodeStatus: 'VERIFIED',
        bookingCodeVerifiedAt: nowIso,
        bookingCodeError: null,
        lastRefreshedAt: nowIso,
      });
    } else {
      preKickoffMismatchCount++;
      const hadVerifiedSlip =
        slip.bookingCodeStatus === 'VERIFIED' && Boolean(slip.bookingCode);
      if (hadVerifiedSlip) {
        // Preserve already-verified ticket snapshot while surfacing the verification discrepancy
        await d.updateStage4TicketBookingFields({
          id: slip.id,
          bookingCodeError: check.message,
          lastRefreshedAt: nowIso,
        });
      } else {
        await d.updateStage4TicketBookingFields({
          id: slip.id,
          bookingCodeStatus: 'FAILED',
          bookingCodeError: check.message,
          lastRefreshedAt: nowIso,
        });
      }
    }
  }

  const history = await d.getSportyBetAllTimeHistory();
  const { won, lost, pending } = history.totals;

  return {
    ok: true,
    checkedCodes,
    preKickoffVerifiedCount,
    preKickoffMismatchCount,
    settledUpdated,
    postKickoffOrSettledCount,
    totals: history.totals,
    message: `Verified ${checkedCodes} SportyBet code(s): ${won} WON, ${lost} LOST, ${pending} PENDING (${preKickoffVerifiedCount} pre-kickoff SportyBet share checks passed, ${postKickoffOrSettledCount} post-kickoff/settled preserved).`,
  };
}

export async function refreshActiveSlipsOdds(
  dateKey: string,
  deps: Partial<DeskServiceDeps> = {}
): Promise<{
  ok: boolean;
  slips: SportyBetSlip[];
  updatedCount: number;
  issues: string[];
  message: string;
}> {
  const d: DeskServiceDeps = { ...DEFAULT_DESK_DEPS, ...deps };
  const slips = await d.getActiveSportyBetSlipsByDate(dateKey);
  if (slips.length === 0) {
    return {
      ok: false,
      slips: [],
      updatedCount: 0,
      issues: [],
      message: `No SportyBet slips found for ${dateKey}. Generate slips first.`,
    };
  }

  const [predictions, approvals] = await Promise.all([
    d.getAnalyzedPredictionsByDate(dateKey),
    d.getSportyBetApprovalsByDate(dateKey),
  ]);
  const predMap = new Map(predictions.map((p) => [p.id, p]));
  const onLog = (entry: {
    operation: string;
    endpoint: string;
    status: 'OK' | 'FAILED';
    httpStatus: number | null;
    bizCode: number | null;
    message: string;
  }) => {
    void d.insertSportyBetRequestLog({ dateKey, ...entry }).catch((error) =>
      console.warn('[sportybet] request log write failed:', error)
    );
  };

  // Collect all unique SportyBet event IDs across active slips
  const eventIds = Array.from(
    new Set(slips.flatMap((s) => s.selections.map((sel) => sel.sportybetEventId)))
  );
  const eventDetailMap = new Map<string, Awaited<ReturnType<typeof fetchSportyBetEventDetail>>>();
  for (let i = 0; i < eventIds.length; i += 8) {
    const slice = eventIds.slice(i, i + 8);
    const details = await Promise.all(slice.map((id) => d.fetchSportyBetEventDetail(id, onLog)));
    slice.forEach((id, idx) => eventDetailMap.set(id, details[idx]));
  }

  const liveChecksByPredId = new Map<
    string,
    { prediction: AnalyzedPrediction; mapped: ReturnType<typeof mapPredictionToSportyBetMarket> }
  >();
  for (const slip of slips) {
    for (const sel of slip.selections) {
      if (liveChecksByPredId.has(sel.predictionId)) continue;
      const ev = eventDetailMap.get(sel.sportybetEventId);
      const pred = predMap.get(sel.predictionId);
      if (!ev || !pred) continue;
      liveChecksByPredId.set(sel.predictionId, {
        prediction: pred,
        mapped: mapPredictionToSportyBetMarket(pred, ev),
      });
    }
  }

  const nowDate = d.now();
  const nowIso = nowDate.toISOString();
  let updatedCount = 0;
  const allIssues: string[] = [];

  for (const slip of slips) {
    if (slip.selections.length === 0) continue;
    const reval = revalidateSlipAtLiveOdds(slip, liveChecksByPredId, {
      approvals,
      now: nowDate,
    });
    if (reval.issues.length > 0) {
      allIssues.push(...reval.issues);
    }

    const legsRemoved = reval.updatedSelections.length < slip.selections.length;
    const allRemoved = reval.updatedSelections.length === 0;
    const hadVerifiedSlip = slip.bookingCodeStatus === 'VERIFIED' && Boolean(slip.bookingCode);

    // Never overwrite verified slip selections if live verification failed across all legs due to missing feed;
    // when genuine rejections/drops leave valid selections, preserve only verified surviving selections and invalidate stale booking code.
    if (hadVerifiedSlip && allRemoved && reval.issues.every((i) => /missing/i.test(i))) {
      await d.updateSportyBetSlipFields({
        id: slip.id,
        bookingCodeError: `Live SportyBet verification unavailable; preserved existing verified slip (${reval.issues.join('; ')}).`,
        lastVerifiedAt: nowIso,
      });
      updatedCount++;
      continue;
    }

    const nextStatus: SportyBetSlip['status'] = allRemoved
      ? 'UNAVAILABLE'
      : legsRemoved || !reval.allValid
        ? 'PARTIAL'
        : slip.status === 'PARTIAL'
          ? 'PARTIAL'
          : 'READY';

    await d.updateSportyBetSlipFields({
      id: slip.id,
      status: nextStatus,
      selections: reval.updatedSelections,
      combinedOdds: reval.combinedOdds,
      ...(legsRemoved
        ? {
            bookingCode: null,
            shareUrl: null,
            bookingCodeStatus: allRemoved ? 'UNAVAILABLE' : 'PENDING',
            bookingCodeVerifiedAt: null,
          }
        : {}),
      bookingCodeError: reval.allValid
        ? slip.bookingCodeError
        : `Live SportyBet re-check alert: ${reval.issues.join('; ')}`,
      lastVerifiedAt: nowIso,
    });
    if (reval.changed || !reval.allValid) updatedCount++;
  }

  return {
    ok: true,
    slips: await d.getActiveSportyBetSlipsByDate(dateKey),
    updatedCount,
    issues: allIssues,
    message:
      allIssues.length > 0
        ? `Refreshed SportyBet odds across ${slips.length} slip(s) (${updatedCount} updated); ${allIssues.length} market/value/eligibility warning(s) removed invalid leg(s).`
        : `Refreshed SportyBet Nigeria odds across ${slips.length} slip(s) (${updatedCount} updated); all legs passed live value & eligibility checks.`,
  };
}

export async function retrySlipBookingCodeGeneration(
  slipId: string,
  deps: Partial<DeskServiceDeps> = {}
): Promise<{
  ok: boolean;
  slip: SportyBetSlip | null;
  message: string;
}> {
  const d: DeskServiceDeps = { ...DEFAULT_DESK_DEPS, ...deps };
  const slip = await d.getSportyBetSlipById(slipId);
  if (!slip) {
    return { ok: false, slip: null, message: 'Slip not found.' };
  }
  if (slip.selections.length === 0) {
    return {
      ok: false,
      slip,
      message: 'Cannot generate booking code: slip has no selections.',
    };
  }

  const onLog = (entry: {
    operation: string;
    endpoint: string;
    status: 'OK' | 'FAILED';
    httpStatus: number | null;
    bizCode: number | null;
    message: string;
  }) => {
    void d.insertSportyBetRequestLog({ dateKey: slip.dateKey, ...entry }).catch((error) =>
      console.warn('[sportybet] request log write failed:', error)
    );
  };

  const [predictions, approvals] = await Promise.all([
    d.getAnalyzedPredictionsByDate(slip.dateKey),
    d.getSportyBetApprovalsByDate(slip.dateKey),
  ]);
  const predMap = new Map(predictions.map((p) => [p.id, p]));

  const eventIds = Array.from(new Set(slip.selections.map((s) => s.sportybetEventId)));
  const eventDetailMap = new Map<string, Awaited<ReturnType<typeof fetchSportyBetEventDetail>>>();
  for (let i = 0; i < eventIds.length; i += 8) {
    const slice = eventIds.slice(i, i + 8);
    const details = await Promise.all(slice.map((id) => d.fetchSportyBetEventDetail(id, onLog)));
    slice.forEach((id, idx) => eventDetailMap.set(id, details[idx]));
  }

  const liveChecksByPredId = new Map<
    string,
    { prediction: AnalyzedPrediction; mapped: ReturnType<typeof mapPredictionToSportyBetMarket> }
  >();
  for (const sel of slip.selections) {
    if (liveChecksByPredId.has(sel.predictionId)) continue;
    const ev = eventDetailMap.get(sel.sportybetEventId);
    const pred = predMap.get(sel.predictionId);
    if (!ev || !pred) continue;
    liveChecksByPredId.set(sel.predictionId, {
      prediction: pred,
      mapped: mapPredictionToSportyBetMarket(pred, ev),
    });
  }

  const nowDate = d.now();
  const nowIso = nowDate.toISOString();
  const reval = revalidateSlipAtLiveOdds(slip, liveChecksByPredId, {
    approvals,
    now: nowDate,
  });

  if (!reval.allValid || reval.updatedSelections.length === 0) {
    const reasonMsg = `Cannot generate booking code: ${reval.issues.join('; ') || 'No valid approved selections remain.'}`;
    const hadVerifiedSlip = slip.bookingCodeStatus === 'VERIFIED' && Boolean(slip.bookingCode);
    if (!hadVerifiedSlip) {
      await d.updateSportyBetSlipFields({
        id: slip.id,
        status: reval.updatedSelections.length > 0 ? 'PARTIAL' : 'UNAVAILABLE',
        selections: reval.updatedSelections,
        combinedOdds: reval.combinedOdds,
        bookingCode: null,
        shareUrl: null,
        bookingCodeStatus: reval.updatedSelections.length > 0 ? 'FAILED' : 'UNAVAILABLE',
        bookingCodeVerifiedAt: null,
        bookingCodeError: reasonMsg,
        lastVerifiedAt: nowIso,
      });
    }
    return {
      ok: false,
      slip: await d.getSportyBetSlipById(slip.id),
      message: reasonMsg,
    };
  }

  const res = await d.generateAndVerifySportyBetBookingCode(reval.updatedSelections, onLog);

  let updatedSelections = reval.updatedSelections;
  let combinedOdds = reval.combinedOdds;
  if (res.updatedOddsByKey.size > 0) {
    updatedSelections = reval.updatedSelections.map((sel) => {
      const k = makeSportyBetSelectionKey({
        eventId: sel.sportybetEventId,
        marketId: sel.sportybetMarketId,
        specifier: sel.sportybetSpecifier,
        outcomeId: sel.sportybetOutcomeId,
      });
      const liveOdd = res.updatedOddsByKey.get(k);
      return liveOdd && liveOdd > 1 ? { ...sel, sportybetOdds: liveOdd } : sel;
    });

    // Re-verify EV at odds returned from the share endpoint before saving
    for (const sel of updatedSelections) {
      const pred = predMap.get(sel.predictionId);
      const evCheck = validateSportyBetSlipSelection({
        prediction: pred,
        liveOdds: sel.sportybetOdds,
        availabilityStatus: 'VERIFIED',
        approvalStatus: approvals.get(sel.predictionId)?.approvalStatus ?? 'PENDING',
        requireLiveOdds: true,
        requireUserApproval: false,
        requireFutureKickoff: true,
        now: nowDate,
      });
      if (!evCheck.ok) {
        return {
          ok: false,
          slip: await d.getSportyBetSlipById(slip.id),
          message: `Booking code rejected after share-price re-check on ${sel.fixture}: ${evCheck.reason}`,
        };
      }
    }

    combinedOdds = Number(
      updatedSelections.reduce((acc, s) => acc * s.sportybetOdds, 1).toFixed(2)
    );
  }
  if (res.verifiedCombinedOdds && res.verifiedCombinedOdds > 1) {
    combinedOdds = res.verifiedCombinedOdds;
  }

  await d.updateSportyBetSlipFields({
    id: slip.id,
    selections: updatedSelections,
    combinedOdds,
    bookingCode: res.shareCode,
    shareUrl: res.shareUrl,
    bookingCodeStatus: res.status,
    bookingCodeVerifiedAt: res.ok ? nowIso : null,
    bookingCodeError: res.error,
    lastVerifiedAt: nowIso,
  });

  return {
    ok: res.ok,
    slip: await d.getSportyBetSlipById(slip.id),
    message: res.ok
      ? `Generated & verified booking code ${res.shareCode}.`
      : res.error || 'Failed to generate SportyBet booking code.',
  };
}

export async function verifyExistingOrManualBookingCode(
  params: {
    code: string;
    slipId?: string;
  },
  deps: Partial<DeskServiceDeps> = {}
): Promise<{
  ok: boolean;
  valid: boolean;
  shareCode: string;
  shareUrl: string;
  combinedOdds: number | null;
  outcomeCount: number;
  unavailableCount: number;
  message: string;
  slip: SportyBetSlip | null;
}> {
  const d: DeskServiceDeps = { ...DEFAULT_DESK_DEPS, ...deps };
  const slip = params.slipId ? await d.getSportyBetSlipById(params.slipId) : null;
  const dateKey = slip?.dateKey ?? getLagosDateKey();

  const onLog = (entry: {
    operation: string;
    endpoint: string;
    status: 'OK' | 'FAILED';
    httpStatus: number | null;
    bizCode: number | null;
    message: string;
  }) => {
    void d.insertSportyBetRequestLog({ dateKey, ...entry }).catch((error) =>
      console.warn('[sportybet] request log write failed:', error)
    );
  };

  const check = await d.verifySportyBetBookingCode(
    params.code,
    slip?.selections,
    onLog
  );

  if (slip && check.valid) {
    const nowIso = d.now().toISOString();
    await d.updateSportyBetSlipFields({
      id: slip.id,
      bookingCode: check.shareCode,
      shareUrl: check.shareUrl,
      combinedOdds: check.combinedOdds ?? slip.combinedOdds,
      bookingCodeStatus: 'VERIFIED',
      bookingCodeVerifiedAt: nowIso,
      bookingCodeError: null,
      lastVerifiedAt: nowIso,
    });
  } else if (slip && !check.valid) {
    // Never overwrite an already-verified slip when a manual/mismatched check fails.
    const hasVerifiedSlip =
      slip.bookingCodeStatus === 'VERIFIED' && Boolean(slip.bookingCode);
    if (!hasVerifiedSlip) {
      await d.updateSportyBetSlipFields({
        id: slip.id,
        bookingCodeStatus: 'FAILED',
        bookingCodeError: check.message,
        lastVerifiedAt: d.now().toISOString(),
      });
    }
  }

  return {
    ok: check.valid,
    valid: check.valid,
    shareCode: check.shareCode,
    shareUrl: check.shareUrl,
    combinedOdds: check.combinedOdds,
    outcomeCount: check.outcomeCount,
    unavailableCount: check.unavailableCount,
    message: check.message,
    slip: slip ? await d.getSportyBetSlipById(slip.id) : null,
  };
}

export function getMatchedCandidateCountFromVerifications(
  records: SportyBetVerificationRecord[]
): number {
  return records.filter(
    (r) => r.availabilityStatus === 'VERIFIED' || r.availabilityStatus === 'ODDS_CHANGED'
  ).length;
}

export interface CleanSportyBetApprovalItem {
  predictionId: string;
  approvalStatus: 'APPROVED' | 'REJECTED' | 'PENDING';
  note?: string;
}

export function validateSportyBetApprovalItems(params: {
  dateKey: string;
  rawItems: Array<{
    predictionId?: unknown;
    approvalStatus?: unknown;
    note?: unknown;
  }>;
  predMap: Map<string, AnalyzedPrediction>;
  verifMap: Map<string, SportyBetVerificationRecord>;
  snapshotMap?: Map<string, OddsSnapshotRecord>;
  calibrationTable?: Map<string, SourceCalibrationSegmentStats>;
  now?: Date;
}):
  | { ok: true; cleanItems: CleanSportyBetApprovalItem[] }
  | { ok: false; statusCode: number; error: string } {
  if (!Array.isArray(params.rawItems) || params.rawItems.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      error: 'Provide at least one prediction approval item.',
    };
  }

  const now = params.now ?? new Date();
  const cleanItems: CleanSportyBetApprovalItem[] = [];

  for (const item of params.rawItems) {
    const predictionId = typeof item?.predictionId === 'string' ? item.predictionId.trim() : '';
    const approvalStatus = item?.approvalStatus;
    if (!predictionId) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Each approval item must include a valid predictionId.',
      };
    }
    if (
      approvalStatus !== 'APPROVED' &&
      approvalStatus !== 'REJECTED' &&
      approvalStatus !== 'PENDING'
    ) {
      return {
        ok: false,
        statusCode: 400,
        error: `Invalid approvalStatus for ${predictionId}. Must be APPROVED, REJECTED, or PENDING.`,
      };
    }

    const pred = params.predMap.get(predictionId);
    if (!pred) {
      return {
        ok: false,
        statusCode: 404,
        error: `Prediction ${predictionId} was not found for ${params.dateKey}.`,
      };
    }
    if (pred.dateKey !== params.dateKey) {
      return {
        ok: false,
        statusCode: 400,
        error: `Prediction ${predictionId} belongs to ${pred.dateKey}, not ${params.dateKey}.`,
      };
    }

    if (approvalStatus === 'APPROVED') {
      if (pred.status !== 'PENDING') {
        return {
          ok: false,
          statusCode: 400,
          error: `Cannot approve ${pred.fixture}: prediction status is ${pred.status} (must be PENDING).`,
        };
      }

      const verif = params.verifMap.get(predictionId);
      const snap = params.snapshotMap?.get(predictionId) ?? null;
      if (!verif && !snap) {
        return {
          ok: false,
          statusCode: 400,
          error: `Cannot approve ${pred.fixture}: live SportyBet verification record is missing.`,
        };
      }

      const effStatus = snap?.availabilityStatus ?? verif?.availabilityStatus;
      const effEventId = snap?.sportybetEventId ?? verif?.sportybetEventId;
      const effMarketId = snap?.sportybetMarketId ?? verif?.sportybetMarketId;
      const effOutcomeId = snap?.sportybetOutcomeId ?? verif?.sportybetOutcomeId;
      const effOdds = snap?.sportybetOdds ?? verif?.sportybetOdds;

      if (effStatus !== 'VERIFIED' && effStatus !== 'ODDS_CHANGED') {
        return {
          ok: false,
          statusCode: 400,
          error: `Cannot approve ${pred.fixture}: SportyBet availability is ${effStatus}.`,
        };
      }
      if (
        !effEventId ||
        !effMarketId ||
        !effOutcomeId ||
        typeof effOdds !== 'number' ||
        !Number.isFinite(effOdds) ||
        effOdds < 1.05
      ) {
        return {
          ok: false,
          statusCode: 400,
          error: `Cannot approve ${pred.fixture}: verified SportyBet event/market/outcome or live odds are missing.`,
        };
      }

      const sourceCalibration = params.calibrationTable
        ? evaluateSourceCalibratedTierB({
            sourceIds: pred.sourceIds,
            sport: pred.sport,
            competition: pred.competition,
            market: pred.market,
            selection: pred.ourSelection,
            odds: effOdds,
            calibrationTable: params.calibrationTable,
          })
        : null;

      const check = evaluateEligibility({
        prediction: pred,
        liveOdds: effOdds,
        availabilityStatus: effStatus,
        oddsSnapshot: snap,
        oddsSnapshotId: snap?.id ?? null,
        approvalStatus: 'APPROVED',
        sourceCalibration,
        requireLiveOdds: true,
        requireUserApproval: false,
        requireFutureKickoff: true,
        policyVersion: ACTIVE_POLICY_VERSION,
        now,
      });
      if (!check.ok) {
        return {
          ok: false,
          statusCode: 400,
          error: `Cannot approve ${pred.fixture}: ${check.reason}`,
        };
      }
    }

    const note =
      typeof item?.note === 'string' && item.note.trim().length > 0
        ? item.note.trim().slice(0, 500)
        : undefined;

    cleanItems.push({
      predictionId,
      approvalStatus,
      ...(note ? { note } : {}),
    });
  }

  return { ok: true, cleanItems };
}

export function buildBoundApprovalsFromCleanItems(params: {
  dateKey: string;
  cleanItems: CleanSportyBetApprovalItem[];
  predMap: Map<string, AnalyzedPrediction>;
  snapshotMap: Map<string, OddsSnapshotRecord>;
  now?: Date;
}): BoundSelectionApproval[] {
  const nowIso = (params.now ?? new Date()).toISOString();
  return params.cleanItems.map((item) => {
    const pred = params.predMap.get(item.predictionId);
    const snap = params.snapshotMap.get(item.predictionId);
    return {
      dateKey: params.dateKey,
      predictionId: item.predictionId,
      predictionRevision: pred?.revision ?? 1,
      oddsSnapshotId: snap?.id ?? null,
      policyVersion: ACTIVE_POLICY_VERSION,
      approvalStatus: item.approvalStatus,
      note: item.note ?? null,
      updatedAt: nowIso,
    };
  });
}

// ============================================================
// STAGE 4 TICKET ENGINE ORCHESTRATION (FAIL-CLOSED)
// ============================================================

export interface Stage4DeskDeps {
  getAnalyzedPredictionsByDate: typeof getAnalyzedPredictionsByDate;
  getSportyBetVerificationsByDate: typeof getSportyBetVerificationsByDate;
  getLatestOddsSnapshotsByDate: typeof getLatestOddsSnapshotsByDate;
  getBoundSelectionApprovalsByDate: typeof getBoundSelectionApprovalsByDate;
  getSportyBetApprovalsByDate: typeof getSportyBetApprovalsByDate;
  getCandidateEvaluationsByDate: typeof getCandidateEvaluationsByDate;
  getNextStage4TicketVersionMap: typeof getNextStage4TicketVersionMap;
  saveCandidateEvaluations: typeof saveCandidateEvaluations;
  saveOddsSnapshots: typeof saveOddsSnapshots;
  saveStage4TicketsVersioned: typeof saveStage4TicketsVersioned;
  getActiveStage4TicketsByDate: typeof getActiveStage4TicketsByDate;
  getStage4TicketById: typeof getStage4TicketById;
  setStage4TicketApproval: typeof setStage4TicketApproval;
  batchSetSportyBetApprovals: typeof batchSetSportyBetApprovals;
  batchUpsertBoundSelectionApprovals: typeof batchUpsertBoundSelectionApprovals;
  updateStage4TicketBookingFields: typeof updateStage4TicketBookingFields;
  verifyPredictionsOnSportyBet: typeof verifyPredictionsOnSportyBet;
  saveSportyBetVerifications: typeof saveSportyBetVerifications;
  fetchSportyBetEventDetail: typeof fetchSportyBetEventDetail;
  generateAndVerifySportyBetBookingCode: typeof generateAndVerifySportyBetBookingCode;
  insertSportyBetRequestLog: typeof insertSportyBetRequestLog;
  getSportyBetMaxSelectionsCap: typeof getSportyBetMaxSelectionsCap;
  getSettledPredictionsForCalibration: typeof getSettledPredictionsForCalibration;
  now: () => Date;
}

const DEFAULT_STAGE4_DEPS: Stage4DeskDeps = {
  getAnalyzedPredictionsByDate,
  getSportyBetVerificationsByDate,
  getLatestOddsSnapshotsByDate,
  getBoundSelectionApprovalsByDate,
  getSportyBetApprovalsByDate,
  getCandidateEvaluationsByDate,
  getNextStage4TicketVersionMap,
  saveCandidateEvaluations,
  saveOddsSnapshots,
  saveStage4TicketsVersioned,
  getActiveStage4TicketsByDate,
  getStage4TicketById,
  setStage4TicketApproval,
  batchSetSportyBetApprovals,
  batchUpsertBoundSelectionApprovals,
  updateStage4TicketBookingFields,
  verifyPredictionsOnSportyBet,
  saveSportyBetVerifications,
  fetchSportyBetEventDetail,
  generateAndVerifySportyBetBookingCode,
  insertSportyBetRequestLog,
  getSportyBetMaxSelectionsCap,
  getSettledPredictionsForCalibration,
  now: () => new Date(),
};

function verificationToMatchedCandidate(
  pred: AnalyzedPrediction,
  v: SportyBetVerificationRecord,
  snap: OddsSnapshotRecord | null
): MatchedCandidate | null {
  const avail = snap?.availabilityStatus ?? v.availabilityStatus;
  const eventId = snap?.sportybetEventId ?? v.sportybetEventId;
  const marketId = snap?.sportybetMarketId ?? v.sportybetMarketId;
  const outcomeId = snap?.sportybetOutcomeId ?? v.sportybetOutcomeId;
  const odds = snap?.sportybetOdds ?? v.sportybetOdds;

  if (!eventId || !marketId || !outcomeId || typeof odds !== 'number' || !Number.isFinite(odds)) {
    return null;
  }

  return {
    prediction: pred,
    sportybetEventId: eventId,
    sportybetHomeTeam: v.sportybetHomeTeam || pred.homeTeam,
    sportybetAwayTeam: v.sportybetAwayTeam || pred.awayTeam,
    sportybetStartTime: v.sportybetStartTime || pred.startTime,
    sportybetMarketId: marketId,
    sportybetSpecifier: snap?.sportybetSpecifier ?? v.sportybetSpecifier ?? '',
    sportybetOutcomeId: outcomeId,
    sportybetMarketDesc: snap?.sportybetMarketDesc ?? v.sportybetMarketDesc ?? pred.market,
    sportybetOutcomeDesc: snap?.sportybetOutcomeDesc ?? v.sportybetOutcomeDesc ?? pred.ourSelection,
    sportybetOdds: odds,
    oddsDeltaPercent: v.oddsDeltaPercent ?? null,
    matchConfidence: v.matchConfidence ?? undefined,
    matchDetails: v.matchDetails ?? undefined,
    availabilityStatus: avail,
    marketOutcomeOdds: snap?.marketOutcomeOdds ?? v.marketOutcomeOdds,
    marketProbability: snap?.marketProbability ?? v.marketProbability ?? null,
    marketUncertainty: snap?.marketUncertainty ?? v.marketUncertainty ?? null,
    marketMargin: snap?.marketMargin ?? v.marketMargin ?? null,
    expectedReturnPer100: snap?.expectedReturnPer100 ?? v.expectedReturnPer100 ?? null,
    pushProbability: snap?.pushProbability ?? v.pushProbability ?? null,
    deVigMethod: snap?.deVigMethod ?? v.deVigMethod ?? null,
    exactBookDeVig: snap?.exactBookDeVig ?? v.exactBookDeVig,
    notes: v.notes,
  };
}

export async function evaluateCandidatesForDateStage4(
  dateKey?: string,
  deps: Partial<Stage4DeskDeps> = {}
): Promise<{
  ok: boolean;
  dateKey: string;
  policyVersion: string;
  evaluations: CandidateEvaluationRecord[];
  retainedCount: number;
  rejectedCount: number;
  message: string;
}> {
  const d: Stage4DeskDeps = { ...DEFAULT_STAGE4_DEPS, ...deps };
  const targetDateKey = dateKey ?? getLagosDateKey(d.now());
  const now = d.now();
  const nowIso = now.toISOString();

  const [predictions, verifications, snapshots, boundApprovals, legacyApprovals, calibrationTable] = await Promise.all([
    d.getAnalyzedPredictionsByDate(targetDateKey),
    d.getSportyBetVerificationsByDate(targetDateKey),
    d.getLatestOddsSnapshotsByDate(targetDateKey),
    d.getBoundSelectionApprovalsByDate(targetDateKey),
    d.getSportyBetApprovalsByDate(targetDateKey),
    loadCachedSourceCalibrationTable(d.getSettledPredictionsForCalibration, {
      forceRefresh: Boolean(deps.getSettledPredictionsForCalibration),
    }).catch(() => new Map<string, SourceCalibrationSegmentStats>()),
  ]);

  if (predictions.length === 0) {
    return {
      ok: false,
      dateKey: targetDateKey,
      policyVersion: ACTIVE_POLICY_VERSION,
      evaluations: [],
      retainedCount: 0,
      rejectedCount: 0,
      message: `No BetPulse predictions found for ${targetDateKey}.`,
    };
  }

  const verifByPred = new Map(verifications.map((v) => [v.predictionId, v]));
  const evaluations: CandidateEvaluationRecord[] = [];
  let retainedCount = 0;

  for (const pred of predictions) {
    const snap = snapshots.get(pred.id) ?? null;
    const verif = verifByPred.get(pred.id);
    const liveOdds = snap?.sportybetOdds ?? verif?.sportybetOdds ?? null;
    const sourceCalibration = evaluateSourceCalibratedTierB({
      sourceIds: pred.sourceIds,
      sport: pred.sport,
      competition: pred.competition,
      market: pred.market,
      selection: pred.ourSelection,
      odds: liveOdds ?? pred.odds,
      calibrationTable,
    });
    const res = evaluateEligibility({
      prediction: pred,
      liveOdds,
      availabilityStatus: snap?.availabilityStatus ?? verif?.availabilityStatus ?? null,
      oddsSnapshot: snap,
      oddsSnapshotId: snap?.id ?? null,
      approvalStatus: legacyApprovals.get(pred.id)?.approvalStatus ?? null,
      boundApproval: boundApprovals.get(pred.id) ?? null,
      sourceCalibration,
      requireLiveOdds: true,
      requireUserApproval: false,
      requireFutureKickoff: true,
      policyVersion: ACTIVE_POLICY_VERSION,
      now,
    });
    if (res.ok) retainedCount++;
    evaluations.push(
      toCandidateEvaluationRecord({
        prediction: pred,
        evaluation: res,
        oddsSnapshotId: snap?.id ?? null,
        createdAt: nowIso,
      })
    );
  }

  await d.saveCandidateEvaluations(evaluations);
  const rejectedCount = evaluations.length - retainedCount;

  return {
    ok: true,
    dateKey: targetDateKey,
    policyVersion: ACTIVE_POLICY_VERSION,
    evaluations,
    retainedCount,
    rejectedCount,
    message: `Evaluated ${evaluations.length} prediction(s) under ${ACTIVE_POLICY_VERSION}: ${retainedCount} RETAINED, ${rejectedCount} excluded/awaiting verification.`,
  };
}

export async function buildStage4TicketsForDate(
  params: {
    dateKey?: string;
    onlyRiskProfiles?: Stage4RiskProfile[];
    onlyTargetTiers?: Stage4TargetTier[];
    maxSelectionsCap?: number;
    requireUserApproval?: boolean;
    refreshFromSportyBet?: boolean;
  } = {},
  deps: Partial<Stage4DeskDeps> = {}
): Promise<{
  ok: boolean;
  dateKey: string;
  policyVersion: string;
  tickets: Stage4Ticket[];
  rankedSingles: RankedSingleCandidate[];
  candidateEvaluations: CandidateEvaluationRecord[];
  retainedCount: number;
  rejectedCount: number;
  message: string;
}> {
  const d: Stage4DeskDeps = { ...DEFAULT_STAGE4_DEPS, ...deps };
  const dateKey = params.dateKey ?? getLagosDateKey(d.now());
  const now = d.now();

  const deskGate = await assertAutomationAllowed('AUTO_DESK');
  if (!deskGate.allowed) {
    return {
      ok: false,
      dateKey,
      policyVersion: ACTIVE_POLICY_VERSION,
      tickets: [],
      rankedSingles: [],
      candidateEvaluations: [],
      retainedCount: 0,
      rejectedCount: 0,
      message: deskGate.reason || 'Automated BetPulse ticket desk is disabled by safety controls.',
    };
  }

  const predictions = await d.getAnalyzedPredictionsByDate(dateKey);
  if (predictions.length === 0) {
    return {
      ok: false,
      dateKey,
      policyVersion: ACTIVE_POLICY_VERSION,
      tickets: [],
      rankedSingles: [],
      candidateEvaluations: [],
      retainedCount: 0,
      rejectedCount: 0,
      message: `No BetPulse predictions found for ${dateKey}.`,
    };
  }

  let [verifications, snapshots] = await Promise.all([
    d.getSportyBetVerificationsByDate(dateKey),
    d.getLatestOddsSnapshotsByDate(dateKey),
  ]);

  const hasFreshSnapshot = Array.from(snapshots.values()).some((s) => isOddsSnapshotFresh(s, now));
  if (params.refreshFromSportyBet || (!hasFreshSnapshot && verifications.length === 0)) {
    const onLog = (entry: {
      operation: string;
      endpoint: string;
      status: 'OK' | 'FAILED';
      httpStatus: number | null;
      bizCode: number | null;
      message: string;
    }) => {
      void d.insertSportyBetRequestLog({ dateKey, ...entry }).catch(() => {});
    };
    const liveVerif = await d.verifyPredictionsOnSportyBet({
      predictions,
      dateKey,
      onLog,
    });
    const newVerifRecords = buildVerificationRecords(dateKey, liveVerif);
    await d.saveSportyBetVerifications(dateKey, newVerifRecords);
    if (liveVerif.oddsSnapshots.length > 0) {
      await d.saveOddsSnapshots(liveVerif.oddsSnapshots);
    }
    verifications = newVerifRecords;
    snapshots = new Map(liveVerif.oddsSnapshots.map((s) => [s.predictionId, s]));
  }

  const [boundApprovals, legacyApprovals, versionRows, capSetting, calibrationTable] = await Promise.all([
    d.getBoundSelectionApprovalsByDate(dateKey),
    d.getSportyBetApprovalsByDate(dateKey),
    d.getNextStage4TicketVersionMap(dateKey),
    params.maxSelectionsCap !== undefined ? Promise.resolve(params.maxSelectionsCap) : d.getSportyBetMaxSelectionsCap(),
    loadCachedSourceCalibrationTable(d.getSettledPredictionsForCalibration, {
      forceRefresh: Boolean(deps.getSettledPredictionsForCalibration),
    }).catch(() => new Map<string, SourceCalibrationSegmentStats>()),
  ]);

  const verifByPred = new Map(verifications.map((v) => [v.predictionId, v]));
  const candidateInputs: TicketCandidateInput[] = predictions.map((pred) => {
    const snap = snapshots.get(pred.id) ?? null;
    const verif = verifByPred.get(pred.id);
    const matched = verif ? verificationToMatchedCandidate(pred, verif, snap) : null;
    const syntheticUnverified: MatchedCandidate = matched ?? {
      prediction: pred,
      sportybetEventId: verif?.sportybetEventId ?? '',
      sportybetHomeTeam: pred.homeTeam,
      sportybetAwayTeam: pred.awayTeam,
      sportybetStartTime: pred.startTime,
      sportybetMarketId: verif?.sportybetMarketId ?? '',
      sportybetSpecifier: verif?.sportybetSpecifier ?? '',
      sportybetOutcomeId: verif?.sportybetOutcomeId ?? '',
      sportybetMarketDesc: pred.market,
      sportybetOutcomeDesc: pred.ourSelection,
      sportybetOdds: snap?.sportybetOdds ?? verif?.sportybetOdds ?? 0,
      oddsDeltaPercent: null,
      availabilityStatus: verif?.availabilityStatus ?? 'UNVERIFIED',
      notes: verif?.notes ?? 'Live SportyBet odds snapshot missing.',
    };
    return {
      candidate: syntheticUnverified,
      oddsSnapshot: snap,
      approvalStatus: legacyApprovals.get(pred.id)?.approvalStatus ?? null,
      boundApproval: boundApprovals.get(pred.id) ?? null,
    };
  });

  const nextVersions: Partial<Record<`${Stage4RiskProfile}:${Stage4TargetTier}`, number>> = {};
  for (const [k, v] of versionRows.entries()) {
    const normKey = k.replace('::', ':') as `${Stage4RiskProfile}:${Stage4TargetTier}`;
    nextVersions[normKey] = v;
  }

  const autoDisableState = await loadSupportedLaneAutoDisableState().catch(() => ({
    autoDisabled: false,
    reason: null,
    triggeredAt: null,
    sampleSize: 0,
    brierScore: null,
    roi: null,
    calibrationGap: null,
  }));
  const supportedLaneConfig = getSupportedLaneConfig(process.env, autoDisableState.autoDisabled);
  const liftRows = deps.getSettledPredictionsForCalibration
    ? []
    : await getSettledPredictionsForLift().catch(() => []);
  const sourceTrackRecords = buildSourceTrackRecordMap(liftRows);

  const built = buildStage4Tickets({
    dateKey,
    candidates: candidateInputs,
    calibrationTable,
    maxSelectionsCap: capSetting,
    requireUserApproval: params.requireUserApproval ?? false,
    nextVersions,
    onlyRiskProfiles: params.onlyRiskProfiles,
    onlyTargetTiers: params.onlyTargetTiers,
    supportedLaneConfig,
    sourceTrackRecords,
    now,
  });

  await d.saveCandidateEvaluations(built.candidateEvaluations);
  await d.saveStage4TicketsVersioned(built.tickets);

  return {
    ok: true,
    dateKey,
    policyVersion: ACTIVE_POLICY_VERSION,
    tickets: built.tickets,
    rankedSingles: built.rankedSingles,
    candidateEvaluations: built.candidateEvaluations,
    retainedCount: built.retainedCount,
    rejectedCount: built.rejectedCount,
    message: `Built ${built.tickets.length} multi-sport ticket(s) & ${built.rankedSingles.length} ranked single(s) from ${built.retainedCount} RETAINED selection(s) (${built.rejectedCount} excluded).`,
  };
}

export async function buildDailyAutoSlipsForDate(
  params: {
    dateKey?: string;
    maxEventExposure?: number;
  } = {}
): Promise<{
  ok: boolean;
  dateKey: string;
  tickets: Stage4Ticket[];
  eventExposure: EventExposureEntry[];
  maxExposureObserved: number;
  eligibleUniqueEvents: number;
  message: string;
}> {
  const now = new Date();
  const dateKey = params.dateKey ?? getLagosDateKey(now);
  const [predictions, verifications, snapshots, capSetting, versionRows, existingActiveTickets] =
    await Promise.all([
      getAnalyzedPredictionsByDate(dateKey),
      getSportyBetVerificationsByDate(dateKey),
      getLatestOddsSnapshotsByDate(dateKey),
      getSportyBetMaxSelectionsCap(),
      getNextStage4TicketVersionMap(dateKey),
      getActiveStage4TicketsByDate(dateKey),
    ]);

  // Seed exposure from already-booked or settled daily slips that saveStage4TicketsVersioned protects,
  // so re-scans never push a fixture past the maxEventExposure cap across active tickets.
  const seedCashoutExposure = new Map<string, number>();
  const seedAllSlipExposure = new Map<string, number>();
  const protectedTierKeys = new Set<string>();
  const bigOddsTiers = new Set(['DAILY_HUNDRED_ODDS', 'DAILY_JACKPOT']);
  for (const t of existingActiveTickets) {
    const tierKey = String(t.targetTier);
    const isDaily = tierKey.startsWith('DAILY_') || t.id.startsWith('daily_');
    if (!isDaily) continue;
    const isProtected =
      Boolean(t.bookingCode && t.bookingCode.trim().length > 0) ||
      (t.settlementStatus && t.settlementStatus !== 'PENDING');
    if (!isProtected) continue;
    protectedTierKeys.add(tierKey);
    const isBig = bigOddsTiers.has(tierKey);
    for (const leg of t.legs) {
      const eventKey =
        leg.sportybetEventId && leg.sportybetEventId.trim().length > 0
          ? leg.sportybetEventId.trim()
          : `fixture:${(leg.fixture || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`;
      seedAllSlipExposure.set(eventKey, (seedAllSlipExposure.get(eventKey) ?? 0) + 1);
      if (!isBig) {
        seedCashoutExposure.set(eventKey, (seedCashoutExposure.get(eventKey) ?? 0) + 1);
      }
    }
  }

  const built = buildDailyFiveSlips({
    dateKey,
    verifications,
    predictions,
    snapshots,
    maxSelectionsCap: capSetting,
    maxEventExposure: params.maxEventExposure ?? 2,
    seedCashoutExposure,
    seedAllSlipExposure,
    protectedTierKeys,
    now,
  });

  const stamped = built.tickets.map((t) => {
    const verKey = `${t.riskProfile}::${t.targetTier}`;
    const nextV = versionRows.get(verKey) ?? 1;
    const uniqueSuffix = nextV > 1 ? `_v${nextV}` : '';
    const ticketId = `${t.id}${uniqueSuffix}`;
    return {
      ...t,
      id: ticketId,
      version: nextV,
      legs: t.legs.map((l, idx) => ({
        ...l,
        ticketId,
        id: `${ticketId}_l${idx + 1}`,
      })),
    };
  });

  await saveStage4TicketsVersioned(stamped);
  const readyOrShortfall = stamped.filter((t) => t.legs.length > 0).length;

  return {
    ok: true,
    dateKey,
    tickets: stamped,
    eventExposure: built.eventExposure,
    maxExposureObserved: built.maxExposureObserved,
    eligibleUniqueEvents: built.eligibleUniqueEvents,
    message: `Generated ${readyOrShortfall}/${stamped.length} daily bet slip(s) from ${built.eligibleUniqueEvents} unique verified match(es) (${protectedTierKeys.size} protected, max ${built.maxExposureObserved}/${params.maxEventExposure ?? 2} slips per match).`,
  };
}

export async function refreshStage4TicketsWithDriftDetection(
  params: {
    dateKey?: string;
    force?: boolean;
    minKickoffBufferMinutes?: number;
  } = {},
  deps: Partial<Stage4DeskDeps> = {}
): Promise<{
  ok: boolean;
  dateKey: string;
  checkedCount: number;
  driftedCount: number;
  disqualifiedCount: number;
  rebuiltTickets: Stage4Ticket[];
  tickets: Stage4Ticket[];
  message: string;
}> {
  const d: Stage4DeskDeps = { ...DEFAULT_STAGE4_DEPS, ...deps };
  const dateKey = params.dateKey ?? getLagosDateKey(d.now());
  const now = d.now();
  const minKickoffBufferMinutes = params.minKickoffBufferMinutes ?? 15;

  const gate = await assertAutomationAllowed('REFRESH');
  if (!gate.allowed) {
    return {
      ok: false,
      dateKey,
      checkedCount: 0,
      driftedCount: 0,
      disqualifiedCount: 0,
      rebuiltTickets: [],
      tickets: await d.getActiveStage4TicketsByDate(dateKey),
      message: gate.reason || 'Ticket refresh paused by safety controls.',
    };
  }

  const activeTickets = await d.getActiveStage4TicketsByDate(dateKey);
  if (activeTickets.length === 0) {
    return {
      ok: true,
      dateKey,
      checkedCount: 0,
      driftedCount: 0,
      disqualifiedCount: 0,
      rebuiltTickets: [],
      tickets: [],
      message: `No active Stage 4 tickets found for ${dateKey}.`,
    };
  }

  const dueTickets = activeTickets.filter((t) => {
    if (t.legs.length === 0 || t.settlementStatus !== 'PENDING') return false;
    if (params.force) return true;
    if (!t.expiresAt) return true;
    const expMs = Date.parse(t.expiresAt);
    return !Number.isFinite(expMs) || expMs <= now.getTime();
  });

  if (dueTickets.length === 0) {
    return {
      ok: true,
      dateKey,
      checkedCount: 0,
      driftedCount: 0,
      disqualifiedCount: 0,
      rebuiltTickets: [],
      tickets: activeTickets,
      message: `All active Stage 4 tickets for ${dateKey} are within their adaptive refresh window.`,
    };
  }

  const predictions = await d.getAnalyzedPredictionsByDate(dateKey);
  const predMap = new Map(predictions.map((p) => [p.id, p]));
  const eventIds = Array.from(
    new Set(dueTickets.flatMap((t) => t.legs.map((l) => l.sportybetEventId).filter(Boolean)))
  );
  const onLog = (entry: {
    operation: string;
    endpoint: string;
    status: 'OK' | 'FAILED';
    httpStatus: number | null;
    bizCode: number | null;
    message: string;
  }) => {
    void d.insertSportyBetRequestLog({ dateKey, ...entry }).catch(() => {});
  };

  const eventDetails = new Map<string, Awaited<ReturnType<typeof fetchSportyBetEventDetail>>>();
  for (let i = 0; i < eventIds.length; i += 8) {
    const slice = eventIds.slice(i, i + 8);
    const fetched = await Promise.all(slice.map((id) => d.fetchSportyBetEventDetail(id, onLog)));
    slice.forEach((id, idx) => eventDetails.set(id, fetched[idx]));
  }

  const freshSnapshots: OddsSnapshotRecord[] = [];
  const snapshotsByPred = new Map<string, OddsSnapshotRecord>();
  const checkedPredIds = new Set<string>();

  for (const ticket of dueTickets) {
    for (const leg of ticket.legs) {
      if (checkedPredIds.has(leg.predictionId)) continue;
      checkedPredIds.add(leg.predictionId);
      const pred = predMap.get(leg.predictionId);
      const ev = eventDetails.get(leg.sportybetEventId);
      if (!pred || !ev) continue;
      const mapped = mapPredictionToSportyBetMarket(pred, ev);
      if (!mapped.odds || !mapped.marketId || !mapped.outcomeId) continue;
      const snap = toOddsSnapshotRecord({
        dateKey,
        predictionId: pred.id,
        sourceOdds: pred.odds,
        sportybetEventId: ev.eventId,
        sportybetMarketId: mapped.marketId,
        sportybetSpecifier: mapped.specifier ?? '',
        sportybetOutcomeId: mapped.outcomeId,
        sportybetMarketDesc: mapped.marketDesc ?? leg.market,
        sportybetOutcomeDesc: mapped.outcomeDesc ?? leg.selection,
        sportybetOdds: mapped.odds,
        availabilityStatus: mapped.status,
        fetchedAt: now,
      });
      freshSnapshots.push(snap);
      snapshotsByPred.set(pred.id, snap);
    }
  }

  if (freshSnapshots.length > 0) {
    await d.saveOddsSnapshots(freshSnapshots);
  }

  let driftedCount = 0;
  let disqualifiedCount = 0;
  const profilesToRebuild = new Set<Stage4RiskProfile>();
  const tiersToRebuild = new Set<Stage4TargetTier>();

  const refreshCalibrationTable = await loadCachedSourceCalibrationTable(
    d.getSettledPredictionsForCalibration,
    { forceRefresh: Boolean(deps.getSettledPredictionsForCalibration) }
  ).catch(() => new Map<string, SourceCalibrationSegmentStats>());

  for (const ticket of dueTickets) {
    let ticketDrift: Stage4Ticket['driftStatus'] = 'OK';
    let reasons: string[] = [];

    for (const leg of ticket.legs) {
      const pred = predMap.get(leg.predictionId);
      const ev = eventDetails.get(leg.sportybetEventId);
      const snap = snapshotsByPred.get(leg.predictionId) ?? null;

      if (!pred || !ev || !snap) {
        ticketDrift = 'DISQUALIFIED';
        reasons.push(`${leg.fixture}: live SportyBet detail missing`);
        break;
      }

      const sourceCalibration = evaluateSourceCalibratedTierB({
        sourceIds: pred.sourceIds,
        sport: pred.sport,
        competition: pred.competition,
        market: pred.market,
        selection: pred.ourSelection,
        odds: snap.sportybetOdds,
        calibrationTable: refreshCalibrationTable,
      });

      const check = evaluateEligibility({
        prediction: pred,
        liveOdds: snap.sportybetOdds,
        availabilityStatus: snap.availabilityStatus,
        oddsSnapshot: snap,
        oddsSnapshotId: snap.id,
        sourceCalibration,
        requireLiveOdds: true,
        requireUserApproval: false,
        requireFutureKickoff: true,
        minKickoffBufferMinutes,
        policyVersion: ACTIVE_POLICY_VERSION,
        now,
      });

      if (!check.ok) {
        ticketDrift = 'DISQUALIFIED';
        reasons.push(`${leg.fixture}: ${check.reason}`);
        break;
      }

      const adverseDrop = leg.odds > 0 ? (leg.odds - snap.sportybetOdds) / leg.odds : 0;
      if (adverseDrop > 0.05) {
        ticketDrift = 'DRIFTED';
        reasons.push(
          `${leg.fixture}: odds dropped ${(adverseDrop * 100).toFixed(1)}% (${leg.odds.toFixed(2)} -> ${snap.sportybetOdds.toFixed(2)})`
        );
      }
    }

    const schedule = computeAdaptiveRefreshSchedule(ticket.legs, dateKey, now);
    if (ticketDrift === 'DISQUALIFIED' || ticketDrift === 'DRIFTED') {
      if (ticketDrift === 'DISQUALIFIED') disqualifiedCount++;
      else driftedCount++;
      profilesToRebuild.add(ticket.riskProfile);
      tiersToRebuild.add(ticket.targetTier);

      await d.updateStage4TicketBookingFields({
        id: ticket.id,
        driftStatus: ticketDrift,
        lastRefreshedAt: schedule.lastRefreshedAt,
        expiresAt: schedule.expiresAt,
        refreshCadenceMinutes: schedule.refreshCadenceMinutes,
        bookingCodeStatus: ticket.bookingCode ? 'STALE' : ticket.bookingCodeStatus,
        bookingCodeError: `Auto-refresh flagged ${ticketDrift}: ${reasons.join('; ')}`,
      });
    } else {
      await d.updateStage4TicketBookingFields({
        id: ticket.id,
        driftStatus: 'OK',
        lastRefreshedAt: schedule.lastRefreshedAt,
        expiresAt: schedule.expiresAt,
        refreshCadenceMinutes: schedule.refreshCadenceMinutes,
      });
    }
  }

  let rebuiltTickets: Stage4Ticket[] = [];
  if (profilesToRebuild.size > 0 && tiersToRebuild.size > 0) {
    const rebuildRes = await buildStage4TicketsForDate(
      {
        dateKey,
        onlyRiskProfiles: Array.from(profilesToRebuild),
        onlyTargetTiers: Array.from(tiersToRebuild),
        requireUserApproval: false,
        refreshFromSportyBet: false,
      },
      d
    );
    rebuiltTickets = rebuildRes.tickets;
    await recordAuditEvent({
      eventType: 'TICKET_AUTO_REBUILD_ON_DRIFT',
      actor: 'refresh_guard',
      reason: `Rebuilt ${rebuiltTickets.length} ticket(s) after ${driftedCount} drift & ${disqualifiedCount} disqualification.`,
      details: { dateKey, driftedCount, disqualifiedCount },
    });
  }

  const latestTickets = await d.getActiveStage4TicketsByDate(dateKey);
  return {
    ok: true,
    dateKey,
    checkedCount: dueTickets.length,
    driftedCount,
    disqualifiedCount,
    rebuiltTickets,
    tickets: latestTickets,
    message: `Refreshed ${dueTickets.length} ticket(s): ${driftedCount} drifted, ${disqualifiedCount} disqualified, ${rebuiltTickets.length} rebuilt.`,
  };
}

export async function approveStage4Ticket(
  params: {
    ticketId: string;
    approvalStatus: SportyBetApprovalStatus;
    note?: string;
  },
  deps: Partial<Stage4DeskDeps> = {}
): Promise<{
  ok: boolean;
  ticket: Stage4Ticket | null;
  message: string;
}> {
  const d: Stage4DeskDeps = { ...DEFAULT_STAGE4_DEPS, ...deps };
  const ticket = await d.getStage4TicketById(params.ticketId);
  if (!ticket) {
    return { ok: false, ticket: null, message: 'Ticket not found.' };
  }
  if (ticket.policyVersion !== ACTIVE_POLICY_VERSION) {
    return {
      ok: false,
      ticket,
      message: `Cannot approve ticket: policy version "${ticket.policyVersion}" does not match active policy "${ACTIVE_POLICY_VERSION}". Rebuild ticket first.`,
    };
  }
  if (ticket.legs.length === 0) {
    return {
      ok: false,
      ticket,
      message: 'Cannot approve an empty ticket.',
    };
  }

  const now = d.now();
  const [predictions, snapshots, approveCalTable] = await Promise.all([
    d.getAnalyzedPredictionsByDate(ticket.dateKey),
    d.getLatestOddsSnapshotsByDate(ticket.dateKey),
    loadCachedSourceCalibrationTable(d.getSettledPredictionsForCalibration, {
      forceRefresh: Boolean(deps.getSettledPredictionsForCalibration),
    }).catch(() => new Map<string, SourceCalibrationSegmentStats>()),
  ]);
  const predMap = new Map(predictions.map((p) => [p.id, p]));

  if (params.approvalStatus === 'APPROVED') {
    const riskCfg = RISK_PROFILE_CONFIG[ticket.riskProfile];
    const boundItems: BoundSelectionApproval[] = [];

    for (const leg of ticket.legs) {
      const pred = predMap.get(leg.predictionId);
      const snap = snapshots.get(leg.predictionId) ?? null;
      if (!pred) {
        return { ok: false, ticket, message: `Missing prediction record for leg ${leg.fixture}.` };
      }
      if (!snap || snap.id !== leg.oddsSnapshotId) {
        return {
          ok: false,
          ticket,
          message: `Snapshot changed or missing for ${leg.fixture} (expected ${leg.oddsSnapshotId}). Rebuild ticket with fresh live odds before approving.`,
        };
      }
      const sourceCalibration = evaluateSourceCalibratedTierB({
        sourceIds: pred.sourceIds,
        sport: pred.sport,
        competition: pred.competition,
        market: pred.market,
        selection: pred.ourSelection,
        odds: snap.sportybetOdds,
        calibrationTable: approveCalTable,
      });
      const check = evaluateEligibility({
        prediction: pred,
        liveOdds: snap.sportybetOdds,
        availabilityStatus: snap.availabilityStatus,
        oddsSnapshot: snap,
        oddsSnapshotId: snap.id,
        approvalStatus: 'APPROVED',
        sourceCalibration,
        requireLiveOdds: true,
        requireUserApproval: false,
        requireFutureKickoff: true,
        policyVersion: ACTIVE_POLICY_VERSION,
        now,
      });
      let legApproved = check.ok && (check.pCons ?? 0) >= riskCfg.minPCons;
      let legFailReason = check.reason;
      if (!legApproved && leg.lane === 'SUPPORTED') {
        const autoDis = await loadSupportedLaneAutoDisableState().catch(() => ({
          autoDisabled: false,
          reason: null,
          triggeredAt: null,
          sampleSize: 0,
          brierScore: null,
          roi: null,
          calibrationGap: null,
        }));
        const suppCheck = evaluateSupportedLaneEligibility({
          prediction: pred,
          evalResult: check,
          riskProfile: ticket.riskProfile,
          liveOdds: snap.sportybetOdds,
          availabilityStatus: snap.availabilityStatus,
          oddsSnapshot: snap,
          config: getSupportedLaneConfig(process.env, autoDis.autoDisabled),
          now,
        });
        legApproved = suppCheck.eligible;
        legFailReason = suppCheck.reason;
      }
      if (!legApproved) {
        return {
          ok: false,
          ticket,
          message: `Leg ${leg.fixture} failed approval check: ${legFailReason}`,
        };
      }
      boundItems.push({
        dateKey: ticket.dateKey,
        predictionId: pred.id,
        predictionRevision: pred.revision ?? 1,
        oddsSnapshotId: snap.id,
        policyVersion: ACTIVE_POLICY_VERSION,
        approvalStatus: 'APPROVED',
        note: params.note ?? `Approved via ticket ${ticket.id}`,
        updatedAt: now.toISOString(),
      });
    }

    await Promise.all([
      d.batchUpsertBoundSelectionApprovals(boundItems),
      d.batchSetSportyBetApprovals({
        dateKey: ticket.dateKey,
        items: boundItems.map((b) => ({
          predictionId: b.predictionId,
          approvalStatus: 'APPROVED',
          note: b.note ?? undefined,
        })),
      }),
    ]);
  }

  const snapshotBundleHash = buildTicketSnapshotBundleHash(ticket.legs);
  await d.setStage4TicketApproval({
    ticketId: ticket.id,
    approvalStatus: params.approvalStatus,
    policyVersion: ACTIVE_POLICY_VERSION,
    snapshotBundleHash,
    note: params.note ?? null,
  });

  const updated = await d.getStage4TicketById(ticket.id);
  return {
    ok: true,
    ticket: updated,
    message: `Ticket ${ticket.id} marked ${params.approvalStatus} (snapshot hash ${snapshotBundleHash}).`,
  };
}

export async function generateCodeForStage4Ticket(
  params: { ticketId: string; requireUserApproval?: boolean },
  deps: Partial<Stage4DeskDeps> = {}
): Promise<{
  ok: boolean;
  ticket: Stage4Ticket | null;
  message: string;
}> {
  const d: Stage4DeskDeps = { ...DEFAULT_STAGE4_DEPS, ...deps };
  const requireUserApproval = params.requireUserApproval ?? true;
  const ticket = await d.getStage4TicketById(params.ticketId);
  if (!ticket) {
    return { ok: false, ticket: null, message: 'Ticket not found.' };
  }
  if (ticket.legs.length === 0) {
    return { ok: false, ticket, message: 'Cannot generate booking code for empty ticket.' };
  }
  if (requireUserApproval && ticket.approvalStatus !== 'APPROVED') {
    return {
      ok: false,
      ticket,
      message: `User approval required before generating booking code (current status: ${ticket.approvalStatus ?? 'PENDING'}).`,
    };
  }
  if (ticket.policyVersion !== ACTIVE_POLICY_VERSION) {
    return {
      ok: false,
      ticket,
      message: `Policy version "${ticket.policyVersion}" does not match active policy "${ACTIVE_POLICY_VERSION}".`,
    };
  }

  if (requireUserApproval) {
    const currentBundleHash = buildTicketSnapshotBundleHash(ticket.legs);
    if (!ticket.snapshotBundleHash || ticket.snapshotBundleHash !== currentBundleHash) {
      return {
        ok: false,
        ticket,
        message: 'Ticket approval snapshot hash does not match current legs/snapshots. Re-approve ticket before minting.',
      };
    }
  }

  const now = d.now();
  const [predictions, boundApprovals, mintCalTable] = await Promise.all([
    d.getAnalyzedPredictionsByDate(ticket.dateKey),
    d.getBoundSelectionApprovalsByDate(ticket.dateKey),
    loadCachedSourceCalibrationTable(d.getSettledPredictionsForCalibration, {
      forceRefresh: Boolean(deps.getSettledPredictionsForCalibration),
    }).catch(() => new Map<string, SourceCalibrationSegmentStats>()),
  ]);
  const predMap = new Map(predictions.map((p) => [p.id, p]));

  const onLog = (entry: {
    operation: string;
    endpoint: string;
    status: 'OK' | 'FAILED';
    httpStatus: number | null;
    bizCode: number | null;
    message: string;
  }) => {
    void d.insertSportyBetRequestLog({ dateKey: ticket.dateKey, ...entry }).catch(() => {});
  };

  // Fetch FRESH SportyBet event detail for every leg right before minting
  const eventIds = Array.from(new Set(ticket.legs.map((l) => l.sportybetEventId)));
  const eventDetails = new Map<string, Awaited<ReturnType<typeof fetchSportyBetEventDetail>>>();
  for (let i = 0; i < eventIds.length; i += 8) {
    const slice = eventIds.slice(i, i + 8);
    const fetched = await Promise.all(slice.map((id) => d.fetchSportyBetEventDetail(id, onLog)));
    slice.forEach((id, idx) => eventDetails.set(id, fetched[idx]));
  }

  const riskCfg = RISK_PROFILE_CONFIG[ticket.riskProfile];
  const freshSnapshots: OddsSnapshotRecord[] = [];
  const selectionsToMint: SportyBetSlipSelection[] = [];

  for (const leg of ticket.legs) {
    const pred = predMap.get(leg.predictionId);
    const ev = eventDetails.get(leg.sportybetEventId);
    if (!pred || !ev) {
      const msg = `Pre-mint SportyBet check failed: live fixture or prediction missing for ${leg.fixture}.`;
      await d.updateStage4TicketBookingFields({
        id: ticket.id,
        bookingCodeStatus: 'FAILED',
        bookingCodeError: msg,
      });
      return { ok: false, ticket: await d.getStage4TicketById(ticket.id), message: msg };
    }

    if ((pred.revision ?? 1) !== leg.predictionRevision) {
      const msg = `Pre-mint check failed: prediction revision drifted on ${leg.fixture} (leg r${leg.predictionRevision} vs active r${pred.revision ?? 1}).`;
      await d.updateStage4TicketBookingFields({
        id: ticket.id,
        bookingCodeStatus: 'FAILED',
        bookingCodeError: msg,
      });
      return { ok: false, ticket: await d.getStage4TicketById(ticket.id), message: msg };
    }

    const mapped = mapPredictionToSportyBetMarket(pred, ev);
    if (
      (mapped.status !== 'VERIFIED' && mapped.status !== 'ODDS_CHANGED') ||
      !mapped.odds ||
      !mapped.marketId ||
      !mapped.outcomeId
    ) {
      const msg = `Pre-mint SportyBet check failed on ${leg.fixture}: ${mapped.notes}`;
      await d.updateStage4TicketBookingFields({
        id: ticket.id,
        bookingCodeStatus: 'FAILED',
        bookingCodeError: msg,
      });
      return { ok: false, ticket: await d.getStage4TicketById(ticket.id), message: msg };
    }

    const mappedSpec = mapped.specifier ?? '';
    if (
      mapped.marketId !== leg.sportybetMarketId ||
      mappedSpec !== (leg.sportybetSpecifier ?? '') ||
      mapped.outcomeId !== leg.sportybetOutcomeId
    ) {
      const msg = `Pre-mint identity check failed on ${leg.fixture}: market/outcome drifted.`;
      await d.updateStage4TicketBookingFields({
        id: ticket.id,
        bookingCodeStatus: 'FAILED',
        bookingCodeError: msg,
      });
      return { ok: false, ticket: await d.getStage4TicketById(ticket.id), message: msg };
    }

    const freshSnap = toOddsSnapshotRecord({
      dateKey: ticket.dateKey,
      predictionId: pred.id,
      sourceOdds: pred.odds,
      sportybetEventId: ev.eventId,
      sportybetMarketId: mapped.marketId,
      sportybetSpecifier: mappedSpec,
      sportybetOutcomeId: mapped.outcomeId,
      sportybetMarketDesc: mapped.marketDesc ?? leg.market,
      sportybetOutcomeDesc: mapped.outcomeDesc ?? leg.selection,
      sportybetOdds: mapped.odds,
      availabilityStatus: mapped.status,
      fetchedAt: now,
    });
    freshSnapshots.push(freshSnap);

    const boundApp = boundApprovals.get(pred.id) ?? null;
    if (boundApp && boundApp.predictionRevision !== (pred.revision ?? 1)) {
      const msg = `Pre-mint approval binding mismatch on ${leg.fixture}. Re-approve ticket.`;
      await d.updateStage4TicketBookingFields({
        id: ticket.id,
        bookingCodeStatus: 'FAILED',
        bookingCodeError: msg,
      });
      return { ok: false, ticket: await d.getStage4TicketById(ticket.id), message: msg };
    }

    const mintSourceCal = evaluateSourceCalibratedTierB({
      sourceIds: pred.sourceIds,
      sport: pred.sport,
      competition: pred.competition,
      market: pred.market,
      selection: pred.ourSelection,
      odds: mapped.odds,
      calibrationTable: mintCalTable,
    });

    const evalCheck = evaluateEligibility({
      prediction: pred,
      liveOdds: mapped.odds,
      availabilityStatus: mapped.status,
      oddsSnapshot: freshSnap,
      oddsSnapshotId: freshSnap.id,
      approvalStatus: ticket.approvalStatus ?? 'PENDING',
      sourceCalibration: mintSourceCal,
      requireLiveOdds: true,
      requireUserApproval,
      requireFutureKickoff: true,
      policyVersion: ACTIVE_POLICY_VERSION,
      now,
    });

    let mintOk = evalCheck.ok && (evalCheck.pCons ?? 0) >= riskCfg.minPCons;
    let mintFailReason = evalCheck.reason;
    if (!mintOk && leg.lane === 'SUPPORTED') {
      const autoDis = await loadSupportedLaneAutoDisableState().catch(() => ({
        autoDisabled: false,
        reason: null,
        triggeredAt: null,
        sampleSize: 0,
        brierScore: null,
        roi: null,
        calibrationGap: null,
      }));
      const suppMint = evaluateSupportedLaneEligibility({
        prediction: pred,
        evalResult: evalCheck,
        riskProfile: ticket.riskProfile,
        liveOdds: mapped.odds,
        availabilityStatus: mapped.status,
        oddsSnapshot: freshSnap,
        config: getSupportedLaneConfig(process.env, autoDis.autoDisabled),
        now,
      });
      mintOk = suppMint.eligible;
      mintFailReason = suppMint.reason;
    }
    if (!mintOk && isDailyAutoSlipTicket(ticket)) {
      const kickoffPassed = isFixtureAlreadyStarted(
        ticket.dateKey,
        leg.startTime,
        getLagosDateKey(now),
        getLagosTimeMinutes(now),
        0
      );
      if (!kickoffPassed && mapped.odds >= MIN_DAILY_SLIP_ODDS) {
        mintOk = true;
      } else {
        mintFailReason = kickoffPassed
          ? `Match already started (${leg.startTime} WAT).`
          : `Odds ${mapped.odds.toFixed(2)} below minimum ${MIN_DAILY_SLIP_ODDS.toFixed(2)}.`;
      }
    }

    if (!mintOk) {
      const msg = `Pre-mint eligibility failed on ${leg.fixture}: ${mintFailReason}`;
      await d.updateStage4TicketBookingFields({
        id: ticket.id,
        bookingCodeStatus: 'FAILED',
        bookingCodeError: msg,
      });
      return { ok: false, ticket: await d.getStage4TicketById(ticket.id), message: msg };
    }

    const recalcTier = recalculateConfidenceTierFromProbability(pred.estimatedProbability);
    const tier = recalcTier
      ? minNormalizedConfidenceTier(normalizeConfidenceTier(pred.confidence), recalcTier)
      : 'REJECTED';

    selectionsToMint.push({
      predictionId: pred.id,
      sport: leg.sport,
      competition: leg.competition,
      fixture: leg.fixture,
      homeTeam: pred.homeTeam,
      awayTeam: pred.awayTeam,
      startTime: leg.startTime,
      market: leg.market,
      ourSelection: leg.selection,
      confidence: tier,
      estimatedProbability: pred.estimatedProbability,
      sourceOdds: pred.odds,
      sportybetEventId: ev.eventId,
      sportybetMarketId: mapped.marketId,
      sportybetSpecifier: mappedSpec,
      sportybetOutcomeId: mapped.outcomeId,
      sportybetMarketDesc: mapped.marketDesc ?? leg.market,
      sportybetOutcomeDesc: mapped.outcomeDesc ?? leg.selection,
      sportybetOdds: mapped.odds,
      oddsDeltaPercent: null,
      reasonForSelection: leg.legExplanation,
      riskNote: pred.mainRiskWarning,
      legStatus: pred.status,
      actualScore: pred.actualScore,
    });
  }

  if (freshSnapshots.length > 0) {
    await d.saveOddsSnapshots(freshSnapshots);
  }

  const codeRes = await d.generateAndVerifySportyBetBookingCode(selectionsToMint, onLog);
  if (!codeRes.ok || !codeRes.shareCode) {
    const msg = codeRes.error || 'Failed to generate verified SportyBet booking code.';
    await d.updateStage4TicketBookingFields({
      id: ticket.id,
      bookingCode: null,
      shareUrl: null,
      bookingCodeStatus: 'FAILED',
      bookingCodeVerifiedAt: null,
      bookingCodeError: msg,
    });
    return { ok: false, ticket: await d.getStage4TicketById(ticket.id), message: msg };
  }

  // Final post-share live odds EV re-check
  for (const sel of selectionsToMint) {
    const k = makeSportyBetSelectionKey({
      eventId: sel.sportybetEventId,
      marketId: sel.sportybetMarketId,
      specifier: sel.sportybetSpecifier,
      outcomeId: sel.sportybetOutcomeId,
    });
    const shareOdd = codeRes.updatedOddsByKey.get(k) ?? sel.sportybetOdds;
    const pred = predMap.get(sel.predictionId);
    const postSourceCal = pred
      ? evaluateSourceCalibratedTierB({
          sourceIds: pred.sourceIds,
          sport: pred.sport,
          competition: pred.competition,
          market: pred.market,
          selection: pred.ourSelection,
          odds: shareOdd,
          calibrationTable: mintCalTable,
        })
      : null;
    const legMeta = ticket.legs.find((l) => l.predictionId === sel.predictionId);
    const postCheck = evaluateEligibility({
      prediction: pred,
      liveOdds: shareOdd,
      availabilityStatus: 'VERIFIED',
      approvalStatus: ticket.approvalStatus ?? 'PENDING',
      sourceCalibration: postSourceCal,
      requireLiveOdds: true,
      requireUserApproval,
      requireFutureKickoff: true,
      policyVersion: ACTIVE_POLICY_VERSION,
      now,
    });
    let postOk = postCheck.ok;
    let postFailReason = postCheck.reason;
    if (!postOk && pred && legMeta?.lane === 'SUPPORTED') {
      const autoDis = await loadSupportedLaneAutoDisableState().catch(() => ({
        autoDisabled: false,
        reason: null,
        triggeredAt: null,
        sampleSize: 0,
        brierScore: null,
        roi: null,
        calibrationGap: null,
      }));
      const suppPost = evaluateSupportedLaneEligibility({
        prediction: pred,
        evalResult: postCheck,
        riskProfile: ticket.riskProfile,
        liveOdds: shareOdd,
        availabilityStatus: 'VERIFIED',
        config: getSupportedLaneConfig(process.env, autoDis.autoDisabled),
        now,
      });
      postOk = suppPost.eligible;
      postFailReason = suppPost.reason;
    }
    if (!postOk && isDailyAutoSlipTicket(ticket)) {
      const kickoffPassed = isFixtureAlreadyStarted(
        ticket.dateKey,
        sel.startTime,
        getLagosDateKey(now),
        getLagosTimeMinutes(now),
        0
      );
      if (!kickoffPassed && shareOdd >= MIN_DAILY_SLIP_ODDS) {
        postOk = true;
      } else {
        postFailReason = kickoffPassed
          ? `Match already started (${sel.startTime} WAT).`
          : `Share odds ${shareOdd.toFixed(2)} below minimum ${MIN_DAILY_SLIP_ODDS.toFixed(2)}.`;
      }
    }
    if (!postOk) {
      const msg = `Rejected after SportyBet share-odds verification on ${sel.fixture}: ${postFailReason}`;
      await d.updateStage4TicketBookingFields({
        id: ticket.id,
        bookingCode: null,
        shareUrl: null,
        bookingCodeStatus: 'FAILED',
        bookingCodeVerifiedAt: null,
        bookingCodeError: msg,
      });
      return { ok: false, ticket: await d.getStage4TicketById(ticket.id), message: msg };
    }
  }

  const verifiedOdds =
    codeRes.verifiedCombinedOdds && codeRes.verifiedCombinedOdds > 1
      ? codeRes.verifiedCombinedOdds
      : Number(selectionsToMint.reduce((a, b) => a * b.sportybetOdds, 1).toFixed(2));

  await d.updateStage4TicketBookingFields({
    id: ticket.id,
    combinedOdds: verifiedOdds,
    bookingCode: codeRes.shareCode,
    shareUrl: codeRes.shareUrl,
    bookingCodeStatus: 'VERIFIED',
    bookingCodeVerifiedAt: now.toISOString(),
    bookingCodeError: null,
  });

  const updated = await d.getStage4TicketById(ticket.id);
  return {
    ok: true,
    ticket: updated,
    message: `Generated and bidirectionally verified booking code ${codeRes.shareCode} at ${verifiedOdds.toFixed(2)}x.`,
  };
}

export async function getStage4TicketExplanation(
  ticketId: string,
  deps: Partial<Stage4DeskDeps> = {}
): Promise<{
  ok: boolean;
  ticket: Stage4Ticket | null;
  policyRules: typeof ACTIVE_POLICY_RULES;
  candidateEvaluations: CandidateEvaluationRecord[];
}> {
  const d: Stage4DeskDeps = { ...DEFAULT_STAGE4_DEPS, ...deps };
  const ticket = await d.getStage4TicketById(ticketId);
  if (!ticket) {
    return {
      ok: false,
      ticket: null,
      policyRules: ACTIVE_POLICY_RULES,
      candidateEvaluations: [],
    };
  }
  const candidateEvaluations = await d.getCandidateEvaluationsByDate(ticket.dateKey);
  return {
    ok: true,
    ticket,
    policyRules: ACTIVE_POLICY_RULES,
    candidateEvaluations,
  };
}

// ============================================================
// P3: BOOKING-CODE STATE MACHINE & PROBE-GATED AUTO-MINTING
// ============================================================

export const BOOKING_CODE_TRANSITIONS: Record<BookingCodeStatus, readonly BookingCodeStatus[]> = {
  NONE: ['QUEUED', 'EXPIRED', 'FAILED'],
  PENDING: ['QUEUED', 'GENERATING', 'VERIFIED', 'FAILED', 'STALE', 'EXPIRED'],
  QUEUED: ['GENERATING', 'VERIFIED', 'FAILED', 'INVALID', 'EXPIRED', 'STALE'],
  GENERATING: ['GENERATED', 'VERIFIED', 'FAILED', 'INVALID', 'EXPIRED'],
  GENERATED: ['VERIFIED', 'INVALID', 'STALE', 'EXPIRED', 'FAILED'],
  VERIFIED: ['VERIFIED', 'STALE', 'EXPIRED', 'INVALID', 'FAILED'],
  STALE: ['QUEUED', 'GENERATING', 'EXPIRED', 'INVALID', 'FAILED'],
  INVALID: ['QUEUED', 'EXPIRED', 'FAILED'],
  FAILED: ['QUEUED', 'GENERATING', 'EXPIRED'],
  EXPIRED: ['EXPIRED'],
  UNAVAILABLE: ['QUEUED', 'EXPIRED'],
};

export function canTransitionBookingCodeStatus(
  from: BookingCodeStatus,
  to: BookingCodeStatus
): boolean {
  const allowed = BOOKING_CODE_TRANSITIONS[from] ?? [];
  return allowed.includes(to);
}

export function transitionBookingCodeStatus(
  from: BookingCodeStatus,
  to: BookingCodeStatus
): BookingCodeStatus {
  if (!canTransitionBookingCodeStatus(from, to)) {
    throw new Error(`Invalid booking code status transition: ${from} -> ${to}`);
  }
  return to;
}

export interface AutoMintDeps extends Stage4DeskDeps {
  getLatestCapabilityProbe: () => Promise<CapabilityProbeRecord>;
  verifySportyBetBookingCode: typeof verifySportyBetBookingCode;
  isAutomationAllowed: typeof assertAutomationAllowed;
}

const DEFAULT_AUTO_MINT_DEPS: AutoMintDeps = {
  ...DEFAULT_STAGE4_DEPS,
  getLatestCapabilityProbe,
  verifySportyBetBookingCode,
  isAutomationAllowed: assertAutomationAllowed,
};

function ticketToSlipSelections(
  ticket: Stage4Ticket,
  predMap: Map<string, AnalyzedPrediction>
): SportyBetSlipSelection[] {
  return ticket.legs.map((leg) => {
    const pred = predMap.get(leg.predictionId);
    const recalc = pred ? recalculateConfidenceTierFromProbability(pred.estimatedProbability) : null;
    const tier = recalc
      ? minNormalizedConfidenceTier(normalizeConfidenceTier(pred?.confidence ?? 'STRONG'), recalc)
      : 'STRONG';
    return {
      predictionId: leg.predictionId,
      sport: leg.sport,
      competition: leg.competition,
      fixture: leg.fixture,
      homeTeam: pred?.homeTeam ?? '',
      awayTeam: pred?.awayTeam ?? '',
      startTime: leg.startTime,
      market: leg.market,
      ourSelection: leg.selection,
      confidence: tier,
      estimatedProbability: leg.pCons,
      sourceOdds: pred?.odds ?? null,
      sportybetEventId: leg.sportybetEventId,
      sportybetMarketId: leg.sportybetMarketId,
      sportybetSpecifier: leg.sportybetSpecifier,
      sportybetOutcomeId: leg.sportybetOutcomeId,
      sportybetMarketDesc: leg.market,
      sportybetOutcomeDesc: leg.selection,
      sportybetOdds: leg.odds,
      oddsDeltaPercent: null,
      reasonForSelection: leg.legExplanation,
      riskNote: pred?.mainRiskWarning ?? '',
      legStatus: pred?.status ?? 'PENDING',
      actualScore: pred?.actualScore ?? null,
    };
  });
}

export async function autoMintBookingCodesForStage4Tickets(
  params: {
    dateKey?: string;
    ticketIds?: string[];
    allowUnverifiedProbe?: boolean;
  } = {},
  deps: Partial<AutoMintDeps> = {}
): Promise<{
  ok: boolean;
  dateKey: string;
  probeStatus: CapabilityProbeRecord['status'];
  unofficialNotice: string;
  mintedCount: number;
  reusedCount: number;
  invalidCount: number;
  expiredCount: number;
  failedCount: number;
  tickets: Stage4Ticket[];
  message: string;
}> {
  const d: AutoMintDeps = { ...DEFAULT_AUTO_MINT_DEPS, ...deps };
  const dateKey = params.dateKey ?? getLagosDateKey(d.now());
  const now = d.now();
  const nowDateKey = getLagosDateKey(now);
  const nowMinutes = getLagosTimeMinutes(now);

  const probe = await d.getLatestCapabilityProbe();
  const gate = await d.isAutomationAllowed('AUTO_BOOKING_CODES');
  const existingTickets = await d.getActiveStage4TicketsByDate(dateKey);

  if (!gate.allowed) {
    return {
      ok: false,
      dateKey,
      probeStatus: probe.status,
      unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
      mintedCount: 0,
      reusedCount: 0,
      invalidCount: 0,
      expiredCount: 0,
      failedCount: 0,
      tickets: existingTickets,
      message: gate.reason || 'Automated SportyBet booking-code minting is paused by safety controls.',
    };
  }

  if (!params.allowUnverifiedProbe && probe.status !== 'VERIFIED') {
    return {
      ok: false,
      dateKey,
      probeStatus: probe.status,
      unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
      mintedCount: 0,
      reusedCount: 0,
      invalidCount: 0,
      expiredCount: 0,
      failedCount: 0,
      tickets: existingTickets,
      message: `Auto-mint blocked: SportyBet capability probe status is ${probe.status}. Run probe verification first.`,
    };
  }

  const predictions = await d.getAnalyzedPredictionsByDate(dateKey);
  const predMap = new Map(predictions.map((p) => [p.id, p]));

  // Cache already verified booking codes by legSetHash for idempotent reuse
  const verifiedHashCache = new Map<
    string,
    { code: string; shareUrl: string | null; combinedOdds: number; verifiedAt: string }
  >();
  for (const t of existingTickets) {
    if (
      t.bookingCode &&
      t.bookingCodeStatus === 'VERIFIED' &&
      t.driftStatus !== 'DISQUALIFIED' &&
      t.driftStatus !== 'DRIFTED' &&
      t.legs.length > 0
    ) {
      const h = t.legSetHash || computeLegSetHash(t.legs);
      verifiedHashCache.set(h, {
        code: t.bookingCode,
        shareUrl: t.shareUrl,
        combinedOdds: t.combinedOdds,
        verifiedAt: t.bookingCodeVerifiedAt ?? now.toISOString(),
      });
    }
  }

  const targets = params.ticketIds?.length
    ? existingTickets.filter((t) => params.ticketIds!.includes(t.id))
    : existingTickets;

  let mintedCount = 0;
  let reusedCount = 0;
  let invalidCount = 0;
  let expiredCount = 0;
  let failedCount = 0;

  for (const ticket of targets) {
    if (ticket.legs.length === 0) continue;
    let curStatus: BookingCodeStatus = ticket.bookingCodeStatus ?? 'NONE';

    // Check expiry (kickoff passed or expiresAt reached on unverified/stale code)
    const hasStartedLeg = ticket.legs.some((leg) =>
      isFixtureAlreadyStarted(ticket.dateKey, leg.startTime, nowDateKey, nowMinutes, 0)
    );
    const ticketExpiredByTime =
      Boolean(ticket.expiresAt) &&
      Number.isFinite(Date.parse(ticket.expiresAt!)) &&
      Date.parse(ticket.expiresAt!) <= now.getTime();

    if (hasStartedLeg || (ticketExpiredByTime && curStatus === 'STALE')) {
      if (canTransitionBookingCodeStatus(curStatus, 'EXPIRED')) {
        curStatus = transitionBookingCodeStatus(curStatus, 'EXPIRED');
      } else {
        curStatus = 'EXPIRED';
      }
      await d.updateStage4TicketBookingFields({
        id: ticket.id,
        bookingCodeStatus: curStatus,
        bookingCodeError: hasStartedLeg
          ? 'Expired: one or more legs have reached kickoff time.'
          : 'Expired: ticket refresh window elapsed before re-verification.',
      });
      expiredCount++;
      continue;
    }

    if (curStatus === 'VERIFIED' && ticket.bookingCode && ticket.driftStatus !== 'DRIFTED') {
      continue;
    }

    const hash = ticket.legSetHash || computeLegSetHash(ticket.legs);
    const cached = verifiedHashCache.get(hash);
    if (cached) {
      // Transition NONE/FAILED/STALE -> QUEUED -> GENERATING -> VERIFIED via share check
      if (canTransitionBookingCodeStatus(curStatus, 'QUEUED')) {
        curStatus = transitionBookingCodeStatus(curStatus, 'QUEUED');
      }
      if (canTransitionBookingCodeStatus(curStatus, 'GENERATING')) {
        curStatus = transitionBookingCodeStatus(curStatus, 'GENERATING');
      }
      const slipSelections = ticketToSlipSelections(ticket, predMap);
      const verifyCheck = await d.verifySportyBetBookingCode(cached.code, slipSelections);
      if (verifyCheck.valid) {
        curStatus = transitionBookingCodeStatus(curStatus, 'VERIFIED');
        await d.updateStage4TicketBookingFields({
          id: ticket.id,
          combinedOdds: verifyCheck.combinedOdds ?? cached.combinedOdds,
          bookingCode: verifyCheck.shareCode,
          shareUrl: verifyCheck.shareUrl,
          bookingCodeStatus: curStatus,
          bookingCodeVerifiedAt: now.toISOString(),
          bookingCodeError: null,
        });
        reusedCount++;
        continue;
      }
      // Cached code invalidated upstream -> mark INVALID or fall through to fresh mint
      curStatus = transitionBookingCodeStatus(curStatus, 'INVALID');
      await d.updateStage4TicketBookingFields({
        id: ticket.id,
        bookingCodeStatus: curStatus,
        bookingCodeError: verifyCheck.message,
      });
      invalidCount++;
      continue;
    }

    // Standard full state progression: NONE/STALE/FAILED -> QUEUED -> GENERATING -> GENERATED/VERIFIED | INVALID | FAILED
    if (canTransitionBookingCodeStatus(curStatus, 'QUEUED')) {
      curStatus = transitionBookingCodeStatus(curStatus, 'QUEUED');
      await d.updateStage4TicketBookingFields({
        id: ticket.id,
        bookingCodeStatus: curStatus,
        bookingCodeError: null,
      });
    }
    if (canTransitionBookingCodeStatus(curStatus, 'GENERATING')) {
      curStatus = transitionBookingCodeStatus(curStatus, 'GENERATING');
      await d.updateStage4TicketBookingFields({
        id: ticket.id,
        bookingCodeStatus: curStatus,
      });
    }

    const genRes = await generateCodeForStage4Ticket(
      { ticketId: ticket.id, requireUserApproval: false },
      d
    );
    if (genRes.ok && genRes.ticket?.bookingCode) {
      // Guard against severe adverse combined-odds drift (>5% lower than ticket expected combinedOdds)
      const mintedOdds = genRes.ticket.combinedOdds;
      const dropRatio =
        ticket.combinedOdds > 1 && mintedOdds > 1
          ? (ticket.combinedOdds - mintedOdds) / ticket.combinedOdds
          : 0;

      if (dropRatio > 0.05) {
        await d.updateStage4TicketBookingFields({
          id: ticket.id,
          bookingCode: null,
          shareUrl: null,
          bookingCodeStatus: 'INVALID',
          bookingCodeVerifiedAt: null,
          bookingCodeError: `Code rejected: combined odds drifted ${(dropRatio * 100).toFixed(1)}% (${ticket.combinedOdds.toFixed(2)} -> ${mintedOdds.toFixed(2)}).`,
        });
        invalidCount++;
      } else {
        verifiedHashCache.set(hash, {
          code: genRes.ticket.bookingCode,
          shareUrl: genRes.ticket.shareUrl,
          combinedOdds: genRes.ticket.combinedOdds,
          verifiedAt: now.toISOString(),
        });
        mintedCount++;
      }
    } else {
      const errMsg = genRes.message || 'Booking code generation failed';
      const isIdentityMismatch = /mismatch|unavailable|drifted/i.test(errMsg);
      if (isIdentityMismatch) {
        await d.updateStage4TicketBookingFields({
          id: ticket.id,
          bookingCodeStatus: 'INVALID',
          bookingCodeError: errMsg,
        });
        invalidCount++;
      } else {
        failedCount++;
      }
    }
  }

  await recordAuditEvent({
    eventType: 'STAGE4_AUTO_MINT_BATCH',
    actor: 'system:auto_mint',
    reason: `Minted ${mintedCount}, reused ${reusedCount}, invalid ${invalidCount}, expired ${expiredCount}, failed ${failedCount}.`,
    details: { dateKey, mintedCount, reusedCount, invalidCount, expiredCount, failedCount },
  });

  const updatedTickets = await d.getActiveStage4TicketsByDate(dateKey);
  return {
    ok: failedCount === 0 && invalidCount === 0,
    dateKey,
    probeStatus: probe.status,
    unofficialNotice: SPORTYBET_UNOFFICIAL_INTEGRATION_NOTICE,
    mintedCount,
    reusedCount,
    invalidCount,
    expiredCount,
    failedCount,
    tickets: updatedTickets,
    message: `Auto-mint completed: ${mintedCount} newly minted, ${reusedCount} reused by hash, ${invalidCount} invalid, ${expiredCount} expired, ${failedCount} failed.`,
  };
}


