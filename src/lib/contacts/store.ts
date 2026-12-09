/**
 * Postgres access for `crm_contacts` (server only). Each contact is one JSONB
 * document; see db/schema.sql and src/lib/docstore.ts.
 */

import { getDb } from '../db';
import { applyPatch, getDoc, getState, mergeState, newId, patchDoc, type Doc } from '../docstore';
import { newToken, nowIso } from '../leads/store';
import type { ContactDoc, ContactImportRow, ContactRecord, ContactStatus, DatabaseStats } from './types';

const SYSTEM_KEY = 'database_campaign';

export function toContact(id: string, raw: Doc): ContactRecord {
  return { id, ...(raw as unknown as ContactDoc) };
}

export async function listContacts(limit = 5000): Promise<ContactRecord[]> {
  const r = await getDb().query<{ id: string; data: Doc }>('select id, data from crm_contacts order by created_at, id limit $1', [limit]);
  return r.rows.map((row) => toContact(row.id, row.data));
}

export async function getContact(id: string): Promise<ContactRecord | null> {
  const data = await getDoc('crm_contacts', id);
  return data ? toContact(id, data) : null;
}

async function findOne(field: 'token' | 'email', value: string): Promise<ContactRecord | null> {
  const r = await getDb().query<{ id: string; data: Doc }>(`select id, data from crm_contacts where data->>'${field}' = $1 limit 1`, [value]);
  return r.rows[0] ? toContact(r.rows[0].id, r.rows[0].data) : null;
}

export async function findContactByToken(token: string): Promise<ContactRecord | null> {
  if (!/^[a-f0-9]{32}$/i.test(token)) return null;
  return findOne('token', token);
}

export async function findContactByEmail(email: string): Promise<ContactRecord | null> {
  const e = email.trim().toLowerCase();
  if (!e) return null;
  return findOne('email', e);
}

export async function patchContact(id: string, patch: Record<string, unknown>) {
  await patchDoc('crm_contacts', id, { ...patch, updatedAt: nowIso() });
}

export async function setContactStatus(id: string, status: ContactStatus, note: string, by: 'ken' | 'system' | 'contact' = 'system') {
  const c = await getContact(id);
  if (!c) return;
  const at = nowIso();
  const patch: Record<string, unknown> = { status, notes: [...(c.notes ?? []), { at, text: note, by }] };
  if (status !== 'active' && c.campaign) patch['campaign.nextSendAt'] = null;
  await patchContact(id, patch);
}

/**
 * Upsert import rows. Existing contacts are matched by email (or phone when
 * there is no email) and only the review fields (segment, consent, exclude,
 * pastClient, tags) are refreshed, so campaign state survives re-imports.
 *
 * The whole batch is written in one transaction, as two set-based statements,
 * so an import is all-or-nothing and costs two round trips however many rows
 * it carries.
 */
export async function importContacts(rows: ContactImportRow[], batch: string) {
  const existing = await listContacts();
  const byEmail = new Map(existing.filter((c) => c.email).map((c) => [c.email, c]));
  const byPhone = new Map(existing.filter((c) => !c.email && c.phone).map((c) => [digits(c.phone), c]));
  let created = 0;
  let updated = 0;
  let skipped = 0;
  const inserts: { id: string; data: ContactDoc; createdAt: string }[] = [];
  const updates = new Map<string, ContactDoc>();

  for (const r of rows) {
    const email = (r.email ?? '').toLowerCase();
    const phone = (r.phone ?? '').trim();
    if (!email && digits(phone).length < 10) {
      skipped += 1;
      continue;
    }
    const segment = r.pastClient ? 'past-client' : r.segment;
    const status: ContactStatus = r.exclude ? 'excluded' : 'active';
    const match = email ? byEmail.get(email) : byPhone.get(digits(phone));
    const at = nowIso();
    if (match) {
      const patch: Record<string, unknown> = {
        segment,
        'consent.basis': r.consentBasis,
        'consent.source': r.consentSource,
        tags: r.tags,
        lastActivityYear: r.lastActivityYear || match.lastActivityYear,
        updatedAt: at,
      };
      if (r.exclude && match.status === 'active') patch.status = 'excluded';
      if (!r.exclude && match.status === 'excluded') patch.status = 'active';
      if (phone && !match.phone) patch.phone = phone;
      // Fold the patch into the in-memory copy so a later row for the same contact builds on it.
      const { id, ...current } = match;
      const next = applyPatch(current as unknown as Doc, patch) as unknown as ContactDoc;
      const merged: ContactRecord = { id, ...next };
      if (merged.email) byEmail.set(merged.email, merged);
      else byPhone.set(digits(merged.phone), merged);
      const pendingInsert = inserts.find((i) => i.id === id);
      if (pendingInsert) pendingInsert.data = next;
      else updates.set(id, next);
      updated += 1;
    } else {
      const doc: ContactDoc = {
        firstName: r.firstName,
        lastName: r.lastName,
        email,
        phone,
        segment,
        status,
        consent: { basis: r.consentBasis, source: r.consentSource, reviewedByKen: false },
        lastActivityYear: r.lastActivityYear,
        source: r.source,
        tags: r.tags,
        token: newToken(),
        campaign: null,
        leadId: null,
        importBatch: batch,
        notes: [],
        createdAt: at,
        updatedAt: at,
      };
      const id = newId();
      inserts.push({ id, data: doc, createdAt: at });
      if (email) byEmail.set(email, { id, ...doc });
      else byPhone.set(digits(phone), { id, ...doc });
      created += 1;
    }
  }

  if (inserts.length || updates.size) {
    await getDb().tx(async (q) => {
      if (inserts.length) {
        await q.query(
          `insert into crm_contacts (id, data, created_at)
           select e->>'id', e->'data', (e->>'createdAt')::timestamptz from jsonb_array_elements($1::text::jsonb) e`,
          [JSON.stringify(inserts)],
        );
      }
      if (updates.size) {
        await q.query(
          `update crm_contacts c set data = e->'data' from jsonb_array_elements($1::text::jsonb) e where c.id = e->>'id'`,
          [JSON.stringify([...updates].map(([id, data]) => ({ id, data })))],
        );
      }
    });
  }
  return { created, updated, skipped };
}

