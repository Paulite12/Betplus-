import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  HelpCircle,
  XCircle,
} from 'lucide-react';
import type {
  AnalyzedPrediction,
  PredictionStatus,
  SportyBetVerificationRecord,
} from '../types/prediction';
import {
  formatEv,
  formatIsoTimestamp,
  formatOdds,
  formatPercent,
  formatValueLabel,
  getConfidenceStyle,
  getStatusStyle,
} from '../utils/formatters';

interface PredictionCardProps {
  prediction: AnalyzedPrediction;
  sportybetVerification?: SportyBetVerificationRecord | null;
  showDecisionReason?: boolean;
}

function StatusIcon({ status }: { status: PredictionStatus }) {
  switch (status) {
    case 'WON':
      return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />;
    case 'LOST':
      return <XCircle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />;
    case 'POSTPONED':
    case 'ABANDONED':
      return <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />;
    case 'RESULT UNCONFIRMED':
    case 'VOID':
      return <HelpCircle className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />;
    case 'PENDING':
    default:
      return <Clock className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />;
  }
}

export function PredictionCard({
  prediction,
  sportybetVerification = null,
  showDecisionReason = false,
}: PredictionCardProps) {
  const [expanded, setExpanded] = useState(false);
  const confStyle = getConfidenceStyle(prediction.confidence);
  const statusStyle = getStatusStyle(prediction.status);

  const originRatings = prediction.sourceAttributions
    .map((a) => {
      const rating =
        a.sourceConfidence ||
        (a.sourceWinProb !== null && a.sourceWinProb !== undefined
          ? `${Math.round(a.sourceWinProb * 100)}%`
          : null);
      return rating ? `${a.sourceName}: ${rating}` : null;
    })
    .filter((x): x is string => Boolean(x));

  const decisionDisplay =
    prediction.decision === 'PUBLISHED'
      ? { label: 'QUALIFIED', cls: 'text-emerald-700 dark:text-emerald-400' }
      : prediction.decision === 'RISKY'
        ? { label: 'HIGH RISK', cls: 'text-amber-700 dark:text-amber-400' }
        : prediction.decision === 'SOURCE_ONLY'
          ? { label: 'SOURCE ONLY', cls: 'text-slate-600 dark:text-slate-400' }
          : { label: 'REJECTED', cls: 'text-rose-700 dark:text-rose-400' };

  let sportybetLabel = 'Not Checked';
  let sportybetClass = 'text-slate-500 dark:text-slate-400';
  if (sportybetVerification) {
    if (
      (sportybetVerification.availabilityStatus === 'VERIFIED' ||
        sportybetVerification.availabilityStatus === 'ODDS_CHANGED') &&
      sportybetVerification.sportybetOdds !== null
    ) {
      sportybetLabel = `Verified @ ${sportybetVerification.sportybetOdds.toFixed(2)}`;
      sportybetClass = 'text-emerald-700 dark:text-emerald-400 font-semibold';
    } else {
      const reasonSuffix = sportybetVerification.notFoundReasonCode
        ? ` · ${sportybetVerification.notFoundReasonCode}`
        : '';
      sportybetLabel = `Unavailable (${sportybetVerification.availabilityStatus.replace(/_/g, ' ')}${reasonSuffix})`;
      sportybetClass = 'text-amber-700 dark:text-amber-400';
    }
  } else if (prediction.decision === 'RISKY') {
    sportybetLabel = 'Excluded (High Risk)';
  } else if (prediction.decision === 'SOURCE_ONLY') {
    sportybetLabel = 'Excluded (Source Only)';
  } else if (prediction.decision === 'REJECTED') {
    sportybetLabel = 'Excluded (Rejected)';
  }

  return (
    <article className="rounded-xl border border-slate-200 bg-white p-5 transition-colors hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700">
      {/* Unboxed quiet metadata line */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 max-w-full">
          <span className="font-semibold text-slate-800 dark:text-slate-200">{prediction.sport}</span>
          <span aria-hidden="true">·</span>
          <span className="truncate max-w-[210px] sm:max-w-md">{prediction.competition}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">{prediction.dateKey}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">{prediction.startTime} WAT</span>
        </div>

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0 max-w-full sm:shrink-0">
          <span className={`text-xs font-semibold ${decisionDisplay.cls}`}>{decisionDisplay.label}</span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">|</span>
          <span className={`text-xs font-semibold ${confStyle.textClass}`}>
            {confStyle.shortLabel}
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">|</span>
          <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${statusStyle.textClass}`}>
            <StatusIcon status={prediction.status} />
            <span>
              {statusStyle.label}
              {prediction.actualScore ? ` (${prediction.actualScore})` : ''}
            </span>
          </span>
        </div>
      </div>

      {/* Fixture & Primary Original Selection */}
      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug">
            {prediction.fixture}
          </h3>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            <span className="text-slate-500 dark:text-slate-400">Original Market:</span>{' '}
            <span className="font-medium text-slate-800 dark:text-slate-200">{prediction.market}</span>
            <span className="mx-2 text-slate-300 dark:text-slate-700">/</span>
            <span className="text-slate-500 dark:text-slate-400">Original Selection:</span>{' '}
            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
              {prediction.ourSelection}
            </span>
          </p>
        </div>

        {/* Tabular Quantitative Metrics */}
        <div className="grid grid-cols-4 gap-2 sm:gap-5 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100 dark:border-slate-800 min-w-0 sm:shrink-0">
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Source Odds</div>
            <div className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {formatOdds(prediction.odds)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">BetPulse Prob</div>
            <div className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {formatPercent(prediction.estimatedProbability, 1)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Implied</div>
            <div className="font-mono text-sm font-medium tabular-nums text-slate-600 dark:text-slate-300">
              {formatPercent(prediction.impliedProbability, 1)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Exp. Value</div>
            <div
              className={`font-mono text-sm font-semibold tabular-nums ${
                prediction.expectedValue === null
                  ? 'text-slate-400'
                  : prediction.expectedValue >= 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-700 dark:text-rose-400'
              }`}
            >
              {formatEv(prediction.expectedValue)}
            </div>
          </div>
        </div>
      </div>

      {/* Origin Confidence vs BetPulse Analysis & Risk Warning */}
      <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800/80 space-y-1.5 text-sm">
        <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
          {prediction.analyticalExplanation}
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
          <span>
            <span className="font-semibold text-slate-700 dark:text-slate-300">Origin Website Confidence:</span>{' '}
            {originRatings.length > 0 ? originRatings.join(' · ') : 'Unrated by source'}
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">|</span>
          <span>
            <span className="font-semibold text-slate-700 dark:text-slate-300">SportyBet Nigeria:</span>{' '}
            <span className={`font-mono ${sportybetClass}`}>{sportybetLabel}</span>
          </span>
        </div>
        {sportybetVerification &&
          (sportybetVerification.availabilityStatus === 'VERIFIED' ||
            sportybetVerification.availabilityStatus === 'ODDS_CHANGED') &&
          typeof sportybetVerification.marketProbability === 'number' && (
            <div
              data-testid="card-market-based-strip"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-mono tabular-nums text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200"
            >
              <span className="font-sans font-semibold text-amber-800 dark:text-amber-300">
                market-based (not independent)
              </span>
              <span>
                Prob: <strong>{(sportybetVerification.marketProbability * 100).toFixed(1)}%</strong>
                {typeof sportybetVerification.marketUncertainty === 'number'
                  ? ` ±${(sportybetVerification.marketUncertainty * 100).toFixed(1)}%`
                  : ''}
              </span>
              {typeof sportybetVerification.marketMargin === 'number' && (
                <span>
                  Margin: <strong>{(sportybetVerification.marketMargin * 100).toFixed(2)}%</strong>
                </span>
              )}
              {typeof sportybetVerification.expectedReturnPer100 === 'number' && (
                <span>
                  E[Return]: <strong>{sportybetVerification.expectedReturnPer100.toFixed(1)}/100</strong>
                </span>
              )}
              {sportybetVerification.deVigMethod && (
                <span className="text-slate-500 dark:text-slate-400">
                  ({sportybetVerification.deVigMethod})
                </span>
              )}
            </div>
          )}
        <p className="text-xs text-amber-800 dark:text-amber-300/90 flex items-start gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            <span className="font-semibold">Risk Factors:</span> {prediction.mainRiskWarning}
          </span>
        </p>
        {(showDecisionReason ||
          prediction.decision === 'REJECTED' ||
          prediction.decision === 'SOURCE_ONLY') && (
          <p className="text-xs text-slate-600 dark:text-slate-400">
            <span className="font-semibold">Qualification Decision:</span> {prediction.decisionReason}
          </p>
        )}
        {prediction.experimentalAssessment && (
          <div className="mt-2 border-t border-slate-100 pt-2 text-xs space-y-1 dark:border-slate-800/80">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span
                className={`font-semibold ${
                  prediction.experimentalAssessment.badge === 'Experimental (not validated)'
                    ? 'text-amber-700 dark:text-amber-400'
                    : prediction.experimentalAssessment.badge === 'No independent data (stale)'
                      ? 'text-rose-700 dark:text-rose-400'
                      : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                {prediction.experimentalAssessment.badge}
              </span>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
              <span className="text-slate-600 dark:text-slate-400">
                {prediction.experimentalAssessment.leagueLabel}
              </span>
              {prediction.experimentalAssessment.modelName && (
                <>
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                  <span className="text-slate-500 dark:text-slate-400">
                    {prediction.experimentalAssessment.modelName} (zero-odds)
                  </span>
                </>
              )}
            </div>
            {prediction.experimentalAssessment.matchRating &&
              (prediction.experimentalAssessment.matchRating.matchStatus === 'MATCHED' ||
                prediction.experimentalAssessment.matchRating.matchStatus === 'STALE') && (
                <p className="font-mono text-[11px] tabular-nums text-slate-700 dark:text-slate-300">
                  {prediction.experimentalAssessment.matchRating.matchStatus === 'MATCHED' &&
                  prediction.experimentalAssessment.matchRating.independentProbability !== null ? (
                    <>
                      Zero-odds Elo Prob:{' '}
                      <strong className="text-slate-900 dark:text-white">
                        {(
                          prediction.experimentalAssessment.matchRating.independentProbability * 100
                        ).toFixed(1)}
                        %
                      </strong>
                      {prediction.experimentalAssessment.matchRating.surfaceUsed
                        ? ` (${prediction.experimentalAssessment.matchRating.surfaceUsed} adj)`
                        : prediction.experimentalAssessment.matchRating.homeAdvantageApplied
                          ? ` (+${prediction.experimentalAssessment.matchRating.homeAdvantageApplied} home)`
                          : ''}{' '}
                      ·{' '}
                    </>
                  ) : null}
                  {prediction.experimentalAssessment.matchRating.homeEntityName}:{' '}
                  {prediction.experimentalAssessment.matchRating.homeElo} (
                  {prediction.experimentalAssessment.matchRating.homeMatchesPlayed} matches, as-of{' '}
                  {prediction.experimentalAssessment.matchRating.homeAsOfDate ?? '—'}) ·{' '}
                  {prediction.experimentalAssessment.matchRating.awayEntityName}:{' '}
                  {prediction.experimentalAssessment.matchRating.awayElo} (
                  {prediction.experimentalAssessment.matchRating.awayMatchesPlayed} matches, as-of{' '}
                  {prediction.experimentalAssessment.matchRating.awayAsOfDate ?? '—'})
                </p>
              )}
            <p className="text-slate-600 dark:text-slate-400">
              <span className="font-semibold text-slate-700 dark:text-slate-300">Why not ticket-eligible:</span>{' '}
              {prediction.experimentalAssessment.ineligibleReason}
            </p>
            {prediction.experimentalAssessment.missingDataReason && (
              <p className="text-slate-600 dark:text-slate-400">
                <span className="font-semibold text-slate-700 dark:text-slate-300">What is missing:</span>{' '}
                {prediction.experimentalAssessment.missingDataReason}
              </p>
            )}
            <div className="grid gap-2 pt-0.5 sm:grid-cols-2">
              {prediction.experimentalAssessment.evidenceFor.length > 0 && (
                <p className="text-emerald-800 dark:text-emerald-300/90">
                  <span className="font-semibold">Evidence for:</span>{' '}
                  {prediction.experimentalAssessment.evidenceFor[0]}
                </p>
              )}
              {prediction.experimentalAssessment.evidenceAgainst.length > 0 && (
                <p className="text-amber-800 dark:text-amber-300/90">
                  <span className="font-semibold">Evidence against:</span>{' '}
                  {prediction.experimentalAssessment.evidenceAgainst[0]}
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Source attribution + Analysis time + Expand evidence button */}
      <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>Collected From:</span>
          {prediction.sourceAttributions.map((attr, idx) => (
            <span key={`${attr.sourceId}-${attr.sectionUrl}-${idx}`} className="text-slate-700 dark:text-slate-300">
              {idx > 0 && <span className="mr-2 text-slate-300 dark:text-slate-700">·</span>}
              <span className="font-medium">
                {attr.sourceName}
                {attr.sourceId === 'victorspredict' ? ' (Retired Source)' : ''}
              </span> ({attr.originalMarket}: {attr.originalSelection}
              {attr.odds ? ` @ ${attr.odds.toFixed(2)}` : ''})
            </span>
          ))}
          <span className="text-slate-300 dark:text-slate-700">·</span>
          <span>{formatValueLabel(prediction.valueClassification)}</span>
          <span className="text-slate-300 dark:text-slate-700">·</span>
          <span className="font-mono tabular-nums">Analyzed: {formatIsoTimestamp(prediction.createdAt)}</span>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1 font-medium text-slate-700 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
        >
          <span>{expanded ? 'Hide methodology & evidence' : 'Methodology & evidence'}</span>
          {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {expanded && (
        <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3 text-xs">
          {prediction.methodology && (
            <div>
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                Statistical Methodology:{' '}
              </span>
              <span className="text-slate-600 dark:text-slate-300">{prediction.methodology}</span>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <h4 className="font-semibold text-slate-800 dark:text-slate-200 mb-1.5">
                Supporting Evidence &amp; External Research
              </h4>
              <ul className="space-y-1 text-slate-600 dark:text-slate-400 list-disc pl-4">
                {prediction.supportingEvidence.map((ev, i) => (
                  <li key={i}>{ev}</li>
                ))}
                {(prediction.externalSignalsUsed ?? []).map((sig, i) => (
                  <li key={`ext-${i}`} className="text-slate-700 dark:text-slate-300">
                    {sig}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4 className="font-semibold text-slate-800 dark:text-slate-200 mb-1.5">
                Risk Factors &amp; Alternative Markets
              </h4>
              <ul className="space-y-1 text-slate-600 dark:text-slate-400 list-disc pl-4">
                {prediction.riskFactors.map((rf, i) => (
                  <li key={i}>{rf}</li>
                ))}
                {(prediction.alternativeMarketsEvaluated ?? []).slice(0, 4).map((alt, i) => (
                  <li key={`alt-${i}`} className="font-mono tabular-nums">
                    Alt: {alt.market} — {alt.selection} ({(alt.estimatedProbability * 100).toFixed(0)}%)
                  </li>
                ))}
                {prediction.settlementNotes && (
                  <li className="text-slate-800 dark:text-slate-200 font-medium">
                    Settlement: {prediction.settlementNotes}
                  </li>
                )}
                <li>Model version: {prediction.modelVersion}</li>
              </ul>
            </div>
          </div>

          {prediction.experimentalAssessment && (
            <div className="border-t border-slate-100 pt-3 dark:border-slate-800 space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h4 className="font-semibold text-slate-800 dark:text-slate-200">
                  Non-Football Research Assessment ({prediction.experimentalAssessment.badge})
                </h4>
                {prediction.experimentalAssessment.sourceName && (
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Source: {prediction.experimentalAssessment.sourceName}
                    {prediction.experimentalAssessment.terms
                      ? ` · ${prediction.experimentalAssessment.terms}`
                      : ''}
                  </span>
                )}
              </div>
              {prediction.experimentalAssessment.backtest && (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 font-mono tabular-nums text-[11px] text-slate-700 dark:text-slate-300">
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">OOS Matches</div>
                    <div className="font-semibold">
                      {prediction.experimentalAssessment.backtest.sampleSize.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Hit Rate</div>
                    <div className="font-semibold">
                      {(prediction.experimentalAssessment.backtest.hitRate * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Brier / Base</div>
                    <div className="font-semibold">
                      {prediction.experimentalAssessment.backtest.brierScore.toFixed(4)} /{' '}
                      {prediction.experimentalAssessment.backtest.baselineBrier.toFixed(4)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Skill vs Base</div>
                    <div className="font-semibold">
                      {prediction.experimentalAssessment.backtest.skillVsBaseline >= 0 ? '+' : ''}
                      {(prediction.experimentalAssessment.backtest.skillVsBaseline * 100).toFixed(2)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">LogLoss / ECE</div>
                    <div className="font-semibold">
                      {prediction.experimentalAssessment.backtest.logLoss.toFixed(4)} /{' '}
                      {prediction.experimentalAssessment.backtest.ece.toFixed(4)}
                    </div>
                  </div>
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                {prediction.experimentalAssessment.evidenceFor.length > 0 && (
                  <ul className="list-disc pl-4 space-y-0.5 text-slate-600 dark:text-slate-400">
                    {prediction.experimentalAssessment.evidenceFor.map((item, i) => (
                      <li key={`ef-${i}`}>{item}</li>
                    ))}
                  </ul>
                )}
                {prediction.experimentalAssessment.evidenceAgainst.length > 0 && (
                  <ul className="list-disc pl-4 space-y-0.5 text-slate-600 dark:text-slate-400">
                    {prediction.experimentalAssessment.evidenceAgainst.map((item, i) => (
                      <li key={`ea-${i}`}>{item}</li>
                    ))}
                  </ul>
                )}
              </div>
              {prediction.experimentalAssessment.recencyNote && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Recency: {prediction.experimentalAssessment.recencyNote}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </article>
  );
}
