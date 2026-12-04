import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesTruckSearch, truckSearchTerms } from '../public/truck-search.js';

test('truck search matches plate and route fragments without case or accent differences', () => {
  const matches = query => matchesTruckSearch('KTR482', 'Napier → Taupō', truckSearchTerms(query));
  for (const query of ['KTR-482', ' napier  TAUPO ', '482 taupo', '']) assert.ok(matches(query), query);
  for (const query of ['napier hamilton', 'KTR-483', 'auckland']) assert.ok(!matches(query), query);
});

test('an explicit arrow matches the origin and destination in order', () => {
  const matches = query => matchesTruckSearch('KTR482', 'Auckland → Hamilton', truckSearchTerms(query));
  for (const arrow of ['→', '->', '>']) {
    assert.ok(matches(`auck ${arrow} hamil`), arrow);
    assert.ok(!matches(`Hamilton${arrow}Auckland`), arrow);
    assert.ok(!matches(`KTR482 ${arrow} Hamilton`), arrow);
  }
  assert.ok(matches('Hamilton Auckland'));
  assert.ok(!matches('→ Hamilton'));
});
