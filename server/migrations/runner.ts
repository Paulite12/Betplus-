import { isPostgresConfigured, postgresDb as db } from '../postgresDb';
import { ensureDurableJobsSchema } from '../jobs/jobQueue';
import { ensureStage3SchemaAndSeed, rollbackStage3Migration } from './stage3Collection';
import { ensureStage4SchemaAndMigrate, rollbackStage4Migration } from './stage4BetBuilder';
import {
  ALL_PUBLIC_TABLES,
  AUTO_BOOKING_CODES_MIGRATION_VERSION,
  BASELINE_MIGRATION_VERSION,
  STAGE4_COMPLETE_MIGRATION_VERSION,
  STAGE4_COMPLETE_ROLLBACK_STATEMENTS,
  ensureBaselineCoreSchema,
  ensureStage4CompleteUpgrade,
  getMigrationCatalog,
} from './stage4CompleteUpgrade';

import {
  RATINGS_STORE_MIGRATION_VERSION,
  ensureRatingsSchema,
} from './ratingsStore';

export const FRESH_DB_MIGRATION_ORDER = [
  'baseline_core_schema',
  'durable_jobs_schema',
  'stage3_collection_schema',
  'stage4_bet_builder_schema',
  'entity_ratings_store_v1',
  'stage4_complete_upgrade_and_rls',
] as const;

const MIGRATION_ADVISORY_LOCK_KEY = 48192041;

export interface MigrationStatusReport {
  configured: boolean;
  appliedVersions: Array<{ version: string; description: string; appliedAt: string }>;
  pendingVersions: string[];
  missingTables: string[];
  rlsUnprotectedTables: string[];
  storage?: {
    bytesUsed: number;
    mbUsed: number;
    limitMb: number;
    usageRatio: number;
    capacityWarning: boolean;
  };
}

export async function runAllMigrationsWithLock(): Promise<MigrationStatusReport> {
  if (!isPostgresConfigured()) {
    return {
      configured: false,
      appliedVersions: [],
      pendingVersions: [],
      missingTables: [...ALL_PUBLIC_TABLES],
      rlsUnprotectedTables: [...ALL_PUBLIC_TABLES],
    };
  }

  await db.withAdvisoryLock(MIGRATION_ADVISORY_LOCK_KEY, async () => {
    // Strict fresh-database dependency order:
    // 1. Core baseline tables (no ALTERs on Stage 3/4 tables)
    // 2. Durable jobs / approvals / diagnostics tables
    // 3. Stage 3 collection tables + seeds
    // 4. Stage 4 bet builder tables + seeds (creates betpulse_tickets, model_validation_registry)
    // 5. Stage 4 Complete ALTER extensions, safety plane, auto-booking migration, and RLS across ALL tables
    await ensureBaselineCoreSchema();
    await ensureDurableJobsSchema();
    await ensureStage3SchemaAndSeed();
    await ensureStage4SchemaAndMigrate();
    await ensureRatingsSchema();
    await ensureStage4CompleteUpgrade();
  });

  return inspectSchemaAndRlsStatus();
}

export async function rollbackLatestStageMigration(
  target: 'stage4_complete' | 'stage4' | 'stage3' = 'stage4_complete'
): Promise<void> {
  if (!isPostgresConfigured()) return;
  await db.withAdvisoryLock(MIGRATION_ADVISORY_LOCK_KEY, async () => {
    if (target === 'stage4_complete') {
      for (const stmt of STAGE4_COMPLETE_ROLLBACK_STATEMENTS) {
        await db.exec(stmt);
      }
    } else if (target === 'stage4') {
      await rollbackStage4Migration();
    } else if (target === 'stage3') {
      await rollbackStage3Migration();
    }
  });
}

export async function inspectSchemaAndRlsStatus(): Promise<MigrationStatusReport> {
  if (!isPostgresConfigured()) {
    return {
      configured: false,
      appliedVersions: [],
      pendingVersions: [
        BASELINE_MIGRATION_VERSION,
        STAGE4_COMPLETE_MIGRATION_VERSION,
        AUTO_BOOKING_CODES_MIGRATION_VERSION,
        RATINGS_STORE_MIGRATION_VERSION,
      ],
      missingTables: [...ALL_PUBLIC_TABLES],
      rlsUnprotectedTables: [...ALL_PUBLIC_TABLES],
    };
  }

  const appliedRows = (await db
    .prepare('SELECT version, description, applied_at FROM schema_migrations ORDER BY applied_at ASC')
    .all()
    .catch(() => [])) as Array<{ version: string; description: string; applied_at: string }>;

  const appliedSet = new Set(appliedRows.map((r) => r.version));
  const catalog = await getMigrationCatalog();
  const pendingVersions = catalog.map((m) => m.version).filter((v) => !appliedSet.has(v));

  const pgTables = (await db
    .prepare(`SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public'`)
    .all()) as Array<{ tablename: string; rowsecurity: boolean }>;
  const tableMap = new Map(pgTables.map((t) => [t.tablename, Boolean(t.rowsecurity)]));

  const missingTables: string[] = [];
  const rlsUnprotectedTables: string[] = [];
  for (const t of ALL_PUBLIC_TABLES) {
    if (!tableMap.has(t)) {
      missingTables.push(t);
    } else if (!tableMap.get(t)) {
      rlsUnprotectedTables.push(t);
    }
  }

  const storage = await db.getStorageStats().catch(() => undefined);

  return {
    configured: true,
    appliedVersions: appliedRows.map((r) => ({
      version: String(r.version),
      description: String(r.description),
      appliedAt: String(r.applied_at),
    })),
    pendingVersions,
    missingTables,
    rlsUnprotectedTables,
    storage,
  };
}
