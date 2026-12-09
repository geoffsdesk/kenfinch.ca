#!/usr/bin/env node
/**
 * Step 1 of the move off Firebase: copy every Firestore document to a JSON file.
 *
 *   cd scripts/migrate-from-firestore && npm install        (once; installs firebase-admin here only)
 *   node export.mjs --key ./serviceAccount.json [--project oakville-home-seller-success] [--out ../../firestore-export.json]
 *
 * --key is a service-account JSON key for the Firebase project (Firebase
 * console > Project settings > Service accounts > Generate new private key).
 * Without --key, Application Default Credentials are used.
 *
 * Read-only: it never writes to Firestore. The output file holds leads and
 * contacts; it is git-ignored. Delete it and the key when the move is done.
 */

import { writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { initializeApp, applicationDefault, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { exportTree, planImport, summarize } from './lib.mjs';

const { values: args } = parseArgs({
  options: {
    key: { type: 'string' },
    project: { type: 'string', default: 'oakville-home-seller-success' },
    out: { type: 'string', default: '../../firestore-export.json' },
  },
});

let db;
try {
  const credential = args.key ? cert(JSON.parse(readFileSync(resolve(args.key), 'utf8'))) : applicationDefault();
  initializeApp({ credential, projectId: args.project });
  db = getFirestore();
} catch (err) {
  console.error(`Could not load credentials${args.key ? ` from ${args.key}` : ''}: ${err.message}`);
  process.exit(1);
}

try {
  console.log(`Reading Firestore project ${args.project} ...`);
  const docs = await exportTree(await db.listCollections(), {
    onCollection: (path, n) => console.log(`  ${path}: ${n} document${n === 1 ? '' : 's'}`),
  });
  const out = resolve(args.out);
  writeFileSync(out, JSON.stringify({ exportedAt: new Date().toISOString(), projectId: args.project, docs }, null, 1));
  console.log(`\nWrote ${docs.length} documents to ${out}`);
  console.log('They will be imported as:');
  for (const { table, count } of summarize(planImport(docs))) console.log(`  ${table}: ${count}`);
  console.log('\nNext: node import.mjs --file <that file>   (add --dry-run to preview)');
} catch (err) {
  console.error('\nExport failed:', err.message);
  if (/PERMISSION_DENIED|billing|disabled|suspended/i.test(String(err.message))) {
    console.error(
      'Firestore refused the read. If the project is frozen by the billing suspension, the data cannot be read until billing is restored or the project is linked to another billing account.',
    );
  }
  process.exitCode = 1;
}
