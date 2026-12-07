import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const site = resolve(process.argv[2] ?? 'dist');
const cases = process.argv.slice(3);
const mapStyle = 'https://tiles.openfreemap.org/styles/liberty';
const roadService = 'https://services.arcgis.com/CXBb7LAjgIIdcsPt/arcgis/rest/services/NZTA_Highway_Information/FeatureServer';
const mime = { html: 'text/html', js: 'application/javascript', css: 'text/css', geojson: 'application/geo+json' };
const index = await readFile(resolve(site, 'index.html'), 'utf8');
const library = [...new Set(index.match(/https:\/\/unpkg\.com\/maplibre-gl@[\d.]+\/dist\/maplibre-gl\.(?:css|js)/g))];
assert.equal(library.length, 2, 'expected the pinned MapLibre JS and CSS in index.html');
const localLibrary = new Map(await Promise.all(library.map(async url => {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  assert.ok(response.ok, `Could not download pinned MapLibre: ${response.status} ${url}`);
  return [basename(url), Buffer.from(await response.arrayBuffer())];
})));

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  const json = body => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  if (pathname === '/map-style') return json({
    version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#dbeafe' } }],
  });
  if (/^\/road-fixture\/[01]\/query$/.test(pathname)) return json({
    type: 'FeatureCollection',
    features: pathname.includes('/0/') ? [{
      type: 'Feature', geometry: { type: 'Point', coordinates: [174.76, -36.85] },
      properties: { OBJECTID: 1, locationArea: 'Auckland', eventType: 'Roadworks', impact: 'Delayed' },
    }] : [],
  });
  const name = pathname === '/' ? 'index.html' : pathname.slice(1);
  const type = mime[name.split('.').at(-1)];
  if (name.includes('/') || !type) return res.writeHead(404).end();
  try {
    let body = localLibrary.get(name) ?? await readFile(resolve(site, name));
    if (name === 'index.html') body = library.reduce((html, url) => html.replaceAll(url, `/${basename(url)}`), index);
    if (name === 'app.js') body = body.toString().replace(mapStyle, `http://127.0.0.1:${server.address().port}/map-style`);
    if (name === 'road-events.js') body = body.toString().replace(roadService, '/road-fixture');
    res.writeHead(200, { 'Content-Type': type }).end(body);
  } catch (err) {
    res.writeHead(err.code === 'ENOENT' ? 404 : 500).end();
  }
});

async function until(probe, reason) {
  const end = Date.now() + 12000;
  do {
    const value = await probe();
    if (value) return value;
    await delay(60);
  } while (Date.now() < end);
  assert.fail(reason);
}

