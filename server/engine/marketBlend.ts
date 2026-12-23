import fs from 'node:fs';
import path from 'node:path';
import { canonicalizeMarketFamily } from './marketRegistry';
import { computeMarketMargin, deVigSingleOutcome } from './sourceCalibration';
import type { DeVigMethod } from '../../src/types/prediction';

export type ProbabilitySourceKind = 'MODEL_BLEND' | 'MARKET_BASED' | 'MODEL_ONLY';

export interface MarketBlendPair {
  dateIso: string;
  pModel: number;
  pMarket: number;
  outcome: 0 | 1;
}

export interface MarketBlendFitRow {
  sport: string;
  competitionGroup: string;
  marketFamily: string;
  selectionSide: string;
  lineBucket: string;
  datasetSource: string;
  deViggedBaselineAvailable: boolean;
  sampleSize: number;
  burnInSize: number;
  /** Out-of-sample walk-forward evaluation size (strictly after burn-in). */
  oosSampleSize: number;
  modelOnlyBrier: number | null;
  marketOnlyBrier: number | null;
  walkForwardBlendBrier: number | null;
  /** Positive means model beats market; negative means market beats model. */
  skillModelVsMarket: number | null;
  /** Positive means walk-forward blend beats market; <= 0 means use market alone. */
  skillBlendVsMarket: number | null;
  /** Final 1-parameter weight fit strictly on all historical pairs (w in [0, 1]). */
  fittedWeight: number;
  /** Active weight actually deployed (0 when blend fails to match/beat market). */
  activeWeight: number;
  useBlend: boolean;
  /** Residual standard error of deployed probability vs actual outcomes (used as uncertainty input). */
  residualStdError: number | null;
  /** Mean signed weight across expanding walk-forward steps (stability diagnostic). */
  avgWalkForwardWeight: number | null;
  note: string;
}

export interface MarketBlendBundle {
  generatedAt: string;
  methodology: string;
  datasetsUsed: string[];
  rows: MarketBlendFitRow[];
}

export interface MarketBasedEstimate {
  probability: number;
  uncertainty: number;
  pCons: number;
  evRaw: number;
  evCons: number;
  expectedReturnPer100: number;
  marketMargin: number | null;
  pushProbability: number | null;
  deVigMethod: DeVigMethod;
  expectedLossRate: number;
  exactBookDeVig: boolean;
  overround: number | null;
  probabilitySource: 'MARKET_BASED';
  label: 'market-based';
}

export interface BlendedProbabilityResult {
  probabilitySource: ProbabilitySourceKind;
  label: 'model-blend' | 'market-based' | 'model-only';
  pRaw: number;
  pCons: number;
  uncertainty: number;
  pModel: number | null;
  pMarket: number | null;
  blendWeight: number;
  usesMarketBlend: boolean;
  expectedLossRate: number;
  blendRow: MarketBlendFitRow | null;
  note: string;
}

const DEFAULT_BLEND_PATH = path.resolve(process.cwd(), 'server/data/marketBlendParams.json');
let cachedBlendBundle: MarketBlendBundle | null = null;
let runtimeBlendOverrides: MarketBlendFitRow[] | null = null;

function clampProb(p: number): number {
  if (!Number.isFinite(p)) return 0.5;
  return Math.min(0.99, Math.max(0.01, p));
}

function round5(n: number): number {
  return Number(n.toFixed(5));
}

function round4(n: number): number {
  return Number(n.toFixed(4));
}

/**
 * Exact 1-parameter closed-form Brier-optimal linear blend weight w in [0, 1]:
 *   pBlend = w * pModel + (1 - w) * pMarket
 * Minimizes sum((pMarket + w * (pModel - pMarket) - y)^2).
 */
export function fitOptimalBlendWeight(pairs: ReadonlyArray<Pick<MarketBlendPair, 'pModel' | 'pMarket' | 'outcome'>>): number {
  let num = 0;
  let den = 0;
  for (const pair of pairs) {
    const pm = clampProb(pair.pModel);
    const pk = clampProb(pair.pMarket);
    const diff = pm - pk;
    num += diff * (pair.outcome - pk);
    den += diff * diff;
  }
  if (den <= 1e-9) return 0;
  const rawW = num / den;
  if (!Number.isFinite(rawW)) return 0;
  return Number(Math.min(1, Math.max(0, rawW)).toFixed(4));
}

