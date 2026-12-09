/**
 * Postgres access for the unified `leads` table (server only). Each lead is one
 * JSONB document; see db/schema.sql and src/lib/docstore.ts.
 */

import { randomBytes } from 'crypto';
import { getDb } from '../db';
import { getDoc, getState, mergeState, newId, patchDoc, type Doc } from '../docstore';
import { normalizeEmail } from './spam';
import type { LeadDoc, LeadRecord, LeadStatus, LeadNote } from './types';

const SYSTEM_KEY = 'lead_automation';

export function nowIso() {
  return new Date().toISOString();
}

export function newToken() {
  return randomBytes(16).toString('hex');
}

/** ISO string from the shapes a timestamp can arrive in (ISO text, or a Firestore export's `{_seconds}`). */
function toIso(v: unknown): string | null {
  if (typeof v === 'string' && v) return v;
  if (v && typeof v === 'object') {
    const s = (v as { _seconds?: unknown; seconds?: unknown })._seconds ?? (v as { seconds?: unknown }).seconds;
    if (typeof s === 'number') return new Date(s * 1000).toISOString();
  }
  return null;
}

/** Legacy popup docs (pre-pipeline) lack most fields; normalise on read. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toRecord(id: string, raw: Record<string, any>): LeadRecord {
  const created = toIso(raw.createdAt) ?? toIso(raw.submittedAt) ?? nowIso();
  return {
    id,
    type: raw.type ?? 'popup',
    name: raw.name ?? 'Not provided',
    email: raw.email ?? '',
    emailKey: raw.emailKey ?? normalizeEmail(raw.email ?? ''),
    phone: raw.phone ?? null,
    summary: raw.summary ?? (raw.asset ? `Email capture: ${raw.asset}` : ''),
    hot: !!raw.hot,
    details: raw.details ?? {},
    source: raw.source ?? '',
    page: raw.page ?? '',
    attribution: raw.attribution ?? null,
    status: raw.status ?? 'new',
    statusUpdatedAt: raw.statusUpdatedAt ?? created,
    notes: raw.notes ?? [],
    nextFollowUpAt: raw.nextFollowUpAt ?? null,
    followUp: raw.followUp ?? {
      token: '',
      confirmationSentAt: null,
      checkinDueAt: created,
      checkinSentAt: null,
      checkinReply: null,
      checkinRepliedAt: null,
    },
    notify: raw.notify ?? { kenEmailAt: null, kenSmsAt: null, errors: [] },
    request: raw.request ?? null,
    client: raw.client ?? null,
    spam: raw.spam ?? null,
    createdAt: created,
    updatedAt: raw.updatedAt ?? created,
  };
}

export async function insertLead(doc: LeadDoc): Promise<string> {
  const id = newId();
  await getDb().query('insert into leads (id, data, created_at) values ($1, $2::text::jsonb, $3::text::timestamptz)', [id, JSON.stringify(doc), doc.createdAt]);
  return id;
}

/**
 * Partial update. Dotted keys such as "followUp.checkinSentAt" are field paths,
 * not literal field names. Throws when the lead does not exist.
 */
export async function patchLead(id: string, patch: Record<string, unknown>) {
  await patchDoc('leads', id, { ...patch, updatedAt: nowIso() });
}

export async function getLead(id: string): Promise<LeadRecord | null> {
  const data = await getDoc('leads', id);
  return data ? toRecord(id, data) : null;
}

/** Newest first. */
export async function listLeads(limit = 300): Promise<LeadRecord[]> {
  const r = await getDb().query<{ id: string; data: Doc }>('select id, data from leads order by created_at desc, id limit $1', [limit]);
  return r.rows.map((row) => toRecord(row.id, row.data));
}

/** Leads from the same mailbox. */
export async function findLeadsByEmailKey(emailKey: string, limit = 10): Promise<LeadRecord[]> {
  if (!emailKey) return [];
  const r = await getDb().query<{ id: string; data: Doc }>(
    `select id, data from leads where data->>'emailKey' = $1 order by created_at desc limit $2`,
    [emailKey, limit],
  );
  return r.rows.map((row) => toRecord(row.id, row.data));
}

/** Legacy docs with no `emailKey` field. Used by the cron backfill. */
export async function listLeadsMissingEmailKey(limit = 50): Promise<{ id: string; email: string }[]> {
  const r = await getDb().query<{ id: string; email: string | null }>(
    `select id, data->>'email' as email from leads where data->>'emailKey' is null order by created_at desc limit $1`,
    [limit],
  );
  return r.rows.map((row) => ({ id: row.id, email: row.email ?? '' }));
}

export async function findLeadByPhone(digits: string): Promise<LeadRecord | null> {
  // Match on the last 10 digits so "+1 (416) 555-0123" and "4165550123" agree.
  const tail = digits.replace(/\D/g, '').slice(-10);
  if (tail.length < 10) return null;
  const leads = await listLeads(500);
  return leads.find((l) => (l.phone ?? '').replace(/\D/g, '').slice(-10) === tail) ?? null;
}

export async function setStatus(id: string, status: LeadStatus, by: LeadNote['by'] = 'ken') {
  const at = nowIso();
  const lead = await getLead(id);
  if (!lead) throw new Error('Lead not found');
  const note: LeadNote = { at, text: `Status changed to ${status}`, by };
  const patch: Record<string, unknown> = { status, statusUpdatedAt: at, notes: [...lead.notes, note] };
  if (status === 'spam') {
    // Marking spam cancels the 48h check-in and records Ken's override on the assessment.
    patch['followUp.checkinSentAt'] = lead.followUp.checkinSentAt ?? at;
    if (lead.spam) patch['spam.overriddenTo'] = 'spam';
  }
  await patchLead(id, patch);
}

export async function addNote(id: string, text: string, by: LeadNote['by'] = 'ken') {
  const lead = await getLead(id);
  if (!lead) throw new Error('Lead not found');
  const note: LeadNote = { at: nowIso(), text, by };
  await patchLead(id, { notes: [...lead.notes, note] });
}

export async function recordCheckinReply(id: string, reply: 'yes' | 'no', via: 'sms' | 'email') {
  const lead = await getLead(id);
  if (!lead) throw new Error('Lead not found');
  const at = nowIso();
  const note: LeadNote = { at, text: `Check-in reply via ${via}: ${reply.toUpperCase()}`, by: 'lead' };
  const patch: Record<string, unknown> = {
    'followUp.checkinReply': reply,
    'followUp.checkinRepliedAt': at,
    notes: [...lead.notes, note],
  };
  // A "yes" from the lead is strong evidence of contact; promote status.
  if (reply === 'yes' && lead.status === 'new') {
    patch.status = 'contacted';
    patch.statusUpdatedAt = at;
  }
  await patchDoc('leads', id, { ...patch, updatedAt: at });
}

export async function getSystemState(): Promise<Record<string, unknown>> {
  return getState(SYSTEM_KEY);
}

export async function setSystemState(patch: Record<string, unknown>) {
  await mergeState(SYSTEM_KEY, patch);
}
