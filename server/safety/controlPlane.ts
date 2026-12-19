import { isPostgresConfigured, postgresDb as db } from '../postgresDb';

export type FeatureFlagName =
  | 'auto_desk_enabled'
  | 'auto_booking_codes_enabled'
  | 'public_tickets_enabled'
  | 'refresh_enabled';

export type CircuitBreakerName =
  | 'sportybet_api'
  | 'source_scraper'
  | 'results_verifier'
  | 'ticket_engine';

export type CircuitBreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface SafetyControlsState {
  killSwitchActive: boolean;
  killSwitchReason: string;
  flags: Record<FeatureFlagName, boolean>;
  updatedAt: string;
}

export interface CircuitBreakerRecord {
  name: CircuitBreakerName;
  state: CircuitBreakerState;
  failureCount: number;
  failureThreshold: number;
  openedAt: string | null;
  cooldownUntil: string | null;
  lastError: string | null;
  autoPaused: boolean;
  updatedAt: string;
}

export interface SafetyAuditEntry {
  id: number;
  eventType: string;
  actor: string;
  reason: string;
  details: Record<string, unknown>;
  createdAt: string;
}

const DEFAULT_THRESHOLD_BY_BREAKER: Record<CircuitBreakerName, number> = {
  sportybet_api: 3,
  source_scraper: 4,
  results_verifier: 4,
  ticket_engine: 3,
};

const COOLDOWN_MS_BY_BREAKER: Record<CircuitBreakerName, number> = {
  sportybet_api: 15 * 60_000,
  source_scraper: 10 * 60_000,
  results_verifier: 10 * 60_000,
  ticket_engine: 5 * 60_000,
};

// In-memory state fallback (and short TTL cache) when PostgreSQL is not configured (e.g. unit tests)
let memoryControls: SafetyControlsState = {
  killSwitchActive: false,
  killSwitchReason: '',
  flags: {
    auto_desk_enabled: true,
    auto_booking_codes_enabled: true,
    public_tickets_enabled: true,
    refresh_enabled: true,
  },
  updatedAt: new Date().toISOString(),
};

const memoryBreakers = new Map<CircuitBreakerName, CircuitBreakerRecord>();
const memoryAuditRing: SafetyAuditEntry[] = [];
let memoryAuditSeq = 1;

function defaultBreaker(name: CircuitBreakerName): CircuitBreakerRecord {
  return {
    name,
    state: 'CLOSED',
    failureCount: 0,
    failureThreshold: DEFAULT_THRESHOLD_BY_BREAKER[name],
    openedAt: null,
    cooldownUntil: null,
    lastError: null,
    autoPaused: false,
    updatedAt: new Date().toISOString(),
  };
}

export function resetMemorySafetyStateForTests(): void {
  memoryControls = {
    killSwitchActive: false,
    killSwitchReason: '',
    flags: {
      auto_desk_enabled: true,
      auto_booking_codes_enabled: true,
      public_tickets_enabled: true,
      refresh_enabled: true,
    },
    updatedAt: new Date().toISOString(),
  };
  memoryBreakers.clear();
  memoryAuditRing.length = 0;
  memoryAuditSeq = 1;
}

