import { NextRequest, NextResponse } from 'next/server';
import { buildAutocompleteUrl, normalizeAddressQuery, parseSuggestions } from '@/lib/address';
import { readRequestMeta } from '@/lib/leads/request-meta';
import { ipTrustedForRate } from '@/lib/leads/spam';
import { bumpCounter } from '@/lib/leads/ratelimit';

export const dynamic = 'force-dynamic';

/** Suggestion lookups allowed per network in a 10-minute window (a person typing an address uses a handful). */
const WINDOW_MS = 600_000;
const MAX_PER_WINDOW = 90;
const UPSTREAM_TIMEOUT_MS = 4000;

/**
 * Address suggestions for the valuation form: GET /api/address?q=1235+lakesh
 *
 * A thin proxy in front of Geoapify so GEOAPIFY_API_KEY stays on the server.
 * It always answers 200 with `{ suggestions: [] }` when it cannot help (no key
 * configured, upstream error, rate limit): the address field is a plain text
 * input first and suggestions are a convenience on top.
 */
export async function GET(req: NextRequest) {
  const empty = (extra: Record<string, unknown> = {}) => NextResponse.json({ suggestions: [], ...extra }, { headers: { 'Cache-Control': 'no-store' } });

  const apiKey = process.env.GEOAPIFY_API_KEY;
  if (!apiKey) return empty({ enabled: false });

  // Browsers label cross-site requests; other sites have no business calling this.
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return empty();

  const query = normalizeAddressQuery(req.nextUrl.searchParams.get('q'));
  if (!query) return empty();

  const meta = await readRequestMeta();
  if (meta?.ip && ipTrustedForRate(meta.ipSource)) {
    const count = await bumpCounter('ip', `address:${meta.ip}`, WINDOW_MS);
    if (count !== null && count > MAX_PER_WINDOW) return empty({ limited: true });
  }

  try {
    const res = await fetch(buildAutocompleteUrl(query, apiKey), { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS), cache: 'no-store' });
    if (!res.ok) {
      console.error('address autocomplete upstream status:', res.status);
      return empty();
    }
    const suggestions = parseSuggestions(await res.json());
    // The same prefix gives the same answer for a while; let the visitor's browser reuse it.
    return NextResponse.json({ suggestions }, { headers: { 'Cache-Control': 'private, max-age=300' } });
  } catch (err) {
    console.error('address autocomplete failed:', (err as Error).message);
    return empty();
  }
}
