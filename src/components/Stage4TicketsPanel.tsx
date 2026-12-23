import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, RotateCcw, SlidersHorizontal, Trash2, X } from 'lucide-react';
import type { RankedSingleCandidate, Stage4Ticket } from '../types/prediction';
import { formatEv, formatOdds, formatPercent } from '../utils/formatters';

interface CustomTicketLeg {
  id: string;
  predictionId: string;
  sport: string;
  competition: string;
  fixture: string;
  market: string;
  selection: string;
  odds: number;
  pCons: number;
  removed?: boolean;
  isActive?: boolean;
}

interface CustomTicketView {
  id: string;
  parentTicketId: string;
  version: number;
  status: string;
  mode: string;
  combinedOdds: number;
  pCons: number;
  evCons: number;
  pAllLose: number;
  uncertaintyLow: number;
  uncertaintyHigh: number;
  expiresAt: string;
  legs: CustomTicketLeg[];
}

interface SwapSuggestion {
  predictionId: string;
  fixture: string;
  sport: string;
  market: string;
  selection: string;
  odds: number;
  pCons: number;
  evCons: number;
}

interface ProbeSummary {
  ok: boolean;
  unofficialNotice?: string;
  probe?: {
    status: string;
    probedAt: string;
    summary?: string;
  };
}

interface Stage4TicketsPanelProps {
  dateKey: string;
  stage4Tickets: Stage4Ticket[];
}

