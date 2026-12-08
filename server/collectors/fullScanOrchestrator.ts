import type {
  RawPrediction,
  SectionAudit,
  SourceCoverageReport,
  SourceId,
} from '../../src/types/prediction';

export interface SourceCollectionResult {
  coverage: SourceCoverageReport;
  rawPredictions: RawPrediction[];
}

export type SourceCollectorFn = () => Promise<SourceCollectionResult>;

export interface FullScanValidationResult {
  results: SourceCollectionResult[];
  coverageReports: SourceCoverageReport[];
  rawPredictions: RawPrediction[];
  retryRoundsExecuted: number;
  retriedSources: SourceId[];
  isValidFullScan: boolean;
  allSourcesFailed: boolean;
  validationNotes: string[];
}

export function needsSourceRetry(coverage: SourceCoverageReport): boolean {
  if (!coverage.reachable) return true;
  if (coverage.scanStatus === 'FAILED') return true;
  if (coverage.sectionsFailed > 0) return true;
  if (coverage.sectionsDiscovered === 0) return true;
  return false;
}

const SECTION_STATUS_PRIORITY: Record<SectionAudit['status'], number> = {
  SCANNED: 4,
  EMPTY: 3,
  INACCESSIBLE_RESTRICTED: 2,
  BLOCKED_ROBOTS: 2,
  INACCESSIBLE_ERROR: 1,
};

export function mergeSourceScanResult(
  prev: SourceCollectionResult,
  next: SourceCollectionResult
): SourceCollectionResult {
  if (!next.coverage.reachable && prev.coverage.reachable) {
    return prev;
  }
  if (!prev.coverage.reachable && next.coverage.reachable) {
    return next;
  }

  const sectionMap = new Map<string, SectionAudit>();
  for (const s of prev.coverage.sections) {
    sectionMap.set(s.url, s);
  }
  for (const s of next.coverage.sections) {
    const existing = sectionMap.get(s.url);
    if (!existing) {
      sectionMap.set(s.url, s);
      continue;
    }
    const existingPrio = SECTION_STATUS_PRIORITY[existing.status] ?? 0;
    const nextPrio = SECTION_STATUS_PRIORITY[s.status] ?? 0;
    if (nextPrio >= existingPrio) {
      sectionMap.set(s.url, s);
    }
  }

  const mergedSections = Array.from(sectionMap.values());

  // Merge raw predictions by unique id, preferring newer collection for recovered sections
  const rawById = new Map<string, RawPrediction>();
  for (const r of prev.rawPredictions) {
    rawById.set(r.id, r);
  }
  for (const r of next.rawPredictions) {
    rawById.set(r.id, r);
  }
  const mergedRaw = Array.from(rawById.values());

  const sectionsScanned = mergedSections.filter(
    (s) => s.status === 'SCANNED' || s.status === 'EMPTY'
  ).length;
  const sectionsFailed = mergedSections.filter(
    (s) => s.status === 'INACCESSIBLE_ERROR'
  ).length;
  const sectionsRestricted = mergedSections.filter(
    (s) => s.status === 'INACCESSIBLE_RESTRICTED' || s.status === 'BLOCKED_ROBOTS'
  ).length;
  const sectionsDiscovered = mergedSections.length;

  const reachable = prev.coverage.reachable || next.coverage.reachable;
  const scanStatus: SourceCoverageReport['scanStatus'] = !reachable
    ? 'FAILED'
    : sectionsFailed === 0 && sectionsRestricted === 0 && sectionsScanned > 0
      ? 'COMPLETE'
      : sectionsScanned > 0
        ? 'PARTIAL'
        : 'FAILED';

  const uniqueFixtures = new Set(
    mergedRaw.map((r) => `${r.sport}::${r.homeTeam.toLowerCase()}::${r.awayTeam.toLowerCase()}`)
  );
  const uniqueMarkets = new Set(mergedRaw.map((r) => r.market));

  return {
    coverage: {
      ...(next.coverage.reachable ? next.coverage : prev.coverage),
      reachable,
      scanStatus,
      coveragePercent:
        sectionsDiscovered > 0
          ? Number(((sectionsScanned / sectionsDiscovered) * 100).toFixed(1))
          : 0,
      sectionsDiscovered,
      sectionsAccessed: sectionsScanned + sectionsRestricted,
      sectionsScanned,
      sectionsFailed,
      sectionsRestricted,
      rawPredictionsCollected: mergedRaw.length,
      uniqueFixturesCollected: uniqueFixtures.size,
      marketsCollected: uniqueMarkets.size,
      duplicateEntries: Math.max(prev.coverage.duplicateEntries, next.coverage.duplicateEntries),
      staleOrInvalidEntries: Math.max(
        prev.coverage.staleOrInvalidEntries,
        next.coverage.staleOrInvalidEntries
      ),
      errorMessage:
        sectionsFailed === 0 && reachable
          ? undefined
          : next.coverage.errorMessage ?? prev.coverage.errorMessage,
      sections: mergedSections,
    },
    rawPredictions: mergedRaw,
  };
}

