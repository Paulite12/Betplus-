import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import type { RawPrediction, SourceCoverageReport } from '../../src/types/prediction';
import {
  canonicalSelectionKey,
  isFixtureAlreadyStarted,
} from '../logic/marketMath';
import { normalizeMarketStructured } from '../logic/marketNormalization';
import { classifySport } from '../logic/sportClassification';
import { canonicalTeamKey } from '../logic/teamIdentity';
import { Bet360PredictionAdapter } from './adapters/bet360PredictionAdapter';
import { parseFlexibleDateKey } from './httpClient';
import { runSourceScan } from './sourceScanEngine';

const SOURCE_ID = 'bet360prediction' as const;
const SOURCE_NAME = 'Bet360 Prediction';
const BASE_URL = 'https://bet360prediction.com';

export interface Bet360SectionParseResult {
  rawCollected: number;
  validForToday: number;
  staleOrWrongDate: number;
  staleOrInvalidEntries: number;
  duplicateEntries: number;
  predictions: RawPrediction[];
}

export function parseBet360SectionHtml(params: {
  html: string;
  sectionUrl: string;
  sectionName: string;
  sportHint: string;
  dateKey: string;
  nowDateKey: string;
  nowMinutesLagos: number;
  seenCardKeys: Set<string>;
}): Bet360SectionParseResult {
  const $ = cheerio.load(params.html);
  const todayPanels = $('.fp-tab-panel[data-tab="today"]');
  const cards =
    todayPanels.length > 0
      ? todayPanels.find('.fp-card.fp-rw2, article.fp-prediction-card')
      : $('.fp-card.fp-rw2, article.fp-prediction-card').filter((_, el) => {
          const parentTab = $(el).closest('.fp-tab-panel').attr('data-tab');
          return !parentTab || parentTab === 'today';
        });

  let secRaw = 0;
  let secValid = 0;
  let secStale = 0;
  let staleOrInvalidEntries = 0;
  let duplicateEntries = 0;
  const predictions: RawPrediction[] = [];

  cards.each((_, el) => {
    const card = $(el);
    const startTime =
      card.find('.rw2-time').text().replace(/\s+/g, ' ').trim() ||
      card.attr('data-fpx-time') ||
      'TBA';
    const rawCardDate =
      card.attr('data-fpx-date') ||
      card.attr('data-date') ||
      card.closest('[data-date]').attr('data-date') ||
      card.find('.rw2-date, .fp-date, time[datetime]').first().attr('datetime') ||
      card.find('.rw2-date, .fp-date, time').first().text().trim() ||
      '';
    const cardDate = parseFlexibleDateKey(rawCardDate, params.dateKey);

    const league = (
      card.find('.rw2-league span').text().replace(/\s+/g, ' ').trim() ||
      card.attr('data-fpx-league') ||
      ''
    )
      .replace(/^[\u{1F300}-\u{1FAFF}\u26BD\u26BE\u26F3]\s*/u, '')
      .trim();

    const teams = card
      .find('.rw2-team-name')
      .map((__, t) => $(t).text().trim())
      .get()
      .filter(Boolean);
    const homeTeam = teams[0] || card.attr('data-fpx-home') || '';
    const awayTeam = teams[1] || card.attr('data-fpx-away') || '';
    const rawPred =
      card.find('.rw2-pred-value').text().replace(/\s+/g, ' ').trim() ||
      card.attr('data-fpx-pred') ||
      '';
    const oddsText =
      card.find('.rw2-odds-label strong').text().trim() || card.attr('data-fpx-odds') || '';
    const statusTextOnSource = card
      .find('.rw2-status-badge, .rw2-result-score, .rw2-score, .rw2-result, .rw2-status')
      .text()
      .replace(/\s+/g, ' ')
      .trim();

    const donutNums = card
      .find('.rw2-donut-text')
      .map((__, d) => Number.parseFloat($(d).text().trim()))
      .get()
      .filter((n) => Number.isFinite(n));
    const probabilities1X2 =
      donutNums.length >= 3
        ? { home: donutNums[0], draw: donutNums[1], away: donutNums[2] }
        : undefined;

    if (!homeTeam || !awayTeam || !rawPred) {
      staleOrInvalidEntries++;
      secStale++;
      return;
    }

    secRaw++;

    if (cardDate !== params.dateKey) {
      staleOrInvalidEntries++;
      secStale++;
      return;
    }

    const marketNorm = normalizeMarketStructured(rawPred, params.sectionName, homeTeam, awayTeam);
    const sportClass = classifySport({
      sportHint: params.sportHint,
      sectionName: params.sectionName,
      league,
      homeTeam,
      awayTeam,
      fixture: `${homeTeam} vs ${awayTeam}`,
      rawMarket: marketNorm.market,
      rawSelection: marketNorm.normalizedSelection,
    });
    const sport = sportClass.sport;
    const oddsVal = Number.parseFloat(oddsText);
    const odds = oddsVal && Number.isFinite(oddsVal) && oddsVal > 1 ? oddsVal : null;

    let sourceWinProb: number | null = null;
    if (probabilities1X2) {
      if (marketNorm.normalizedSelection.includes('(1)')) sourceWinProb = (probabilities1X2.home ?? 0) / 100;
      else if (marketNorm.normalizedSelection.includes('(2)')) sourceWinProb = (probabilities1X2.away ?? 0) / 100;
      else if (marketNorm.normalizedSelection.includes('(X)')) sourceWinProb = (probabilities1X2.draw ?? 0) / 100;
      else if (marketNorm.normalizedSelection.includes('1X')) {
        sourceWinProb = Math.min(0.95, ((probabilities1X2.home ?? 0) + (probabilities1X2.draw ?? 0)) / 100);
      } else if (marketNorm.normalizedSelection.includes('X2')) {
        sourceWinProb = Math.min(0.95, ((probabilities1X2.away ?? 0) + (probabilities1X2.draw ?? 0)) / 100);
      }
    }

    const homeKey = canonicalTeamKey(homeTeam);
    const awayKey = canonicalTeamKey(awayTeam);
    const dedupeSignature = `${homeKey}::${awayKey}::${canonicalSelectionKey(
      marketNorm.market,
      marketNorm.normalizedSelection,
      homeTeam,
      awayTeam
    )}`;
    const isDup = params.seenCardKeys.has(dedupeSignature);
    if (isDup) duplicateEntries++;
    else params.seenCardKeys.add(dedupeSignature);

    const alreadySettledOnSite = /won|lost/i.test(statusTextOnSource);
    if (
      alreadySettledOnSite ||
      isFixtureAlreadyStarted(cardDate, startTime, params.nowDateKey, params.nowMinutesLagos, 30)
    ) {
      secStale++;
    } else {
      secValid++;
    }

    const baseId = crypto
      .createHash('sha1')
      .update(`${SOURCE_ID}|${params.dateKey}|${params.sectionUrl}|${homeTeam}|${awayTeam}|${rawPred}`)
      .digest('hex')
      .slice(0, 16);
    const sameIdCount = predictions.filter((p) => p.id === baseId || p.id.startsWith(`${baseId}_`)).length;
    const id = sameIdCount === 0 ? baseId : `${baseId}_${sameIdCount}`;

    predictions.push({
      id,
      dateKey: params.dateKey,
      sourceId: SOURCE_ID,
      sourceName: SOURCE_NAME,
      sectionUrl: params.sectionUrl,
      sectionName: params.sectionName,
      sport,
      competition: league || 'General Competition',
      fixture: `${homeTeam} vs ${awayTeam}`,
      homeTeam,
      awayTeam,
      startTime,
      market: marketNorm.market,
      selection: marketNorm.normalizedSelection,
      odds,
      sourceConfidence: sourceWinProb ? `${Math.round(sourceWinProb * 100)}%` : null,
      sourceWinProb,
      extraContext: {
        probabilities1X2,
        statusTextOnSource: statusTextOnSource || undefined,
        sportClassification: {
          status:
            sportClass.status === 'UNKNOWN' || sportClass.status === 'AMBIGUOUS'
              ? 'UNKNOWN'
              : 'IDENTIFIED',
          confidence: sportClass.confidence,
          reason: sportClass.evidence.join('; '),
          signals: sportClass.evidence,
          rawSourceSport: params.sportHint || undefined,
          rawSectionName: params.sectionName,
          rawLeague: league || undefined,
        },
      },
      collectedAt: new Date().toISOString(),
      isDuplicate: isDup,
      duplicateOfId: null,
    });
  });

  return {
    rawCollected: secRaw,
    validForToday: secValid,
    staleOrWrongDate: secStale,
    staleOrInvalidEntries,
    duplicateEntries,
    predictions,
  };
}

