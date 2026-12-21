import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileJson,
  FileSpreadsheet,
  Layers,
  Search,
  ShieldAlert,
} from 'lucide-react';
import type {
  DailyReport,
  DiagnosticBreakdownRow,
  DiagnosticFailureCategory,
  ModelCoverageResponse,
  ModelValidationStatus,
  ScanDiagnosticsReport,
} from '../types/prediction';
import { formatIsoTimestamp } from '../utils/formatters';

interface ScanDiagnosticsPanelProps {
  diagnostics: ScanDiagnosticsReport | null;
  report: DailyReport;
  loading: boolean;
}

const VALIDATION_STATUS_META: Record<
  ModelValidationStatus,
  { label: string; badgeClass: string }
> = {
  PRODUCTION_READY: {
    label: 'PRODUCTION READY',
    badgeClass:
      'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/60 dark:bg-emerald-950/60 dark:text-emerald-300',
  },
  VALIDATED: {
    label: 'VALIDATED',
    badgeClass:
      'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-800/60 dark:bg-sky-950/60 dark:text-sky-300',
  },
  TESTED: {
    label: 'TESTED (GATED)',
    badgeClass:
      'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/60 dark:text-amber-300',
  },
  IMPLEMENTED: {
    label: 'IMPLEMENTED',
    badgeClass:
      'border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300',
  },
  SOURCE_ONLY: {
    label: 'SOURCE ONLY',
    badgeClass:
      'border-zinc-200 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
  },
  UNSUPPORTED: {
    label: 'UNSUPPORTED',
    badgeClass:
      'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/60 dark:text-rose-300',
  },
};

