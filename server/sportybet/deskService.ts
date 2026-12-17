import crypto from 'node:crypto';
import type {
  AnalyzedPrediction,
  BoundSelectionApproval,
  CandidateEvaluationRecord,
  OddsSnapshotRecord,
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
  batchUpsertBoundSelectionApprovals,
  getActiveSportyBetSlipsByDate,
  getActiveStage4TicketsByDate,
  getAnalyzedPredictionsByDate,
  getBoundSelectionApprovalsByDate,
  getCandidateEvaluationsByDate,
  getLatestOddsSnapshotsByDate,
  getNextSlipVersionMap,
  getNextStage4TicketVersionMap,
  getSetting,
  getSportyBetAllTimeHistory,
  getSportyBetApprovalsByDate,
  getSportyBetHistorySlipsForVerification,
  getSportyBetSlipById,
  getSportyBetVerificationsByDate,
  getStage4TicketById,
  insertSportyBetRequestLog,
  saveCandidateEvaluations,
  saveOddsSnapshots,
  saveSportyBetSlipsVersioned,
  saveSportyBetVerifications,
  saveStage4TicketsVersioned,
  setSetting,
  setStage4TicketApproval,
  syncSportyBetSlipsSettlement,
  updateSportyBetSlipFields,
  updateStage4TicketBookingFields,
} from '../db';
import {
  ACTIVE_POLICY_RULES,
  ACTIVE_POLICY_VERSION,
  evaluateEligibility,
  isOddsSnapshotFresh,
  toCandidateEvaluationRecord,
} from '../engine/eligibilityService';
import { runResultsVerification } from '../engine/resultsTracker';
import {
  getLagosDateKey,
  getLagosTimeMinutes,
  isFixtureAlreadyStarted,
  minNormalizedConfidenceTier,
  normalizeConfidenceTier,
  recalculateConfidenceTierFromProbability,
} from '../logic/marketMath';
import {
  buildAllFiveSlips,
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
  RISK_PROFILE_CONFIG,
  type TicketCandidateInput,
} from './ticketEngine';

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
  const boundApprovals = await getBoundSelectionApprovalsByDate(targetDateKey);
  const now = new Date();
  const evalRecords: CandidateEvaluationRecord[] = predictions.map((pred) => {
    const snap = snapByPred.get(pred.id) ?? null;
    const verif = verifByPred.get(pred.id);
    const evalRes = evaluateEligibility({
      prediction: pred,
      liveOdds: snap?.sportybetOdds ?? verif?.sportybetOdds ?? null,
      availabilityStatus: snap?.availabilityStatus ?? verif?.availabilityStatus ?? null,
      oddsSnapshot: snap,
      oddsSnapshotId: snap?.id ?? null,
      boundApproval: boundApprovals.get(pred.id) ?? null,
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

  const [approvals, boundApprovals] = await Promise.all([
    getSportyBetApprovalsByDate(dateKey),
    getBoundSelectionApprovalsByDate(dateKey),
  ]);
  const snapByPred = new Map<string, OddsSnapshotRecord>(
    verification.oddsSnapshots.map((s) => [s.predictionId, s])
  );
  const now = new Date();
  const evalRecords: CandidateEvaluationRecord[] = predictions.map((pred) => {
    const snap = snapByPred.get(pred.id) ?? null;
    const evalRes = evaluateEligibility({
      prediction: pred,
      liveOdds: snap?.sportybetOdds ?? null,
      availabilityStatus: snap?.availabilityStatus ?? null,
      oddsSnapshot: snap,
      oddsSnapshotId: snap?.id ?? null,
      approvalStatus: approvals.get(pred.id)?.approvalStatus ?? null,
      boundApproval: boundApprovals.get(pred.id) ?? null,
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

  const approvedIds = new Set<string>(
    Array.from(approvals.values())
      .filter((a) => a.approvalStatus === 'APPROVED')
      .map((a) => a.predictionId)
  );

  if (approvedIds.size === 0) {
    const liveValueReady = verification.matchedCandidates.filter(
      (m) =>
        validateSportyBetSlipSelection({
          prediction: m.prediction,
          liveOdds: m.sportybetOdds,
          availabilityStatus: m.availabilityStatus,
          oddsSnapshot: snapByPred.get(m.prediction.id) ?? null,
          requireLiveOdds: true,
          requireUserApproval: false,
          requireFutureKickoff: true,
          now,
        }).ok
    ).length;
    return {
      ok: false,
      dateKey,
      sportybetReachable: verification.sportybetReachable,
      awaitingApproval: true,
      slips: await getActiveSportyBetSlipsByDate(dateKey),
      verifiedCount: verification.matchedCandidates.length,
      unavailableCount: verification.unavailableRecords.length,
      message:
        liveValueReady > 0
          ? `Approval required: ${liveValueReady} SportyBet-verified candidate(s) passed live-price checks. Approve at least one selection before generating slips.`
          : 'No user-approved selections found for this date. Verify candidates and approve qualifying picks first.',
    };
  }

  const maxSelectionsCap = await getSportyBetMaxSelectionsCap();
  const nextVersions = await getNextSlipVersionMap(dateKey);
  const builtSlips = buildAllFiveSlips({
    dateKey,
    matchedCandidates: verification.matchedCandidates,
    maxSelectionsCap,
    nextVersions,
    onlyCategory: params.onlyCategory,
    approvedPredictionIds: approvedIds,
  });

  // Refresh live SportyBet odds & re-check full eligibility + value + market mapping immediately prior to booking-code generation
  const selectedEventIds = Array.from(
    new Set(builtSlips.flatMap((s) => s.selections.map((sel) => sel.sportybetEventId)))
  );
  const predMap = new Map<string, AnalyzedPrediction>(predictions.map((p) => [p.id, p]));
  const freshDetails = new Map<string, Awaited<ReturnType<typeof fetchSportyBetEventDetail>>>();
  for (let i = 0; i < selectedEventIds.length; i += 8) {
    const slice = selectedEventIds.slice(i, i + 8);
    const fetched = await Promise.all(slice.map((id) => fetchSportyBetEventDetail(id, onLog)));
    slice.forEach((id, idx) => freshDetails.set(id, fetched[idx]));
  }

  for (const slip of builtSlips) {
    if (slip.selections.length === 0) continue;
    const keptSelections: typeof slip.selections = [];
    const droppedReasons: string[] = [];

    for (const sel of slip.selections) {
      const ev = freshDetails.get(sel.sportybetEventId);
      const pred = predMap.get(sel.predictionId);
      if (!ev || !pred) {
        droppedReasons.push(`${sel.fixture} (Live SportyBet verification or prediction missing)`);
        continue;
      }

      const remapped = mapPredictionToSportyBetMarket(pred, ev);
      const approvalStatus = approvals.get(pred.id)?.approvalStatus ?? 'PENDING';
      const validation = validateSportyBetSlipSelection({
        prediction: pred,
        liveOdds: remapped.odds,
        availabilityStatus: remapped.status,
        approvalStatus,
        boundApproval: boundApprovals.get(pred.id) ?? null,
        requireLiveOdds: true,
        requireUserApproval: true,
        requireFutureKickoff: true,
        now,
      });

      if (!validation.ok || !remapped.odds || !remapped.marketId || !remapped.outcomeId) {
        const reasonText =
          remapped.status !== 'VERIFIED' && remapped.status !== 'ODDS_CHANGED'
            ? remapped.notes
            : validation.reason;
        droppedReasons.push(`${sel.fixture} (${reasonText})`);
        continue;
      }

      const remappedSpecifier = remapped.specifier ?? '';
      const existingSpecifier = sel.sportybetSpecifier ?? '';
      if (
        remapped.marketId !== sel.sportybetMarketId ||
        remapped.outcomeId !== sel.sportybetOutcomeId ||
        remappedSpecifier !== existingSpecifier
      ) {
        droppedReasons.push(
          `${sel.fixture} (SportyBet market/outcome identity changed from ${sel.sportybetMarketId}:${existingSpecifier}:${sel.sportybetOutcomeId} to ${remapped.marketId}:${remappedSpecifier}:${remapped.outcomeId})`
        );
        continue;
      }

      if (remapped.odds !== sel.sportybetOdds) {
        sel.sportybetOdds = remapped.odds;
        sel.oddsDeltaPercent =
          sel.sourceOdds && sel.sourceOdds > 1
            ? Number((((remapped.odds - sel.sourceOdds) / sel.sourceOdds) * 100).toFixed(1))
            : null;
      }
      sel.confidence = validation.tier;
      keptSelections.push(sel);
    }

    slip.selections = keptSelections;
    if (keptSelections.length > 0) {
      slip.combinedOdds = Number(
        keptSelections.reduce((acc, s) => acc * s.sportybetOdds, 1).toFixed(2)
      );
      const prob = calculateAccumulatorProbability(
        keptSelections.map((s) => ({
          estimatedProbability: s.estimatedProbability,
          fixtureKey: predMap.get(s.predictionId)?.fixtureKey,
          competition: s.competition,
          sport: s.sport,
        }))
      );
      slip.estimatedProbability = prob.probability;
      slip.isCorrelated = prob.isCorrelated;
      slip.correlationNotes = prob.correlationNotes;
      if (droppedReasons.length > 0) {
        slip.status = 'PARTIAL';
        slip.riskSummary = `${slip.riskSummary} Excluded on pre-mint live re-check: ${droppedReasons.join('; ')}.`;
      }
    } else {
      slip.combinedOdds = 0;
      slip.estimatedProbability = 0;
      slip.status = 'UNAVAILABLE';
      slip.bookingCodeStatus = 'UNAVAILABLE';
      slip.bookingCodeError = `All legs failed live pre-mint re-check: ${droppedReasons.join('; ')}.`;
    }
  }

  // Generate genuine SportyBet Nigeria booking codes for every built slip with selections
  await Promise.all(
    builtSlips.map(async (slip) => {
      if (slip.selections.length === 0) {
        if (!verification.sportybetReachable) {
          slip.status = 'UNAVAILABLE';
          slip.bookingCodeStatus = 'PENDING';
          slip.bookingCodeError =
            'SportyBet Nigeria feed unreachable; predictions preserved and verification pending.';
        }
        return;
      }

      const codeRes = await generateAndVerifySportyBetBookingCode(slip.selections, onLog);
      slip.bookingCode = codeRes.shareCode;
      slip.shareUrl = codeRes.shareUrl;
      slip.bookingCodeStatus = codeRes.status;
      slip.bookingCodeVerifiedAt = codeRes.ok ? new Date().toISOString() : null;
      slip.bookingCodeError = codeRes.error;

      // Sync exact verified SportyBet odds returned during code verification & verify EV still holds
      if (codeRes.updatedOddsByKey.size > 0) {
        let postMintFailedReason: string | null = null;
        for (const sel of slip.selections) {
          const k = makeSportyBetSelectionKey({
            eventId: sel.sportybetEventId,
            marketId: sel.sportybetMarketId,
            specifier: sel.sportybetSpecifier,
            outcomeId: sel.sportybetOutcomeId,
          });
          const liveOdd = codeRes.updatedOddsByKey.get(k);
          if (liveOdd && liveOdd > 1) {
            sel.sportybetOdds = liveOdd;
            const pred = predMap.get(sel.predictionId);
            const postCheck = validateSportyBetSlipSelection({
              prediction: pred,
              liveOdds: liveOdd,
              availabilityStatus: 'VERIFIED',
              approvalStatus: approvals.get(sel.predictionId)?.approvalStatus ?? 'PENDING',
              requireLiveOdds: true,
              requireUserApproval: true,
              requireFutureKickoff: true,
            });
            if (!postCheck.ok) {
              postMintFailedReason = `${sel.fixture}: ${postCheck.reason}`;
            }
          }
        }
        slip.combinedOdds = Number(
          slip.selections.reduce((acc, s) => acc * s.sportybetOdds, 1).toFixed(2)
        );
        if (postMintFailedReason) {
          slip.bookingCode = null;
          slip.shareUrl = null;
          slip.bookingCodeStatus = 'FAILED';
          slip.bookingCodeVerifiedAt = null;
          slip.bookingCodeError = `Rejected after share-price re-check: ${postMintFailedReason}`;
          slip.status = 'PARTIAL';
        }
      }
      if (codeRes.verifiedCombinedOdds && codeRes.verifiedCombinedOdds > 1 && slip.bookingCodeStatus !== 'FAILED') {
        slip.combinedOdds = codeRes.verifiedCombinedOdds;
      }
    })
  );

  await saveSportyBetSlipsVersioned(builtSlips);
  await syncSportyBetSlipsSettlement(dateKey);
  await buildStage4TicketsForDate({
    dateKey,
    maxSelectionsCap,
    requireUserApproval: false,
    refreshFromSportyBet: false,
  }).catch((err) => console.warn('[sportybet] Stage 4 ticket sync warn:', err));
  await verifyAllSportyBetHistoryCodes({ dateKey, triggerResultsCheck: false }).catch((err) =>
    console.warn('[sportybet] post-build history code verification warn:', err)
  );

  return {
    ok: true,
    dateKey,
    sportybetReachable: verification.sportybetReachable,
    slips: await getActiveSportyBetSlipsByDate(dateKey),
    verifiedCount: verification.matchedCandidates.length,
    unavailableCount: verification.unavailableRecords.length,
    message: verification.sportybetReachable
      ? `Verified ${verification.matchedCandidates.length} market(s) on SportyBet Nigeria and built ${builtSlips.length} approved slip(s).`
      : 'SportyBet Nigeria could not be reached; predictions preserved and verification marked pending.',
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
  insertSportyBetRequestLog: typeof insertSportyBetRequestLog;
  syncSportyBetSlipsSettlement: typeof syncSportyBetSlipsSettlement;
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
  insertSportyBetRequestLog,
  syncSportyBetSlipsSettlement,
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
    await d.runResultsVerification(options.dateKey).catch((err) =>
      console.warn('[sportybet] results check before code verification warn:', err)
    );
  }

  const settledUpdated = await d.syncSportyBetSlipsSettlement(options.dateKey);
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
      await d.updateSportyBetSlipFields({
        id: slip.id,
        lastVerifiedAt: nowIso,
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
    } else {
      preKickoffMismatchCount++;
      const hadVerifiedSlip =
        slip.bookingCodeStatus === 'VERIFIED' && Boolean(slip.bookingCode);
      if (hadVerifiedSlip) {
        // Preserve already-verified slip snapshot while surfacing the verification discrepancy
        await d.updateSportyBetSlipFields({
          id: slip.id,
          bookingCodeError: check.message,
          lastVerifiedAt: nowIso,
        });
      } else {
        await d.updateSportyBetSlipFields({
          id: slip.id,
          bookingCodeStatus: 'FAILED',
          bookingCodeError: check.message,
          lastVerifiedAt: nowIso,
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
        requireUserApproval: true,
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

      const check = evaluateEligibility({
        prediction: pred,
        liveOdds: effOdds,
        availabilityStatus: effStatus,
        oddsSnapshot: snap,
        oddsSnapshotId: snap?.id ?? null,
        approvalStatus: 'APPROVED',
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
  batchUpsertBoundSelectionApprovals: typeof batchUpsertBoundSelectionApprovals;
  updateStage4TicketBookingFields: typeof updateStage4TicketBookingFields;
  verifyPredictionsOnSportyBet: typeof verifyPredictionsOnSportyBet;
  saveSportyBetVerifications: typeof saveSportyBetVerifications;
  fetchSportyBetEventDetail: typeof fetchSportyBetEventDetail;
  generateAndVerifySportyBetBookingCode: typeof generateAndVerifySportyBetBookingCode;
  insertSportyBetRequestLog: typeof insertSportyBetRequestLog;
  getSportyBetMaxSelectionsCap: typeof getSportyBetMaxSelectionsCap;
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
  batchUpsertBoundSelectionApprovals,
  updateStage4TicketBookingFields,
  verifyPredictionsOnSportyBet,
  saveSportyBetVerifications,
  fetchSportyBetEventDetail,
  generateAndVerifySportyBetBookingCode,
  insertSportyBetRequestLog,
  getSportyBetMaxSelectionsCap,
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

  const [predictions, verifications, snapshots, boundApprovals, legacyApprovals] = await Promise.all([
    d.getAnalyzedPredictionsByDate(targetDateKey),
    d.getSportyBetVerificationsByDate(targetDateKey),
    d.getLatestOddsSnapshotsByDate(targetDateKey),
    d.getBoundSelectionApprovalsByDate(targetDateKey),
    d.getSportyBetApprovalsByDate(targetDateKey),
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
    const res = evaluateEligibility({
      prediction: pred,
      liveOdds: snap?.sportybetOdds ?? verif?.sportybetOdds ?? null,
      availabilityStatus: snap?.availabilityStatus ?? verif?.availabilityStatus ?? null,
      oddsSnapshot: snap,
      oddsSnapshotId: snap?.id ?? null,
      approvalStatus: legacyApprovals.get(pred.id)?.approvalStatus ?? null,
      boundApproval: boundApprovals.get(pred.id) ?? null,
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
  candidateEvaluations: CandidateEvaluationRecord[];
  retainedCount: number;
  rejectedCount: number;
  message: string;
}> {
  const d: Stage4DeskDeps = { ...DEFAULT_STAGE4_DEPS, ...deps };
  const dateKey = params.dateKey ?? getLagosDateKey(d.now());
  const now = d.now();

  const predictions = await d.getAnalyzedPredictionsByDate(dateKey);
  if (predictions.length === 0) {
    return {
      ok: false,
      dateKey,
      policyVersion: ACTIVE_POLICY_VERSION,
      tickets: [],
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

  const [boundApprovals, legacyApprovals, versionRows, capSetting] = await Promise.all([
    d.getBoundSelectionApprovalsByDate(dateKey),
    d.getSportyBetApprovalsByDate(dateKey),
    d.getNextStage4TicketVersionMap(dateKey),
    params.maxSelectionsCap !== undefined ? Promise.resolve(params.maxSelectionsCap) : d.getSportyBetMaxSelectionsCap(),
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

  const built = buildStage4Tickets({
    dateKey,
    candidates: candidateInputs,
    maxSelectionsCap: capSetting,
    requireUserApproval: params.requireUserApproval ?? false,
    nextVersions,
    onlyRiskProfiles: params.onlyRiskProfiles,
    onlyTargetTiers: params.onlyTargetTiers,
    now,
  });

  await d.saveCandidateEvaluations(built.candidateEvaluations);
  await d.saveStage4TicketsVersioned(built.tickets);

  return {
    ok: true,
    dateKey,
    policyVersion: ACTIVE_POLICY_VERSION,
    tickets: built.tickets,
    candidateEvaluations: built.candidateEvaluations,
    retainedCount: built.retainedCount,
    rejectedCount: built.rejectedCount,
    message: `Built ${built.tickets.length} Stage 4 multi-sport ticket(s) from ${built.retainedCount} RETAINED selection(s) (${built.rejectedCount} excluded).`,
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
    return { ok: false, ticket: null, message: 'Stage 4 ticket not found.' };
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
      message: 'Cannot approve an empty Stage 4 ticket.',
    };
  }

  const now = d.now();
  const [predictions, snapshots] = await Promise.all([
    d.getAnalyzedPredictionsByDate(ticket.dateKey),
    d.getLatestOddsSnapshotsByDate(ticket.dateKey),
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
      const check = evaluateEligibility({
        prediction: pred,
        liveOdds: snap.sportybetOdds,
        availabilityStatus: snap.availabilityStatus,
        oddsSnapshot: snap,
        oddsSnapshotId: snap.id,
        approvalStatus: 'APPROVED',
        requireLiveOdds: true,
        requireUserApproval: false,
        requireFutureKickoff: true,
        policyVersion: ACTIVE_POLICY_VERSION,
        now,
      });
      if (!check.ok || (check.pCons ?? 0) < riskCfg.minPCons) {
        return {
          ok: false,
          ticket,
          message: `Leg ${leg.fixture} failed Stage 4 approval check: ${check.reason}`,
        };
      }
      boundItems.push({
        dateKey: ticket.dateKey,
        predictionId: pred.id,
        predictionRevision: pred.revision ?? 1,
        oddsSnapshotId: snap.id,
        policyVersion: ACTIVE_POLICY_VERSION,
        approvalStatus: 'APPROVED',
        note: params.note ?? `Approved via Stage 4 ticket ${ticket.id}`,
        updatedAt: now.toISOString(),
      });
    }

    await d.batchUpsertBoundSelectionApprovals(boundItems);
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
    message: `Stage 4 ticket ${ticket.id} marked ${params.approvalStatus} (snapshot hash ${snapshotBundleHash}).`,
  };
}

export async function generateCodeForStage4Ticket(
  params: { ticketId: string },
  deps: Partial<Stage4DeskDeps> = {}
): Promise<{
  ok: boolean;
  ticket: Stage4Ticket | null;
  message: string;
}> {
  const d: Stage4DeskDeps = { ...DEFAULT_STAGE4_DEPS, ...deps };
  const ticket = await d.getStage4TicketById(params.ticketId);
  if (!ticket) {
    return { ok: false, ticket: null, message: 'Stage 4 ticket not found.' };
  }
  if (ticket.legs.length === 0) {
    return { ok: false, ticket, message: 'Cannot generate booking code for empty ticket.' };
  }
  if (ticket.approvalStatus !== 'APPROVED') {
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

  const currentBundleHash = buildTicketSnapshotBundleHash(ticket.legs);
  if (!ticket.snapshotBundleHash || ticket.snapshotBundleHash !== currentBundleHash) {
    return {
      ok: false,
      ticket,
      message: 'Ticket approval snapshot hash does not match current legs/snapshots. Re-approve ticket before minting.',
    };
  }

  const now = d.now();
  const [predictions, boundApprovals] = await Promise.all([
    d.getAnalyzedPredictionsByDate(ticket.dateKey),
    d.getBoundSelectionApprovalsByDate(ticket.dateKey),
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

    const evalCheck = evaluateEligibility({
      prediction: pred,
      liveOdds: mapped.odds,
      availabilityStatus: mapped.status,
      oddsSnapshot: freshSnap,
      oddsSnapshotId: freshSnap.id,
      approvalStatus: 'APPROVED',
      requireLiveOdds: true,
      requireUserApproval: true,
      requireFutureKickoff: true,
      policyVersion: ACTIVE_POLICY_VERSION,
      now,
    });

    if (!evalCheck.ok || (evalCheck.pCons ?? 0) < riskCfg.minPCons) {
      const msg = `Pre-mint eligibility failed on ${leg.fixture}: ${evalCheck.reason}`;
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
    const postCheck = evaluateEligibility({
      prediction: pred,
      liveOdds: shareOdd,
      availabilityStatus: 'VERIFIED',
      approvalStatus: 'APPROVED',
      requireLiveOdds: true,
      requireUserApproval: true,
      requireFutureKickoff: true,
      policyVersion: ACTIVE_POLICY_VERSION,
      now,
    });
    if (!postCheck.ok) {
      const msg = `Rejected after SportyBet share-odds verification on ${sel.fixture}: ${postCheck.reason}`;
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
    message: `Generated and bidirectionally verified Stage 4 booking code ${codeRes.shareCode} at ${verifiedOdds.toFixed(2)}x.`,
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

