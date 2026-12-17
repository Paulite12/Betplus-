import type {
  SourceId,
  Stage3CoverageApiResponse,
  Stage3RegistrySourceDto,
  Stage3SectionCoverageRow,
  Stage3SourceCoverageSummary,
  Stage3SportCoverageRow,
} from '../../src/types/prediction';
import { ensureStage3SchemaAndSeed } from '../migrations/stage3Collection';
import { isPostgresConfigured, postgresDb as db } from '../postgresDb';
import {
  getStaticSourceRegistry,
  listPredictionSources,
  type PredictionSourceRecord,
} from './sourceRegistry';

export function toPublicSourceRegistryDto(
  records: readonly PredictionSourceRecord[]
): Stage3RegistrySourceDto[] {
  return records.map((r) => ({
    id: r.id,
    name: r.name,
    baseUrl: r.baseUrl,
    adapterId: r.adapterId,
    status: r.status,
    sourceTimezone: r.sourceTimezone,
    robotsPolicy: r.robotsPolicy,
    notes: r.notes,
  }));
}

export interface Stage3ScanRunInput {
  id: string;
  dateKey: string;
  windowStartUtc: string | null;
  windowEndUtc: string | null;
  status: string;
  startedAt: string;
}

export interface Stage3SectionInput {
  scanRunId: string;
  sourceId: SourceId;
  sectionUrl: string;
  sectionLabel: string;
  rawSportLabel: string | null;
  classifiedSport: string | null;
  kind: string;
  status: string;
  pagesAttempted: number;
  pagesSucceeded: number;
  pagesFailed: number;
  predictionsExtracted: number;
  unparsedCount: number;
  invalidCount: number;
  capTruncated: boolean;
  errorClass: string | null;
  reason: string | null;
}

export interface Stage3NormalizedInput {
  scanRunId: string;
  sourceId: SourceId;
  sport: string;
  normalizationStatus: string;
  timingStatus: string;
  verificationStatuses: string[];
}

