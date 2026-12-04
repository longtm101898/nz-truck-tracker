import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesTruckSearch, truckSearchTerms } from '../public/truck-search.js';

test('truck search matches plate and route fragments without case or accent differences', () => {
  const matches = query => matchesTruckSearch('KTR482', 'Napier → Taupō', truckSearchTerms(query));
  for (const query of ['KTR-482', ' napier  TAUPO ', '482 taupo', '']) assert.ok(matches(query), query);
  for (const query of ['napier hamilton', 'KTR-483', 'auckland']) assert.ok(!matches(query), query);
});
