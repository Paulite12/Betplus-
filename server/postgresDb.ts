import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, type PoolClient, type QueryResult } from 'pg';
import { translateSql } from './postgresSql';

type TransactionContext = { client: PoolClient | null; depth: number };
type RunResult = { lastInsertRowid: number | string | null; changes: number };

let pool: Pool | null = null;

export function isPostgresConfigured(): boolean {
  return Boolean(process.env.SUPABASE_DB_URL || process.env.DATABASE_URL);
}

function getPool(): Pool {
  if (pool) return pool;
  const connectionString = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('Missing SUPABASE_DB_URL (Supabase session-pooler connection string) or DATABASE_URL.');
  }

  pool = new Pool({
    connectionString,
    ssl: { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED === 'true' },
    max: Number(process.env.DB_POOL_MAX || 5),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 12_000,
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
