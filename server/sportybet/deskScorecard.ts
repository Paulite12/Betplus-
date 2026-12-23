import type {
  DeskLaneScorecard,
  DeskScorecardResponse,
  TicketLane,
} from '../../src/types/prediction';
import { getSetting, setSetting } from '../db';
import {
  getSupportedLaneConfig,
  hasConfirmedResultTracking,
  type SupportedLaneConfig,
} from '../engine/supportedLane';
import { recordAuditEvent } from '../safety/controlPlane';

export const SUPPORTED_LANE_AUTO_DISABLE_SETTING_KEY = 'supported_lane_auto_disabled_v1';

export interface ScoreableTicketLeg {
  lane: TicketLane;
  pCons: number;
  odds: number;
  outcome: 'WON' | 'LOST' | 'PENDING' | 'VOID';
  sport?: string;
  market?: string;
  selection?: string;
  resultsTrackingAvailable?: boolean;
  excludeFromScorecard?: boolean;
}

export interface SupportedLaneAutoDisableState {
  autoDisabled: boolean;
  reason: string | null;
  triggeredAt: string | null;
  sampleSize: number;
  brierScore: number | null;
  roi: number | null;
  calibrationGap: number | null;
}

function isLegExcludedFromSupportedScorecard(leg: ScoreableTicketLeg): boolean {
  if (leg.lane !== 'SUPPORTED') return false;
  if (leg.excludeFromScorecard === true) return true;
  if (leg.resultsTrackingAvailable === false) return true;
  if (leg.sport && !hasConfirmedResultTracking(leg.sport, leg.market, leg.selection)) {
    return true;
  }
  return false;
}

export function computeDeskLaneScorecard(
  lane: TicketLane,
  legs: ScoreableTicketLeg[]
): DeskLaneScorecard {
  const allLaneLegs = legs.filter((l) => l.lane === lane);
  const excludedUntrackedCount =
    lane === 'SUPPORTED'
      ? allLaneLegs.filter(isLegExcludedFromSupportedScorecard).length
      : 0;
  const laneLegs =
    lane === 'SUPPORTED'
      ? allLaneLegs.filter((l) => !isLegExcludedFromSupportedScorecard(l))
      : allLaneLegs;
  const settled = laneLegs.filter((l) => l.outcome === 'WON' || l.outcome === 'LOST');
  const pendingCount = laneLegs.filter((l) => l.outcome === 'PENDING').length;
  const voidCount = laneLegs.filter((l) => l.outcome === 'VOID').length;
  const sampleSize = settled.length;

  if (sampleSize === 0) {
    return {
      lane,
      sampleSize: 0,
      wins: 0,
      losses: 0,
      pendingCount,
      voidCount,
      predictedHitRate: null,
      actualHitRate: null,
      calibrationGap: null,
      brierScore: null,
      roi: null,
      excludedUntrackedCount,
    };
  }

  let wins = 0;
  let predSum = 0;
  let brierSum = 0;
  let profitSum = 0;

  for (const leg of settled) {
    const y = leg.outcome === 'WON' ? 1 : 0;
    const p = Math.min(0.9999, Math.max(0.0001, leg.pCons));
    const odds = Number.isFinite(leg.odds) && leg.odds > 1 ? leg.odds : 1;
    wins += y;
    predSum += p;
    brierSum += (p - y) ** 2;
    profitSum += y === 1 ? odds - 1 : -1;
  }

  const losses = sampleSize - wins;
  const predictedHitRate = Number((predSum / sampleSize).toFixed(4));
  const actualHitRate = Number((wins / sampleSize).toFixed(4));
  const calibrationGap = Number((actualHitRate - predictedHitRate).toFixed(4));
  const brierScore = Number((brierSum / sampleSize).toFixed(5));
  const roi = Number((profitSum / sampleSize).toFixed(4));

  return {
    lane,
    sampleSize,
    wins,
    losses,
    pendingCount,
    voidCount,
    predictedHitRate,
    actualHitRate,
    calibrationGap,
    brierScore,
    roi,
    excludedUntrackedCount,
  };
}

export function evaluateSupportedLaneAutoDisable(
  scorecard: DeskLaneScorecard,
  config: SupportedLaneConfig = getSupportedLaneConfig()
): {
  shouldDisable: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];
  if (scorecard.sampleSize < config.minSettledForAutoDisable) {
    return { shouldDisable: false, reasons };
  }

  if (scorecard.brierScore !== null && scorecard.brierScore > config.maxBrierScore) {
    reasons.push(
      `Brier score ${scorecard.brierScore.toFixed(4)} exceeded limit ${config.maxBrierScore.toFixed(4)} (n=${scorecard.sampleSize})`
    );
  }
  if (scorecard.roi !== null && scorecard.roi < config.minRoi) {
    reasons.push(
      `ROI ${(scorecard.roi * 100).toFixed(2)}% fell below limit ${(config.minRoi * 100).toFixed(2)}% (n=${scorecard.sampleSize})`
    );
  }
  if (
    scorecard.predictedHitRate !== null &&
    scorecard.actualHitRate !== null &&
    scorecard.predictedHitRate - scorecard.actualHitRate > config.maxCalibrationGap
  ) {
    const gap = scorecard.predictedHitRate - scorecard.actualHitRate;
    reasons.push(
      `Calibration shortfall ${(gap * 100).toFixed(1)}pp (predicted ${(scorecard.predictedHitRate * 100).toFixed(1)}% vs actual ${(scorecard.actualHitRate * 100).toFixed(1)}%) exceeded ${(config.maxCalibrationGap * 100).toFixed(1)}pp limit (n=${scorecard.sampleSize})`
    );
  }

  return {
    shouldDisable: reasons.length > 0,
    reasons,
  };
}

