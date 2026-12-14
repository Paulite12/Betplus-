import { useEffect, useState } from 'react';
import { Calendar } from 'lucide-react';
import type {
  AnalyzedPrediction,
  DailyReport,
  SportyBetVerificationRecord,
} from '../types/prediction';
import { formatBannerDisplayDate, formatIsoTimestamp } from '../utils/formatters';
import { PredictionCard } from './PredictionCard';

interface ArchiveDateEntry {
  dateKey: string;
  displayDate: string;
  publishedAt: string;
  status: string;
  totalPublished: number;
  totalRisky?: number;
  totalRejected: number;
  totalSourceOnly?: number;
  sportsCovered: string[];
}

export function ArchiveView() {
  const [dates, setDates] = useState<ArchiveDateEntry[]>([]);
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [report, setReport] = useState<DailyReport | null>(null);
  const [predictions, setPredictions] = useState<AnalyzedPrediction[]>([]);
  const [verifications, setVerifications] = useState<SportyBetVerificationRecord[]>([]);
  const [showRejected, setShowRejected] = useState(false);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);

  useEffect(() => {
    let mounted = true;
    fetch('/api/archive')
      .then((r) => r.json())
      .then((data: { dates?: ArchiveDateEntry[] }) => {
        if (!mounted) return;
        const list = data.dates ?? [];
        setDates(list);
        if (list.length > 0) {
          setSelectedDate(list[0].dateKey);
        }
      })
      .finally(() => {
        if (mounted) setLoadingList(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedDate) return;
    let mounted = true;
    setLoadingDetail(true);
    fetch(`/api/daily/${selectedDate}`)
      .then((r) => r.json())
      .then(
        (data: {
          report: DailyReport;
          predictions: AnalyzedPrediction[];
          sportybetVerifications?: SportyBetVerificationRecord[];
        }) => {
          if (!mounted) return;
          setReport(data.report);
          setPredictions(data.predictions ?? []);
          setVerifications(data.sportybetVerifications ?? []);
        }
      )
      .finally(() => {
        if (mounted) setLoadingDetail(false);
      });
    return () => {
      mounted = false;
    };
  }, [selectedDate]);

  const visiblePredictions = showRejected
    ? predictions
    : predictions.filter((p) => p.decision === 'PUBLISHED');

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
              Daily Prediction Archive
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Immutable daily editions preserving original odds, probabilities, source attributions, and settled results.
            </p>
          </div>
          {dates.length > 0 && (
            <label className="inline-flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
              <Calendar className="h-4 w-4 text-slate-500" aria-hidden="true" />
              <span className="font-medium">Edition:</span>
              <select
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                {dates.map((d) => (
                  <option key={d.dateKey} value={d.dateKey}>
                    {d.dateKey} — {d.totalPublished} qualified{d.totalRisky ? ` · ${d.totalRisky} high risk` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {!loadingList && dates.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2">
            {dates.map((d) => (
              <button
                key={d.dateKey}
                type="button"
                onClick={() => setSelectedDate(d.dateKey)}
                className={`rounded-lg px-3 py-1.5 font-mono text-xs font-medium tabular-nums transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedDate === d.dateKey
                    ? 'bg-slate-900 text-white dark:bg-emerald-600'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {d.dateKey} ({d.totalPublished} qualified)
              </button>
            ))}
          </div>
        )}
      </div>

      {loadingList || loadingDetail ? (
        <div className="space-y-3">
          {[1, 2].map((i) => (
            <div
              key={i}
              className="h-32 animate-pulse rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
            />
          ))}
        </div>
      ) : dates.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          No archived daily reports yet. Run a daily analysis to create the first permanent date edition.
        </div>
      ) : (
        report && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="space-y-0.5">
                <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                  {formatBannerDisplayDate(report.displayDate)}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Published: <span className="font-mono">{formatIsoTimestamp(report.publishedAt)}</span>
                  <span className="mx-2">·</span>
                  Model: <span className="font-mono">{report.modelVersion}</span>
                  <span className="mx-2">·</span>
                  Raw: <span className="font-mono tabular-nums">{report.totalRawCollected}</span>
                  <span className="mx-2">·</span>
                  Qualified: <span className="font-mono tabular-nums">{report.totalPublished}</span>
                  <span className="mx-2">·</span>
                  High Risk: <span className="font-mono tabular-nums">{report.totalRisky}</span>
                  <span className="mx-2">·</span>
                  Source-Only: <span className="font-mono tabular-nums">{report.totalSourceOnly ?? 0}</span>
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <a
                  href={`/api/daily/${encodeURIComponent(report.dateKey)}/diagnostics/export.csv`}
                  download={`betpulse-diagnostics-${report.dateKey}.csv`}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  Diagnostics CSV
                </a>
                <a
                  href={`/api/daily/${encodeURIComponent(report.dateKey)}/diagnostics/export.json`}
                  download={`betpulse-diagnostics-${report.dateKey}.json`}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
                >
                  Diagnostics JSON
                </a>
                <button
                  type="button"
                  onClick={() => setShowRejected((v) => !v)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {showRejected ? 'Show Model-Qualified Only' : `Show Full Pool (${predictions.length})`}
                </button>
              </div>
            </div>

            <div className="space-y-3">
              {visiblePredictions.map((p) => (
                <PredictionCard
                  key={p.id}
                  prediction={p}
                  sportybetVerification={verifications.find((v) => v.predictionId === p.id) ?? null}
                  showDecisionReason={showRejected}
                />
              ))}
            </div>
          </div>
        )
      )}
    </div>
  );
}
