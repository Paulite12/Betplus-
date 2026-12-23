import { useMemo, useState } from 'react';
import { AlertCircle, ChevronDown, ChevronUp, Play, Search, Sun, Moon } from 'lucide-react';
import type {
  AnalyzedPrediction,
  DailyReport,
  FootballRejectionBreakdown,
  NonFootballResearchOverview,
  RatingsLeagueSummary,
  RawPrediction,
  ScanDiagnosticsReport,
  SourceCoverageReport,
  SourceId,
  SportyBetVerificationRecord,
  SystemStatusResponse,
} from '../types/prediction';
import {
  formatBannerDisplayDate,
  formatIsoTimestamp,
  getCanonicalConfidence,
} from '../utils/formatters';
import { PredictionCard } from './PredictionCard';
import { ScanDiagnosticsPanel } from './ScanDiagnosticsPanel';
import { SourceCoveragePanel } from './SourceCoveragePanel';

interface DailyDashboardProps {
  status: SystemStatusResponse;
  report: DailyReport;
  predictions: AnalyzedPrediction[];
  rawPredictions: RawPrediction[];
  rawCountsBySource?: Record<string, number>;
  nonFootballResearch?: NonFootballResearchOverview | null;
  footballRejectionBreakdown?: FootballRejectionBreakdown | null;
  ratingsSummary?: RatingsLeagueSummary[];
  diagnostics?: ScanDiagnosticsReport | null;
  sportybetVerifications?: SportyBetVerificationRecord[];
  loading: boolean;
  runningPipeline: boolean;
  onRunAnalysis: () => void;
  darkMode: boolean;
  onToggleDarkMode: () => void;
}

type DashboardSubTab = 'today' | 'matched' | 'by-sport' | 'by-source' | 'audit' | 'diagnostics' | 'candidates';

const SOURCE_OPTIONS: Array<{ id: SourceId | 'ALL'; label: string }> = [
  { id: 'ALL', label: 'All Sources' },
  { id: 'everydaywinningtips', label: 'Everyday Winning Tips' },
  { id: 'bet360prediction', label: 'Bet360 Prediction' },
];