export function buildDeskScorecard(
  legs: ScoreableTicketLeg[],
  options?: {
    env?: Record<string, string | undefined>;
    autoDisableState?: SupportedLaneAutoDisableState | null;
  }
): DeskScorecardResponse {
  const persisted = options?.autoDisableState ?? null;
  const baseCfg = getSupportedLaneConfig(options?.env, Boolean(persisted?.autoDisabled));
  const valueLane = computeDeskLaneScorecard('VALUE', legs);
  const supportedLane = computeDeskLaneScorecard('SUPPORTED', legs);
  const guard = evaluateSupportedLaneAutoDisable(supportedLane, baseCfg);
  const autoDisabled = Boolean(persisted?.autoDisabled) || guard.shouldDisable;

  return {
    generatedAt: new Date().toISOString(),
    supportedLaneEnabled: baseCfg.enabled && !guard.shouldDisable,
    supportedLaneFlagOn:
      String((options?.env ?? process.env).SUPPORTED_LANE_ENABLED ?? 'false')
        .trim()
        .toLowerCase() === 'true',
    supportedLaneAutoDisabled: autoDisabled,
    supportedLaneAutoDisableReason: persisted?.autoDisabled
      ? persisted.reason
      : guard.shouldDisable
        ? guard.reasons.join('; ')
        : null,
    thresholds: {
      minSettledForAutoDisable: baseCfg.minSettledForAutoDisable,
      maxBrierScore: baseCfg.maxBrierScore,
      minRoi: baseCfg.minRoi,
      maxCalibrationGap: baseCfg.maxCalibrationGap,
    },
    lanes: {
      VALUE: valueLane,
      SUPPORTED: supportedLane,
    },
  };
}

export async function loadSupportedLaneAutoDisableState(): Promise<SupportedLaneAutoDisableState> {
  const raw = await getSetting(SUPPORTED_LANE_AUTO_DISABLE_SETTING_KEY, '').catch(() => '');
  if (!raw) {
    return {
      autoDisabled: false,
      reason: null,
      triggeredAt: null,
      sampleSize: 0,
      brierScore: null,
      roi: null,
      calibrationGap: null,
    };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<SupportedLaneAutoDisableState>;
    return {
      autoDisabled: Boolean(parsed.autoDisabled),
      reason: parsed.reason ?? null,
      triggeredAt: parsed.triggeredAt ?? null,
      sampleSize: Number(parsed.sampleSize ?? 0),
      brierScore: typeof parsed.brierScore === 'number' ? parsed.brierScore : null,
      roi: typeof parsed.roi === 'number' ? parsed.roi : null,
      calibrationGap: typeof parsed.calibrationGap === 'number' ? parsed.calibrationGap : null,
    };
  } catch {
    return {
      autoDisabled: false,
      reason: null,
      triggeredAt: null,
      sampleSize: 0,
      brierScore: null,
      roi: null,
      calibrationGap: null,
    };
  }
}

export async function checkAndPersistSupportedLaneAutoDisable(
  legs: ScoreableTicketLeg[]
): Promise<DeskScorecardResponse> {
  const existing = await loadSupportedLaneAutoDisableState();
  const scorecard = buildDeskScorecard(legs, { autoDisableState: existing });
  const sup = scorecard.lanes.SUPPORTED;

  if (!existing.autoDisabled && scorecard.supportedLaneAutoDisabled && scorecard.supportedLaneAutoDisableReason) {
    const nextState: SupportedLaneAutoDisableState = {
      autoDisabled: true,
      reason: scorecard.supportedLaneAutoDisableReason,
      triggeredAt: new Date().toISOString(),
      sampleSize: sup.sampleSize,
      brierScore: sup.brierScore,
      roi: sup.roi,
      calibrationGap: sup.calibrationGap,
    };
    await setSetting(SUPPORTED_LANE_AUTO_DISABLE_SETTING_KEY, JSON.stringify(nextState));
    await recordAuditEvent({
      eventType: 'SUPPORTED_LANE_AUTO_DISABLED',
      actor: 'system:desk_scorecard',
      reason: nextState.reason ?? 'Supported lane breached configured performance limits.',
      details: {
        sampleSize: sup.sampleSize,
        brierScore: sup.brierScore,
        roi: sup.roi,
        calibrationGap: sup.calibrationGap,
      },
    });
  }

  return scorecard;
}

export async function resetSupportedLaneAutoDisable(actor = 'admin'): Promise<void> {
  const cleared: SupportedLaneAutoDisableState = {
    autoDisabled: false,
    reason: null,
    triggeredAt: null,
    sampleSize: 0,
    brierScore: null,
    roi: null,
    calibrationGap: null,
  };
  await setSetting(SUPPORTED_LANE_AUTO_DISABLE_SETTING_KEY, JSON.stringify(cleared));
  await recordAuditEvent({
    eventType: 'SUPPORTED_LANE_AUTO_DISABLE_RESET',
    actor,
    reason: 'Admin cleared Supported lane auto-disable flag.',
  });
}
