import crypto from 'node:crypto';
import type {
  AnalyzedPrediction,
  SlipCategory,
  SportyBetSlip,
  SportyBetVerificationRecord,
} from '../../src/types/prediction';
import {
  getActiveSportyBetSlipsByDate,
  getAnalyzedPredictionsByDate,
  getNextSlipVersionMap,
  getSetting,
  getSportyBetApprovalsByDate,
  getSportyBetSlipById,
  getSportyBetVerificationsByDate,
  insertSportyBetRequestLog,
  saveSportyBetSlipsVersioned,
  saveSportyBetVerifications,
  setSetting,
  syncSportyBetSlipsSettlement,
  updateSportyBetSlipFields,
} from '../db';
import { getLagosDateKey } from '../logic/marketMath';
import {
  buildAllFiveSlips,
  calculateAccumulatorProbability,
  evaluateLiveSportyBetSelection,
  mapPredictionToSportyBetMarket,
  revalidateSlipAtLiveOdds,
  type MatchedCandidate,
} from './slipBuilder';
import {
  fetchSportyBetEventDetail,
  generateAndVerifySportyBetBookingCode,
  verifyPredictionsOnSportyBet,
  verifySportyBetBookingCode,
} from './sportybetClient';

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
  bypassApprovalCheck?: boolean;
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

  const approvals = await getSportyBetApprovalsByDate(dateKey);
  const approvedIds = new Set<string>(
    Array.from(approvals.values())
      .filter((a) => a.approvalStatus === 'APPROVED')
      .map((a) => a.predictionId)
  );

  if (!params.bypassApprovalCheck && approvedIds.size === 0) {
    const liveValueReady = verification.matchedCandidates.filter(
      (m) => evaluateLiveSportyBetSelection(m.prediction, m.sportybetOdds).ok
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
    approvedPredictionIds: params.bypassApprovalCheck ? undefined : approvedIds,
  });

  // Refresh live SportyBet odds & re-check value + market mapping immediately prior to booking-code generation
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
        keptSelections.push(sel);
        continue;
      }

      const remapped = mapPredictionToSportyBetMarket(pred, ev);
      if (
        (remapped.status !== 'VERIFIED' && remapped.status !== 'ODDS_CHANGED') ||
        !remapped.odds ||
        remapped.odds <= 1
      ) {
        droppedReasons.push(`${sel.fixture} (${remapped.notes})`);
        continue;
      }

      const evCheck = evaluateLiveSportyBetSelection(pred, remapped.odds);
      if (!evCheck.ok) {
        droppedReasons.push(`${sel.fixture} (${evCheck.reason})`);
        continue;
      }

      if (remapped.odds !== sel.sportybetOdds) {
        sel.sportybetOdds = remapped.odds;
        sel.oddsDeltaPercent =
          sel.sourceOdds && sel.sourceOdds > 1
            ? Number((((remapped.odds - sel.sourceOdds) / sel.sourceOdds) * 100).toFixed(1))
            : null;
      }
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

      // Sync exact verified SportyBet odds returned during code verification
      if (codeRes.updatedOddsByKey.size > 0) {
        for (const sel of slip.selections) {
          const k = `${sel.sportybetEventId}::${sel.sportybetMarketId}::${sel.sportybetSpecifier ?? ''}::${sel.sportybetOutcomeId}`;
          const liveOdd = codeRes.updatedOddsByKey.get(k);
          if (liveOdd && liveOdd > 1) {
            sel.sportybetOdds = liveOdd;
          }
        }
        slip.combinedOdds = Number(
          slip.selections.reduce((acc, s) => acc * s.sportybetOdds, 1).toFixed(2)
        );
      }
      if (codeRes.verifiedCombinedOdds && codeRes.verifiedCombinedOdds > 1) {
        slip.combinedOdds = codeRes.verifiedCombinedOdds;
      }
    })
  );

  await saveSportyBetSlipsVersioned(builtSlips);
  await syncSportyBetSlipsSettlement(dateKey);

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

