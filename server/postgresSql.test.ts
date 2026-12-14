import assert from 'node:assert/strict';
import test from 'node:test';
import { translateSql } from './postgresSql.ts';

test('translates positional SQLite placeholders to PostgreSQL parameters', () => {
  assert.equal(
    translateSql('SELECT * FROM scan_logs WHERE status = ? AND id > ? LIMIT ?'),
    'SELECT * FROM scan_logs WHERE status = $1 AND id > $2 LIMIT $3'
  );
});

test('does not replace question marks inside quoted values', () => {
  assert.equal(
    translateSql("SELECT * FROM notes WHERE note = 'is this okay?' AND id = ?"),
    "SELECT * FROM notes WHERE note = 'is this okay?' AND id = $1"
  );
});

test('translates INSERT OR IGNORE to PostgreSQL conflict handling', () => {
  assert.equal(
    translateSql('INSERT OR IGNORE INTO model_versions (version) VALUES (?)'),
    'INSERT INTO model_versions (version) VALUES ($1) ON CONFLICT DO NOTHING'
  );
});

test('preserves existing PostgreSQL ON CONFLICT clauses', () => {
  assert.equal(
    translateSql('INSERT OR IGNORE INTO model_versions (version) VALUES (?) ON CONFLICT(version) DO UPDATE SET version = excluded.version'),
    'INSERT INTO model_versions (version) VALUES ($1) ON CONFLICT(version) DO UPDATE SET version = excluded.version'
  );
});
