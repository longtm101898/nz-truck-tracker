import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SseClients } from '../sse.mjs';

test('backpressure drops only the blocked SSE client', () => {
  class Response extends EventEmitter {
    constructor(writable) { super(); this.writable = writable; this.chunks = []; }
    write(data) { this.chunks.push(data); return this.writable; }
    destroy() { this.destroyed = true; this.emit('close'); }
  }
  const clients = new SseClients();
  const blocked = new Response(false), healthy = new Response(true);
  clients.add(blocked); clients.add(healthy);
  clients.broadcast('first');
  clients.broadcast('second');
  assert.equal(blocked.destroyed, true);
  assert.deepEqual(blocked.chunks, ['first']);
  assert.deepEqual(healthy.chunks, ['first', 'second']);
  assert.equal(clients.size, 1);
  healthy.emit('close');
  assert.equal(clients.size, 0);
});

test('HEAD returns SSE headers without occupying the stream slot', { timeout: 5000 }, async (t) => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', MAX_SSE_CLIENTS: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exit = once(child, 'exit');
  t.after(async () => { child.kill(); await exit; });
  const stdout = createInterface({ input: child.stdout });
  const [line] = await once(stdout, 'line', { signal: AbortSignal.timeout(2000) });
  const [, port] = /localhost:(\d+)/.exec(line);
  const url = `http://127.0.0.1:${port}/api/stream`;
  const head = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(2000) });
  assert.equal(head.status, 200);
  assert.match(head.headers.get('content-type'), /text\/event-stream/);
  assert.equal(await head.text(), '');

  const get = await fetch(url, { signal: AbortSignal.timeout(2000) });
  assert.equal(get.status, 200);
  const reader = get.body.getReader();
  t.after(() => reader.cancel());
  const decoder = new TextDecoder();
  let received = '', snapshot;
  while (!snapshot) {
    const { done, value } = await reader.read();
    assert.equal(done, false);
    received += decoder.decode(value, { stream: true });
    snapshot = /event: vehicle_positions\ndata: (.+)\n\n/.exec(received);
  }
  const feed = JSON.parse(snapshot[1]);
  assert.equal(feed.header.incrementality, 'FULL_DATASET');
  assert.equal(feed.entity.length, 7);
  await reader.cancel();
});