export async function refreshActiveSlipsOdds(dateKey: string): Promise<{
  ok: boolean;
  slips: SportyBetSlip[];
  updatedCount: number;
  issues: string[];
  message: string;
}> {
  const slips = await getActiveSportyBetSlipsByDate(dateKey);
  if (slips.length === 0) {
    return {
      ok: false,
      slips: [],
      updatedCount: 0,
      issues: [],
      message: `No SportyBet slips found for ${dateKey}. Generate slips first.`,
    };
  }

  const predMap = new Map((await getAnalyzedPredictionsByDate(dateKey)).map((p) => [p.id, p]));
  const onLog = (entry: {
    operation: string;
    endpoint: string;
    status: 'OK' | 'FAILED';
    httpStatus: number | null;
    bizCode: number | null;
    message: string;
  }) => {
    void insertSportyBetRequestLog({ dateKey, ...entry }).catch((error) =>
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
    const details = await Promise.all(slice.map((id) => fetchSportyBetEventDetail(id, onLog)));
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

  const nowIso = new Date().toISOString();
  let updatedCount = 0;
  const allIssues: string[] = [];

  for (const slip of slips) {
    if (slip.selections.length === 0) continue;
    const reval = revalidateSlipAtLiveOdds(slip, liveChecksByPredId);
    if (reval.issues.length > 0) {
      allIssues.push(...reval.issues);
    }

    await updateSportyBetSlipFields({
      id: slip.id,
      status: reval.allValid ? slip.status : 'PARTIAL',
      selections: reval.updatedSelections,
      combinedOdds: reval.combinedOdds,
      bookingCodeError: reval.allValid
        ? slip.bookingCodeError
        : `Live SportyBet re-check alert: ${reval.issues.join('; ')}`,
      lastVerifiedAt: nowIso,
    });
    if (reval.changed || !reval.allValid) updatedCount++;
  }

  return {
    ok: true,
    slips: await getActiveSportyBetSlipsByDate(dateKey),
    updatedCount,
    issues: allIssues,
    message:
      allIssues.length > 0
        ? `Refreshed SportyBet odds across ${slips.length} slip(s) (${updatedCount} updated); ${allIssues.length} market/value warning(s) flagged — regenerate affected slips if needed.`
        : `Refreshed SportyBet Nigeria odds across ${slips.length} slip(s) (${updatedCount} updated); all legs passed live value & market checks.`,
  };
}

export async function retrySlipBookingCodeGeneration(slipId: string): Promise<{
  ok: boolean;
  slip: SportyBetSlip | null;
  message: string;
}> {
  const slip = await getSportyBetSlipById(slipId);
  if (!slip) {
    return { ok: false, slip: null, message: 'Slip not found.' };
  }

  const onLog = (entry: {
    operation: string;
    endpoint: string;
    status: 'OK' | 'FAILED';
    httpStatus: number | null;
    bizCode: number | null;
    message: string;
  }) => {
    void insertSportyBetRequestLog({ dateKey: slip.dateKey, ...entry }).catch((error) =>
      console.warn('[sportybet] request log write failed:', error)
    );
  };

  const res = await generateAndVerifySportyBetBookingCode(slip.selections, onLog);
  const nowIso = new Date().toISOString();

  let updatedSelections = slip.selections;
  let combinedOdds = slip.combinedOdds;
  if (res.updatedOddsByKey.size > 0) {
    updatedSelections = slip.selections.map((sel) => {
      const k = `${sel.sportybetEventId}::${sel.sportybetMarketId}::${sel.sportybetSpecifier ?? ''}::${sel.sportybetOutcomeId}`;
      const liveOdd = res.updatedOddsByKey.get(k);
      return liveOdd && liveOdd > 1 ? { ...sel, sportybetOdds: liveOdd } : sel;
    });
    combinedOdds = Number(
      updatedSelections.reduce((acc, s) => acc * s.sportybetOdds, 1).toFixed(2)
    );
  }
  if (res.verifiedCombinedOdds && res.verifiedCombinedOdds > 1) {
    combinedOdds = res.verifiedCombinedOdds;
  }

  await updateSportyBetSlipFields({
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
    slip: await getSportyBetSlipById(slip.id),
    message: res.ok
      ? `Generated & verified booking code ${res.shareCode}.`
      : res.error || 'Failed to generate SportyBet booking code.',
  };
}

export async function verifyExistingOrManualBookingCode(params: {
  code: string;
  slipId?: string;
}): Promise<{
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
  const slip = params.slipId ? await getSportyBetSlipById(params.slipId) : null;
  const dateKey = slip?.dateKey ?? getLagosDateKey();

  const onLog = (entry: {
    operation: string;
    endpoint: string;
    status: 'OK' | 'FAILED';
    httpStatus: number | null;
    bizCode: number | null;
    message: string;
  }) => {
    void insertSportyBetRequestLog({ dateKey, ...entry }).catch((error) =>
      console.warn('[sportybet] request log write failed:', error)
    );
  };

  const check = await verifySportyBetBookingCode(
    params.code,
    slip?.selections,
    onLog
  );

  if (slip && check.valid) {
    const nowIso = new Date().toISOString();
    await updateSportyBetSlipFields({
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
    await updateSportyBetSlipFields({
      id: slip.id,
      bookingCodeStatus: 'FAILED',
      bookingCodeError: check.message,
      lastVerifiedAt: new Date().toISOString(),
    });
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
    slip: slip ? await getSportyBetSlipById(slip.id) : null,
  };
}

export function getMatchedCandidateCountFromVerifications(
  records: SportyBetVerificationRecord[]
): number {
  return records.filter(
    (r) => r.availabilityStatus === 'VERIFIED' || r.availabilityStatus === 'ODDS_CHANGED'
  ).length;
}