export function DailyDashboard({
  status,
  report,
  predictions,
  rawPredictions,
  rawCountsBySource = {},
  nonFootballResearch = null,
  footballRejectionBreakdown = null,
  ratingsSummary = [],
  diagnostics = null,
  sportybetVerifications = [],
  loading,
  runningPipeline,
  onRunAnalysis,
  darkMode,
  onToggleDarkMode,
}: DailyDashboardProps) {
  const [subTab, setSubTab] = useState<DashboardSubTab | null>(null);
  const [sportFilter, setSportFilter] = useState<string>('ALL');
  const [sourceFilter, setSourceFilter] = useState<SourceId | 'ALL'>('ALL');
  const [confidenceFilter, setConfidenceFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedAuditSource, setExpandedAuditSource] = useState<string | null>(null);

  const verificationByPredId = useMemo(() => {
    const map = new Map<string, SportyBetVerificationRecord>();
    for (const v of sportybetVerifications) {
      map.set(v.predictionId, v);
    }
    return map;
  }, [sportybetVerifications]);

  const publishedList = useMemo(() => {
    const isStrict85Edition = (report.modelVersion ?? '').startsWith('v2.1');
    return predictions.filter((p) => {
      if (p.decision !== 'PUBLISHED') return false;
      if (!isStrict85Edition) return true;
      return getCanonicalConfidence(p.confidence) === 'VERY STRONG' && p.estimatedProbability >= 0.85;
    });
  }, [predictions, report.modelVersion]);

  const supportedMatchedList = useMemo(() => {
    const publishedIds = new Set(publishedList.map((p) => p.id));
    return predictions
      .filter((p) => {
        if (publishedIds.has(p.id)) return false;
        if (p.decision === 'REJECTED') return false;
        const v = verificationByPredId.get(p.id);
        return Boolean(
          v &&
            (v.availabilityStatus === 'VERIFIED' || v.availabilityStatus === 'ODDS_CHANGED') &&
            typeof v.sportybetOdds === 'number' &&
            v.sportybetOdds >= 1.05
        );
      })
      .sort((a, b) => {
        const va = verificationByPredId.get(a.id);
        const vb = verificationByPredId.get(b.id);
        const ra = va?.expectedReturnPer100 ?? -1;
        const rb = vb?.expectedReturnPer100 ?? -1;
        if (Math.abs(rb - ra) >= 0.25) return rb - ra;
        return (va?.marketMargin ?? 1) - (vb?.marketMargin ?? 1);
      });
  }, [predictions, publishedList, verificationByPredId]);

  const activeSubTab: DashboardSubTab =
    subTab ?? (publishedList.length === 0 && supportedMatchedList.length > 0 ? 'matched' : 'today');

  const availableSports = useMemo(() => {
    const source =
      activeSubTab === 'candidates'
        ? predictions
        : activeSubTab === 'matched'
          ? supportedMatchedList
          : publishedList;
    const set = new Set<string>(source.map((p) => p.sport));
    return ['ALL', ...Array.from(set).sort()];
  }, [activeSubTab, predictions, supportedMatchedList, publishedList]);

  const filteredPublished = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return publishedList.filter((p) => {
      if (sportFilter !== 'ALL' && p.sport !== sportFilter) return false;
      if (sourceFilter !== 'ALL' && !p.sourceIds.includes(sourceFilter)) return false;
      if (confidenceFilter !== 'ALL') {
        const tier = getCanonicalConfidence(p.confidence);
        if (confidenceFilter === 'STRONG_OR_BETTER') {
          if (tier !== 'VERY STRONG' && tier !== 'STRONG') return false;
        } else if (tier !== confidenceFilter) {
          return false;
        }
      }
      if (q) {
        const hay = `${p.fixture} ${p.competition} ${p.market} ${p.ourSelection} ${p.sport}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [publishedList, sportFilter, sourceFilter, confidenceFilter, searchQuery]);

  const filteredMatched = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return supportedMatchedList.filter((p) => {
      if (sportFilter !== 'ALL' && p.sport !== sportFilter) return false;
      if (sourceFilter !== 'ALL' && !p.sourceIds.includes(sourceFilter)) return false;
      if (q) {
        const hay = `${p.fixture} ${p.competition} ${p.market} ${p.ourSelection} ${p.sport}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [supportedMatchedList, sportFilter, sourceFilter, searchQuery]);

  const independentOverrideCount = useMemo(
    () =>
      predictions.filter(
        (p) =>
          p.sourceAgreement === 'ALTERNATIVE_MARKET' || p.sourceAgreement === 'DISAGREE_SOURCES'
      ).length,
    [predictions]
  );

  const filteredCandidates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return predictions.filter((p) => {
      if (sportFilter !== 'ALL' && p.sport !== sportFilter) return false;
      if (sourceFilter !== 'ALL' && !p.sourceIds.includes(sourceFilter)) return false;
      if (confidenceFilter !== 'ALL') {
        const tier = getCanonicalConfidence(p.confidence);
        if (confidenceFilter === 'STRONG_OR_BETTER') {
          if (tier !== 'VERY STRONG' && tier !== 'STRONG') return false;
        } else if (tier !== confidenceFilter) {
          return false;
        }
      }
      if (q) {
        const hay = `${p.fixture} ${p.competition} ${p.market} ${p.ourSelection} ${p.decisionReason}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [predictions, sportFilter, sourceFilter, confidenceFilter, searchQuery]);

  const sportGroups = useMemo(() => {
    const source = publishedList.length > 0 ? [...publishedList, ...supportedMatchedList] : supportedMatchedList;
    const map = new Map<string, AnalyzedPrediction[]>();
    for (const p of source) {
      const list = map.get(p.sport) ?? [];
      list.push(p);
      map.set(p.sport, list);
    }
    return Array.from(map.entries()).sort((a, b) => b[1].length - a[1].length);
  }, [publishedList, supportedMatchedList]);

  return (
    <div className="space-y-6">
      {/* Daily Date Masthead & Status Overview */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold tracking-wider text-emerald-700 dark:text-emerald-400">
              TODAY&apos;S BETPULSE PREDICTIONS · WEST AFRICA TIME (WAT)
            </p>
            <h1 className="mt-1 font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
              {formatBannerDisplayDate(report.displayDate || status.lagosDisplayDate)}
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              <span>
                Status:{' '}
                <strong
                  className={
                    report.status === 'COMPLETE'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : report.status === 'PARTIAL'
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-slate-700 dark:text-slate-200'
                  }
                >
                  {report.status === 'NOT_RUN' ? 'Awaiting Daily Scan' : report.status}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Last scan: <span className="font-mono tabular-nums">{formatIsoTimestamp(status.lastSuccessfulScan)}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Next scheduled: <span className="font-mono tabular-nums">{formatIsoTimestamp(status.nextScheduledScan)}</span>
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onToggleDarkMode}
            aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            <span>{darkMode ? 'Light' : 'Dark'}</span>
          </button>
        </div>

        {/* Clean Tabular Pipeline Metrics Grid */}
        <div className="mt-6 pt-5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-5 gap-4">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Websites Scanned</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
              {report.totalWebsitesScanned} / 2
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Sections Found</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
              {report.totalSectionsDiscovered}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Sections Scanned</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
              {report.totalSectionsScanned}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Raw Collected</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
              {report.totalRawCollected}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Unique Fixtures</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
              {report.totalUniqueFixtures}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Value Eligible</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
              {publishedList.length}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">SportyBet Matched</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
              {supportedMatchedList.length}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Source Only</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-600 dark:text-slate-300">
              {report.totalSourceOnly ?? predictions.filter((p) => p.decision === 'SOURCE_ONLY').length}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">High Risk / Rejected</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-rose-700 dark:text-rose-400">
              {report.totalRisky + report.totalRejected}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Sports Covered</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
              {report.sportsCovered.length}
            </div>
          </div>
        </div>

        {(report.regressionAlerts ?? []).length > 0 && (
          <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200">
            <div className="font-semibold">Source Coverage Regression Alert</div>
            <ul className="mt-1 list-disc pl-4 space-y-0.5">
              {(report.regressionAlerts ?? []).map((alert, idx) => (
                <li key={idx}>{alert}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Segmented Dashboard Sub-Navigation */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          role="tablist"
          aria-label="Dashboard views"
          className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1 dark:bg-slate-800"
        >
          {(
            [
              { id: 'matched', label: `SportyBet Matched (${supportedMatchedList.length})` },
              { id: 'today', label: `Value Picks (${publishedList.length})` },
              { id: 'by-sport', label: `By Sport (${sportGroups.length})` },
              { id: 'by-source', label: 'By Source' },
              { id: 'audit', label: 'Daily Source Audit' },
              { id: 'diagnostics', label: 'Scan Diagnostics' },
              { id: 'candidates', label: `Full Candidate Pool (${predictions.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={activeSubTab === t.id}
              onClick={() => {
                if (t.id !== 'candidates' && (confidenceFilter === 'HIGH RISK' || confidenceFilter === 'REJECTED')) {
                  setConfidenceFilter('ALL');
                }
                setSportFilter('ALL');
                setSubTab(t.id);
              }}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeSubTab === t.id
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {(activeSubTab === 'today' || activeSubTab === 'matched' || activeSubTab === 'candidates') && (
          <div className="relative w-full sm:w-72">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search team, league, or market..."
              aria-label="Search team, league, or market"
              className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
        )}
      </div>

      {/* Filter Bar for Today, Matched & Candidate Pool */}
      {(activeSubTab === 'today' || activeSubTab === 'matched' || activeSubTab === 'candidates') && predictions.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 mr-1">Sport:</span>
            {availableSports.map((sp) => (
              <button
                key={sp}
                type="button"
                onClick={() => setSportFilter(sp)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  sportFilter === sp
                    ? 'bg-slate-900 text-white dark:bg-emerald-600'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {sp === 'ALL' ? 'All Sports' : sp}
              </button>
            ))}
          </div>

          <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 mr-1">Source:</span>
            {SOURCE_OPTIONS.map((src) => (
              <button
                key={src.id}
                type="button"
                onClick={() => setSourceFilter(src.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  sourceFilter === src.id
                    ? 'bg-slate-900 text-white dark:bg-emerald-600'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {src.label}
              </button>
            ))}
          </div>

          {(activeSubTab === 'today' || activeSubTab === 'candidates') && (
            <>
              <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <span>Tier:</span>
                <select
                  value={confidenceFilter}
                  onChange={(e) => setConfidenceFilter(e.target.value)}
                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  <option value="ALL">
                    {activeSubTab === 'today' ? 'All Desk-Eligible (VS / S / M)' : 'All Classifications'}
                  </option>
                  <option value="STRONG_OR_BETTER">Very Strong &amp; Strong</option>
                  <option value="VERY STRONG">Very Strong Only</option>
                  <option value="STRONG">Strong Only</option>
                  <option value="MODERATE">Moderate Only</option>
                  {activeSubTab === 'candidates' && (
                    <>
                      <option value="HIGH RISK">High Risk Only</option>
                      <option value="SOURCE ONLY">Source Only (Unmodelled)</option>
                      <option value="REJECTED">Rejected Only</option>
                    </>
                  )}
                </select>
              </label>
            </>
          )}
        </div>
      )}

      {/* Loading / Empty States */}
      {loading && (
        <div className="space-y-3" aria-label="Loading predictions">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-36 animate-pulse rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
            />
          ))}
        </div>
      )}

      {!loading && report.status === 'NOT_RUN' && (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <AlertCircle className="mx-auto h-8 w-8 text-slate-400" aria-hidden="true" />
          <h2 className="mt-3 text-lg font-semibold text-slate-900 dark:text-white">
            {runningPipeline
              ? `Scanning Today's Predictions (${report.displayDate || status.lagosDisplayDate})...`
              : `No Daily Report Published Yet for ${report.displayDate || status.lagosDisplayDate}`}
          </h2>
          <p className="mx-auto mt-1.5 max-w-xl text-sm text-slate-600 dark:text-slate-400">
            {runningPipeline
              ? 'Collecting fixtures from Everyday Winning Tips and Bet360 Prediction, running quantitative calibration, and verifying SportyBet Nigeria markets. Results will appear automatically.'
              : 'The automated scheduler runs every morning at 07:00 Africa/Lagos time across Everyday Winning Tips and Bet360 Prediction. You can also trigger a live scan immediately.'}
          </p>
          <button
            type="button"
            disabled={runningPipeline}
            onClick={onRunAnalysis}
            className="mt-5 inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="h-4 w-4" aria-hidden="true" />
            <span>{runningPipeline ? 'Scanning & Analyzing...' : 'Run Analysis Now'}</span>
          </button>
        </div>
      )}

      {/* SUBTAB 0: Live SportyBet-Matched Picks (market-based, not independent) */}
      {!loading && report.status !== 'NOT_RUN' && activeSubTab === 'matched' && (
        <div className="space-y-3" data-testid="matched-predictions-list">
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
            <strong>{supportedMatchedList.length} live SportyBet-matched prediction(s)</strong> ranked by expected return per 100 staked and lowest bookmaker margin.{' '}
            {publishedList.length === 0
              ? 'Strict Value lane has 0 picks beating the de-vigged closing-odds baseline today, so these are labelled '
              : 'Alongside Value picks, these additional matched picks are labelled '}
            <strong>market-based (not independent)</strong>. Open <strong>SportyBet Desk</strong> for built tickets and booking codes.
          </div>
          {filteredMatched.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
              No live SportyBet-matched predictions match the current filters.
            </div>
          ) : (
            filteredMatched.map((pred) => (
              <PredictionCard
                key={pred.id}
                prediction={pred}
                sportybetVerification={verificationByPredId.get(pred.id) ?? null}
              />
            ))
          )}
        </div>
      )}

      {/* SUBTAB 1: Today's Strict Value Picks */}
      {!loading && report.status !== 'NOT_RUN' && activeSubTab === 'today' && (
        <div className="space-y-3" data-testid="predictions-list">
          {filteredPublished.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
              <p>
                0 predictions beat the de-vigged closing-odds market under the strict Value lane today (EV_cons ≥ 0).
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {supportedMatchedList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSportFilter('ALL');
                      setSubTab('matched');
                    }}
                    className="rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 cursor-pointer"
                  >
                    View SportyBet Matched ({supportedMatchedList.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSubTab('diagnostics')}
                  className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-700 dark:hover:bg-slate-600 cursor-pointer"
                >
                  Open Scan Diagnostics Funnel
                </button>
                <button
                  type="button"
                  onClick={() => setSubTab('candidates')}
                  className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Inspect Full Candidate Pool ({predictions.length})
                </button>
              </div>
            </div>
          ) : (
            filteredPublished.map((pred) => (
              <PredictionCard
                key={pred.id}
                prediction={pred}
                sportybetVerification={verificationByPredId.get(pred.id) ?? null}
              />
            ))
          )}
        </div>
      )}

      {/* SUBTAB 2: Predictions by Sport */}
      {!loading && report.status !== 'NOT_RUN' && activeSubTab === 'by-sport' && (
        <div className="space-y-6">
          {sportGroups.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
              No Value or live SportyBet-matched predictions are available yet for today. Inspect the Full Candidate Pool tab to review all {predictions.length} collected selections.
            </div>
          ) : (
            sportGroups.map(([sport, items]) => {
              const valCount = items.filter((p) => p.decision === 'PUBLISHED').length;
              const mktCount = items.length - valCount;
              return (
              <section key={sport} className="space-y-3">
                <div className="flex items-baseline justify-between border-b border-slate-200 pb-2 dark:border-slate-800">
                  <h2 className="text-lg font-semibold text-slate-900 dark:text-white">{sport}</h2>
                  <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                    {valCount > 0 ? `${valCount} Value · ` : ''}
                    {mktCount > 0 ? `${mktCount} SportyBet-matched (market-based)` : `${items.length} qualified`}
                  </span>
                </div>
                <div className="space-y-3">
                  {items.map((p) => (
                    <PredictionCard
                      key={p.id}
                      prediction={p}
                      sportybetVerification={verificationByPredId.get(p.id) ?? null}
                    />
                  ))}
                </div>
              </section>
              );
            })
          )}

          {footballRejectionBreakdown && footballRejectionBreakdown.nonQualified > 0 && (
            <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Football Non-Qualification Reason-Code Breakdown
                  </h2>
                  <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                    {footballRejectionBreakdown.qualified} qualified ·{' '}
                    {footballRejectionBreakdown.nonQualified} excluded of{' '}
                    {footballRejectionBreakdown.totalFootball} analyzed (
                    {footballRejectionBreakdown.byDecision.REJECTED} rejected ·{' '}
                    {footballRejectionBreakdown.byDecision.SOURCE_ONLY} source-only ·{' '}
                    {footballRejectionBreakdown.byDecision.RISKY} high risk)
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Primary reason sums to {footballRejectionBreakdown.nonQualified}; triggered count reflects overlapping filters on the same pick.
                </p>
              </div>
              <div className="grid gap-0 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
                <div className="lg:col-span-3 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300">
                      <tr>
                        <th className="px-4 py-2 font-medium">Reason Code</th>
                        <th className="px-3 py-2 font-medium">Explanation</th>
                        <th className="px-3 py-2 font-medium text-right">Primary</th>
                        <th className="px-3 py-2 font-medium text-right">Share</th>
                        <th className="px-4 py-2 font-medium text-right">Triggered</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {footballRejectionBreakdown.reasons.map((row) => (
                        <tr key={row.code}>
                          <td className="px-4 py-2 font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                            {row.code}
                          </td>
                          <td className="px-3 py-2 text-slate-600 dark:text-slate-400">
                            {row.label}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                            {row.primaryCount}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {row.sharePercent.toFixed(1)}%
                          </td>
                          <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                            {row.triggeredCount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="lg:col-span-2 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300">
                      <tr>
                        <th className="px-4 py-2 font-medium">Market Family</th>
                        <th className="px-3 py-2 font-medium text-right">Excluded</th>
                        <th className="px-4 py-2 font-medium">Top Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {footballRejectionBreakdown.byMarket.map((m) => (
                        <tr key={m.market}>
                          <td className="px-4 py-2 font-medium text-slate-800 dark:text-slate-200">
                            {m.market}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                            {m.count}
                          </td>
                          <td className="px-4 py-2 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                            {m.topReasonCode}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}

          {nonFootballResearch && nonFootballResearch.sources.length > 0 && (
            <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Non-Football Independent Research &amp; Source Coverage
                  </h2>
                  <span className="font-mono text-xs text-amber-700 dark:text-amber-400">
                    Read-only research · Desk eligibility unchanged
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Zero-odds chronological walk-forward Elo backtests for tennis, basketball, and ice hockey.
                  No free historical closing-odds archive is currently verified for de-vigged baseline comparison, so all models remain experimental and non-ticket-eligible.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Sport / League</th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-3 py-2.5 font-medium">Source &amp; Recency</th>
                      <th className="px-3 py-2.5 font-medium">Terms</th>
                      <th className="px-3 py-2.5 font-medium text-right">OOS N</th>
                      <th className="px-3 py-2.5 font-medium text-right">Hit %</th>
                      <th className="px-3 py-2.5 font-medium text-right">Brier (Skill)</th>
                      <th className="px-4 py-2.5 font-medium">Missing for Validation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {nonFootballResearch.sources.map((row) => {
                      const hasBacktest = Boolean(row.backtest);
                      return (
                        <tr key={`${row.sport}-${row.league}`} className="align-top">
                          <td className="px-4 py-2.5">
                            <div className="font-semibold text-slate-900 dark:text-white">{row.league}</div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">{row.sport}</div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            {hasBacktest ? (
                              <span className="font-semibold text-amber-700 dark:text-amber-400">
                                Experimental (not validated)
                              </span>
                            ) : (
                              <span className="font-medium text-slate-500 dark:text-slate-400">
                                No independent data: source-only
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 max-w-[220px]">
                            <div className="text-slate-800 dark:text-slate-200">{row.provider}</div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">{row.recency}</div>
                          </td>
                          <td className="px-3 py-2.5 max-w-[160px] text-[11px] text-slate-600 dark:text-slate-400">
                            {row.terms}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {row.backtest ? row.backtest.sampleSize.toLocaleString() : '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {row.backtest ? `${(row.backtest.hitRate * 100).toFixed(1)}%` : '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                            {row.backtest
                              ? `${row.backtest.brierScore.toFixed(4)} (${row.backtest.skillVsBaseline >= 0 ? '+' : ''}${(row.backtest.skillVsBaseline * 100).toFixed(1)}%)`
                              : '—'}
                          </td>
                          <td className="px-4 py-2.5 max-w-[260px] text-[11px] text-slate-600 dark:text-slate-400">
                            {row.missingForValidation}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {ratingsSummary.length > 0 && (
                <div className="border-t border-slate-200 px-5 py-3 text-xs dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/20">
                  <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Persisted Entity Ratings Pool (PostgreSQL)
                  </div>
                  <div className="flex flex-wrap gap-x-5 gap-y-1 font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-400">
                    {ratingsSummary.map((rs) => (
                      <span key={rs.leagueKey}>
                        <strong className="text-slate-800 dark:text-slate-200">{rs.leagueKey}</strong>:{' '}
                        {rs.entitiesCount.toLocaleString()} entities · {rs.matchesApplied.toLocaleString()} matches · latest{' '}
                        {rs.latestMatchDate ?? '—'} · stale {rs.staleEntitiesCount}/{rs.entitiesCount} (&gt;{rs.maxAgeDays}d)
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <div className="border-t border-slate-200 px-5 py-2.5 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <strong>Data Attribution:</strong> Tennis datasets via{' '}
                <a
                  href="https://github.com/Kadantte/tennis_atp"
                  target="_blank"
                  rel="noreferrer"
                  className="underline hover:text-slate-700 dark:hover:text-slate-200"
                >
                  Kadantte/tennis_atp
                </a>{' '}
                &amp;{' '}
                <a
                  href="https://github.com/Aneeshers/tennis-sackmann-archive"
                  target="_blank"
                  rel="noreferrer"
                  className="underline hover:text-slate-700 dark:hover:text-slate-200"
                >
                  Aneeshers/tennis-sackmann-archive
                </a>{' '}
                (CC BY-NC-SA 4.0, non-commercial research with attribution). Ice Hockey (DEL/DEL2) via{' '}
                <a
                  href="https://www.openligadb.de"
                  target="_blank"
                  rel="noreferrer"
                  className="underline hover:text-slate-700 dark:hover:text-slate-200"
                >
                  OpenLigaDB
                </a>{' '}
                (ODbL 1.0). Live tennis scores via ESPN public scoreboard.
              </div>
            </section>
          )}
        </div>
      )}

      {/* SUBTAB 3: Predictions by Source */}
      {!loading && report.status !== 'NOT_RUN' && activeSubTab === 'by-source' && (
        <div className="space-y-6">
          {(['everydaywinningtips', 'bet360prediction'] as SourceId[]).map((sid) => {
            const label = SOURCE_OPTIONS.find((s) => s.id === sid)?.label || sid;
            const items = publishedList.filter((p) => p.sourceIds.includes(sid));
            const rawCount =
              rawCountsBySource[sid] ?? rawPredictions.filter((r) => r.sourceId === sid).length;
            return (
              <section key={sid} className="space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
                  <h2 className="text-lg font-semibold text-slate-900 dark:text-white">{label}</h2>
                  <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                    {rawCount} raw collected · {items.length} qualified selections
                  </span>
                </div>
                {items.length === 0 ? (
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    No predictions from {label} qualified as VERY STRONG, STRONG, or MODERATE in this scan.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {items.map((p) => (
                      <PredictionCard
                        key={`${sid}-${p.id}`}
                        prediction={p}
                        sportybetVerification={verificationByPredId.get(p.id) ?? null}
                      />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* SUBTAB 4: Daily Source Audit */}
      {!loading && report.status !== 'NOT_RUN' && activeSubTab === 'audit' && (
        <div className="space-y-4">
          <SourceCoveragePanel dateKey={report.dateKey || status.lagosDateKey} />
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">Website</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Coverage</th>
                  <th className="px-4 py-3 font-medium text-right">Discovered</th>
                  <th className="px-4 py-3 font-medium text-right">Scanned</th>
                  <th className="px-4 py-3 font-medium text-right">Restricted</th>
                  <th className="px-4 py-3 font-medium text-right">Unscanned</th>
                  <th className="px-4 py-3 font-medium text-right">Failed</th>
                  <th className="px-4 py-3 font-medium text-right">Raw Picks</th>
                  <th className="px-4 py-3 font-medium text-right">Unique Fixtures</th>
                  <th className="px-4 py-3 font-medium text-right">Markets</th>
                  <th className="px-4 py-3 font-medium text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {report.coverageReports.map((cov: SourceCoverageReport) => {
                  const isOpen = expandedAuditSource === cov.sourceId;
                  const pct =
                    cov.coveragePercent ??
                    (cov.sectionsDiscovered > 0
                      ? Math.round((cov.sectionsScanned / cov.sectionsDiscovered) * 100)
                      : 0);
                  return (
                    <tr key={cov.sourceId} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                      <td className="px-4 py-3 font-medium text-slate-900 dark:text-white">
                        <div>{cov.sourceName}</div>
                        <div className="text-xs font-normal text-slate-500">{cov.baseUrl}</div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`text-xs font-semibold ${
                            cov.scanStatus === 'COMPLETE'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : cov.scanStatus === 'PARTIAL'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-rose-700 dark:text-rose-400'
                          }`}
                        >
                          {cov.scanStatus}
                        </span>
                        {cov.layoutChanged && (
                          <div className="text-xs text-amber-700 dark:text-amber-400">Layout changed</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{pct}%</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{cov.sectionsDiscovered}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{cov.sectionsScanned}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{cov.sectionsRestricted}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{cov.sectionsUnscanned ?? 0}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{cov.sectionsFailed}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{cov.rawPredictionsCollected}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{cov.uniqueFixturesCollected}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{cov.marketsCollected}</td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => setExpandedAuditSource(isOpen ? null : cov.sourceId)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-400 cursor-pointer"
                        >
                          <span>{isOpen ? 'Hide' : 'Sections'}</span>
                          {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {expandedAuditSource && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              {(() => {
                const cov = report.coverageReports.find((c) => c.sourceId === expandedAuditSource);
                if (!cov) return null;
                return (
                  <>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white mb-3">
                      Discovered Sections — {cov.sourceName} ({cov.sections.length} sections)
                    </h3>
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                        <tr>
                          <th className="py-2 pr-3 font-medium">Section</th>
                          <th className="py-2 pr-3 font-medium">Sport Hint</th>
                          <th className="py-2 pr-3 font-medium">Category</th>
                          <th className="py-2 pr-3 font-medium">Status</th>
                          <th className="py-2 pr-3 font-medium text-right">HTTP</th>
                          <th className="py-2 pr-3 font-medium text-right">Raw</th>
                          <th className="py-2 font-medium text-right">Valid Today</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {cov.sections.map((sec) => (
                          <tr key={sec.url}>
                            <td className="py-2 pr-3">
                              <div className="font-medium text-slate-800 dark:text-slate-200">{sec.sectionName}</div>
                              <div className="text-[11px] text-slate-500 truncate max-w-md">{sec.url}</div>
                            </td>
                            <td className="py-2 pr-3 text-slate-600 dark:text-slate-300">{sec.sportHint}</td>
                            <td className="py-2 pr-3 text-slate-600 dark:text-slate-300">{sec.categoryType}</td>
                            <td className="py-2 pr-3">
                              <span
                                className={`font-semibold ${
                                  sec.status === 'SCANNED'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : sec.status === 'EMPTY'
                                      ? 'text-slate-500'
                                      : sec.status === 'INACCESSIBLE_RESTRICTED' || sec.status === 'UNSCANNED'
                                        ? 'text-amber-700 dark:text-amber-400'
                                        : 'text-rose-700 dark:text-rose-400'
                                }`}
                              >
                                {sec.status}
                              </span>
                            </td>
                            <td className="py-2 pr-3 text-right font-mono tabular-nums">{sec.httpStatus ?? '—'}</td>
                            <td className="py-2 pr-3 text-right font-mono tabular-nums">{sec.rawCollected}</td>
                            <td className="py-2 text-right font-mono tabular-nums">{sec.validForToday}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                );
              })()}
            </div>
          )}
        </div>
      )}

      {/* SUBTAB 5: 10-Stage Scan Diagnostics */}
      {!loading && report.status !== 'NOT_RUN' && activeSubTab === 'diagnostics' && (
        <ScanDiagnosticsPanel diagnostics={diagnostics} report={report} loading={loading} />
      )}

      {/* SUBTAB 6: Full Candidate Pool (including Rejected / Downgraded / Source-Only) */}
      {!loading && report.status !== 'NOT_RUN' && activeSubTab === 'candidates' && (
        <div className="space-y-3">
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
            Showing <strong>{filteredCandidates.length}</strong> deduplicated candidates originating from the two
            approved websites, including <strong>{independentOverrideCount}</strong> independent source disagreements,{' '}
            <strong>{report.totalRisky}</strong> high risk selections,{' '}
            <strong>{report.totalSourceOnly ?? predictions.filter((p) => p.decision === 'SOURCE_ONLY').length}</strong> source-only (unmodelled), and{' '}
            <strong>{report.totalRejected}</strong> rejected candidates (excluded from strict Value lane; live-priced picks appear in SportyBet Matched as market-based).
          </div>
          {filteredCandidates.map((pred) => (
            <PredictionCard
              key={`cand-${pred.id}`}
              prediction={pred}
              sportybetVerification={verificationByPredId.get(pred.id) ?? null}
              showDecisionReason
            />
          ))}
        </div>
      )}
    </div>
  );
}