export function buildStage3CoverageResponse(params: {
  dateKey: string;
  registry: readonly PredictionSourceRecord[];
  runs: Stage3ScanRunInput[];
  sections: Stage3SectionInput[];
  normalized: Stage3NormalizedInput[];
}): Stage3CoverageApiResponse {
  const latestRun = params.runs[0] ?? null;

  const sources: Stage3SourceCoverageSummary[] = params.registry.map((src) => {
    const srcSections = params.sections.filter((s) => s.sourceId === src.id);
    const srcNorms = params.normalized.filter((n) => n.sourceId === src.id);

    const sectionsDiscovered = srcSections.length;
    const sectionsScanned = srcSections.filter(
      (s) => s.status === 'SCANNED' || s.status === 'EMPTY'
    ).length;
    const sectionsFailed = srcSections.filter((s) => s.status === 'INACCESSIBLE_ERROR').length;
    const sectionsRestricted = srcSections.filter(
      (s) => s.status === 'INACCESSIBLE_RESTRICTED' || s.status === 'BLOCKED_ROBOTS'
    ).length;

    const pagesAttempted = srcSections.reduce((acc, s) => acc + s.pagesAttempted, 0);
    const pagesSucceeded = srcSections.reduce((acc, s) => acc + s.pagesSucceeded, 0);
    const pagesFailed = srcSections.reduce((acc, s) => acc + s.pagesFailed, 0);
    const predictionsExtracted = srcSections.reduce((acc, s) => acc + s.predictionsExtracted, 0);

    const normalizedOk = srcNorms.filter((n) => n.normalizationStatus === 'OK').length;
    const unparsedCount = srcNorms.filter((n) => n.normalizationStatus === 'UNPARSED').length;
    const invalidCount = srcNorms.filter((n) => n.normalizationStatus === 'INVALID').length;
    const ambiguousCount = srcNorms.filter((n) => n.normalizationStatus === 'AMBIGUOUS').length;
    const conflictsCount = srcNorms.filter((n) =>
      n.verificationStatuses.some((v) => v.startsWith('CONFLICT'))
    ).length;
    const staleCount = srcNorms.filter(
      (n) =>
        n.timingStatus === 'STALE' ||
        n.timingStatus === 'STARTED' ||
        n.verificationStatuses.includes('STALE') ||
        n.verificationStatuses.includes('STALE_ALREADY_SETTLED')
    ).length;
    const duplicatesCount = srcNorms.filter((n) =>
      n.verificationStatuses.some((v) => v.startsWith('DUPLICATE'))
    ).length;

    const sportMap = new Map<string, Stage3SportCoverageRow>();
    const ensureSport = (sport: string) => {
      const key = sport || 'UNKNOWN';
      let row = sportMap.get(key);
      if (!row) {
        row = {
          sport: key,
          sectionsCount: 0,
          predictionsExtracted: 0,
          normalizedOk: 0,
          unparsedCount: 0,
          invalidCount: 0,
          ambiguousCount: 0,
          conflictsCount: 0,
          staleCount: 0,
        };
        sportMap.set(key, row);
      }
      return row;
    };

    for (const sec of srcSections) {
      if (sec.classifiedSport) {
        ensureSport(sec.classifiedSport).sectionsCount++;
      }
    }
    for (const n of srcNorms) {
      const row = ensureSport(n.sport);
      row.predictionsExtracted++;
      if (n.normalizationStatus === 'OK') row.normalizedOk++;
      else if (n.normalizationStatus === 'UNPARSED') row.unparsedCount++;
      else if (n.normalizationStatus === 'INVALID') row.invalidCount++;
      else if (n.normalizationStatus === 'AMBIGUOUS') row.ambiguousCount++;
      if (n.verificationStatuses.some((v) => v.startsWith('CONFLICT'))) row.conflictsCount++;
      if (
        n.timingStatus === 'STALE' ||
        n.timingStatus === 'STARTED' ||
        n.verificationStatuses.includes('STALE') ||
        n.verificationStatuses.includes('STALE_ALREADY_SETTLED')
      ) {
        row.staleCount++;
      }
    }

    const sectionRows: Stage3SectionCoverageRow[] = srcSections.map((s) => ({
      sectionUrl: s.sectionUrl,
      sectionLabel: s.sectionLabel,
      rawSportLabel: s.rawSportLabel,
      classifiedSport: s.classifiedSport,
      kind: s.kind,
      status: s.status,
      pagesAttempted: s.pagesAttempted,
      pagesSucceeded: s.pagesSucceeded,
      pagesFailed: s.pagesFailed,
      predictionsExtracted: s.predictionsExtracted,
      unparsedCount: s.unparsedCount,
      invalidCount: s.invalidCount,
      capTruncated: s.capTruncated,
      errorClass: s.errorClass,
      reason: s.reason,
    }));

    const summaryText =
      src.status === 'RETIRED'
        ? 'Retired Source — permanently excluded from collection; historical DB records preserved.'
        : sectionsDiscovered === 0
          ? 'No scan recorded for this date.'
          : `${sectionsScanned}/${sectionsDiscovered} sections scanned (${pagesSucceeded}/${pagesAttempted} pages ok), ${predictionsExtracted} extracted, ${normalizedOk} normalized, ${unparsedCount} unparsed, ${conflictsCount} conflicts.`;

    return {
      sourceId: src.id,
      sourceName: src.name,
      status: src.status,
      sectionsDiscovered,
      sectionsScanned,
      sectionsFailed,
      sectionsRestricted,
      pagesAttempted,
      pagesSucceeded,
      pagesFailed,
      predictionsExtracted,
      normalizedOk,
      unparsedCount,
      invalidCount,
      ambiguousCount,
      conflictsCount,
      staleCount,
      duplicatesCount,
      summaryText,
      sections: sectionRows,
      bySport: Array.from(sportMap.values()).sort(
        (a, b) => b.predictionsExtracted - a.predictionsExtracted || a.sport.localeCompare(b.sport)
      ),
    };
  });

  return {
    scanRunId: latestRun?.id ?? null,
    dateKey: params.dateKey,
    windowStartUtc: latestRun?.windowStartUtc ?? null,
    windowEndUtc: latestRun?.windowEndUtc ?? null,
    status: latestRun?.status ?? 'NOT_RUN',
    sources,
    totals: {
      sectionsDiscovered: sources.reduce((a, s) => a + s.sectionsDiscovered, 0),
      sectionsScanned: sources.reduce((a, s) => a + s.sectionsScanned, 0),
      pagesAttempted: sources.reduce((a, s) => a + s.pagesAttempted, 0),
      pagesSucceeded: sources.reduce((a, s) => a + s.pagesSucceeded, 0),
      predictionsExtracted: sources.reduce((a, s) => a + s.predictionsExtracted, 0),
      normalizedOk: sources.reduce((a, s) => a + s.normalizedOk, 0),
      unparsedCount: sources.reduce((a, s) => a + s.unparsedCount, 0),
      invalidCount: sources.reduce((a, s) => a + s.invalidCount, 0),
    },
  };
}

