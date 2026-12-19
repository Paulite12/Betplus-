import type {
  ClaimVerificationSummary,
  VerifiedSourceClaim,
} from '../../src/types/prediction';
import type { DeduplicatedCandidate } from '../collectors/deduplicator';
import type { ExternalFixtureResearch } from './externalResearch';

const INJECTION_PATTERNS: RegExp[] = [
  /<script\b[^>]*>[\s\S]*?<\/script>/gi,
  /<style\b[^>]*>[\s\S]*?<\/style>/gi,
  /<[^>]+>/g,
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/gi,
  /disregard\s+(?:all\s+)?(?:previous|prior|system)\s+prompts?/gi,
  /\b(?:system|developer|assistant)\s*:\s*/gi,
  /<\|(?:im_start|im_end|system|user|assistant)\|>/gi,
  /```[\s\S]*?```/g,
  /[\u200B-\u200D\uFEFF]/g,
];

export function sanitizeScrapedText(input: string | null | undefined, maxLen = 280): string {
  if (!input) return '';
  let clean = String(input);
  for (const pat of INJECTION_PATTERNS) {
    clean = clean.replace(pat, ' ');
  }
  clean = clean.replace(/\s+/g, ' ').trim();
  if (clean.length > maxLen) {
    clean = `${clean.slice(0, maxLen - 3).trim()}...`;
  }
  return clean;
}

interface ExtractedClaim {
  claimText: string;
  sourceName: string;
  kind: 'FORM_STREAK' | 'SCORING_RATE' | 'STANDINGS_RANK' | 'INJURY_NEWS' | 'GENERAL';
  subjectSide: 'home' | 'away' | 'either';
  expectedWinCount?: number;
  expectsUnbeaten?: boolean;
  expectsLosingStreak?: boolean;
  expectsTopTable?: boolean;
  expectsBottomTable?: boolean;
  expectsHighScoring?: boolean;
  expectsLowScoring?: boolean;
  claimedAvgValue?: number;
}

function detectSubjectSide(text: string, homeTeam: string, awayTeam: string): 'home' | 'away' | 'either' {
  const low = text.toLowerCase();
  const hTokens = homeTeam
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 3);
  const aTokens = awayTeam
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 3);

  const hitsHome = /\bhome\b|\bhosts?\b/i.test(low) || hTokens.some((t) => low.includes(t));
  const hitsAway = /\baway\b|\bvisitors?\b/i.test(low) || aTokens.some((t) => low.includes(t));

  if (hitsHome && !hitsAway) return 'home';
  if (hitsAway && !hitsHome) return 'away';
  return 'either';
}

