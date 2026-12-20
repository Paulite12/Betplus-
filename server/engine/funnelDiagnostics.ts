import type { AnalyzedPrediction, BlockedSportMarketReadiness } from '../../src/types/prediction';
import { getSettledPredictionsForCalibration } from '../db';
import { isPostgresConfigured, postgresDb as db } from '../postgresDb';
import { getLagosDateKey } from '../logic/marketMath';
import {
  buildBlockedSportMarketReadiness,
  loadCachedSourceCalibrationTable,
  type SourceCalibrationSegmentStats,
} from './sourceCalibration';

export interface FunnelMetricsReport {
  dateKey: string;
  generatedAt: string;
  databaseConfigured: boolean;
  stages: {
    collectedRaw: number;
    normalizedValid: number;
    identifiedSport: number;
    analyzedTotal: number;
    qualifiedTierA: number;
    qualifiedTierB: number;
    excludedTierCOrSourceOnly: number;
    rejected: number;
    sportybetChecked: number;
    sportybetVerified: number;
    placedIntoActiveTickets: number;
    bookingCodesGenerated: number;
    bookingCodesVerified: number;
    settledPredictions: {
      won: number;
      lost: number;
      voided: number;
      pending: number;
      postponedOrAbandoned: number;
      conflictOrUnconfirmed: number;
    };
  };
  dropReasons: Array<{ reasonCode: string; count: number; disposition: string }>;
  sportBreakdown: Array<{
    sport: string;
    collected: number;
    analyzed: number;
    tierA: number;
    tierB: number;
    sourceOnly: number;
    rejected: number;
  }>;
  blockedReadiness: BlockedSportMarketReadiness[];
}

