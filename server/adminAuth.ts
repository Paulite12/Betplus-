import crypto from 'node:crypto';
import type { BackgroundJobCheckpoint, BackgroundJobRecord } from '../src/types/prediction';

export type AdminAuthFailure = 'NOT_CONFIGURED' | 'INVALID';

function sha256Digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export function canBypassMissingAdminPasscode(options: {
  nodeEnv?: string;
  allowDevBypass?: boolean | string;
}): boolean {
  const env = (options.nodeEnv ?? '').trim().toLowerCase();
  // Production must NEVER allow unconfigured admin bypass, regardless of any dev flag.
  if (env === 'production') return false;
  const isExplicitDevEnv = env === 'development' || env === 'test';
  const flag =
    options.allowDevBypass === true ||
    String(options.allowDevBypass ?? '')
      .trim()
      .toLowerCase() === 'true';
  return isExplicitDevEnv && flag;
}

export function getAdminAuthFailure(options: {
  configuredPasscode: string | undefined;
  providedPasscode: string | undefined;
  nodeEnv?: string;
  allowDevBypass?: boolean | string;
}): AdminAuthFailure | null {
  const configured = options.configuredPasscode?.trim() ?? '';
  if (!configured) {
    return canBypassMissingAdminPasscode({
      nodeEnv: options.nodeEnv,
      allowDevBypass: options.allowDevBypass,
    })
      ? null
      : 'NOT_CONFIGURED';
  }

  const provided = (options.providedPasscode ?? '').trim();
  if (!provided) return 'INVALID';

  return crypto.timingSafeEqual(sha256Digest(provided), sha256Digest(configured))
    ? null
    : 'INVALID';
}

export function sanitizePublicBackgroundJob(job: BackgroundJobRecord): BackgroundJobRecord {
  const safeCheckpoint: BackgroundJobCheckpoint = {};
  if (Array.isArray(job.checkpoint?.completedSources)) {
    safeCheckpoint.completedSources = job.checkpoint.completedSources;
  }
  if (job.checkpoint?.currentSource !== undefined) {
    safeCheckpoint.currentSource = job.checkpoint.currentSource;
  }
  if (typeof job.checkpoint?.completedSections === 'number') {
    safeCheckpoint.completedSections = job.checkpoint.completedSections;
  }
  if (typeof job.checkpoint?.totalSections === 'number') {
    safeCheckpoint.totalSections = job.checkpoint.totalSections;
  }
  if (typeof job.checkpoint?.message === 'string' && job.checkpoint.message.trim()) {
    safeCheckpoint.message = job.checkpoint.message;
  }

  return {
    id: job.id,
    jobType: job.jobType,
    dateKey: job.dateKey,
    idempotencyKey: null,
    status: job.status,
    payload: {},
    checkpoint: safeCheckpoint,
    progressPercent: job.progressPercent,
    currentStage: job.currentStage,
    processedItems: job.processedItems,
    totalItems: job.totalItems,
    attempt: job.attempt,
    maxAttempts: job.maxAttempts,
    runAfter: job.runAfter,
    lockOwner: null,
    lockExpiresAt: null,
    resultSummary: job.resultSummary,
    errorMessage: job.errorMessage ? 'Background job failed. Check server logs with admin access.' : null,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    updatedAt: job.updatedAt,
  };
}

export function verifySchedulerToken(options: {
  configuredToken: string | undefined;
  providedHeader: string | undefined;
  providedBearer?: string | undefined;
}): { ok: boolean; reason?: 'NOT_CONFIGURED' | 'INVALID' } {
  const configured = options.configuredToken?.trim() ?? '';
  if (!configured) {
    return { ok: false, reason: 'NOT_CONFIGURED' };
  }
  const bearer = (options.providedBearer ?? '').replace(/^Bearer\s+/i, '').trim();
  const provided = (options.providedHeader ?? bearer).trim();
  if (!provided) {
    return { ok: false, reason: 'INVALID' };
  }
  const matches = crypto.timingSafeEqual(sha256Digest(provided), sha256Digest(configured));
  return matches ? { ok: true } : { ok: false, reason: 'INVALID' };
}