function ModelCoverageMatrixSection({
  coverage,
  coverageLoading,
  coverageError,
}: {
  coverage: ModelCoverageResponse | null;
  coverageLoading: boolean;
  coverageError: string | null;
}) {
  const [filterMode, setFilterMode] = useState<'ALL' | 'DESK' | 'GATED'>('ALL');

  const filteredSports = useMemo(() => {
    if (!coverage) return [];
    if (filterMode === 'DESK') {
      return coverage.sports.filter((s) => s.deskPublishAllowed);
    }
    if (filterMode === 'GATED') {
      return coverage.sports.filter((s) => !s.deskPublishAllowed);
    }
    return coverage.sports;
  }, [coverage, filterMode]);

  const counts = useMemo(() => {
    const sports = coverage?.sports ?? [];
    return {
      total: sports.length,
      production: sports.filter((s) => s.validationStatus === 'PRODUCTION_READY').length,
      validated: sports.filter((s) => s.validationStatus === 'VALIDATED').length,
      tested: sports.filter(
        (s) =>
          s.validationStatus === 'TESTED' ||
          s.validationStatus === 'IMPLEMENTED' ||
          s.validationStatus === 'SOURCE_ONLY' ||
          s.validationStatus === 'UNSUPPORTED'
      ).length,
    };
  }, [coverage]);

  return (
    <section
      className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      data-testid="model-coverage-matrix"
    >
      <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Layers className="h-4 w-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Multi-Sport Quantitative Model Coverage Matrix ({counts.total} Sports)
            </h3>
            {coverage?.modelVersion && (
              <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                {coverage.modelVersion}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Transparent publication safety boundary: {counts.production} Production Ready, {counts.validated} Validated, and {counts.tested} Gated / Source-Only / Unsupported (excluded from SportyBet Desk until verified).
          </p>
        </div>

        <div className="inline-flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800 shrink-0">
          {(
            [
              { id: 'ALL', label: `All (${counts.total})` },
              { id: 'DESK', label: `Desk Allowed (${counts.production + counts.validated})` },
              { id: 'GATED', label: `Gated / Restricted (${counts.tested})` },
            ] as const
          ).map((btn) => (
            <button
              key={btn.id}
              type="button"
              onClick={() => setFilterMode(btn.id)}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                filterMode === btn.id
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>
      </div>

      {coverageLoading ? (
        <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
          Loading multi-sport quantitative model coverage matrix...
        </div>
      ) : coverageError ? (
        <div className="p-6 text-center text-xs text-rose-700 dark:text-rose-400">
          {coverageError}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <tr>
                <th className="px-4 py-2.5 font-medium">Sport &amp; Model</th>
                <th className="px-3 py-2.5 font-medium">Validation &amp; Desk</th>
                <th className="px-3 py-2.5 font-medium">Competitions &amp; Markets</th>
                <th className="px-3 py-2.5 font-medium">Data &amp; Free Feeds</th>
                <th className="px-4 py-2.5 font-medium">Known Limitations</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredSports.map((spec) => {
                const statusMeta = VALIDATION_STATUS_META[spec.validationStatus];
                return (
                  <tr key={spec.sport} className="align-top hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3 min-w-[190px]">
                      <div className="font-semibold text-slate-900 dark:text-white">{spec.sport}</div>
                      <div className="mt-0.5 font-medium text-slate-700 dark:text-slate-200">
                        {spec.modelName}
                      </div>
                      <div className="mt-1 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                        {spec.statisticalMethod}
                      </div>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 text-[11px] font-semibold ${statusMeta.badgeClass}`}
                      >
                        {statusMeta.label}
                      </span>
                      <div className="mt-1.5 text-[11px] font-mono">
                        Desk Eligible:{' '}
                        <span
                          className={
                            spec.deskPublishAllowed
                              ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                              : 'font-semibold text-amber-700 dark:text-amber-400'
                          }
                        >
                          {spec.deskPublishAllowed ? 'YES' : 'NO (SOURCE_ONLY)'}
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-3 min-w-[240px] max-w-xs space-y-1.5">
                      <div className="text-[11px] text-slate-700 dark:text-slate-200">
                        <span className="font-semibold">Scope:</span> {spec.supportedCompetitionsLabel}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {spec.supportedMarkets.map((mkt) => (
                          <span
                            key={mkt}
                            className="rounded border border-emerald-200 bg-emerald-50/70 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300"
                          >
                            {mkt}
                          </span>
                        ))}
                      </div>
                      {spec.excludedMarkets.length > 0 && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          <span className="font-semibold">Excluded:</span>{' '}
                          {spec.excludedMarkets.join(' · ')}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 min-w-[210px] max-w-xs space-y-1">
                      <ul className="list-disc pl-3.5 space-y-0.5 text-[11px] text-slate-600 dark:text-slate-300">
                        {spec.freeDataSources.map((src) => (
                          <li key={src}>{src}</li>
                        ))}
                      </ul>
                      <div className="pt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        <span className="font-semibold">Needs:</span>{' '}
                        {spec.statisticalDataRequirements[0]}
                      </div>
                    </td>
                    <td className="px-4 py-3 min-w-[210px] max-w-xs space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                      <ul className="list-disc pl-3.5 space-y-0.5">
                        {spec.knownLimitations.map((lim) => (
                          <li key={lim}>{lim}</li>
                        ))}
                      </ul>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

type BreakdownTab = 'reason' | 'source' | 'sport' | 'market';

const CATEGORY_META: Record<
  DiagnosticFailureCategory,
  { label: string; description: string; badgeClass: string; cardBorderClass: string }
> = {
  GENUINE_REJECTION: {
    label: 'Genuine Rejection',
    description: 'Model evaluated full stats & excluded for low prob, negative EV, or risk conflict.',
    badgeClass:
      'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/60',
    cardBorderClass: 'border-rose-200 dark:border-rose-900/60',
  },
  MISSING_DATA: {
    label: 'Missing Data',
    description: 'Lacked external team ratings/standings, odds, sport mapping, or core fields.',
    badgeClass:
      'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60',
    cardBorderClass: 'border-amber-200 dark:border-amber-900/60',
  },
  UNSUPPORTED_MARKET: {
    label: 'Unsupported Market',
    description: 'Sport, competition scope, or exact market lacks a validated quantitative model.',
    badgeClass:
      'bg-slate-100 text-slate-800 border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700',
    cardBorderClass: 'border-slate-200 dark:border-slate-700',
  },
  STALE_FIXTURE: {
    label: 'Stale / Started',
    description: 'Already finished, postponed, wrong target date, or kickoff elapsed.',
    badgeClass:
      'bg-orange-100 text-orange-800 border-orange-200 dark:bg-orange-950/60 dark:text-orange-300 dark:border-orange-800/60',
    cardBorderClass: 'border-orange-200 dark:border-orange-900/60',
  },
  DUPLICATE: {
    label: 'Duplicate Merged',
    description: 'Repeated across sections or multiple websites and consolidated once in the active pipeline.',
    badgeClass:
      'bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800/60',
    cardBorderClass: 'border-sky-200 dark:border-sky-900/60',
  },
  SYSTEM_ERROR: {
    label: 'System Error',
    description: 'Parser leak, storage ID collision, corrupt record, or missing persisted output.',
    badgeClass:
      'bg-purple-100 text-purple-800 border-purple-200 dark:bg-purple-950/60 dark:text-purple-300 dark:border-purple-800/60',
    cardBorderClass: 'border-purple-200 dark:border-purple-900/60',
  },
};

function BreakdownTable({ rows, keyHeader }: { rows: DiagnosticBreakdownRow[]; keyHeader: string }) {
  if (rows.length === 0) {
    return (
      <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
        No breakdown rows available for this scan.
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
          <tr>
            <th className="px-4 py-2.5 font-medium">{keyHeader}</th>
            <th className="px-3 py-2.5 font-medium text-right">Collected</th>
            <th className="px-3 py-2.5 font-medium text-right">Desk Eligible</th>
            <th className="px-3 py-2.5 font-medium text-right">Pass %</th>
            <th className="px-3 py-2.5 font-medium text-right">Genuine Rej</th>
            <th className="px-3 py-2.5 font-medium text-right">Missing Data</th>
            <th className="px-3 py-2.5 font-medium text-right">Unsupported</th>
            <th className="px-3 py-2.5 font-medium text-right">Stale</th>
            <th className="px-3 py-2.5 font-medium text-right">Duplicates</th>
            <th className="px-4 py-2.5 font-medium text-right">Sys Err</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.map((row) => (
            <tr key={row.key} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
              <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-white">{row.key}</td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">{row.totalCollected}</td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                {row.deskEligible}
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                {row.eligibleRatePercent.toFixed(1)}%
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums text-rose-700 dark:text-rose-400">
                {row.genuineRejections}
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">
                {row.missingData}
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {row.unsupportedMarket}
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums text-orange-700 dark:text-orange-400">
                {row.staleFixture}
              </td>
              <td className="px-3 py-2.5 text-right font-mono tabular-nums text-sky-700 dark:text-sky-400">
                {row.duplicates}
              </td>
              <td className="px-4 py-2.5 text-right font-mono tabular-nums text-purple-700 dark:text-purple-400">
                {row.systemErrors}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ScanDiagnosticsPanel({
  diagnostics,
  report,
  loading,
}: ScanDiagnosticsPanelProps) {
  const [breakdownTab, setBreakdownTab] = useState<BreakdownTab>('reason');
  const [categoryFilter, setCategoryFilter] = useState<DiagnosticFailureCategory | 'ALL'>('ALL');
  const [stageFilter, setStageFilter] = useState<string>('ALL');
  const [recordSearch, setRecordSearch] = useState('');
  const [coverage, setCoverage] = useState<ModelCoverageResponse | null>(null);
  const [coverageLoading, setCoverageLoading] = useState(true);
  const [coverageError, setCoverageError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCoverageLoading(true);
    fetch('/api/model-coverage')
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as ModelCoverageResponse;
      })
      .then((data) => {
        if (!cancelled) {
          setCoverage(data);
          setCoverageError(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCoverageError('Unable to load quantitative model coverage matrix.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setCoverageLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const searchableFailedRecords = useMemo(() => {
    if (!diagnostics) return [];
    const base =
      diagnostics.records && diagnostics.records.length > 0
        ? diagnostics.records
            .filter((r) => r.outcome !== 'DESK_ELIGIBLE')
            .map((r) => ({
              rawId: r.rawId,
              sourceName: r.sourceName,
              sectionName: r.sectionName,
              sport: r.sport,
              competition: r.competition,
              fixture: r.fixture,
              startTime: r.startTime,
              market: r.market,
              selection: r.selection,
              odds: r.odds,
              estimatedProbability: r.estimatedProbability,
              expectedValue: r.expectedValue,
              firstFailedStage: r.firstFailedStage,
              primaryCategory: r.primaryCategory,
              reasons: r.rejectionReasons,
              explanation: r.explanation,
            }))
        : diagnostics.examples.map((ex) => ({
            rawId: ex.rawId,
            sourceName: ex.sourceName,
            sectionName: '',
            sport: ex.sport,
            competition: ex.competition,
            fixture: ex.fixture,
            startTime: ex.startTime,
            market: ex.market,
            selection: ex.selection,
            odds: ex.odds,
            estimatedProbability: ex.estimatedProbability,
            expectedValue: ex.expectedValue,
            firstFailedStage: ex.firstFailedStage,
            primaryCategory: ex.primaryCategory,
            reasons: ex.reasons,
            explanation: ex.explanation,
          }));

    const q = recordSearch.trim().toLowerCase();
    return base.filter((item) => {
      if (categoryFilter !== 'ALL') {
        const matchesPrimary = item.primaryCategory === categoryFilter;
        const matchesAnyReason = item.reasons.some((r) => r.category === categoryFilter);
        if (!matchesPrimary && !matchesAnyReason) return false;
      }
      if (stageFilter !== 'ALL') {
        const stageNum = Number(stageFilter);
        const matchesStage =
          item.firstFailedStage === stageNum || item.reasons.some((r) => r.stage === stageNum);
        if (!matchesStage) return false;
      }
      if (q) {
        const hay = `${item.fixture} ${item.competition} ${item.sport} ${item.market} ${item.selection} ${item.sourceName} ${item.explanation} ${item.reasons.map((r) => `${r.code} ${r.label}`).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [diagnostics, categoryFilter, stageFilter, recordSearch]);

  if (loading) {
    return (
      <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
    );
  }

  if (!diagnostics) {
    return (
      <div className="space-y-6" data-testid="scan-diagnostics-panel">
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          No scan diagnostics report is available yet for {report.displayDate || 'today'}. Run a scan to generate stage-by-stage eligibility diagnostics and downloadable CSV/JSON reports.
        </div>
        <ModelCoverageMatrixSection
          coverage={coverage}
          coverageLoading={coverageLoading}
          coverageError={coverageError}
        />
      </div>
    );
  }

  const { reconciliation } = diagnostics;
  const totalTraced = reconciliation.totalRecordsTraced;
  const exportCsvUrl = `/api/daily/${encodeURIComponent(diagnostics.dateKey)}/diagnostics/export.csv`;
  const exportJsonUrl = `/api/daily/${encodeURIComponent(diagnostics.dateKey)}/diagnostics/export.json`;

  return (
    <div className="space-y-6" data-testid="scan-diagnostics-panel">
      {/* Header: Reconciliation & Export Actions */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                10-Stage Eligibility &amp; Scan Diagnostics
              </h2>
              <span
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-semibold ${
                  reconciliation.isReconciled
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/60 dark:bg-emerald-950/60 dark:text-emerald-300'
                    : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800/60 dark:bg-rose-950/60 dark:text-rose-300'
                }`}
              >
                {reconciliation.isReconciled ? (
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>
                  {reconciliation.isReconciled ? 'COUNTS RECONCILED' : 'RECONCILIATION WARNING'}
                </span>
              </span>
              {diagnostics.reconstructedFromStoredData && (
                <span className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  Reconstructed from Stored Edition
                </span>
              )}
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300">
              Edition <span className="font-mono font-semibold">{diagnostics.dateKey}</span> · Model{' '}
              <span className="font-mono">{diagnostics.modelVersion}</span> · Generated{' '}
              <span className="font-mono">{formatIsoTimestamp(diagnostics.generatedAt)}</span>
            </p>

            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-200">
              <span className="font-semibold">Reconciliation Equation: </span>
              <span className="font-mono tabular-nums">
                {reconciliation.totalRecordsTraced} traced
              </span>{' '}
              ={' '}
              <span className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                {reconciliation.totalDeskEligible} Desk Eligible
              </span>{' '}
              +{' '}
              <span className="font-mono tabular-nums font-semibold text-rose-700 dark:text-rose-400">
                {reconciliation.totalExcludedOrMerged} Excluded / Merged
              </span>
              {reconciliation.collectorPreFilterDropped > 0 && (
                <span className="text-slate-500 dark:text-slate-400">
                  {' '}
                  (+{reconciliation.collectorPreFilterDropped} collector pre-filter stale/invalid HTML cards discarded prior to storage)
                </span>
              )}
              {reconciliation.notes.length > 0 && (
                <ul className="mt-1.5 list-disc pl-4 space-y-0.5 text-slate-600 dark:text-slate-300">
                  {reconciliation.notes.map((note, idx) => (
                    <li key={idx}>{note}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Downloadable CSV / JSON Buttons */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <a
              href={exportCsvUrl}
              download={`betpulse-diagnostics-${diagnostics.dateKey}.csv`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap"
            >
              <FileSpreadsheet className="h-4 w-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              <span>Download CSV</span>
              <Download className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            </a>
            <a
              href={exportJsonUrl}
              download={`betpulse-diagnostics-${diagnostics.dateKey}.json`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-emerald-700 dark:hover:bg-emerald-600 whitespace-nowrap"
            >
              <FileJson className="h-4 w-4" aria-hidden="true" />
              <span>Download JSON</span>
              <Download className="h-3.5 w-3.5 opacity-80" aria-hidden="true" />
            </a>
          </div>
        </div>

        {/* System / Source / Storage Alerts */}
        {diagnostics.systemIssues.length > 0 && (
          <div className="mt-4 space-y-2 border-t border-slate-100 pt-4 dark:border-slate-800">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
              <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <span>Source, Provider &amp; Storage Findings ({diagnostics.systemIssues.length})</span>
            </div>
            <div className="grid gap-2 md:grid-cols-2">
              {diagnostics.systemIssues.map((issue, idx) => (
                <div
                  key={idx}
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    issue.severity === 'ERROR'
                      ? 'border-rose-200 bg-rose-50/70 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200'
                      : 'border-amber-200 bg-amber-50/70 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200'
                  }`}
                >
                  <div className="font-semibold">
                    [{issue.scope}] {issue.title}
                  </div>
                  <div className="mt-0.5 opacity-90">{issue.detail}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Failure Category Summary Cards */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {(Object.keys(CATEGORY_META) as DiagnosticFailureCategory[]).map((cat) => {
          const meta = CATEGORY_META[cat];
          const count = diagnostics.categoryTotals[cat] ?? 0;
          const pctVal = totalTraced > 0 ? ((count / totalTraced) * 100).toFixed(1) : '0.0';
          const isSelected = categoryFilter === cat;
          return (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(isSelected ? 'ALL' : cat)}
              className={`rounded-xl border bg-white p-4 text-left transition-colors dark:bg-slate-900 cursor-pointer ${
                isSelected
                  ? 'ring-2 ring-emerald-600 border-emerald-600 dark:ring-emerald-400'
                  : `${meta.cardBorderClass} hover:bg-slate-50 dark:hover:bg-slate-800/60`
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}>
                  {meta.label}
                </span>
                <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {pctVal}%
                </span>
              </div>
              <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                {count}
              </div>
              <p className="mt-1 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                {meta.description}
              </p>
            </button>
          );
        })}
      </section>

      {/* 10-Stage Funnel Table */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            10-Stage Pipeline Funnel Breakdown
          </h3>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Every record enters Stage 1 and is tracked until qualification at Stage 10 or its first failing gate.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <tr>
                <th className="px-4 py-2.5 font-medium">Stage</th>
                <th className="px-3 py-2.5 font-medium">Gate Description</th>
                <th className="px-3 py-2.5 font-medium text-right">Entered</th>
                <th className="px-3 py-2.5 font-medium text-right">Passed</th>
                <th className="px-3 py-2.5 font-medium text-right">Dropped</th>
                <th className="px-3 py-2.5 font-medium text-right">Stage Pass %</th>
                <th className="px-4 py-2.5 font-medium text-right">% of Collected</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {diagnostics.stages.map((st) => (
                <tr
                  key={st.stage}
                  className="hover:bg-slate-50 dark:hover:bg-slate-800/40"
                >
                  <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                    <span className="mr-1.5 inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      S{st.stage}
                    </span>
                    {st.name}
                  </td>
                  <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300 max-w-md">
                    <div>{st.description}</div>
                    <svg
                      viewBox="0 0 100 4"
                      preserveAspectRatio="none"
                      className="mt-1.5 h-1.5 w-full rounded bg-slate-100 dark:bg-slate-800"
                      aria-hidden="true"
                    >
                      <rect
                        x="0"
                        y="0"
                        width={Math.max(0, Math.min(100, st.passRatePercent))}
                        height="4"
                        className={
                          st.passRatePercent >= 75
                            ? 'fill-emerald-600 dark:fill-emerald-500'
                            : st.passRatePercent >= 35
                              ? 'fill-amber-500'
                              : 'fill-rose-600 dark:fill-rose-500'
                        }
                      />
                    </svg>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">{st.enteredCount}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                    {st.passedCount}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-rose-700 dark:text-rose-400">
                    {st.droppedCount}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                    {st.passRatePercent.toFixed(1)}%
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {st.dropRateOfTotalPercent.toFixed(1)}% drop
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-slate-200 bg-slate-50 text-xs font-semibold dark:border-slate-800 dark:bg-slate-800/50">
              <tr>
                <td className="px-4 py-2.5 text-slate-900 dark:text-white" colSpan={2}>
                  Total Reconciled Balance
                </td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums">{totalTraced}</td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                  {reconciliation.totalDeskEligible} eligible
                </td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums text-rose-700 dark:text-rose-400">
                  {reconciliation.totalExcludedOrMerged} dropped
                </td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                  {totalTraced > 0
                    ? `${((reconciliation.totalDeskEligible / totalTraced) * 100).toFixed(1)}%`
                    : '0.0%'}
                </td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">100.0%</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {/* Breakdown by Rejection Reason / Source / Sport / Market */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Diagnostic Breakdown Tables
            </h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Compare outcomes and failure categories across rejection codes, websites, sports, and markets.
            </p>
          </div>
          <div className="inline-flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
            {(
              [
                { id: 'reason', label: `By Rejection Reason (${diagnostics.byRejectionReason.length})` },
                { id: 'source', label: `By Source (${diagnostics.bySource.length})` },
                { id: 'sport', label: `By Sport (${diagnostics.bySport.length})` },
                { id: 'market', label: `By Market (${diagnostics.byMarket.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setBreakdownTab(tab.id)}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  breakdownTab === tab.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {breakdownTab === 'reason' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Reason</th>
                  <th className="px-3 py-2.5 font-medium">Stage</th>
                  <th className="px-3 py-2.5 font-medium">Category</th>
                  <th className="px-3 py-2.5 font-medium text-right">Primary Drops</th>
                  <th className="px-3 py-2.5 font-medium text-right">Total Flagged</th>
                  <th className="px-4 py-2.5 font-medium text-right">% of Collected</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {diagnostics.byRejectionReason.map((r) => (
                  <tr key={r.code} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900 dark:text-white">{r.label}</div>
                      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {r.code}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 font-mono">S{r.stage}</td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 text-[11px] font-semibold ${CATEGORY_META[r.category].badgeClass}`}
                      >
                        {CATEGORY_META[r.category].label}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold">
                      {r.primaryDropCount}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {r.totalOccurrences}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      {r.percentOfTotalCollected.toFixed(1)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {breakdownTab === 'source' && (
          <BreakdownTable rows={diagnostics.bySource} keyHeader="Source Website" />
        )}
        {breakdownTab === 'sport' && (
          <BreakdownTable rows={diagnostics.bySport} keyHeader="Sport" />
        )}
        {breakdownTab === 'market' && (
          <BreakdownTable rows={diagnostics.byMarket} keyHeader="Market" />
        )}
      </section>

      {/* Rejected & Excluded Record Inspector */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Rejected &amp; Excluded Records Inspector ({searchableFailedRecords.length} matching)
            </h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Inspect exact failure stage, every recorded rejection tag, odds/probability metrics, and explanation.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={categoryFilter}
              onChange={(e) =>
                setCategoryFilter(e.target.value as DiagnosticFailureCategory | 'ALL')
              }
              aria-label="Filter by failure category"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="ALL">All Categories</option>
              {(Object.keys(CATEGORY_META) as DiagnosticFailureCategory[]).map((cat) => (
                <option key={cat} value={cat}>
                  {CATEGORY_META[cat].label}
                </option>
              ))}
            </select>

            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value)}
              aria-label="Filter by failed stage"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="ALL">All Stages</option>
              {diagnostics.stages.map((s) => (
                <option key={s.stage} value={String(s.stage)}>
                  Stage {s.stage}: {s.name}
                </option>
              ))}
            </select>

            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="search"
                value={recordSearch}
                onChange={(e) => setRecordSearch(e.target.value)}
                placeholder="Search fixture, reason..."
                aria-label="Search diagnostic records"
                className="w-56 rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          </div>
        </div>

        <div className="mt-4 space-y-2.5">
          {searchableFailedRecords.length === 0 ? (
            <div className="rounded-lg border border-slate-200 p-6 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
              No excluded records match the selected diagnostic filters.
            </div>
          ) : (
            searchableFailedRecords.slice(0, 40).map((item) => {
              const catMeta = item.primaryCategory ? CATEGORY_META[item.primaryCategory] : null;
              return (
                <article
                  key={`${item.rawId}-${item.fixture}-${item.selection}`}
                  className="rounded-lg border border-slate-200 p-3.5 text-xs dark:border-slate-800"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-white">
                        {item.fixture}{' '}
                        <span className="font-normal text-slate-500 dark:text-slate-400">
                          · {item.sport} · {item.competition} ({item.startTime} WAT)
                        </span>
                      </div>
                      <div className="mt-0.5 text-slate-600 dark:text-slate-300">
                        <span className="font-medium">{item.sourceName}</span>
                        {item.sectionName ? ` (${item.sectionName})` : ''} · Market:{' '}
                        <span className="font-medium">{item.market}</span> · Pick:{' '}
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {item.selection}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {item.firstFailedStage && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                          Failed Stage {item.firstFailedStage}
                        </span>
                      )}
                      {catMeta && (
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${catMeta.badgeClass}`}
                        >
                          {catMeta.label}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                    <span>Odds: {item.odds !== null ? item.odds.toFixed(2) : '—'}</span>
                    <span>
                      Est Prob:{' '}
                      {item.estimatedProbability !== null
                        ? `${(item.estimatedProbability * 100).toFixed(1)}%`
                        : '—'}
                    </span>
                    <span>
                      EV:{' '}
                      {item.expectedValue !== null
                        ? `${item.expectedValue >= 0 ? '+' : ''}${(item.expectedValue * 100).toFixed(1)}%`
                        : '—'}
                    </span>
                  </div>

                  <p className="mt-1.5 text-slate-700 dark:text-slate-200">{item.explanation}</p>

                  {item.reasons.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {item.reasons.map((r) => (
                        <span
                          key={r.code}
                          title={r.detail}
                          className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                        >
                          [S{r.stage}] {r.code}
                        </span>
                      ))}
                    </div>
                  )}
                </article>
              );
            })
          )}
          {searchableFailedRecords.length > 40 && (
            <p className="text-center text-xs text-slate-500 dark:text-slate-400">
              Showing first 40 of {searchableFailedRecords.length} matching records. Use filters above or download CSV/JSON for the complete dataset.
            </p>
          )}
        </div>
      </section>

      <ModelCoverageMatrixSection
        coverage={coverage}
        coverageLoading={coverageLoading}
        coverageError={coverageError}
      />
    </div>
  );
}
