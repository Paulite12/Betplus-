import fs from 'node:fs';
import path from 'node:path';
import type {
  AnalyzedPrediction,
  ExperimentalNonFootballAssessment,
  NonFootballBacktestMetrics,
  NonFootballMatchRatingDetail,
  NonFootballResearchOverview,
  NonFootballSourceAuditEntry,
} from '../../src/types/prediction';

export interface WalkForwardMatchInput {
  date: string;
  homeId: string;
  awayId: string;
  homeScore: number;
  awayScore: number;
  surface?: string;
}

export interface WalkForwardEloOptions {
  homeAdvantage?: number;
  kBase?: number;
  marginAdjusted?: boolean;
  surfaceWeight?: number;
  burnInGames?: number;
  balancePerspective?: boolean;
  useExpandingBaseline?: boolean;
  deViggedHomeProb?: Array<number | null | undefined>;
}

export interface WalkForwardEloResult {
  sampleSize: number;
  hitRate: number;
  brierScore: number;
  logLoss: number;
  ece: number;
  baselineBrier: number;
  skillVsBaseline: number;
  deViggedBaselineAvailable: boolean;
  deViggedBaselineBrier: number | null;
  skillVsDeVigged: number | null;
}

/**
 * Pure zero-odds Elo rating update. Uses only match outcomes, optional score
 * margin, and optional surface rating blend. Never reads bookmaker odds.
 */
