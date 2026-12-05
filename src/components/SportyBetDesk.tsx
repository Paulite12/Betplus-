import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type {
  SlipCategory,
  SportyBetDeskResponse,
  SportyBetHistoryResponse,
  SportyBetSlip,
} from '../types/prediction';
import {
  formatBannerDisplayDate,
  formatIsoTimestamp,
  formatOdds,
  formatPercent,
  formatTicketStatusIndicator,
  getConfidenceStyle,
  getTicketStatusColorClass,
} from '../utils/formatters';
import {
  buildAdminHeaders,
  getStoredAdminPasscode,
  setStoredAdminPasscode,
} from '../utils/adminAuth';

interface SportyBetDeskProps {
  lagosDateKey: string;
  isPipelineRunning?: boolean;
  onRefreshParent?: () => Promise<void>;
}

const CATEGORY_TABS: Array<{ id: 'ALL' | SlipCategory; label: string }> = [
  { id: 'ALL', label: 'All 5 Slips' },
  { id: 'BEST_SELECTIONS', label: 'Best Selections' },
  { id: 'TWO_ODDS', label: '2 Odds' },
  { id: 'THREE_TO_SEVEN_ODDS', label: '3–7 Odds' },
  { id: 'TEN_ODDS', label: '10 Odds' },
  { id: 'MAXIMUM_ODDS', label: 'Maximum Odds' },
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
  const [historyData, setHistoryData] = useState<SportyBetHistoryResponse | null>(null);
  const [activeTab, setActiveTab] = useState<'ALL' | SlipCategory>('ALL');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [needsPasscode, setNeedsPasscode] = useState(false);
  const [passcodeInput, setPasscodeInput] = useState(() => getStoredAdminPasscode());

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
        const res = await fetch(`/api/sportybet/desk/${target}`);
        if (res.ok) {
          const data = (await res.json()) as SportyBetDeskResponse;
          setDeskData(data);
        }
        await fetchHistory();
      } finally {
        setLoading(false);
      }
    },
    [fetchHistory]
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
      if (res.status === 401) setNeedsPasscode(true);
      else setNeedsPasscode(false);
      setFeedback(data.message || data.error || 'SportyBet desk generation finished.');
      await fetchDesk(effectiveDate);
      if (onRefreshParent) await onRefreshParent();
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
      if (res.status === 401) setNeedsPasscode(true);
      else setNeedsPasscode(false);
      setFeedback(data.message || data.error || `Regenerated ${category}.`);
      await fetchDesk(effectiveDate);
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
              Independently verifies BetPulse predictions against live SportyBet Nigeria fixtures, markets, and decimal odds before building five risk-tiered slips and genuine shareable booking codes. Eligible tiers: <strong>VERY STRONG, STRONG, and MODERATE</strong> verified selections only (<strong>HIGH RISK</strong> and <strong>REJECTED</strong> are strictly excluded).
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
              onClick={handleRefreshOdds}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busyAction === 'refresh' ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh SportyBet Odds</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleGenerateAll()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>{busyAction === 'generate' ? 'Building 5 Slips...' : 'Regenerate All 5 Slips'}</span>
            </button>
          </div>
        </div>

        {/* Verification Summary Metrics */}
        <div className="mt-6 pt-5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-5 gap-4">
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
      </section>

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
              ? `Building SportyBet Slips for ${deskData?.displayDate || effectiveDate}...`
              : `No SportyBet Slips Built for ${deskData?.displayDate || effectiveDate}`}
          </h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 max-w-xl mx-auto">
            {isPipelineRunning
              ? 'The daily scan is currently running and verifying SportyBet Nigeria markets. Slips will appear here automatically.'
              : "Click below to verify today's BetPulse predictions against live SportyBet Nigeria markets and generate all five betting combinations with booking codes."}
          </p>
          <button
            type="button"
            disabled={busyAction !== null || isPipelineRunning}
            onClick={() => void handleGenerateAll()}
            className="mt-5 inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
          >
            <span>
              {busyAction === 'generate' || isPipelineRunning
                ? 'Building 5 Slips...'
                : 'Generate All 5 SportyBet Slips'}
            </span>
          </button>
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
        <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Permanent SportyBet Ticket &amp; Outcome History
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              All generated tickets and booking codes across all dates remain permanently archived for full Win / Loss auditing.
            </p>
          </div>
          {historyData && (
            <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
              <span>Total: {historyData.totals.totalTickets}</span>
              <span className="text-emerald-700 dark:text-emerald-400">🟢 Won: {historyData.totals.won}</span>
              <span className="text-rose-700 dark:text-rose-400">🔴 Lost: {historyData.totals.lost}</span>
              <span className="text-slate-500">⚪ Void: {historyData.totals.voided}</span>
              <span className="text-amber-700 dark:text-amber-300">
                🟡 Pending/Partial: {historyData.totals.pending + historyData.totals.partiallySettled}
              </span>
            </div>
          )}
        </div>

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
                <th className="px-4 py-2.5 font-medium">Settled / Leg Breakdown</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {!historyData || historyData.slips.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    No SportyBet tickets archived yet.
                  </td>
                </tr>
              ) : (
                historyData.slips.map((t) => {
                  const w = t.selections.filter((s) => s.legStatus === 'WON').length;
                  const l = t.selections.filter((s) => s.legStatus === 'LOST').length;
                  const v = t.selections.filter((s) => s.legStatus === 'VOID').length;
                  const p = t.selections.filter((s) => s.legStatus === 'PENDING').length;
                  const lostNames = t.selections
                    .filter((s) => s.legStatus === 'LOST')
                    .map((s) => s.fixture);
                  return (
                    <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2.5 font-mono whitespace-nowrap">{t.dateKey}</td>
                      <td className="px-3 py-2.5 font-medium">
                        {t.categoryLabel} <span className="text-slate-400 font-mono">v{t.version}</span>
                      </td>
                      <td className="px-3 py-2.5 font-mono font-semibold">
                        {t.bookingCode ?? '—'}
                      </td>
                      <td className={`px-3 py-2.5 font-semibold whitespace-nowrap ${getTicketStatusColorClass(t.settlementStatus)}`}>
                        {formatTicketStatusIndicator(t.settlementStatus)}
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
                          {t.settledAt ? `Settled: ${formatIsoTimestamp(t.settledAt)}` : 'Monitoring active legs'}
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