export function Stage4TicketsPanel({ dateKey, stage4Tickets }: Stage4TicketsPanelProps) {
  const [singles, setSingles] = useState<RankedSingleCandidate[]>([]);
  const [singlesLoading, setSinglesLoading] = useState(false);
  const [probe, setProbe] = useState<ProbeSummary | null>(null);
  const [customTickets, setCustomTickets] = useState<CustomTicketView[]>([]);
  const [activeCustom, setActiveCustom] = useState<CustomTicketView | null>(null);
  const [swapSuggestions, setSwapSuggestions] = useState<SwapSuggestion[]>([]);
  const [swapTargetLegId, setSwapTargetLegId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'warn' | 'error'; text: string } | null>(null);

  const loadMeta = useCallback(async () => {
    setSinglesLoading(true);
    try {
      const [sRes, pRes, cRes] = await Promise.all([
        fetch(`/api/sportybet/ranked-singles?date=${encodeURIComponent(dateKey)}&limit=15`),
        fetch('/api/sportybet/probe'),
        fetch('/api/tickets/custom', { credentials: 'include' }),
      ]);
      if (sRes.ok) {
        const sj = (await sRes.json()) as { singles?: RankedSingleCandidate[] };
        setSingles(sj.singles ?? []);
      } else {
        setSingles([]);
      }
      if (pRes.ok) {
        const pj = (await pRes.json()) as ProbeSummary;
        setProbe(pj);
      }
      if (cRes.ok) {
        const cj = (await cRes.json()) as { tickets?: CustomTicketView[] };
        setCustomTickets(cj.tickets ?? []);
      }
    } catch {
      // keep existing UI state cleanly
    } finally {
      setSinglesLoading(false);
    }
  }, [dateKey]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  const openCustomTicket = async (customId: string) => {
    setBusy(`open:${customId}`);
    setNotice(null);
    try {
      const res = await fetch(`/api/tickets/custom/${encodeURIComponent(customId)}`, {
        credentials: 'include',
      });
      const json = (await res.json()) as {
        ok?: boolean;
        ticket?: CustomTicketView;
        suggestions?: SwapSuggestion[];
        error?: string;
      };
      if (!res.ok || !json.ticket) {
        setNotice({ tone: 'error', text: json.error || 'Could not load custom ticket.' });
        return;
      }
      setActiveCustom(json.ticket);
      setSwapSuggestions(json.suggestions ?? []);
      setSwapTargetLegId(null);
    } finally {
      setBusy(null);
    }
  };

  const handleCloneTicket = async (parentTicketId: string) => {
    setBusy(`clone:${parentTicketId}`);
    setNotice(null);
    try {
      const res = await fetch('/api/tickets/custom', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentTicketId }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        ticket?: CustomTicketView;
        suggestions?: SwapSuggestion[];
        error?: string;
      };
      if (!res.ok || !json.ticket) {
        setNotice({ tone: 'error', text: json.error || 'Failed to clone ticket for editing.' });
        return;
      }
      setActiveCustom(json.ticket);
      setSwapSuggestions(json.suggestions ?? []);
      setSwapTargetLegId(null);
      setNotice({
        tone: 'info',
        text: 'Cloned ticket into your private editing session. Original BetPulse ticket stays unchanged.',
      });
      await loadMeta();
    } finally {
      setBusy(null);
    }
  };

  const handleMutateCustom = async (
    action: 'REMOVE_LEG' | 'RESTORE_LEG' | 'SWAP_LEG',
    legId: string,
    replacementPredictionId?: string
  ) => {
    if (!activeCustom) return;
    setBusy(`${action}:${legId}`);
    setNotice(null);
    try {
      const res = await fetch(`/api/tickets/custom/${encodeURIComponent(activeCustom.id)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          version: activeCustom.version,
          legId,
          replacementPredictionId,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        ticket?: CustomTicketView;
        suggestions?: SwapSuggestion[];
        error?: string;
      };
      if (res.status === 409) {
        setNotice({
          tone: 'warn',
          text: 'Version conflict detected (409). Another tab updated this ticket—reload to sync.',
        });
        await openCustomTicket(activeCustom.id);
        return;
      }
      if (!res.ok || !json.ticket) {
        setNotice({ tone: 'error', text: json.error || `Could not apply ${action}.` });
        return;
      }
      setActiveCustom(json.ticket);
      if (json.suggestions) setSwapSuggestions(json.suggestions);
      setSwapTargetLegId(null);
      setNotice({
        tone: 'info',
        text:
          json.ticket.mode === 'SINGLE_FALLBACK'
            ? 'Updated to Single Fallback (1 active selection remaining).'
            : `Updated custom ticket (v${json.ticket.version}).`,
      });
    } finally {
      setBusy(null);
    }
  };

  const normalizedLegs = (activeCustom?.legs ?? []).map((l) => ({
    ...l,
    isRemoved: l.removed === true || l.isActive === false,
  }));

  return (
    <div className="space-y-6">
      {/* Unofficial Integration Notice */}
      <div className="rounded-xl border border-slate-200 bg-white px-5 py-3.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <strong className="font-semibold text-slate-900 dark:text-white">SportyBet Integration Notice:</strong>{' '}
          {probe?.unofficialNotice ||
            'Unofficial share-link verification only. BetPulse never logs into accounts, submits stakes, or places bets automatically.'}
        </div>
        <div className="font-mono tabular-nums whitespace-nowrap shrink-0 text-slate-500 dark:text-slate-400">
          Probe: {probe?.probe?.status ?? 'UNVERIFIED'}
        </div>
      </div>

      {/* Editable BetPulse Tickets Clone Strip (when tickets exist) */}
      {stage4Tickets.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Editable BetPulse Tickets
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Clone any generated ticket to remove, restore, or swap legs privately with instant probability recalculation.
              </p>
            </div>
            {customTickets.length > 0 && (
              <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                {customTickets.length} saved draft(s)
              </span>
            )}
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {stage4Tickets.map((t) => (
              <div
                key={t.id}
                className="px-5 py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">
                    {t.riskProfile.replace(/_/g, ' ')} · {t.targetTier.replace(/_/g, ' ')}
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {t.legs.length} legs · Odds {t.combinedOdds.toFixed(2)} · pCons {formatPercent(t.pCons ?? t.pJoint)} · EV {formatEv(t.evCons ?? t.expectedValue)} · {t.status}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleCloneTicket(t.id)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{busy === `clone:${t.id}` ? 'Cloning...' : 'Customize Copy'}</span>
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Custom Ticket Editor Drawer */}
      {activeCustom && (
        <section
          aria-label="Custom Ticket Editor"
          data-testid="custom-ticket-editor"
          className="rounded-xl border border-slate-300 bg-white dark:border-slate-700 dark:bg-slate-900 overflow-hidden"
        >
          <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Custom Ticket Editor (v{activeCustom.version})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Mode: {activeCustom.mode === 'SINGLE_FALLBACK' ? 'Single Fallback' : activeCustom.mode} · Status: {activeCustom.status}
              </p>
            </div>
            <button
              type="button"
              aria-label="Close custom ticket editor"
              onClick={() => setActiveCustom(null)}
              className="inline-flex items-center justify-center rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {notice && (
            <div
              className={`border-b border-slate-200 px-5 py-2.5 text-xs dark:border-slate-800 ${
                notice.tone === 'error'
                  ? 'bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300'
                  : notice.tone === 'warn'
                    ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                    : 'bg-slate-50 text-slate-700 dark:bg-slate-800/60 dark:text-slate-200'
              }`}
            >
              {notice.text}
            </div>
          )}

          {/* Live Recalculated Metrics Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 border-b border-slate-200 px-5 py-3.5 text-xs dark:border-slate-800">
            <div>
              <div className="text-slate-500 dark:text-slate-400">Combined Odds</div>
              <div className="font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-white">
                {activeCustom.combinedOdds.toFixed(2)}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Conservative Prob</div>
              <div className="font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-white">
                {formatPercent(activeCustom.pCons)}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Conservative EV</div>
              <div
                className={`font-mono text-base font-semibold tabular-nums ${
                  activeCustom.evCons >= 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-700 dark:text-rose-400'
                }`}
              >
                {formatEv(activeCustom.evCons)}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">P(All Lose)</div>
              <div className="font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-white">
                {formatPercent(activeCustom.pAllLose)}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Uncertainty Band</div>
              <div className="font-mono text-sm font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                {formatPercent(activeCustom.uncertaintyLow)} – {formatPercent(activeCustom.uncertaintyHigh)}
              </div>
            </div>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {normalizedLegs.map((leg) => (
              <div
                key={leg.id}
                className={`px-5 py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between ${
                  leg.isRemoved ? 'opacity-60 bg-slate-50 dark:bg-slate-800/30' : ''
                }`}
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 dark:text-white">
                    {leg.fixture} {leg.isRemoved ? '(Removed)' : ''}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    {leg.sport} · {leg.market}: {leg.selection} · {formatOdds(leg.odds)} · pCons {formatPercent(leg.pCons)}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {leg.isRemoved ? (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void handleMutateCustom('RESTORE_LEG', leg.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Restore</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => setSwapTargetLegId(swapTargetLegId === leg.id ? null : leg.id)}
                        className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 cursor-pointer"
                      >
                        Swap
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void handleMutateCustom('REMOVE_LEG', leg.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-800 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Remove</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>

          {swapTargetLegId && (
            <div className="border-t border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-800/40">
              <div className="text-xs font-semibold text-slate-900 dark:text-white mb-2">
                Verified Replacement Candidates
              </div>
              {swapSuggestions.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No eligible same-date replacement candidates available.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {swapSuggestions.slice(0, 6).map((s) => (
                    <div
                      key={s.predictionId}
                      className="flex items-center justify-between gap-3 text-xs border-b border-slate-200/70 pb-1.5 last:border-b-0 dark:border-slate-700/60"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-slate-900 dark:text-white">{s.fixture}</span>
                        <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                          {' '}· {s.market}: {s.selection} · {formatOdds(s.odds)} · EV {formatEv(s.evCons)}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void handleMutateCustom('SWAP_LEG', swapTargetLegId, s.predictionId)}
                        className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Use Pick
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="border-t border-slate-200 px-5 py-2.5 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
            18+. No guaranteed outcomes. Bet responsibly. Edits apply to your isolated session copy only.
          </div>
        </section>
      )}

      {/* Best Singles Section */}
      <section
        data-testid="ranked-singles-section"
        className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden"
      >
        <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Best Singles ({singles.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Individual multi-sport singles ranked by expected return per 100 staked, lowest bookmaker margin, and shrunk source track record. Market-based entries are clearly labelled as not independent.
            </p>
          </div>
          <button
            type="button"
            disabled={singlesLoading}
            onClick={() => void loadMeta()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${singlesLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300">
              <tr>
                <th className="px-4 py-2.5 font-medium whitespace-nowrap">Rank</th>
                <th className="px-3 py-2.5 font-medium">Fixture</th>
                <th className="px-3 py-2.5 font-medium">Market &amp; Selection</th>
                <th className="px-3 py-2.5 font-medium whitespace-nowrap">Source / Lane</th>
                <th className="px-3 py-2.5 font-medium text-right whitespace-nowrap">Hit Prob</th>
                <th className="px-3 py-2.5 font-medium text-right whitespace-nowrap">Margin</th>
                <th className="px-3 py-2.5 font-medium text-right whitespace-nowrap">Odds</th>
                <th className="px-4 py-2.5 font-medium text-right whitespace-nowrap">E[Return]/100</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {singles.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                    {singlesLoading
                      ? 'Loading best singles...'
                      : 'No SportyBet-matched singles available for this date yet. Run Verify Candidates to populate live prices and margins.'}
                  </td>
                </tr>
              ) : (
                singles.map((s, idx) => {
                  const ret100 =
                    typeof s.expectedReturnPer100 === 'number'
                      ? s.expectedReturnPer100
                      : Number((100 * s.pRaw * s.odds).toFixed(1));
                  const isMarketBased = s.probabilitySource === 'MARKET_BASED';
                  return (
                    <tr key={s.predictionId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500">#{idx + 1}</td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-900 dark:text-white">{s.fixture}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {s.sport} · {s.competition} · {s.startTime} WAT
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-slate-800 dark:text-slate-200">
                        <div>
                          {s.market}: <span className="font-medium">{s.selection}</span>
                        </div>
                        {s.deVigMethod && (
                          <div className="text-[10px] font-mono text-slate-400">{s.deVigMethod}</div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-[11px]">
                        <div
                          className={`font-semibold ${
                            isMarketBased
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {s.lane ?? 'VALUE'} · {isMarketBased ? 'market-based (not independent)' : s.probabilityLabel ?? 'model-blend'}
                        </div>
                        <div className="font-mono text-slate-500 dark:text-slate-400">
                          {s.evidenceLevel} · {s.tier}
                        </div>
                        {s.sourceTrackRecord && s.sourceTrackRecord.sampleSize > 0 && (
                          <div className="text-[10px] font-mono text-slate-600 dark:text-slate-300">
                            {s.sourceTrackRecord.sourceId} ·{' '}
                            {s.sourceTrackRecord.hitRate !== null
                              ? `${(s.sourceTrackRecord.hitRate * 100).toFixed(1)}% hit`
                              : '—'}{' '}
                            {s.sourceTrackRecord.roi !== null
                              ? `(${s.sourceTrackRecord.roi >= 0 ? '+' : ''}${(s.sourceTrackRecord.roi * 100).toFixed(1)}% ROI, n=${s.sourceTrackRecord.sampleSize})`
                              : `(n=${s.sourceTrackRecord.sampleSize})`}
                          </div>
                        )}
                        {s.resultsTrackingAvailable === false && (
                          <div className="text-[10px] font-medium text-slate-600 dark:text-slate-400">
                            {s.resultsTrackingNote ?? 'results tracking not yet available'}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-900 dark:text-white whitespace-nowrap">
                        <div>{formatPercent(s.pRaw)}</div>
                        {typeof s.marketUncertainty === 'number' && (
                          <div className="text-[10px] text-slate-400">
                            ±{(s.marketUncertainty * 100).toFixed(1)}%
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {typeof s.marketMargin === 'number' ? `${(s.marketMargin * 100).toFixed(2)}%` : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-900 dark:text-white whitespace-nowrap">
                        {formatOdds(s.odds)}
                      </td>
                      <td
                        className={`px-4 py-2.5 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                          ret100 >= 100
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : ret100 >= 90
                              ? 'text-slate-900 dark:text-white'
                              : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {ret100.toFixed(1)}/100
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="border-t border-slate-100 px-5 py-2.5 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
          18+. No guaranteed outcomes. Bet responsibly.
        </div>
      </section>
    </div>
  );
}