export async function getStage3CoverageByDate(
  dateKey: string
): Promise<Stage3CoverageApiResponse> {
  if (!isPostgresConfigured()) {
    return buildStage3CoverageResponse({
      dateKey,
      registry: getStaticSourceRegistry(),
      runs: [],
      sections: [],
      normalized: [],
    });
  }

  await ensureStage3SchemaAndSeed();
  const registry = await listPredictionSources();

  const runRows = (await db
    .prepare(
      `SELECT id, date_key, window_start_utc, window_end_utc, status, started_at
       FROM scan_runs
       WHERE date_key = ?
       ORDER BY started_at DESC`
    )
    .all(dateKey)) as Array<Record<string, unknown>>;

  const runs: Stage3ScanRunInput[] = runRows.map((r) => ({
    id: String(r.id),
    dateKey: String(r.date_key),
    windowStartUtc: r.window_start_utc ? String(r.window_start_utc) : null,
    windowEndUtc: r.window_end_utc ? String(r.window_end_utc) : null,
    status: String(r.status),
    startedAt: String(r.started_at),
  }));

  if (runs.length === 0) {
    return buildStage3CoverageResponse({
      dateKey,
      registry,
      runs: [],
      sections: [],
      normalized: [],
    });
  }

  // Pick the latest scan_run_id that produced data for each source on this dateKey
  const allSecRows = (await db
    .prepare(
      `SELECT ss.*
       FROM scan_sections ss
       JOIN scan_runs sr ON sr.id = ss.scan_run_id
       WHERE sr.date_key = ?
       ORDER BY sr.started_at DESC`
    )
    .all(dateKey)) as Array<Record<string, unknown>>;

  const latestRunBySource = new Map<string, string>();
  for (const r of allSecRows) {
    const sid = String(r.source_id);
    if (!latestRunBySource.has(sid)) {
      latestRunBySource.set(sid, String(r.scan_run_id));
    }
  }

  const sections: Stage3SectionInput[] = allSecRows
    .filter((r) => latestRunBySource.get(String(r.source_id)) === String(r.scan_run_id))
    .map((r) => ({
      scanRunId: String(r.scan_run_id),
      sourceId: String(r.source_id) as SourceId,
      sectionUrl: String(r.section_url),
      sectionLabel: String(r.section_label),
      rawSportLabel: r.raw_sport_label ? String(r.raw_sport_label) : null,
      classifiedSport: r.classified_sport ? String(r.classified_sport) : null,
      kind: String(r.kind),
      status: String(r.status),
      pagesAttempted: Number(r.pages_attempted ?? 0),
      pagesSucceeded: Number(r.pages_succeeded ?? 0),
      pagesFailed: Number(r.pages_failed ?? 0),
      predictionsExtracted: Number(r.predictions_extracted ?? 0),
      unparsedCount: Number(r.unparsed_count ?? 0),
      invalidCount: Number(r.invalid_count ?? 0),
      capTruncated: Number(r.cap_truncated ?? 0) === 1,
      errorClass: r.error_class ? String(r.error_class) : null,
      reason: r.reason ? String(r.reason) : null,
    }));

  const normRows = (await db
    .prepare(
      `SELECT scan_run_id, source_id, sport, normalization_status, timing_status, verification_statuses_json
       FROM normalized_predictions
       WHERE date_key = ?`
    )
    .all(dateKey)) as Array<Record<string, unknown>>;

  const normalized: Stage3NormalizedInput[] = normRows
    .filter((r) => {
      const targetRun = latestRunBySource.get(String(r.source_id));
      return !targetRun || targetRun === String(r.scan_run_id);
    })
    .map((r) => {
      let verif: string[] = [];
      try {
        verif = JSON.parse(String(r.verification_statuses_json || '[]'));
      } catch {
        verif = [];
      }
      return {
        scanRunId: String(r.scan_run_id),
        sourceId: String(r.source_id) as SourceId,
        sport: String(r.sport),
        normalizationStatus: String(r.normalization_status),
        timingStatus: String(r.timing_status),
        verificationStatuses: Array.isArray(verif) ? verif : [],
      };
    });

  return buildStage3CoverageResponse({
    dateKey,
    registry,
    runs,
    sections,
    normalized,
  });
}
