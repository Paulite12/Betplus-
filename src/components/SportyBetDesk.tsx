import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type {
  AnalyzedPrediction,
  BackgroundJobRecord,
  ModelValidationRegistryRow,
  SlipCategory,
  SportyBetApprovalStatus,
  SportyBetDeskResponse,
  SportyBetHistoryResponse,
  SportyBetSlip,
  Stage4RiskProfile,
  Stage4TargetTier,
  Stage4Ticket,
} from '../types/prediction';
import {
  formatBannerDisplayDate,
  formatEv,
  formatIsoTimestamp,
  formatOdds,
  formatPercent,
  formatTicketStatusIndicator,
  getConfidenceStyle,
  getTicketStatusColorClass,
  normalizeCodeOutcomeStatus,
} from '../utils/formatters';
import {
  buildAdminHeaders,
  getStoredAdminPasscode,
  setStoredAdminPasscode,
} from '../utils/adminAuth';
import { Stage4TicketsPanel } from './Stage4TicketsPanel';

interface SportyBetDeskProps {
  lagosDateKey: string;
  isPipelineRunning?: boolean;
  onRefreshParent?: () => Promise<void>;
}

const STAGE4_RISK_TABS: Array<{ id: Stage4RiskProfile; label: string; floor: string }> = [
  { id: 'LOW_RISK', label: 'Low Risk', floor: 'pCons >= 72% · Max 5 legs' },
  { id: 'MODERATE_RISK', label: 'Moderate Risk', floor: 'pCons >= 62% · Max 8 legs' },
  { id: 'CALCULATED_RISK', label: 'Calculated Risk', floor: 'pCons >= 56% · Max 12 legs' },
];

const STAGE4_TIER_LABELS: Record<Stage4TargetTier, string> = {
  TWO_ODDS: '2 Odds Target (1.75x – 2.60x)',
  THREE_TO_SEVEN_ODDS: '3–7 Odds Target (3.00x – 7.00x)',
  TEN_ODDS: '10 Odds Target (8.50x – 13.00x)',
  MAX_REASONABLE: 'Max Reasonable Accumulator',
};

const CATEGORY_TABS: Array<{ id: 'ALL' | SlipCategory; label: string }> = [
  { id: 'ALL', label: 'All 5 Slips' },
  { id: 'BEST_SELECTIONS', label: 'Best Selections' },
  { id: 'TWO_ODDS', label: 'Top 2 Strong Picks' },
  { id: 'THREE_TO_SEVEN_ODDS', label: 'Up to 7 Strong Picks' },
  { id: 'TEN_ODDS', label: 'Extended Strong Picks' },
  { id: 'MAXIMUM_ODDS', label: 'Extended Strong Accumulator' },
];

function settlementLabelColor(status: string): string {
  if (status === 'WON') return 'text-emerald-700 dark:text-emerald-400';
  if (status === 'LOST') return 'text-rose-700 dark:text-rose-400';
  if (status === 'PARTIALLY SETTLED') return 'text-sky-700 dark:text-sky-400';
  if (status === 'RESULT UNCONFIRMED' || status === 'POSTPONED' || status === 'ABANDONED') {
    return 'text-amber-700 dark:text-amber-400';
  }
  return 'text-slate-600 dark:text-slate-300';
}

function bookingStatusText(status: SportyBetSlip['bookingCodeStatus']): {
  label: string;
  cls: string;
} {
  if (status === 'VERIFIED') {
    return { label: 'Verified on SportyBet', cls: 'text-emerald-700 dark:text-emerald-400' };
  }
  if (status === 'GENERATED') {
    return { label: 'Generated (Check Warning)', cls: 'text-amber-700 dark:text-amber-400' };
  }
  if (status === 'PENDING') {
    return { label: 'Verification Pending', cls: 'text-amber-700 dark:text-amber-400' };
  }
  if (status === 'FAILED') {
    return { label: 'Generation Failed', cls: 'text-rose-700 dark:text-rose-400' };
  }
  return { label: 'Unavailable', cls: 'text-slate-500 dark:text-slate-400' };
}