export function extractSourceClaims(cand: DeduplicatedCandidate): {
  claims: ExtractedClaim[];
  sanitizedNotes: string[];
} {
  const claims: ExtractedClaim[] = [];
  const sanitizedNotes: string[] = [];
  const seen = new Set<string>();

  const rawSnippets: Array<{ text: string; sourceName: string }> = [];
  for (const note of cand.mergedContext.criteriaNotes ?? []) {
    rawSnippets.push({
      text: note,
      sourceName: cand.sourceNames[0] ?? 'Approved Source',
    });
  }
  for (const attr of cand.sourceAttributions ?? []) {
    if (attr.sectionName) {
      rawSnippets.push({ text: attr.sectionName, sourceName: attr.sourceName });
    }
    if (attr.originalSelection && attr.originalSelection.length > 18) {
      rawSnippets.push({ text: attr.originalSelection, sourceName: attr.sourceName });
    }
  }

  for (const item of rawSnippets) {
    const clean = sanitizeScrapedText(item.text);
    if (!clean || clean.length < 6) continue;
    const dedupKey = clean.toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    sanitizedNotes.push(clean);

    const low = clean.toLowerCase();
    const subjectSide = detectSubjectSide(clean, cand.homeTeam, cand.awayTeam);

    const winStreakMatch = low.match(/\b(?:won|winning)\s+(?:their\s+)?(?:last|past)\s+(\d+)\b|\b(\d+)\s*[-\s]?(?:match|game)\s+win(?:ning)?\s+streak\b/);
    const unbeatenMatch = low.match(/\bunbeaten\s+(?:in\s+)?(?:their\s+)?(?:last\s+)?(\d+)?\b/);
    const losingStreakMatch = low.match(/\blost\s+(?:their\s+)?(?:last|past)\s+(\d+)\b|\bwinless\s+(?:in\s+)?(\d+)\b/);

    if (winStreakMatch || unbeatenMatch || losingStreakMatch) {
      claims.push({
        claimText: clean,
        sourceName: item.sourceName,
        kind: 'FORM_STREAK',
        subjectSide,
        expectedWinCount: winStreakMatch ? Number(winStreakMatch[1] ?? winStreakMatch[2]) : undefined,
        expectsUnbeaten: Boolean(unbeatenMatch),
        expectsLosingStreak: Boolean(losingStreakMatch),
      });
      continue;
    }

    const avgGoalsMatch = low.match(/\baverag(?:e|ing)\s+(\d+(?:\.\d+)?)\s*(?:goals|points|runs)/);
    if (avgGoalsMatch || /\b(high[-\s]?scoring|free[-\s]?scoring|prolific attack|tight defense|tight defence|low[-\s]?scoring)\b/.test(low)) {
      claims.push({
        claimText: clean,
        sourceName: item.sourceName,
        kind: 'SCORING_RATE',
        subjectSide,
        claimedAvgValue: avgGoalsMatch ? Number(avgGoalsMatch[1]) : undefined,
        expectsHighScoring: /\b(high[-\s]?scoring|free[-\s]?scoring|prolific)\b/.test(low) || (avgGoalsMatch ? Number(avgGoalsMatch[1]) >= 2.0 : false),
        expectsLowScoring: /\b(low[-\s]?scoring|tight defens|tight defenc|struggl(?:e|ing) to score)\b/.test(low),
      });
      continue;
    }

    if (/\b(top of the table|league leaders?|table toppers?|1st place|top[-\s]?4|relegation zone|bottom of the table)\b/.test(low)) {
      claims.push({
        claimText: clean,
        sourceName: item.sourceName,
        kind: 'STANDINGS_RANK',
        subjectSide,
        expectsTopTable: /\b(top of the table|league leaders?|table toppers?|1st place|top[-\s]?4)\b/.test(low),
        expectsBottomTable: /\b(relegation zone|bottom of the table)\b/.test(low),
      });
      continue;
    }

    if (/\b(injur(?:y|ed|ies)|suspend(?:ed|sion)|missing key|ruled out|lineup)\b/.test(low)) {
      claims.push({
        claimText: clean,
        sourceName: item.sourceName,
        kind: 'INJURY_NEWS',
        subjectSide,
      });
    }
  }

  return { claims, sanitizedNotes };
}

