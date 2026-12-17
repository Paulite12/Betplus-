export interface ProbabilityValidationResult {
  valid: boolean;
  value: number | null;
  reason?: string;
}

export interface DistributionValidationResult {
  valid: boolean;
  sum: number;
  reason?: string;
}

export interface ProbabilityTriplet {
  modelProbability: number | null;
  sourcePublishedProbability: number | null;
  bookmakerImpliedProbability: number | null;
}

const DEFAULT_SUM_TOLERANCE = 1e-4;

export function validateProbability(
  value: unknown,
  opts: { min?: number; max?: number; allowBoundary?: boolean } = {}
): ProbabilityValidationResult {
  const min = opts.min ?? 0;
  const max = opts.max ?? 1;
  const allowBoundary = opts.allowBoundary ?? true;

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return {
      valid: false,
      value: null,
      reason: `Probability must be a finite number (received ${String(value)}).`,
    };
  }
  if (allowBoundary ? value < min || value > max : value <= min || value >= max) {
    return {
      valid: false,
      value: null,
      reason: `Probability ${value} falls outside allowed range ${allowBoundary ? '[' : '('}${min}, ${max}${allowBoundary ? ']' : ')'}.`,
    };
  }
  return { valid: true, value };
}

export function validateOutcomeDistribution(
  probs: Record<string, number>,
  tolerance: number = DEFAULT_SUM_TOLERANCE
): DistributionValidationResult {
  const entries = Object.entries(probs);
  if (entries.length === 0) {
    return { valid: false, sum: 0, reason: 'Distribution contains no outcomes.' };
  }
  let sum = 0;
  for (const [label, val] of entries) {
    const check = validateProbability(val, { min: 0, max: 1, allowBoundary: true });
    if (!check.valid) {
      return { valid: false, sum: NaN, reason: `Outcome "${label}": ${check.reason}` };
    }
    sum += val;
  }
  if (!Number.isFinite(sum) || Math.abs(sum - 1) > tolerance) {
    return {
      valid: false,
      sum,
      reason: `Mutually exclusive outcome probabilities must sum to 1.0 ± ${tolerance} (actual sum: ${sum.toFixed(6)}).`,
    };
  }
  return { valid: true, sum: Number(sum.toFixed(6)) };
}

/**
 * Projects non-negative weights onto the unit simplex while optionally enforcing
 * per-outcome [minProb, maxProb] bounds WITHOUT breaking sum-to-1 invariant.
 */
export function normalizeOutcomeDistribution<T extends Record<string, number>>(
  weights: T,
  opts: { minProb?: number; maxProb?: number; decimals?: number } = {}
): T | null {
  const keys = Object.keys(weights) as Array<keyof T>;
  const n = keys.length;
  if (n === 0) return null;

  const minProb = opts.minProb ?? 0;
  const maxProb = opts.maxProb ?? 1;
  const decimals = opts.decimals ?? 4;

  if (minProb * n > 1 + 1e-9 || maxProb * n < 1 - 1e-9 || minProb > maxProb) {
    return null;
  }

  const raw: number[] = [];
  let rawSum = 0;
  for (const k of keys) {
    const v = weights[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      return null;
    }
    raw.push(v);
    rawSum += v;
  }
  if (rawSum <= 0) return null;

  // Initial normalization
  let p = raw.map((v) => v / rawSum);

  // Iterative water-filling / capped simplex projection so every element satisfies
  // minProb <= p[i] <= maxProb AND sum(p) == 1.
  for (let iter = 0; iter < 16; iter++) {
    const clampedLow = new Set<number>();
    const clampedHigh = new Set<number>();
    let fixedMass = 0;
    let freeMass = 0;

    for (let i = 0; i < n; i++) {
      if (p[i] <= minProb + 1e-12) {
        p[i] = minProb;
        clampedLow.add(i);
        fixedMass += minProb;
      } else if (p[i] >= maxProb - 1e-12) {
        p[i] = maxProb;
        clampedHigh.add(i);
        fixedMass += maxProb;
      } else {
        freeMass += p[i];
      }
    }

    const remainingMass = 1 - fixedMass;
    if (Math.abs(fixedMass + freeMass - 1) <= 1e-10) break;
    if (freeMass <= 0) {
      // Spread residual across non-saturated entries evenly
      const flexIndices = keys
        .map((_, idx) => idx)
        .filter((idx) => (remainingMass >= 0 ? !clampedHigh.has(idx) : !clampedLow.has(idx)));
      if (flexIndices.length === 0) break;
      const delta = (remainingMass - freeMass) / flexIndices.length;
      for (const idx of flexIndices) {
        p[idx] = Math.min(maxProb, Math.max(minProb, p[idx] + delta));
      }
    } else {
      const scale = remainingMass / freeMass;
      for (let i = 0; i < n; i++) {
        if (!clampedLow.has(i) && !clampedHigh.has(i)) {
          p[i] *= scale;
        }
      }
    }
  }

  // Round to requested decimals and absorb rounding drift on the largest un-capped element
  const factor = 10 ** decimals;
  const rounded = p.map((x) => Math.round(x * factor) / factor);
  let roundedSum = rounded.reduce((a, b) => a + b, 0);
  const residual = Math.round((1 - roundedSum) * factor) / factor;

  if (Math.abs(residual) > 0) {
    // Prefer adjusting an element that won't violate [minProb, maxProb]
    let adjustIdx = -1;
    let bestWeight = -1;
    for (let i = 0; i < n; i++) {
      const candidate = Math.round((rounded[i] + residual) * factor) / factor;
      if (candidate >= minProb - 1e-9 && candidate <= maxProb + 1e-9 && rounded[i] > bestWeight) {
        bestWeight = rounded[i];
        adjustIdx = i;
      }
    }
    if (adjustIdx >= 0) {
      rounded[adjustIdx] = Math.round((rounded[adjustIdx] + residual) * factor) / factor;
    }
  }

  const out = {} as T;
  for (let i = 0; i < n; i++) {
    out[keys[i]] = rounded[i] as T[keyof T];
  }
  return out;
}

