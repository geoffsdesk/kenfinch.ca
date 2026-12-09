/**
 * Sliding-window counters (`rate_limits`) and single-use form-token nonces
 * (`form_nonces`) in Postgres, server only. Row ids are hashes so raw IPs,
 * emails and tokens never appear as ids. Expired rows are removed by the
 * hourly cron (`purgeExpiredCounters` / `purgeExpiredNonces`).
 *
 * Each operation is a single statement, so it is atomic without an explicit
 * transaction. All of them fail open: when the database is unavailable the
 * caller gets null (or 0) and the lead is still accepted.
 */

import { createHash } from 'node:crypto';
import { getDb } from '../db';

/** Returns the count in the current window INCLUDING this call, or null when the database is unavailable (fail open). */
export async function bumpCounter(scope: 'ip' | 'email', key: string, windowMs: number): Promise<number | null> {
  try {
    const id = createHash('sha256').update(`${scope}:${key}`).digest('hex').slice(0, 40);
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const windowFloor = new Date(now - windowMs).toISOString();
    const expiresAt = new Date(now + windowMs * 2).toISOString();
    // A row whose window started before `windowFloor` is stale: restart it at 1.
    const r = await getDb().query<{ count: number }>(
      `insert into rate_limits (id, scope, count, window_start, expires_at)
       values ($1, $2, 1, $3::text::timestamptz, $5::text::timestamptz)
       on conflict (id) do update set
         count = case when rate_limits.window_start < $4::text::timestamptz then 1 else rate_limits.count + 1 end,
         window_start = case when rate_limits.window_start < $4::text::timestamptz then $3::text::timestamptz else rate_limits.window_start end,
         expires_at = $5::text::timestamptz
       returning count`,
      [id, scope, nowIso, windowFloor, expiresAt],
    );
    return r.rows[0]?.count ?? null;
  } catch (err) {
    console.error('rate counter failed:', err);
    return null;
  }
}

/**
 * Marks a form-token nonce as used. Returns `true` the first time, `false` when
 * the same nonce was already consumed (a replayed token), `null` when the
 * database is unavailable (fail open, like the counters).
 */
export async function claimNonce(nonce: string, ttlMs: number): Promise<boolean | null> {
  try {
    const id = createHash('sha256').update(`nonce:${nonce}`).digest('hex').slice(0, 40);
    const now = Date.now();
    const r = await getDb().query(
      `insert into form_nonces (id, used_at, expires_at) values ($1, $2::text::timestamptz, $3::text::timestamptz)
       on conflict (id) do nothing
       returning id`,
      [id, new Date(now).toISOString(), new Date(now + ttlMs).toISOString()],
    );
    return r.rows.length > 0;
  } catch (err) {
    console.error('nonce claim failed:', err);
    return null;
  }
}

async function purgeExpired(table: 'rate_limits' | 'form_nonces', limit: number, label: string): Promise<number> {
  try {
    const r = await getDb().query(
      `delete from ${table} where id in (select id from ${table} where expires_at < $1::text::timestamptz limit $2) returning id`,
      [new Date().toISOString(), limit],
    );
    return r.rows.length;
  } catch (err) {
    console.error(`${label} purge failed:`, err);
    return 0;
  }
}

/** Deletes up to `limit` expired counter rows; returns how many went. Errors -> 0. */
export const purgeExpiredCounters = (limit = 100) => purgeExpired('rate_limits', limit, 'rate counter');

/** Deletes up to `limit` expired nonce rows; returns how many went. Errors -> 0. */
export const purgeExpiredNonces = (limit = 100) => purgeExpired('form_nonces', limit, 'form nonce');