function SlipCard({
  slip,
  historyForCategory,
  onRegenerateSlip,
  onRefreshOdds,
  onRetryCode,
  onVerifyCode,
  busyAction,
}: {
  slip: SportyBetSlip;
  historyForCategory: SportyBetSlip[];
  onRegenerateSlip: (cat: SlipCategory) => Promise<void>;
  onRefreshOdds: () => Promise<void>;
  onRetryCode: (slipId: string) => Promise<void>;
  onVerifyCode: (code: string, slipId: string) => Promise<void>;
  busyAction: string | null;
}) {
  const [copied, setCopied] = useState(false);
  const [expandedFull, setExpandedFull] = useState(false);
  const [manualCode, setManualCode] = useState('');

  const codeStatus = bookingStatusText(slip.bookingCodeStatus);
  const openUrl =
    slip.shareUrl && (slip.bookingCodeStatus === 'VERIFIED' || slip.bookingCodeStatus === 'GENERATED')
      ? slip.shareUrl
      : 'https://www.sportybet.com/ng/';

  const handleCopy = async () => {
    if (!slip.bookingCode) return;
    try {
      await navigator.clipboard.writeText(slip.bookingCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors in restricted environments
    }
  };

  return (
    <article
      data-testid={`slip-card-${slip.category}`}
      className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden"
    >
      {/* Header Band */}
      <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>{slip.targetRangeLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">Version v{slip.version}</span>
            <span aria-hidden="true">·</span>
            <span
              data-testid={`ticket-status-${slip.category}`}
              className={`font-semibold ${getTicketStatusColorClass(slip.settlementStatus)}`}
            >
              {formatTicketStatusIndicator(slip.settlementStatus)}
            </span>
            {slip.settledAt && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  Settled: {formatIsoTimestamp(slip.settledAt)}
                </span>
              </>
            )}
            {slip.selections.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {slip.settledLegCount ?? slip.selections.filter((s) => s.legStatus !== 'PENDING').length}/
                  {slip.selections.length} legs settled
                  {(slip.pendingLegCount ?? 0) > 0 ? ` (${slip.pendingLegCount} pending)` : ''}
                </span>
              </>
            )}
          </div>
          <h2 className="mt-1 font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white">
            {slip.categoryLabel.toUpperCase()} — {formatBannerDisplayDate(slip.displayDate)}
          </h2>
          {slip.category === 'BEST_SELECTIONS' && (
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Top individual multi-sport selections ranked by independent probability &amp; edge — presented individually, with an optional SportyBet quick-load code.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-4 text-right shrink-0">
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Selections</div>
            <div className="font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-white">
              {slip.selections.length}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {slip.category === 'BEST_SELECTIONS' ? 'Quick-Load Slip Odds' : 'Combined Odds'}
            </div>
            <div className="font-mono text-base font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
              {slip.combinedOdds > 0 ? slip.combinedOdds.toFixed(2) : '—'}
            </div>
            {slip.effectiveSettledOdds != null &&
              slip.combinedOdds > 0 &&
              Math.abs(slip.effectiveSettledOdds - slip.combinedOdds) > 0.01 && (
                <div className="font-mono text-[11px] tabular-nums text-sky-700 dark:text-sky-400">
                  Void-Adj: {slip.effectiveSettledOdds.toFixed(2)}
                </div>
              )}
          </div>
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {slip.category === 'BEST_SELECTIONS' ? 'Joint Quick-Load Prob' : 'Est. Accumulator Prob'}
            </div>
            <div className="font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-white">
              {slip.selections.length > 0 ? `${(slip.estimatedProbability * 100).toFixed(1)}%` : '—'}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Risk Rating</div>
            <div
              className={`font-mono text-xs font-semibold ${
                slip.riskLevel === 'HIGH'
                  ? 'text-rose-700 dark:text-rose-400'
                  : slip.riskLevel === 'ELEVATED'
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-slate-800 dark:text-slate-200'
              }`}
            >
              {slip.riskLevel} RISK
            </div>
          </div>
        </div>
      </div>

      {/* Selections List */}
      {slip.selections.length === 0 ? (
        <div className="px-5 py-6 text-sm text-slate-600 dark:text-slate-400">
          <p className="font-medium text-slate-900 dark:text-white">{slip.explanation}</p>
          <p className="mt-1 text-xs">{slip.riskSummary}</p>
        </div>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {slip.selections.map((sel, idx) => (
            <div key={`${sel.predictionId}-${idx}`} className="px-5 py-3.5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums text-slate-400">#{idx + 1}</span>
                    <span className="font-medium text-slate-700 dark:text-slate-300">{sel.sport}</span>
                    <span aria-hidden="true">·</span>
                    <span>{sel.competition}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{sel.startTime} WAT</span>
                    <span aria-hidden="true">·</span>
                    <span className={`font-semibold ${getConfidenceStyle(sel.confidence).textClass}`}>
                      {getConfidenceStyle(sel.confidence).shortLabel}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className={`font-semibold ${settlementLabelColor(sel.legStatus)}`}>
                      {sel.legStatus}
                      {sel.actualScore ? ` (${sel.actualScore})` : ''}
                    </span>
                  </div>

                  <div className="text-sm font-semibold text-slate-900 dark:text-white">
                    {sel.fixture}
                  </div>

                  <div className="text-xs text-slate-700 dark:text-slate-300">
                    Market: <span className="font-medium">{sel.market}</span>
                    <span className="mx-1.5 text-slate-400">/</span>
                    Pick: <span className="font-semibold text-emerald-700 dark:text-emerald-400">{sel.ourSelection}</span>
                    <span className="mx-1.5 text-slate-400">·</span>
                    <span className="text-slate-500 dark:text-slate-400">
                      SportyBet: {sel.sportybetMarketDesc} ({sel.sportybetOutcomeDesc})
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-4 shrink-0 text-right">
                  <div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">SportyBet Odds</div>
                    <div className="font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-white">
                      {sel.sportybetOdds.toFixed(2)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Source Odds</div>
                    <div className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300">
                      {formatOdds(sel.sourceOdds)}
                      {sel.oddsDeltaPercent !== null
                        ? ` (${sel.oddsDeltaPercent >= 0 ? '+' : ''}${sel.oddsDeltaPercent.toFixed(1)}%)`
                        : ''}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Est. Prob</div>
                    <div className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
                      {formatPercent(sel.estimatedProbability)}
                    </div>
                  </div>
                </div>
              </div>

              <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                {sel.reasonForSelection}
              </p>
              <p className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-400">
                Risk: {sel.riskNote}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* Ticket Settlement Summary Strip */}
      {slip.selections.length > 0 && (() => {
        const wonLegs = slip.selections.filter((s) => s.legStatus === 'WON');
        const lostLegs = slip.selections.filter((s) => s.legStatus === 'LOST');
        const voidLegs = slip.selections.filter((s) => s.legStatus === 'VOID');
        const pendingLegs = slip.selections.filter((s) => s.legStatus === 'PENDING');
        return (
          <div className="px-5 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
              <span className={`font-semibold ${getTicketStatusColorClass(slip.settlementStatus)}`}>
                {formatTicketStatusIndicator(slip.settlementStatus)}
              </span>
              <span className="text-emerald-700 dark:text-emerald-400">Won: {wonLegs.length}</span>
              <span className="text-rose-700 dark:text-rose-400">Lost: {lostLegs.length}</span>
              <span className="text-slate-500">Void: {voidLegs.length}</span>
              <span className="text-amber-700 dark:text-amber-300">Pending: {pendingLegs.length}</span>
            </div>
            {lostLegs.length > 0 && (
              <div className="text-rose-700 dark:text-rose-400 font-medium">
                Lost Leg{lostLegs.length > 1 ? 's' : ''}:{' '}
                {lostLegs.map((l) => `${l.fixture} (${l.ourSelection}${l.actualScore ? ` · ${l.actualScore}` : ''})`).join(', ')}
              </div>
            )}
            {slip.settlementStatus === 'WON' && wonLegs.length > 0 && (
              <div className="text-emerald-700 dark:text-emerald-400 font-medium">
                All {wonLegs.length} non-void leg{wonLegs.length > 1 ? 's' : ''} won.
              </div>
            )}
          </div>
        );
      })()}

      {/* Probability, Correlation, & Risk Summary */}
      <div className="px-5 py-3.5 bg-slate-50/70 dark:bg-slate-800/30 border-t border-slate-100 dark:border-slate-800 space-y-1.5 text-xs">
        {slip.closestAlternative && (
          <div className="flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{slip.explanation}</span>
          </div>
        )}
        {!slip.closestAlternative && (
          <p className="text-slate-700 dark:text-slate-300">{slip.explanation}</p>
        )}
        <p className="text-slate-600 dark:text-slate-400">
          <span className="font-medium text-slate-800 dark:text-slate-200">
            {slip.category === 'BEST_SELECTIONS' ? 'Selection Strategy:' : 'Accumulator Probability Model:'}
          </span>{' '}
          {slip.correlationNotes} Combined decimal odds do not represent winning probability.
        </p>
        <p className="text-slate-600 dark:text-slate-400">
          <span className="font-medium text-slate-800 dark:text-slate-200">Key Risk Factors:</span>{' '}
          {slip.riskSummary}
        </p>
      </div>

      {/* Booking Code & Action Controls */}
      <div className="px-5 py-4 border-t border-slate-200 dark:border-slate-800 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">SportyBet Nigeria Booking Code</div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2">
              {slip.bookingCode &&
              (slip.bookingCodeStatus === 'VERIFIED' || slip.bookingCodeStatus === 'GENERATED') ? (
                <span
                  data-testid={`booking-code-${slip.category}`}
                  className="font-mono text-base font-bold tracking-wider text-slate-900 dark:text-white"
                >
                  {slip.bookingCode}
                </span>
              ) : (
                <span className="font-mono text-sm font-semibold text-amber-700 dark:text-amber-400">
                  UNAVAILABLE / PENDING
                </span>
              )}
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                |
              </span>
              <span className={`text-xs font-semibold ${getTicketStatusColorClass(slip.settlementStatus)}`}>
                {formatTicketStatusIndicator(slip.settlementStatus)}
              </span>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                |
              </span>
              <span className={`text-xs font-medium ${codeStatus.cls}`}>{codeStatus.label}</span>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                ·
              </span>
              <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                Verified: {formatIsoTimestamp(slip.lastVerifiedAt)}
              </span>
            </div>
            {slip.bookingCodeError && (
              <p className="mt-1 text-xs text-rose-700 dark:text-rose-400">{slip.bookingCodeError}</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {slip.bookingCode && (
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>{copied ? 'Copied' : 'Copy Code'}</span>
            </button>
          )}

          <a
            href={openUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 whitespace-nowrap shrink-0"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Open SportyBet</span>
          </a>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={onRefreshOdds}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyAction === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh Odds</span>
          </button>

          {slip.selections.length > 0 && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                slip.bookingCode
                  ? onVerifyCode(slip.bookingCode, slip.id)
                  : onRetryCode(slip.id)
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{slip.bookingCode ? 'Verify Code' : 'Generate Code'}</span>
            </button>
          )}

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => onRegenerateSlip(slip.category)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Regenerate
          </button>

          <button
            type="button"
            onClick={() => setExpandedFull((v) => !v)}
            aria-expanded={expandedFull}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>View Full Betslip</span>
            {expandedFull ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
        </div>
      </div>

      {/* Expandable Full Betslip & Manual Fallback Verification */}
      {expandedFull && (
        <div className="px-5 py-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 space-y-4 text-xs">
          <div>
            <h3 className="font-semibold text-slate-900 dark:text-white mb-2">
              SportyBet Event &amp; Market Identifiers (For Manual Verification or Slip Recreation)
            </h3>
            {slip.selections.length === 0 ? (
              <p className="text-slate-500">No selections in this slip.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-1.5 pr-3 font-medium">Fixture</th>
                      <th className="py-1.5 pr-3 font-medium">SportyBet Event ID</th>
                      <th className="py-1.5 pr-3 font-medium">Market / Outcome ID</th>
                      <th className="py-1.5 pr-3 font-medium">Selection</th>
                      <th className="py-1.5 text-right font-medium">Live Odds</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {slip.selections.map((s, i) => (
                      <tr key={i}>
                        <td className="py-1.5 pr-3 font-medium text-slate-800 dark:text-slate-200">{s.fixture}</td>
                        <td className="py-1.5 pr-3 font-mono text-slate-600 dark:text-slate-400">{s.sportybetEventId}</td>
                        <td className="py-1.5 pr-3 font-mono text-slate-600 dark:text-slate-400">
                          {s.sportybetMarketId}
                          {s.sportybetSpecifier ? ` (${s.sportybetSpecifier})` : ''} / {s.sportybetOutcomeId}
                        </td>
                        <td className="py-1.5 pr-3 text-slate-700 dark:text-slate-300">
                          {s.sportybetMarketDesc}: {s.sportybetOutcomeDesc}
                        </td>
                        <td className="py-1.5 text-right font-mono tabular-nums font-semibold">
                          {s.sportybetOdds.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {slip.selections.length > 0 &&
            slip.bookingCodeStatus !== 'VERIFIED' && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                <p className="font-medium text-slate-800 dark:text-slate-200 mb-1.5">
                  Manual Code Verification Fallback: Open SportyBet Nigeria, add the selections listed above, generate a booking code, and paste it below to verify &amp; attach.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={manualCode}
                    onChange={(e) => setManualCode(e.target.value.toUpperCase())}
                    placeholder="Enter genuine SportyBet code (e.g. V9GU9Q)"
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                  />
                  <button
                    type="button"
                    disabled={!manualCode.trim() || busyAction !== null}
                    onClick={() => onVerifyCode(manualCode.trim(), slip.id)}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-emerald-700 cursor-pointer"
                  >
                    Verify &amp; Save Code
                  </button>
                </div>
              </div>
            )}

          {historyForCategory.length > 1 && (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
              <h4 className="font-semibold text-slate-800 dark:text-slate-200 mb-1.5">
                Version History ({historyForCategory.length} published snapshots)
              </h4>
              <div className="space-y-1">
                {historyForCategory.map((h) => (
                  <div
                    key={h.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-slate-600 dark:text-slate-400"
                  >
                    <span>
                      <strong className="font-mono">v{h.version}</strong>
                      {h.isActive ? ' (Active)' : ' (Archived)'} · {h.selections.length} picks ·{' '}
                      <span className="font-mono tabular-nums">{h.combinedOdds.toFixed(2)} odds</span> · Code:{' '}
                      <span className="font-mono">{h.bookingCode ?? 'None'}</span>
                    </span>
                    <span className="font-mono tabular-nums">{formatIsoTimestamp(h.createdAt)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </article>
  );
}

export function SportyBetDesk({
  lagosDateKey,
  isPipelineRunning = false,
  onRefreshParent,
}: SportyBetDeskProps) {
  const [selectedDate, setSelectedDate] = useState<string>(lagosDateKey || 'today');
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [deskData, setDeskData] = useState<SportyBetDeskResponse | null>(null);
  const [dailyPredictions, setDailyPredictions] = useState<AnalyzedPrediction[]>([]);
  const [historyData, setHistoryData] = useState<SportyBetHistoryResponse | null>(null);
  const [activeTab, setActiveTab] = useState<'ALL' | SlipCategory>('ALL');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [activeDeskJob, setActiveDeskJob] = useState<BackgroundJobRecord | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [historyFeedback, setHistoryFeedback] = useState<{
    tone: 'ok' | 'warn';
    text: string;
  } | null>(null);
  const [needsPasscode, setNeedsPasscode] = useState(false);
  const [passcodeInput, setPasscodeInput] = useState(() => getStoredAdminPasscode());
  const [showUnavailable, setShowUnavailable] = useState(false);
  const [validationRows, setValidationRows] = useState<ModelValidationRegistryRow[]>([]);
  const [showValidationDrawer, setShowValidationDrawer] = useState(false);
  const [selectedRiskProfile, setSelectedRiskProfile] = useState<Stage4RiskProfile>('LOW_RISK');
  const [expandedTicketIds, setExpandedTicketIds] = useState<Record<string, boolean>>({});
  const [copiedTicketId, setCopiedTicketId] = useState<string | null>(null);

  useEffect(() => {
    if (lagosDateKey && selectedDate === '') {
      setSelectedDate(lagosDateKey);
    }
  }, [lagosDateKey, selectedDate]);

  const loadArchiveList = useCallback(async () => {
    try {
      const r = await fetch('/api/archive');
      if (r.ok) {
        const d = (await r.json()) as { dates?: Array<{ dateKey: string }> };
        setAvailableDates((d.dates ?? []).map((x) => x.dateKey));
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchHistory = useCallback(async () => {
    try {
      const r = await fetch('/api/sportybet/history');
      if (r.ok) {
        const d = (await r.json()) as SportyBetHistoryResponse;
        setHistoryData(d);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchDesk = useCallback(
    async (dateKeyToLoad: string) => {
      setLoading(true);
      try {
        const target = dateKeyToLoad || 'today';
        const [deskRes, dailyRes, valRes] = await Promise.all([
          fetch(`/api/sportybet/desk/${target}`),
          fetch(`/api/daily/${target}`),
          fetch('/api/models/validation-registry'),
        ]);
        if (deskRes.ok) {
          const data = (await deskRes.json()) as SportyBetDeskResponse;
          setDeskData(data);
        }
        if (dailyRes.ok) {
          const daily = (await dailyRes.json()) as { predictions?: AnalyzedPrediction[] };
          setDailyPredictions(daily.predictions ?? []);
        }
        if (valRes.ok) {
          const valData = (await valRes.json()) as { rows?: ModelValidationRegistryRow[] };
          setValidationRows(valData.rows ?? []);
        }
        await fetchHistory();
      } finally {
        setLoading(false);
      }
    },
    [fetchHistory]
  );

  const pollJobUntilDone = useCallback(
    async (jobId: string, fallbackDateKey: string) => {
      for (let attempt = 0; attempt < 90; attempt++) {
        await new Promise((r) => setTimeout(r, 1500));
        try {
          const res = await fetch(`/api/jobs/${jobId}`);
          if (!res.ok) continue;
          const payload = (await res.json()) as { job?: BackgroundJobRecord };
          const job = payload.job;
          if (!job) continue;
          setActiveDeskJob(job);
          if (job.status === 'SUCCEEDED' || job.status === 'FAILED' || job.status === 'CANCELLED') {
            setActiveDeskJob(null);
            setFeedback(
              job.status === 'SUCCEEDED'
                ? job.resultSummary || 'SportyBet operation completed.'
                : job.errorMessage || 'SportyBet background job failed.'
            );
            await fetchDesk(fallbackDateKey);
            if (onRefreshParent) await onRefreshParent();
            return;
          }
        } catch {
          // keep polling
        }
      }
      setActiveDeskJob(null);
    },
    [fetchDesk, onRefreshParent]
  );

  const prevPipelineRunning = useRef(isPipelineRunning);

  useEffect(() => {
    void loadArchiveList();
  }, [loadArchiveList]);

  useEffect(() => {
    void fetchDesk(selectedDate || 'today');
  }, [fetchDesk, selectedDate]);

  // Refresh automatically when a background startup/manual pipeline transitions from running -> finished
  useEffect(() => {
    if (prevPipelineRunning.current && !isPipelineRunning) {
      void fetchDesk(selectedDate || 'today');
      void loadArchiveList();
    }
    prevPipelineRunning.current = isPipelineRunning;
  }, [isPipelineRunning, fetchDesk, loadArchiveList, selectedDate]);

  const effectiveDate = deskData?.dateKey || lagosDateKey;

  const predById = useMemo(() => {
    const map = new Map<string, AnalyzedPrediction>();
    for (const p of dailyPredictions) {
      map.set(p.id, p);
    }
    return map;
  }, [dailyPredictions]);

  const verifiedCandidates = useMemo(
    () =>
      (deskData?.verifications ?? []).filter(
        (v) => v.availabilityStatus === 'VERIFIED' || v.availabilityStatus === 'ODDS_CHANGED'
      ),
    [deskData?.verifications]
  );

  const approvalsMap = deskData?.approvals ?? {};
  const approvedCount =
    deskData?.summary.approvedCount ??
    verifiedCandidates.filter((v) => approvalsMap[v.predictionId]?.approvalStatus === 'APPROVED').length;

  const handleVerifyCandidates = async (overridePasscode?: string) => {
    setBusyAction('verify-candidates');
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/verify-candidates', {
        method: 'POST',
        headers: buildAdminHeaders(overridePasscode),
        body: JSON.stringify({ dateKey: effectiveDate }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setNeedsPasscode(true);
        setFeedback(data.error || 'Admin passcode required.');
      } else if (!res.ok) {
        setNeedsPasscode(false);
        setFeedback(data.message || data.error || 'Candidate verification could not start.');
      } else {
        setNeedsPasscode(false);
        setFeedback(data.message || 'Candidate verification queued.');
        if (data.queued && data.job?.id) {
          setActiveDeskJob(data.job);
          await pollJobUntilDone(data.job.id, effectiveDate);
        } else {
          await fetchDesk(effectiveDate);
        }
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSetApproval = async (
    items: Array<{ predictionId: string; approvalStatus: SportyBetApprovalStatus }>
  ) => {
    if (items.length === 0) return;
    setBusyAction('approvals');
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/approvals', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ dateKey: effectiveDate, items }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setNeedsPasscode(true);
        setFeedback(data.error || 'Admin passcode required to update selection approvals.');
      } else if (!res.ok) {
        setNeedsPasscode(false);
        setFeedback(data.error || 'Could not update approval.');
      } else {
        setNeedsPasscode(false);
        setFeedback(data.message || 'Approval updated.');
        await fetchDesk(effectiveDate);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateAll = async (overridePasscode?: string) => {
    setBusyAction('generate');
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/generate', {
        method: 'POST',
        headers: buildAdminHeaders(overridePasscode),
        body: JSON.stringify({ dateKey: effectiveDate }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setNeedsPasscode(true);
        setFeedback(data.error || 'Admin passcode required.');
      } else if (!res.ok) {
        setNeedsPasscode(false);
        setFeedback(data.message || data.error || 'SportyBet slip generation requires user approval first.');
      } else {
        setNeedsPasscode(false);
        setFeedback(data.message || 'Building approved SportyBet slips...');
        if (data.queued && data.job?.id) {
          setActiveDeskJob(data.job);
          await pollJobUntilDone(data.job.id, effectiveDate);
        } else {
          await fetchDesk(effectiveDate);
          if (onRefreshParent) await onRefreshParent();
        }
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleRegenerateSlip = async (category: SlipCategory) => {
    setBusyAction(`regen-${category}`);
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/regenerate-slip', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ dateKey: effectiveDate, category }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setNeedsPasscode(true);
        setFeedback(data.error || 'Admin passcode required.');
      } else if (!res.ok) {
        setNeedsPasscode(false);
        setFeedback(data.message || data.error || `Could not regenerate ${category}.`);
      } else {
        setNeedsPasscode(false);
        setFeedback(data.message || `Regenerating ${category}...`);
        if (data.queued && data.job?.id) {
          setActiveDeskJob(data.job);
          await pollJobUntilDone(data.job.id, effectiveDate);
        } else {
          await fetchDesk(effectiveDate);
        }
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshOdds = async () => {
    setBusyAction('refresh');
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/refresh-odds', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ dateKey: effectiveDate }),
      });
      const data = await res.json();
      if (res.status === 401) setNeedsPasscode(true);
      else setNeedsPasscode(false);
      setFeedback(data.message || data.error || 'Odds refreshed.');
      await fetchDesk(effectiveDate);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetryCode = async (slipId: string) => {
    setBusyAction(`code-${slipId}`);
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/retry-code', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ slipId }),
      });
      const data = await res.json();
      if (res.status === 401) setNeedsPasscode(true);
      else setNeedsPasscode(false);
      setFeedback(data.message || data.error || 'Code generation retried.');
      await fetchDesk(effectiveDate);
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyCode = async (code: string, slipId: string) => {
    setBusyAction(`verify-${slipId}`);
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/verify-code', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ code, slipId }),
      });
      const data = await res.json();
      if (res.status === 401) setNeedsPasscode(true);
      else setNeedsPasscode(false);
      setFeedback(data.message || data.error || 'Verification complete.');
      await fetchDesk(effectiveDate);
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyAllHistoryCodes = async () => {
    setBusyAction('verify-history-codes');
    setFeedback(null);
    setHistoryFeedback(null);
    try {
      const res = await fetch('/api/sportybet/history/verify', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ triggerResultsCheck: true }),
      });
      const data = await res.json();
      if (res.status === 401) {
        const msg =
          data.error ||
          'Admin passcode required to verify all booking codes. Enter the passcode at the top of SportyBet Desk.';
        setNeedsPasscode(true);
        setFeedback(msg);
        setHistoryFeedback({ tone: 'warn', text: msg });
      } else if (!res.ok) {
        const msg = data.error || data.message || 'Could not verify booking codes.';
        setNeedsPasscode(false);
        setFeedback(msg);
        setHistoryFeedback({ tone: 'warn', text: msg });
      } else {
        const msg = data.message || 'Verified all SportyBet booking codes.';
        setNeedsPasscode(false);
        if (data.history) {
          setHistoryData(data.history as SportyBetHistoryResponse);
        }
        setFeedback(msg);
        setHistoryFeedback({ tone: 'ok', text: msg });
        await fetchDesk(effectiveDate);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleEvaluateStage4 = async () => {
    setBusyAction('stage4-evaluate');
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/evaluate', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ dateKey: effectiveDate }),
      });
      const data = await res.json();
      if (res.status === 401) setNeedsPasscode(true);
      else setNeedsPasscode(false);
      setFeedback(data.message || data.error || 'Stage 4 evaluation complete.');
      await fetchDesk(effectiveDate);
    } finally {
      setBusyAction(null);
    }
  };

  const handleBuildStage4Tickets = async () => {
    setBusyAction('stage4-build');
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/build', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ dateKey: effectiveDate }),
      });
      const data = await res.json();
      if (res.status === 401) setNeedsPasscode(true);
      else setNeedsPasscode(false);
      setFeedback(data.message || data.error || 'Stage 4 multi-sport tickets built.');
      await fetchDesk(effectiveDate);
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveStage4Ticket = async (ticketId: string, approvalStatus: SportyBetApprovalStatus) => {
    setBusyAction(`s4-approve-${ticketId}`);
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/approve-ticket', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ ticketId, approvalStatus }),
      });
      const data = await res.json();
      if (res.status === 401) setNeedsPasscode(true);
      else setNeedsPasscode(false);
      setFeedback(data.message || data.error || 'Ticket approval updated.');
      await fetchDesk(effectiveDate);
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateStage4Code = async (ticketId: string) => {
    setBusyAction(`s4-code-${ticketId}`);
    setFeedback(null);
    try {
      const res = await fetch('/api/sportybet/generate-code', {
        method: 'POST',
        headers: buildAdminHeaders(),
        body: JSON.stringify({ ticketId }),
      });
      const data = await res.json();
      if (res.status === 401) setNeedsPasscode(true);
      else setNeedsPasscode(false);
      setFeedback(data.message || data.error || 'Stage 4 booking code checked.');
      await fetchDesk(effectiveDate);
    } finally {
      setBusyAction(null);
    }
  };

  const evalByPredId = useMemo(() => {
    const m = new Map<string, NonNullable<SportyBetDeskResponse['candidateEvaluations']>[number]>();
    for (const ev of deskData?.candidateEvaluations ?? []) {
      m.set(ev.predictionId, ev);
    }
    return m;
  }, [deskData?.candidateEvaluations]);

  const boundApprovalsMap = deskData?.boundApprovals ?? {};
  const stage4Tickets = deskData?.stage4Tickets ?? [];
  const profileTickets: Stage4Ticket[] = stage4Tickets.filter(
    (t) => t.riskProfile === selectedRiskProfile
  );

  const slips = deskData?.slips ?? [];
  const filteredSlips =
    activeTab === 'ALL' ? slips : slips.filter((s) => s.category === activeTab);

  return (
    <div className="space-y-6">
      {/* SportyBet Desk Masthead */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <p className="text-xs font-semibold tracking-wider text-emerald-700 dark:text-emerald-400">
              BETPULSE SPORTYBET BETTING DESK · NIGERIA LIVE VERIFICATION
            </p>
            <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              BETPULSE SPORTYBET BETTING DESK — {formatBannerDisplayDate(deskData?.displayDate || 'TODAY')}
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400 max-w-3xl">
              Step 1 verifies model-qualified picks (<strong>VERY STRONG, STRONG, MODERATE</strong>) against live SportyBet Nigeria odds and re-checks value at SportyBet prices. Step 2 automatically builds Stage 4 tickets and mints shareable booking codes for positive-EV qualified selections when the live probe is verified (<strong>HIGH RISK</strong>, <strong>SOURCE ONLY</strong>, and <strong>REJECTED</strong> are excluded). Manual approval and rejection overrides remain available below.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {availableDates.length > 0 && (
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
                <Calendar className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                <select
                  aria-label="Select SportyBet Desk edition date"
                  value={effectiveDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  {Array.from(new Set([lagosDateKey, ...availableDates].filter(Boolean))).map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleVerifyCandidates()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{busyAction === 'verify-candidates' ? 'Checking Odds...' : '1. Verify Candidates'}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null || slips.length === 0}
              onClick={handleRefreshOdds}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busyAction === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh Slip Odds</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null || approvedCount === 0}
              onClick={() => void handleGenerateAll()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>
                {busyAction === 'generate'
                  ? 'Building Approved Slips...'
                  : `2. Build Approved Slips (${approvedCount})`}
              </span>
            </button>
          </div>
        </div>

        {/* Verification & Approval Summary Metrics */}
        <div className="mt-6 pt-5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-6 gap-4">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Candidates Checked</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
              {deskData?.summary.totalChecked ?? 0}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Verified on SportyBet</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
              {deskData?.summary.verifiedCount ?? 0}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">User Approved</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-sky-700 dark:text-sky-400">
              {approvedCount}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Unavailable / Unmatched</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-amber-700 dark:text-amber-400">
              {deskData?.summary.unavailableCount ?? 0}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Max Odds Pick Cap</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
              {deskData?.summary.maxSelectionsCap ?? 12}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Last Verified (WAT)</div>
            <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">
              {deskData?.summary.lastVerifiedAt
                ? formatIsoTimestamp(deskData.summary.lastVerifiedAt)
                : 'Not verified'}
            </div>
          </div>
        </div>

        {activeDeskJob && (
          <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 text-xs text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-100">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">
                {activeDeskJob.jobType}: {activeDeskJob.currentStage}
              </span>
              <span className="font-mono tabular-nums">{activeDeskJob.progressPercent}%</span>
            </div>
            {activeDeskJob.checkpoint?.message && (
              <p className="mt-0.5 text-emerald-800 dark:text-emerald-300">{activeDeskJob.checkpoint.message}</p>
            )}
          </div>
        )}

        {feedback && (
          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>{feedback}</span>
            {needsPasscode && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const cleaned = passcodeInput.trim();
                  if (!cleaned) return;
                  setStoredAdminPasscode(cleaned);
                  setNeedsPasscode(false);
                  setFeedback('Admin passcode saved for this session. You can now retry your action.');
                }}
                className="flex items-center gap-2 shrink-0"
              >
                <input
                  type="password"
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder="Enter admin passcode"
                  aria-label="Admin passcode"
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-white"
                />
                <button
                  type="submit"
                  className="rounded-md bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white dark:bg-emerald-700 cursor-pointer"
                >
                  Save Passcode
                </button>
              </form>
            )}
          </div>
        )}

        {/* Model & Market Validation Registry Bar */}
        <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-3 text-slate-600 dark:text-slate-300">
            <span className="font-semibold text-slate-800 dark:text-slate-100">
              Policy: <span className="font-mono">{deskData?.activePolicyVersion ?? 'policy-v4.0.0'}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Validated Scopes:{' '}
              <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                {validationRows.filter((r) => r.status === 'VALIDATED' || r.status === 'PRODUCTION_READY').length}
              </span>
              /{validationRows.length} (Zero Negative EV · Honest Settlement Holds)
            </span>
          </div>
          <button
            type="button"
            data-testid="toggle-validation-registry-btn"
            onClick={() => setShowValidationDrawer((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {showValidationDrawer ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            <span>{showValidationDrawer ? 'Hide Validation Registry' : 'Model & Market Validation'}</span>
          </button>
        </div>

        {showValidationDrawer && validationRows.length > 0 && (
          <div
            data-testid="validation-registry-drawer"
            className="mt-3 overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700"
          >
            <table className="w-full min-w-[720px] text-left text-[11px]">
              <thead className="bg-slate-50 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                <tr>
                  <th className="px-3 py-2 font-medium whitespace-nowrap">Sport</th>
                  <th className="px-3 py-2 font-medium whitespace-nowrap">Competition Scope</th>
                  <th className="px-3 py-2 font-medium whitespace-nowrap">Market Family</th>
                  <th className="px-3 py-2 font-medium whitespace-nowrap">Status</th>
                  <th className="px-3 py-2 font-medium text-right whitespace-nowrap">n / Brier / ECE</th>
                  <th className="px-3 py-2 font-medium">Restriction / Settlement Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {validationRows.map((row) => (
                  <tr key={row.id}>
                    <td className="px-3 py-2 font-medium text-slate-900 dark:text-white whitespace-nowrap">{row.sport}</td>
                    <td className="px-3 py-2 text-slate-600 dark:text-slate-300 whitespace-nowrap">{row.competitionGroup}</td>
                    <td className="px-3 py-2 font-mono text-slate-800 dark:text-slate-200 whitespace-nowrap">{row.marketFamily}</td>
                    <td className="px-3 py-2 font-mono font-semibold whitespace-nowrap">
                      <span
                        className={
                          row.status === 'VALIDATED' || row.status === 'PRODUCTION_READY'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }
                      >
                        {row.status}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {row.sampleSize} / {row.brierScore !== null ? row.brierScore.toFixed(3) : '—'} /{' '}
                      {row.calibrationEce !== null ? row.calibrationEce.toFixed(3) : '—'}
                    </td>
                    <td className="px-3 py-2 text-slate-600 dark:text-slate-400">{row.missingEvidenceSummary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {deskData?.deskDiagnostics && (
        <section
          data-testid="desk-diagnostics-banner"
          className={`rounded-xl border px-5 py-3.5 text-xs ${
            deskData.deskDiagnostics.reasons.length > 0
              ? 'border-amber-200 bg-amber-50/70 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-100'
              : 'border-emerald-200 bg-emerald-50/50 text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/20 dark:text-emerald-100'
          }`}
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
            <span>
              Auto Codes:{' '}
              <strong>{deskData.deskDiagnostics.autoBookingCodesEnabled ? 'ON' : 'OFF'}</strong>
            </span>
            <span>
              Probe:{' '}
              <strong>{deskData.deskDiagnostics.probeStatus}</strong>
            </span>
            <span>
              Breaker:{' '}
              <strong>{deskData.deskDiagnostics.circuitBreakerState}</strong>
            </span>
            <span>
              Qualified Picks:{' '}
              <strong>{deskData.deskDiagnostics.qualifiedCandidatesCount}</strong>
            </span>
            <span>
              Tickets / Codes:{' '}
              <strong>
                {deskData.deskDiagnostics.activeTicketsCount} / {deskData.deskDiagnostics.mintedCodesCount}
              </strong>
            </span>
          </div>
          {deskData.deskDiagnostics.reasons.length > 0 && (
            <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs">
              {deskData.deskDiagnostics.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          )}
          {deskData.deskDiagnostics.blockedReadiness &&
            deskData.deskDiagnostics.blockedReadiness.length > 0 && (
              <div
                data-testid="desk-blocked-readiness"
                className="mt-3 overflow-x-auto rounded-lg border border-slate-200/80 bg-white/90 dark:border-slate-700/80 dark:bg-slate-900/80"
              >
                <div className="border-b border-slate-200/80 px-3 py-1.5 text-[11px] font-semibold text-slate-700 dark:border-slate-700/80 dark:text-slate-200">
                  Blocked Sports &amp; Markets — Settled Readiness (min 25 settled for source-calibrated Tier B)
                </div>
                <table className="w-full text-left text-[11px]">
                  <thead className="border-b border-slate-200/70 bg-slate-50/80 text-slate-600 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-300">
                    <tr>
                      <th className="px-3 py-1.5 font-medium">Sport</th>
                      <th className="px-3 py-1.5 font-medium">Market</th>
                      <th className="px-3 py-1.5 font-medium text-right">Today</th>
                      <th className="px-3 py-1.5 font-medium text-right">Settled</th>
                      <th className="px-3 py-1.5 font-medium">Missing Piece</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {deskData.deskDiagnostics.blockedReadiness.slice(0, 12).map((row) => (
                      <tr
                        key={`${row.sport}::${row.marketFamily}`}
                        className="text-slate-700 dark:text-slate-300"
                      >
                        <td className="px-3 py-1.5 font-medium text-slate-900 dark:text-white">
                          {row.sport}
                        </td>
                        <td className="px-3 py-1.5">{row.marketFamily}</td>
                        <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                          {row.candidateCount}
                        </td>
                        <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                          {row.progressLabel}
                        </td>
                        <td className="px-3 py-1.5 text-slate-600 dark:text-slate-400">
                          {row.missingPieceSummary}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </section>
      )}

      {/* Stage 4 Multi-Sport Ticket Builder Matrix (3 Risk Profiles x 4 Target Tiers) */}
      <section
        data-testid="stage4-ticket-builder"
        className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden"
      >
        <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Multi-Sport Ticket Matrix ({STAGE4_RISK_TABS.find((t) => t.id === selectedRiskProfile)?.label})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Evidence-based multi-sport tickets ranked strictly on conservative EV, calibrated joint probability, and correlation haircuts — never Football-biased or padded with weak legs.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="stage4-evaluate-btn"
              disabled={busyAction !== null}
              onClick={() => void handleEvaluateStage4()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>{busyAction === 'stage4-evaluate' ? 'Evaluating...' : 'Evaluate Pool'}</span>
            </button>
            <button
              type="button"
              data-testid="stage4-build-btn"
              disabled={busyAction !== null || verifiedCandidates.length === 0}
              onClick={() => void handleBuildStage4Tickets()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-emerald-700 dark:hover:bg-emerald-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>{busyAction === 'stage4-build' ? 'Building Matrix...' : 'Build 3×4 Ticket Matrix'}</span>
            </button>
          </div>
        </div>

        {/* Risk Profile Selector Tabs */}
        <div className="border-b border-slate-100 px-5 py-2.5 dark:border-slate-800 flex flex-wrap items-center gap-2">
          {STAGE4_RISK_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`risk-tab-${tab.id}`}
              onClick={() => setSelectedRiskProfile(tab.id)}
              className={`rounded-lg px-3 py-1.5 text-left text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selectedRiskProfile === tab.id
                  ? 'bg-slate-900 text-white dark:bg-emerald-700'
                  : 'border border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <span className="font-semibold">{tab.label}</span>
              <span className="ml-2 text-[11px] opacity-80">{tab.floor}</span>
            </button>
          ))}
        </div>

        {profileTickets.length === 0 ? (
          <div className="px-5 py-6 text-xs text-slate-500 dark:text-slate-400">
            No multi-sport Stage 4 tickets persisted for {effectiveDate} yet. Verify candidates on SportyBet Nigeria and click <strong>Build 3×4 Ticket Matrix</strong> to generate explainable tickets across all risk profiles.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 p-5">
            {profileTickets.map((t) => {
              const isExpanded = Boolean(expandedTicketIds[t.id]);
              return (
                <article
                  key={t.id}
                  data-testid={`stage4-ticket-${t.riskProfile}-${t.targetTier}`}
                  className="rounded-lg border border-slate-200 bg-slate-50/50 dark:border-slate-700 dark:bg-slate-800/40 flex flex-col justify-between overflow-hidden"
                >
                  <div>
                    <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {STAGE4_TIER_LABELS[t.targetTier]} · v{t.version}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs">
                          <span
                            className={`font-semibold ${
                              t.status === 'READY'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : t.status === 'SHORTFALL' || t.status === 'PARTIAL'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {t.status}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                            {t.combinedOdds > 0 ? `${t.combinedOdds.toFixed(2)}x` : '—'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {t.legs.length} leg(s)
                          </span>
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
                        <div>
                          pJoint: <strong className="text-slate-900 dark:text-white">{(t.pJoint * 100).toFixed(1)}%</strong>{' '}
                          <span className="text-slate-400">(pNaive {(t.pNaive * 100).toFixed(1)}% · {t.correlationHaircut.toFixed(2)}x)</span>
                        </div>
                        <div className={t.expectedValue >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}>
                          EV: {t.expectedValue >= 0 ? '+' : ''}
                          {(t.expectedValue * 100).toFixed(1)}%
                        </div>
                      </div>
                    </div>

                    {t.shortfallReason && (
                      <div className="mx-4 mt-3 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                        <AlertTriangle className="inline h-3.5 w-3.5 mr-1 -mt-0.5" aria-hidden="true" />
                        {t.shortfallReason}
                      </div>
                    )}

                    <div className="px-4 py-3 space-y-2">
                      {t.legs.length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400">{t.explanation}</p>
                      ) : (
                        t.legs.map((leg) => (
                          <div
                            key={leg.id}
                            className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                  #{leg.legOrder} · <strong className="text-slate-700 dark:text-slate-200">{leg.sport}</strong> · {leg.competition} · {leg.startTime} WAT
                                </div>
                                <div className="font-semibold text-slate-900 dark:text-white">{leg.fixture}</div>
                                <div className="text-slate-700 dark:text-slate-300">
                                  {leg.market}: <strong>{leg.selection}</strong>
                                </div>
                              </div>
                              <div className="text-right font-mono tabular-nums shrink-0">
                                <div className="font-bold text-emerald-700 dark:text-emerald-400">{leg.odds.toFixed(2)}</div>
                                <div className="text-[11px] text-slate-500">
                                  pRaw {(leg.pRaw * 100).toFixed(0)}% → pCons {(leg.pCons * 100).toFixed(0)}%
                                </div>
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  {/* Ticket Actions & Explainability Footer */}
                  <div className="border-t border-slate-200 px-4 py-2.5 dark:border-slate-700 flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          Approval:{' '}
                          <strong
                            className={
                              t.approvalStatus === 'APPROVED'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }
                          >
                            {t.approvalStatus ?? 'PENDING'}
                          </strong>
                        </span>
                        {t.bookingCode && (
                          <>
                            <span className="font-mono font-bold text-slate-900 dark:text-white ml-2">
                              {t.bookingCode}
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText(t.bookingCode ?? '');
                                  setCopiedTicketId(t.id);
                                  setTimeout(() => setCopiedTicketId(null), 1500);
                                } catch {
                                  // ignore
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 px-1.5 py-0.5 text-[11px] text-slate-700 dark:border-slate-600 dark:text-slate-300 cursor-pointer"
                            >
                              {copiedTicketId === t.id ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                              <span>{copiedTicketId === t.id ? 'Copied' : 'Copy'}</span>
                            </button>
                            {t.shareUrl && (
                              <a
                                href={t.shareUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                              >
                                <ExternalLink className="h-3 w-3" />
                                <span>Load</span>
                              </a>
                            )}
                          </>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {t.legs.length > 0 && t.approvalStatus !== 'APPROVED' && (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => void handleApproveStage4Ticket(t.id, 'APPROVED')}
                            className="rounded-md bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Approve Ticket
                          </button>
                        )}
                        {t.legs.length > 0 && t.approvalStatus === 'APPROVED' && (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => void handleGenerateStage4Code(t.id)}
                            className="rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-emerald-700 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {busyAction === `s4-code-${t.id}` ? 'Minting...' : 'Generate Code'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedTicketIds((prev) => ({ ...prev, [t.id]: !prev[t.id] }))
                          }
                          className="rounded-md border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {isExpanded
                            ? 'Hide Audit'
                            : `Explain & Rejected (${t.rejectedAlternatives.length})`}
                        </button>
                      </div>
                    </div>

                    {t.bookingCodeError && (
                      <p className="text-[11px] text-rose-700 dark:text-rose-400">{t.bookingCodeError}</p>
                    )}

                    {isExpanded && (
                      <div className="mt-1 pt-2 border-t border-slate-200 dark:border-slate-700 space-y-2 text-[11px] text-slate-600 dark:text-slate-300">
                        <p>{t.explanation}</p>
                        {t.rejectedAlternatives.length > 0 && (
                          <div className="space-y-1">
                            <div className="font-semibold text-slate-800 dark:text-slate-200">
                              Rejected / Outscored Alternatives:
                            </div>
                            {t.rejectedAlternatives.slice(0, 6).map((alt) => (
                              <div key={alt.id} className="rounded bg-white px-2.5 py-1.5 border border-slate-200 dark:bg-slate-900 dark:border-slate-700">
                                <span className="font-mono font-semibold text-amber-700 dark:text-amber-400">
                                  [{alt.disposition}]
                                </span>{' '}
                                <strong>{alt.fixture}</strong> ({alt.sport} · {alt.market}): {alt.reasonText}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Candidate Verification & Explicit User Approval Queue */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Selection Approval Queue ({verifiedCandidates.length} verified on SportyBet Nigeria)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Positive-EV qualified selections enter automated Stage 4 tickets without mandatory approval when safety checks and the live SportyBet probe pass. Use these controls to inspect live EV or apply manual approval and rejection overrides.
            </p>
          </div>
          {verifiedCandidates.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => {
                  const approvable = verifiedCandidates
                    .filter((v) => {
                      const pred = predById.get(v.predictionId);
                      const evRec = evalByPredId.get(v.predictionId);
                      if (evRec) return evRec.disposition === 'RETAINED' && (evRec.evCons ?? -1) >= 0;
                      if (!pred || pred.decision !== 'PUBLISHED') return false;
                      if (v.sportybetOdds === null) return false;
                      const pRaw = pred.estimatedProbability;
                      const liveEvCons = pRaw * v.sportybetOdds - 1;
                      return pRaw >= 0.56 && liveEvCons >= 0;
                    })
                    .map((v) => ({ predictionId: v.predictionId, approvalStatus: 'APPROVED' as const }));
                  void handleSetApproval(approvable);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-emerald-700 dark:hover:bg-emerald-800 cursor-pointer"
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Approve All Positive-EV Picks</span>
              </button>
              {approvedCount > 0 && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void handleSetApproval(
                      verifiedCandidates.map((v) => ({
                        predictionId: v.predictionId,
                        approvalStatus: 'PENDING' as const,
                      }))
                    )
                  }
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Reset Approvals
                </button>
              )}
            </div>
          )}
        </div>

        {verifiedCandidates.length === 0 ? (
          <div className="px-5 py-6 text-xs text-slate-500 dark:text-slate-400">
            No SportyBet-verified candidates loaded yet for {effectiveDate}. Click <strong>1. Verify Candidates</strong> above to check qualified picks against live SportyBet Nigeria markets.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[380px]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-300">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Fixture &amp; Sport</th>
                  <th className="px-3 py-2.5 font-medium">Market / Pick</th>
                  <th className="px-3 py-2.5 font-medium">Tier / pRaw → pCons</th>
                  <th className="px-3 py-2.5 font-medium text-right">DQ %</th>
                  <th className="px-3 py-2.5 font-medium text-right">Source Odds</th>
                  <th className="px-3 py-2.5 font-medium text-right">SportyBet Live</th>
                  <th className="px-3 py-2.5 font-medium text-right">Live EV</th>
                  <th className="px-3 py-2.5 font-medium">Binding / Approval</th>
                  <th className="px-4 py-2.5 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {verifiedCandidates.map((v) => {
                  const pred = predById.get(v.predictionId);
                  const evRec = evalByPredId.get(v.predictionId);
                  const boundApp = boundApprovalsMap[v.predictionId];
                  const currentApproval =
                    boundApp?.approvalStatus ?? approvalsMap[v.predictionId]?.approvalStatus ?? 'PENDING';
                  const pConsVal = evRec?.pCons ?? pred?.estimatedProbability ?? null;
                  const liveEv =
                    evRec?.evCons ??
                    (pred && v.sportybetOdds !== null
                      ? pred.estimatedProbability * v.sportybetOdds - 1
                      : null);
                  const conf = pred ? getConfidenceStyle(pred.confidence) : null;
                  return (
                    <tr key={v.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900 dark:text-white">{v.fixture}</div>
                        <div className="text-[11px] text-slate-500">
                          {v.sport} · {v.competition} · {v.sportybetStartTime ?? v.startTime} WAT
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-800 dark:text-slate-200">
                          {v.market}: {v.selection}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          SB: {v.sportybetMarketDesc} ({v.sportybetOutcomeDesc})
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        {conf && <div className={`font-semibold ${conf.textClass}`}>{conf.shortLabel}</div>}
                        <div className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {pred ? formatPercent(pred.estimatedProbability) : '—'}
                          {pConsVal !== null ? ` → ${formatPercent(pConsVal)}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {evRec ? `${Math.round(evRec.dataQualityScore * 100)}%` : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {formatOdds(v.sourceOdds)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold">
                        <span>{formatOdds(v.sportybetOdds)}</span>
                        {v.oddsDeltaPercent !== null && (
                          <span
                            className={`ml-1 text-[11px] ${
                              v.oddsDeltaPercent >= 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            ({v.oddsDeltaPercent >= 0 ? '+' : ''}
                            {v.oddsDeltaPercent.toFixed(1)}%)
                          </span>
                        )}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-mono tabular-nums font-semibold ${
                          liveEv === null
                            ? 'text-slate-400'
                            : liveEv >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {formatEv(liveEv)}
                      </td>
                      <td className="px-3 py-2.5 font-mono">
                        <div
                          className={`font-semibold ${
                            currentApproval === 'APPROVED'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : currentApproval === 'REJECTED'
                                ? 'text-rose-700 dark:text-rose-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {currentApproval}
                        </div>
                        {boundApp?.oddsSnapshotId && (
                          <div className="text-[10px] text-slate-400">
                            r{boundApp.predictionRevision} · {boundApp.oddsSnapshotId.slice(0, 8)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyAction !== null || currentApproval === 'APPROVED'}
                            onClick={() =>
                              void handleSetApproval([
                                { predictionId: v.predictionId, approvalStatus: 'APPROVED' },
                              ])
                            }
                            className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 cursor-pointer"
                          >
                            <Check className="h-3 w-3" aria-hidden="true" />
                            <span>Approve</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyAction !== null || currentApproval === 'REJECTED'}
                            onClick={() =>
                              void handleSetApproval([
                                { predictionId: v.predictionId, approvalStatus: 'REJECTED' },
                              ])
                            }
                            className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300 cursor-pointer"
                          >
                            <XCircle className="h-3 w-3" aria-hidden="true" />
                            <span>Reject</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {(deskData?.unavailableVerifications.length ?? 0) > 0 && (
          <div className="border-t border-slate-100 px-5 py-2.5 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setShowUnavailable((s) => !s)}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white cursor-pointer"
            >
              {showUnavailable ? 'Hide' : 'Show'} {deskData?.unavailableVerifications.length} excluded/unavailable SportyBet checks
            </button>
            {showUnavailable && (
              <div className="mt-2 space-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                {deskData?.unavailableVerifications.slice(0, 20).map((u) => (
                  <div key={u.id}>
                    <strong>{u.fixture}</strong> ({u.market}: {u.selection}) —{' '}
                    <span className="font-mono">{u.availabilityStatus}</span>: {u.notes}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <Stage4TicketsPanel
        dateKey={effectiveDate || lagosDateKey}
        stage4Tickets={stage4Tickets}
      />

      {/* 5-Section Category Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white p-1.5 dark:border-slate-800 dark:bg-slate-900">
        {CATEGORY_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`rounded-lg px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              activeTab === t.id
                ? 'bg-slate-900 text-white dark:bg-emerald-700'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Slips Rendering */}
      {loading ? (
        <div className="space-y-4">
          {[1, 2].map((i) => (
            <div
              key={i}
              className="h-48 animate-pulse rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
            />
          ))}
        </div>
      ) : slips.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
            {isPipelineRunning
              ? `Scanning Predictions for ${deskData?.displayDate || effectiveDate}...`
              : `No Approved SportyBet Slips Built for ${deskData?.displayDate || effectiveDate}`}
          </h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 max-w-xl mx-auto">
            {verifiedCandidates.length === 0
              ? 'First click Verify Candidates above to match qualified predictions against live SportyBet Nigeria markets.'
              : approvedCount === 0
                ? `${verifiedCandidates.length} candidate(s) are verified on SportyBet Nigeria. Approve the selections you want in the queue above, then build slips.`
                : `${approvedCount} selection(s) are user-approved. Click below to re-check live SportyBet prices and build slips.`}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {verifiedCandidates.length === 0 ? (
              <button
                type="button"
                disabled={busyAction !== null || isPipelineRunning}
                onClick={() => void handleVerifyCandidates()}
                className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
              >
                <span>Verify Candidates on SportyBet</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null || isPipelineRunning || approvedCount === 0}
                onClick={() => void handleGenerateAll()}
                className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
              >
                <span>
                  {busyAction === 'generate'
                    ? 'Building Approved Slips...'
                    : `Build Slips from ${approvedCount} Approved Picks`}
                </span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {filteredSlips.map((slip) => (
            <SlipCard
              key={slip.id}
              slip={slip}
              historyForCategory={(deskData?.versionHistory ?? []).filter(
                (h) => h.category === slip.category
              )}
              onRegenerateSlip={handleRegenerateSlip}
              onRefreshOdds={handleRefreshOdds}
              onRetryCode={handleRetryCode}
              onVerifyCode={handleVerifyCode}
              busyAction={busyAction}
            />
          ))}
        </div>
      )}

      {/* Permanent Cross-Date Ticket & Booking Code History */}
      <section
        data-testid="sportybet-ticket-history"
        className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Permanent SportyBet Codes History
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Every generated SportyBet booking code is permanently archived and verified automatically after each scan, build, and match completion. Statuses are strictly Won, Lost, or Pending.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            {historyData && (
              <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
                <span>Total: {historyData.totals.totalTickets}</span>
                <span className="text-emerald-700 dark:text-emerald-400">🟢 Won: {historyData.totals.won}</span>
                <span className="text-rose-700 dark:text-rose-400">🔴 Lost: {historyData.totals.lost}</span>
                <span className="text-amber-700 dark:text-amber-300">🟡 Pending: {historyData.totals.pending}</span>
              </div>
            )}
            <button
              type="button"
              data-testid="verify-all-codes-btn"
              disabled={busyAction !== null}
              onClick={() => void handleVerifyAllHistoryCodes()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{busyAction === 'verify-history-codes' ? 'Verifying Codes...' : 'Verify All Codes'}</span>
            </button>
          </div>
        </div>

        {historyFeedback && (
          <div
            data-testid="history-verify-feedback"
            className={`border-b px-5 py-2.5 text-xs ${
              historyFeedback.tone === 'ok'
                ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300'
                : 'border-amber-200 bg-amber-50/80 text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300'
            }`}
          >
            {historyFeedback.text}
          </div>
        )}

        <div className="overflow-x-auto max-h-[520px]">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-300">
              <tr>
                <th className="px-4 py-2.5 font-medium">Date</th>
                <th className="px-3 py-2.5 font-medium">Category</th>
                <th className="px-3 py-2.5 font-medium">Booking Code</th>
                <th className="px-3 py-2.5 font-medium">Status</th>
                <th className="px-3 py-2.5 font-medium text-right">Odds (Adj)</th>
                <th className="px-3 py-2.5 font-medium text-right">Legs (W/L/V/P)</th>
                <th className="px-4 py-2.5 font-medium">Verification &amp; Leg Breakdown</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {!historyData || historyData.slips.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    No SportyBet codes archived yet.
                  </td>
                </tr>
              ) : (
                historyData.slips.map((t) => {
                  const strictStatus = normalizeCodeOutcomeStatus(t.settlementStatus);
                  const w = t.selections.filter((s) => s.legStatus === 'WON').length;
                  const l = t.selections.filter((s) => s.legStatus === 'LOST').length;
                  const v = t.selections.filter(
                    (s) => s.legStatus === 'VOID' || s.legStatus === 'POSTPONED' || s.legStatus === 'ABANDONED'
                  ).length;
                  const p = t.selections.filter(
                    (s) => s.legStatus === 'PENDING' || s.legStatus === 'RESULT UNCONFIRMED'
                  ).length;
                  const lostNames = t.selections
                    .filter((s) => s.legStatus === 'LOST')
                    .map((s) => s.fixture);
                  return (
                    <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2.5 font-mono whitespace-nowrap">{t.dateKey}</td>
                      <td className="px-3 py-2.5 font-medium">
                        {t.categoryLabel} <span className="text-slate-400 font-mono">v{t.version}</span>
                      </td>
                      <td className="px-3 py-2.5 font-mono font-semibold whitespace-nowrap">
                        <div>{t.bookingCode ?? '—'}</div>
                        {t.bookingCode && (
                          <div className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
                            {t.bookingCodeStatus}
                          </div>
                        )}
                      </td>
                      <td className={`px-3 py-2.5 font-semibold whitespace-nowrap ${getTicketStatusColorClass(strictStatus)}`}>
                        {formatTicketStatusIndicator(strictStatus)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        {t.combinedOdds > 0 ? t.combinedOdds.toFixed(2) : '—'}
                        {t.effectiveSettledOdds != null &&
                        t.combinedOdds > 0 &&
                        Math.abs(t.effectiveSettledOdds - t.combinedOdds) > 0.01
                          ? ` (${t.effectiveSettledOdds.toFixed(2)})`
                          : ''}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        {t.selections.length} ({w}/{l}/{v}/{p})
                      </td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                        <div>
                          {strictStatus !== 'PENDING' && t.settledAt
                            ? `Settled: ${formatIsoTimestamp(t.settledAt)}`
                            : `Last verified: ${formatIsoTimestamp(t.lastVerifiedAt)}`}
                        </div>
                        {lostNames.length > 0 && (
                          <div className="text-[11px] text-rose-700 dark:text-rose-400">
                            Lost: {lostNames.join(', ')}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