export async function collectBet360Prediction(
  dateKey: string,
  _nowDateKey: string,
  onProgress?: (info: { stage: string; completedSections: number; totalSections: number }) => Promise<void> | void
): Promise<{
  coverage: SourceCoverageReport;
  rawPredictions: RawPrediction[];
}> {
  const adapter = new Bet360PredictionAdapter();
  const res = await runSourceScan({
    adapters: [adapter],
    dateKey,
    triggerType: 'COLLECTOR',
    persistToDb: true,
    onProgress: onProgress
      ? (info) =>
          onProgress({
            stage: info.stage,
            completedSections: info.completedSections,
            totalSections: info.totalSections,
          })
      : undefined,
  });

  const coverage: SourceCoverageReport = res.coverageReports[0] ?? {
    sourceId: SOURCE_ID,
    sourceName: SOURCE_NAME,
    baseUrl: BASE_URL,
    reachable: false,
    robotsAllowed: true,
    scanStatus: 'FAILED',
    coveragePercent: 0,
    sectionsDiscovered: 0,
    sectionsAccessed: 0,
    sectionsScanned: 0,
    sectionsFailed: 1,
    sectionsRestricted: 0,
    sectionsUnscanned: 0,
    rawPredictionsCollected: 0,
    uniqueFixturesCollected: 0,
    marketsCollected: 0,
    duplicateEntries: 0,
    staleOrInvalidEntries: 0,
    layoutFingerprint: '',
    layoutChanged: false,
    errorMessage: 'Collector returned no coverage report.',
    sections: [],
  };

  return {
    coverage,
    rawPredictions: res.rawPredictions,
  };
}
