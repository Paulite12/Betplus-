import { useCallback, useEffect, useMemo, useState } from 'react';
import { Calendar, CheckCircle2, Play, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import type {
  AnalyzedPrediction,
  BackgroundJobRecord,
  DailyReport,
  ModelVersionInfo,
  RawPrediction,
  ResultVerificationLog,
  ScanLogEntry,
  SlipCategory,
  SourceId,
  SportyBetDeskResponse,
  SportyBetRequestLog,
  SystemStatusResponse,
} from '../types/prediction';
import {
  formatAccumulatorStatus,
  formatIsoTimestamp,
  formatOdds,
  formatPercent,
  formatSourceAgreement,
  getConfidenceStyle,
  getStatusStyle,
} from '../utils/formatters';
import { buildAdminHeaders, getStoredAdminPasscode, setStoredAdminPasscode } from '../utils/adminAuth';
import { AdminSafetyControls } from './AdminSafetyControls';

interface AdminConsoleProps {
  status: SystemStatusResponse;
  report: DailyReport;
  runningPipeline: boolean;
  onRunAnalysis: () => void;
  onRefreshData: () => Promise<void>;
}

type AdminSubTab = 'operations' | 'safety' | 'raw-pool' | 'analysis' | 'settled' | 'sportybet';
type AnalysisDecisionFilter = 'ALL' | 'PUBLISHED' | 'RISKY' | 'SOURCE_ONLY' | 'REJECTED' | 'OVERRIDES';

export function AdminConsole({
  status,
  report,
  runningPipeline,
  onRunAnalysis,
  onRefreshData,
}: AdminConsoleProps) {
  const [subTab, setSubTab] = useState<AdminSubTab>('operations');
  const [selectedDate, setSelectedDate] = useState<string>(status.lagosDateKey || 'today');
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [dateReport, setDateReport] = useState<DailyReport>(report);
  const [datePredictions, setDatePredictions] = useState<AnalyzedPrediction[]>([]);
  const [dateRawPredictions, setDateRawPredictions] = useState<RawPrediction[]>([]);
  const [loadingDateData, setLoadingDateData] = useState(false);

  const [scanLogs, setScanLogs] = useState<ScanLogEntry[]>([]);
  const [resultLogs, setResultLogs] = useState<ResultVerificationLog[]>([]);
  const [modelVersions, setModelVersions] = useState<ModelVersionInfo[]>([]);
  const [adminPasscodeRequired, setAdminPasscodeRequired] = useState(
    Boolean(status.adminPasscodeRequired)
  );
  const [adminPasscode, setAdminPasscode] = useState(() => getStoredAdminPasscode());
  const [retryingSource, setRetryingSource] = useState<SourceId | null>(null);
  const [verifyingResults, setVerifyingResults] = useState(false);
  const [schedulerEnabled, setSchedulerEnabled] = useState(status.schedulerActive);
  const [intervalMin, setIntervalMin] = useState(status.resultsCheckIntervalMinutes);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Filters for Raw Pool & Analysis views
  const [rawSearch, setRawSearch] = useState('');
  const [rawSourceFilter, setRawSourceFilter] = useState<'ALL' | SourceId>('ALL');
  const [analysisFilter, setAnalysisFilter] = useState<AnalysisDecisionFilter>('ALL');
  const [analysisSearch, setAnalysisSearch] = useState('');

  // SportyBet Desk Admin State
  const [sbDesk, setSbDesk] = useState<SportyBetDeskResponse | null>(null);
  const [sbLogs, setSbLogs] = useState<SportyBetRequestLog[]>([]);
  const [sbMaxCap, setSbMaxCap] = useState(status.sportybetMaxSelections ?? 12);
  const [sbBusy, setSbBusy] = useState<string | null>(null);
  const [verifyCodeInput, setVerifyCodeInput] = useState('');

  const effectiveDate = selectedDate || status.lagosDateKey || 'today';
  const passcodeRequired = Boolean(status.adminPasscodeRequired || adminPasscodeRequired);

  useEffect(() => {
    if (status.adminPasscodeRequired) {
      setAdminPasscodeRequired(true);
    }
  }, [status.adminPasscodeRequired]);

  const loadArchiveDates = useCallback(async () => {
    try {
      const res = await fetch('/api/archive');
      if (res.ok) {
        const d = (await res.json()) as { dates?: Array<{ dateKey: string }> };
        setAvailableDates((d.dates ?? []).map((x) => x.dateKey));
      }
    } catch {
      // ignore
    }
  }, []);

  const loadLogsAndDateData = useCallback(
    async (targetDateKey: string) => {
      setLoadingDateData(true);
      const dateParam = targetDateKey || 'today';
      try {
        const activePasscode = adminPasscode.trim() || getStoredAdminPasscode().trim();
        const shouldFetchProtectedLogs = !passcodeRequired || Boolean(activePasscode);
        const reqHeaders = buildAdminHeaders(activePasscode);
        const [adminRes, dailyRes, sbDeskRes, sbLogsRes] = await Promise.all([
          shouldFetchProtectedLogs ? fetch('/api/admin/logs', { headers: reqHeaders }) : Promise.resolve(null),
          fetch(`/api/daily/${dateParam}?includeRaw=1&rawLimit=250&includeRawContext=0`),
          fetch(`/api/sportybet/desk/${dateParam}`),
          shouldFetchProtectedLogs ? fetch('/api/sportybet/logs', { headers: reqHeaders }) : Promise.resolve(null),
        ]);
        if (adminRes) {
          if (adminRes.status === 401) {
            setAdminPasscodeRequired(true);
            if (activePasscode) {
              setFeedback('Invalid admin passcode; enter the server ADMIN_PASSCODE to load protected logs.');
            }
          } else if (adminRes.ok) {
            const data = (await adminRes.json()) as {
              scanLogs: ScanLogEntry[];
              resultLogs: ResultVerificationLog[];
              modelVersions: ModelVersionInfo[];
              adminPasscodeRequired: boolean;
            };
            setScanLogs(data.scanLogs ?? []);
            setResultLogs(data.resultLogs ?? []);
            setModelVersions(data.modelVersions ?? []);
            setAdminPasscodeRequired(Boolean(data.adminPasscodeRequired));
          }
        }
        if (dailyRes.ok) {
          const d = (await dailyRes.json()) as {
            report: DailyReport;
            predictions: AnalyzedPrediction[];
            rawPredictions: RawPrediction[];
          };
          setDateReport(d.report);
          setDatePredictions(d.predictions ?? []);
          setDateRawPredictions(d.rawPredictions ?? []);
        }
        if (sbDeskRes.ok) {
          const desk = (await sbDeskRes.json()) as SportyBetDeskResponse;
          setSbDesk(desk);
          setSbMaxCap(desk.summary.maxSelectionsCap);
        }
        if (sbLogsRes && sbLogsRes.ok) {
          const logsJson = (await sbLogsRes.json()) as { requestLogs: SportyBetRequestLog[] };
          setSbLogs(logsJson.requestLogs ?? []);
        }
      } catch {
        // ignore transient error
      } finally {
        setLoadingDateData(false);
      }
    },
    [adminPasscode, passcodeRequired]
  );

  useEffect(() => {
    void loadArchiveDates();
  }, [loadArchiveDates]);

  useEffect(() => {
    void loadLogsAndDateData(effectiveDate);
    // Intentionally omit loadLogsAndDateData from deps so typing in passcode input doesn't fire 401 requests per keystroke
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveDate, passcodeRequired]);

  const authHeaders = (): Record<string, string> => buildAdminHeaders(adminPasscode);

  const pollJobUntilDone = async (
    jobId: string,
    label: string
  ): Promise<{ ok: boolean; job?: BackgroundJobRecord; error?: string }> => {
    for (let i = 0; i < 120; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`);
        if (!res.ok) continue;
        const data = (await res.json()) as { job?: BackgroundJobRecord };
        const job = data.job;
        if (!job) continue;
        setFeedback(
          `${label}: ${job.currentStage} (${job.progressPercent}% · ${job.processedItems}/${job.totalItems || 1})`
        );
        if (job.status === 'SUCCEEDED') {
          return { ok: true, job };
        }
        if (job.status === 'FAILED' || job.status === 'CANCELLED') {
          return { ok: false, job, error: job.errorMessage || `Job ${job.status.toLowerCase()}.` };
        }
      } catch {
        // transient polling error
      }
    }
    return { ok: false, error: 'Background job is still running in PostgreSQL queue; check Recent Jobs below.' };
  };

  const handleRetrySource = async (sourceId: SourceId) => {
    setRetryingSource(sourceId);
    setFeedback(null);
    try {
      const res = await fetch('/api/pipeline/retry-source', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ sourceId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(`Retry failed: ${data.error || res.statusText}`);
      } else if ((res.status === 202 || data.queued) && data.job?.id) {
        setFeedback(`Queued durable retry for ${sourceId}...`);
        const settled = await pollJobUntilDone(data.job.id, `Retry ${sourceId}`);
        setFeedback(
          settled.ok
            ? settled.job?.resultSummary || `Source ${sourceId} rescanned successfully.`
            : `Retry failed: ${settled.error}`
        );
        await onRefreshData();
        await loadLogsAndDateData(effectiveDate);
      } else {
        setFeedback(`Source ${sourceId} rescanned successfully.`);
        await onRefreshData();
        await loadLogsAndDateData(effectiveDate);
      }
    } finally {
      setRetryingSource(null);
    }
  };

  const handleVerifyResults = async () => {
    setVerifyingResults(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/results/verify', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(
          effectiveDate && effectiveDate !== 'today' ? { dateKey: effectiveDate } : {}
        ),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(`Results check failed: ${data.error || res.statusText}`);
      } else if ((res.status === 202 || data.queued) && data.job?.id) {
        setFeedback('Queued independent results verification job...');
        const settled = await pollJobUntilDone(data.job.id, 'Results verification');
        setFeedback(
          settled.ok
            ? settled.job?.resultSummary || 'Results verification completed.'
            : `Results check failed: ${settled.error}`
        );
        await onRefreshData();
        await loadLogsAndDateData(effectiveDate);
      } else {
        setFeedback(
          `Results verification complete: ${data.checked} checked, ${data.settled} settled, ${data.unconfirmed} unconfirmed, ${data.stillPending} still pending.`
        );
        await onRefreshData();
        await loadLogsAndDateData(effectiveDate);
      }
    } finally {
      setVerifyingResults(false);
    }
  };

  const handleSaveScheduler = async () => {
    setFeedback(null);
    const res = await fetch('/api/admin/scheduler', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        enabled: schedulerEnabled,
        resultsCheckIntervalMinutes: intervalMin,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setFeedback(`Scheduler update failed: ${data.error || res.statusText}`);
    } else {
      setFeedback('Scheduler and result-checking frequency updated.');
      await onRefreshData();
    }
  };

  const handleSportyBetAction = async (
    actionKey: string,
    endpoint: string,
    body: Record<string, unknown>
  ) => {
    setSbBusy(actionKey);
    setFeedback(null);
    try {
      const payloadBody =
        effectiveDate && effectiveDate !== 'today' && !body.slipId && !body.code && !body.maxSelectionsCap
          ? { dateKey: effectiveDate, ...body }
          : body;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(payloadBody),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback(`SportyBet action failed: ${data.error || data.message || res.statusText}`);
      } else if ((res.status === 202 || data.queued) && data.job?.id) {
        setFeedback(`Queued SportyBet job (${data.job.jobType})...`);
        const settled = await pollJobUntilDone(data.job.id, 'SportyBet Desk');
        setFeedback(
          settled.ok
            ? settled.job?.resultSummary || 'SportyBet desk job completed.'
            : `SportyBet action failed: ${settled.error}`
        );
        await loadLogsAndDateData(effectiveDate);
        await onRefreshData();
      } else {
        setFeedback(data.message || 'SportyBet desk operation completed.');
        await loadLogsAndDateData(effectiveDate);
        await onRefreshData();
      }
    } finally {
      setSbBusy(null);
    }
  };

  const filteredRaw = useMemo(() => {
    const q = rawSearch.trim().toLowerCase();
    return dateRawPredictions.filter((r) => {
      if (rawSourceFilter !== 'ALL' && r.sourceId !== rawSourceFilter) return false;
      if (q) {
        const hay = `${r.fixture} ${r.competition} ${r.market} ${r.selection} ${r.sectionName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [dateRawPredictions, rawSourceFilter, rawSearch]);

  const filteredAnalysis = useMemo(() => {
    const q = analysisSearch.trim().toLowerCase();
    return datePredictions.filter((p) => {
      if (analysisFilter === 'PUBLISHED' && p.decision !== 'PUBLISHED') return false;
      if (analysisFilter === 'RISKY' && p.decision !== 'RISKY') return false;
      if (analysisFilter === 'SOURCE_ONLY' && p.decision !== 'SOURCE_ONLY') return false;
      if (analysisFilter === 'REJECTED' && p.decision !== 'REJECTED') return false;
      if (
        analysisFilter === 'OVERRIDES' &&
        p.sourceAgreement !== 'ALTERNATIVE_MARKET' &&
        p.sourceAgreement !== 'DISAGREE_SOURCES'
      ) {
        return false;
      }
      if (q) {
        const hay = `${p.fixture} ${p.competition} ${p.market} ${p.ourSelection} ${p.decisionReason}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [datePredictions, analysisFilter, analysisSearch]);

  const settledGames = useMemo(
    () => datePredictions.filter((p) => p.status !== 'PENDING'),
    [datePredictions]
  );

  const activeCoverage = dateReport.coverageReports ?? [];
  const allDateOptions = Array.from(
    new Set([status.lagosDateKey, ...availableDates].filter(Boolean))
  );

  return (
    <div className="space-y-6">
      {/* Control Actions Bar & Historical Edition Selector */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
              BetPulse Operations, Audit &amp; Pipeline Administration
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Inspect raw scraped candidates, BetPulse independent approvals/rejections, settled games, SportyBet accumulator settlements, and 7:00 AM WAT automation health.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {allDateOptions.length > 0 && (
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
                <Calendar className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                <select
                  aria-label="Inspect historical date in Admin Console"
                  value={effectiveDate === 'today' ? status.lagosDateKey : effectiveDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  {allDateOptions.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <button
              type="button"
              disabled={runningPipeline}
              onClick={onRunAnalysis}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{runningPipeline ? 'Running Full Pipeline...' : 'Run Analysis Now'}</span>
            </button>
            <button
              type="button"
              disabled={verifyingResults}
              onClick={handleVerifyResults}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${verifyingResults ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{verifyingResults ? 'Verifying Scores...' : 'Check Results Now'}</span>
            </button>
          </div>
        </div>

        {/* Sub-Navigation Bar */}
        <div
          role="tablist"
          aria-label="Admin sections"
          className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap gap-1.5"
        >
          {(
            [
              { id: 'operations', label: 'Operations & Health' },
              { id: 'safety', label: 'Safety & System Controls' },
              { id: 'raw-pool', label: `Raw Collected Pool (${dateRawPredictions.length})` },
              { id: 'analysis', label: `Independent Analysis & Decisions (${datePredictions.length})` },
              { id: 'settled', label: `Settled Games (${settledGames.length})` },
              { id: 'sportybet', label: 'SportyBet Desk & Settlements' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={subTab === t.id}
              onClick={() => setSubTab(t.id)}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                subTab === t.id
                  ? 'bg-slate-900 text-white dark:bg-emerald-700'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {passcodeRequired && (
          <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-3">
            <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
              Admin Passcode (required for protected logs &amp; mutations):
              <input
                type="password"
                value={adminPasscode}
                onChange={(e) => {
                  setAdminPasscode(e.target.value);
                  setStoredAdminPasscode(e.target.value);
                }}
                placeholder="Enter server ADMIN_PASSCODE"
                className="ml-2 w-56 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
              />
            </label>
            <button
              type="button"
              onClick={() => void loadLogsAndDateData(effectiveDate)}
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 cursor-pointer"
            >
              Apply &amp; Reload Logs
            </button>
          </div>
        )}

        {feedback && (
          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
            {feedback}
          </div>
        )}
      </section>

      {/* SUBTAB 1: Operations & Health */}
      {subTab === 'operations' && (
        <div className="space-y-6">
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Source Website Health &amp; Structure Monitoring ({dateReport.dateKey || effectiveDate})
            </h2>
            {(dateReport.regressionAlerts ?? []).length > 0 && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="font-semibold">Source Coverage Regression Alert</div>
                <ul className="mt-1 list-disc pl-4 space-y-0.5">
                  {(dateReport.regressionAlerts ?? []).map((alert, idx) => (
                    <li key={idx}>{alert}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className="grid gap-4 md:grid-cols-2">
              {(
                [
                  { id: 'everydaywinningtips', name: 'Everyday Winning Tips', url: 'https://www.everydaywinningtips.com.ng' },
                  { id: 'bet360prediction', name: 'Bet360 Prediction', url: 'https://bet360prediction.com/' },
                ] as const
              ).map((src) => {
                const cov = activeCoverage.find((c) => c.sourceId === src.id);
                const covPct = cov
                  ? cov.coveragePercent ??
                    (cov.sectionsDiscovered > 0
                      ? Math.round((cov.sectionsScanned / cov.sectionsDiscovered) * 100)
                      : 0)
                  : null;
                return (
                  <div
                    key={src.id}
                    className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 flex flex-col justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{src.name}</h3>
                        <span
                          className={`text-xs font-semibold ${
                            !cov
                              ? 'text-slate-500'
                              : cov.scanStatus === 'COMPLETE'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : cov.scanStatus === 'PARTIAL'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-rose-700 dark:text-rose-400'
                          }`}
                        >
                          {cov ? `${cov.scanStatus}${covPct !== null ? ` (${covPct}%)` : ''}` : 'NOT SCANNED'}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-500 truncate">{src.url}</p>
                      {cov && (
                        <dl className="mt-3 grid grid-cols-2 gap-y-1 text-xs">
                          <dt className="text-slate-500">Sections:</dt>
                          <dd className="text-right font-mono tabular-nums">
                            {cov.sectionsScanned}/{cov.sectionsDiscovered}
                          </dd>
                          <dt className="text-slate-500">Failed / Restricted / Unscanned:</dt>
                          <dd className="text-right font-mono tabular-nums">
                            {cov.sectionsFailed} / {cov.sectionsRestricted} / {cov.sectionsUnscanned ?? 0}
                          </dd>
                          <dt className="text-slate-500">Raw / Unique:</dt>
                          <dd className="text-right font-mono tabular-nums">
                            {cov.rawPredictionsCollected} / {cov.uniqueFixturesCollected}
                          </dd>
                          <dt className="text-slate-500">Layout Fingerprint:</dt>
                          <dd className="text-right font-mono">{cov.layoutFingerprint || '—'}</dd>
                        </dl>
                      )}
                      {cov?.layoutChanged && (
                        <p className="mt-2 text-xs font-medium text-amber-700 dark:text-amber-400">
                          Page structure changed since prior scan — verify extracted fields.
                        </p>
                      )}
                      {cov?.errorMessage && (
                        <p className="mt-2 text-xs text-rose-700 dark:text-rose-400">{cov.errorMessage}</p>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={retryingSource !== null || runningPipeline}
                      onClick={() => handleRetrySource(src.id)}
                      className="w-full rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {retryingSource === src.id ? 'Retrying Scan...' : `Retry ${src.name}`}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          <div className="grid gap-6 lg:grid-cols-2">
            <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white mb-4">
                Automated Schedule Configuration
              </h2>
              <div className="space-y-4 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-slate-600 dark:text-slate-300">Scheduler Authority</span>
                  <span className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                    {status.schedulerAuthority === 'external'
                      ? 'External Trigger (Production Safe)'
                      : 'In-Process Node Cron'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-600 dark:text-slate-300">Daily Scan / Nightly Results</span>
                  <span className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                    {status.schedulerCron} (07:00 WAT) · 23:00 WAT
                  </span>
                </div>
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="text-slate-700 dark:text-slate-300">Automated 7:00 AM Daily Run Enabled</span>
                  <input
                    type="checkbox"
                    checked={schedulerEnabled}
                    onChange={(e) => setSchedulerEnabled(e.target.checked)}
                    className="h-4 w-4 accent-emerald-700"
                  />
                </label>
                <label className="flex items-center justify-between gap-4">
                  <span className="text-slate-700 dark:text-slate-300">Result Verification Interval (minutes)</span>
                  <input
                    type="number"
                    min={5}
                    max={180}
                    value={intervalMin}
                    onChange={(e) => setIntervalMin(Number(e.target.value))}
                    className="w-24 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-right font-mono text-sm dark:border-slate-700 dark:bg-slate-800"
                  />
                </label>
                <button
                  type="button"
                  onClick={handleSaveScheduler}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-emerald-700 dark:hover:bg-emerald-800 cursor-pointer"
                >
                  Save Schedule Settings
                </button>
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white mb-1">
                Live Data &amp; Verification Providers
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
                API keys are stored securely on the server via environment secrets and never exposed to browsers.
              </p>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {status.providers.map((p) => (
                  <div key={p.id} className="py-2.5 flex items-start justify-between gap-3 text-xs">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">{p.name}</div>
                      <div className="text-slate-500 dark:text-slate-400 mt-0.5">{p.purpose}</div>
                      <div className="font-mono text-[11px] text-slate-400 mt-0.5">Env: {p.envVar}</div>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 font-semibold whitespace-nowrap shrink-0 ${
                        p.configured
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {p.configured ? (
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>{p.statusLabel}</span>
                    </span>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Durable Background Job Queue (PostgreSQL)
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Job ID</th>
                    <th className="px-3 py-2.5 font-medium">Type</th>
                    <th className="px-3 py-2.5 font-medium">Date</th>
                    <th className="px-3 py-2.5 font-medium">Status</th>
                    <th className="px-3 py-2.5 font-medium">Stage / Progress</th>
                    <th className="px-3 py-2.5 font-medium text-right">Attempt</th>
                    <th className="px-4 py-2.5 font-medium">Result / Error</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(status.recentJobs ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-6 text-center text-slate-500">
                        No background jobs queued yet.
                      </td>
                    </tr>
                  ) : (
                    (status.recentJobs ?? []).map((job) => (
                      <tr key={job.id}>
                        <td className="px-4 py-2.5 font-mono">{job.id}</td>
                        <td className="px-3 py-2.5 font-mono">{job.jobType}</td>
                        <td className="px-3 py-2.5 font-mono">{job.dateKey}</td>
                        <td className="px-3 py-2.5 font-semibold">{job.status}</td>
                        <td className="px-3 py-2.5 font-mono">
                          {job.currentStage} ({job.progressPercent}%)
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {job.attempt}/{job.maxAttempts}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">
                          {job.errorMessage ? (
                            <span className="text-rose-700 dark:text-rose-400">{job.errorMessage}</span>
                          ) : (
                            job.resultSummary || '—'
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Pipeline Scan &amp; Error Logs
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Run ID</th>
                    <th className="px-4 py-2.5 font-medium">Date</th>
                    <th className="px-4 py-2.5 font-medium">Trigger</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium">Started (WAT)</th>
                    <th className="px-4 py-2.5 font-medium">Summary / Errors</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {scanLogs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                        No scan logs recorded yet.
                      </td>
                    </tr>
                  ) : (
                    scanLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="px-4 py-2.5 font-mono">{log.runId}</td>
                        <td className="px-4 py-2.5 font-mono">{log.dateKey}</td>
                        <td className="px-4 py-2.5 font-mono">{log.triggerType}</td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`font-semibold ${
                              log.status === 'COMPLETE'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : log.status === 'FAILED'
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {log.status}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">
                          {formatIsoTimestamp(log.startedAt)}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">
                          <div>{log.summary}</div>
                          {log.errorMessage && (
                            <div className="text-rose-700 dark:text-rose-400 mt-0.5">{log.errorMessage}</div>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <div className="grid gap-6 lg:grid-cols-2">
            <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Result Verification Logs
                </h2>
              </div>
              <div className="overflow-x-auto max-h-96">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-100 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Date</th>
                      <th className="px-3 py-2.5 font-medium">Fixture</th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-3 py-2.5 font-medium">Score</th>
                      <th className="px-4 py-2.5 font-medium">Provider</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {resultLogs.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                          No result settlements recorded yet.
                        </td>
                      </tr>
                    ) : (
                      resultLogs.map((rl) => (
                        <tr key={rl.id}>
                          <td className="px-4 py-2.5 font-mono">{rl.dateKey}</td>
                          <td className="px-3 py-2.5 font-medium">{rl.fixture}</td>
                          <td className="px-3 py-2.5 font-semibold">{rl.outcomeStatus}</td>
                          <td className="px-3 py-2.5 font-mono tabular-nums">{rl.actualScore ?? '—'}</td>
                          <td className="px-4 py-2.5 text-slate-500">{rl.provider}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Model Version &amp; Calibration Registry
                </h2>
              </div>
              <div className="divide-y divide-slate-100 p-4 dark:divide-slate-800">
                {modelVersions.map((mv) => (
                  <div key={mv.version} className="py-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-slate-900 dark:text-white">{mv.version}</span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {formatIsoTimestamp(mv.createdAt)}
                      </span>
                    </div>
                    <p className="mt-1 text-slate-600 dark:text-slate-300">{mv.description}</p>
                    <p className="mt-1 text-slate-500 dark:text-slate-400">{mv.calibrationNotes}</p>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* SUBTAB 2: Raw Collected Pool */}
      {subTab === 'raw-pool' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Raw Collected Predictions Pool ({dateReport.dateKey || effectiveDate})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                All raw candidate fixtures, markets, and odds extracted directly from the active approved source websites before independent evaluation and filtering.
                {dateReport.totalRawCollected > dateRawPredictions.length
                  ? ` Showing first ${dateRawPredictions.length} of ${dateReport.totalRawCollected} raw rows (paginated to reduce database egress).`
                  : ''}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter raw pool by source"
                value={rawSourceFilter}
                onChange={(e) => setRawSourceFilter(e.target.value as 'ALL' | SourceId)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
              >
                <option value="ALL">All Active Sources</option>
                <option value="everydaywinningtips">Everyday Winning Tips</option>
                <option value="bet360prediction">Bet360 Prediction</option>
              </select>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={rawSearch}
                  onChange={(e) => setRawSearch(e.target.value)}
                  placeholder="Search raw fixtures..."
                  className="rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
            </div>
          </div>

          <div className="overflow-x-auto max-h-[600px]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-300">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Source / Section</th>
                  <th className="px-3 py-2.5 font-medium">Sport</th>
                  <th className="px-3 py-2.5 font-medium">Fixture</th>
                  <th className="px-3 py-2.5 font-medium">Time</th>
                  <th className="px-3 py-2.5 font-medium">Market / Selection</th>
                  <th className="px-3 py-2.5 font-medium text-right">Odds</th>
                  <th className="px-4 py-2.5 font-medium">Dedup</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {loadingDateData ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      Loading raw candidate pool...
                    </td>
                  </tr>
                ) : filteredRaw.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      No raw predictions match the filter for this date.
                    </td>
                  </tr>
                ) : (
                  filteredRaw.slice(0, 250).map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2">
                        <div className="font-medium text-slate-900 dark:text-white">
                          {r.sourceName}
                          {r.sourceId === 'victorspredict' ? ' (Retired Source)' : ''}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate max-w-[180px]">{r.sectionName}</div>
                      </td>
                      <td className="px-3 py-2">{r.sport}</td>
                      <td className="px-3 py-2">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{r.fixture}</div>
                        <div className="text-[11px] text-slate-500">{r.competition}</div>
                      </td>
                      <td className="px-3 py-2 font-mono tabular-nums">{r.startTime}</td>
                      <td className="px-3 py-2">
                        <span className="text-slate-600 dark:text-slate-300">{r.market}:</span>{' '}
                        <strong className="text-slate-900 dark:text-white">{r.selection}</strong>
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatOdds(r.odds)}</td>
                      <td className="px-4 py-2 font-mono text-[11px]">
                        {r.isDuplicate ? (
                          <span className="text-amber-700 dark:text-amber-400">DUPLICATE</span>
                        ) : (
                          <span className="text-emerald-700 dark:text-emerald-400">UNIQUE</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* SUBTAB 3: Independent Analysis & Decisions */}
      {subTab === 'analysis' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800 space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Independent Analysis, Disagreements &amp; Rejection Audit ({dateReport.dateKey || effectiveDate})
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Compare source website recommendations against BetPulse independent probabilities, disagreements, and rejections on the original markets.
                </p>
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={analysisSearch}
                  onChange={(e) => setAnalysisSearch(e.target.value)}
                  placeholder="Search fixtures or reasons..."
                  className="rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'ALL', label: `All (${datePredictions.length})` },
                  { id: 'PUBLISHED', label: `Published (${datePredictions.filter((p) => p.decision === 'PUBLISHED').length})` },
                  { id: 'RISKY', label: `High Risk (${datePredictions.filter((p) => p.decision === 'RISKY').length})` },
                  { id: 'SOURCE_ONLY', label: `Source Only (${datePredictions.filter((p) => p.decision === 'SOURCE_ONLY').length})` },
                  { id: 'REJECTED', label: `Rejected (${datePredictions.filter((p) => p.decision === 'REJECTED').length})` },
                  {
                    id: 'OVERRIDES',
                    label: `Independent Rejections / Disagreements (${
                      datePredictions.filter(
                        (p) =>
                          p.sourceAgreement === 'ALTERNATIVE_MARKET' ||
                          p.sourceAgreement === 'DISAGREE_SOURCES'
                      ).length
                    })`,
                  },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setAnalysisFilter(f.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer ${
                    analysisFilter === f.id
                      ? 'bg-slate-900 text-white dark:bg-emerald-700'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto max-h-[640px]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-300">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Fixture</th>
                  <th className="px-3 py-2.5 font-medium">Source Pick(s)</th>
                  <th className="px-3 py-2.5 font-medium">BetPulse Final Pick</th>
                  <th className="px-3 py-2.5 font-medium text-right">Est Prob</th>
                  <th className="px-3 py-2.5 font-medium">Agreement</th>
                  <th className="px-3 py-2.5 font-medium">Decision / Tier</th>
                  <th className="px-4 py-2.5 font-medium">Decision &amp; Model Reasoning</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredAnalysis.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      No analyzed predictions match this filter.
                    </td>
                  </tr>
                ) : (
                  filteredAnalysis.map((p) => {
                    const conf = getConfidenceStyle(p.confidence);
                    const agr = formatSourceAgreement(p.sourceAgreement);
                    return (
                      <tr key={p.id} className="align-top hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900 dark:text-white">{p.fixture}</div>
                          <div className="text-[11px] text-slate-500">
                            {p.sport} · {p.competition} · {p.startTime}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5">
                          {p.sourceAttributions.map((s, i) => (
                            <div key={i}>
                              <span className="font-medium">{s.sourceName}:</span> {s.originalSelection}{' '}
                              ({formatOdds(s.odds)})
                            </div>
                          ))}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                            {p.ourSelection}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {p.market} · Odds {formatOdds(p.odds)}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold">
                          {formatPercent(p.estimatedProbability)}
                        </td>
                        <td className={`px-3 py-2.5 font-semibold ${agr.textClass}`}>{agr.label}</td>
                        <td className="px-3 py-2.5">
                          <div className="font-mono font-semibold">{p.decision}</div>
                          <div className={`text-[11px] font-semibold ${conf.textClass}`}>{conf.shortLabel}</div>
                        </td>
                        <td className="px-4 py-2.5 max-w-md text-slate-600 dark:text-slate-300">
                          <div>{p.decisionReason}</div>
                          {p.methodology && (
                            <div className="text-[11px] text-slate-500 mt-0.5">Model: {p.methodology}</div>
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
      )}

      {/* SUBTAB 4: Completed & Settled Games */}
      {subTab === 'settled' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Completed &amp; Settled Games ({dateReport.dateKey || effectiveDate})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {settledGames.length} settled / resolved fixtures ·{' '}
                {datePredictions.length - settledGames.length} awaiting final full-time verification.
              </p>
            </div>
            <button
              type="button"
              disabled={verifyingResults}
              onClick={handleVerifyResults}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${verifyingResults ? 'animate-spin' : ''}`} />
              <span>Re-Verify Scores for {dateReport.dateKey || effectiveDate}</span>
            </button>
          </div>
          <div className="overflow-x-auto max-h-[600px]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-300">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Fixture</th>
                  <th className="px-3 py-2.5 font-medium">Market / Pick</th>
                  <th className="px-3 py-2.5 font-medium text-right">Odds</th>
                  <th className="px-3 py-2.5 font-medium">Outcome</th>
                  <th className="px-3 py-2.5 font-medium">Actual Score</th>
                  <th className="px-4 py-2.5 font-medium">Settlement Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {settledGames.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      No completed or settled matches recorded yet for {dateReport.dateKey || effectiveDate}.
                    </td>
                  </tr>
                ) : (
                  settledGames.map((p) => {
                    const st = getStatusStyle(p.status);
                    return (
                      <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900 dark:text-white">{p.fixture}</div>
                          <div className="text-[11px] text-slate-500">{p.sport} · {p.competition}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          {p.market}: <strong>{p.ourSelection}</strong>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">{formatOdds(p.odds)}</td>
                        <td className={`px-3 py-2.5 font-semibold ${st.textClass}`}>{st.label}</td>
                        <td className="px-3 py-2.5 font-mono font-semibold tabular-nums">{p.actualScore ?? '—'}</td>
                        <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                          {p.settlementNotes ?? '—'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* SUBTAB 5: SportyBet Desk & Settlements */}
      {subTab === 'sportybet' && (
        <div className="space-y-6">
          <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900 space-y-5">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  SportyBet Betting Desk Controls &amp; Verification ({sbDesk?.dateKey ?? effectiveDate})
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Verify candidates against SportyBet Nigeria, approve picks on the SportyBet Desk tab, build approved slips with version retention, refresh live odds, and verify booking codes.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={sbBusy !== null}
                  onClick={() =>
                    handleSportyBetAction('verify-cands', '/api/sportybet/verify-candidates', {})
                  }
                  className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {sbBusy === 'verify-cands' ? 'Verifying...' : '1. Verify Candidates'}
                </button>
                <button
                  type="button"
                  disabled={sbBusy !== null}
                  onClick={() => handleSportyBetAction('gen-all', '/api/sportybet/generate', {})}
                  className="rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {sbBusy === 'gen-all' ? 'Building Approved Slips...' : '2. Build Approved Slips'}
                </button>
                <button
                  type="button"
                  disabled={sbBusy !== null}
                  onClick={() => handleSportyBetAction('refresh-odds', '/api/sportybet/refresh-odds', {})}
                  className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Refresh SportyBet Odds
                </button>
              </div>
            </div>

            <div className="grid gap-4 lg:grid-cols-2 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
              <div className="space-y-2">
                <div className="font-semibold text-slate-800 dark:text-slate-200">
                  Regenerate Individual Slip (Preserves Previous Versions)
                </div>
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      { id: 'BEST_SELECTIONS', label: 'Best Selections' },
                      { id: 'TWO_ODDS', label: 'Top 2 Strong Picks' },
                      { id: 'THREE_TO_SEVEN_ODDS', label: 'Up to 7 Strong Picks' },
                      { id: 'TEN_ODDS', label: 'Extended Strong Picks' },
                      { id: 'MAXIMUM_ODDS', label: 'Extended Strong Accumulator' },
                    ] as Array<{ id: SlipCategory; label: string }>
                  ).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      disabled={sbBusy !== null}
                      onClick={() =>
                        handleSportyBetAction(`regen-${c.id}`, '/api/sportybet/regenerate-slip', {
                          category: c.id,
                        })
                      }
                      className="rounded-md border border-slate-200 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      Regenerate {c.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="font-medium text-slate-700 dark:text-slate-300">
                    Maximum Odds Selection Cap (3–25):
                    <input
                      type="number"
                      min={3}
                      max={25}
                      value={sbMaxCap}
                      onChange={(e) => setSbMaxCap(Number(e.target.value))}
                      className="ml-2 w-20 rounded-md border border-slate-200 bg-white px-2 py-1 text-right font-mono dark:border-slate-700 dark:bg-slate-800"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={sbBusy !== null}
                    onClick={() =>
                      handleSportyBetAction('save-cap', '/api/sportybet/config', {
                        maxSelectionsCap: sbMaxCap,
                      })
                    }
                    className="rounded-md bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800 dark:bg-emerald-700 cursor-pointer"
                  >
                    Save Cap
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={verifyCodeInput}
                    onChange={(e) => setVerifyCodeInput(e.target.value.toUpperCase())}
                    placeholder="Verify SportyBet code (e.g. V9GU9Q)"
                    className="flex-1 min-w-[200px] rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono dark:border-slate-700 dark:bg-slate-800"
                  />
                  <button
                    type="button"
                    disabled={!verifyCodeInput.trim() || sbBusy !== null}
                    onClick={() =>
                      handleSportyBetAction('verify-code', '/api/sportybet/verify-code', {
                        code: verifyCodeInput.trim(),
                      })
                    }
                    className="rounded-md border border-slate-200 px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Verify Booking Code
                  </button>
                </div>
              </div>
            </div>
          </section>

          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                SportyBet Combination &amp; Accumulator Settlement History ({sbDesk?.dateKey ?? effectiveDate})
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Category</th>
                    <th className="px-3 py-2.5 font-medium">Ver</th>
                    <th className="px-3 py-2.5 font-medium text-right">Legs (Settled)</th>
                    <th className="px-3 py-2.5 font-medium text-right">Odds / Void-Adj</th>
                    <th className="px-3 py-2.5 font-medium">Booking Code</th>
                    <th className="px-3 py-2.5 font-medium">Code Status</th>
                    <th className="px-3 py-2.5 font-medium">Accumulator Settlement</th>
                    <th className="px-4 py-2.5 font-medium">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(sbDesk?.versionHistory ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-6 text-center text-slate-500">
                        No SportyBet slip versions recorded for this date yet.
                      </td>
                    </tr>
                  ) : (
                    (sbDesk?.versionHistory ?? []).map((h) => (
                      <tr key={h.id}>
                        <td className="px-4 py-2.5 font-medium">
                          {h.categoryLabel} {h.isActive ? '(Active)' : '(Archived)'}
                        </td>
                        <td className="px-3 py-2.5 font-mono">v{h.version}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {h.selections.length} ({h.settledLegCount ?? 0})
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {h.combinedOdds > 0 ? h.combinedOdds.toFixed(2) : '—'}
                          {h.effectiveSettledOdds != null &&
                          h.combinedOdds > 0 &&
                          Math.abs(h.effectiveSettledOdds - h.combinedOdds) > 0.01
                            ? ` / ${h.effectiveSettledOdds.toFixed(2)}`
                            : ''}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-semibold">{h.bookingCode ?? '—'}</td>
                        <td className="px-3 py-2.5 font-mono">{h.bookingCodeStatus}</td>
                        <td className="px-3 py-2.5 font-semibold">
                          {formatAccumulatorStatus(h.settlementStatus)}
                        </td>
                        <td className="px-4 py-2.5">
                          {h.selections.length > 0 && h.bookingCodeStatus !== 'VERIFIED' && (
                            <button
                              type="button"
                              disabled={sbBusy !== null}
                              onClick={() =>
                                handleSportyBetAction(`retry-${h.id}`, '/api/sportybet/retry-code', {
                                  slipId: h.id,
                                })
                              }
                              className="rounded border border-slate-200 px-2 py-1 text-[11px] font-medium hover:bg-slate-50 dark:border-slate-700 cursor-pointer"
                            >
                              Retry Code
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <div className="grid gap-6 lg:grid-cols-2">
            <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Unavailable / Unmatched SportyBet Markets ({sbDesk?.unavailableVerifications.length ?? 0})
                </h2>
              </div>
              <div className="overflow-x-auto max-h-80">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-100 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <tr>
                      <th className="px-4 py-2 font-medium">Fixture</th>
                      <th className="px-3 py-2 font-medium">Market / Pick</th>
                      <th className="px-4 py-2 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(sbDesk?.unavailableVerifications ?? []).length === 0 ? (
                      <tr>
                        <td colSpan={3} className="px-4 py-6 text-center text-slate-500">
                          No unavailable SportyBet markets logged for this date.
                        </td>
                      </tr>
                    ) : (
                      (sbDesk?.unavailableVerifications ?? []).slice(0, 40).map((u) => (
                        <tr key={u.id}>
                          <td className="px-4 py-2">
                            <div className="font-medium">{u.fixture}</div>
                            {u.matchDetails && (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {u.matchDetails}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-slate-600 dark:text-slate-300">
                            {u.market}: {u.selection}
                          </td>
                          <td className="px-4 py-2 font-mono text-amber-700 dark:text-amber-400">
                            <div>{u.availabilityStatus}</div>
                            {u.matchConfidence !== undefined && u.matchConfidence !== null && (
                              <div className="text-[11px] text-slate-500">
                                Match conf: {u.matchConfidence}%
                              </div>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  SportyBet Integration Request Logs
                </h2>
              </div>
              <div className="overflow-x-auto max-h-80">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-100 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <tr>
                      <th className="px-4 py-2 font-medium">Operation</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                      <th className="px-4 py-2 font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {sbLogs.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="px-4 py-6 text-center text-slate-500">
                          No SportyBet API requests logged yet.
                        </td>
                      </tr>
                    ) : (
                      sbLogs.slice(0, 40).map((log) => (
                        <tr key={log.id}>
                          <td className="px-4 py-2 font-mono">{log.operation}</td>
                          <td
                            className={`px-3 py-2 font-semibold ${
                              log.status === 'OK'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-rose-700 dark:text-rose-400'
                            }`}
                          >
                            {log.status}
                          </td>
                          <td className="px-4 py-2 text-slate-600 dark:text-slate-300">{log.message}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      )}

      {subTab === 'safety' && (
        <AdminSafetyControls
          dateKey={effectiveDate === 'today' ? status.lagosDateKey : effectiveDate}
          adminPasscode={adminPasscode}
          passcodeRequired={passcodeRequired}
        />
      )}
    </div>
  );
}
