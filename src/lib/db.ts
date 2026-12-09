/**
 * Postgres access (server only).
 *
 * One connection string, DATABASE_URL. On a serverless host use the provider's
 * pooled connection string (Neon: the "-pooler" host) so short-lived function
 * instances do not exhaust the database's connection limit.
 *
 * The schema lives in db/schema.sql and is applied with `npm run db:migrate`.
 *
 * Everything goes through the small `Database` interface below so the stores
 * can be exercised against an in-process Postgres in the unit tests
 * (`setDatabase`, see src/lib/test-db.ts).
 */

import { Pool } from 'pg';

export interface QueryResult<T> {
  rows: T[];
  /** Rows affected by an INSERT / UPDATE / DELETE. */
  rowCount: number;
}

export interface Queryable {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query<T = any>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface Database extends Queryable {
  /** Runs `fn` inside one transaction; rolls back when it throws. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
}

const globalForDb = globalThis as unknown as { __kfPool?: Pool; __kfDatabase?: Database };

function pool(): Pool {
  if (!globalForDb.__kfPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL is not set');
    globalForDb.__kfPool = new Pool({
      connectionString,
      // Each serverless instance handles few requests at once; keep the footprint small.
      max: Number(process.env.DATABASE_POOL_MAX ?? 5),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 5_000,
    });
    // An idle client dropping its connection must not crash the process.
    globalForDb.__kfPool.on('error', (err) => console.error('postgres pool error:', err.message));
  }
  return globalForDb.__kfPool;
}

const pgDatabase: Database = {
  async query(text, params) {
    const r = await pool().query(text, params as unknown[]);
    return { rows: r.rows, rowCount: r.rowCount ?? 0 };
  },
  async tx(fn) {
    const client = await pool().connect();
    try {
      await client.query('begin');
      const out = await fn({
        async query(text, params) {
          const r = await client.query(text, params as unknown[]);
          return { rows: r.rows, rowCount: r.rowCount ?? 0 };
        },
      });
      await client.query('commit');
      return out;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  },
};

export function getDb(): Database {
  return globalForDb.__kfDatabase ?? pgDatabase;
}

/** Test hook: swap in another implementation (pass null to restore the pool). */
export function setDatabase(db: Database | null) {
  globalForDb.__kfDatabase = db ?? undefined;
}

/** Closes the pool (scripts and tests; a server never needs to). */
export async function closeDb() {
  const p = globalForDb.__kfPool;
  globalForDb.__kfPool = undefined;
  await p?.end();
}
