#!/usr/bin/env node
/**
 * Applies db/schema.sql to the database in DATABASE_URL.
 *
 *   npm run db:migrate
 *
 * Every statement in the schema is idempotent, so this is safe to re-run. It
 * reads DATABASE_URL from the environment, falling back to .env.local / .env.
 */

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

if (!process.env.DATABASE_URL) {
  for (const file of ['.env.local', '.env']) {
    const path = join(root, file);
    if (existsSync(path)) {
      process.loadEnvFile(path);
      if (process.env.DATABASE_URL) break;
    }
  }
}

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set (environment, .env.local or .env).');
  process.exit(1);
}

const schema = readFileSync(join(root, 'db', 'schema.sql'), 'utf8');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });

try {
  await client.connect();
  await client.query(schema);
  const { rows } = await client.query(
    `select table_name from information_schema.tables where table_schema = current_schema() and table_name = any($1) order by table_name`,
    [['leads', 'crm_contacts', 'system_state', 'rate_limits', 'form_nonces', 'legacy_archive']],
  );
  console.log(`Schema applied. Tables present: ${rows.map((r) => r.table_name).join(', ')}`);
} catch (err) {
  console.error('Migration failed:', err.message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
