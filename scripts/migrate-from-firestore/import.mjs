#!/usr/bin/env node
/**
 * Step 2 of the move off Firebase: load the exported JSON into Postgres.
 *
 *   node scripts/migrate-from-firestore/import.mjs --file firestore-export.json [--dry-run] [--overwrite]
 *
 * Reads DATABASE_URL from the environment (or .env.local / .env at the repo
 * root). Applies db/schema.sql first, then writes everything in one
 * transaction: either the whole export lands or none of it does.
 *
 * Ids are preserved. Rows that already exist are left untouched unless
 * --overwrite is given, so re-running it is safe.
 */

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { planImport, summarize, writePlan } from './lib.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { values: args } = parseArgs({
  options: {
    file: { type: 'string', default: 'firestore-export.json' },
    'dry-run': { type: 'boolean', default: false },
    overwrite: { type: 'boolean', default: false },
  },
});

const exported = JSON.parse(readFileSync(resolve(args.file), 'utf8'));
if (!Array.isArray(exported.docs)) {
  console.error(`${args.file} does not look like an export (no "docs" array).`);
  process.exit(1);
}
const plan = planImport(exported.docs, exported.exportedAt);

console.log(`Export of ${exported.projectId ?? 'unknown project'} taken ${exported.exportedAt ?? 'at an unknown time'}: ${exported.docs.length} documents`);
for (const { table, count } of summarize(plan)) console.log(`  ${table}: ${count}`);

if (args['dry-run']) {
  console.log('\nDry run: nothing written.');
  process.exit(0);
}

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
  console.error('\nDATABASE_URL is not set (environment, .env.local or .env).');
  process.exit(1);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
try {
  await client.connect();
  await client.query(readFileSync(join(root, 'db', 'schema.sql'), 'utf8'));
  await client.query('begin');
  const written = await writePlan((text, params) => client.query(text, params), plan, { overwrite: args.overwrite });
  await client.query('commit');

  console.log(`\nWritten${args.overwrite ? ' (existing rows replaced)' : ' (existing rows left as they were)'}:`);
  for (const [table, n] of Object.entries(written)) console.log(`  ${table}: ${n}`);

  const totals = await client.query(
    `select (select count(*)::int from leads) as leads, (select count(*)::int from crm_contacts) as crm_contacts,
            (select count(*)::int from system_state) as system_state, (select count(*)::int from legacy_archive) as legacy_archive`,
  );
  console.log('\nNow in the database:');
  for (const [table, n] of Object.entries(totals.rows[0])) console.log(`  ${table}: ${n}`);
} catch (err) {
  await client.query('rollback').catch(() => undefined);
  console.error('\nImport failed, nothing was written:', err.message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