/**
 * Strictly chronological walk-forward fit and evaluation of the 1-parameter blend.
 * At each step t >= burnInSize, weight w_t is fit ONLY on pairs[0..t-1] (zero leakage).
 * Deploys the blend ONLY when out-of-sample walk-forward Brier <= market-only Brier
 * AND the final fitted weight is strictly positive (>= 0.01).
 */
export function evaluateWalkForwardBlend(params: {
  sport: string;
  competitionGroup: string;
  marketFamily: string;
  selectionSide?: string;
  lineBucket?: string;
  datasetSource: string;
  pairs: MarketBlendPair[];
  burnInSize?: number;
}): MarketBlendFitRow {
  const selectionSide = params.selectionSide ?? 'ALL';
  const lineBucket = params.lineBucket ?? 'ALL';
  const sorted = [...params.pairs].sort((a, b) => a.dateIso.localeCompare(b.dateIso));
  const n = sorted.length;
  const burnIn = Math.min(params.burnInSize ?? 150, Math.max(50, Math.floor(n * 0.25)));

  if (n < Math.max(60, burnIn + 20)) {
    return {
      sport: params.sport,
      competitionGroup: params.competitionGroup,
      marketFamily: params.marketFamily,
      selectionSide,
      lineBucket,
      datasetSource: params.datasetSource,
      deViggedBaselineAvailable: n > 0,
      sampleSize: n,
      burnInSize: burnIn,
      oosSampleSize: 0,
      modelOnlyBrier: null,
      marketOnlyBrier: null,
      walkForwardBlendBrier: null,
      skillModelVsMarket: null,
      skillBlendVsMarket: null,
      fittedWeight: 0,
      activeWeight: 0,
      useBlend: false,
      residualStdError: null,
      avgWalkForwardWeight: null,
      note: `Insufficient paired closing-odds sample (${n}) for walk-forward blend; using market probability alone.`,
    };
  }

  let modelBrierSum = 0;
  let marketBrierSum = 0;
  let blendBrierSum = 0;
  let weightSum = 0;
  let oosCount = 0;

  // Incremental closed-form sums for O(n) exact walk-forward updates
  let priorNum = 0;
  let priorDen = 0;
  for (let i = 0; i < burnIn; i++) {
    const pm = clampProb(sorted[i].pModel);
    const pk = clampProb(sorted[i].pMarket);
    const diff = pm - pk;
    priorNum += diff * (sorted[i].outcome - pk);
    priorDen += diff * diff;
  }

  for (let i = burnIn; i < n; i++) {
    const pm = clampProb(sorted[i].pModel);
    const pk = clampProb(sorted[i].pMarket);
    const y = sorted[i].outcome;
    const wRaw = priorDen > 1e-9 ? priorNum / priorDen : 0;
    const w = Number.isFinite(wRaw) ? Math.min(1, Math.max(0, wRaw)) : 0;
    const pBlend = clampProb(w * pm + (1 - w) * pk);

    modelBrierSum += (pm - y) ** 2;
    marketBrierSum += (pk - y) ** 2;
    blendBrierSum += (pBlend - y) ** 2;
    weightSum += w;
    oosCount += 1;

    // Update strictly AFTER scoring current match
    const diff = pm - pk;
    priorNum += diff * (y - pk);
    priorDen += diff * diff;
  }

  const modelOnlyBrier = round5(modelBrierSum / oosCount);
  const marketOnlyBrier = round5(marketBrierSum / oosCount);
  const walkForwardBlendBrier = round5(blendBrierSum / oosCount);
  const skillModelVsMarket =
    marketOnlyBrier > 0 ? round5((marketOnlyBrier - modelOnlyBrier) / marketOnlyBrier) : 0;
  const skillBlendVsMarket =
    marketOnlyBrier > 0 ? round5((marketOnlyBrier - walkForwardBlendBrier) / marketOnlyBrier) : 0;
  const fittedWeight = fitOptimalBlendWeight(sorted);
  const avgWalkForwardWeight = round4(weightSum / oosCount);

  // Deploy blend ONLY where walk-forward blend matches or beats the market (skill >= 0) and w >= 0.01
  const useBlend = walkForwardBlendBrier <= marketOnlyBrier && fittedWeight >= 0.01;
  const activeWeight = useBlend ? fittedWeight : 0;
  const activeBrier = useBlend ? walkForwardBlendBrier : marketOnlyBrier;
  const residualStdError = round4(Math.sqrt(Math.max(0, activeBrier)));

  const note = useBlend
    ? `Walk-forward 1-param blend (w=${activeWeight.toFixed(2)}) matched/beat closing market (Brier ${walkForwardBlendBrier.toFixed(5)} vs ${marketOnlyBrier.toFixed(5)}, skill ${(skillBlendVsMarket * 100 >= 0 ? '+' : '')}${(skillBlendVsMarket * 100).toFixed(3)}%).`
    : `Blend did not beat closing market (blend ${walkForwardBlendBrier.toFixed(5)} vs market ${marketOnlyBrier.toFixed(5)}, skill ${(skillBlendVsMarket * 100).toFixed(3)}%, model-only w=${fittedWeight.toFixed(2)}); using market probability alone (w=0).`;

  return {
    sport: params.sport,
    competitionGroup: params.competitionGroup,
    marketFamily: params.marketFamily,
    selectionSide,
    lineBucket,
    datasetSource: params.datasetSource,
    deViggedBaselineAvailable: true,
    sampleSize: n,
    burnInSize: burnIn,
    oosSampleSize: oosCount,
    modelOnlyBrier,
    marketOnlyBrier,
    walkForwardBlendBrier,
    skillModelVsMarket,
    skillBlendVsMarket,
    fittedWeight,
    activeWeight,
    useBlend,
    residualStdError,
    avgWalkForwardWeight,
    note,
  };
}

