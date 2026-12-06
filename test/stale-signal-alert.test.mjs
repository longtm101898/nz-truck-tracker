import assert from 'node:assert/strict';
import test from 'node:test';
import { staleSignalTransition } from '../public/stale-signal-alert.js';

const a = { id: 'truck-1', plate: 'KTR482' };
const b = { id: 'truck-2', plate: 'MHL915' };
const c = { id: 'truck-3', plate: 'NZT207' };

test('an initial snapshot seeds stale trucks without announcing them', () => {
  const { current, incoming } = staleSignalTransition(null, [a], true);
  assert.deepEqual(current, new Set([a.id]));
  assert.deepEqual(incoming, []);
});

test('a timer update groups new losses and repeated renders do not announce them again', () => {
  const baseline = staleSignalTransition(null, [a], true);
  const alert = staleSignalTransition(baseline.current, [a, b, c], true);
  assert.deepEqual(alert.incoming, [b, c]);
  assert.deepEqual(staleSignalTransition(alert.current, [c, b, a], true).incoming, []);
});

test('a truck can alert again after recovery, using its ID rather than its plate', () => {
  const stale = staleSignalTransition(new Set(), [a], true);
  const sameTruck = staleSignalTransition(stale.current, [{ ...a, plate: 'UPDATED' }], true);
  assert.deepEqual(sameTruck.incoming, []);
  const healthy = staleSignalTransition(sameTruck.current, [], true);
  assert.equal(healthy.recovered, true);
  assert.deepEqual(staleSignalTransition(healthy.current, [a], true).incoming, [a]);
});

test('offline and hidden updates, reconnect snapshots and tab restoration do not replay losses', () => {
  const baseline = staleSignalTransition(null, [], true);
  const muted = staleSignalTransition(baseline.current, [a], false);
  assert.deepEqual(muted.incoming, []);
  const reconnect = staleSignalTransition(null, [a, b], false);
  assert.deepEqual(reconnect.incoming, []);
  const visible = staleSignalTransition(null, [a, b], true);
  assert.deepEqual(visible.incoming, []);
  assert.deepEqual(staleSignalTransition(visible.current, [a, b, c], true).incoming, [c]);
});