export function runWalkForwardEloBacktest(
  matchesInput: WalkForwardMatchInput[],
  opts: WalkForwardEloOptions = {}
): WalkForwardEloResult {
  const matches = matchesInput
    .map((m, origIdx) => ({ ...m, origIdx }))
    .filter(
      (m) =>
        m.homeId &&
        m.awayId &&
        Number.isFinite(m.homeScore) &&
        Number.isFinite(m.awayScore) &&
        m.homeScore !== m.awayScore
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  const homeAdv = opts.homeAdvantage ?? 0;
  const kBase = opts.kBase ?? 24;
  const marginAdjusted = opts.marginAdjusted ?? false;
  const surfaceWeight = Math.min(0.6, Math.max(0, opts.surfaceWeight ?? 0));
  const burnInGames = Math.max(0, opts.burnInGames ?? 4);
  const balancePerspective = opts.balancePerspective ?? false;
  const useExpandingBaseline = opts.useExpandingBaseline ?? !balancePerspective;

  const elo = new Map<string, number>();
  const surfElo = new Map<string, number>();
  const played = new Map<string, number>();

  const pairs: Array<{ prob: number; outcome: 0 | 1; baseProb: number; deVigProb: number | null }> = [];
  let homeWins = 0;
  let seen = 0;

  for (const m of matches) {
    const rH = elo.get(m.homeId) ?? 1500;
    const rA = elo.get(m.awayId) ?? 1500;
    const gH = played.get(m.homeId) ?? 0;
    const gA = played.get(m.awayId) ?? 0;

    let effH = rH;
    let effA = rA;
    const surf = m.surface?.trim() || '';
    const sKeyH = `${m.homeId}|${surf}`;
    const sKeyA = `${m.awayId}|${surf}`;
    if (surfaceWeight > 0 && surf) {
      effH = (1 - surfaceWeight) * rH + surfaceWeight * (surfElo.get(sKeyH) ?? rH);
      effA = (1 - surfaceWeight) * rA + surfaceWeight * (surfElo.get(sKeyA) ?? rA);
    }

    const pHome = 1 / (1 + Math.pow(10, -(effH + homeAdv - effA) / 400));
    const yHome: 0 | 1 = m.homeScore > m.awayScore ? 1 : 0;

    if (gH >= burnInGames && gA >= burnInGames && (!useExpandingBaseline || seen >= 10)) {
      const flip = balancePerspective && m.homeId.localeCompare(m.awayId) > 0;
      const baseProb = useExpandingBaseline && seen > 0 ? homeWins / seen : 0.5;
      const rawDv = opts.deViggedHomeProb?.[m.origIdx];
      const dvProb =
        typeof rawDv === 'number' && Number.isFinite(rawDv) && rawDv > 0 && rawDv < 1
          ? flip
            ? 1 - rawDv
            : rawDv
          : null;
      pairs.push({
        prob: flip ? 1 - pHome : pHome,
        outcome: flip ? (yHome === 1 ? 0 : 1) : yHome,
        baseProb: flip ? 1 - baseProb : baseProb,
        deVigProb: dvProb,
      });
    }

    homeWins += yHome;
    seen += 1;

    const margin = Math.abs(m.homeScore - m.awayScore);
    const mov = marginAdjusted ? Math.min(2.2, Math.log(margin + 1) * 0.85) : 1;
    const kH = marginAdjusted ? kBase * mov : Math.max(16, kBase - Math.min(24, gH * 0.8));
    const kA = marginAdjusted ? kBase * mov : Math.max(16, kBase - Math.min(24, gA * 0.8));

    elo.set(m.homeId, rH + kH * (yHome - pHome));
    elo.set(m.awayId, rA + kA * ((1 - yHome) - (1 - pHome)));
    if (surfaceWeight > 0 && surf) {
      surfElo.set(sKeyH, (surfElo.get(sKeyH) ?? rH) + kH * (yHome - pHome));
      surfElo.set(sKeyA, (surfElo.get(sKeyA) ?? rA) + kA * ((1 - yHome) - (1 - pHome)));
    }
    played.set(m.homeId, gH + 1);
    played.set(m.awayId, gA + 1);
  }

  const n = pairs.length;
  if (n === 0) {
    return {
      sampleSize: 0,
      hitRate: 0,
      brierScore: 1,
      logLoss: 5,
      ece: 1,
      baselineBrier: 1,
      skillVsBaseline: 0,
      deViggedBaselineAvailable: false,
      deViggedBaselineBrier: null,
      skillVsDeVigged: null,
    };
  }

  let brier = 0;
  let ll = 0;
  let baseBrier = 0;
  let hits = 0;
  let dvSum = 0;
  let dvCount = 0;
  const bins = Array.from({ length: 10 }, () => ({ p: 0, y: 0, c: 0 }));

  for (const row of pairs) {
    const p = Math.min(0.9999, Math.max(0.0001, row.prob));
    const bp = Math.min(0.9999, Math.max(0.0001, row.baseProb));
    brier += (p - row.outcome) ** 2;
    baseBrier += (bp - row.outcome) ** 2;
    ll += -(row.outcome * Math.log(p) + (1 - row.outcome) * Math.log(1 - p));
    if ((p >= 0.5 ? 1 : 0) === row.outcome) hits += 1;
    const idx = Math.min(9, Math.max(0, Math.floor(p * 10)));
    bins[idx].p += p;
    bins[idx].y += row.outcome;
    bins[idx].c += 1;
    if (row.deVigProb !== null) {
      dvSum += (row.deVigProb - row.outcome) ** 2;
      dvCount += 1;
    }
  }

  let ece = 0;
  for (const b of bins) {
    if (b.c > 0) ece += (b.c / n) * Math.abs(b.y / b.c - b.p / b.c);
  }

  const avgBrier = brier / n;
  const avgBase = baseBrier / n;
  const avgDv = dvCount > 0 ? dvSum / dvCount : null;
  return {
    sampleSize: n,
    hitRate: Number((hits / n).toFixed(4)),
    brierScore: Number(avgBrier.toFixed(5)),
    logLoss: Number((ll / n).toFixed(5)),
    ece: Number(ece.toFixed(5)),
    baselineBrier: Number(avgBase.toFixed(5)),
    skillVsBaseline: avgBase > 0 ? Number(((avgBase - avgBrier) / avgBase).toFixed(5)) : 0,
    deViggedBaselineAvailable: dvCount > 0,
    deViggedBaselineBrier: avgDv !== null ? Number(avgDv.toFixed(5)) : null,
    skillVsDeVigged:
      avgDv !== null && avgDv > 0 ? Number(((avgDv - avgBrier) / avgDv).toFixed(5)) : null,
  };
}

interface PersistedNonFootballEvidence {
  generatedAt: string;
  methodology: string;
  rows: Array<
    NonFootballBacktestMetrics & {
      sport: string;
      league: string;
      modelName: string;
      usesOdds: boolean;
      sourceName: string;
      sourceUrls: string[];
      terms: string;
      sourceStatus: string;
      totalHistoricalMatches: number;
      recencyNote: string;
    }
  >;
}

let cachedEvidenceBundle: PersistedNonFootballEvidence | null | undefined = undefined;

export function loadNonFootballBacktestEvidence(): PersistedNonFootballEvidence | null {
  if (cachedEvidenceBundle !== undefined) return cachedEvidenceBundle;
  try {
    const filePath = path.resolve(process.cwd(), 'server/data/nonFootballBacktestEvidence.json');
    const raw = fs.readFileSync(filePath, 'utf-8');
    cachedEvidenceBundle = JSON.parse(raw) as PersistedNonFootballEvidence;
  } catch {
    cachedEvidenceBundle = null;
  }
  return cachedEvidenceBundle;
}

export const NON_FOOTBALL_SOURCE_AUDIT: NonFootballSourceAuditEntry[] = [
  {
    sport: 'Tennis',
    league: 'ATP',
    verifiedFreeSource: true,
    provider: 'Kadantte/tennis_atp (Sackmann fork) + ESPN ATP Rankings',
    termsStatus: 'NON_COMMERCIAL_OPEN_DATA',
    coverage: '7,192 historical matches (2024–2026) + live top-150 rankings (HTTP 200).',
    recency: '2024-01-01 to 2026-05-25',
    terms: 'CC BY-NC-SA 4.0 (attribution, non-commercial research only, share-alike).',
    deViggedOddsAvailable: false,
    missingForValidation: 'Free historical closing-odds archive (tennis-data.co.uk 2025.xlsx returned HTTP 404) and live serve-hold/retirement feed.',
    matchKeywords: ['atp', 'grand slam', 'davis cup', 'united cup', 'australian open', 'french open', 'roland garros', 'wimbledon', 'us open'],
    evidenceLeagueKey: 'ATP',
  },
  {
    sport: 'Tennis',
    league: 'WTA',
    verifiedFreeSource: true,
    provider: 'Aneeshers/tennis-sackmann-archive + ESPN WTA Rankings',
    termsStatus: 'NON_COMMERCIAL_OPEN_DATA',
    coverage: '2,587 historical matches (2024) + live top-150 rankings (HTTP 200).',
    recency: '2024-01-01 to 2024-11-25 (2025/2026 CSV mirror not yet available).',
    terms: 'CC BY-NC-SA 4.0 (attribution, non-commercial research only, share-alike).',
    deViggedOddsAvailable: false,
    missingForValidation: '2025–2026 WTA CSV archive and free historical closing-odds archive.',
    matchKeywords: ['wta', 'bjk cup', 'billie jean king'],
    evidenceLeagueKey: 'WTA',
  },
  {
    sport: 'Tennis',
    league: 'ATP Challenger',
    verifiedFreeSource: true,
    provider: 'Kadantte/tennis_atp (atp_matches_qual_chall)',
    termsStatus: 'NON_COMMERCIAL_OPEN_DATA',
    coverage: '27,388 historical qualifying & Challenger matches (2024–2026).',
    recency: '2024-01-01 to 2026-06-01',
    terms: 'CC BY-NC-SA 4.0 (attribution, non-commercial research only, share-alike).',
    deViggedOddsAvailable: false,
    missingForValidation: 'Free historical closing-odds archive, live retirement settlement feed, and SportyBet Challenger identity sync.',
    matchKeywords: ['challenger'],
    evidenceLeagueKey: 'ATP Challenger',
  },
  {
    sport: 'Tennis',
    league: 'ITF Men',
    verifiedFreeSource: true,
    provider: 'Kadantte/tennis_atp (atp_matches_futures)',
    termsStatus: 'NON_COMMERCIAL_OPEN_DATA',
    coverage: '24,272 historical ITF Men Futures matches (2025–2026).',
    recency: '2024-12-30 to 2026-06-01',
    terms: 'CC BY-NC-SA 4.0 (attribution, non-commercial research only, share-alike).',
    deViggedOddsAvailable: false,
    missingForValidation: 'Free closing-odds archive, real-time ITF settlement feed, and surface-level serve/return stats.',
    matchKeywords: ['itf men', 'futures', 'm15 ', 'm25 '],
    evidenceLeagueKey: 'ITF Futures',
  },
  {
    sport: 'Tennis',
    league: 'ITF Women',
    verifiedFreeSource: false,
    provider: 'None free verified',
    termsStatus: 'NO_VERIFIED_FREE_SOURCE',
    coverage: '0 verified free matches (Sackmann WTA mirror covers main WTA tour only).',
    recency: 'Unavailable',
    terms: 'No free open-data feed located for ITF Women W15–W100.',
    deViggedOddsAvailable: false,
    missingForValidation: 'Verified free historical results API/CSV for ITF Women, closing odds archive, and automated settlement feed.',
    matchKeywords: ['itf women', 'w15 ', 'w25 ', 'w35 ', 'w50 ', 'w75 ', 'w100 '],
    evidenceLeagueKey: null,
  },
  {
    sport: 'Basketball',
    league: 'EuroLeague',
    verifiedFreeSource: true,
    provider: 'api-live.euroleague.net (v2)',
    termsStatus: 'OPT_IN_UNOFFICIAL_FEED',
    coverage: '912 completed games across E2024 (330), E2025 (402), and E2026 (180/380 played).',
    recency: '2024-10-03 to 2026-12-18 (disabled unless EUROLEAGUE_LIVE_FEED_ENABLED=true).',
    terms: 'Undocumented internal feed; commercial rights held by Euroleague Ventures SA. Research-only opt-in.',
    deViggedOddsAvailable: false,
    missingForValidation: 'Licensed commercial data feed, free historical closing-odds archive, and confirmed Desk settlement.',
    matchKeywords: ['euroleague', 'euro league'],
    evidenceLeagueKey: 'EuroLeague',
  },
  {
    sport: 'Basketball',
    league: 'ACB (Liga Endesa)',
    verifiedFreeSource: false,
    provider: 'None free verified',
    termsStatus: 'NO_VERIFIED_FREE_SOURCE',
    coverage: '0 verified free games (ESPN esp.1 HTTP 400, TheSportsDB free key 123 returned 0 events).',
    recency: 'Unavailable',
    terms: 'No free public JSON/CSV API verified (api2.acb.com HTTP 404).',
    deViggedOddsAvailable: false,
    missingForValidation: 'Verified free historical results source for Spain ACB, closing odds archive, and automated settlement provider.',
    matchKeywords: ['acb', 'liga endesa'],
    evidenceLeagueKey: null,
  },
  {
    sport: 'Basketball',
    league: 'BBL (easyCredit)',
    verifiedFreeSource: false,
    provider: 'None free verified',
    termsStatus: 'NO_VERIFIED_FREE_SOURCE',
    coverage: '0 recent free games (OpenLigaDB bbl/2025 returned 0 matches; TheSportsDB returned 0 events).',
    recency: 'Unavailable',
    terms: 'Official API requires reverse-engineered headers (not permitted/stable).',
    deViggedOddsAvailable: false,
    missingForValidation: 'Verified free historical results source for Germany BBL, closing odds archive, and automated settlement provider.',
    matchKeywords: ['easycredit', 'basketball bundesliga', 'bbl'],
    evidenceLeagueKey: null,
  },
  {
    sport: 'Basketball',
    league: 'CBA (China)',
    verifiedFreeSource: false,
    provider: 'None free verified',
    termsStatus: 'NO_VERIFIED_FREE_SOURCE',
    coverage: '0 verified free games (TheSportsDB free key 123 returned 0 events; ESPN chn.1 HTTP 400).',
    recency: 'Unavailable',
    terms: 'Commercial APIs (API-Sports/BallDontLie) require paid plans for ongoing history.',
    deViggedOddsAvailable: false,
    missingForValidation: 'Verified free historical results source for China CBA, closing odds archive, and automated settlement provider.',
    matchKeywords: ['cba', 'china: cba'],
    evidenceLeagueKey: null,
  },
  {
    sport: 'Ice Hockey',
    league: 'KHL',
    verifiedFreeSource: false,
    provider: 'None free verified',
    termsStatus: 'NO_VERIFIED_FREE_SOURCE',
    coverage: '0 verified free games (en.khl.ru HTTP 403, ESPN khl HTTP 400, OpenLigaDB none).',
    recency: 'Unavailable',
    terms: 'No free public JSON/CSV API verified.',
    deViggedOddsAvailable: false,
    missingForValidation: 'Verified free historical results source for KHL, closing odds archive, and automated settlement provider.',
    matchKeywords: ['khl', 'kontinental'],
    evidenceLeagueKey: null,
  },
  {
    sport: 'Ice Hockey',
    league: 'DEL2 (Germany)',
    verifiedFreeSource: true,
    provider: 'OpenLigaDB (ODbL 1.0)',
    termsStatus: 'ALLOWED_WITH_ATTRIBUTION',
    coverage: '62 finished 2026/27 games (47 non-draw for Elo walk-forward; only 14 OOS pairs).',
    recency: '2025-09-21 to 2026-10-16 (community updates lag ~2 months).',
    terms: 'ODbL 1.0 — free personal & commercial use with attribution to openligadb.de.',
    deViggedOddsAvailable: false,
    missingForValidation: 'Up-to-date game reporting (currently stale since 2026-10-16), larger OOS sample (14 pairs too small), and closing odds archive.',
    matchKeywords: ['del2', 'del 2'],
    evidenceLeagueKey: 'DEL2 (Germany)',
  },
  {
    sport: 'Ice Hockey',
    league: 'DEL (Germany, ref)',
    verifiedFreeSource: true,
    provider: 'OpenLigaDB (ODbL 1.0)',
    termsStatus: 'ALLOWED_WITH_ATTRIBUTION',
    coverage: '499 non-draw finished games across 2025–2026 (200 finished in 2026/27).',
    recency: '2025-09-09 to 2026-12-20',
    terms: 'ODbL 1.0 — free personal & commercial use with attribution to openligadb.de.',
    deViggedOddsAvailable: false,
    missingForValidation: 'Free historical closing-odds archive and OT vs regulation 1X2 settlement verification.',
    matchKeywords: ['germany: del', 'del '],
    evidenceLeagueKey: 'DEL (Germany, ref)',
  },
  {
    sport: 'Ice Hockey',
    league: 'Swiss League',
    verifiedFreeSource: false,
    provider: 'None free verified',
    termsStatus: 'NO_VERIFIED_FREE_SOURCE',
    coverage: '0 verified free games (SIHF data API HTTP 403; OpenLigaDB nla/2025 returned 0 matches).',
    recency: 'Unavailable',
    terms: 'No free public JSON/CSV API verified.',
    deViggedOddsAvailable: false,
    missingForValidation: 'Verified free historical results source for Swiss League/NL, closing odds archive, and automated settlement provider.',
    matchKeywords: ['swiss league', 'switzerland: nlb', 'switzerland: sl'],
    evidenceLeagueKey: null,
  },
];

export function matchNonFootballSourceAudit(
  sport: string,
  competition: string
): NonFootballSourceAuditEntry | null {
  const s = (sport || '').trim().toLowerCase();
  const c = (competition || '').trim().toLowerCase();
  if (!s || s === 'football' || s === 'unknown') return null;

  for (const entry of NON_FOOTBALL_SOURCE_AUDIT) {
    if (entry.sport.toLowerCase() !== s) continue;
    if (entry.matchKeywords.some((kw) => c.includes(kw))) {
      return entry;
    }
  }
  return null;
}

function getBacktestRowByKey(evidenceKey: string | null): NonFootballBacktestMetrics | null {
  if (!evidenceKey) return null;
  const bundle = loadNonFootballBacktestEvidence();
  if (!bundle) return null;
  const found = bundle.rows.find((r) => r.league === evidenceKey);
  if (!found) return null;
  return {
    modelName: found.modelName,
    sampleSize: found.sampleSize,
    totalHistoricalMatches: found.totalHistoricalMatches,
    hitRate: found.hitRate,
    brierScore: found.brierScore,
    logLoss: found.logLoss,
    ece: found.ece,
    baselineBrier: found.baselineBrier,
    skillVsBaseline: found.skillVsBaseline,
    deViggedBaselineAvailable: found.deViggedBaselineAvailable,
    deViggedBaselineBrier: found.deViggedBaselineBrier,
    skillVsDeVigged: found.skillVsDeVigged,
    deViggedBaselineNote: found.deViggedBaselineNote,
    minDate: found.minDate,
    maxDate: found.maxDate,
  };
}

/**
 * Produces the transparent Stage 4.2 experimental research overlay for any
 * non-football prediction. Never alters Desk eligibility, decision, or tier.
 */
export function buildExperimentalNonFootballAssessment(
  prediction: Pick<
    AnalyzedPrediction,
    'sport' | 'competition' | 'market' | 'decision' | 'tier' | 'modelEvaluation'
  >,
  matchRating: NonFootballMatchRatingDetail | null = null
): ExperimentalNonFootballAssessment | null {
  const sport = (prediction.sport || '').trim();
  if (!sport || sport.toLowerCase() === 'football' || sport.toLowerCase() === 'unknown') {
    return null;
  }

  const audit = matchNonFootballSourceAudit(sport, prediction.competition);
  const backtest = audit ? getBacktestRowByKey(audit.evidenceLeagueKey) : null;
  const hasModelProb =
    prediction.modelEvaluation?.modelProbability !== null &&
    prediction.modelEvaluation?.modelProbability !== undefined &&
    Number.isFinite(prediction.modelEvaluation.modelProbability);
  const isNbaOrNhlValidated =
    prediction.decision === 'PUBLISHED' &&
    (prediction.tier === 'TIER_A' || prediction.tier === 'TIER_B');

  // Freshness gate override: if persisted ratings matched both entities but oldest rating exceeds limit, withhold probability.
  if (matchRating && matchRating.matchStatus === 'STALE') {
    const compLabel = audit?.league || prediction.competition || sport;
    const staleDetail = `Rating as-of: ${matchRating.homeEntityName ?? 'Home'} ${matchRating.homeAsOfDate ?? 'unknown'} (${matchRating.homeMatchesPlayed ?? 0} matches) / ${matchRating.awayEntityName ?? 'Away'} ${matchRating.awayAsOfDate ?? 'unknown'} (${matchRating.awayMatchesPlayed ?? 0} matches) — oldest rating is ${matchRating.ageDays ?? '?'} days old (> ${matchRating.maxAgeDays}-day freshness limit).`;
    return {
      badge: 'No independent data (stale)',
      hasIndependentData: false,
      leagueLabel: compLabel,
      modelName: backtest?.modelName ?? 'Zero-odds Elo',
      usesOdds: false,
      sourceName: matchRating.sourceName ?? audit?.provider ?? null,
      termsStatus: audit?.termsStatus ?? 'NON_COMMERCIAL_OPEN_DATA',
      terms: matchRating.sourceLicense ?? audit?.terms ?? null,
      recencyNote: staleDetail,
      evidenceFor: backtest
        ? [
            `Historical dataset verified (${backtest.totalHistoricalMatches.toLocaleString()} matches), but live ratings exceeded the ${matchRating.maxAgeDays}-day freshness gate.`,
          ]
        : [],
      evidenceAgainst: [
        staleDetail,
        ...(backtest ? [backtest.deViggedBaselineNote] : []),
      ],
      missingDataReason: staleDetail,
      ineligibleReason: `Desk eligibility unchanged: ratings are stale (>${matchRating.maxAgeDays} days) so no live independent probability is issued.`,
      backtest,
      matchRating,
    };
  }

  // Strict matching guard: unmatched or ambiguous entity gets NO independent probability analysis.
  if (
    matchRating &&
    (matchRating.matchStatus === 'UNMATCHED_ENTITY' ||
      matchRating.matchStatus === 'AMBIGUOUS_ENTITY')
  ) {
    const compLabel = audit?.league || prediction.competition || sport;
    return {
      badge: 'No independent data: source-only',
      hasIndependentData: false,
      leagueLabel: compLabel,
      modelName: null,
      usesOdds: false,
      sourceName: matchRating.sourceName ?? audit?.provider ?? null,
      termsStatus: audit?.termsStatus ?? 'NO_VERIFIED_FREE_SOURCE',
      terms: matchRating.sourceLicense ?? audit?.terms ?? null,
      recencyNote: audit?.recency ?? 'Unmatched under strict identity check',
      evidenceFor: [],
      evidenceAgainst: [
        matchRating.note,
        ...(backtest ? [backtest.deViggedBaselineNote] : []),
      ],
      missingDataReason: matchRating.note,
      ineligibleReason:
        'Desk eligibility unchanged: strict player/team matching did not uniquely match both sides, so no independent probability was computed.',
      backtest,
      matchRating,
    };
  }

  // If an audited league has verified historical results + zero-odds backtest (or fresh matched Elo), show Experimental badge.
  if ((audit && audit.verifiedFreeSource && backtest) || (matchRating && matchRating.matchStatus === 'MATCHED')) {
    const evidenceFor: string[] = [];
    if (matchRating && matchRating.matchStatus === 'MATCHED' && matchRating.independentProbability !== null) {
      const adjLabel = matchRating.surfaceUsed
        ? `65% overall / 35% ${matchRating.surfaceUsed}`
        : matchRating.homeAdvantageApplied
          ? `+${matchRating.homeAdvantageApplied} home Elo`
          : 'overall Elo';
      evidenceFor.push(
        `Zero-odds per-match Elo (${adjLabel}): ${(matchRating.independentProbability * 100).toFixed(1)}% (${matchRating.selectedDirection === 'MATCH_WINNER_REFERENCE' ? 'match-winner ref for home side' : `selected ${matchRating.selectedDirection.toLowerCase()}`}) — ${matchRating.homeEntityName} ${matchRating.homeElo} (${matchRating.homeMatchesPlayed} matches, as-of ${matchRating.homeAsOfDate}) vs ${matchRating.awayEntityName} ${matchRating.awayElo} (${matchRating.awayMatchesPlayed} matches, as-of ${matchRating.awayAsOfDate}).`
      );
    }
    if (backtest && audit) {
      evidenceFor.push(
        `Verified historical results: ${audit.provider} (${backtest.totalHistoricalMatches.toLocaleString()} matches, ${backtest.minDate} to ${backtest.maxDate}).`,
        `Zero-odds walk-forward Elo backtest (${backtest.sampleSize.toLocaleString()} OOS): ${(backtest.hitRate * 100).toFixed(1)}% hit rate, Brier ${backtest.brierScore.toFixed(4)} vs ${backtest.baselineBrier.toFixed(4)} baseline (${backtest.skillVsBaseline >= 0 ? '+' : ''}${(backtest.skillVsBaseline * 100).toFixed(1)}% skill, ECE ${backtest.ece.toFixed(4)}).`
      );
    }
    if (hasModelProb && !(matchRating && matchRating.matchStatus === 'MATCHED')) {
      evidenceFor.push(
        `Independent fixture estimate available: ${((prediction.modelEvaluation!.modelProbability ?? 0) * 100).toFixed(1)}% (zero odds used in rating model).`
      );
    }

    const evidenceAgainst: string[] = [];
    if (backtest) evidenceAgainst.push(backtest.deViggedBaselineNote);
    if (audit) evidenceAgainst.push(`Source terms: ${audit.terms}`);
    if (audit?.league === 'DEL2 (Germany)' || (backtest && backtest.sampleSize < 100)) {
      evidenceAgainst.push(
        `Insufficient recency/sample size (${backtest?.sampleSize ?? 0} OOS pairs; ${audit?.recency ?? ''}).`
      );
    }
    if (!hasModelProb && !(matchRating && matchRating.matchStatus === 'MATCHED')) {
      evidenceAgainst.push(
        matchRating?.note || 'No live fixture-level player/team rating lookup matched for this specific matchup yet.'
      );
    }
    if (audit?.termsStatus === 'OPT_IN_UNOFFICIAL_FEED') {
      evidenceAgainst.push(
        'Feed is undocumented/opt-in only (disabled by default unless explicitly enabled).'
      );
    }

    const leagueLabel = audit?.league || prediction.competition || sport;
    return {
      badge: 'Experimental (not validated)',
      hasIndependentData: true,
      leagueLabel,
      modelName: backtest?.modelName ?? 'Zero-odds Elo',
      usesOdds: false,
      sourceName: matchRating?.sourceName ?? audit?.provider ?? null,
      termsStatus: audit?.termsStatus ?? 'NON_COMMERCIAL_OPEN_DATA',
      terms: matchRating?.sourceLicense ?? audit?.terms ?? null,
      recencyNote: matchRating?.oldestAsOfDate
        ? `Ratings as-of ${matchRating.oldestAsOfDate} (${matchRating.ageDays ?? 0}d old, limit ${matchRating.maxAgeDays}d)`
        : audit?.recency ?? null,
      evidenceFor,
      evidenceAgainst,
      missingDataReason: null,
      ineligibleReason: isNbaOrNhlValidated
        ? 'Already eligible through validated model scope.'
        : `Desk eligibility unchanged: ${leagueLabel} is research-only (${audit?.missingForValidation ?? 'lacks closing-odds benchmark and confirmed settlement'}).`,
      backtest,
      matchRating,
    };
  }

  // No verified free historical results source for this league (or sport without free feed).
  const compLabel = audit?.league || prediction.competition || sport;
  const missingReason = audit
    ? `${audit.coverage} Missing: ${audit.missingForValidation}`
    : `No verified free historical results source mapped for ${sport} (${compLabel}). Missing: free results API/CSV, zero-odds rating history, closing-odds archive, and confirmed settlement feed.`;

  const evidenceFor: string[] = [];
  if (hasModelProb) {
    evidenceFor.push(
      `Fixture-level model estimate recorded: ${((prediction.modelEvaluation!.modelProbability ?? 0) * 100).toFixed(1)}%.`
    );
  }

  const evidenceAgainst: string[] = [
    missingReason,
    audit?.terms || 'No verified open-data terms available for this league.',
  ];

  return {
    badge: hasModelProb ? 'Experimental (not validated)' : 'No independent data: source-only',
    hasIndependentData: hasModelProb,
    leagueLabel: compLabel,
    modelName: hasModelProb ? prediction.modelEvaluation?.modelVersion ?? 'Experimental rating' : null,
    usesOdds: false,
    sourceName: audit?.provider ?? null,
    termsStatus: audit?.termsStatus ?? 'NO_VERIFIED_FREE_SOURCE',
    terms: audit?.terms ?? null,
    recencyNote: audit?.recency ?? 'Unavailable',
    evidenceFor,
    evidenceAgainst,
    missingDataReason: hasModelProb ? null : missingReason,
    ineligibleReason:
      'Desk eligibility unchanged: lacks verified independent historical data, de-vigged odds benchmark, and confirmed settlement.',
    backtest: null,
    matchRating,
  };
}

export function getNonFootballResearchOverview(): NonFootballResearchOverview {
  const bundle = loadNonFootballBacktestEvidence();
  return {
    generatedAt: bundle?.generatedAt ?? null,
    methodology:
      bundle?.methodology ??
      'Strictly chronological walk-forward out-of-sample evaluation of zero-odds Elo rating models.',
    sources: NON_FOOTBALL_SOURCE_AUDIT.map((entry) => ({
      ...entry,
      backtest: getBacktestRowByKey(entry.evidenceLeagueKey),
    })),
  };
}
