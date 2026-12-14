import crypto from 'node:crypto';

export type AdminAuthFailure = 'NOT_CONFIGURED' | 'INVALID';

function sha256Digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export function getAdminAuthFailure(
  configuredPasscode: string | undefined,
  providedPasscode: string | undefined,
  isProduction: boolean
): AdminAuthFailure | null {
  const configured = configuredPasscode?.trim() ?? '';
  if (!configured) {
    return isProduction ? 'NOT_CONFIGURED' : null;
  }

  const provided = (providedPasscode ?? '').trim();
  if (!provided) return 'INVALID';

  return crypto.timingSafeEqual(sha256Digest(provided), sha256Digest(configured))
    ? null
    : 'INVALID';
}

