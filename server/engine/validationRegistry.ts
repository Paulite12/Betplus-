import fs from 'node:fs';
import path from 'node:path';
import type { ModelValidationStatus, SettlementSupportStatus } from '../../src/types/prediction';
import { ACTIVE_MODEL_VERSION } from '../modelVersion';
import type { BacktestEvidenceBundle, BacktestMetricRow } from './backtestHarness';
import { canonicalizeMarketFamily, resolveMarketRegistryEntry } from './marketRegistry';

export interface ValidationLookupResult {
  sport: string;
  competitionGroup: string;
  marketFamily: string;
  selectionSide: string;
  lineBucket: string;
  modelVersion: string;
  status: ModelValidationStatus;
  deskPublishAllowed: boolean;
  settlementConfirmed: boolean;
  evidence: BacktestMetricRow | null;
  missingEvidenceSummary: string;
}

const EVIDENCE_PATH = path.resolve(process.cwd(), 'server/data/backtestEvidence.json');

let cachedBundle: BacktestEvidenceBundle | null = null;
const runtimeEvidenceOverrides = new Map<string, BacktestMetricRow>();

function evidenceKey(
  sport: string,
  competitionGroup: string,
  marketFamily: string,
  modelVersion: string,
  selectionSide = 'ALL',
  lineBucket = 'ALL'
): string {
  return `${sport.toLowerCase()}::${competitionGroup.toLowerCase()}::${marketFamily.toLowerCase()}::${selectionSide.toLowerCase()}::${lineBucket.toLowerCase()}::${modelVersion.toLowerCase()}`;
}

