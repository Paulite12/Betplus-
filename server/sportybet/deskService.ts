import crypto from 'node:crypto';
import type {
  SlipCategory,
  SportyBetSlip,
  SportyBetVerificationRecord,
} from '../../src/types/prediction';
import {
  getActiveSportyBetSlipsByDate,
  getAnalyzedPredictionsByDate,
  getNextSlipVersionMap,
  getSetting,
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
import { partitionCategoriesForBuild } from './deskPolicy';
import {
  buildAllFiveSlips,
  mapPredictionToSportyBetMarket,
} from './slipBuilder';
import {
  fetchSportyBetEventDetail,
  generateAndVerifySportyBetBookingCode,
  verifyPredictionsOnSportyBet,
  verifySportyBetBookingCode,
} from './sportybetClient';

export function getSportyBetMaxSelectionsCap(): number {
  const val = Number(getSetting('sportybet_max_selections', '12'));
  return Number.isFinite(val) && val >= 3 && val <= 25 ? val : 12;
}

export function setSportyBetMaxSelectionsCap(cap: number): number {
  const clamped = Math.max(3, Math.min(25, Math.round(cap)));
  setSetting('sportybet_max_selections', String(clamped));
  return clamped;
}

export async function buildDailySportyBetDesk(params: {
  dateKey?: string;
  onlyCategory?: SlipCategory;
  forceRegenerate?: boolean;
}): Promise<{
  ok: boolean;
  dateKey: string;
  sportybetReachable: boolean;
  slips: SportyBetSlip[];
  verifiedCount: number;
  unavailableCount: number;
  preservedExisting?: boolean;
  message: string;
}> {
  const dateKey = params.dateKey ?? getLagosDateKey();
  const existingActive = getActiveSportyBetSlipsByDate(dateKey);
  const { lockedSlips, categoriesToBuild } = partitionCategoriesForBuild({
    existingActiveSlips: existingActive,
    onlyCategory: params.onlyCategory,
    forceRegenerate: params.forceRegenerate,
  });

  if (categoriesToBuild.length === 0) {
    const existingVerifications = getSportyBetVerificationsByDate(dateKey);
    const verifiedCount = existingVerifications.filter(
      (v) => v.availabilityStatus === 'VERIFIED' || v.availabilityStatus === 'ODDS_CHANGED'
    ).length;
    const unavailableCount = existingVerifications.length - verifiedCount;
    return {
      ok: true,
      dateKey,
      sportybetReachable: true,
      slips: existingActive,
      verifiedCount,
      unavailableCount,
      preservedExisting: true,
      message: `Daily SportyBet booking codes for ${dateKey} are verified and locked (${lockedSlips.length} slip(s) preserved unchanged).`,
    };
  }

  const predictions = getAnalyzedPredictionsByDate(dateKey);

  if (predictions.length === 0) {
    return {
      ok: false,
      dateKey,
      sportybetReachable: true,
      slips: existingActive,
      verifiedCount: 0,
      unavailableCount: 0,
      message: `No BetPulse predictions found for ${dateKey}. Run the daily prediction scan first.`,
    };
  }

  const onLog = (entry: Parameters<typeof insertSportyBetRequestLog>[0] extends infer T ? Omit<T, 'dateKey'> : never) => {
    insertSportyBetRequestLog({ dateKey, ...entry });
  };

  const verification = await verifyPredictionsOnSportyBet({
    predictions,
    dateKey,
    onLog,
  });

  const nowIso = new Date().toISOString();
  const verificationRecords: SportyBetVerificationRecord[] = [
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

  saveSportyBetVerifications(dateKey, verificationRecords);

  const maxSelectionsCap = getSportyBetMaxSelectionsCap();
  const nextVersions = getNextSlipVersionMap(dateKey);
  const targetCategorySet = new Set(categoriesToBuild);
  const builtSlips = buildAllFiveSlips({
    dateKey,
    matchedCandidates: verification.matchedCandidates,
    maxSelectionsCap,
    nextVersions,
    onlyCategory: params.onlyCategory,
  }).filter((s) => targetCategorySet.has(s.category));

  // Refresh live SportyBet odds on selected legs immediately prior to booking-code generation
  const selectedEventIds = Array.from(
    new Set(builtSlips.flatMap((s) => s.selections.map((sel) => sel.sportybetEventId)))
  );
  const predMap = new Map(predictions.map((p) => [p.id, p]));
  const freshDetails = new Map<string, Awaited<ReturnType<typeof fetchSportyBetEventDetail>>>();
  for (let i = 0; i < selectedEventIds.length; i += 8) {
    const slice = selectedEventIds.slice(i, i + 8);
    const fetched = await Promise.all(slice.map((id) => fetchSportyBetEventDetail(id, onLog)));
    slice.forEach((id, idx) => freshDetails.set(id, fetched[idx]));
  }

  for (const slip of builtSlips) {
    for (const sel of slip.selections) {
      const ev = freshDetails.get(sel.sportybetEventId);
      const pred = predMap.get(sel.predictionId);
      if (!ev || !pred) continue;
      const remapped = mapPredictionToSportyBetMarket(pred, ev);
      if (remapped.odds && remapped.odds > 1 && remapped.odds !== sel.sportybetOdds) {
        sel.sportybetOdds = remapped.odds;
        sel.oddsDeltaPercent =
          sel.sourceOdds && sel.sourceOdds > 1
            ? Number((((remapped.odds - sel.sourceOdds) / sel.sourceOdds) * 100).toFixed(1))
            : null;
      }
    }
    if (slip.selections.length > 0) {
      slip.combinedOdds = Number(
        slip.selections.reduce((acc, s) => acc * s.sportybetOdds, 1).toFixed(2)
      );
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

  saveSportyBetSlipsVersioned(builtSlips);
  syncSportyBetSlipsSettlement(dateKey);

  return {
    ok: true,
    dateKey,
    sportybetReachable: verification.sportybetReachable,
    slips: getActiveSportyBetSlipsByDate(dateKey),
    verifiedCount: verification.matchedCandidates.length,
    unavailableCount: verification.unavailableRecords.length,
    preservedExisting: lockedSlips.length > 0,
    message: verification.sportybetReachable
      ? `Verified ${verification.matchedCandidates.length} market(s) on SportyBet Nigeria; built ${builtSlips.length} slip(s)${lockedSlips.length > 0 ? ` and preserved ${lockedSlips.length} locked slip(s)` : ''}.`
      : 'SportyBet Nigeria could not be reached; predictions preserved and verification marked pending.',
  };
}

export async function refreshActiveSlipsOdds(dateKey: string): Promise<{
  ok: boolean;
  slips: SportyBetSlip[];
  updatedCount: number;
  message: string;
}> {
  const slips = getActiveSportyBetSlipsByDate(dateKey);
  if (slips.length === 0) {
    return {
      ok: false,
      slips: [],
      updatedCount: 0,
      message: `No SportyBet slips found for ${dateKey}. Generate slips first.`,
    };
  }

  const predMap = new Map(getAnalyzedPredictionsByDate(dateKey).map((p) => [p.id, p]));
  const onLog = (entry: {
    operation: string;
    endpoint: string;
    status: 'OK' | 'FAILED';
    httpStatus: number | null;
    bizCode: number | null;
    message: string;
  }) => {
    insertSportyBetRequestLog({ dateKey, ...entry });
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

  const nowIso = new Date().toISOString();
  let updatedCount = 0;

  for (const slip of slips) {
    if (slip.selections.length === 0) continue;
    let changed = false;
    const updatedSelections = slip.selections.map((sel) => {
      const ev = eventDetailMap.get(sel.sportybetEventId);
      const pred = predMap.get(sel.predictionId);
      if (!ev || !pred) return sel;

      const mapped = mapPredictionToSportyBetMarket(pred, ev);
      if (mapped.odds && mapped.odds > 1 && mapped.odds !== sel.sportybetOdds) {
        changed = true;
        const delta =
          sel.sourceOdds && sel.sourceOdds > 1
            ? Number((((mapped.odds - sel.sourceOdds) / sel.sourceOdds) * 100).toFixed(1))
            : null;
        return {
          ...sel,
          sportybetOdds: mapped.odds,
          oddsDeltaPercent: delta,
        };
      }
      return sel;
    });

    const newCombined = Number(
      updatedSelections.reduce((acc, s) => acc * s.sportybetOdds, 1).toFixed(2)
    );

    updateSportyBetSlipFields({
      id: slip.id,
      selections: updatedSelections,
      combinedOdds: newCombined,
      lastVerifiedAt: nowIso,
    });
    if (changed) updatedCount++;
  }

  return {
    ok: true,
    slips: getActiveSportyBetSlipsByDate(dateKey),
    updatedCount,
    message: `Refreshed SportyBet Nigeria odds across ${slips.length} slip(s) (${updatedCount} updated).`,
  };
}

export async function retrySlipBookingCodeGeneration(slipId: string): Promise<{
  ok: boolean;
  slip: SportyBetSlip | null;
  message: string;
}> {
  const slip = getSportyBetSlipById(slipId);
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
    insertSportyBetRequestLog({ dateKey: slip.dateKey, ...entry });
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

  updateSportyBetSlipFields({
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
    slip: getSportyBetSlipById(slip.id),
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
  const slip = params.slipId ? getSportyBetSlipById(params.slipId) : null;
  const dateKey = slip?.dateKey ?? getLagosDateKey();

  const onLog = (entry: {
    operation: string;
    endpoint: string;
    status: 'OK' | 'FAILED';
    httpStatus: number | null;
    bizCode: number | null;
    message: string;
  }) => {
    insertSportyBetRequestLog({ dateKey, ...entry });
  };

  const check = await verifySportyBetBookingCode(
    params.code,
    slip?.selections,
    onLog
  );

  if (slip && check.valid) {
    const nowIso = new Date().toISOString();
    updateSportyBetSlipFields({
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
    updateSportyBetSlipFields({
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
    slip: slip ? getSportyBetSlipById(slip.id) : null,
  };
}

export function getMatchedCandidateCountFromVerifications(
  records: SportyBetVerificationRecord[]
): number {
  return records.filter(
    (r) => r.availabilityStatus === 'VERIFIED' || r.availabilityStatus === 'ODDS_CHANGED'
  ).length;
}
