const STORAGE_KEY = 'aegis_admin_passcode';

export function getStoredAdminPasscode(): string {
  try {
    return window.sessionStorage.getItem(STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredAdminPasscode(passcode: string): void {
  try {
    if (passcode.trim()) {
      window.sessionStorage.setItem(STORAGE_KEY, passcode.trim());
    } else {
      window.sessionStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function buildAdminHeaders(explicitPasscode?: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const code = (explicitPasscode ?? getStoredAdminPasscode()).trim();
  if (code) {
    headers['x-admin-passcode'] = code;
  }
  return headers;
}
