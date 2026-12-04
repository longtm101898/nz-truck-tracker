import assert from 'node:assert/strict';
import test from 'node:test';
import { affectedRoadRoutes, fetchRoadEvents, roadEventAnchor, roadEventKey } from '../public/road-events.js';

const event = (type, coordinates) => ({ type: 'Feature', geometry: { type, coordinates }, properties: {} });
const collection = (features, properties) => ({ type: 'FeatureCollection', features, properties });
const point = event('Point', [175.05, -40.0005]);
const line = event('LineString', [[175.06, -39.98], [175.06, -40.02]]);
const multiline = event('MultiLineString', [[[175, -41], [175.1, -41]], [[175.06, -39.98], [175.06, -40.02]]]);

test('road events request both active layers and follow ArcGIS transfer-limit flags', async t => {
  const calls = [];
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    assert.equal(signal, controller.signal);
    const { pathname, searchParams: p } = new URL(url);
    assert.equal(p.get('where'), "status='Active'");
    assert.equal(p.get('outSR'), '4326');
    assert.equal(p.get('orderByFields'), 'OBJECTID');
    const key = pathname.split('/').at(-2) + ':' + p.get('resultOffset');
    calls.push(key);
    const data = {
      '0:0': collection([point, event('Point', [0, 100])], { exceededTransferLimit: true }),
      '0:2000': collection([]),
      '1:0': collection([line, multiline, event('LineString', [[0, 0]]), event('Polygon', [])]),
    };
    assert.ok(data[key]);
    return Response.json(data[key]);
  });
  const events = await fetchRoadEvents(controller.signal);
  assert.deepEqual(events.map(({ properties: { roadEventLayer, ...properties }, ...feature }) => ({ ...feature, properties })), [point, line, multiline]);
  assert.deepEqual(events.map(({ properties }) => properties.roadEventLayer), [0, 1, 1]);
  assert.deepEqual(calls.sort(), ['0:0', '0:2000', '1:0']);
});

test('road event identity is stable per source layer and independent of display fields', () => {
  const point = { roadEventLayer: 0, OBJECTID: 42, locationArea: 'Old name' };
  assert.equal(roadEventKey(point), roadEventKey({ ...point, locationArea: 'New name' }));
  assert.notEqual(roadEventKey(point), roadEventKey({ ...point, roadEventLayer: 1 }));
  assert.equal(roadEventKey({ roadEventLayer: 0 }), null);
  assert.equal(roadEventKey(null), null);
});

test('road event anchors use the point or start of the first line', () => {
  const start = [174.76, -36.85], end = [174.78, -36.85];
  assert.deepEqual(roadEventAnchor({ type: 'Point', coordinates: start }), start);
  assert.deepEqual(roadEventAnchor({ type: 'LineString', coordinates: [start, end] }), start);
  assert.deepEqual(roadEventAnchor({ type: 'MultiLineString', coordinates: [[start, end], [end, start]] }), start);
});

test('road events reject a failed or invalid layer instead of returning partial data', async t => {
  const fetchStub = t.mock.method(globalThis, 'fetch', async url =>
    url.includes('/0/query') ? Response.json(collection([point])) : new Response(null, { status: 503 }));
  await assert.rejects(fetchRoadEvents(), /503/);
  fetchStub.mock.mockImplementation(async () => Response.json({ error: { code: 400 } }));
  await assert.rejects(fetchRoadEvents(), /Invalid road-event feed/);
});

test('matches points near a route segment and lines crossing between vertices', () => {
  const routes = [['near', [[175, -40], [175.1, -40]]], ['other', [[175, -40.05], [175.1, -40.05]]]];
  for (const feature of [point, line, multiline]) {
    assert.deepEqual([...affectedRoadRoutes([feature], routes)], ['near']);
  }
  const tooFar = event('Point', [175.05, -40.0015]);
  const beyondEnd = event('Point', [175.103, -40]);
  assert.deepEqual([...affectedRoadRoutes([tooFar, beyondEnd], routes)], []);
});
