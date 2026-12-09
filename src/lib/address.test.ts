/**
 * Address autocomplete helpers. Run with `npm run test:unit`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAddressQuery, buildAutocompleteUrl, parseSuggestions } from './address';

test('normalizeAddressQuery: trims, collapses whitespace, enforces length bounds', () => {
  assert.equal(normalizeAddressQuery('  1235   Lakeshore  Rd '), '1235 Lakeshore Rd');
  assert.equal(normalizeAddressQuery('12'), null);
  assert.equal(normalizeAddressQuery(''), null);
  assert.equal(normalizeAddressQuery(null), null);
  assert.equal(normalizeAddressQuery('x'.repeat(121)), null);
  assert.equal(normalizeAddressQuery('x'.repeat(120))?.length, 120);
});

test('buildAutocompleteUrl: Canada only, biased to Oakville, key and text encoded', () => {
  const u = new URL(buildAutocompleteUrl('1235 Lakeshore Rd E & Maple', 'k/e+y'));
  assert.equal(u.origin + u.pathname, 'https://api.geoapify.com/v1/geocode/autocomplete');
  assert.equal(u.searchParams.get('text'), '1235 Lakeshore Rd E & Maple');
  assert.equal(u.searchParams.get('filter'), 'countrycode:ca');
  assert.equal(u.searchParams.get('bias'), 'proximity:-79.6877,43.4675');
  assert.equal(u.searchParams.get('limit'), '5');
  assert.equal(u.searchParams.get('format'), 'json');
  assert.equal(u.searchParams.get('apiKey'), 'k/e+y');
});

test('parseSuggestions: json and geojson shapes, de-duplicated, junk ignored, capped at five', () => {
  const json = {
    results: [
      { formatted: '1235 Lakeshore Road East, Oakville, ON L6J 1L5, Canada', address_line1: '1235 Lakeshore Road East', address_line2: 'Oakville, ON L6J 1L5, Canada' },
      { formatted: '1235 lakeshore road east, oakville, on l6j 1l5, canada' }, // duplicate by case
      { address_line1: 'no formatted field' },
      null,
      'text',
      { formatted: 'Lakeshore Road East, Oakville, ON, Canada' },
    ],
  };
  assert.deepEqual(parseSuggestions(json), [
    { label: '1235 Lakeshore Road East, Oakville, ON L6J 1L5, Canada', line1: '1235 Lakeshore Road East', line2: 'Oakville, ON L6J 1L5, Canada' },
    { label: 'Lakeshore Road East, Oakville, ON, Canada', line1: 'Lakeshore Road East, Oakville, ON, Canada', line2: '' },
  ]);

  const geojson = { type: 'FeatureCollection', features: [{ properties: { formatted: '10 Main St, Oakville, ON, Canada', address_line1: '10 Main St', address_line2: 'Oakville, ON, Canada' } }, { properties: null }] };
  assert.deepEqual(parseSuggestions(geojson), [{ label: '10 Main St, Oakville, ON, Canada', line1: '10 Main St', line2: 'Oakville, ON, Canada' }]);

  const many = { results: Array.from({ length: 9 }, (_, i) => ({ formatted: `${i} Elm St, Oakville, ON, Canada` })) };
  assert.equal(parseSuggestions(many).length, 5);

  for (const junk of [null, undefined, 'x', 42, {}, { results: 'nope' }, { error: 'Unauthorized', statusCode: 401 }]) assert.deepEqual(parseSuggestions(junk), []);
});
