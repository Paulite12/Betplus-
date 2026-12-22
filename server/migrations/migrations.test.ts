import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_PUBLIC_TABLES,
  AUTO_BOOKING_CODES_MIGRATION_VERSION,
  BASELINE_UP_STATEMENTS,
  STAGE4_COMPLETE_ROLLBACK_STATEMENTS,
  STAGE4_COMPLETE_UP_STATEMENTS,
  buildRlsHardeningStatements,
  getMigrationCatalog,
} from './stage4CompleteUpgrade';
import { STAGE3_UP_STATEMENTS } from './stage3Collection';
import { STAGE4_UP_STATEMENTS } from './stage4BetBuilder';
import { RATINGS_STORE_UP_STATEMENTS } from './ratingsStore';
import { FRESH_DB_MIGRATION_ORDER } from './runner';
import { resolvePostgresSslConfig } from '../postgresDb';

const DURABLE_JOBS_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS background_jobs (id TEXT PRIMARY KEY)`,
  `CREATE TABLE IF NOT EXISTS sportybet_approvals (date_key TEXT NOT NULL, prediction_id TEXT NOT NULL, PRIMARY KEY (date_key, prediction_id))`,
  `CREATE TABLE IF NOT EXISTS scan_diagnostics (date_key TEXT PRIMARY KEY)`,
];

/**
 * Simulates a fresh empty PostgreSQL database enforcing table-existence ordering:
 * throws if any ALTER TABLE, CREATE INDEX, CREATE TRIGGER, INSERT, UPDATE, or DELETE
 * references a table not yet created by an earlier CREATE TABLE statement.
 */
function simulateFreshPostgresBoot(statements: string[]): {
  createdTables: Set<string>;
  rlsEnabledTables: Set<string>;
  restrictivePolicyTables: Set<string>;
} {
  const createdTables = new Set<string>();
  const rlsEnabledTables = new Set<string>();
  const restrictivePolicyTables = new Set<string>();

  for (const raw of statements) {
    const stmt = raw.replace(/\s+/g, ' ').trim();

    const createTableMatch = stmt.match(/^CREATE TABLE(?:\s+IF NOT EXISTS)?\s+(?:public\.)?([a-z_][a-z0-9_]*)/i);
    if (createTableMatch) {
      createdTables.add(createTableMatch[1].toLowerCase());
      continue;
    }

    const rlsMatch = stmt.match(/^ALTER TABLE(?:\s+IF EXISTS)?\s+(?:public\.)?([a-z_][a-z0-9_]*)\s+ENABLE ROW LEVEL SECURITY/i);
    if (rlsMatch) {
      const tbl = rlsMatch[1].toLowerCase();
      assert.ok(createdTables.has(tbl), `RLS enabled before table "${tbl}" was created!`);
      rlsEnabledTables.add(tbl);
      continue;
    }

    const alterMatch = stmt.match(/^ALTER TABLE(?:\s+IF EXISTS)?\s+(?:public\.)?([a-z_][a-z0-9_]*)/i);
    if (alterMatch) {
      const tbl = alterMatch[1].toLowerCase();
      assert.ok(createdTables.has(tbl), `ALTER TABLE executed before table "${tbl}" was created!`);
      continue;
    }

    const indexMatch = stmt.match(/^CREATE (?:UNIQUE )?INDEX(?:\s+IF NOT EXISTS)?\s+[a-z_][a-z0-9_]*\s+ON\s+(?:public\.)?([a-z_][a-z0-9_]*)/i);
    if (indexMatch) {
      const tbl = indexMatch[1].toLowerCase();
      assert.ok(createdTables.has(tbl), `CREATE INDEX executed before table "${tbl}" was created!`);
      continue;
    }

    const triggerMatch = stmt.match(/^CREATE TRIGGER\s+[a-z_][a-z0-9_]*\s+(?:BEFORE|AFTER)\s+.+?\s+ON\s+(?:public\.)?([a-z_][a-z0-9_]*)/i);
    if (triggerMatch) {
      const tbl = triggerMatch[1].toLowerCase();
      assert.ok(createdTables.has(tbl), `CREATE TRIGGER executed before table "${tbl}" was created!`);
      continue;
    }

    const dropTriggerMatch = stmt.match(/^DROP TRIGGER IF EXISTS\s+[a-z_][a-z0-9_]*\s+ON\s+(?:public\.)?([a-z_][a-z0-9_]*)/i);
    if (dropTriggerMatch) {
      const tbl = dropTriggerMatch[1].toLowerCase();
      assert.ok(createdTables.has(tbl), `DROP TRIGGER executed before table "${tbl}" was created!`);
      continue;
    }

    const policyDoMatch = stmt.match(/CREATE POLICY\s+deny_anon_all_([a-z_][a-z0-9_]*)\s+ON\s+public\.([a-z_][a-z0-9_]*)\s+AS RESTRICTIVE.*USING \(false\)/i);
    if (policyDoMatch) {
      const tbl = policyDoMatch[2].toLowerCase();
      assert.ok(createdTables.has(tbl), `CREATE POLICY executed before table "${tbl}" was created!`);
      restrictivePolicyTables.add(tbl);
      continue;
    }

    const dmlMatch = stmt.match(/^(?:UPDATE|INSERT INTO|DELETE FROM)\s+(?:public\.)?([a-z_][a-z0-9_]*)/i);
    if (dmlMatch) {
      const tbl = dmlMatch[1].toLowerCase();
      assert.ok(createdTables.has(tbl), `DML executed before table "${tbl}" was created!`);
    }
  }

  return { createdTables, rlsEnabledTables, restrictivePolicyTables };
}

test('baseline and stage4-complete migrations use idempotent IF NOT EXISTS guards', () => {
  for (const stmt of BASELINE_UP_STATEMENTS) {
    assert.match(
      stmt,
      /(CREATE TABLE IF NOT EXISTS|CREATE INDEX IF NOT EXISTS|CREATE UNIQUE INDEX IF NOT EXISTS)/i,
      `Baseline statement must be idempotent: ${stmt.slice(0, 60)}`
    );
  }
  for (const stmt of STAGE4_COMPLETE_UP_STATEMENTS) {
    assert.match(
      stmt,
      /(CREATE TABLE IF NOT EXISTS|CREATE INDEX IF NOT EXISTS|ADD COLUMN IF NOT EXISTS|CREATE OR REPLACE FUNCTION|DROP TRIGGER IF EXISTS|CREATE TRIGGER)/i,
      `Upgrade statement must be idempotent: ${stmt.slice(0, 60)}`
    );
  }
  assert.ok(STAGE4_COMPLETE_ROLLBACK_STATEMENTS.length >= 9);
});

test('fresh PostgreSQL boot order creates all tables before ALTER/INDEX/TRIGGER/RLS and fails under the old order', async () => {
  assert.deepEqual(FRESH_DB_MIGRATION_ORDER, [
    'baseline_core_schema',
    'durable_jobs_schema',
    'stage3_collection_schema',
    'stage4_bet_builder_schema',
    'entity_ratings_store_v1',
    'stage4_complete_upgrade_and_rls',
  ]);

  // Prove the old order (Stage 4 Complete before Stage 4) throws on betpulse_tickets
  assert.throws(
    () =>
      simulateFreshPostgresBoot([
        ...BASELINE_UP_STATEMENTS,
        ...STAGE4_COMPLETE_UP_STATEMENTS,
        ...DURABLE_JOBS_STATEMENTS,
        ...STAGE3_UP_STATEMENTS,
        ...STAGE4_UP_STATEMENTS,
      ]),
    /betpulse_tickets/i,
    'Old migration order must fail on fresh DB before Stage 4 creates betpulse_tickets'
  );

  // Verify the corrected fresh-DB boot order + RLS succeeds cleanly
  const orderedStatements = [
    ...BASELINE_UP_STATEMENTS,
    ...DURABLE_JOBS_STATEMENTS,
    ...STAGE3_UP_STATEMENTS,
    ...STAGE4_UP_STATEMENTS,
    ...RATINGS_STORE_UP_STATEMENTS,
    ...STAGE4_COMPLETE_UP_STATEMENTS,
    ...buildRlsHardeningStatements(ALL_PUBLIC_TABLES),
  ];
  const pass1 = simulateFreshPostgresBoot(orderedStatements);
  for (const table of ALL_PUBLIC_TABLES) {
    assert.ok(pass1.createdTables.has(table), `Fresh boot missing table "${table}"`);
    assert.ok(pass1.rlsEnabledTables.has(table), `Fresh boot missing RLS enable for "${table}"`);
    assert.ok(pass1.restrictivePolicyTables.has(table), `Fresh boot missing restrictive policy for "${table}"`);
  }

  // Re-running the full ordered sequence twice must stay 100% clean/idempotent
  const pass2 = simulateFreshPostgresBoot([...orderedStatements, ...orderedStatements]);
  assert.equal(pass2.createdTables.size, pass1.createdTables.size);

  // Verify dedicated auto_booking_codes_enabled migration is registered in catalog
  const catalog = await getMigrationCatalog();
  const autoMig = catalog.find((m) => m.version === AUTO_BOOKING_CODES_MIGRATION_VERSION);
  assert.ok(autoMig, 'Missing dedicated AUTO_BOOKING_CODES_MIGRATION_VERSION in migration catalog');
  assert.ok(autoMig.upStatements.some((s) => /auto_booking_codes_enabled\s*=\s*1/i.test(s)));
});

test('RLS hardening covers every registered public table with restrictive anon/authenticated denial', () => {
  const stmts = buildRlsHardeningStatements(ALL_PUBLIC_TABLES);
  for (const table of ALL_PUBLIC_TABLES) {
    assert.ok(
      stmts.some((s) => s.includes(`ALTER TABLE IF EXISTS public.${table} ENABLE ROW LEVEL SECURITY`)),
      `Missing RLS enable statement for ${table}`
    );
    assert.ok(
      stmts.some((s) => s.includes(`deny_anon_all_${table}`) && s.includes('USING (false)')),
      `Missing restrictive anon/authenticated deny policy for ${table}`
    );
  }
});

test('resolvePostgresSslConfig supports inline PGSSL_CA PEM and strict default verification', () => {
  const prevCa = process.env.PGSSL_CA;
  const prevRej = process.env.PGSSL_REJECT_UNAUTHORIZED;
  try {
    process.env.PGSSL_CA = '-----BEGIN CERTIFICATE-----\\nFAKECERT\\n-----END CERTIFICATE-----';
    delete process.env.PGSSL_REJECT_UNAUTHORIZED;
    const cfg = resolvePostgresSslConfig();
    assert.equal(cfg.rejectUnauthorized, true);
    assert.ok(cfg.ca?.includes('BEGIN CERTIFICATE'));
    assert.ok(cfg.ca?.includes('\nFAKECERT\n'));
  } finally {
    if (prevCa === undefined) delete process.env.PGSSL_CA;
    else process.env.PGSSL_CA = prevCa;
    if (prevRej === undefined) delete process.env.PGSSL_REJECT_UNAUTHORIZED;
    else process.env.PGSSL_REJECT_UNAUTHORIZED = prevRej;
  }
});