export async function recordAuditEvent(params: {
  eventType: string;
  actor: string;
  reason: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  const now = new Date().toISOString();
  const details = params.details ?? {};
  memoryAuditRing.unshift({
    id: memoryAuditSeq++,
    eventType: params.eventType,
    actor: params.actor,
    reason: params.reason,
    details,
    createdAt: now,
  });
  if (memoryAuditRing.length > 250) {
    memoryAuditRing.length = 250;
  }

  if (!isPostgresConfigured()) return;
  await db
    .prepare(
      `INSERT INTO safety_audit_logs (event_type, actor, reason, details_json, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(params.eventType, params.actor, params.reason, JSON.stringify(details), now)
    .catch((err) => {
      console.warn('[safety] audit write warning:', err instanceof Error ? err.message : String(err));
    });
}

export async function listRecentAuditEvents(limit = 50): Promise<SafetyAuditEntry[]> {
  if (!isPostgresConfigured()) {
    return memoryAuditRing.slice(0, limit);
  }
  const rows = (await db
    .prepare(`SELECT * FROM safety_audit_logs ORDER BY id DESC LIMIT ?`)
    .all(limit)
    .catch(() => [])) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: Number(r.id),
    eventType: String(r.event_type),
    actor: String(r.actor),
    reason: String(r.reason ?? ''),
    details: JSON.parse(String(r.details_json || '{}')),
    createdAt: String(r.created_at),
  }));
}

export async function getSafetyControls(): Promise<SafetyControlsState> {
  if (!isPostgresConfigured()) {
    return {
      ...memoryControls,
      flags: { ...memoryControls.flags },
    };
  }

  const row = (await db
    .prepare(`SELECT * FROM safety_controls WHERE id = 'global'`)
    .get()
    .catch(() => undefined)) as Record<string, unknown> | undefined;

  if (!row) {
    return {
      ...memoryControls,
      flags: { ...memoryControls.flags },
    };
  }

  const loaded: SafetyControlsState = {
    killSwitchActive: Number(row.kill_switch_active ?? 0) === 1,
    killSwitchReason: String(row.kill_switch_reason ?? ''),
    flags: {
      auto_desk_enabled: Number(row.auto_desk_enabled ?? 1) === 1,
      auto_booking_codes_enabled: Number(row.auto_booking_codes_enabled ?? 1) === 1,
      public_tickets_enabled: Number(row.public_tickets_enabled ?? 1) === 1,
      refresh_enabled: Number(row.refresh_enabled ?? 1) === 1,
    },
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };
  memoryControls = loaded;
  return { ...loaded, flags: { ...loaded.flags } };
}

export async function setKillSwitch(params: {
  active: boolean;
  reason: string;
  actor: string;
}): Promise<SafetyControlsState> {
  const now = new Date().toISOString();
  const current = await getSafetyControls();
  const next: SafetyControlsState = {
    ...current,
    killSwitchActive: params.active,
    killSwitchReason: params.active ? params.reason.trim() || 'Manual kill switch activated' : '',
    updatedAt: now,
  };
  memoryControls = next;

  if (isPostgresConfigured()) {
    await db
      .prepare(
        `INSERT INTO safety_controls (
          id, kill_switch_active, kill_switch_reason,
          auto_desk_enabled, auto_booking_codes_enabled, public_tickets_enabled, refresh_enabled, updated_at
        ) VALUES ('global', ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          kill_switch_active = excluded.kill_switch_active,
          kill_switch_reason = excluded.kill_switch_reason,
          updated_at = excluded.updated_at`
      )
      .run(
        next.killSwitchActive ? 1 : 0,
        next.killSwitchReason,
        next.flags.auto_desk_enabled ? 1 : 0,
        next.flags.auto_booking_codes_enabled ? 1 : 0,
        next.flags.public_tickets_enabled ? 1 : 0,
        next.flags.refresh_enabled ? 1 : 0,
        now
      );
  }

  await recordAuditEvent({
    eventType: params.active ? 'KILL_SWITCH_ENABLED' : 'KILL_SWITCH_DISABLED',
    actor: params.actor,
    reason: next.killSwitchReason || 'Kill switch deactivated',
    details: { active: params.active },
  });

  return next;
}

export async function updateFeatureFlags(params: {
  patch: Partial<Record<FeatureFlagName, boolean>>;
  actor: string;
  reason?: string;
}): Promise<SafetyControlsState> {
  const now = new Date().toISOString();
  const current = await getSafetyControls();
  const nextFlags: Record<FeatureFlagName, boolean> = {
    ...current.flags,
    ...params.patch,
  };
  const next: SafetyControlsState = {
    ...current,
    flags: nextFlags,
    updatedAt: now,
  };
  memoryControls = next;

  if (isPostgresConfigured()) {
    await db
      .prepare(
        `INSERT INTO safety_controls (
          id, kill_switch_active, kill_switch_reason,
          auto_desk_enabled, auto_booking_codes_enabled, public_tickets_enabled, refresh_enabled, updated_at
        ) VALUES ('global', ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          auto_desk_enabled = excluded.auto_desk_enabled,
          auto_booking_codes_enabled = excluded.auto_booking_codes_enabled,
          public_tickets_enabled = excluded.public_tickets_enabled,
          refresh_enabled = excluded.refresh_enabled,
          updated_at = excluded.updated_at`
      )
      .run(
        next.killSwitchActive ? 1 : 0,
        next.killSwitchReason,
        nextFlags.auto_desk_enabled ? 1 : 0,
        nextFlags.auto_booking_codes_enabled ? 1 : 0,
        nextFlags.public_tickets_enabled ? 1 : 0,
        nextFlags.refresh_enabled ? 1 : 0,
        now
      );
  }

  await recordAuditEvent({
    eventType: 'FEATURE_FLAGS_UPDATED',
    actor: params.actor,
    reason: params.reason ?? 'Updated safety feature flags',
    details: { patch: params.patch, resultingFlags: nextFlags },
  });

  return next;
}

export async function getCircuitBreaker(name: CircuitBreakerName): Promise<CircuitBreakerRecord> {
  if (!isPostgresConfigured()) {
    const existing = memoryBreakers.get(name) ?? defaultBreaker(name);
    if (
      existing.state === 'OPEN' &&
      existing.cooldownUntil &&
      Date.now() >= Date.parse(existing.cooldownUntil)
    ) {
      const halfOpen: CircuitBreakerRecord = {
        ...existing,
        state: 'HALF_OPEN',
        updatedAt: new Date().toISOString(),
      };
      memoryBreakers.set(name, halfOpen);
      return halfOpen;
    }
    return existing;
  }

  const row = (await db
    .prepare(`SELECT * FROM circuit_breakers WHERE name = ?`)
    .get(name)
    .catch(() => undefined)) as Record<string, unknown> | undefined;

  if (!row) {
    return defaultBreaker(name);
  }

  let rec: CircuitBreakerRecord = {
    name,
    state: (row.state as CircuitBreakerState) || 'CLOSED',
    failureCount: Number(row.failure_count ?? 0),
    failureThreshold: Number(row.failure_threshold ?? DEFAULT_THRESHOLD_BY_BREAKER[name]),
    openedAt: row.opened_at ? String(row.opened_at) : null,
    cooldownUntil: row.cooldown_until ? String(row.cooldown_until) : null,
    lastError: row.last_error ? String(row.last_error) : null,
    autoPaused: Number(row.auto_paused ?? 0) === 1,
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };

  if (
    rec.state === 'OPEN' &&
    rec.cooldownUntil &&
    Date.now() >= Date.parse(rec.cooldownUntil)
  ) {
    rec = {
      ...rec,
      state: 'HALF_OPEN',
      updatedAt: new Date().toISOString(),
    };
  }
  memoryBreakers.set(name, rec);
  return rec;
}

export async function listCircuitBreakers(): Promise<CircuitBreakerRecord[]> {
  const names: CircuitBreakerName[] = [
    'sportybet_api',
    'source_scraper',
    'results_verifier',
    'ticket_engine',
  ];
  return Promise.all(names.map((n) => getCircuitBreaker(n)));
}

async function persistBreaker(rec: CircuitBreakerRecord): Promise<void> {
  memoryBreakers.set(rec.name, rec);
  if (!isPostgresConfigured()) return;
  await db
    .prepare(
      `INSERT INTO circuit_breakers (
        name, state, failure_count, failure_threshold, opened_at, cooldown_until, last_error, auto_paused, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (name) DO UPDATE SET
        state = excluded.state,
        failure_count = excluded.failure_count,
        failure_threshold = excluded.failure_threshold,
        opened_at = excluded.opened_at,
        cooldown_until = excluded.cooldown_until,
        last_error = excluded.last_error,
        auto_paused = excluded.auto_paused,
        updated_at = excluded.updated_at`
    )
    .run(
      rec.name,
      rec.state,
      rec.failureCount,
      rec.failureThreshold,
      rec.openedAt,
      rec.cooldownUntil,
      rec.lastError,
      rec.autoPaused ? 1 : 0,
      rec.updatedAt
    );
}

export async function recordBreakerFailure(params: {
  name: CircuitBreakerName;
  errorMessage: string;
  forceTrip?: boolean;
}): Promise<CircuitBreakerRecord> {
  const current = await getCircuitBreaker(params.name);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nextCount = current.failureCount + 1;
  const shouldOpen = params.forceTrip || nextCount >= current.failureThreshold;
  const cooldownUntil = shouldOpen
    ? new Date(nowMs + COOLDOWN_MS_BY_BREAKER[params.name]).toISOString()
    : current.cooldownUntil;

  const updated: CircuitBreakerRecord = {
    ...current,
    state: shouldOpen ? 'OPEN' : current.state,
    failureCount: nextCount,
    openedAt: shouldOpen ? current.openedAt ?? nowIso : current.openedAt,
    cooldownUntil,
    lastError: params.errorMessage.slice(0, 500),
    autoPaused: shouldOpen ? true : current.autoPaused,
    updatedAt: nowIso,
  };
  await persistBreaker(updated);

  if (shouldOpen && current.state !== 'OPEN') {
    if (params.name === 'sportybet_api') {
      await updateFeatureFlags({
        patch: { auto_booking_codes_enabled: false },
        actor: 'system:circuit_breaker',
        reason: `Auto-paused booking codes after ${params.name} tripped: ${params.errorMessage}`,
      });
    }
    await recordAuditEvent({
      eventType: 'CIRCUIT_BREAKER_TRIPPED',
      actor: 'system:circuit_breaker',
      reason: `${params.name} tripped after ${nextCount} failures`,
      details: {
        breaker: params.name,
        error: params.errorMessage.slice(0, 300),
        cooldownUntil,
      },
    });
  }

  return updated;
}

export async function recordBreakerSuccess(name: CircuitBreakerName): Promise<CircuitBreakerRecord> {
  const current = await getCircuitBreaker(name);
  if (current.state === 'CLOSED' && current.failureCount === 0) return current;
  const nowIso = new Date().toISOString();
  const updated: CircuitBreakerRecord = {
    ...current,
    state: 'CLOSED',
    failureCount: 0,
    openedAt: null,
    cooldownUntil: null,
    lastError: null,
    autoPaused: false,
    updatedAt: nowIso,
  };
  await persistBreaker(updated);
  return updated;
}

export async function resetCircuitBreaker(params: {
  name: CircuitBreakerName;
  actor: string;
  reason?: string;
}): Promise<CircuitBreakerRecord> {
  const nowIso = new Date().toISOString();
  const reset: CircuitBreakerRecord = {
    ...defaultBreaker(params.name),
    updatedAt: nowIso,
  };
  await persistBreaker(reset);
  await recordAuditEvent({
    eventType: 'CIRCUIT_BREAKER_RESET',
    actor: params.actor,
    reason: params.reason ?? `Admin reset ${params.name}`,
    details: { breaker: params.name },
  });
  return reset;
}

export async function assertAutomationAllowed(
  operation: 'AUTO_DESK' | 'AUTO_BOOKING_CODES' | 'REFRESH' | 'PUBLIC_TICKETS'
): Promise<{
  allowed: boolean;
  reason?: string;
  safeMode: boolean;
}> {
  const controls = await getSafetyControls();
  if (controls.killSwitchActive) {
    return {
      allowed: false,
      reason: `Kill switch active: ${controls.killSwitchReason || 'Safe mode enabled'}`,
      safeMode: true,
    };
  }
  if (operation === 'AUTO_DESK' && !controls.flags.auto_desk_enabled) {
    return { allowed: false, reason: 'Feature flag auto_desk_enabled is OFF.', safeMode: true };
  }
  if (operation === 'AUTO_BOOKING_CODES') {
    if (!controls.flags.auto_booking_codes_enabled) {
      return {
        allowed: false,
        reason: 'Feature flag auto_booking_codes_enabled is OFF (SportyBet probe must be VERIFIED or enabled explicitly).',
        safeMode: false,
      };
    }
    const sbBreaker = await getCircuitBreaker('sportybet_api');
    if (sbBreaker.state === 'OPEN') {
      return {
        allowed: false,
        reason: `SportyBet circuit breaker is OPEN until ${sbBreaker.cooldownUntil}: ${sbBreaker.lastError ?? 'outage'}.`,
        safeMode: true,
      };
    }
  }
  if (operation === 'REFRESH' && !controls.flags.refresh_enabled) {
    return { allowed: false, reason: 'Feature flag refresh_enabled is OFF.', safeMode: true };
  }
  if (operation === 'PUBLIC_TICKETS' && !controls.flags.public_tickets_enabled) {
    return { allowed: false, reason: 'Feature flag public_tickets_enabled is OFF.', safeMode: true };
  }
  return { allowed: true, safeMode: false };
}