export function loadMarketBlendBundle(forceReload = false): MarketBlendBundle {
  if (cachedBlendBundle && !forceReload) return cachedBlendBundle;
  try {
    if (fs.existsSync(DEFAULT_BLEND_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(DEFAULT_BLEND_PATH, 'utf-8')) as MarketBlendBundle;
      if (parsed && Array.isArray(parsed.rows)) {
        cachedBlendBundle = parsed;
        return cachedBlendBundle;
      }
    }
  } catch {
    // Fail-closed: empty bundle means w=0 (market-based only)
  }
  cachedBlendBundle = {
    generatedAt: '',
    methodology: 'Missing market blend bundle — failing closed to market probability alone (w=0).',
    datasetsUsed: [],
    rows: [],
  };
  return cachedBlendBundle;
}

export function setRuntimeMarketBlendRows(rows: MarketBlendFitRow[] | null): void {
  runtimeBlendOverrides = rows;
}

export function getAllMarketBlendRows(): MarketBlendFitRow[] {
  return runtimeBlendOverrides ?? loadMarketBlendBundle().rows;
}

export function lookupMarketBlendRow(params: {
  sport: string;
  market?: string;
  marketFamily?: string;
  selectionSide?: string;
  lineBucket?: string;
}): MarketBlendFitRow | null {
  const sLow = params.sport.trim().toLowerCase();
  const family =
    params.marketFamily ??
    (params.market ? canonicalizeMarketFamily(params.sport, params.market, '') : '');
  const fLow = family.trim().toLowerCase();
  const sideUp = (params.selectionSide ?? 'ALL').trim().toUpperCase();
  const lineUp = (params.lineBucket ?? 'ALL').trim().toUpperCase();

  const rows = getAllMarketBlendRows().filter(
    (r) => r.sport.toLowerCase() === sLow && r.marketFamily.toLowerCase() === fLow
  );
  if (rows.length === 0) return null;

  return (
    rows.find(
      (r) =>
        r.selectionSide.toUpperCase() === sideUp &&
        r.lineBucket.toUpperCase() === lineUp
    ) ??
    rows.find((r) => r.selectionSide.toUpperCase() === 'ALL' && r.lineBucket.toUpperCase() === 'ALL') ??
    rows[0] ??
    null
  );
}

/**
 * Computes a de-vigged SportyBet market-based probability and explicit uncertainty
 * for ANY event with a matched SportyBet price (including missing-stats picks).
 */
