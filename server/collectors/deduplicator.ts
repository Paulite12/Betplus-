import type { RawPrediction, SourceAttribution, SourceId } from '../../src/types/prediction';
import { canonicalFixtureKey, canonicalSelectionKey } from '../logic/marketMath';

export interface DeduplicatedCandidate {
  candidateKey: string;
  fixtureKey: string;
  dateKey: string;
  sport: string;
  competition: string;
  fixture: string;
  homeTeam: string;
  awayTeam: string;
  startTime: string;
  market: string;
  selection: string;
  bestOdds: number | null;
  sourceIds: SourceId[];
  sourceNames: string[];
  sourceAttributions: SourceAttribution[];
  mergedContext: {
    homeForm?: string[];
    awayForm?: string[];
    criteriaNotes: string[];
    probabilities1X2?: { home?: number; draw?: number; away?: number };
    statusTextOnSource?: string;
  };
}

export function deduplicateRawPool(rawItems: RawPrediction[]): {
  candidates: DeduplicatedCandidate[];
  uniqueFixturesCount: number;
  crossSourceDuplicatesMerged: number;
} {
  const groups = new Map<string, DeduplicatedCandidate>();
  const fixtureKeys = new Set<string>();
  let crossSourceDuplicatesMerged = 0;

  for (const raw of rawItems) {
    const fKey = canonicalFixtureKey(raw.dateKey, raw.sport, raw.homeTeam, raw.awayTeam);
    fixtureKeys.add(fKey);

    // Preserve distinct markets & selections on the same fixture while merging aliased team spellings!
    const candidateKey = `${fKey}::${canonicalSelectionKey(
      raw.market,
      raw.selection,
      raw.homeTeam,
      raw.awayTeam
    )}`;
    const attribution: SourceAttribution = {
      sourceId: raw.sourceId,
      sourceName: raw.sourceName,
      sectionName: raw.sectionName,
      sectionUrl: raw.sectionUrl,
      originalSelection: raw.selection,
      originalMarket: raw.market,
      odds: raw.odds,
      sourceConfidence: raw.sourceConfidence,
      sourceWinProb: raw.sourceWinProb,
    };

    const existing = groups.get(candidateKey);
    if (!existing) {
      groups.set(candidateKey, {
        candidateKey,
        fixtureKey: fKey,
        dateKey: raw.dateKey,
        sport: raw.sport,
        competition: raw.competition,
        fixture: raw.fixture,
        homeTeam: raw.homeTeam,
        awayTeam: raw.awayTeam,
        startTime: raw.startTime,
        market: raw.market,
        selection: raw.selection,
        bestOdds: raw.odds,
        sourceIds: [raw.sourceId],
        sourceNames: [raw.sourceName],
        sourceAttributions: [attribution],
        mergedContext: {
          homeForm: raw.extraContext.homeForm,
          awayForm: raw.extraContext.awayForm,
          criteriaNotes: [...(raw.extraContext.criteriaNotes ?? [])],
          probabilities1X2: raw.extraContext.probabilities1X2,
          statusTextOnSource: raw.extraContext.statusTextOnSource,
        },
      });
    } else {
      crossSourceDuplicatesMerged++;
      if (!existing.sourceIds.includes(raw.sourceId)) {
        existing.sourceIds.push(raw.sourceId);
        existing.sourceNames.push(raw.sourceName);
      }
      const existingAttr = existing.sourceAttributions.find(
        (a) =>
          a.sourceId === raw.sourceId &&
          a.originalMarket === raw.market &&
          a.originalSelection === raw.selection
      );
      if (!existingAttr) {
        existing.sourceAttributions.push(attribution);
      } else if (raw.odds && (!existingAttr.odds || raw.odds > existingAttr.odds)) {
        existingAttr.odds = raw.odds;
      }
      if (raw.odds && (!existing.bestOdds || raw.odds > existing.bestOdds)) {
        existing.bestOdds = raw.odds;
      }
      if (existing.startTime === 'TBA' && raw.startTime !== 'TBA') {
        existing.startTime = raw.startTime;
      }
      if (!existing.mergedContext.homeForm && raw.extraContext.homeForm) {
        existing.mergedContext.homeForm = raw.extraContext.homeForm;
      }
      if (!existing.mergedContext.awayForm && raw.extraContext.awayForm) {
        existing.mergedContext.awayForm = raw.extraContext.awayForm;
      }
      if (!existing.mergedContext.probabilities1X2 && raw.extraContext.probabilities1X2) {
        existing.mergedContext.probabilities1X2 = raw.extraContext.probabilities1X2;
      }
      for (const note of raw.extraContext.criteriaNotes ?? []) {
        if (!existing.mergedContext.criteriaNotes.includes(note)) {
          existing.mergedContext.criteriaNotes.push(note);
        }
      }
    }
  }

  return {
    candidates: Array.from(groups.values()),
    uniqueFixturesCount: fixtureKeys.size,
    crossSourceDuplicatesMerged,
  };
}
