/**
 * Document-style helpers over the JSONB tables in db/schema.sql.
 *
 * The lead and contact code patches documents with dotted field paths
 * ("followUp.checkinSentAt", "campaign.nextSendAt"). `patchDoc` keeps that
 * contract: a key without a dot replaces the whole field, a dotted key sets one
 * nested field and creates the objects on the way down. The row is locked for
 * the read-modify-write, so two concurrent patches cannot lose each other.
 */

import { randomInt } from 'node:crypto';
import { getDb, type Queryable } from './db';

/** Tables that hold `{ id, data jsonb }` documents. Names are constants, never user input. */
export type DocTable = 'leads' | 'crm_contacts';

export type Doc = Record<string, unknown>;

const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** 20 random alphanumeric characters: the same shape as the ids imported from Firestore. */
export function newId(): string {
  let id = '';
  for (let i = 0; i < 20; i += 1) id += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
  return id;
}

const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/** Returns a copy of `doc` with `patch` applied (dotted keys address nested fields). */
export function applyPatch<T extends Doc>(doc: T, patch: Doc): T {
  const next: Doc = structuredClone(doc);
  for (const [path, value] of Object.entries(patch)) {
    const keys = path.split('.');
    if (keys.some((k) => !k || UNSAFE_KEYS.has(k))) throw new Error(`Invalid field path: ${path}`);
    let target = next;
    for (const key of keys.slice(0, -1)) {
      const child = target[key];
      if (child === null || typeof child !== 'object' || Array.isArray(child)) target[key] = {};
      target = target[key] as Doc;
    }
    target[keys[keys.length - 1]] = value;
  }
  return next as T;
}

export async function getDoc(table: DocTable, id: string, q: Queryable = getDb()): Promise<Doc | null> {
  if (!id) return null;
  const r = await q.query<{ data: Doc }>(`select data from ${table} where id = $1`, [id]);
  return r.rows[0]?.data ?? null;
}

/**
 * Partial update. Throws when the document does not exist (a patch never
 * creates a row).
 */
export async function patchDoc(table: DocTable, id: string, patch: Doc): Promise<void> {
  await getDb().tx(async (q) => {
    const r = await q.query<{ data: Doc }>(`select data from ${table} where id = $1 for update`, [id]);
    if (!r.rows[0]) throw new Error(`${table}/${id} not found`);
    const next = applyPatch(r.rows[0].data, patch);
    await q.query(`update ${table} set data = $2::text::jsonb where id = $1`, [id, JSON.stringify(next)]);
  });
}

/** Singleton documents in `system_state`. */
export async function getState(key: string): Promise<Doc> {
  const r = await getDb().query<{ data: Doc }>('select data from system_state where key = $1', [key]);
  return r.rows[0]?.data ?? {};
}

/** Shallow merge into a singleton document, creating it when missing. */
export async function mergeState(key: string, patch: Doc): Promise<void> {
  await getDb().query(
    `insert into system_state (key, data) values ($1, $2::text::jsonb)
     on conflict (key) do update set data = system_state.data || excluded.data`,
    [key, JSON.stringify(patch)],
  );
}
