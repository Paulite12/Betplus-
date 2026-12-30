import { useCallback, useEffect, useState } from 'react';
import { Menu, Play, X } from 'lucide-react';
import type {
  AnalyzedPrediction,
  DailyReport,
  FootballRejectionBreakdown,
  NonFootballResearchOverview,
  RatingsLeagueSummary,
  RawPrediction,
  ScanDiagnosticsReport,
  SportyBetVerificationRecord,
  SystemStatusResponse,
} from './types/prediction';
import { DailyDashboard } from './components/DailyDashboard';
import { SportyBetDesk } from './components/SportyBetDesk';
import { ArchiveView } from './components/ArchiveView';
import { PerformanceView } from './components/PerformanceView';
import { AdminConsole } from './components/AdminConsole';
import {
  buildAdminHeaders,
  getStoredAdminPasscode,
  setStoredAdminPasscode,
} from './utils/adminAuth';

type ActivePage = 'dashboard' | 'sportybet' | 'archive' | 'performance' | 'admin';

const DEFAULT_STATUS: SystemStatusResponse = {
  lagosDateKey: '',
  lagosDisplayDate: '',
  lagosTimeFormatted: '',
  nextScheduledScan: '',
  schedulerActive: true,
  schedulerCron: '0 7 * * *',
  schedulerAuthority: 'external',
  resultsCheckIntervalMinutes: 30,
  isPipelineRunning: false,
  databaseConfigured: true,
  activeJob: null,
  recentJobs: [],
  lastSuccessfulScan: null,
  activeModelVersion: 'v2.4.0-durable-multi-sport',
  providers: [],
};

const DEFAULT_REPORT: DailyReport = {
  dateKey: '',
  displayDate: '',
  publishedAt: '',
  status: 'NOT_RUN',
  modelVersion: 'v2.4.0-durable-multi-sport',
  totalWebsitesScanned: 0,
  totalSectionsDiscovered: 0,
  totalSectionsScanned: 0,
  totalRawCollected: 0,
  totalUniqueFixtures: 0,
  totalPublished: 0,
  totalRisky: 0,
  totalRejected: 0,
  totalSourceOnly: 0,
  sportsCovered: [],
  coverageReports: [],
};

