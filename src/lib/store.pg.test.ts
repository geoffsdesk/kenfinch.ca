/**
 * The Postgres stores, run against an in-process Postgres loaded with
 * db/schema.sql. Run with `npm run test:unit`.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTestDatabase } from './test-db';
import { getDb } from './db';
import { applyPatch, newId } from './docstore';
import {
  insertLead,
  getLead,
  patchLead,
  listLeads,
  findLeadsByEmailKey,
  listLeadsMissingEmailKey,
  findLeadByPhone,
  setStatus,
  addNote,
  recordCheckinReply,
  getSystemState,
  setSystemState,
} from './leads/store';
import { bumpCounter, claimNonce, purgeExpiredCounters, purgeExpiredNonces } from './leads/ratelimit';
import {
  importContacts,
  listContacts,
  findContactByEmail,
  findContactByToken,
  patchContact,
  setContactStatus,
  getContact,
  getCampaignState,
  setCampaignState,
} from './contacts/store';
import type { LeadDoc } from './leads/types';
import type { ContactImportRow } from './contacts/types';

let close: () => Promise<void>;
before(async () => {
  ({ close } = await useTestDatabase());
});
after(async () => {
  await close();
});

function leadDoc(over: Partial<LeadDoc> = {}): LeadDoc {
  const createdAt = over.createdAt ?? new Date().toISOString();
  return {
    type: 'contact',
    name: 'Pat Morgan',
    email: 'pat@example.com',
    emailKey: 'pat@example.com',
    phone: '(905) 555-0100',
    summary: 'General enquiry',
    hot: false,
    details: { intent: '', message: 'Hello' },
    source: 'contact-form',
    page: '/contact',
    attribution: null,
    status: 'new',
    statusUpdatedAt: createdAt,
    notes: [],
    nextFollowUpAt: null,
    followUp: { token: 'a'.repeat(32), confirmationSentAt: null, checkinDueAt: createdAt, checkinSentAt: null, checkinReply: null, checkinRepliedAt: null },
    notify: { kenEmailAt: null, kenSmsAt: null, kenNudgeAt: null, errors: [] },
    request: null,
    client: null,
    spam: null,
    createdAt,
    updatedAt: createdAt,
    ...over,
  } as LeadDoc;
}

// ─── docstore ────────────────────────────────────────────────────────────────

test('applyPatch: plain keys replace, dotted keys set nested fields and create parents, the input is not mutated', () => {
  const doc = { a: 1, nested: { keep: true, x: 1 }, list: [1, 2] };
  const next = applyPatch(doc, { a: 2, 'nested.x': 9, 'fresh.deep.value': 'v', list: [3] });
  assert.deepEqual(next, { a: 2, nested: { keep: true, x: 9 }, list: [3], fresh: { deep: { value: 'v' } } });
  assert.deepEqual(doc, { a: 1, nested: { keep: true, x: 1 }, list: [1, 2] });
  // A scalar or null parent is replaced by an object, as a document store does.
  assert.deepEqual(applyPatch({ spam: null }, { 'spam.overriddenTo': 'spam' }), { spam: { overriddenTo: 'spam' } });
  assert.throws(() => applyPatch({}, { '__proto__.polluted': true }), /Invalid field path/);
  assert.throws(() => applyPatch({}, { 'a..b': 1 }), /Invalid field path/);
});

test('newId: 20 alphanumeric characters, unique', () => {
  const ids = new Set(Array.from({ length: 500 }, newId));
  assert.equal(ids.size, 500);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9]{20}$/);
});

// ─── leads ───────────────────────────────────────────────────────────────────

test('leads: insert, read back, list newest first', async () => {
  const older = await insertLead(leadDoc({ name: 'Older', createdAt: '2026-11-01T10:00:00.000Z' }));
  const newer = await insertLead(leadDoc({ name: 'Newer', createdAt: '2026-11-02T10:00:00.000Z' }));
  const got = await getLead(newer);
  assert.equal(got?.id, newer);
  assert.equal(got?.name, 'Newer');
  assert.deepEqual(got?.details, { intent: '', message: 'Hello' });
  assert.equal(await getLead('does-not-exist'), null);
  assert.equal(await getLead(''), null);

  const names = (await listLeads(10)).map((l) => l.name);
  assert.ok(names.indexOf('Newer') < names.indexOf('Older'));
  assert.equal((await listLeads(1)).length, 1);
  assert.ok(older);
});

test('leads: patch sets dotted paths, stamps updatedAt, and rejects a missing id', async () => {
  const id = await insertLead(leadDoc({ updatedAt: '2026-01-01T00:00:00.000Z' }));
  await patchLead(id, { 'followUp.checkinSentAt': '2026-11-03T00:00:00.000Z', nextFollowUpAt: '2026-11-10', 'request.scrubbedAt': 'now' });
  const got = await getLead(id);
  assert.equal(got?.followUp.checkinSentAt, '2026-11-03T00:00:00.000Z');
  assert.equal(got?.followUp.token, 'a'.repeat(32)); // siblings survive
  assert.equal(got?.nextFollowUpAt, '2026-11-10');
  assert.deepEqual(got?.request, { scrubbedAt: 'now' });
  assert.notEqual(got?.updatedAt, '2026-01-01T00:00:00.000Z');
  await assert.rejects(patchLead('missing-lead', { status: 'won' }), /not found/);
});

test('leads: concurrent patches to different fields both land', async () => {
  const id = await insertLead(leadDoc());
  await Promise.all([patchLead(id, { 'notify.kenEmailAt': 'T1' }), patchLead(id, { 'notify.kenSmsAt': 'T2' }), patchLead(id, { 'followUp.confirmationSentAt': 'T3' })]);
  const got = await getLead(id);
  assert.equal(got?.notify.kenEmailAt, 'T1');
  assert.equal(got?.notify.kenSmsAt, 'T2');
  assert.equal(got?.followUp.confirmationSentAt, 'T3');
});

test('leads: status, notes and check-in replies', async () => {
  const id = await insertLead(leadDoc());
  await addNote(id, 'Called, left voicemail');
  await setStatus(id, 'spam');
  let got = await getLead(id);
  assert.equal(got?.status, 'spam');
  assert.equal(got?.notes.length, 2);
  assert.ok(got?.followUp.checkinSentAt, 'marking spam cancels the check-in');
  await assert.rejects(setStatus('missing-lead', 'won'), /Lead not found/);

  const fresh = await insertLead(leadDoc());
  await recordCheckinReply(fresh, 'yes', 'email');
  got = await getLead(fresh);
  assert.equal(got?.followUp.checkinReply, 'yes');
  assert.equal(got?.status, 'contacted'); // a "yes" promotes a new lead
  assert.match(got?.notes[0].text ?? '', /Check-in reply via email: YES/);
});

test('leads: lookups by mailbox key, phone, and the missing-emailKey backfill list', async () => {
  const a = await insertLead(leadDoc({ email: 'j.smith@gmail.com', emailKey: 'jsmith@gmail.com', phone: '+1 (416) 555-0123' }));
  await insertLead(leadDoc({ email: 'jsmith@gmail.com', emailKey: 'jsmith@gmail.com', phone: null }));
  const same = await findLeadsByEmailKey('jsmith@gmail.com');
  assert.equal(same.length, 2);
  assert.deepEqual(await findLeadsByEmailKey(''), []);
  assert.equal((await findLeadsByEmailKey('jsmith@gmail.com', 1)).length, 1);
  assert.equal((await findLeadByPhone('4165550123'))?.id, a);
  assert.equal(await findLeadByPhone('555'), null);

  // A legacy document: no emailKey, no createdAt, a pre-pipeline shape.
  await getDb().query(`insert into leads (id, data, created_at) values ('legacy0000000000001', $1::text::jsonb, '2025-06-01T00:00:00Z')`, [
    JSON.stringify({ email: 'Old.Capture@Example.com', asset: 'sellers-guide', submittedAt: '2025-06-01T00:00:00.000Z' }),
  ]);
  const missing = await listLeadsMissingEmailKey(50);
  assert.deepEqual(missing, [{ id: 'legacy0000000000001', email: 'Old.Capture@Example.com' }]);
  const legacy = await getLead('legacy0000000000001');
  assert.equal(legacy?.type, 'popup');
  assert.equal(legacy?.createdAt, '2025-06-01T00:00:00.000Z');
  assert.equal(legacy?.summary, 'Email capture: sellers-guide');
});

test('system state: merges keys and survives a second write', async () => {
  assert.deepEqual(await getSystemState(), {});
  await setSystemState({ lastRunAt: 'A' });
  await setSystemState({ lastDigestDate: '2026-11-03', lastDigestAt: 'B' });
  assert.deepEqual(await getSystemState(), { lastRunAt: 'A', lastDigestDate: '2026-11-03', lastDigestAt: 'B' });
  await setSystemState({ lastRunAt: 'C' });
  assert.equal((await getSystemState()).lastRunAt, 'C');
});

// ─── rate limits and nonces ──────────────────────────────────────────────────

test('bumpCounter: counts within the window, per scope and key, and restarts after the window', async () => {
  assert.equal(await bumpCounter('ip', '203.0.113.9', 60_000), 1);
  assert.equal(await bumpCounter('ip', '203.0.113.9', 60_000), 2);
  assert.equal(await bumpCounter('ip', '203.0.113.9', 60_000), 3);
  assert.equal(await bumpCounter('ip', '198.51.100.7', 60_000), 1);
  assert.equal(await bumpCounter('email', '203.0.113.9', 60_000), 1);

  // Age the window: the next bump starts a new one.
  await getDb().query(`update rate_limits set window_start = now() - interval '2 minutes' where scope = 'ip' and count = 3`);
  assert.equal(await bumpCounter('ip', '203.0.113.9', 60_000), 1);
  assert.equal(await bumpCounter('ip', '203.0.113.9', 60_000), 2);
});

test('bumpCounter: concurrent bumps are all counted', async () => {
  const counts = await Promise.all(Array.from({ length: 10 }, () => bumpCounter('ip', '192.0.2.44', 60_000)));
  assert.deepEqual([...counts].sort((a, b) => (a ?? 0) - (b ?? 0)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('claimNonce: true once, false on replay', async () => {
  assert.equal(await claimNonce('nonce-1', 60_000), true);
  assert.equal(await claimNonce('nonce-1', 60_000), false);
  assert.equal(await claimNonce('nonce-2', 60_000), true);
});

test('purge: removes only expired rows, up to the limit', async () => {
  await getDb().query(`update form_nonces set expires_at = now() - interval '1 hour'`);
  assert.equal(await claimNonce('nonce-live', 60_000), true);
  assert.equal(await purgeExpiredNonces(1), 1);
  assert.equal(await purgeExpiredNonces(100), 1);
  assert.equal(await purgeExpiredNonces(100), 0);
  assert.equal(await claimNonce('nonce-live', 60_000), false); // the live one is still there

  await getDb().query(`update rate_limits set expires_at = now() - interval '1 hour' where scope = 'email'`);
  assert.equal(await purgeExpiredCounters(100), 1);
});

test('rate limits and nonces fail open when the database is down', async () => {
  const { setDatabase } = await import('./db');
  const real = getDb();
  setDatabase({
    query: async () => {
      throw new Error('connection refused');
    },
    tx: async () => {
      throw new Error('connection refused');
    },
  });
  const origError = console.error;
  console.error = () => undefined;
  try {
    assert.equal(await bumpCounter('ip', '203.0.113.9', 60_000), null);
    assert.equal(await claimNonce('nonce-x', 60_000), null);
    assert.equal(await purgeExpiredCounters(), 0);
  } finally {
    console.error = origError;
    setDatabase(real);
  }
});

// ─── CRM contacts ────────────────────────────────────────────────────────────

function row(over: Partial<ContactImportRow> = {}): ContactImportRow {
  return {
    firstName: 'Sam',
    lastName: 'Lee',
    email: 'sam@example.com',
    phone: '',
    segment: 'sphere',
    consentBasis: 'implied',
    consentSource: 'know_them=yes',
    lastActivityYear: '2024',
    source: 'kvcore',
    tags: ['sphere'],
    exclude: false,
    pastClient: false,
    ...over,
  };
}

test('contacts: import creates, skips unreachable rows, and re-import refreshes review fields only', async () => {
  const first = await importContacts(
    [row(), row({ email: '', phone: '(905) 555-0142', firstName: 'Phone', lastName: 'Only' }), row({ email: '', phone: '555', firstName: 'No', lastName: 'Reach' })],
    'batch-1',
  );
  assert.deepEqual(first, { created: 2, updated: 0, skipped: 1 });

  const sam = await findContactByEmail('  SAM@example.com ');
  assert.ok(sam);
  assert.equal(sam.status, 'active');
  assert.equal(sam.importBatch, 'batch-1');
  assert.match(sam.token, /^[a-f0-9]{32}$/);
  assert.equal((await findContactByToken(sam.token))?.id, sam.id);
  assert.equal(await findContactByToken('not-a-token'), null);
  assert.equal(await findContactByEmail(''), null);

  // Campaign state set between imports must survive the re-import.
  await patchContact(sam.id, { campaign: { id: 'reactivation-2026', enrolledAt: 'E', nextStep: 'e2', nextSendAt: '2026-12-01T00:00:00.000Z', paused: false, sent: [{ step: 'e1', at: 'S', messageId: null }] } });

  const second = await importContacts(
    [row({ segment: 'idx-prospect', consentBasis: 'express', consentSource: 'idx checkbox', exclude: true, phone: '(905) 555-0199', tags: ['idx'] }), row({ email: '', phone: '905-555-0142', exclude: true })],
    'batch-2',
  );
  assert.deepEqual(second, { created: 0, updated: 2, skipped: 0 });

  const again = await getContact(sam.id);
  assert.equal(again?.segment, 'idx-prospect');
  assert.deepEqual(again?.consent, { basis: 'express', source: 'idx checkbox', reviewedByKen: false });
  assert.equal(again?.status, 'excluded');
  assert.equal(again?.phone, '(905) 555-0199'); // filled because it was empty
  assert.equal(again?.importBatch, 'batch-1'); // not a review field
  assert.equal(again?.token, sam.token);
  assert.equal(again?.campaign?.nextStep, 'e2');
  assert.equal((await listContacts()).length, 2);
});

test('contacts: a duplicate row inside one batch updates the contact created earlier in that batch', async () => {
  const res = await importContacts([row({ email: 'dup@example.com' }), row({ email: 'dup@example.com', exclude: true, tags: ['second'] })], 'batch-3');
  assert.deepEqual(res, { created: 1, updated: 1, skipped: 0 });
  const dup = await findContactByEmail('dup@example.com');
  assert.equal(dup?.status, 'excluded');
  assert.deepEqual(dup?.tags, ['second']);
});

test('contacts: status change appends a note and stops the campaign', async () => {
  const sam = await findContactByEmail('sam@example.com');
  assert.ok(sam);
  await setContactStatus(sam.id, 'unsubscribed', 'Unsubscribed via email link', 'contact');
  const got = await getContact(sam.id);
  assert.equal(got?.status, 'unsubscribed');
  assert.equal(got?.campaign?.nextSendAt, null);
  assert.equal(got?.campaign?.nextStep, 'e2');
  assert.equal(got?.notes.at(-1)?.text, 'Unsubscribed via email link');
  await setContactStatus('missing-contact', 'excluded', 'no-op'); // unknown ids are ignored
});

test('campaign state: defaults, then merged settings', async () => {
  const d = await getCampaignState();
  assert.equal(d.hourlyCap, 8);
  assert.deepEqual(d.enabledSteps, ['e1']);
  await setCampaignState({ paused: true });
  await setCampaignState({ enabledSteps: ['e1', 'e2'], hourlyCap: 12 });
  const s = await getCampaignState();
  assert.equal(s.paused, true);
  assert.equal(s.hourlyCap, 12);
  assert.deepEqual(s.enabledSteps, ['e1', 'e2']);
  // Lead automation state lives under a different key and is untouched.
  assert.equal((await getSystemState()).paused, undefined);
});
