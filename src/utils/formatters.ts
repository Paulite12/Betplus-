import type {
  ConfidenceLevel,
  PredictionStatus,
  SourceAgreementStatus,
  ValueClassification,
} from '../types/prediction';

export function formatPercent(prob: number | null | undefined, digits: number = 1): string {
  if (prob === null || prob === undefined || !Number.isFinite(prob)) return '—';
  return `${(prob * 100).toFixed(digits)}%`;
}

export function formatEv(ev: number | null | undefined): string {
  if (ev === null || ev === undefined || !Number.isFinite(ev)) return '—';
  const pct = (ev * 100).toFixed(1);
  return `${ev >= 0 ? '+' : ''}${pct}%`;
}

export function formatOdds(odds: number | null | undefined): string {
  if (odds === null || odds === undefined || !Number.isFinite(odds)) return 'N/A';
  return odds.toFixed(2);
}

export function formatValueLabel(val: ValueClassification): string {
  switch (val) {
    case 'HIGH_PROBABILITY':
      return 'High Probability';
    case 'GOOD_VALUE':
      return 'Positive Value';
    case 'SPECULATIVE_ODDS':
      return 'Speculative Odds';
    case 'LOW_VALUE':
      return 'Low Edge';
  }
}

export function getCanonicalConfidence(
  conf: ConfidenceLevel
): 'VERY STRONG' | 'STRONG' | 'MODERATE' | 'HIGH RISK' | 'SOURCE ONLY' | 'REJECTED' {
  switch (conf) {
    case 'VERY STRONG':
    case 'VERY HIGH CONFIDENCE':
      return 'VERY STRONG';
    case 'STRONG':
    case 'HIGH CONFIDENCE':
      return 'STRONG';
    case 'MODERATE':
    case 'MODERATE CONFIDENCE':
      return 'MODERATE';
    case 'HIGH RISK':
    case 'SPECULATIVE':
    case 'RISKY':
      return 'HIGH RISK';
    case 'SOURCE ONLY':
      return 'SOURCE ONLY';
    case 'REJECTED':
    default:
      return 'REJECTED';
  }
}

export function getConfidenceStyle(conf: ConfidenceLevel): {
  textClass: string;
  shortLabel: string;
} {
  const canonical = getCanonicalConfidence(conf);
  switch (canonical) {
    case 'VERY STRONG':
      return { textClass: 'text-emerald-700 dark:text-emerald-400', shortLabel: 'Very Strong' };
    case 'STRONG':
      return { textClass: 'text-teal-700 dark:text-teal-400', shortLabel: 'Strong' };
    case 'MODERATE':
      return { textClass: 'text-sky-700 dark:text-sky-400', shortLabel: 'Moderate' };
    case 'HIGH RISK':
      return { textClass: 'text-amber-700 dark:text-amber-400', shortLabel: 'High Risk' };
    case 'SOURCE ONLY':
      return { textClass: 'text-slate-600 dark:text-slate-400', shortLabel: 'Source Only' };
    case 'REJECTED':
    default:
      return { textClass: 'text-rose-700 dark:text-rose-400', shortLabel: 'Rejected' };
  }
}

export function formatSourceAgreement(
  agreement?: SourceAgreementStatus
): { label: string; textClass: string } {
  switch (agreement) {
    case 'ALTERNATIVE_MARKET':
      return {
        label: 'Alternative Market (Legacy)',
        textClass: 'text-indigo-700 dark:text-indigo-400',
      };
    case 'DISAGREE_SOURCES':
      return {
        label: 'Disagreed With Sources',
        textClass: 'text-rose-700 dark:text-rose-400',
      };
    case 'AGREE_PARTIAL':
      return {
        label: 'Agreed Partial Sources',
        textClass: 'text-amber-700 dark:text-amber-400',
      };
    case 'REJECTED':
      return {
        label: 'Rejected',
        textClass: 'text-rose-700 dark:text-rose-400',
      };
    case 'AGREE_ALL':
    default:
      return {
        label: 'Aligned With Sources',
        textClass: 'text-emerald-700 dark:text-emerald-400',
      };
  }
}

export function formatAccumulatorStatus(status: PredictionStatus): string {
  switch (status) {
    case 'WON':
      return 'ACCUMULATOR WON';
    case 'LOST':
      return 'ACCUMULATOR LOST';
    case 'VOID':
      return 'ACCUMULATOR VOID';
    case 'PARTIALLY SETTLED':
      return 'ACCUMULATOR PARTIALLY SETTLED';
    case 'POSTPONED':
      return 'ACCUMULATOR POSTPONED';
    case 'ABANDONED':
      return 'ACCUMULATOR ABANDONED';
    case 'RESULT UNCONFIRMED':
      return 'ACCUMULATOR RESULT UNCONFIRMED';
    case 'PENDING':
    default:
      return 'ACCUMULATOR PENDING';
  }
}

export function formatTicketStatusIndicator(status: PredictionStatus): string {
  switch (status) {
    case 'WON':
      return '🟢 WON';
    case 'LOST':
      return '🔴 LOST';
    case 'VOID':
      return '⚪ VOID';
    case 'PARTIALLY SETTLED':
      return '🟡 PARTIALLY SETTLED';
    case 'POSTPONED':
      return '🟡 POSTPONED';
    case 'ABANDONED':
      return '🟡 ABANDONED';
    case 'RESULT UNCONFIRMED':
      return '🟠 RESULT UNCONFIRMED';
    case 'PENDING':
    default:
      return '🟡 PENDING';
  }
}

export function getTicketStatusColorClass(status: PredictionStatus): string {
  switch (status) {
    case 'WON':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'LOST':
      return 'text-rose-700 dark:text-rose-400';
    case 'VOID':
      return 'text-slate-600 dark:text-slate-400';
    case 'PARTIALLY SETTLED':
      return 'text-sky-700 dark:text-sky-400';
    case 'RESULT UNCONFIRMED':
    case 'POSTPONED':
    case 'ABANDONED':
      return 'text-amber-700 dark:text-amber-400';
    case 'PENDING':
    default:
      return 'text-amber-700 dark:text-amber-300';
  }
}

export function getStatusStyle(status: PredictionStatus): {
  textClass: string;
  label: string;
} {
  switch (status) {
    case 'WON':
      return { textClass: 'text-emerald-700 dark:text-emerald-400', label: 'Won' };
    case 'LOST':
      return { textClass: 'text-rose-700 dark:text-rose-400', label: 'Lost' };
    case 'VOID':
      return { textClass: 'text-slate-600 dark:text-slate-400', label: 'Void' };
    case 'PARTIALLY SETTLED':
      return { textClass: 'text-sky-700 dark:text-sky-400', label: 'Partially Settled' };
    case 'POSTPONED':
      return { textClass: 'text-amber-700 dark:text-amber-400', label: 'Postponed' };
    case 'ABANDONED':
      return { textClass: 'text-amber-700 dark:text-amber-400', label: 'Abandoned' };
    case 'RESULT UNCONFIRMED':
      return { textClass: 'text-slate-600 dark:text-slate-400', label: 'Result Unconfirmed' };
    case 'PENDING':
    default:
      return { textClass: 'text-slate-700 dark:text-slate-300', label: 'Pending' };
  }
}

export function formatIsoTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Lagos',
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(d) + ' WAT'
  );
}

export function formatBannerDisplayDate(displayDate: string): string {
  // Converts "THURSDAY, DECEMBER 3, 2026" -> "THURSDAY — DECEMBER 3, 2026"
  return displayDate.replace(/,\s+/, ' — ');
}