/**
 * Runs all configured source collectors and retries any failed websites or failed sections
 * BEFORE returning raw predictions for deduplication, modeling, or SportyBet Desk building.
 */
export async function collectValidatedFullScan(params: {
  collectors: Array<{ sourceId: SourceId; collect: SourceCollectorFn }>;
  maxRetryRounds?: number;
  retryDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
}): Promise<FullScanValidationResult> {
  const maxRetryRounds = Math.max(0, params.maxRetryRounds ?? 2);
  const retryDelayMs = Math.max(0, params.retryDelayMs ?? 2000);
  const sleep =
    params.sleepFn ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const initialResults = await Promise.all(
    params.collectors.map(async (c) => {
      try {
        return await c.collect();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          coverage: {
            sourceId: c.sourceId,
            sourceName: c.sourceId,
            baseUrl: '',
            reachable: false,
            robotsAllowed: true,
            scanStatus: 'FAILED' as const,
            coveragePercent: 0,
            sectionsDiscovered: 0,
            sectionsAccessed: 0,
            sectionsScanned: 0,
            sectionsFailed: 1,
            sectionsRestricted: 0,
            rawPredictionsCollected: 0,
            uniqueFixturesCollected: 0,
            marketsCollected: 0,
            duplicateEntries: 0,
            staleOrInvalidEntries: 0,
            layoutFingerprint: '',
            layoutChanged: false,
            errorMessage: msg,
            sections: [],
          },
          rawPredictions: [],
        } satisfies SourceCollectionResult;
      }
    })
  );

  const bySource = new Map<SourceId, SourceCollectionResult>();
  for (const res of initialResults) {
    bySource.set(res.coverage.sourceId, res);
  }

  let retryRoundsExecuted = 0;
  const retriedSourcesSet = new Set<SourceId>();
  const validationNotes: string[] = [];

  for (let round = 0; round < maxRetryRounds; round++) {
    const failing = params.collectors.filter((c) => {
      const current = bySource.get(c.sourceId);
      return !current || needsSourceRetry(current.coverage);
    });
    if (failing.length === 0) break;

    retryRoundsExecuted++;
    if (retryDelayMs > 0) {
      await sleep(retryDelayMs * (round + 1));
    }

    const retried = await Promise.all(
      failing.map(async (c) => {
        retriedSourcesSet.add(c.sourceId);
        try {
          return await c.collect();
        } catch {
          return null;
        }
      })
    );

    for (let i = 0; i < failing.length; i++) {
      const sourceId = failing[i].sourceId;
      const next = retried[i];
      if (!next) continue;
      const prev = bySource.get(sourceId);
      const merged = prev ? mergeSourceScanResult(prev, next) : next;
      bySource.set(sourceId, merged);
    }
  }

  const results = params.collectors
    .map((c) => bySource.get(c.sourceId))
    .filter((r): r is SourceCollectionResult => Boolean(r));
  const coverageReports = results.map((r) => r.coverage);
  const rawPredictions = results.flatMap((r) => r.rawPredictions);

  const allSourcesFailed =
    coverageReports.length === 0 || coverageReports.every((c) => c.scanStatus === 'FAILED');
  const unresolvedFailures = coverageReports.filter((c) => needsSourceRetry(c));

  if (retriedSourcesSet.size > 0) {
    validationNotes.push(
      `Executed ${retryRoundsExecuted} pre-analysis retry round(s) for: ${Array.from(retriedSourcesSet).join(', ')}.`
    );
  }
  if (unresolvedFailures.length > 0) {
    validationNotes.push(
      `Incomplete scan remains after retries on: ${unresolvedFailures
        .map((c) => `${c.sourceName} (${c.sectionsFailed} failed section(s))`)
        .join(', ')}.`
    );
  } else {
    validationNotes.push(
      `Full scan validated across ${coverageReports.length} source(s) (${coverageReports.reduce((a, c) => a + c.sectionsScanned, 0)} sections scanned, 0 failed sections) before prediction analysis.`
    );
  }

  return {
    results,
    coverageReports,
    rawPredictions,
    retryRoundsExecuted,
    retriedSources: Array.from(retriedSourcesSet),
    isValidFullScan: !allSourcesFailed && unresolvedFailures.length === 0,
    allSourcesFailed,
    validationNotes,
  };
}