export async function getFunnelDiagnosticsReport(
  dateKeyInput?: string
): Promise<FunnelMetricsReport> {
  const dateKey = dateKeyInput?.trim() || getLagosDateKey();
  const generatedAt = new Date().toISOString();

  if (!isPostgresConfigured()) {
    return {
      dateKey,
      generatedAt,
      databaseConfigured: false,
      stages: {
        collectedRaw: 0,
        normalizedValid: 0,
        identifiedSport: 0,
        analyzedTotal: 0,
        qualifiedTierA: 0,
        qualifiedTierB: 0,
        excludedTierCOrSourceOnly: 0,
        rejected: 0,
        sportybetChecked: 0,
        sportybetVerified: 0,
        placedIntoActiveTickets: 0,
        bookingCodesGenerated: 0,
        bookingCodesVerified: 0,
        settledPredictions: {
          won: 0,
          lost: 0,
          voided: 0,
          pending: 0,
          postponedOrAbandoned: 0,
          conflictOrUnconfirmed: 0,
        },
      },
      dropReasons: [],
      sportBreakdown: [],
      blockedReadiness: [],
    };
  }

  const [
    rawRows,
    normRows,
    analyzedRows,
    candEvalRows,
    verifRows,
    ticketRows,
    ticketLegRows,
  ] = await Promise.all([
    db
      .prepare(`SELECT sport, is_duplicate FROM raw_predictions WHERE date_key = ?`)
      .all(dateKey)
      .catch(() => []) as Promise<Array<Record<string, unknown>>>,
    db
      .prepare(`SELECT sport_status, normalization_status FROM normalized_predictions WHERE date_key = ?`)
      .all(dateKey)
      .catch(() => []) as Promise<Array<Record<string, unknown>>>,
    db
      .prepare(
        `SELECT id, sport, competition, market, our_selection, decision, status, tier, evidence_level FROM analyzed_predictions WHERE date_key = ? AND is_latest_revision = 1`
      )
      .all(dateKey)
      .catch(() => []) as Promise<Array<Record<string, unknown>>>,
    db
      .prepare(`SELECT disposition, reason_codes_json FROM candidate_evaluations WHERE date_key = ?`)
      .all(dateKey)
      .catch(() => []) as Promise<Array<Record<string, unknown>>>,
    db
      .prepare(`SELECT availability_status FROM sportybet_verifications WHERE date_key = ?`)
      .all(dateKey)
      .catch(() => []) as Promise<Array<Record<string, unknown>>>,
    db
      .prepare(
        `SELECT id, booking_code, booking_code_status FROM betpulse_tickets WHERE date_key = ? AND is_active = 1`
      )
      .all(dateKey)
      .catch(() => []) as Promise<Array<Record<string, unknown>>>,
    db
      .prepare(
        `SELECT DISTINCT l.prediction_id
         FROM betpulse_ticket_legs l
         INNER JOIN betpulse_tickets t ON t.id = l.ticket_id
         WHERE t.date_key = ? AND t.is_active = 1`
      )
      .all(dateKey)
      .catch(() => []) as Promise<Array<Record<string, unknown>>>,
  ]);

  const collectedRaw = rawRows.length;
  const normalizedValid =
    normRows.length > 0
      ? normRows.filter((n) => String(n.normalization_status) !== 'INVALID').length
      : rawRows.filter((r) => Number(r.is_duplicate ?? 0) === 0).length;
  const identifiedSport =
    normRows.length > 0
      ? normRows.filter((n) => {
          const st = String(n.sport_status || '');
          return st === 'CLASSIFIED' || st === 'IDENTIFIED';
        }).length
      : analyzedRows.filter((a) => String(a.sport) !== 'Unknown').length;

  let qualifiedTierA = 0;
  let qualifiedTierB = 0;
  let excludedTierCOrSourceOnly = 0;
  let rejected = 0;
  const settled = {
    won: 0,
    lost: 0,
    voided: 0,
    pending: 0,
    postponedOrAbandoned: 0,
    conflictOrUnconfirmed: 0,
  };

  const sportMap = new Map<
    string,
    { sport: string; collected: number; analyzed: number; tierA: number; tierB: number; sourceOnly: number; rejected: number }
  >();
  for (const r of rawRows) {
    const sp = String(r.sport || 'Unknown');
    const row = sportMap.get(sp) ?? {
      sport: sp,
      collected: 0,
      analyzed: 0,
      tierA: 0,
      tierB: 0,
      sourceOnly: 0,
      rejected: 0,
    };
    row.collected++;
    sportMap.set(sp, row);
  }

  for (const a of analyzedRows) {
    const sp = String(a.sport || 'Unknown');
    const spRow = sportMap.get(sp) ?? {
      sport: sp,
      collected: 0,
      analyzed: 0,
      tierA: 0,
      tierB: 0,
      sourceOnly: 0,
      rejected: 0,
    };
    spRow.analyzed++;

    const decision = String(a.decision);
    const rawTier = a.tier ? String(a.tier).toUpperCase() : decision === 'PUBLISHED' ? 'TIER_A' : decision === 'RISKY' ? 'TIER_B' : 'TIER_C';
    const isTierA = rawTier === 'TIER_A' || rawTier === 'A';
    const isTierB = rawTier === 'TIER_B' || rawTier === 'B';
    if (decision === 'REJECTED') {
      rejected++;
      spRow.rejected++;
    } else if (decision === 'SOURCE_ONLY' || rawTier === 'TIER_C' || rawTier === 'C') {
      excludedTierCOrSourceOnly++;
      spRow.sourceOnly++;
    } else if (isTierA) {
      qualifiedTierA++;
      spRow.tierA++;
    } else if (isTierB) {
      qualifiedTierB++;
      spRow.tierB++;
    } else {
      excludedTierCOrSourceOnly++;
      spRow.sourceOnly++;
    }
    sportMap.set(sp, spRow);

    const st = String(a.status || 'PENDING').toUpperCase();
    if (st === 'WON' || st === 'HALF_WON') settled.won++;
    else if (st === 'LOST' || st === 'HALF_LOST') settled.lost++;
    else if (st === 'VOID' || st === 'CANCELLED') settled.voided++;
    else if (st === 'POSTPONED' || st === 'RESCHEDULED' || st === 'ABANDONED') settled.postponedOrAbandoned++;
    else if (st === 'RESULT UNCONFIRMED' || st === 'UNVERIFIED' || st === 'CONFLICT') settled.conflictOrUnconfirmed++;
    else settled.pending++;
  }

  const dropMap = new Map<string, { reasonCode: string; count: number; disposition: string }>();
  for (const c of candEvalRows) {
    const disp = String(c.disposition);
    let codes: string[] = [];
    try {
      codes = JSON.parse(String(c.reason_codes_json || '[]')) as string[];
    } catch {
      codes = [];
    }
    for (const code of codes) {
      if (code === 'ELIGIBLE' && disp === 'RETAINED') continue;
      const key = `${disp}::${code}`;
      const existing = dropMap.get(key) ?? { reasonCode: code, count: 0, disposition: disp };
      existing.count++;
      dropMap.set(key, existing);
    }
  }

  const sportybetVerified = verifRows.filter(
    (v) => v.availability_status === 'VERIFIED' || v.availability_status === 'ODDS_CHANGED'
  ).length;

  const bookingCodesGenerated = ticketRows.filter(
    (t) =>
      t.booking_code &&
      String(t.booking_code).trim().length > 0 &&
      (t.booking_code_status === 'GENERATED' || t.booking_code_status === 'VERIFIED')
  ).length;
  const bookingCodesVerified = ticketRows.filter(
    (t) => t.booking_code_status === 'VERIFIED'
  ).length;

  const calibrationTable = await loadCachedSourceCalibrationTable(
    getSettledPredictionsForCalibration
  ).catch(() => new Map<string, SourceCalibrationSegmentStats>());

  const blockedReadiness = buildBlockedSportMarketReadiness({
    predictions: analyzedRows.map((a) => ({
      sport: String(a.sport || 'Unknown'),
      competition: String(a.competition || ''),
      market: String(a.market || 'Unknown'),
      ourSelection: String(a.our_selection || ''),
      decision: String(a.decision || 'SOURCE_ONLY') as AnalyzedPrediction['decision'],
      tier: a.tier ? (String(a.tier) as AnalyzedPrediction['tier']) : 'TIER_C',
    })),
    calibrationTable,
  });

  return {
    dateKey,
    generatedAt,
    databaseConfigured: true,
    stages: {
      collectedRaw,
      normalizedValid,
      identifiedSport,
      analyzedTotal: analyzedRows.length,
      qualifiedTierA,
      qualifiedTierB,
      excludedTierCOrSourceOnly,
      rejected,
      sportybetChecked: verifRows.length,
      sportybetVerified,
      placedIntoActiveTickets: ticketLegRows.length,
      bookingCodesGenerated,
      bookingCodesVerified,
      settledPredictions: settled,
    },
    dropReasons: Array.from(dropMap.values()).sort((a, b) => b.count - a.count),
    sportBreakdown: Array.from(sportMap.values()).sort((a, b) => b.collected - a.collected),
    blockedReadiness,
  };
}
