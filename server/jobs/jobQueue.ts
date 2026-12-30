import crypto from 'node:crypto';
import { postgresDb as db } from '../postgresDb';
import type {
  BackgroundJobCheckpoint,
  BackgroundJobRecord,
  BackgroundJobStatus,
  BackgroundJobType,
} from '../../src/types/prediction';

export function computeProgressPercent(processedItems: number, totalItems: number): number {
  if (totalItems <= 0) return 0;
  const pct = Math.round((Math.max(0, processedItems) / totalItems) * 100);
  return Math.max(0, Math.min(100, pct));
}

export function computeRetryDelayMs(attempt: number): number {
  const safeAttempt = Math.max(1, attempt);
  // 15s, 30s, 60s capped at 120s
  return Math.min(120_000, 15_000 * Math.pow(2, safeAttempt - 1));
}

export function computeRetryRunAfterIso(nowMs: number, attempt: number): string {
  return new Date(nowMs + computeRetryDelayMs(attempt)).toISOString();
}

export function isJobTerminal(status: BackgroundJobStatus): boolean {
  return status === 'SUCCEEDED' || status === 'FAILED' || status === 'CANCELLED';
}

export function mergeJobCheckpoint(
  existing: BackgroundJobCheckpoint,
  patch: Partial<BackgroundJobCheckpoint>
): BackgroundJobCheckpoint {
  const mergedSources = Array.from(
    new Set([...(existing.completedSources ?? []), ...(patch.completedSources ?? [])])
  );
  return {
    ...existing,
    ...patch,
    completedSources: mergedSources.length > 0 ? mergedSources : existing.completedSources,
    details:
      patch.details || existing.details
        ? { ...(existing.details ?? {}), ...(patch.details ?? {}) }
        : undefined,
  };
}

export function classifyExpiredRunningJob(params: {
  attempt: number;
  maxAttempts: number;
  nowMs: number;
}): {
  nextStatus: 'QUEUED' | 'FAILED';
  runAfter: string;
  errorMessage: string;
} {
  if (params.attempt < params.maxAttempts) {
    return {
      nextStatus: 'QUEUED',
      runAfter: computeRetryRunAfterIso(params.nowMs, Math.max(1, params.attempt)),
      errorMessage: 'Previous worker lease expired; re-queued from last checkpoint.',
    };
  }
  return {
    nextStatus: 'FAILED',
    runAfter: new Date(params.nowMs).toISOString(),
    errorMessage: `Worker lease expired after ${params.attempt}/${params.maxAttempts} attempts.`,
  };
}

function mapJobRow(row: Record<string, unknown>): BackgroundJobRecord {
  return {
    id: String(row.id),
    jobType: row.job_type as BackgroundJobType,
    dateKey: String(row.date_key),
    idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : null,
    status: row.status as BackgroundJobStatus,
    payload: JSON.parse(String(row.payload_json || '{}')),
    checkpoint: JSON.parse(String(row.checkpoint_json || '{}')),
    progressPercent: Number(row.progress_percent ?? 0),
    currentStage: String(row.current_stage || 'QUEUED'),
    processedItems: Number(row.processed_items ?? 0),
    totalItems: Number(row.total_items ?? 0),
    attempt: Number(row.attempt ?? 0),
    maxAttempts: Number(row.max_attempts ?? 2),
    runAfter: String(row.run_after),
    lockOwner: row.lock_owner ? String(row.lock_owner) : null,
    lockExpiresAt: row.lock_expires_at ? String(row.lock_expires_at) : null,
    resultSummary: row.result_summary ? String(row.result_summary) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    createdAt: String(row.created_at),
    startedAt: row.started_at ? String(row.started_at) : null,
    finishedAt: row.finished_at ? String(row.finished_at) : null,
    updatedAt: String(row.updated_at),
  };
}

let schemaReadyPromise: Promise<void> | null = null;

