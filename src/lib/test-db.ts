/**
 * Test-only: an in-process Postgres (PGlite) loaded with db/schema.sql and
 * installed as the app's database, so the stores run their real SQL in unit
 * tests without a server. Set TEST_DATABASE_URL to run them against a real
 * scratch Postgres instead. Never imported by application code.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { closeDb, getDb, setDatabase, type Database, type Queryable } from './db';

const TABLES = ['leads', 'crm_contacts', 'system_state', 'rate_limits', 'form_nonces', 'legacy_archive'];

export async function useTestDatabase(): Promise<{ db: Database; close: () => Promise<void> }> {
  const schema = readFileSync(join(process.cwd(), 'db', 'schema.sql'), 'utf8');

  // TEST_DATABASE_URL=postgres://... runs the same tests through the real driver
  // and pool against a scratch database. Its tables are emptied first.
  if (process.env.TEST_DATABASE_URL) {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    setDatabase(null);
    const real = getDb();
    await real.query(schema);
    await real.query(`truncate ${TABLES.join(', ')}`);
    return { db: real, close: closeDb };
  }

  const pg = new PGlite();
  await pg.exec(schema);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wrap = (runner: { query: (text: string, params?: any[]) => Promise<{ rows: unknown[]; affectedRows?: number }> }): Queryable => ({
    async query(text, params) {
      const r = await runner.query(text, params as unknown[]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { rows: r.rows as any[], rowCount: r.affectedRows ?? 0 };
    },
  });

  const db: Database = {
    ...wrap(pg),
    tx: (fn) => pg.transaction((t) => fn(wrap(t))) as ReturnType<Database['tx']>,
  } as Database;

  setDatabase(db);
  return {
    db,
    close: async () => {
      setDatabase(null);
      await pg.close();
    },
  };
}
