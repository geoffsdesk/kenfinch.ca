/**
 * Address autocomplete via Geoapify (https://apidocs.geoapify.com/docs/geocoding/address-autocomplete/).
 * Pure helpers only; the network call lives in src/app/api/address/route.ts so
 * the API key never reaches the browser.
 */

export interface AddressSuggestion {
  /** Full display address, e.g. "1235 Lakeshore Road East, Oakville, ON L6J 1L5, Canada". */
  label: string;
  /** Street line, e.g. "1235 Lakeshore Road East". */
  line1: string;
  /** Locality line, e.g. "Oakville, ON L6J 1L5, Canada". */
  line2: string;
}

export const ADDRESS_QUERY_MIN = 3;
export const ADDRESS_QUERY_MAX = 120;
export const ADDRESS_SUGGESTION_LIMIT = 5;

/** Results are restricted to Canada and ranked by distance from central Oakville (lon, lat). */
const OAKVILLE: readonly [number, number] = [-79.6877, 43.4675];

/** Trimmed query, or null when it is too short or too long to send upstream. */
export function normalizeAddressQuery(raw: string | null | undefined): string | null {
  const q = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (q.length < ADDRESS_QUERY_MIN || q.length > ADDRESS_QUERY_MAX) return null;
  return q;
}

export function buildAutocompleteUrl(query: string, apiKey: string): string {
  const u = new URL('https://api.geoapify.com/v1/geocode/autocomplete');
  u.searchParams.set('text', query);
  u.searchParams.set('filter', 'countrycode:ca');
  u.searchParams.set('bias', `proximity:${OAKVILLE[0]},${OAKVILLE[1]}`);
  u.searchParams.set('limit', String(ADDRESS_SUGGESTION_LIMIT));
  u.searchParams.set('lang', 'en');
  u.searchParams.set('format', 'json');
  u.searchParams.set('apiKey', apiKey);
  return u.toString();
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * Maps a Geoapify response to suggestions. Accepts both `format=json`
 * (`{ results: [...] }`) and the GeoJSON default (`{ features: [{ properties }] }`),
 * drops entries without a display address, and removes duplicates.
 */
export function parseSuggestions(body: unknown): AddressSuggestion[] {
  if (!body || typeof body !== 'object') return [];
  const b = body as { results?: unknown; features?: unknown };
  const items: unknown[] = Array.isArray(b.results)
    ? b.results
    : Array.isArray(b.features)
      ? b.features.map((f) => (f && typeof f === 'object' ? (f as { properties?: unknown }).properties : null))
      : [];
  const seen = new Set<string>();
  const out: AddressSuggestion[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const label = text(r.formatted, 300);
    if (!label || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    out.push({ label, line1: text(r.address_line1, 200) || label, line2: text(r.address_line2, 200) });
    if (out.length >= ADDRESS_SUGGESTION_LIMIT) break;
  }
  return out;
}