export function computeMarketBasedEstimate(params: {
  liveOdds: number;
  marketOutcomeOdds?: number[] | null;
  totalProbability?: number;
  overrideProbability?: number | null;
  overrideMargin?: number | null;
  overrideMethod?: DeVigMethod | null;
  pushProbability?: number | null;
}): MarketBasedEstimate {
  const odds = Number.isFinite(params.liveOdds) && params.liveOdds > 1.0 ? params.liveOdds : 1.01;
  const totalProb =
    params.totalProbability && Number.isFinite(params.totalProbability) && params.totalProbability > 0
      ? params.totalProbability
      : 1;
  const validOutcomes = (params.marketOutcomeOdds ?? []).filter(
    (o) => Number.isFinite(o) && o > 1.0
  );
  const exactBookDeVig =
    typeof params.overrideProbability === 'number' || validOutcomes.length >= 2;
  const overround = validOutcomes.length >= 2
    ? round4(validOutcomes.reduce((sum, o) => sum + 1 / o, 0) / totalProb)
    : null;
  const marketMargin =
    typeof params.overrideMargin === 'number' && Number.isFinite(params.overrideMargin)
      ? round4(params.overrideMargin)
      : computeMarketMargin(validOutcomes, totalProb);
  const pMarket =
    typeof params.overrideProbability === 'number' && Number.isFinite(params.overrideProbability)
      ? round4(clampProb(params.overrideProbability))
      : round4(
          deVigSingleOutcome(odds, validOutcomes.length >= 2 ? validOutcomes : null, {
            totalProbability: totalProb,
          })
        );
  const deVigMethod: DeVigMethod =
    params.overrideMethod ??
    (validOutcomes.length >= 2
      ? totalProb === 2
        ? 'TOTAL_2_NORM'
        : 'STANDARD_BOOK'
      : 'FALLBACK_OVERROUND');

  // Explicit uncertainty band:
  // - Exact full-book multiplicative de-vig / 1X2-derived: tighter band (0.025 base + margin spread)
  // - Fallback conservative overround (no sibling odds available): wider band (0.055)
  const effectiveVig = Math.max(0, marketMargin ?? (overround !== null ? overround - 1 : 0.064));
  const vigSpread = exactBookDeVig ? effectiveVig * 0.25 : 0.03;
  const rawUnc = exactBookDeVig ? 0.025 + vigSpread : 0.055;
  const uncertainty = round4(Math.min(0.08, Math.max(0.02, rawUnc)));
  const pCons = round4(Math.max(0.01, Math.min(0.98, pMarket - uncertainty)));
  const pushProb =
    typeof params.pushProbability === 'number' && Number.isFinite(params.pushProbability)
      ? round4(Math.min(0.6, Math.max(0, params.pushProbability)))
      : null;
  const expectedReturnPer100 =
    pushProb !== null
      ? Number((100 * (pMarket * (1 - pushProb) * odds + pushProb)).toFixed(2))
      : Number((100 * pMarket * odds).toFixed(2));
  const evRaw = round4(expectedReturnPer100 / 100 - 1);
  const evCons =
    pushProb !== null
      ? round4(pCons * (1 - pushProb) * odds + pushProb - 1)
      : round4(pCons * odds - 1);
  const expectedLossRate = round4(Math.max(0, Math.min(1, 1 - pCons - (pushProb ?? 0))));

  return {
    probability: pMarket,
    uncertainty,
    pCons,
    evRaw,
    evCons,
    expectedReturnPer100,
    marketMargin,
    pushProbability: pushProb,
    deVigMethod,
    expectedLossRate,
    exactBookDeVig,
    overround,
    probabilitySource: 'MARKET_BASED',
    label: 'market-based',
  };
}

/**
 * Resolves the active market-aware probability for a selection:
 * - If a fitted blend row exists with useBlend=true (w > 0, matched/beat market) AND both pModel & pMarket exist:
 *     returns pBlend = w * pModel + (1 - w) * pMarket ('MODEL_BLEND').
 * - Else if pMarket exists (SportyBet matched):
 *     returns pMarket alone ('MARKET_BASED', w = 0).
 * - Else if pModel exists:
 *     returns pModel alone ('MODEL_ONLY') flagged honestly as lacking live market anchor.
 */