export function buildBinaryComplement(
  rawPrimaryProb: number,
  opts: { minProb?: number; maxProb?: number; decimals?: number } = {}
): [number, number] | null {
  if (typeof rawPrimaryProb !== 'number' || !Number.isFinite(rawPrimaryProb)) {
    return null;
  }
  if (rawPrimaryProb < 0 || rawPrimaryProb > 1) {
    return null;
  }
  const normalized = normalizeOutcomeDistribution(
    { primary: rawPrimaryProb, complement: Math.max(0, 1 - rawPrimaryProb) },
    opts
  );
  if (!normalized) return null;
  return [normalized.primary, normalized.complement];
}

export function normalizeScorelineMatrix(
  rawMatrix: number[][],
  decimals: number = 6
): { matrix: number[][]; totalSum: number } | null {
  if (!Array.isArray(rawMatrix) || rawMatrix.length === 0) return null;
  let total = 0;
  for (const row of rawMatrix) {
    if (!Array.isArray(row) || row.length === 0) return null;
    for (const v of row) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
      total += v;
    }
  }
  if (total <= 0) return null;

  const factor = 10 ** decimals;
  const matrix = rawMatrix.map((row) =>
    row.map((v) => Math.round((v / total) * factor) / factor)
  );
  const roundedSum = matrix.reduce(
    (sum, row) => sum + row.reduce((rSum, v) => rSum + v, 0),
    0
  );
  const residual = Math.round((1 - roundedSum) * factor) / factor;
  if (Math.abs(residual) > 0) {
    // Apply rounding correction to the mode cell (highest probability cell)
    let maxR = 0;
    let maxC = 0;
    let maxVal = -1;
    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < matrix[r].length; c++) {
        if (matrix[r][c] > maxVal) {
          maxVal = matrix[r][c];
          maxR = r;
          maxC = c;
        }
      }
    }
    const adjusted = Math.round((matrix[maxR][maxC] + residual) * factor) / factor;
    if (adjusted >= 0 && adjusted <= 1) {
      matrix[maxR][maxC] = adjusted;
    }
  }

  const finalSum = matrix.reduce(
    (sum, row) => sum + row.reduce((rSum, v) => rSum + v, 0),
    0
  );
  return {
    matrix,
    totalSum: Number(finalSum.toFixed(decimals)),
  };
}

export function separateProbabilitySources(input: {
  modelProbability: number | null;
  sourcePublishedProbability: number | null;
  bookmakerImpliedProbability: number | null;
}): ProbabilityTriplet {
  const mCheck =
    input.modelProbability !== null ? validateProbability(input.modelProbability) : null;
  const sCheck =
    input.sourcePublishedProbability !== null
      ? validateProbability(input.sourcePublishedProbability)
      : null;
  const bCheck =
    input.bookmakerImpliedProbability !== null
      ? validateProbability(input.bookmakerImpliedProbability)
      : null;

  return {
    modelProbability: mCheck?.valid ? mCheck.value : null,
    sourcePublishedProbability: sCheck?.valid ? sCheck.value : null,
    bookmakerImpliedProbability: bCheck?.valid ? bCheck.value : null,
  };
}
