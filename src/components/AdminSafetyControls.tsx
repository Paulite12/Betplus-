import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';
import type { BackfillPreviewReport, BlockedSportMarketReadiness } from '../types/prediction';
import { buildAdminHeaders } from '../utils/adminAuth';

interface BackfillBatchRow {
  batchId: string;
  createdAt: string;
  revertedAt: string | null;
  totalRows: number;
  insertedRawCount: number;
  settledExistingCount: number;
}

interface AdminSafetyControlsProps {
  dateKey: string;
  adminPasscode: string;
  passcodeRequired?: boolean;
}

interface SafetyState {
  controls?: {
    killSwitchActive: boolean;
    killSwitchReason: string | null;
    autoDeskEnabled: boolean;
    autoBookingCodesEnabled: boolean;
    publicTicketsEnabled: boolean;
    refreshEnabled: boolean;
  };
  breakers?: Array<{
    name: string;
    state: string;
    consecutiveFailures: number;
    lastError: string | null;
  }>;
  auditLogs?: Array<{
    id: string;
    eventType: string;
    actor: string;
    reason: string;
    createdAt: string;
  }>;
  storage?: {
    databaseSizeBytes?: number;
    databaseSizeMb?: number;
  } | null;
}

interface FunnelStage {
  stage: string;
  count: number;
  dropReason?: string;
}

interface RetryQueueItem {
  id: string;
  predictionId: string;
  fixture: string;
  attemptCount: number;
  nextRetryAt: string;
  lastError: string | null;
}

interface CorrectionItem {
  id: string;
  predictionId: string;
  previousStatus: string;
  newStatus: string;
  reason: string;
  actor: string;
  createdAt: string;
}

