import type { SlipCategory, SportyBetSlip } from '../../src/types/prediction';

export const ALL_SLIP_CATEGORIES: readonly SlipCategory[] = [
  'BEST_SELECTIONS',
  'TWO_ODDS',
  'THREE_TO_SEVEN_ODDS',
  'TEN_ODDS',
  'MAXIMUM_ODDS',
] as const;

const SETTLED_SLIP_STATUSES = new Set([
  'WON',
  'LOST',
  'VOID',
  'PARTIALLY SETTLED',
  'POSTPONED',
  'ABANDONED',
]);

/**
 * A daily SportyBet slip is locked once it is active and has either:
 * 1) A verified booking code with non-empty selections, OR
 * 2) Already begun/completed settlement.
 * Locked slips must never have their booking codes rotated automatically on the same day.
 */
export function isSlipLockedForDay(slip: SportyBetSlip): boolean {
  if (!slip.isActive) return false;
  if (SETTLED_SLIP_STATUSES.has(slip.settlementStatus)) return true;
  if (slip.status === 'UNAVAILABLE' || slip.selections.length === 0) return false;
  return Boolean(slip.bookingCode && slip.bookingCode.trim().length > 0 && slip.bookingCodeStatus === 'VERIFIED');
}

export function partitionCategoriesForBuild(params: {
  existingActiveSlips: SportyBetSlip[];
  onlyCategory?: SlipCategory;
  forceRegenerate?: boolean;
}): {
  lockedSlips: SportyBetSlip[];
  categoriesToBuild: SlipCategory[];
} {
  const targetCategories: SlipCategory[] = params.onlyCategory
    ? [params.onlyCategory]
    : [...ALL_SLIP_CATEGORIES];

  if (params.forceRegenerate) {
    // Even if explicitly forced, never overwrite an already-settled slip unless none exist.
    const settledLocked = params.existingActiveSlips.filter(
      (s) => targetCategories.includes(s.category) && s.isActive && SETTLED_SLIP_STATUSES.has(s.settlementStatus)
    );
    const settledSet = new Set(settledLocked.map((s) => s.category));
    return {
      lockedSlips: settledLocked,
      categoriesToBuild: targetCategories.filter((cat) => !settledSet.has(cat)),
    };
  }

  const lockedSlips = params.existingActiveSlips.filter(
    (s) => targetCategories.includes(s.category) && isSlipLockedForDay(s)
  );
  const lockedCatSet = new Set(lockedSlips.map((s) => s.category));

  return {
    lockedSlips,
    categoriesToBuild: targetCategories.filter((cat) => !lockedCatSet.has(cat)),
  };
}
