import { useEffect, useState } from 'react';
import type {
  PerformanceBreakdownRow,
  PerformanceSummary,
  SportyBetCategoryPerformanceRow,
} from '../types/prediction';

function BreakdownTable({
  title,
  rows,
}: {
  title: string;
  rows: PerformanceBreakdownRow[];
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
        <h2 className="text-base font-semibold text-slate-900 dark:text-white">{title}</h2>
      </div>
      {rows.length === 0 ? (
        <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
          No recorded predictions in this category yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <tr>
                <th className="px-3 py-2 font-medium">Segment</th>
                <th className="px-2 py-2 font-medium text-right">Total</th>
                <th className="px-2 py-2 font-medium text-right">Settled</th>
                <th className="px-2 py-2 font-medium text-right">Won</th>
                <th className="px-2 py-2 font-medium text-right">Lost</th>
                <th className="px-2 py-2 font-medium text-right">Void</th>
                <th className="px-2 py-2 font-medium text-right">Pend</th>
                <th className="px-2 py-2 font-medium text-right">Win %</th>
                <th className="px-2 py-2 font-medium text-right">Est %</th>
                <th className="px-2 py-2 font-medium text-right">Brier</th>
                <th className="px-2 py-2 font-medium text-right">LogLoss</th>
                <th className="px-3 py-2 font-medium text-right">ROI</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.map((r) => (
                <tr key={r.key} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100">
                    <div>{r.key}</div>
                    {r.evaluationPeriod?.fromDate &&
                      (r.evaluationPeriod.fromDate !== r.key ||
                        r.evaluationPeriod.toDate !== r.key) && (
                        <div className="text-[10px] font-normal text-slate-400">
                          {r.evaluationPeriod.fromDate === r.evaluationPeriod.toDate
                            ? r.evaluationPeriod.fromDate
                            : `${r.evaluationPeriod.fromDate} → ${r.evaluationPeriod.toDate}`}
                        </div>
                      )}
                  </td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums">{r.total}</td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums whitespace-nowrap text-slate-600 dark:text-slate-300">
                    <span>{r.settledNonVoid}</span>
                    <span className="ml-1 text-[10px] text-slate-400">
                      {r.sampleSizeSufficient ? 'ok' : '/30'}
                    </span>
                  </td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    {r.won}
                  </td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums text-rose-700 dark:text-rose-400">
                    {r.lost}
                  </td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-500">{r.voided}</td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {r.pending}
                  </td>
                  <td className="px-2 py-2 text-right font-mono font-semibold tabular-nums">
                    {r.winRate !== null ? `${r.winRate.toFixed(1)}%` : '—'}
                  </td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {r.avgEstimatedProb !== null ? `${r.avgEstimatedProb.toFixed(1)}%` : '—'}
                  </td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {r.brierScore !== null && r.brierScore !== undefined ? r.brierScore.toFixed(4) : '—'}
                  </td>
                  <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {r.logLoss !== null && r.logLoss !== undefined ? r.logLoss.toFixed(4) : '—'}
                  </td>
                  <td
                    className={`px-3 py-2 text-right font-mono font-semibold tabular-nums ${
                      r.roiPercent === null
                        ? 'text-slate-400'
                        : r.roiPercent >= 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {r.roiPercent !== null ? `${r.roiPercent >= 0 ? '+' : ''}${r.roiPercent.toFixed(1)}%` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function PerformanceView() {
  const [data, setData] = useState<PerformanceSummary | null>(null);
  const [sportybetPerf, setSportybetPerf] = useState<SportyBetCategoryPerformanceRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    Promise.all([
      fetch('/api/performance').then((r) => r.json()),
      fetch('/api/sportybet/performance').then((r) => (r.ok ? r.json() : { categories: [] })),
    ])
      .then(([d, sb]: [PerformanceSummary, { categories?: SportyBetCategoryPerformanceRow[] }]) => {
        if (mounted) {
          setData(d);
          setSportybetPerf(sb.categories ?? []);
        }
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  if (loading || !data) {
    return (
      <div className="space-y-4">
        <div className="h-36 animate-pulse rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
        <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
      </div>
    );
  }

  const { overall, learningInsights } = data;

  return (
    <div className="space-y-6">
      {/* Overall Performance Summary */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
          Verified Performance &amp; Model Calibration
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Metrics reflect strictly the current active BetPulse system on settled, non-void predictions. Publication odds and estimated probabilities remain immutable.
        </p>

        <div className="mt-6 pt-5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-9 gap-4">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Total Picks</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">{overall.totalPredictions}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Won</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
              {overall.won}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Lost</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-rose-700 dark:text-rose-400">
              {overall.lost}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Void</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-600 dark:text-slate-300">
              {overall.voided}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Pending</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-700 dark:text-slate-200">
              {overall.pending}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Win Rate</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
              {overall.winRate !== null ? `${overall.winRate.toFixed(1)}%` : '—'}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Flat-Stake ROI</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
              {overall.roiPercent !== null
                ? `${overall.roiPercent >= 0 ? '+' : ''}${overall.roiPercent.toFixed(1)}%`
                : '—'}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Brier Score</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
              {overall.brierScore !== null ? overall.brierScore.toFixed(4) : '—'}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Log Loss</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
              {overall.logLoss !== null && overall.logLoss !== undefined
                ? overall.logLoss.toFixed(4)
                : '—'}
            </div>
          </div>
        </div>
      </section>

      {/* AI Learning & Sample-Size Calibration Panel */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
            Continuous Calibration &amp; Learning Feedback
          </h2>
          <span className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300">
            Settled sample: {learningInsights.settledCount} / {learningInsights.minimumSampleThreshold} threshold
          </span>
        </div>
        <ul className="mt-3 space-y-1.5 text-sm text-slate-700 dark:text-slate-300 list-disc pl-5">
          {learningInsights.recommendations.map((rec, i) => (
            <li key={i}>{rec}</li>
          ))}
        </ul>
      </section>

      {/* Active-System BetPulse Ticket Performance (Risk Profile × Target Tier) */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            BetPulse Ticket Performance (Risk Profile × Target Tier)
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Tracks active-system ticket outcomes separately per risk profile and target tier. An accumulator settles as lost if any single leg loses.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <tr>
                <th className="px-4 py-2.5 font-medium">Profile / Tier</th>
                <th className="px-3 py-2.5 font-medium text-right">Tickets</th>
                <th className="px-3 py-2.5 font-medium text-right">Won</th>
                <th className="px-3 py-2.5 font-medium text-right">Lost</th>
                <th className="px-3 py-2.5 font-medium text-right">Void</th>
                <th className="px-3 py-2.5 font-medium text-right">Part. Settled</th>
                <th className="px-3 py-2.5 font-medium text-right">Pending</th>
                <th className="px-3 py-2.5 font-medium text-right">Win %</th>
                <th className="px-3 py-2.5 font-medium text-right">Avg Odds</th>
                <th className="px-3 py-2.5 font-medium text-right">Avg Est %</th>
                <th className="px-4 py-2.5 font-medium text-right">ROI</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {sportybetPerf.map((row) => (
                <tr key={row.riskProfile && row.targetTier ? `${row.riskProfile}::${row.targetTier}` : row.categoryLabel} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                    {row.categoryLabel}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">{row.totalSlips}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    {row.won}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-rose-700 dark:text-rose-400">
                    {row.lost}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-500">
                    {row.voided}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-sky-700 dark:text-sky-400">
                    {row.partiallySettled ?? 0}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">{row.pending}</td>
                  <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums">
                    {row.winRate !== null ? `${row.winRate.toFixed(1)}%` : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                    {row.avgCombinedOdds !== null ? row.avgCombinedOdds.toFixed(2) : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                    {row.avgEstProbability !== null ? `${row.avgEstProbability.toFixed(1)}%` : '—'}
                  </td>
                  <td
                    className={`px-4 py-2.5 text-right font-mono font-semibold tabular-nums ${
                      row.roiPercent === null
                        ? 'text-slate-400'
                        : row.roiPercent >= 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {row.roiPercent !== null ? `${row.roiPercent >= 0 ? '+' : ''}${row.roiPercent.toFixed(1)}%` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* BetPulse Selected vs. Origin Website Performance */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            BetPulse Selected vs. Origin Websites (Per Source)
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Compares every collected candidate originating from each website against the subset independently approved by BetPulse.
          </p>
        </div>
        {(data.betpulseVsSources ?? []).length === 0 ? (
          <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
            No origin website comparison records logged yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-100 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Website</th>
                  <th className="px-3 py-2.5 font-medium text-right">Origin Picks</th>
                  <th className="px-3 py-2.5 font-medium text-right">Origin Win %</th>
                  <th className="px-3 py-2.5 font-medium text-right">Origin ROI</th>
                  <th className="px-3 py-2.5 font-medium text-right">BetPulse Selected</th>
                  <th className="px-3 py-2.5 font-medium text-right">BetPulse Win %</th>
                  <th className="px-3 py-2.5 font-medium text-right">BetPulse ROI</th>
                  <th className="px-4 py-2.5 font-medium text-right">Rejected by BetPulse</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(data.betpulseVsSources ?? []).map((row) => (
                  <tr key={row.website} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                      {row.website}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{row.websiteTotal}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                      {row.websiteWinRate !== null ? `${row.websiteWinRate.toFixed(1)}%` : '—'}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-mono tabular-nums ${
                        row.websiteRoiPercent === null
                          ? 'text-slate-400'
                          : row.websiteRoiPercent >= 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {row.websiteRoiPercent !== null
                        ? `${row.websiteRoiPercent >= 0 ? '+' : ''}${row.websiteRoiPercent.toFixed(1)}%`
                        : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums">
                      {row.betpulseSelectedTotal}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums">
                      {row.betpulseWinRate !== null ? `${row.betpulseWinRate.toFixed(1)}%` : '—'}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums ${
                        row.betpulseRoiPercent === null
                          ? 'text-slate-400'
                          : row.betpulseRoiPercent >= 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {row.betpulseRoiPercent !== null
                        ? `${row.betpulseRoiPercent >= 0 ? '+' : ''}${row.betpulseRoiPercent.toFixed(1)}%`
                        : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-rose-700 dark:text-rose-400">
                      {row.rejectedTotal}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2 items-start">
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              BetPulse Independent vs. Source Websites Comparison
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Evaluates agreement subsets and direct disagreements on the original collected markets.
            </p>
          </div>
          {(data.sourceComparison ?? []).length === 0 ? (
            <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
              No comparison records logged yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-2 font-medium">Decision Segment</th>
                    <th className="px-2 py-2 font-medium text-right">Picks</th>
                    <th className="px-2 py-2 font-medium text-right">Won</th>
                    <th className="px-2 py-2 font-medium text-right">Lost</th>
                    <th className="px-2 py-2 font-medium text-right">Pend</th>
                    <th className="px-2 py-2 font-medium text-right">Win %</th>
                    <th className="px-2 py-2 font-medium text-right">Est %</th>
                    <th className="px-4 py-2 font-medium text-right">ROI</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(data.sourceComparison ?? []).map((row) => (
                    <tr key={row.segment} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2 font-medium text-slate-900 dark:text-slate-100">
                        {row.segment}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{row.sampleSize}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {row.won}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-rose-700 dark:text-rose-400">
                        {row.lost}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{row.pending}</td>
                      <td className="px-2 py-2 text-right font-mono font-semibold tabular-nums">
                        {row.winRate !== null ? `${row.winRate.toFixed(1)}%` : '—'}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {row.avgEstimatedProb !== null ? `${row.avgEstimatedProb.toFixed(1)}%` : '—'}
                      </td>
                      <td
                        className={`px-4 py-2 text-right font-mono font-semibold tabular-nums ${
                          row.roiPercent === null
                            ? 'text-slate-400'
                            : row.roiPercent >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {row.roiPercent !== null ? `${row.roiPercent >= 0 ? '+' : ''}${row.roiPercent.toFixed(1)}%` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Probability Calibration Buckets
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Compares estimated win probability bands against realized win percentages on settled picks.
            </p>
          </div>
          {(data.calibrationBuckets ?? []).length === 0 ? (
            <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
              No calibration buckets populated yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-2 font-medium">Prob Band</th>
                    <th className="px-3 py-2 font-medium text-right">Count</th>
                    <th className="px-3 py-2 font-medium text-right">Avg Est %</th>
                    <th className="px-3 py-2 font-medium text-right">Actual Win %</th>
                    <th className="px-4 py-2 font-medium text-right">Calib Delta</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(data.calibrationBuckets ?? []).map((b) => {
                    const delta =
                      b.actualWinRate !== null ? b.actualWinRate - b.avgPredictedProb : null;
                    return (
                      <tr key={b.bucketLabel} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-2 font-mono font-medium text-slate-900 dark:text-slate-100">
                          {b.bucketLabel}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{b.count}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                          {b.avgPredictedProb.toFixed(1)}%
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                          {b.actualWinRate !== null ? `${b.actualWinRate.toFixed(1)}%` : '—'}
                        </td>
                        <td
                          className={`px-4 py-2 text-right font-mono tabular-nums ${
                            delta === null
                              ? 'text-slate-400'
                              : Math.abs(delta) <= 5
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {delta !== null ? `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}%` : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <div className="space-y-6">
        <BreakdownTable title="Performance by Confidence Category" rows={data.byConfidence} />
        <BreakdownTable title="Performance by Source Website" rows={data.bySource} />
        <BreakdownTable title="Performance by Sport" rows={data.bySport} />
        <BreakdownTable title="Performance by Market Type" rows={data.byMarket} />
        <BreakdownTable title="Performance by Odds Range" rows={data.byOddsRange ?? []} />
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Rejected &amp; Excluded Predictions Audit (Counterfactual)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Tracks settled outcomes of excluded, risky, and source-only predictions to surface missed winners versus avoided losses.
            </p>
          </div>
          {(data.rejectedOutcomeAudit ?? []).length === 0 ? (
            <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
              No excluded prediction audit rows recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-2 font-medium">Excluded Tier</th>
                    <th className="px-2 py-2 font-medium text-right">Total</th>
                    <th className="px-2 py-2 font-medium text-right">Settled</th>
                    <th className="px-2 py-2 font-medium text-right">Won</th>
                    <th className="px-2 py-2 font-medium text-right">Lost</th>
                    <th className="px-2 py-2 font-medium text-right">Win %</th>
                    <th className="px-2 py-2 font-medium text-right">ROI</th>
                    <th className="px-4 py-2 font-medium">Audit Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(data.rejectedOutcomeAudit ?? []).map((row) => (
                    <tr key={row.decision} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2 font-medium text-slate-900 dark:text-slate-100">
                        {row.decision}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{row.total}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums">{row.settledNonVoid}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {row.won}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-rose-700 dark:text-rose-400">
                        {row.lost}
                      </td>
                      <td className="px-2 py-2 text-right font-mono font-semibold tabular-nums">
                        {row.winRate !== null ? `${row.winRate.toFixed(1)}%` : '—'}
                      </td>
                      <td
                        className={`px-2 py-2 text-right font-mono font-semibold tabular-nums ${
                          row.roiPercent === null
                            ? 'text-slate-400'
                            : row.roiPercent >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {row.roiPercent !== null
                          ? `${row.roiPercent >= 0 ? '+' : ''}${row.roiPercent.toFixed(1)}%`
                          : '—'}
                      </td>
                      <td className="px-4 py-2 text-slate-600 dark:text-slate-300">
                        {row.missedWinnersNote}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <BreakdownTable title="Performance by Competition (Top 25)" rows={(data.byCompetition ?? []).slice(0, 25)} />
        <BreakdownTable title="Daily Historical Performance" rows={data.byDate} />
      </div>

      <BreakdownTable title="Performance by Model Version" rows={data.byModelVersion} />
    </div>
  );
}