export function verifyCandidateClaims(
  cand: DeduplicatedCandidate,
  research?: ExternalFixtureResearch
): {
  claims: VerifiedSourceClaim[];
  summary: ClaimVerificationSummary;
  hasContradiction: boolean;
  sanitizedNotes: string[];
} {
  const { claims: extracted, sanitizedNotes } = extractSourceClaims(cand);
  const st = research?.standingsContext;
  const verifiedClaims: VerifiedSourceClaim[] = [];

  for (const claim of extracted) {
    let status: VerifiedSourceClaim['status'] = 'UNVERIFIABLE';
    let evidenceNote = 'No independent provider data covers this claim.';

    if (claim.kind === 'FORM_STREAK' && st) {
      const form =
        claim.subjectSide === 'away'
          ? st.awayRecentForm
          : st.homeRecentForm;
      if (form && form.length > 0) {
        if (claim.expectsUnbeaten) {
          const checkSlice = form.slice(-Math.min(form.length, 5));
          const losses = checkSlice.filter((r) => r === 'L').length;
          if (losses > 0) {
            status = 'CONTRADICTED';
            evidenceNote = `Independent form [${checkSlice.join('')}] shows ${losses} loss(es), contradicting unbeaten claim.`;
          } else {
            status = 'VERIFIED';
            evidenceNote = `Independent form [${checkSlice.join('')}] confirms unbeaten run.`;
          }
        } else if (claim.expectedWinCount && claim.expectedWinCount > 0) {
          const n = Math.min(form.length, claim.expectedWinCount);
          const checkSlice = form.slice(-n);
          const wins = checkSlice.filter((r) => r === 'W').length;
          if (wins === n && n >= 2) {
            status = 'VERIFIED';
            evidenceNote = `Independent form [${checkSlice.join('')}] confirms ${wins}/${n} recent wins.`;
          } else if (wins < Math.max(1, n - 1)) {
            status = 'CONTRADICTED';
            evidenceNote = `Independent form [${checkSlice.join('')}] shows ${wins} wins in last ${n}, contradicting win streak claim.`;
          }
        } else if (claim.expectsLosingStreak) {
          const checkSlice = form.slice(-Math.min(form.length, 4));
          const wins = checkSlice.filter((r) => r === 'W').length;
          if (wins >= 2) {
            status = 'CONTRADICTED';
            evidenceNote = `Independent form [${checkSlice.join('')}] shows ${wins} wins, contradicting losing streak claim.`;
          } else if (checkSlice.every((r) => r !== 'W')) {
            status = 'VERIFIED';
            evidenceNote = `Independent form [${checkSlice.join('')}] confirms winless run.`;
          }
        }
      }
    } else if (claim.kind === 'STANDINGS_RANK' && st) {
      const rank =
        claim.subjectSide === 'away'
          ? st.awayRank
          : st.homeRank;
      if (typeof rank === 'number' && Number.isFinite(rank)) {
        if (claim.expectsTopTable) {
          if (rank <= 4) {
            status = 'VERIFIED';
            evidenceNote = `Independent standings confirm rank #${rank} in ${st.competitionName}.`;
          } else if (rank >= 9) {
            status = 'CONTRADICTED';
            evidenceNote = `Independent standings show rank #${rank} in ${st.competitionName}, contradicting top-table claim.`;
          }
        } else if (claim.expectsBottomTable) {
          if (rank >= 14) {
            status = 'VERIFIED';
            evidenceNote = `Independent standings confirm lower-table rank #${rank}.`;
          } else if (rank <= 8) {
            status = 'CONTRADICTED';
            evidenceNote = `Independent standings show rank #${rank}, contradicting bottom-table claim.`;
          }
        }
      }
    } else if (claim.kind === 'SCORING_RATE' && st) {
      const gf =
        claim.subjectSide === 'away'
          ? st.awayGoalsForPerGame
          : st.homeGoalsForPerGame;
      const ga =
        claim.subjectSide === 'away'
          ? st.awayGoalsAgainstPerGame
          : st.homeGoalsAgainstPerGame;
      if (typeof gf === 'number' && Number.isFinite(gf)) {
        if (claim.claimedAvgValue !== undefined && Math.abs(gf - claim.claimedAvgValue) > 0.85) {
          status = 'CONTRADICTED';
          evidenceNote = `Independent scoring rate ${gf.toFixed(2)}/game contradicts claimed ${claim.claimedAvgValue.toFixed(2)}.`;
        } else if (claim.expectsHighScoring) {
          if (gf >= 1.65) {
            status = 'VERIFIED';
            evidenceNote = `Independent scoring rate ${gf.toFixed(2)}/game supports high-scoring claim.`;
          } else if (gf < 1.05 && (ga === undefined || ga < 1.15)) {
            status = 'CONTRADICTED';
            evidenceNote = `Independent scoring rate ${gf.toFixed(2)}/game contradicts high-scoring claim.`;
          }
        } else if (claim.expectsLowScoring) {
          if (gf <= 1.15 && (ga === undefined || ga <= 1.15)) {
            status = 'VERIFIED';
            evidenceNote = `Independent rates (${gf.toFixed(2)} GF / ${(ga ?? 0).toFixed(2)} GA) support low-scoring claim.`;
          } else if (gf >= 1.9 && (ga ?? 0) >= 1.5) {
            status = 'CONTRADICTED';
            evidenceNote = `Independent rates (${gf.toFixed(2)} GF / ${(ga ?? 0).toFixed(2)} GA) contradict low-scoring claim.`;
          }
        }
      }
    }

    const category: VerifiedSourceClaim['category'] =
      claim.kind === 'FORM_STREAK'
        ? 'FORM'
        : claim.kind === 'SCORING_RATE'
          ? 'SCORING'
          : claim.kind === 'STANDINGS_RANK'
            ? 'TABLE_RANK'
            : claim.kind === 'INJURY_NEWS'
              ? 'INJURY_LINEUP'
              : 'OTHER';

    verifiedClaims.push({
      claimText: claim.claimText,
      category,
      status,
      evidenceNote,
    });
  }

  const verifiedCount = verifiedClaims.filter((c) => c.status === 'VERIFIED').length;
  const contradictedCount = verifiedClaims.filter((c) => c.status === 'CONTRADICTED').length;
  const unverifiableCount = verifiedClaims.filter((c) => c.status === 'UNVERIFIABLE').length;
  const hasContradiction = contradictedCount > 0;
  const summaryText =
    verifiedClaims.length === 0
      ? 'No explicit factual source claims extracted.'
      : `${verifiedCount} verified, ${contradictedCount} contradicted, ${unverifiableCount} unverifiable.`;

  return {
    claims: verifiedClaims,
    summary: {
      verifiedCount,
      contradictedCount,
      unverifiableCount,
      hasContradiction,
      summary: summaryText,
      claims: verifiedClaims,
    },
    hasContradiction,
    sanitizedNotes,
  };
}