export function AdminSafetyControls({
  dateKey,
  adminPasscode,
  passcodeRequired = false,
}: AdminSafetyControlsProps) {
  const [safety, setSafety] = useState<SafetyState | null>(null);
  const [funnel, setFunnel] = useState<FunnelStage[]>([]);
  const [blockedReadiness, setBlockedReadiness] = useState<BlockedSportMarketReadiness[]>([]);
  const [retries, setRetries] = useState<RetryQueueItem[]>([]);
  const [corrections, setCorrections] = useState<CorrectionItem[]>([]);
  const [probeInfo, setProbeInfo] = useState<{ status?: string; notice?: string; probedAt?: string } | null>(null);
  const [immutableReport, setImmutableReport] = useState<{ reportHash?: string; finalizedAt?: string } | null>(null);
  const [backfillBatches, setBackfillBatches] = useState<BackfillBatchRow[]>([]);
  const [backfillPreview, setBackfillPreview] = useState<BackfillPreviewReport | null>(null);
  const [backfillMaxDates, setBackfillMaxDates] = useState<number>(30);
  const [killReason, setKillReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const safeDateKey = dateKey.trim() || 'today';

  const loadAll = useCallback(async () => {
    const activePasscode = adminPasscode.trim();
    const shouldFetchProtected = !passcodeRequired || Boolean(activePasscode);
    const headers = buildAdminHeaders(activePasscode);
    try {
      const [sRes, fRes, rRes, cRes, pRes, iRes, bfRes] = await Promise.all([
        shouldFetchProtected ? fetch('/api/admin/safety', { headers }) : Promise.resolve(null),
        fetch(`/api/diagnostics/funnel?date=${encodeURIComponent(safeDateKey)}`),
        shouldFetchProtected ? fetch('/api/admin/results/retry-queue', { headers }) : Promise.resolve(null),
        shouldFetchProtected ? fetch('/api/admin/settlement/corrections', { headers }) : Promise.resolve(null),
        fetch('/api/sportybet/probe'),
        fetch(`/api/reports/immutable/${encodeURIComponent(safeDateKey)}`),
        shouldFetchProtected ? fetch('/api/admin/backfill-history', { headers }) : Promise.resolve(null),
      ]);
      if (bfRes && bfRes.ok) {
        const bfj = (await bfRes.json()) as { batches?: BackfillBatchRow[] };
        setBackfillBatches(Array.isArray(bfj.batches) ? bfj.batches : []);
      }
      if (sRes && sRes.ok) setSafety((await sRes.json()) as SafetyState);
      if (fRes.ok) {
        const fj = (await fRes.json()) as {
          stages?: FunnelStage[] | Record<string, unknown>;
          blockedReadiness?: BlockedSportMarketReadiness[];
        };
        setBlockedReadiness(Array.isArray(fj.blockedReadiness) ? fj.blockedReadiness : []);
        if (Array.isArray(fj.stages)) {
          setFunnel(fj.stages);
        } else if (fj.stages && typeof fj.stages === 'object') {
          const st = fj.stages as Record<string, unknown>;
          const rows: FunnelStage[] = [
            { stage: 'Collected Raw', count: Number(st.collectedRaw ?? 0) },
            { stage: 'Normalized Valid', count: Number(st.normalizedValid ?? 0) },
            { stage: 'Identified Sport', count: Number(st.identifiedSport ?? 0) },
            { stage: 'Analyzed Total', count: Number(st.analyzedTotal ?? 0) },
            { stage: 'Qualified Tier A', count: Number(st.qualifiedTierA ?? 0) },
            { stage: 'Qualified Tier B', count: Number(st.qualifiedTierB ?? 0) },
            { stage: 'Tier C / Source-Only', count: Number(st.excludedTierCOrSourceOnly ?? 0) },
            { stage: 'Rejected', count: Number(st.rejected ?? 0) },
            { stage: 'SportyBet Checked', count: Number(st.sportybetChecked ?? 0) },
            { stage: 'SportyBet Verified', count: Number(st.sportybetVerified ?? 0) },
            { stage: 'In Active Tickets', count: Number(st.placedIntoActiveTickets ?? 0) },
            { stage: 'Booking Codes Generated', count: Number(st.bookingCodesGenerated ?? 0) },
            { stage: 'Booking Codes Verified', count: Number(st.bookingCodesVerified ?? 0) },
          ];
          setFunnel(rows);
        } else {
          setFunnel([]);
        }
      }
      if (rRes && rRes.ok) {
        const rj = (await rRes.json()) as { items?: RetryQueueItem[] };
        setRetries(rj.items ?? []);
      }
      if (cRes && cRes.ok) {
        const cj = (await cRes.json()) as { items?: CorrectionItem[] };
        setCorrections(cj.items ?? []);
      }
      if (pRes.ok) {
        const pj = (await pRes.json()) as {
          unofficialNotice?: string;
          probe?: { status?: string; probedAt?: string };
        };
        setProbeInfo({
          status: pj.probe?.status,
          probedAt: pj.probe?.probedAt,
          notice: pj.unofficialNotice,
        });
      }
      if (iRes.ok) {
        const ij = (await iRes.json()) as { report?: { reportHash?: string; finalizedAt?: string } };
        setImmutableReport(ij.report ?? null);
      } else {
        setImmutableReport(null);
      }
    } catch {
      // keep existing UI cleanly
    }
  }, [adminPasscode, safeDateKey, passcodeRequired]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleToggleKillSwitch = async (nextActive: boolean) => {
    setBusy('kill-switch');
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/safety/kill-switch', {
        method: 'POST',
        headers: buildAdminHeaders(adminPasscode),
        body: JSON.stringify({
          active: nextActive,
          reason: killReason.trim() || (nextActive ? 'Manual emergency stop' : 'Resumed by admin'),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      setFeedback(
        res.ok
          ? nextActive
            ? 'Kill switch activated: all automated actions halted.'
            : 'Kill switch released: automation gates restored.'
          : json.error || 'Failed to toggle kill switch.'
      );
      await loadAll();
    } finally {
      setBusy(null);
    }
  };

  const handleToggleFlag = async (key: string, value: boolean) => {
    setBusy(`flag:${key}`);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/safety/flags', {
        method: 'POST',
        headers: buildAdminHeaders(adminPasscode),
        body: JSON.stringify({ [key]: value, reason: `Admin toggled ${key}` }),
      });
      const json = (await res.json()) as { error?: string };
      setFeedback(res.ok ? `Updated ${key} to ${value ? 'ON' : 'OFF'}.` : json.error || 'Flag update failed.');
      await loadAll();
    } finally {
      setBusy(null);
    }
  };

  const handleResetBreaker = async (name: string) => {
    setBusy(`reset:${name}`);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/safety/circuit-breaker/reset', {
        method: 'POST',
        headers: buildAdminHeaders(adminPasscode),
        body: JSON.stringify({ name, reason: 'Manual admin reset' }),
      });
      const json = (await res.json()) as { error?: string };
      setFeedback(res.ok ? `Circuit breaker "${name}" reset.` : json.error || 'Breaker reset failed.');
      await loadAll();
    } finally {
      setBusy(null);
    }
  };

  const handleRunProbe = async () => {
    setBusy('probe');
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/sportybet/probe', {
        method: 'POST',
        headers: buildAdminHeaders(adminPasscode),
      });
      const json = (await res.json()) as { probe?: { status?: string }; error?: string };
      setFeedback(
        res.ok
          ? `SportyBet capability probe completed: ${json.probe?.status ?? 'UNKNOWN'}.`
          : json.error || 'Capability probe failed.'
      );
      await loadAll();
    } finally {
      setBusy(null);
    }
  };

  const handleRetention = async (dryRun: boolean) => {
    setBusy(dryRun ? 'retention-dry' : 'retention-run');
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/maintenance/retention', {
        method: 'POST',
        headers: buildAdminHeaders(adminPasscode),
        body: JSON.stringify({ dryRun }),
      });
      const json = (await res.json()) as { ok?: boolean; dryRun?: boolean; error?: string };
      setFeedback(
        res.ok
          ? dryRun
            ? 'Storage retention dry run succeeded (protected tables untouched).'
            : 'Storage retention cleanup executed.'
          : json.error || 'Retention cleanup failed.'
      );
    } finally {
      setBusy(null);
    }
  };

  const handleFinalizeReport = async () => {
    setBusy('freeze');
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/reports/immutable/${encodeURIComponent(safeDateKey)}/finalize`, {
        method: 'POST',
        headers: buildAdminHeaders(adminPasscode),
      });
      const json = (await res.json()) as { reportHash?: string; error?: string };
      setFeedback(
        res.ok
          ? `Finalized immutable report for ${safeDateKey}: ${json.reportHash?.slice(0, 16)}...`
          : json.error || 'Could not finalize immutable report.'
      );
      await loadAll();
    } finally {
      setBusy(null);
    }
  };

  const handleBackfillPreview = async () => {
    setBusy('backfill-preview');
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/backfill-history/preview', {
        method: 'POST',
        headers: { ...buildAdminHeaders(adminPasscode), 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxDates: backfillMaxDates }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        preview?: BackfillPreviewReport;
        error?: string;
      };
      if (res.ok && json.preview) {
        setBackfillPreview(json.preview);
        setFeedback(
          `Preview ready: ${json.preview.datesToScan.length} dates, ${json.preview.unsettledAnalyzedCount} unsettled analyzed rows, ${json.preview.rawCandidateCount} raw candidates.`
        );
      } else {
        setFeedback(json.error || 'Could not generate backfill preview.');
      }
    } finally {
      setBusy(null);
    }
  };

  const handleBackfillRun = async () => {
    setBusy('backfill-run');
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/backfill-history', {
        method: 'POST',
        headers: { ...buildAdminHeaders(adminPasscode), 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxDates: backfillMaxDates }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        report?: {
          batchId?: string;
          settledExistingRows?: number;
          insertedRawBackfillRows?: number;
          datesScanned?: string[];
        };
        error?: string;
      };
      if (res.ok) {
        const rep = json.report;
        setFeedback(
          `Backfill completed${rep?.batchId ? ` (${rep.batchId})` : ''}: settled ${rep?.settledExistingRows ?? 0} existing, inserted ${rep?.insertedRawBackfillRows ?? 0} raw rows.`
        );
        setBackfillPreview(null);
        await loadAll();
      } else {
        setFeedback(json.error || 'History backfill run failed.');
      }
    } finally {
      setBusy(null);
    }
  };

  const handleBackfillRevert = async (batchId: string) => {
    setBusy(`backfill-revert-${batchId}`);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/backfill-history/revert', {
        method: 'POST',
        headers: { ...buildAdminHeaders(adminPasscode), 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchId }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        result?: {
          deletedRawRows?: number;
          restoredExistingRows?: number;
          skippedReferencedRows?: number;
        };
        error?: string;
      };
      if (res.ok) {
        const r = json.result;
        setFeedback(
          `Reverted batch ${batchId}: deleted ${r?.deletedRawRows ?? 0} raw rows, restored ${r?.restoredExistingRows ?? 0} existing rows${r?.skippedReferencedRows ? `, skipped ${r.skippedReferencedRows} referenced` : ''}.`
        );
        await loadAll();
      } else {
        setFeedback(json.error || `Failed to revert batch ${batchId}.`);
      }
    } finally {
      setBusy(null);
    }
  };

  const c = safety?.controls;

  return (
    <div className="space-y-6">
      {feedback && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100">
          {feedback}
        </div>
      )}

      {/* Kill Switch & Storage */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
              <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <span>Emergency Kill Switch</span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Current state: <strong>{c?.killSwitchActive ? 'HALTED' : 'ACTIVE'}</strong>
              {c?.killSwitchReason ? ` · ${c.killSwitchReason}` : ''}
              {safety?.storage?.databaseSizeMb != null
                ? ` · DB ${safety.storage.databaseSizeMb.toFixed(1)} MB / 500 MB`
                : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              aria-label="Kill switch reason"
              value={killReason}
              onChange={(e) => setKillReason(e.target.value)}
              placeholder="Audit reason..."
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleToggleKillSwitch(!c?.killSwitchActive)}
              className={`rounded-lg px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                c?.killSwitchActive
                  ? 'bg-emerald-700 hover:bg-emerald-800'
                  : 'bg-rose-700 hover:bg-rose-800'
              }`}
            >
              {c?.killSwitchActive ? 'Release Kill Switch' : 'Activate Kill Switch'}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reload</span>
            </button>
          </div>
        </div>

        {/* Feature Flags */}
        <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
          {(
            [
              { key: 'auto_desk_enabled', label: 'Auto Desk', value: c?.autoDeskEnabled ?? true },
              {
                key: 'auto_booking_codes_enabled',
                label: 'Auto Booking Codes',
                value: c?.autoBookingCodesEnabled ?? false,
              },
              {
                key: 'public_tickets_enabled',
                label: 'Public Custom Tickets',
                value: c?.publicTicketsEnabled ?? true,
              },
              { key: 'refresh_enabled', label: 'Adaptive Refresh', value: c?.refreshEnabled ?? true },
            ] as const
          ).map((flag) => (
            <button
              key={flag.key}
              type="button"
              disabled={busy !== null}
              onClick={() => void handleToggleFlag(flag.key, !flag.value)}
              className="flex items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5 text-left text-xs hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/60 cursor-pointer disabled:opacity-50"
            >
              <span className="font-medium text-slate-800 dark:text-slate-200">{flag.label}</span>
              <span
                className={`font-mono font-semibold ${
                  flag.value
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {flag.value ? 'ON' : 'OFF'}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* Circuit Breakers & Capability Probe */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-3 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Circuit Breakers</h3>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {(safety?.breakers ?? []).length === 0 ? (
              <div className="px-5 py-6 text-xs text-slate-500 dark:text-slate-400">
                Enter admin passcode (if configured) to inspect breaker states.
              </div>
            ) : (
              (safety?.breakers ?? []).map((b) => (
                <div key={b.name} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <div className="font-mono font-medium text-slate-900 dark:text-white">{b.name}</div>
                    <div className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      State: {b.state} · Failures: {b.consecutiveFailures}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleResetBreaker(b.name)}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 cursor-pointer"
                  >
                    Reset
                  </button>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              SportyBet Capability Probe &amp; Retention
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {probeInfo?.notice || 'Unofficial SportyBet share-link integration only.'}
            </p>
            <div className="mt-2 font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300">
              Last status: {probeInfo?.status ?? 'UNVERIFIED'}
              {probeInfo?.probedAt ? ` · ${probeInfo.probedAt.slice(0, 19).replace('T', ' ')}Z` : ''}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleRunProbe()}
              className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-emerald-700 dark:hover:bg-emerald-800 cursor-pointer disabled:opacity-50"
            >
              Run Capability Probe
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleRetention(true)}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 cursor-pointer disabled:opacity-50"
            >
              Retention Dry Run
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleRetention(false)}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 cursor-pointer disabled:opacity-50"
            >
              Prune Transient Logs
            </button>
          </div>
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="font-mono text-slate-600 dark:text-slate-300 truncate max-w-xs">
              Report ({safeDateKey}):{' '}
              {immutableReport?.reportHash ? immutableReport.reportHash.slice(0, 20) + '...' : 'Not finalized'}
            </div>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleFinalizeReport()}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 cursor-pointer disabled:opacity-50"
            >
              Finalize Immutable Report
            </button>
          </div>
        </section>
      </div>

      {/* Funnel Diagnostics & Retries & Corrections */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-3 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Pipeline Funnel Diagnostics ({safeDateKey})
            </h3>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {funnel.length === 0 ? (
              <div className="px-5 py-5 text-slate-500 dark:text-slate-400">
                No funnel records available yet for {safeDateKey}.
              </div>
            ) : (
              funnel.map((s) => (
                <div key={s.stage} className="px-5 py-2.5 flex items-center justify-between">
                  <span className="text-slate-700 dark:text-slate-300">{s.stage}</span>
                  <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                    {s.count}
                  </span>
                </div>
              ))
            )}
          </div>
          {blockedReadiness.length > 0 && (
            <div
              data-testid="funnel-blocked-readiness"
              className="border-t border-slate-200 dark:border-slate-800 overflow-x-auto"
            >
              <div className="px-5 py-2 text-[11px] font-semibold text-slate-700 dark:text-slate-300 bg-slate-50/70 dark:bg-slate-800/40">
                Blocked Sports &amp; Markets Readiness (settled / 25 min)
              </div>
              <table className="w-full text-left text-[11px]">
                <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-1.5 font-medium">Sport</th>
                    <th className="px-4 py-1.5 font-medium">Market</th>
                    <th className="px-4 py-1.5 font-medium text-right">Today</th>
                    <th className="px-4 py-1.5 font-medium text-right">Settled</th>
                    <th className="px-4 py-1.5 font-medium">Missing Piece</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {blockedReadiness.slice(0, 12).map((row) => (
                    <tr key={`${row.sport}::${row.marketFamily}`}>
                      <td className="px-4 py-1.5 font-medium text-slate-900 dark:text-white">{row.sport}</td>
                      <td className="px-4 py-1.5 text-slate-700 dark:text-slate-300">{row.marketFamily}</td>
                      <td className="px-4 py-1.5 text-right font-mono tabular-nums">{row.candidateCount}</td>
                      <td className="px-4 py-1.5 text-right font-mono tabular-nums">{row.progressLabel}</td>
                      <td className="px-4 py-1.5 text-slate-600 dark:text-slate-400">{row.missingPieceSummary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden">
          <div className="border-b border-slate-200 px-5 py-3 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Result Retry Queue ({retries.length}) &amp; Corrections ({corrections.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs max-h-60 overflow-y-auto">
            {retries.length === 0 && corrections.length === 0 ? (
              <div className="px-5 py-5 text-slate-500 dark:text-slate-400">
                No pending result retries or manual settlement corrections.
              </div>
            ) : (
              <>
                {retries.map((r) => (
                  <div key={r.id} className="px-5 py-2.5">
                    <div className="font-medium text-slate-900 dark:text-white">
                      Retry: {r.fixture} (attempt {r.attemptCount})
                    </div>
                    <div className="text-slate-500 dark:text-slate-400 font-mono">
                      Next: {r.nextRetryAt.slice(0, 19).replace('T', ' ')}Z · {r.lastError}
                    </div>
                  </div>
                ))}
                {corrections.map((corr) => (
                  <div key={corr.id} className="px-5 py-2.5">
                    <div className="font-medium text-slate-900 dark:text-white">
                      Correction: {corr.previousStatus} → {corr.newStatus} ({corr.actor})
                    </div>
                    <div className="text-slate-500 dark:text-slate-400">{corr.reason}</div>
                  </div>
                ))}
              </>
            )}
          </div>
        </section>
      </div>

      {/* History Backfill Controls */}
      <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3 dark:border-slate-800 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              History Backfill Controls (Reversible)
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Preview, run, or revert verified free-provider settlement backfills. All backfilled rows are flagged for audit and safely reversible.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label className="text-[11px] text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
              <span>Max dates</span>
              <input
                type="number"
                min={1}
                max={60}
                value={backfillMaxDates}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) {
                    setBackfillMaxDates(Math.max(1, Math.min(60, Math.round(n))));
                  }
                }}
                className="w-16 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-mono tabular-nums dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </label>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleBackfillPreview()}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
            >
              {busy === 'backfill-preview' ? 'Previewing...' : 'Preview Backfill'}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleBackfillRun()}
              className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
            >
              {busy === 'backfill-run' ? 'Running...' : 'Run Backfill'}
            </button>
          </div>
        </div>

        {backfillPreview && (
          <div className="border-b border-slate-200 bg-slate-50/70 px-5 py-3 text-xs dark:border-slate-800 dark:bg-slate-800/30 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900 dark:text-white">
                Dry-Run Preview ({backfillPreview.datesToScan.length} dates ·{' '}
                {backfillPreview.unsettledAnalyzedCount} unsettled ·{' '}
                {backfillPreview.rawCandidateCount} raw candidates)
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Providers: {backfillPreview.estimatedProviders.join(', ') || 'None'}
              </span>
            </div>
            {backfillPreview.bySport.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-700">
                    <tr>
                      <th className="py-1 pr-3 font-medium">Sport</th>
                      <th className="py-1 px-2 font-medium text-right">Unsettled Analyzed</th>
                      <th className="py-1 px-2 font-medium text-right">Raw Candidates</th>
                      <th className="py-1 pl-2 font-medium">Free Provider</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
                    {backfillPreview.bySport.map((row) => (
                      <tr key={row.sport}>
                        <td className="py-1 pr-3 font-medium text-slate-800 dark:text-slate-200">{row.sport}</td>
                        <td className="py-1 px-2 text-right font-mono tabular-nums">{row.unsettledAnalyzed}</td>
                        <td className="py-1 px-2 text-right font-mono tabular-nums">{row.rawCandidates}</td>
                        <td className="py-1 pl-2">
                          <span
                            className={
                              row.providerAvailable
                                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                : 'text-slate-500 dark:text-slate-400'
                            }
                          >
                            {row.providerAvailable ? 'Available' : 'Missing'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        <div className="overflow-x-auto max-h-60">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300">
              <tr>
                <th className="px-4 py-2 font-medium">Batch ID</th>
                <th className="px-3 py-2 font-medium">Created</th>
                <th className="px-3 py-2 font-medium text-right">Settled Existing</th>
                <th className="px-3 py-2 font-medium text-right">Inserted Raw</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-4 py-2 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {backfillBatches.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-5 text-center text-slate-500 dark:text-slate-400">
                    No backfill batches recorded yet. Use Preview Backfill to inspect eligible rows first.
                  </td>
                </tr>
              ) : (
                backfillBatches.map((batch) => {
                  const isReverted = Boolean(batch.revertedAt);
                  const revertKey = `backfill-revert-${batch.batchId}`;
                  return (
                    <tr key={batch.batchId}>
                      <td className="px-4 py-2 font-mono text-[11px] text-slate-900 dark:text-white">
                        {batch.batchId}
                      </td>
                      <td className="px-3 py-2 font-mono tabular-nums whitespace-nowrap text-slate-500">
                        {batch.createdAt.slice(0, 19).replace('T', ' ')}Z
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {batch.settledExistingCount}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {batch.insertedRawCount}
                      </td>
                      <td className="px-3 py-2">
                        {isReverted ? (
                          <span className="text-slate-500 dark:text-slate-400 font-medium">Reverted</span>
                        ) : (
                          <span className="text-emerald-700 dark:text-emerald-400 font-semibold">Active</span>
                        )}
                      </td>
                      <td className="px-4 py-2 text-right">
                        {isReverted ? (
                          <span className="text-[11px] text-slate-400">—</span>
                        ) : (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void handleBackfillRevert(batch.batchId)}
                            className="rounded-md border border-rose-300 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/40 cursor-pointer"
                          >
                            {busy === revertKey ? 'Reverting...' : 'Revert'}
                          </button>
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

      {/* Audit Log */}
      <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3 dark:border-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Safety Audit Log ({safety?.auditLogs?.length ?? 0})
          </h3>
        </div>
        <div className="overflow-x-auto max-h-56">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300">
              <tr>
                <th className="px-4 py-2 font-medium">Time</th>
                <th className="px-3 py-2 font-medium">Event</th>
                <th className="px-3 py-2 font-medium">Actor</th>
                <th className="px-4 py-2 font-medium">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(safety?.auditLogs ?? []).length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-5 text-center text-slate-500 dark:text-slate-400">
                    No audit entries recorded yet.
                  </td>
                </tr>
              ) : (
                (safety?.auditLogs ?? []).map((log) => (
                  <tr key={log.id}>
                    <td className="px-4 py-2 font-mono tabular-nums whitespace-nowrap text-slate-500">
                      {log.createdAt.slice(0, 19).replace('T', ' ')}Z
                    </td>
                    <td className="px-3 py-2 font-mono text-slate-900 dark:text-white">{log.eventType}</td>
                    <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{log.actor}</td>
                    <td className="px-4 py-2 text-slate-600 dark:text-slate-300">{log.reason}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
