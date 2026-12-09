/**
 * Firestore -> Postgres move: value conversion, tree walk, table routing and
 * the SQL writer (against an in-process Postgres). Run with `npm run test:unit`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { toPlain, exportTree, planImport, summarize, writePlan } from './lib.mjs';

// Stand-ins shaped like the Admin SDK objects the export meets.
const timestamp = (isoText) => ({ _seconds: Math.floor(Date.parse(isoText) / 1000), _nanoseconds: 0, toDate: () => new Date(isoText) });
const docRef = (path) => ({ path, firestore: {} });

test('toPlain: timestamps, references, bytes, nesting, and the {_seconds} export shape', () => {
  const out = toPlain({
    createdAt: timestamp('2026-03-01T12:00:00.000Z'),
    raw: { _seconds: 1767225600, _nanoseconds: 500_000_000 },
    owner: docRef('users/u1'),
    when: new Date('2026-01-02T03:04:05.000Z'),
    bytes: new Uint8Array([104, 105]),
    nested: { list: [timestamp('2026-03-02T00:00:00.000Z'), 2, 'x', null], flag: false },
    missing: undefined,
    text: 'plain',
    n: 3,
  });
  assert.deepEqual(out, {
    createdAt: '2026-03-01T12:00:00.000Z',
    raw: '2026-01-01T00:00:00.500Z',
    owner: 'users/u1',
    when: '2026-01-02T03:04:05.000Z',
    bytes: 'aGk=',
    nested: { list: ['2026-03-02T00:00:00.000Z', 2, 'x', null], flag: false },
    missing: null,
    text: 'plain',
    n: 3,
  });
  // An object that merely has a `_seconds` key among others is data, not a timestamp.
  assert.deepEqual(toPlain({ _seconds: 5, label: 'x' }), { _seconds: 5, label: 'x' });
});

function fakeCollection(path, docs) {
  const id = path.split('/').at(-1);
  return {
    id,
    path,
    get: async () => ({
      docs: Object.entries(docs).map(([docId, { data, subs = {} }]) => ({
        data: () => data,
        ref: {
          path: `${path}/${docId}`,
          listCollections: async () => Object.entries(subs).map(([subId, subDocs]) => fakeCollection(`${path}/${docId}/${subId}`, subDocs)),
        },
      })),
    }),
  };
}

test('exportTree: walks subcollections, skips the ephemeral collections, converts values', async () => {
  let leadSubLookups = 0;
  const leads = fakeCollection('leads', { L1: { data: { name: 'Pat', createdAt: '2026-11-01T00:00:00.000Z' } } });
  const realGet = leads.get;
  leads.get = async () => {
    const snap = await realGet();
    for (const d of snap.docs) d.ref.listCollections = async () => ((leadSubLookups += 1), []);
    return snap;
  };
  const seen = [];
  const docs = await exportTree(
    [
      leads,
      fakeCollection('users', {
        U1: { data: { isAdmin: true }, subs: { valuations: { V1: { data: { valuation: 900000, createdAt: timestamp('2025-05-05T00:00:00.000Z') } } } } },
      }),
      fakeCollection('rate_limits', { R1: { data: { count: 3 } } }),
      fakeCollection('form_nonces', { N1: { data: {} } }),
    ],
    { onCollection: (path, n) => seen.push(`${path}:${n}`) },
  );
  assert.deepEqual(
    docs.map((d) => d.path),
    ['leads/L1', 'users/U1', 'users/U1/valuations/V1'],
  );
  assert.equal(docs[2].data.createdAt, '2025-05-05T00:00:00.000Z');
  assert.equal(leadSubLookups, 0, 'known-flat collections are not probed for subcollections');
  assert.deepEqual(seen, ['leads:1', 'users:1', 'users/U1/valuations:1']);
});

const EXPORT = [
  { path: 'leads/L1', data: { name: 'Modern', email: 'a@example.com', emailKey: 'a@example.com', createdAt: '2026-11-01T10:00:00.000Z', followUp: { token: 't1' } } },
  { path: 'leads/L0', data: { email: 'old@example.com', asset: 'sellers-guide', submittedAt: '2025-06-01T00:00:00.000Z' } },
  { path: 'leads/LX', data: { email: 'undated@example.com' } },
  { path: 'crm_contacts/C1', data: { email: 'sam@example.com', token: 'f'.repeat(32), createdAt: '2026-09-09T00:00:00.000Z', campaign: null } },
  { path: 'system/lead_automation', data: { lastRunAt: '2026-12-01T00:00:00.000Z' } },
  { path: 'system/database_campaign', data: { hourlyCap: 8, enabledSteps: ['e1'] } },
  { path: 'contacts/K1', data: { name: 'Old form', submittedAt: '2025-01-01T00:00:00.000Z' } },
  { path: 'users/U1', data: { isAdmin: true } },
  { path: 'users/U1/valuations/V1', data: { valuation: 900000 } },
  { path: 'chatbot_logs/G1', data: { userMessage: 'hi' } },
  { path: 'rate_limits/R1', data: { count: 2 } },
  { path: 'form_nonces/N1', data: {} },
];

test('planImport: routes every path to its table and dates leads from createdAt, submittedAt, then the export time', () => {
  const plan = planImport(EXPORT, '2026-12-08T00:00:00.000Z');
  assert.deepEqual(
    plan.leads.map((l) => [l.id, l.createdAt]),
    [
      ['L1', '2026-11-01T10:00:00.000Z'],
      ['L0', '2025-06-01T00:00:00.000Z'],
      ['LX', '2026-12-08T00:00:00.000Z'],
    ],
  );
  assert.deepEqual(plan.crm_contacts.map((c) => c.id), ['C1']);
  assert.deepEqual(plan.system_state.map((s) => s.key), ['lead_automation', 'database_campaign']);
  assert.deepEqual(
    plan.legacy_archive.map((a) => `${a.collection}#${a.id}`),
    ['contacts#K1', 'users#U1', 'users/U1/valuations#V1', 'chatbot_logs#G1'],
  );
  assert.equal(plan.skipped, 2);
  assert.equal(plan.leads[0].data.followUp.token, 't1'); // documents are carried over whole
  assert.throws(() => planImport([{ path: 'leads', data: {} }]), /Not a document path/);
  assert.deepEqual(summarize(plan).map((s) => s.count), [3, 1, 2, 4, 2]);
});

test('writePlan: loads the plan into Postgres, keeps ids, and a re-run leaves existing rows alone unless overwrite is set', async () => {
  const db = new PGlite();
  await db.exec(readFileSync(new URL('../../db/schema.sql', import.meta.url), 'utf8'));
  const query = (text, params) => db.query(text, params);
  const plan = planImport(EXPORT, '2026-12-08T00:00:00.000Z');

  assert.deepEqual(await writePlan(query, plan, { chunk: 2 }), { leads: 3, crm_contacts: 1, system_state: 2, legacy_archive: 4 });

  const leads = (await db.query(`select id, data->>'email' as email, created_at from leads order by created_at`)).rows;
  assert.deepEqual(leads.map((l) => l.id), ['L0', 'L1', 'LX']);
  assert.equal(new Date(leads[0].created_at).toISOString(), '2025-06-01T00:00:00.000Z');
  const state = (await db.query(`select data from system_state where key = 'database_campaign'`)).rows[0].data;
  assert.deepEqual(state, { hourlyCap: 8, enabledSteps: ['e1'] });
  const archived = (await db.query(`select data from legacy_archive where collection = 'users/U1/valuations' and id = 'V1'`)).rows[0].data;
  assert.deepEqual(archived, { valuation: 900000 });

  // Ken works a lead after the import; a second import must not undo that.
  await db.query(`update leads set data = jsonb_set(data, '{status}', '"contacted"') where id = 'L1'`);
  assert.deepEqual(await writePlan(query, plan), { leads: 0, crm_contacts: 0, system_state: 0, legacy_archive: 0 });
  assert.equal((await db.query(`select data->>'status' as s from leads where id = 'L1'`)).rows[0].s, 'contacted');

  // --overwrite restores the exported copy.
  const again = await writePlan(query, plan, { overwrite: true });
  assert.equal(again.leads, 3);
  assert.equal((await db.query(`select data->>'status' as s from leads where id = 'L1'`)).rows[0].s, null);
  assert.equal((await db.query(`select count(*)::int as n from leads`)).rows[0].n, 3);
  await db.close();
});
