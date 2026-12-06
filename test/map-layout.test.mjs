import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sidePanelPadding } from '../public/map-layout.js';

test('short landscape selection fits between side panels when the central gutter is wide enough', () => {
  assert.deepEqual(sidePanelPadding(844, { top: 12, right: 362, bottom: 180 }, { left: 442 }),
    { top: 24, bottom: 64, left: 370, right: 410 });
});

test('short landscape selection uses room below road events when the central gutter is narrow', () => {
  assert.deepEqual(sidePanelPadding(568, { top: 12, right: 210, bottom: 110 }, { left: 281 }),
    { top: 122, bottom: 32, left: 24, right: 299 });
});