export function digits(s: string) {
  return (s || '').replace(/\D/g, '').slice(-10);
}

// ─── Campaign automation state ───────────────────────────────────────────────

export interface CampaignSystemState {
  hourlyCap: number;
  paused: boolean;
  /** Step keys Ken has approved for sending; unapproved steps wait (nextSendAt untouched). */
  enabledSteps: string[];
  lastRunAt: string | null;
  lastRunSent: number;
  sentToday: number;
  sentTodayDate: string;
}

const DEFAULT_STATE: CampaignSystemState = { hourlyCap: 8, paused: false, enabledSteps: ['e1'], lastRunAt: null, lastRunSent: 0, sentToday: 0, sentTodayDate: '' };

export async function getCampaignState(): Promise<CampaignSystemState> {
  return { ...DEFAULT_STATE, ...((await getState(SYSTEM_KEY)) as Partial<CampaignSystemState>) };
}

export async function setCampaignState(patch: Partial<CampaignSystemState>) {
  await mergeState(SYSTEM_KEY, patch as Doc);
}

export function summarize(contacts: ContactRecord[], campaignId: string, state: CampaignSystemState, provider: string | null): DatabaseStats {
  const bySegment: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  let emailable = 0;
  let phoneOnly = 0;
  const now = Date.now();
  const camp = { id: campaignId, enrolled: 0, finished: 0, paused: 0, dueNow: 0, sentByStep: {} as Record<string, number>, unsubscribed: 0, converted: 0 };
  for (const c of contacts) {
    bySegment[c.segment] = (bySegment[c.segment] ?? 0) + 1;
    byStatus[c.status] = (byStatus[c.status] ?? 0) + 1;
    if (c.status === 'active' && c.email && c.consent.basis !== 'unknown') emailable += 1;
    if (!c.email && c.phone) phoneOnly += 1;
    if (c.campaign?.id === campaignId) {
      camp.enrolled += 1;
      if (!c.campaign.nextStep) camp.finished += 1;
      if (c.campaign.paused) camp.paused += 1;
      if (c.status === 'active' && c.campaign.nextSendAt && new Date(c.campaign.nextSendAt).getTime() <= now && !c.campaign.paused) camp.dueNow += 1;
      for (const s of c.campaign.sent) camp.sentByStep[s.step] = (camp.sentByStep[s.step] ?? 0) + 1;
      if (c.status === 'unsubscribed') camp.unsubscribed += 1;
      if (c.status === 'converted' || c.leadId) camp.converted += 1;
    }
  }
  return {
    total: contacts.length,
    bySegment,
    byStatus,
    emailable,
    phoneOnly,
    campaign: camp.enrolled ? camp : null,
    automation: { hourlyCap: state.hourlyCap, paused: state.paused, enabledSteps: state.enabledSteps, lastRunAt: state.lastRunAt, lastRunSent: state.lastRunSent, provider },
  };
}