async function withPage(port, width, height, run, dark = false) {
  const origin = `http://127.0.0.1:${port}`;
  const target = await (await fetch(`${origin}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    ws.addEventListener('open', ok, { once: true });
    ws.addEventListener('error', fail, { once: true });
  });
  const pending = new Map();
  let seq = 0;
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const complete = pending.get(message.id);
    if (complete) complete(message);
  });
  function call(method, params = {}) {
    return new Promise((ok, fail) => {
      const id = ++seq;
      const timeout = setTimeout(() => { pending.delete(id); fail(new Error(`CDP timed out: ${method}`)); }, 15000);
      pending.set(id, ({ result, error }) => {
        clearTimeout(timeout);
        pending.delete(id);
        if (error) fail(new Error(`${method}: ${error.message}`));
        else ok(result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  async function point(selector) {
    const r = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    return r;
  }
  async function tap(selector) {
    await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await point(selector)] });
    await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  try {
    await call('Page.bringToFront');
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
    await call('Emulation.setTouchEmulationEnabled', { enabled: true });
    await call('Emulation.setEmulatedMedia', { features: [
      { name: 'prefers-reduced-motion', value: 'reduce' },
      { name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' },
    ] });
    await call('Network.enable');
    await call('Network.setBlockedURLs', { urls: ['https://*'] });
    await call('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
    const ready = '!!window.__tracker?.map && document.querySelectorAll("#truckList button").length === 7';
    await until(() => evaluate(ready), 'map and simulated fleet did not load');
    assert.deepEqual(await evaluate('[innerWidth, innerHeight]'), [width, height]);
    await run({ call, evaluate, point, tap, waitFor: (expression, reason) => until(() => evaluate(expression), reason) });
  } finally {
    ws.close();
    await fetch(`${origin}/json/close/${target.id}`);
  }
}

const tests = {
  close: [844, 390, async ({ evaluate, tap, waitFor }) => {
    const overview = await evaluate('window.__tracker.map.getZoom()');
    await evaluate('document.querySelector("#truckList button").click()');
    assert.ok(await evaluate('window.__tracker.map.getZoom() > 10 && window.__tracker.map.getPadding().right > 0'));
    await tap('#closePanel');
    await waitFor('!window.__tracker.selectedId', 'center tap on Close did not close truck details');
    assert.ok(Math.abs(await evaluate('window.__tracker.map.getZoom()') - overview) < 0.1, 'Close did not restore the overview zoom');
  }],
  roads: [320, 430, async ({ tap, waitFor }) => {
    await tap('#showRoadEvents');
    await waitFor('!document.querySelector("#roadEventsBrowse").hidden', 'NZTA fixture did not load');
    await tap('#roadEventsBrowse summary');
    await waitFor('document.querySelector("#roadEventsBrowse").open', 'fleet sidebar blocked the center tap on Browse road events');
    await tap('#roadEventsList button');
    await waitFor('!!document.querySelector(".maplibregl-popup-content")', 'tapping an event did not open its popup');
  }],
  dark: [390, 844, async ({ call, evaluate, point }) => {
    const selector = '#truckList button';
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...await point(selector) });
    assert.deepEqual(await evaluate(`(() => {
      const row = document.querySelector('${selector}');
      return [matchMedia('(hover:none)').matches, row.matches(':hover'), row.classList.contains('active')];
    })()`), [true, true, false]);
    assert.equal(await evaluate(`(() => {
      const style = getComputedStyle(document.querySelector('${selector}'));
      const raised = style.getPropertyValue('--raised').trim().slice(1).match(/../g).map(v => parseInt(v, 16));
      return style.backgroundColor === 'rgb(' + raised.join(', ') + ')';
    })()`), true, 'secondary-pointer hover did not use the dark raised surface');
  }, true],
  gps: [390, 844, async ({ evaluate, waitFor }) => {
    const plate = await evaluate(`(() => {
      const { vehicles, routes } = window.__tracker;
      const [truck, stale] = vehicles.values();
      const now = Date.now() / 1000;
      truck.tripFixes = [{ timestamp: now - 60, distanceM: 0 },
        { timestamp: now, distanceM: routes.get(truck.routeId).line.length }];
      document.querySelector('#truckList button[data-id="' + truck.id + '"]').click();
      document.querySelector('#replayToggle').click();
      document.querySelector('#replaySeek').focus();
      const old = performance.now() - 120000;
      Object.defineProperty(stale, 'anchorAt', { get: () => old, set: () => {} });
      return stale.plate;
    })()`);
    await waitFor('!document.querySelector("#staleSignalAlert").hidden', 'GPS signal-loss alert did not appear');
    assert.ok((await evaluate('document.querySelector("#staleSignalMessage").textContent')).includes(plate));
    assert.equal(await evaluate('document.activeElement.id'), 'replaySeek', 'GPS alert stole focus from the replay slider');
    assert.equal(await evaluate('document.querySelector("#replayControls").hidden'), false, 'GPS alert exited replay');
  }],
};

const profile = await mkdtemp(resolve(tmpdir(), 'nztt-chrome-'));
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const chrome = spawn(process.env.CHROME_PATH ?? 'google-chrome', [
    '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore'] });
  const closed = new Promise(ok => { chrome.once('error', ok); chrome.once('close', ok); });
  try {
    const port = await Promise.race([
      until(async () => (await readFile(resolve(profile, 'DevToolsActivePort'), 'utf8').catch(err => {
        if (err.code !== 'ENOENT') throw err;
        return '';
      })).split('\n')[0], 'Chrome did not open its debugging port'),
      closed.then(err => { throw err instanceof Error ? err : new Error('Chrome exited before it was ready'); }),
    ]);
    for (const name of cases.length ? cases : Object.keys(tests)) {
      assert.ok(Object.hasOwn(tests, name), `Unknown smoke test: ${name}`);
      const [width, height, run, dark] = tests[name];
      await withPage(port, width, height, async page => {
        await run(page);
        if (process.env.SMOKE_SCREENSHOTS) {
          const { data } = await page.call('Page.captureScreenshot', { format: 'png' });
          await writeFile(resolve(process.env.SMOKE_SCREENSHOTS, `smoke-${name}.png`), Buffer.from(data, 'base64'));
        }
      }, dark);
      console.log(`PASS ${name} (${width}×${height})`);
    }
  } finally {
    chrome.kill();
    await closed;
  }
} finally {
  server.close();
  await rm(profile, { recursive: true, force: true });
}
