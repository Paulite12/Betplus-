import type { RawPrediction, SourceAttribution, SourceId } from '../../src/types/prediction';
import { canonicalFixtureKey, canonicalSelectionKey, parseTimeToMinutes } from '../logic/marketMath';
import { matchMatchupsWithContext } from '../logic/teamIdentity';

export type CandidateVerificationFlag =
  | 'POSTPONED'
  | 'CANCELLED'
  | 'ABANDONED'
  | 'STALE_SETTLED'
  | 'MISSING_ODDS'
  | 'MISSING_KICKOFF'
  | 'DUPLICATE_WITHIN_SOURCE'
  | 'DUPLICATE_ACROSS_SOURCES'
  | 'CONFLICT_KICKOFF_MISMATCH'
  | 'CONFLICT_ODDS_SPREAD'
  | 'CONFLICT_REVERSED_HOME_AWAY';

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
    verificationFlags?: CandidateVerificationFlag[];
  };
}

function addFlag(
  candidate: DeduplicatedCandidate,
  flag: CandidateVerificationFlag,
  note?: string
): void {
  const flags = candidate.mergedContext.verificationFlags ?? [];
  if (!flags.includes(flag)) {
    flags.push(flag);
    candidate.mergedContext.verificationFlags = flags;
  }
  if (note && !candidate.mergedContext.criteriaNotes.includes(note)) {
    candidate.mergedContext.criteriaNotes.push(note);
  }
}

function applySourceStatusFlags(candidate: DeduplicatedCandidate, raw: RawPrediction): void {
  const statusText = raw.extraContext.statusTextOnSource ?? '';
  if (/\b(postponed|pst)\b/i.test(statusText)) {
    addFlag(candidate, 'POSTPONED', `Source status indicates postponed (${statusText}).`);
  } else if (/\b(cancelled|canceled|canc)\b/i.test(statusText)) {
    addFlag(candidate, 'CANCELLED', `Source status indicates cancelled (${statusText}).`);
  } else if (/\b(abandoned|abd|suspended)\b/i.test(statusText)) {
    addFlag(candidate, 'ABANDONED', `Source status indicates abandoned/suspended (${statusText}).`);
  } else if (/\b(won|lost|ft|finished)\b/i.test(statusText)) {
    addFlag(candidate, 'STALE_SETTLED', `Source shows event already settled (${statusText}).`);
  }

  if (raw.odds === null) {
    addFlag(candidate, 'MISSING_ODDS');
  }
  if (!raw.startTime || raw.startTime.toUpperCase() === 'TBA') {
    addFlag(candidate, 'MISSING_KICKOFF');
  }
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
      const candidate: DeduplicatedCandidate = {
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
          verificationFlags: [],
        },
      };
      applySourceStatusFlags(candidate, raw);
      groups.set(candidateKey, candidate);
    } else {
      crossSourceDuplicatesMerged++;
      const sameSource = existing.sourceIds.includes(raw.sourceId);
      addFlag(
        existing,
        sameSource ? 'DUPLICATE_WITHIN_SOURCE' : 'DUPLICATE_ACROSS_SOURCES'
      );

      if (!sameSource) {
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

      // Detect significant kickoff discrepancy across merged entries (> 180 mins)
      const prevMins = parseTimeToMinutes(existing.startTime);
      const nextMins = parseTimeToMinutes(raw.startTime);
      if (prevMins !== null && nextMins !== null && Math.abs(prevMins - nextMins) > 180) {
        addFlag(
          existing,
          'CONFLICT_KICKOFF_MISMATCH',
          `Conflicting kickoff times across entries (${existing.startTime} vs ${raw.startTime}).`
        );
      }

      // Detect large odds spread across sources (> 25% relative difference)
      const validOdds = existing.sourceAttributions
        .map((a) => a.odds)
        .filter((o): o is number => typeof o === 'number' && Number.isFinite(o) && o > 1);
      if (raw.odds && raw.odds > 1) validOdds.push(raw.odds);
      if (validOdds.length >= 2) {
        const minOdds = Math.min(...validOdds);
        const maxOdds = Math.max(...validOdds);
        if ((maxOdds - minOdds) / minOdds > 0.25) {
          addFlag(
            existing,
            'CONFLICT_ODDS_SPREAD',
            `Cross-source odds spread detected (${minOdds.toFixed(2)} vs ${maxOdds.toFixed(2)}).`
          );
        }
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
      if (!existing.mergedContext.statusTextOnSource && raw.extraContext.statusTextOnSource) {
        existing.mergedContext.statusTextOnSource = raw.extraContext.statusTextOnSource;
      }
      applySourceStatusFlags(existing, raw);

      for (const note of raw.extraContext.criteriaNotes ?? []) {
        if (!existing.mergedContext.criteriaNotes.includes(note)) {
          existing.mergedContext.criteriaNotes.push(note);
        }
      }
    }
  }

  // Detect reversed home/away pairings across distinct fixture candidates on same date & sport
  const candidateList = Array.from(groups.values());
  for (let i = 0; i < candidateList.length; i++) {
    const a = candidateList[i];
    for (let j = i + 1; j < candidateList.length; j++) {
      const b = candidateList[j];
      if (a.dateKey !== b.dateKey || a.fixtureKey === b.fixtureKey) continue;
      const cmp = matchMatchupsWithContext({
        sportA: a.sport,
        competitionA: a.competition,
        homeA: a.homeTeam,
        awayA: a.awayTeam,
        sportB: b.sport,
        competitionB: b.competition,
        homeB: b.homeTeam,
        awayB: b.awayTeam,
      });
      if (cmp.status === 'REVERSED') {
        addFlag(
          a,
          'CONFLICT_REVERSED_HOME_AWAY',
          `Possible reversed home/away pairing with "${b.fixture}" (${b.sourceNames.join(', ')}).`
        );
        addFlag(
          b,
          'CONFLICT_REVERSED_HOME_AWAY',
          `Possible reversed home/away pairing with "${a.fixture}" (${a.sourceNames.join(', ')}).`
        );
      }
    }
  }

  return {
    candidates: candidateList,
    uniqueFixturesCount: fixtureKeys.size,
    crossSourceDuplicatesMerged,
  };
}
