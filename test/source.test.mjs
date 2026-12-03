import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sseSource } from '../public/source.js';

test('SSE waits for a snapshot, tolerates heartbeats, and reconnects after silence', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const instances = [];
  class Stream extends EventTarget {
    constructor() { super(); instances.push(this); }
    close() { this.closed = true; }
    send(type, data) { this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) })); }
  }
  const original = globalThis.EventSource;
  globalThis.EventSource = Stream;
  t.after(() => {
    if (original === undefined) delete globalThis.EventSource;
    else globalThis.EventSource = original;
  });
  const statuses = [], feeds = [];
  const source = sseSource('/api/stream', { onConfig() {}, onStatus: status => statuses.push(status), onFeed: feed => feeds.push(feed) });
  const [stream] = instances;
  const full = { header: { incrementality: 'FULL_DATASET' }, entity: [] };
  const delta = { header: { incrementality: 'DIFFERENTIAL' }, entity: [] };
  stream.send('vehicle_positions', delta);
  stream.send('heartbeat', {});
  assert.deepEqual(statuses, ['connecting']);
  assert.deepEqual(feeds, []);
  stream.send('vehicle_positions', full);
  assert.deepEqual(statuses, ['connecting', 'live']);
  t.mock.timers.tick(30000);
  stream.send('heartbeat', {});
  t.mock.timers.tick(34000);
  assert.equal(stream.closed, undefined);
  t.mock.timers.tick(1000);
  assert.equal(stream.closed, true);
  assert.equal(statuses.at(-1), 'offline');
  t.mock.timers.tick(1000);
  assert.equal(instances.length, 2);
  stream.send('vehicle_positions', full);
  assert.deepEqual(feeds, [full]);
  instances[1].send('vehicle_positions', full);
  assert.deepEqual(statuses, ['connecting', 'live', 'offline', 'connecting', 'live']);
  assert.deepEqual(feeds, [full, full]);
  source.close();
  t.mock.timers.tick(36000);
  assert.equal(instances.length, 2);
});