export function loadBacktestEvidenceBundle(forceReload: boolean = false): BacktestEvidenceBundle {
  if (cachedBundle && !forceReload) return cachedBundle;
  try {
    if (fs.existsSync(EVIDENCE_PATH)) {
      const raw = fs.readFileSync(EVIDENCE_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as BacktestEvidenceBundle;
      if (parsed && Array.isArray(parsed.rows)) {
        cachedBundle = parsed;
        return cachedBundle;
      }
    }
  } catch {
    // Fall through to empty bundle (fail-closed -> no validated models if artifact corrupted/missing)
  }
  cachedBundle = {
    generatedAt: '',
    modelVersion: ACTIVE_MODEL_VERSION,
    methodology: 'Missing empirical backtest bundle',
    datasetsUsed: [],
    rows: [],
  };
  return cachedBundle;
}

export function setRuntimeValidationEvidence(rows: BacktestMetricRow[]): void {
  runtimeEvidenceOverrides.clear();
  for (const r of rows) {
    runtimeEvidenceOverrides.set(
      evidenceKey(
        r.sport,
        r.competitionGroup,
        r.marketFamily,
        r.modelVersion,
        r.selectionSide ?? 'ALL',
        r.lineBucket ?? 'ALL'
      ),
      r
    );
  }
}

export function getAllValidationEvidenceRows(): BacktestMetricRow[] {
  const base = loadBacktestEvidenceBundle().rows;
  const merged = new Map<string, BacktestMetricRow>();
  for (const r of base) {
    merged.set(
      evidenceKey(
        r.sport,
        r.competitionGroup,
        r.marketFamily,
        r.modelVersion,
        r.selectionSide ?? 'ALL',
        r.lineBucket ?? 'ALL'
      ),
      r
    );
  }
  for (const [k, r] of runtimeEvidenceOverrides.entries()) {
    merged.set(k, r);
  }
  return Array.from(merged.values());
}

export function resolveCompetitionGroupScope(
  sport: string,
  competition: string = '',
  standingsCompetitionName?: string
): { group: string; inModelScope: boolean; fallbackStatus: ModelValidationStatus; note: string } {
  const sportLow = sport.trim().toLowerCase();
  const compCombined = `${competition} ${standingsCompetitionName ?? ''}`.trim();

  if (sportLow === 'football') {
    return {
      group: 'Premier League & Top European Leagues',
      inModelScope: true,
      fallbackStatus: 'TESTED',
      note: 'Football Dixon-Coles validated against European domestic league dataset.',
    };
  }
  if (sportLow === 'basketball') {
    if (/\b(g\s*-?\s*league|summer\s+league|euroleague|eurocup|acb|nkl|bbl|fiba)\b/i.test(compCombined)) {
      return {
        group: competition || 'Excluded Basketball League',
        inModelScope: false,
        fallbackStatus: 'SOURCE_ONLY',
        note: `Competition "${competition || compCombined}" is outside validated NBA scope.`,
      };
    }
    if (/\bnba\b/i.test(compCombined) && !/\bwnba\b/i.test(compCombined)) {
      return {
        group: 'USA: NBA',
        inModelScope: true,
        fallbackStatus: 'TESTED',
        note: 'USA: NBA regular & playoff scope.',
      };
    }
    if (/\b(wnba|ncaa\s+(?:men'?s?\s+)?basketball|mens-college-basketball)\b/i.test(compCombined)) {
      return {
        group: compCombined || 'USA: WNBA / NCAAM',
        inModelScope: false,
        fallbackStatus: 'TESTED',
        note: `${compCombined} runs in TESTED status without settled out-of-sample validation.`,
      };
    }
    return {
      group: competition || 'Other Basketball',
      inModelScope: false,
      fallbackStatus: 'SOURCE_ONLY',
      note: `Unvalidated basketball competition "${competition || 'Unknown'}".`,
    };
  }
  if (sportLow === 'ice hockey') {
    if (/\bnhl\b/i.test(compCombined)) {
      return {
        group: 'USA: NHL',
        inModelScope: true,
        fallbackStatus: 'TESTED',
        note: 'USA: NHL scope.',
      };
    }
    return {
      group: competition || 'Non-NHL Hockey',
      inModelScope: false,
      fallbackStatus: 'TESTED',
      note: 'Only NHL has empirical out-of-sample evidence; European/minor hockey stays TESTED.',
    };
  }
  if (sportLow === 'esports') {
    if (/\b(cs2|cs:?go|counter[-\s]?strike|league\s+of\s+legends|\blol\b|valorant)\b/i.test(compCombined)) {
      return {
        group: competition || 'Esports (Unfed)',
        inModelScope: false,
        fallbackStatus: 'SOURCE_ONLY',
        note: 'CS2/LoL/Valorant lack free zero-auth statistical & backtest datasets.',
      };
    }
    return {
      group: competition || 'Esports',
      inModelScope: false,
      fallbackStatus: 'TESTED',
      note: 'Esports lacks sufficient settled out-of-sample backtest evidence.',
    };
  }
  if (sportLow === 'badminton' || sportLow === 'unknown' || !sportLow) {
    return {
      group: competition || sport,
      inModelScope: false,
      fallbackStatus: 'UNSUPPORTED',
      note: `${sport} has no verified quantitative model or empirical dataset.`,
    };
  }
  return {
    group: competition || sport,
    inModelScope: false,
    fallbackStatus: 'TESTED',
    note: `${sport} mathematical model has no verified out-of-sample backtest dataset in the active registry.`,
  };
}

export function evaluateValidationRecord(params: {
  sport: string;
  competition?: string;
  standingsCompetitionName?: string;
  market?: string;
  selection?: string;
  modelVersion?: string;
}): ValidationLookupResult {
  const version = params.modelVersion ?? ACTIVE_MODEL_VERSION;
  const scope = resolveCompetitionGroupScope(
    params.sport,
    params.competition ?? '',
    params.standingsCompetitionName
  );
  const marketRaw = params.market?.trim() || '';
  const canonicalFamily = marketRaw
    ? canonicalizeMarketFamily(params.sport, marketRaw, params.selection ?? '')
    : params.sport.toLowerCase() === 'football'
      ? 'Match Result (1X2)'
      : 'Match Winner (incl. OT)';
  const regEntry = marketRaw
    ? resolveMarketRegistryEntry(params.sport, marketRaw, params.selection ?? '')
    : null;

  const selLow = (params.selection ?? '').toLowerCase();
  const selectionSide = /\bdraw\b|\(x\)/i.test(selLow)
    ? 'DRAW'
    : /\bover\b/i.test(selLow)
      ? 'OVER'
      : /\bunder\b/i.test(selLow)
        ? 'UNDER'
        : selLow.includes('(1)') || /\bhome\b/i.test(selLow)
          ? 'HOME'
          : selLow.includes('(2)') || /\baway\b/i.test(selLow)
            ? 'AWAY'
            : 'ALL';
  const lineBucket = regEntry?.resolvedLineType ?? 'ALL';

  if (regEntry && !regEntry.settlementConfirmed) {
    return {
      sport: params.sport,
      competitionGroup: scope.group,
      marketFamily: canonicalFamily,
      selectionSide,
      lineBucket,
      modelVersion: version,
      status: scope.fallbackStatus === 'UNSUPPORTED' ? 'UNSUPPORTED' : 'TESTED',
      deskPublishAllowed: false,
      settlementConfirmed: false,
      evidence: null,
      missingEvidenceSummary: `Settlement ${regEntry.settlementStatus}: ${regEntry.settlementReason}`,
    };
  }

  if (!scope.inModelScope) {
    return {
      sport: params.sport,
      competitionGroup: scope.group,
      marketFamily: canonicalFamily,
      selectionSide,
      lineBucket,
      modelVersion: version,
      status: scope.fallbackStatus,
      deskPublishAllowed: false,
      settlementConfirmed: regEntry ? regEntry.settlementConfirmed : false,
      evidence: null,
      missingEvidenceSummary: scope.note,
    };
  }

  // Exact match lookup in empirical evidence registry for active model version (granular bucket -> aggregate ALL fallback)
  const allRows = getAllValidationEvidenceRows();
  const granularKey = evidenceKey(params.sport, scope.group, canonicalFamily, version, selectionSide, lineBucket);
  const aggregateKey = evidenceKey(params.sport, scope.group, canonicalFamily, version, 'ALL', 'ALL');
  const row =
    allRows.find(
      (r) =>
        evidenceKey(
          r.sport,
          r.competitionGroup,
          r.marketFamily,
          r.modelVersion,
          r.selectionSide ?? 'ALL',
          r.lineBucket ?? 'ALL'
        ) === granularKey
    ) ??
    allRows.find(
      (r) =>
        evidenceKey(
          r.sport,
          r.competitionGroup,
          r.marketFamily,
          r.modelVersion,
          r.selectionSide ?? 'ALL',
          r.lineBucket ?? 'ALL'
        ) === aggregateKey
    ) ??
    null;

  if (!row) {
    return {
      sport: params.sport,
      competitionGroup: scope.group,
      marketFamily: canonicalFamily,
      selectionSide,
      lineBucket,
      modelVersion: version,
      status: 'TESTED',
      deskPublishAllowed: false,
      settlementConfirmed: regEntry ? regEntry.settlementConfirmed : true,
      evidence: null,
      missingEvidenceSummary: `No empirical backtest record found for (${params.sport}, ${scope.group}, ${canonicalFamily}, ${version}).`,
    };
  }

  if (row.modelVersion !== version) {
    return {
      sport: params.sport,
      competitionGroup: scope.group,
      marketFamily: canonicalFamily,
      selectionSide,
      lineBucket,
      modelVersion: version,
      status: 'TESTED',
      deskPublishAllowed: false,
      settlementConfirmed: row.settlementConfirmed,
      evidence: row,
      missingEvidenceSummary: `Backtest evidence is for model version ${row.modelVersion}, not active ${version}.`,
    };
  }

  // Stage 4.4: Tier A requires beating or matching the de-vigged closing-odds baseline.
  // Base-rate-only validation is explicitly disallowed.
  const hasDeViggedBaseline =
    typeof row.deViggedBaselineBrier === 'number' &&
    Number.isFinite(row.deViggedBaselineBrier) &&
    row.deViggedBaselineBrier > 0 &&
    typeof row.skillVsDeVigged === 'number' &&
    Number.isFinite(row.skillVsDeVigged) &&
    (row.deViggedSampleSize ?? row.sampleSize) >= 30;
  const beatsOrMatchesDeVigged =
    hasDeViggedBaseline && (row.skillVsDeVigged as number) >= 0;

  const deskAllowed =
    (row.validationStatus === 'VALIDATED' || row.validationStatus === 'PRODUCTION_READY') &&
    row.settlementConfirmed &&
    row.sampleSize >= 30 &&
    beatsOrMatchesDeVigged &&
    Number.isFinite(row.logLoss);

  const missingSummary = !hasDeViggedBaseline
    ? `Held at TESTED: no de-vigged closing-odds baseline available (Stage 4.4 stops base-rate-only Tier A validation).`
    : !beatsOrMatchesDeVigged
      ? `Held at TESTED: model trails de-vigged closing-odds baseline (${((row.skillVsDeVigged as number) * 100).toFixed(2)}% Brier skill vs market).`
      : row.missingEvidenceSummary;

  return {
    sport: params.sport,
    competitionGroup: scope.group,
    marketFamily: canonicalFamily,
    selectionSide,
    lineBucket,
    modelVersion: version,
    status: deskAllowed ? row.validationStatus : 'TESTED',
    deskPublishAllowed: deskAllowed,
    settlementConfirmed: row.settlementConfirmed,
    evidence: row,
    missingEvidenceSummary: missingSummary,
  };
}

export function getSportEvidenceSummary(sport: string): {
  status: ModelValidationStatus;
  deskPublishAllowed: boolean;
  settledSampleSize: number;
  evidenceStatus: 'VERIFIED' | 'PENDING_LIVE_SAMPLE' | 'UNVERIFIED';
  notes: string;
} {
  const sLow = sport.trim().toLowerCase();
  const rows = getAllValidationEvidenceRows().filter(
    (r) => r.sport.toLowerCase() === sLow && r.modelVersion === ACTIVE_MODEL_VERSION
  );
  const passing = rows.filter(
    (r) => r.validationStatus === 'VALIDATED' || r.validationStatus === 'PRODUCTION_READY'
  );
  if (passing.length > 0) {
    const hasProd = passing.some((r) => r.validationStatus === 'PRODUCTION_READY');
    const maxN = Math.max(...passing.map((r) => r.sampleSize));
    const bestRow = passing.reduce((a, b) => (b.skillVsBaseline > a.skillVsBaseline ? b : a));
    return {
      status: hasProd ? 'PRODUCTION_READY' : 'VALIDATED',
      deskPublishAllowed: true,
      settledSampleSize: maxN,
      evidenceStatus: 'VERIFIED',
      notes: `Empirical out-of-sample walk-forward evidence verified (${passing.length}/${rows.length} markets passing; best skill +${(bestRow.skillVsBaseline * 100).toFixed(2)}% at n=${bestRow.sampleSize}, Brier=${bestRow.brierScore}, ECE=${bestRow.ece}).`,
    };
  }

  const scope = resolveCompetitionGroupScope(sport, sport === 'Basketball' ? 'USA: NBA' : sport === 'Ice Hockey' ? 'USA: NHL' : '');
  const baseRow = rows[0];
  return {
    status: baseRow ? baseRow.validationStatus : scope.fallbackStatus,
    deskPublishAllowed: false,
    settledSampleSize: baseRow?.sampleSize ?? 0,
    evidenceStatus: sLow === 'tennis' || sLow === 'baseball' || sLow === 'esports' ? 'PENDING_LIVE_SAMPLE' : 'UNVERIFIED',
    notes: baseRow
      ? `Model held at ${baseRow.validationStatus}: ${baseRow.missingEvidenceSummary}`
      : scope.note,
  };
}

export function auditEmpiricalValidationCandidate(params: {
  sport: string;
  competition?: string;
  market?: string;
  settledSampleSize: number;
  brierScore: number | null;
  logLoss: number | null;
  hasLiveStatsFeed: boolean;
  settlementSupport: SettlementSupportStatus;
  minimumSampleThreshold?: number;
}): {
  empiricalStatus: ModelValidationStatus;
  meetsSampleThreshold: boolean;
  reason: string;
} {
  const minSamples = params.minimumSampleThreshold ?? 30;
  if (params.sport.trim().toLowerCase() === 'badminton' || params.sport.trim().toLowerCase() === 'unknown') {
    return {
      empiricalStatus: 'UNSUPPORTED',
      meetsSampleThreshold: false,
      reason: `Sport "${params.sport}" has no supported quantitative model.`,
    };
  }
  if (!params.hasLiveStatsFeed) {
    return {
      empiricalStatus: 'SOURCE_ONLY',
      meetsSampleThreshold: false,
      reason: `${params.sport} lacks an active live verified statistical feed.`,
    };
  }
  if (params.settledSampleSize < minSamples) {
    return {
      empiricalStatus: 'TESTED',
      meetsSampleThreshold: false,
      reason: `Only ${params.settledSampleSize}/${minSamples} settled samples recorded for empirical validation.`,
    };
  }
  if (params.settlementSupport === 'UNCONFIRMED') {
    return {
      empiricalStatus: 'TESTED',
      meetsSampleThreshold: true,
      reason: `Settlement support is UNCONFIRMED for ${params.sport} (${params.market ?? 'general'}).`,
    };
  }
  const goodCalibration =
    params.brierScore !== null &&
    Number.isFinite(params.brierScore) &&
    params.brierScore <= 0.23 &&
    params.logLoss !== null &&
    Number.isFinite(params.logLoss) &&
    params.logLoss <= 0.68;
  if (!goodCalibration) {
    return {
      empiricalStatus: 'TESTED',
      meetsSampleThreshold: true,
      reason: `Empirical Brier (${params.brierScore ?? 'N/A'}) / LogLoss (${params.logLoss ?? 'N/A'}) failed calibration tolerance.`,
    };
  }
  const ev = evaluateValidationRecord({
    sport: params.sport,
    competition: params.competition,
    market: params.market,
  });
  if (!ev.deskPublishAllowed) {
    return {
      empiricalStatus: 'TESTED',
      meetsSampleThreshold: true,
      reason: `Held at TESTED: ${ev.missingEvidenceSummary}`,
    };
  }
  return {
    empiricalStatus: ev.status === 'PRODUCTION_READY' ? 'PRODUCTION_READY' : 'VALIDATED',
    meetsSampleThreshold: true,
    reason: `Empirical sample (${params.settledSampleSize} >= ${minSamples}), Brier (${params.brierScore}), de-vigged baseline check, and settlement verified.`,
  };
}
