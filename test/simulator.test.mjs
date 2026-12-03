import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pointAt, prepare, project } from '../public/geo.js';
import { FleetSimulator } from '../public/sim.js';

const routes = JSON.parse(readFileSync(new URL('../data/routes.geojson', import.meta.url), 'utf8'));

test('route interpolation and projection agree on a straight section', () => {
  const line = prepare([[174, -37], [174, -37], [174.01, -37]]);
  assert.equal(line.coords.length, 2);
  const result = project(line, pointAt(line, line.length / 2).p);
  assert.ok(result.distToLine < 0.01);
  assert.ok(Math.abs(result.along - line.length / 2) < 0.01);
});

test('simulator sends every vehicle in a snapshot and due vehicles in a differential', () => {
  const sim = new FleetSimulator(routes);
  const snapshot = sim.snapshot();
  assert.equal(snapshot.header.incrementality, 'FULL_DATASET');
  assert.equal(snapshot.entity.length, routes.features.length);
  assert.equal(new Set(snapshot.entity.map(entity => entity.id)).size, snapshot.entity.length);
  sim.trucks.forEach((truck, index) => { truck.nextPingAt = index ? Infinity : 0; });
  const delta = sim.tick();
  assert.equal(delta.header.incrementality, 'DIFFERENTIAL');
  assert.deepEqual(delta.entity.map(entity => entity.id), [snapshot.entity[0].id]);
});