export function resolveBlendedProbability(params: {
  sport: string;
  market?: string;
  marketFamily?: string;
  selectionSide?: string;
  lineBucket?: string;
  pModel: number | null;
  modelUncertainty?: number | null;
  pMarket: number | null;
  marketUncertainty?: number | null;
}): BlendedProbabilityResult {
  const blendRow = lookupMarketBlendRow({
    sport: params.sport,
    market: params.market,
    marketFamily: params.marketFamily,
    selectionSide: params.selectionSide,
    lineBucket: params.lineBucket,
  });

  const hasModel = typeof params.pModel === 'number' && Number.isFinite(params.pModel);
  const hasMarket = typeof params.pMarket === 'number' && Number.isFinite(params.pMarket);

  if (blendRow && blendRow.useBlend && blendRow.activeWeight > 0 && hasModel && hasMarket) {
    const w = blendRow.activeWeight;
    const pM = clampProb(params.pModel!);
    const pK = clampProb(params.pMarket!);
    const pRaw = round4(w * pM + (1 - w) * pK);
    const baseUnc =
      typeof params.marketUncertainty === 'number' && Number.isFinite(params.marketUncertainty)
        ? params.marketUncertainty
        : 0.03;
    const modelUnc =
      typeof params.modelUncertainty === 'number' && Number.isFinite(params.modelUncertainty)
        ? params.modelUncertainty
        : 0.04;
    // Propagated uncertainty weighted toward the dominant source + tiny disagreement term
    const disagreement = Math.abs(pM - pK) * w * 0.25;
    const uncertainty = round4(Math.min(0.10, Math.max(0.02, w * modelUnc + (1 - w) * baseUnc + disagreement)));
    const pCons = round4(Math.max(0.01, Math.min(0.98, pRaw - uncertainty)));
    return {
      probabilitySource: 'MODEL_BLEND',
      label: 'model-blend',
      pRaw,
      pCons,
      uncertainty,
      pModel: round4(pM),
      pMarket: round4(pK),
      blendWeight: w,
      usesMarketBlend: true,
      expectedLossRate: round4(Math.max(0, Math.min(1, 1 - pCons))),
      blendRow,
      note: `Walk-forward blend (w=${w.toFixed(2)} model + ${(1 - w).toFixed(2)} market): skill vs market ${((blendRow.skillBlendVsMarket ?? 0) * 100 >= 0 ? '+' : '')}${((blendRow.skillBlendVsMarket ?? 0) * 100).toFixed(2)}%.`,
    };
  }

  if (hasMarket) {
    const pK = clampProb(params.pMarket!);
    const uncertainty = round4(
      typeof params.marketUncertainty === 'number' && Number.isFinite(params.marketUncertainty)
        ? params.marketUncertainty
        : 0.035
    );
    const pCons = round4(Math.max(0.01, Math.min(0.98, pK - uncertainty)));
    return {
      probabilitySource: 'MARKET_BASED',
      label: 'market-based',
      pRaw: round4(pK),
      pCons,
      uncertainty,
      pModel: hasModel ? round4(clampProb(params.pModel!)) : null,
      pMarket: round4(pK),
      blendWeight: 0,
      usesMarketBlend: false,
      expectedLossRate: round4(Math.max(0, Math.min(1, 1 - pCons))),
      blendRow,
      note: blendRow
        ? `market-based (w=0): ${blendRow.note}`
        : 'market-based (w=0): no validated closing-odds blend beats the market for this sport/family.',
    };
  }

  const pM = hasModel ? clampProb(params.pModel!) : 0.5;
  const uncertainty = round4(
    typeof params.modelUncertainty === 'number' && Number.isFinite(params.modelUncertainty)
      ? params.modelUncertainty
      : 0.05
  );
  const pCons = round4(Math.max(0.01, Math.min(0.98, pM - uncertainty)));
  return {
    probabilitySource: 'MODEL_ONLY',
    label: 'model-only',
    pRaw: round4(pM),
    pCons,
    uncertainty,
    pModel: hasModel ? round4(pM) : null,
    pMarket: null,
    blendWeight: 1,
    usesMarketBlend: false,
    expectedLossRate: round4(Math.max(0, Math.min(1, 1 - pCons))),
    blendRow,
    note: 'No live SportyBet market price matched; showing unanchored model estimate.',
  };
}
