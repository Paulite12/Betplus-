import { useEffect, useState } from 'react';
import { Globe, ShieldCheck } from 'lucide-react';
import type { Stage3CoverageApiResponse } from '../types/prediction';

interface SourceCoveragePanelProps {
  dateKey: string;
}

export function SourceCoveragePanel({ dateKey }: SourceCoveragePanelProps) {
  const [coverage, setCoverage] = useState<Stage3CoverageApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const target = encodeURIComponent(dateKey || 'today');
    fetch(`/api/sources/coverage?dateKey=${target}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as Stage3CoverageApiResponse;
      })
      .then((data) => {
        if (!cancelled) {
          setCoverage(data);
          setError(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError('Unable to load detailed source collection audit.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dateKey]);

  if (loading) {
    return (
      <div className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
    );
  }

  if (error || !coverage) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
        {error || 'Detailed source collection audit not available yet.'}
      </div>
    );
  }

  return (
    <section
      className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 dark:border-slate-800 dark:bg-slate-900"
      data-testid="stage3-source-coverage-panel"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Globe className="h-4 w-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Source Registry &amp; Normalization Coverage ({coverage.dateKey})
            </h3>
            <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
              {coverage.status}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Approved active collectors: Everyday Winning Tips &amp; Bet360 Prediction. VictorsPredict is permanently retired (no live requests; historical records readable).
          </p>
        </div>

        <div className="flex flex-wrap gap-3 font-mono text-xs tabular-nums text-slate-700 dark:text-slate-200">
          <span>
            Pages:{' '}
            <strong>
              {coverage.totals.pagesSucceeded}/{coverage.totals.pagesAttempted}
            </strong>
          </span>
          <span>
            Extracted: <strong>{coverage.totals.predictionsExtracted}</strong>
          </span>
          <span className="text-emerald-700 dark:text-emerald-400">
            Normalized OK: <strong>{coverage.totals.normalizedOk}</strong>
          </span>
          <span className="text-amber-700 dark:text-amber-400">
            Unparsed: <strong>{coverage.totals.unparsedCount}</strong>
          </span>
        </div>
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-3">
        {coverage.sources.map((src) => {
          const isRetired = src.status === 'RETIRED';
          return (
            <div
              key={src.sourceId}
              className={`rounded-lg border p-3.5 text-xs ${
                isRetired
                  ? 'border-slate-200 bg-slate-50/70 opacity-80 dark:border-slate-800 dark:bg-slate-800/40'
                  : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="font-semibold text-slate-900 dark:text-white">{src.sourceName}</div>
                <span
                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                    isRetired
                      ? 'border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/60 dark:bg-emerald-950/60 dark:text-emerald-300'
                  }`}
                >
                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                  {isRetired ? 'RETIRED SOURCE' : 'ACTIVE'}
                </span>
              </div>

              <p className="mt-1.5 text-[11px] leading-snug text-slate-600 dark:text-slate-300">
                {src.summaryText}
              </p>

              {!isRetired && (
                <div className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-slate-100 pt-2 font-mono text-[11px] tabular-nums text-slate-600 dark:border-slate-800 dark:text-slate-300">
                  <span>Sections: {src.sectionsScanned}/{src.sectionsDiscovered}</span>
                  <span>Pages: {src.pagesSucceeded}/{src.pagesAttempted}</span>
                  <span>Failed/Restr: {src.sectionsFailed}/{src.sectionsRestricted}</span>
                  <span>Extracted: {src.predictionsExtracted}</span>
                  <span className="text-emerald-700 dark:text-emerald-400">OK: {src.normalizedOk}</span>
                  <span className="text-amber-700 dark:text-amber-400">
                    Unparsed/Inv: {src.unparsedCount}/{src.invalidCount}
                  </span>
                  <span>Conflicts: {src.conflictsCount}</span>
                  <span>Stale/Dup: {src.staleCount}/{src.duplicatesCount}</span>
                </div>
              )}

              {src.bySport.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1 border-t border-slate-100 pt-2 dark:border-slate-800">
                  {src.bySport.slice(0, 6).map((sp) => (
                    <span
                      key={sp.sport}
                      className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    >
                      {sp.sport}: {sp.normalizedOk}/{sp.predictionsExtracted}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