export default function App() {
  const [activePage, setActivePage] = useState<ActivePage>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(false);
  const [status, setStatus] = useState<SystemStatusResponse>(DEFAULT_STATUS);
  const [report, setReport] = useState<DailyReport>(DEFAULT_REPORT);
  const [predictions, setPredictions] = useState<AnalyzedPrediction[]>([]);
  const [rawPredictions, setRawPredictions] = useState<RawPrediction[]>([]);
  const [rawCountsBySource, setRawCountsBySource] = useState<Record<string, number>>({});
  const [nonFootballResearch, setNonFootballResearch] = useState<NonFootballResearchOverview | null>(null);
  const [footballRejectionBreakdown, setFootballRejectionBreakdown] = useState<FootballRejectionBreakdown | null>(null);
  const [ratingsSummary, setRatingsSummary] = useState<RatingsLeagueSummary[]>([]);
  const [diagnostics, setDiagnostics] = useState<ScanDiagnosticsReport | null>(null);
  const [sportybetVerifications, setSportybetVerifications] = useState<SportyBetVerificationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningPipeline, setRunningPipeline] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [showPasscodePrompt, setShowPasscodePrompt] = useState(false);
  const [passcodeInput, setPasscodeInput] = useState(() => getStoredAdminPasscode());

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  const fetchDashboardData = useCallback(async () => {
    try {
      const [statusRes, dailyRes, diagRes] = await Promise.all([
        fetch('/api/status'),
        fetch('/api/daily/today?includeRaw=0'),
        fetch('/api/daily/today/diagnostics'),
      ]);
      if (statusRes.ok) {
        const s = (await statusRes.json()) as SystemStatusResponse;
        setStatus(s);
        setRunningPipeline(s.isPipelineRunning || Boolean(s.activeJob));
      }
      if (dailyRes.ok) {
        const d = (await dailyRes.json()) as {
          report: DailyReport;
          predictions: AnalyzedPrediction[];
          rawPredictions: RawPrediction[];
          rawCountsBySource?: Record<string, number>;
          nonFootballResearch?: NonFootballResearchOverview | null;
          footballRejectionBreakdown?: FootballRejectionBreakdown | null;
          ratingsSummary?: RatingsLeagueSummary[];
          sportybetVerifications?: SportyBetVerificationRecord[];
        };
        setReport(d.report);
        setPredictions(d.predictions ?? []);
        setRawPredictions(d.rawPredictions ?? []);
        setRawCountsBySource(d.rawCountsBySource ?? {});
        setNonFootballResearch(d.nonFootballResearch ?? null);
        setFootballRejectionBreakdown(d.footballRejectionBreakdown ?? null);
        setRatingsSummary(d.ratingsSummary ?? []);
        setSportybetVerifications(d.sportybetVerifications ?? []);
      }
      if (diagRes.ok) {
        const dg = (await diagRes.json()) as { diagnostics?: ScanDiagnosticsReport | null };
        setDiagnostics(dg.diagnostics ?? null);
      }
      setBannerError(null);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to reach backend API.');
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchStatusOnly = useCallback(async () => {
    try {
      const statusRes = await fetch('/api/status');
      if (!statusRes.ok) return;
      const s = (await statusRes.json()) as SystemStatusResponse;
      const wasActive = runningPipeline || status.isPipelineRunning || Boolean(status.activeJob);
      const nowActive = s.isPipelineRunning || Boolean(s.activeJob);
      setStatus(s);
      setRunningPipeline(nowActive);
      // Only re-fetch heavy daily predictions & diagnostics once when a job finishes.
      if (wasActive && !nowActive) {
        void fetchDashboardData();
      }
    } catch {
      // Keep current state on transient status poll failures
    }
  }, [runningPipeline, status.isPipelineRunning, status.activeJob, fetchDashboardData]);

  useEffect(() => {
    void fetchDashboardData();
  }, [fetchDashboardData]);

  // Poll ONLY lightweight /api/status every 6s while a job is running (never pull 1 MB+ predictions/diagnostics in a loop).
  useEffect(() => {
    if (!runningPipeline && !status.isPipelineRunning && !status.activeJob) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void fetchStatusOnly();
    }, 6000);
    return () => window.clearInterval(timer);
  }, [runningPipeline, status.isPipelineRunning, status.activeJob, fetchStatusOnly]);

  const handleRunAnalysis = async (overridePasscode?: string) => {
    if (runningPipeline || status.isPipelineRunning) return;
    setRunningPipeline(true);
    setBannerError(null);
    try {
      const res = await fetch('/api/pipeline/run', {
        method: 'POST',
        headers: buildAdminHeaders(overridePasscode),
      });
      const data = await res.json();
      if (res.status === 401) {
        setShowPasscodePrompt(true);
        setBannerError(data.error || 'Admin passcode required to trigger a manual scan.');
        setRunningPipeline(false);
      } else if (!res.ok) {
        setBannerError(data.error || 'Analysis run could not be started.');
        setRunningPipeline(false);
      } else {
        setShowPasscodePrompt(false);
        await fetchDashboardData();
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Network error during analysis run.');
      setRunningPipeline(false);
    }
  };

  const handleSubmitPasscode = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = passcodeInput.trim();
    if (!cleaned) return;
    setStoredAdminPasscode(cleaned);
    setShowPasscodePrompt(false);
    void handleRunAnalysis(cleaned);
  };

  const navItems: Array<{ id: ActivePage; label: string }> = [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'sportybet', label: 'SportyBet Desk' },
    { id: 'archive', label: 'Archive' },
    { id: 'performance', label: 'Performance' },
    { id: 'admin', label: 'Admin' },
  ];

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] dark:bg-[#0B1120] dark:text-[#F1F5F9]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-900/95">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
          {/* Zone 1: Single-line brand wordmark */}
          <a
            href="#dashboard"
            onClick={(e) => {
              e.preventDefault();
              setActivePage('dashboard');
            }}
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            BetPulse AI
          </a>

          {/* Zone 2: concise single-line text nav links */}
          <nav className="hidden md:flex items-center gap-6" aria-label="Primary navigation">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActivePage(item.id)}
                className={`border-b-2 py-1 text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  activePage === item.id
                    ? 'border-emerald-700 text-slate-900 dark:border-emerald-400 dark:text-white'
                    : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: 1 primary action (+ mobile menu button on small viewports) */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={runningPipeline}
              onClick={() => void handleRunAnalysis()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{runningPipeline ? 'Job Running...' : 'Run Analysis Now'}</span>
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle navigation menu"
              aria-expanded={mobileMenuOpen}
              className="inline-flex md:hidden items-center justify-center rounded-lg border border-slate-200 p-2 text-slate-700 dark:border-slate-700 dark:text-slate-200"
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Mobile navigation drawer */}
        {mobileMenuOpen && (
          <nav className="md:hidden border-t border-slate-200 bg-white px-4 py-2 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-col gap-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActivePage(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`rounded-md px-3 py-2 text-left text-sm font-medium ${
                    activePage === item.id
                      ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-white'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </nav>
        )}
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        {status.databaseConfigured === false && (
          <div
            role="status"
            className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <strong>Supabase PostgreSQL not configured on this runtime:</strong> set{' '}
            <code className="font-mono text-xs">SUPABASE_DB_URL</code> in the server environment to load persistent daily scans, SportyBet Desk records, and background jobs.
          </div>
        )}

        {status.activeJob && (
          <div
            role="status"
            className="mb-6 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-100"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold">
                Background Job Active: {status.activeJob.jobType} ({status.activeJob.currentStage})
              </span>
              <span className="font-mono tabular-nums font-semibold">
                {status.activeJob.progressPercent}% · Attempt {status.activeJob.attempt}/{status.activeJob.maxAttempts}
              </span>
            </div>
            {status.activeJob.checkpoint?.message && (
              <p className="mt-1 text-emerald-800 dark:text-emerald-300">
                {status.activeJob.checkpoint.message}
              </p>
            )}
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-emerald-200 dark:bg-emerald-900">
              <div
                className="h-full bg-emerald-700 transition-all duration-300 dark:bg-emerald-400"
                style={{ width: `${Math.max(4, status.activeJob.progressPercent)}%` }}
              />
            </div>
          </div>
        )}

        {bannerError && (
          <div
            role="alert"
            className="mb-6 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-200 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
          >
            <span>{bannerError}</span>
            {showPasscodePrompt && (
              <form onSubmit={handleSubmitPasscode} className="flex flex-wrap items-center gap-2 shrink-0">
                <input
                  type="password"
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder="Enter admin passcode"
                  aria-label="Admin passcode"
                  className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-rose-800 dark:bg-slate-900 dark:text-white"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-emerald-700 cursor-pointer"
                >
                  Unlock &amp; Run
                </button>
              </form>
            )}
          </div>
        )}

        {activePage === 'dashboard' && (
          <DailyDashboard
            status={status}
            report={report}
            predictions={predictions}
            rawPredictions={rawPredictions}
            rawCountsBySource={rawCountsBySource}
            nonFootballResearch={nonFootballResearch}
            footballRejectionBreakdown={footballRejectionBreakdown}
            ratingsSummary={ratingsSummary}
            diagnostics={diagnostics}
            sportybetVerifications={sportybetVerifications}
            loading={loading}
            runningPipeline={runningPipeline}
            onRunAnalysis={() => void handleRunAnalysis()}
            darkMode={darkMode}
            onToggleDarkMode={() => setDarkMode((d) => !d)}
          />
        )}

        {activePage === 'sportybet' && (
          <SportyBetDesk
            lagosDateKey={status.lagosDateKey}
            isPipelineRunning={runningPipeline}
            onRefreshParent={fetchDashboardData}
          />
        )}
        {activePage === 'archive' && <ArchiveView />}
        {activePage === 'performance' && <PerformanceView />}
        {activePage === 'admin' && (
          <AdminConsole
            status={status}
            report={report}
            runningPipeline={runningPipeline}
            onRunAnalysis={handleRunAnalysis}
            onRefreshData={fetchDashboardData}
          />
        )}
      </main>

      <footer className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2">
        <span>BetPulse AI — Independent Multi-Sport Prediction, SportyBet Desk &amp; Results System</span>
        <span>
          Open data: Tennis via Sackmann forks (CC BY-NC-SA 4.0) · Ice Hockey via{' '}
          <a
            href="https://www.openligadb.de"
            target="_blank"
            rel="noreferrer"
            className="underline hover:text-slate-700 dark:hover:text-slate-200"
          >
            OpenLigaDB
          </a>{' '}
          (ODbL 1.0). All probabilities are statistical estimates, never guarantees.
        </span>
      </footer>
    </div>
  );
}
