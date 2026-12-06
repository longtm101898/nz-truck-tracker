import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overviewCamera, sidePanelPadding } from '../public/map-layout.js';

test('overview stops the selection animation and clears its padding before fitting', () => {
  const bounds = [[166.3, -47.4], [178.6, -34.3]];
  const padding = { top: 24, right: 60, bottom: 24, left: 378 };
  const unpadded = { top: 0, right: 0, bottom: 0, left: 0 };
  let moving = true;
  let currentPadding = { top: 24, right: 410, bottom: 64, left: 217 };
  const camera = { center: [172.45, -40.85], zoom: 4 };
  const map = {
    stop() { moving = false; },
    setPadding(value) { currentPadding = value; },
    cameraForBounds(value, options) {
      assert.equal(moving, false);
      assert.deepEqual(currentPadding, unpadded);
      assert.deepEqual(value, bounds);
      assert.deepEqual(options, { padding });
      return camera;
    },
  };
  assert.deepEqual(overviewCamera(map, bounds, padding), { ...camera, padding: unpadded });
});

test('short landscape selection fits between side panels when the central gutter is wide enough', () => {
  assert.deepEqual(sidePanelPadding(844, { top: 12, right: 362, bottom: 180 }, { left: 442 }),
    { top: 24, bottom: 64, left: 370, right: 410 });
});

test('short landscape selection uses room below road events when the central gutter is narrow', () => {
  assert.deepEqual(sidePanelPadding(568, { top: 12, right: 210, bottom: 110 }, { left: 281 }),
    { top: 122, bottom: 32, left: 24, right: 299 });
});