export async function ensureDurableJobsSchema(): Promise<void> {
  if (schemaReadyPromise) return schemaReadyPromise;
  schemaReadyPromise = (async () => {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS background_jobs (
        id TEXT PRIMARY KEY,
        job_type TEXT NOT NULL,
        date_key TEXT NOT NULL,
        idempotency_key TEXT,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        checkpoint_json TEXT NOT NULL DEFAULT '{}',
        progress_percent INTEGER NOT NULL DEFAULT 0,
        current_stage TEXT NOT NULL DEFAULT 'QUEUED',
        processed_items INTEGER NOT NULL DEFAULT 0,
        total_items INTEGER NOT NULL DEFAULT 0,
        attempt INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 2,
        run_after TEXT NOT NULL,
        lock_owner TEXT,
        lock_expires_at TEXT,
        result_summary TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bg_jobs_status_run_after
        ON background_jobs (status, run_after, created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bg_jobs_active_idempotency
        ON background_jobs (idempotency_key)
        WHERE status IN ('QUEUED', 'RUNNING') AND idempotency_key IS NOT NULL;
      CREATE TABLE IF NOT EXISTS sportybet_approvals (
        date_key TEXT NOT NULL,
        prediction_id TEXT NOT NULL,
        approval_status TEXT NOT NULL,
        note TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (date_key, prediction_id)
      );
      CREATE TABLE IF NOT EXISTS scan_diagnostics (
        date_key TEXT PRIMARY KEY,
        diagnostics_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  })().catch((err) => {
    schemaReadyPromise = null;
    throw err;
  });
  return schemaReadyPromise;
}

export async function enqueueBackgroundJob(params: {
  jobType: BackgroundJobType;
  dateKey: string;
  idempotencyKey?: string | null;
  payload?: Record<string, unknown>;
  maxAttempts?: number;
  runAfter?: string;
  totalItems?: number;
}): Promise<{ job: BackgroundJobRecord; deduplicated: boolean }> {
  await ensureDurableJobsSchema();
  const now = new Date().toISOString();
  const id = `job_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const idempotencyKey = params.idempotencyKey?.trim() || null;

  const inserted = await db
    .prepare(
      `INSERT INTO background_jobs (
        id, job_type, date_key, idempotency_key, status,
        payload_json, checkpoint_json, progress_percent, current_stage,
        processed_items, total_items, attempt, max_attempts, run_after,
        lock_owner, lock_expires_at, result_summary, error_message,
        created_at, started_at, finished_at, updated_at
      ) VALUES (?, ?, ?, ?, 'QUEUED', ?, '{}', 0, 'QUEUED', 0, ?, 0, ?, ?, NULL, NULL, NULL, NULL, ?, NULL, NULL, ?)
      ON CONFLICT DO NOTHING
      RETURNING *`
    )
    .get(
      id,
      params.jobType,
      params.dateKey,
      idempotencyKey,
      JSON.stringify(params.payload ?? {}),
      params.totalItems ?? 0,
      Math.max(1, params.maxAttempts ?? 2),
      params.runAfter ?? now,
      now,
      now
    );

  if (inserted) {
    return { job: mapJobRow(inserted), deduplicated: false };
  }

  if (idempotencyKey) {
    const existing = await db
      .prepare(
        `SELECT * FROM background_jobs
         WHERE idempotency_key = ? AND status IN ('QUEUED', 'RUNNING')
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(idempotencyKey);
    if (existing) {
      return { job: mapJobRow(existing), deduplicated: true };
    }
  }

  throw new Error('Failed to enqueue background job.');
}

export async function recoverStaleRunningJobs(nowMs: number = Date.now()): Promise<number> {
  await ensureDurableJobsSchema();
  const nowIso = new Date(nowMs).toISOString();
  const expired = await db
    .prepare(
      `SELECT id, attempt, max_attempts FROM background_jobs
       WHERE status = 'RUNNING' AND lock_expires_at IS NOT NULL AND lock_expires_at < ?`
    )
    .all(nowIso);

  let recovered = 0;
  for (const row of expired) {
    const transition = classifyExpiredRunningJob({
      attempt: Number(row.attempt ?? 0),
      maxAttempts: Number(row.max_attempts ?? 2),
      nowMs,
    });
    const res = await db
      .prepare(
        `UPDATE background_jobs
         SET status = ?, run_after = ?, lock_owner = NULL, lock_expires_at = NULL,
             error_message = ?, updated_at = ?,
             finished_at = CASE WHEN ? = 'FAILED' THEN ? ELSE finished_at END
         WHERE id = ? AND status = 'RUNNING' AND lock_expires_at < ?`
      )
      .run(
        transition.nextStatus,
        transition.runAfter,
        transition.errorMessage,
        nowIso,
        transition.nextStatus,
        nowIso,
        String(row.id),
        nowIso
      );
    if (res.changes > 0) recovered += 1;
  }
  return recovered;
}

export async function claimNextBackgroundJob(
  workerId: string,
  leaseMs: number = 120_000,
  nowMs: number = Date.now()
): Promise<BackgroundJobRecord | null> {
  await ensureDurableJobsSchema();
  const nowIso = new Date(nowMs).toISOString();
  const expiresIso = new Date(nowMs + leaseMs).toISOString();

  const row = await db
    .prepare(
      `UPDATE background_jobs
       SET status = 'RUNNING',
           lock_owner = ?,
           lock_expires_at = ?,
           started_at = COALESCE(started_at, ?),
           updated_at = ?,
           current_stage = CASE WHEN current_stage = 'QUEUED' THEN 'CLAIMED' ELSE current_stage END,
           attempt = attempt + 1
       WHERE id = (
         SELECT id FROM background_jobs
         WHERE status = 'QUEUED' AND run_after <= ?
         ORDER BY created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       RETURNING *`
    )
    .get(workerId, expiresIso, nowIso, nowIso, nowIso);

  return row ? mapJobRow(row) : null;
}

export async function heartbeatBackgroundJob(params: {
  jobId: string;
  workerId: string;
  leaseMs?: number;
  currentStage?: string;
  processedItems?: number;
  totalItems?: number;
  progressPercent?: number;
  checkpointPatch?: Partial<BackgroundJobCheckpoint>;
}): Promise<boolean> {
  await ensureDurableJobsSchema();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresIso = new Date(nowMs + (params.leaseMs ?? 120_000)).toISOString();

  const existingRow = await db
    .prepare('SELECT checkpoint_json, processed_items, total_items, current_stage FROM background_jobs WHERE id = ?')
    .get(params.jobId);
  if (!existingRow) return false;

  const existingCheckpoint = JSON.parse(String(existingRow.checkpoint_json || '{}')) as BackgroundJobCheckpoint;
  const nextCheckpoint = params.checkpointPatch
    ? mergeJobCheckpoint(existingCheckpoint, params.checkpointPatch)
    : existingCheckpoint;
  const processed = params.processedItems ?? Number(existingRow.processed_items ?? 0);
  const total = params.totalItems ?? Number(existingRow.total_items ?? 0);
  const pct =
    params.progressPercent !== undefined
      ? Math.max(0, Math.min(100, Math.round(params.progressPercent)))
      : computeProgressPercent(processed, total);

  const res = await db
    .prepare(
      `UPDATE background_jobs
       SET lock_expires_at = ?,
           updated_at = ?,
           current_stage = COALESCE(?, current_stage),
           processed_items = ?,
           total_items = ?,
           progress_percent = ?,
           checkpoint_json = ?
       WHERE id = ? AND lock_owner = ? AND status = 'RUNNING'`
    )
    .run(
      expiresIso,
      nowIso,
      params.currentStage ?? null,
      processed,
      total,
      pct,
      JSON.stringify(nextCheckpoint),
      params.jobId,
      params.workerId
    );
  return res.changes > 0;
}

export async function completeBackgroundJob(params: {
  jobId: string;
  workerId: string;
  summary: string;
  checkpointPatch?: Partial<BackgroundJobCheckpoint>;
}): Promise<void> {
  await ensureDurableJobsSchema();
  const nowIso = new Date().toISOString();
  const existingRow = await db
    .prepare('SELECT checkpoint_json, total_items FROM background_jobs WHERE id = ?')
    .get(params.jobId);
  const existingCheckpoint = existingRow
    ? (JSON.parse(String(existingRow.checkpoint_json || '{}')) as BackgroundJobCheckpoint)
    : {};
  const nextCheckpoint = params.checkpointPatch
    ? mergeJobCheckpoint(existingCheckpoint, params.checkpointPatch)
    : existingCheckpoint;
  const totalItems = Number(existingRow?.total_items ?? 1) || 1;

  await db
    .prepare(
      `UPDATE background_jobs
       SET status = 'SUCCEEDED',
           progress_percent = 100,
           current_stage = 'COMPLETED',
           processed_items = ?,
           total_items = ?,
           checkpoint_json = ?,
           result_summary = ?,
           error_message = NULL,
           lock_owner = NULL,
           lock_expires_at = NULL,
           finished_at = ?,
           updated_at = ?
       WHERE id = ? AND lock_owner = ?`
    )
    .run(
      totalItems,
      totalItems,
      JSON.stringify(nextCheckpoint),
      params.summary,
      nowIso,
      nowIso,
      params.jobId,
      params.workerId
    );
}

export async function failOrRetryBackgroundJob(params: {
  jobId: string;
  workerId: string;
  errorMessage: string;
  checkpointPatch?: Partial<BackgroundJobCheckpoint>;
}): Promise<'QUEUED' | 'FAILED'> {
  await ensureDurableJobsSchema();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const row = await db
    .prepare('SELECT attempt, max_attempts, checkpoint_json FROM background_jobs WHERE id = ?')
    .get(params.jobId);
  if (!row) return 'FAILED';

  const attempt = Number(row.attempt ?? 1);
  const maxAttempts = Number(row.max_attempts ?? 2);
  const existingCheckpoint = JSON.parse(String(row.checkpoint_json || '{}')) as BackgroundJobCheckpoint;
  const nextCheckpoint = params.checkpointPatch
    ? mergeJobCheckpoint(existingCheckpoint, params.checkpointPatch)
    : existingCheckpoint;

  const shouldRetry = attempt < maxAttempts;
  const nextStatus: 'QUEUED' | 'FAILED' = shouldRetry ? 'QUEUED' : 'FAILED';
  const nextRunAfter = shouldRetry ? computeRetryRunAfterIso(nowMs, attempt) : nowIso;

  await db
    .prepare(
      `UPDATE background_jobs
       SET status = ?,
           current_stage = CASE WHEN ? = 'QUEUED' THEN 'RETRY_SCHEDULED' ELSE 'FAILED' END,
           run_after = ?,
           checkpoint_json = ?,
           error_message = ?,
           lock_owner = NULL,
           lock_expires_at = NULL,
           finished_at = CASE WHEN ? = 'FAILED' THEN ? ELSE NULL END,
           updated_at = ?
       WHERE id = ? AND lock_owner = ?`
    )
    .run(
      nextStatus,
      nextStatus,
      nextRunAfter,
      JSON.stringify(nextCheckpoint),
      params.errorMessage,
      nextStatus,
      nowIso,
      nowIso,
      params.jobId,
      params.workerId
    );
  return nextStatus;
}

export async function getBackgroundJobById(jobId: string): Promise<BackgroundJobRecord | null> {
  await ensureDurableJobsSchema();
  const row = await db.prepare('SELECT * FROM background_jobs WHERE id = ?').get(jobId);
  return row ? mapJobRow(row) : null;
}

export async function getActiveBackgroundJob(jobTypes?: BackgroundJobType[]): Promise<BackgroundJobRecord | null> {
  await ensureDurableJobsSchema();
  const rows = await db
    .prepare(
      `SELECT * FROM background_jobs
       WHERE status IN ('RUNNING', 'QUEUED')
       ORDER BY CASE status WHEN 'RUNNING' THEN 0 ELSE 1 END, created_at ASC`
    )
    .all();
  const jobs = rows.map(mapJobRow);
  if (!jobTypes || jobTypes.length === 0) return jobs[0] ?? null;
  return jobs.find((j) => jobTypes.includes(j.jobType)) ?? null;
}

export async function listRecentBackgroundJobs(limit: number = 25): Promise<BackgroundJobRecord[]> {
  await ensureDurableJobsSchema();
  const rows = await db
    .prepare(
      `SELECT id, job_type, date_key, idempotency_key, status,
              '{}' AS payload_json, checkpoint_json,
              progress_percent, current_stage, processed_items, total_items,
              attempt, max_attempts, run_after, lock_owner, lock_expires_at,
              result_summary, error_message, created_at, started_at, finished_at, updated_at
       FROM background_jobs
       ORDER BY created_at DESC LIMIT ?`
    )
    .all(limit);
  return rows.map(mapJobRow);
}
