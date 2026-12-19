import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_PUBLIC_TABLES,
  BASELINE_UP_STATEMENTS,
  STAGE4_COMPLETE_ROLLBACK_STATEMENTS,
  STAGE4_COMPLETE_UP_STATEMENTS,
  buildRlsHardeningStatements,
} from './stage4CompleteUpgrade';
import { resolvePostgresSslConfig } from '../postgresDb';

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
