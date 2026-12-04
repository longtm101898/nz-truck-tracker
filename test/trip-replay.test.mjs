import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordTripFix, REPLAY_FIX_LIMIT, REPLAY_WINDOW_S, tripReplayFeatures } from '../public/trip-replay.js';

test('replay history skips duplicate, out-of-order and invalid GPS fixes', () => {
  const history = [];
  for (const [ts, m] of [[100, 0], [100, 550], [99, 550], [101, NaN], [NaN, 50], [105, 40]]) {
    recordTripFix(history, ts, m);
  }
  assert.deepEqual(history, [{ timestamp: 100, distanceM: 0 }, { timestamp: 105, distanceM: 40 }]);
});

test('replay history evicts fixes by count and time', () => {
  const history = [];
  for (let i = 0; i <= REPLAY_FIX_LIMIT; i++) recordTripFix(history, i, i * 100);
  assert.equal(history.length, REPLAY_FIX_LIMIT);
  assert.equal(history[0].timestamp, 1);
  recordTripFix(history, REPLAY_WINDOW_S + REPLAY_FIX_LIMIT, 0);
  assert.deepEqual(history.map(({ timestamp }) => timestamp), [REPLAY_FIX_LIMIT, REPLAY_WINDOW_S + REPLAY_FIX_LIMIT]);
  recordTripFix(history, 2 * REPLAY_WINDOW_S + REPLAY_FIX_LIMIT + 1, 50);
  assert.equal(history.length, 1);
});

test('replay shows only the cursor and recorded trail up to the slider position', () => {
  const points = [[174, -37], [174.1, -37.1], [174.2, -37.2]].map(p => ({ p }));
  const geometries = index => tripReplayFeatures(points, index).map(({ geometry }) => geometry);
  assert.deepEqual(geometries(0), [{ type: 'Point', coordinates: points[0].p }]);
  assert.deepEqual(geometries(1), [
    { type: 'LineString', coordinates: [points[0].p, points[1].p] },
    { type: 'Point', coordinates: points[1].p },
  ]);
  assert.deepEqual(geometries(-1), []);
});
