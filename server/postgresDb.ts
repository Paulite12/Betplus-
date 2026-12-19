import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, type PoolClient, type QueryResult } from 'pg';
import { translateSql } from './postgresSql';

type TransactionContext = { client: PoolClient | null; depth: number };
type RunResult = { lastInsertRowid: number | string | null; changes: number };

export const FREE_TIER_DB_LIMIT_BYTES = 500 * 1024 * 1024; // Supabase free project 500 MB database cap
export const FREE_TIER_STORAGE_WARN_RATIO = 0.7;

let pool: Pool | null = null;

export function isPostgresConfigured(): boolean {
  return Boolean(process.env.SUPABASE_DB_URL || process.env.DATABASE_URL);
}

export function resolvePostgresSslConfig(): {
  rejectUnauthorized: boolean;
  ca?: string;
} {
  const caRaw = process.env.PGSSL_CA?.trim();
  let ca: string | undefined;
  if (caRaw) {
    if (caRaw.includes('BEGIN CERTIFICATE')) {
      ca = caRaw.replace(/\\n/g, '\n');
    } else if (fs.existsSync(caRaw)) {
      ca = fs.readFileSync(caRaw, 'utf8');
    }
  }
  const rejectUnauthorized = ca
    ? process.env.PGSSL_REJECT_UNAUTHORIZED !== 'false'
    : process.env.PGSSL_REJECT_UNAUTHORIZED === 'true';
  return ca ? { ca, rejectUnauthorized } : { rejectUnauthorized };
}

function getPool(): Pool {
  if (pool) return pool;
  const connectionString = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('Missing SUPABASE_DB_URL (Supabase session-pooler connection string) or DATABASE_URL.');
  }

  pool = new Pool({
    connectionString,
    ssl: resolvePostgresSslConfig(),
    max: Number(process.env.DB_POOL_MAX || 5),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 12_000,
    statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS || 20_000),
    keepAlive: true,
    application_name: 'betpulse-api',
  });

  pool.on('error', (error) => {
    console.error('[postgres] idle client error:', error.message);
  });

  return pool;
}

const transactionStorage = new AsyncLocalStorage<TransactionContext>();

async function execute(
  sql: string,
  params: unknown[] = []
): Promise<QueryResult> {
  const context = transactionStorage.getStore();
  const client = context?.client;
  if (client) return client.query(translateSql(sql), params);
  return getPool().query(translateSql(sql), params);
}

export const postgresDb = {
  prepare(sql: string) {
    return {
      async all(...params: unknown[]): Promise<Record<string, unknown>[]> {
        const result = await execute(sql, params);
        return result.rows;
      },
      async get(...params: unknown[]): Promise<Record<string, unknown> | undefined> {
        const result = await execute(sql, params);
        return result.rows[0];
      },
      async run(...params: unknown[]): Promise<RunResult> {
        const result = await execute(sql, params);
        const id = result.rows[0]?.id;
        return {
          lastInsertRowid: typeof id === 'number' || typeof id === 'string' ? id : null,
          changes: result.rowCount ?? 0,
        };
      },
    };
  },
  async exec(sql: string): Promise<void> {
    await execute(sql);
  },
  async queryRaw(sql: string, params: unknown[] = []): Promise<QueryResult> {
    return getPool().query(sql, params);
  },
  async withAdvisoryLock<T>(lockKey: number, work: () => Promise<T>): Promise<T> {
    const existing = transactionStorage.getStore();
    if (existing?.client) {
      await existing.client.query('SELECT pg_advisory_lock($1)', [lockKey]);
      try {
        return await work();
      } finally {
        await existing.client.query('SELECT pg_advisory_unlock($1)', [lockKey]).catch(() => undefined);
      }
    }
    const client = await getPool().connect();
    try {
      await client.query('SELECT pg_advisory_lock($1)', [lockKey]);
      try {
        return await work();
      } finally {
        await client.query('SELECT pg_advisory_unlock($1)', [lockKey]).catch(() => undefined);
      }
    } finally {
      client.release();
    }
  },
  async getStorageStats(): Promise<{
    bytesUsed: number;
    mbUsed: number;
    limitMb: number;
    usageRatio: number;
    capacityWarning: boolean;
  }> {
    const row = await this.prepare(
      'SELECT pg_database_size(current_database()) AS bytes_used'
    ).get() as { bytes_used?: string | number } | undefined;
    const bytesUsed = Number(row?.bytes_used ?? 0);
    const usageRatio = bytesUsed / FREE_TIER_DB_LIMIT_BYTES;
    return {
      bytesUsed,
      mbUsed: Number((bytesUsed / (1024 * 1024)).toFixed(2)),
      limitMb: Math.round(FREE_TIER_DB_LIMIT_BYTES / (1024 * 1024)),
      usageRatio: Number(usageRatio.toFixed(4)),
      capacityWarning: usageRatio >= FREE_TIER_STORAGE_WARN_RATIO,
    };
  },
  async transaction<T>(work: () => Promise<T>): Promise<T> {
    const existing = transactionStorage.getStore();
    if (existing?.client) {
      const client = existing.client;
      const nextDepth = existing.depth + 1;
      const savepoint = `betpulse_sp_${nextDepth}`;
      await client.query(`SAVEPOINT ${savepoint}`);
      existing.depth = nextDepth;
      try {
        const result = await work();
        await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (error) {
        await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`).catch(() => undefined);
        await client.query(`RELEASE SAVEPOINT ${savepoint}`).catch(() => undefined);
        throw error;
      } finally {
        existing.depth = nextDepth - 1;
      }
    }

    const client = await getPool().connect();
    const context: TransactionContext = { client, depth: 0 };
    return transactionStorage.run(context, async () => {
      try {
        await client.query('BEGIN');
        const result = await work();
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        context.client = null;
        client.release();
      }
    });
  },
  async close(): Promise<void> {
    if (pool) {
      await pool.end();
      pool = null;
    }
  },
};

