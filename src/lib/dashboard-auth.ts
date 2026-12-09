/**
 * Password gate shared by the /ken dashboard API routes.
 *
 * There is deliberately no default password: when DASHBOARD_PASSWORD is not
 * set, every request is refused. (The lead inbox and Ken's contact database
 * sit behind this check, and the repository is public.)
 */

import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (s: string) => createHash('sha256').update(s).digest();

let warned = false;

export function dashboardPasswordOk(given: unknown): boolean {
  const expected = process.env.DASHBOARD_PASSWORD;
  if (!expected) {
    if (!warned) {
      warned = true;
      console.error('DASHBOARD_PASSWORD is not set: the /ken dashboard is locked until it is configured.');
    }
    return false;
  }
  if (typeof given !== 'string' || !given) return false;
  // Compare digests so the check takes the same time whatever was sent.
  return timingSafeEqual(digest(given), digest(expected));
}
