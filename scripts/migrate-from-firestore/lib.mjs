/**
 * Pure logic for the Firestore -> Postgres move: turning Firestore values into
 * plain JSON, walking a collection tree, and deciding which Postgres table each
 * exported document belongs in. No SDK imports, so it is unit-tested
 * (transform.test.mjs, part of `npm run test:unit`).
 */

/** Ephemeral spam-defence state: not worth carrying over. */
export const SKIP_COLLECTIONS = new Set(['rate_limits', 'form_nonces']);

/** Collections known to have no subcollections (saves one lookup per document). */
export const FLAT_COLLECTIONS = new Set(['leads', 'crm_contacts', 'contacts', 'chatbot_logs', 'buyer_leads', 'system']);

/**
 * Firestore value -> JSON-safe value. Duck-typed so it works on the Admin SDK's
 * Timestamp / GeoPoint / DocumentReference without importing them, and on the
 * `{ _seconds, _nanoseconds }` shape other export tools produce.
 */
export function toPlain(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v !== 'object') return typeof v === 'bigint' ? Number(v) : v;
  if (typeof v.toDate === 'function') return v.toDate().toISOString(); // Timestamp
  if (typeof v._seconds === 'number' && Object.keys(v).every((k) => k === '_seconds' || k === '_nanoseconds')) {
    return new Date(v._seconds * 1000 + Math.round((v._nanoseconds ?? 0) / 1e6)).toISOString();
  }
  if (typeof v.latitude === 'number' && typeof v.longitude === 'number' && Object.keys(v).length <= 2 && typeof v.isEqual === 'function') {
    return { latitude: v.latitude, longitude: v.longitude }; // GeoPoint
  }
  if (typeof v.path === 'string' && v.firestore) return v.path; // DocumentReference
  if (v instanceof Uint8Array) return Buffer.from(v).toString('base64');
  if (Array.isArray(v)) return v.map(toPlain);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toPlain(x)]));
}

/**
 * Reads every document under the given root collections, descending into
 * subcollections. Returns `[{ path: 'users/abc/valuations/xyz', data }]`.
 * `collections` are Admin SDK CollectionReferences (or anything with the same
 * `id`, `get()` and per-document `ref.listCollections()`).
 */
export async function exportTree(collections, { skip = SKIP_COLLECTIONS, flat = FLAT_COLLECTIONS, onCollection } = {}) {
  const out = [];
  async function walk(col, depth) {
    if (depth === 0 && skip.has(col.id)) return;
    const snap = await col.get();
    onCollection?.(col.path ?? col.id, snap.docs.length);
    for (const doc of snap.docs) {
      out.push({ path: doc.ref.path, data: toPlain(doc.data()) });
      if (depth === 0 && flat.has(col.id)) continue;
      for (const sub of await doc.ref.listCollections()) await walk(sub, depth + 1);
    }
  }
  for (const col of collections) await walk(col, 0);
  return out;
}

const iso = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

/**
 * Sorts exported documents into the Postgres tables of db/schema.sql.
 *
 *   leads/{id}          -> leads          (id kept: it is in check-in links and Finmo externalIds)
 *   crm_contacts/{id}   -> crm_contacts   (id kept; the unsubscribe token lives inside the document)
 *   system/{key}        -> system_state
 *   rate_limits, form_nonces -> dropped (short-lived counters)
 *   everything else     -> legacy_archive (contacts, users, users/{uid}/valuations, chatbot_logs, buyer_leads, ...)
 *
 * `fallbackCreatedAt` dates documents that carry no timestamp of their own.
 */
export function planImport(docs, fallbackCreatedAt = new Date().toISOString()) {
  const plan = { leads: [], crm_contacts: [], system_state: [], legacy_archive: [], skipped: 0 };
  for (const { path, data } of docs) {
    const parts = String(path).split('/');
    if (parts.length < 2 || parts.length % 2 !== 0) throw new Error(`Not a document path: ${path}`);
    const id = parts[parts.length - 1];
    const collection = parts.slice(0, -1).join('/');
    const d = toPlain(data) ?? {};
    if (parts.length === 2 && SKIP_COLLECTIONS.has(collection)) {
      plan.skipped += 1;
    } else if (collection === 'leads') {
      plan.leads.push({ id, data: d, createdAt: iso(d.createdAt) ?? iso(d.submittedAt) ?? fallbackCreatedAt });
    } else if (collection === 'crm_contacts') {
      plan.crm_contacts.push({ id, data: d, createdAt: iso(d.createdAt) ?? fallbackCreatedAt });
    } else if (collection === 'system') {
      plan.system_state.push({ key: id, data: d });
    } else {
      plan.legacy_archive.push({ collection, id, data: d });
    }
  }
  return plan;
}

/** `[{ table, count }]` for printing. */
export function summarize(plan) {
  return [
    { table: 'leads', count: plan.leads.length },
    { table: 'crm_contacts', count: plan.crm_contacts.length },
    { table: 'system_state', count: plan.system_state.length },
    { table: 'legacy_archive', count: plan.legacy_archive.length },
    { table: '(skipped: rate_limits, form_nonces)', count: plan.skipped },
  ];
}

/**
 * Writes a plan through `query(text, params)`. Rows go in as one JSON array per
 * statement (chunked), so the import is a handful of round trips. Existing ids
 * are left alone unless `overwrite` is set, which makes a re-run after cutover
 * safe: it cannot clobber leads Ken has since worked.
 */
export async function writePlan(query, plan, { overwrite = false, chunk = 500 } = {}) {
  const written = { leads: 0, crm_contacts: 0, system_state: 0, legacy_archive: 0 };
  const chunks = (rows) => Array.from({ length: Math.ceil(rows.length / chunk) }, (_, i) => rows.slice(i * chunk, (i + 1) * chunk));
  const count = (r) => r.rowCount ?? r.affectedRows ?? 0;

  for (const table of ['leads', 'crm_contacts']) {
    const conflict = overwrite ? 'do update set data = excluded.data, created_at = excluded.created_at' : 'do nothing';
    for (const rows of chunks(plan[table])) {
      const r = await query(
        `insert into ${table} (id, data, created_at)
         select e->>'id', e->'data', (e->>'createdAt')::timestamptz from jsonb_array_elements($1::text::jsonb) e
         on conflict (id) ${conflict}`,
        [JSON.stringify(rows)],
      );
      written[table] += count(r);
    }
  }
  for (const rows of chunks(plan.system_state)) {
    const r = await query(
      `insert into system_state (key, data)
       select e->>'key', e->'data' from jsonb_array_elements($1::text::jsonb) e
       on conflict (key) ${overwrite ? 'do update set data = excluded.data' : 'do nothing'}`,
      [JSON.stringify(rows)],
    );
    written.system_state += count(r);
  }
  for (const rows of chunks(plan.legacy_archive)) {
    const r = await query(
      `insert into legacy_archive (collection, id, data)
       select e->>'collection', e->>'id', e->'data' from jsonb_array_elements($1::text::jsonb) e
       on conflict (collection, id) ${overwrite ? 'do update set data = excluded.data' : 'do nothing'}`,
      [JSON.stringify(rows)],
    );
    written.legacy_archive += count(r);
  }
  return written;
}
