// Client: receives GTFS-RT-like VehiclePosition feeds, snaps each GPS ping onto the route,
// and animates markers smoothly with dead-reckoning + requestAnimationFrame.
import config from './config.js';
import { ALL, NEEDS_ATTENTION, compareFleetEntries, fleetCategory, fleetFilter } from './fleet-priority.js';
import * as Geo from './geo.js';
import { affectedRoadRoutes, fetchRoadEvents, roadEventAnchor, roadEventKey } from './road-events.js';
import { sseSource, localSource } from './source.js';
import { staleSignalTransition } from './stale-signal-alert.js';
import { recordTripFix, tripReplayFeatures } from './trip-replay.js';
import { matchesTruckSearch, truckSearchTerms } from './truck-search.js';

const STYLE = 'https://tiles.openfreemap.org/styles/liberty';   // OpenFreeMap: free, no API key
const COLORS = ['#2563eb', '#db2777', '#059669', '#d97706', '#7c3aed', '#0891b2', '#dc2626', '#4d7c0f'];
const NZ_TZ = 'Pacific/Auckland';
const LOCALE = 'en-NZ';
const TRUCK_FACTOR = 1.1;       // trucks are ~10% slower than OSRM's car-profile duration
const NZ_BOUNDS = [[166.3, -47.4], [178.6, -34.3]];   // mainland NZ
const TAP_PX = 18;              // half-size of the hit box around a click/tap (trucks are small on phones)
const phone = window.matchMedia('(max-width: 700px), (max-width: 950px) and (max-height: 420px)');
const shortPhone = window.matchMedia('(max-width: 950px) and (max-height: 420px)');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const isPhone = () => phone.matches;
// leave room for the overlays so the whole country is visible next to them
const homePadding = () => shortPhone.matches
  ? { top: 24, right: 60, bottom: 24, left: Math.round(innerWidth * 0.42) + 24 }
  : isPhone()
  ? { top: 20, right: 20, left: 20, bottom: Math.round(window.innerHeight * 0.56) + 48 }
  : { top: 30, right: 60, bottom: 30, left: 330 };
const homeCamera = () => ({ ...map.cameraForBounds(NZ_BOUNDS, { padding: homePadding() }), padding: { top: 0, right: 0, bottom: 0, left: 0 } });
const SNAP_JUMP_M = 8000;       // if the marker is this far off, jump instead of animating
const CATCH_UP_S = 2;           // time constant for closing the gap to the dead-reckoned target
const TRUCK_UPDATE_MS = 1000 / 30;
const FOLLOW_UPDATE_MS = 1000 / 15;
const MAP_LIBRARY_TIMEOUT_MS = 4000;
const BASEMAP_TIMEOUT_MS = 15000;
const ROAD_REFRESH_MS = 120000;
const ROAD_TIMEOUT_MS = 8000;
const REPLAY_STEP_MS = 750;

const $ = (id) => document.getElementById(id);
const routes = new Map();       // route_id -> { feature, line, color, name, from, to }
const vehicles = new Map();     // vehicle id -> state
let simSpeed = 1, staleMs = 75000, selectedId = null, lastFrame = null, pingsDirty = true, follow = true;
let trucksDirty = true, lastTrucksAt = -Infinity, lastTraveledAt = -Infinity, traveledDist = null, lastFollowAt = -Infinity;
let map = null, returnFocus = null;
let motionPaused = false;
let roadFeatures = [], affectedRoutes = new Set(), roadRequest = null, roadTimer, roadPopup;
let replay = null;
let selectionFitFrame = 0;
const reduceAnimation = () => reducedMotion.matches || motionPaused;

// Truck icon drawn on a canvas, nose pointing up (= bearing 0), coloured per route.
function truckIcon(color) {
  const s = 64, c = document.createElement('canvas'); c.width = c.height = s; const g = c.getContext('2d');
  const rr = (x, y, w, h, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
  g.translate(s / 2, s / 2);
  g.fillStyle = 'rgba(0,0,0,.25)'; g.beginPath(); g.ellipse(2, 3, 13, 25, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = color; g.strokeStyle = '#fff'; g.lineWidth = 3;
  rr(-11, -8, 22, 32, 3); g.fill(); g.stroke();      // cargo box
  rr(-10, -26, 20, 16, 5); g.fill(); g.stroke();     // cab
  g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(-7, -23, 14, 5);   // windscreen
  return g.getImageData(0, 0, s, s);
}
const empty = () => ({ type: 'FeatureCollection', features: [] });
const fc = (features) => ({ type: 'FeatureCollection', features });

async function init() {
  $('closePanel').onclick = () => select(null);
  motionPaused = $('pauseMotion').checked;
  setFollow(!reduceAnimation());
  $('pauseMotion').onchange = $('panelPauseMotion').onchange = (e) => {
    motionPaused = e.target.checked;
    syncMotion();
  };
  syncMotion();
  $('follow').onchange = (e) => setFollow(e.target.checked);
  $('replayToggle').onclick = toggleReplay;
  $('replayPlay').onclick = toggleReplayPlayback;
  $('replaySeek').oninput = (e) => {
    if (!replay) return;
    replay.index = Number(e.target.value);
    replay.nextAt = null;
    renderReplayCursor();
  };
  $('showPings').onchange = syncPingsVisibility;
  $('retryMap').onclick = () => { $('mapStatus').focus(); loadMap(); };
  $('showRoadEvents').onchange = syncRoadEvents;
  $('retryRoadEvents').onclick = () => { $('showRoadEvents').focus(); refreshRoadEvents(); };
  if ($('showRoadEvents').checked) syncRoadEvents();
  for (const [filter, { button }] of fleetFilters) {
    button.onclick = () => {
      const hash = `#fleet=${filter}`;
      if (location.hash !== hash) location.hash = hash;
    };
  }
  window.addEventListener('hashchange', syncFleetFilter);
  const alert = $('staleSignalAlert');
  $('viewStaleSignals').onclick = () => fleetFilters.get(NEEDS_ATTENTION).button.click();
  $('dismissStaleSignalAlert').onclick = () => {
    if (alert.contains(document.activeElement)) $('showRoadEvents').focus();
    alert.hidden = true;
    $('fleetAnnouncement').textContent = '';
  };
  document.addEventListener('visibilitychange', () => {
    previousAttention = null;
    $('fleetAnnouncement').textContent = '';
    renderList();
  });
  const search = $('truckSearch');
  search.addEventListener('input', syncTruckSearch);
  syncTruckSearch();
  syncFleetFilter();
  $('truckList').addEventListener('click', (e) => {
    const button = e.target.closest('button[data-id]');
    if (button) select(button.dataset.id, button);
  });
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    if (e.key === 'Escape' && e.target === search && search.value) {
      e.preventDefault();
      search.value = '';
      syncTruckSearch();
      return;
    }
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !$('sidebar').inert
      && !e.target.closest?.('input, textarea, select, [role="textbox"]') && !e.target.isContentEditable) {
      e.preventDefault();
      search.focus();
      return;
    }
    if (e.key === 'Escape' && selectedId) { e.preventDefault(); select(null); }
  });
  phone.addEventListener('change', syncSidebar);
  const selectionLayout = new ResizeObserver(scheduleSelectionFit);
  selectionLayout.observe($('panel'));
  selectionLayout.observe($('roadEventsPanel'));
  selectionLayout.observe($('sidebar'));
  $('roadEventsBrowse').addEventListener('toggle', scheduleSelectionFit);
  reducedMotion.addEventListener('change', syncMotion);
  let routesFC;
  try {
    const res = await fetch(config.routesUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    routesFC = await res.json();
    routesFC.features.forEach((f, i) => {
      const [from, to] = String(f.properties.name).split(/\s*→\s*/);
      routes.set(f.properties.id, { feature: f, line: Geo.prepare(f.geometry.coordinates), color: COLORS[i % COLORS.length], name: f.properties.name, from, to });
    });
  } catch (err) { setStatus('offline', `Could not load routes (${err.message})`); loadMap(); return; }
  if (roadFeatures.length) applyRoadEvents(roadFeatures);
  loadMap();
  requestAnimationFrame(frame);
  setInterval(renderList, 2000);

  const handlers = { onConfig, onFeed, onStatus: setStatus };
  try {
    if (config.mode === 'local') await localSource(routesFC, config.sim, handlers);
    else sseSource(config.streamUrl, handlers);
  } catch (err) { setStatus('offline', `Could not start tracking (${err.message})`); }
}

function loadMap() {
  const retry = $('retryMap'), status = $('mapStatus');
  retry.hidden = true;
  if (!$('mapFallback').hidden) status.textContent = 'Loading map…';
  let candidate, script, timeout, settled = false;
  let vectorTileLoaded = false, vectorTileFailed = false;
  const showFallback = () => {
    const mapHadFocus = $('map').contains(document.activeElement);
    map = null;
    roadPopup?.popup.remove();
    candidate?.off('webglcontextlost', onContextLost);
    candidate?.remove();
    syncRoadEventListButtons();
    status.textContent = 'Map unavailable. Truck tracking is still available in the list.';
    $('mapFallback').hidden = false;
    retry.hidden = false;
    if (mapHadFocus) retry.focus();
  };
  const fail = () => {
    if (settled) return;
    settled = true;
    cleanup();
    showFallback();
  };
  const onContextLost = () => {
    if (!settled) fail();
    else if (map === candidate) showFallback();
  };
  const onMapError = (event) => {
    if (event.tile) {
      if (event.source?.type === 'vector') vectorTileFailed = true;
      return;
    }
    if (event.error?.url === STYLE || (event.source?.type === 'vector' && event.source.url)) fail();
  };
  const onSourceData = (event) => {
    if (event.tile && event.source?.type === 'vector') vectorTileLoaded = true;
  };
  const start = () => {
    if (settled) return;
    clearTimeout(timeout);
    timeout = setTimeout(fail, BASEMAP_TIMEOUT_MS);
    const container = $('map');
    try {
      candidate = new maplibregl.Map({ container, style: STYLE, bounds: NZ_BOUNDS, fitBoundsOptions: { padding: homePadding() }, attributionControl: { compact: true } });
      candidate.on('error', onMapError);
      candidate.on('webglcontextlost', onContextLost);
      candidate.on('sourcedata', onSourceData);
      candidate.once('load', () => {
        if (settled) return;
        if (vectorTileFailed && !vectorTileLoaded) { fail(); return; }
        map = candidate;
        try { setupMap(); } catch { fail(); return; }
        settled = true;
        cleanup();
        if ($('mapFallback').contains(document.activeElement)) candidate.getCanvas().focus();
        $('mapFallback').hidden = true;
      });
    } catch {
      if (!candidate) {
        const emptyContainer = container.cloneNode(false);
        emptyContainer.classList.remove('maplibregl-map');
        container.replaceWith(emptyContainer);
      }
      fail();
    }
  };
  const cleanup = () => {
    clearTimeout(timeout);
    candidate?.off('error', onMapError);
    candidate?.off('sourcedata', onSourceData);
    script?.removeEventListener('load', start);
    script?.removeEventListener('error', fail);
    script?.remove();
  };
  if (window.maplibregl) start();
  else {
    const preload = $('mapLibrary');
    script = document.createElement('script');
    script.integrity = preload.integrity;
    script.crossOrigin = preload.crossOrigin;
    script.src = preload.href;
    script.addEventListener('load', start, { once: true });
    script.addEventListener('error', fail, { once: true });
    timeout = setTimeout(fail, MAP_LIBRARY_TIMEOUT_MS);
    document.head.append(script);
  }
}

function setupMap() {
  map.addControl(new maplibregl.NavigationControl(), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
  for (const [id, r] of routes) map.addImage('truck-' + id, truckIcon(r.color), { pixelRatio: 2 });
  map.addSource('routes', { type: 'geojson', data: fc([...routes.values()].map((r) => ({ ...r.feature, properties: { id: r.feature.properties.id, color: r.color } }))) });
  const w = (a, b) => ['interpolate', ['linear'], ['zoom'], 5, a, 12, b];
  map.addLayer({ id: 'routes-casing', type: 'line', source: 'routes', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#fff', 'line-width': w(4.5, 9) } });
  map.addLayer({ id: 'routes', type: 'line', source: 'routes', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-opacity': 0.75, 'line-width': w(2.5, 5) } });
  map.addSource('affectedRoutes', { type: 'geojson', data: empty() });
  map.addLayer({ id: 'affectedRoutes', type: 'line', source: 'affectedRoutes', paint: { 'line-color': '#b45309', 'line-width': w(3, 5), 'line-dasharray': [2, 2] } });
  // travelled part of the selected trip, drawn in grey
  map.addSource('traveled', { type: 'geojson', data: empty() });
  map.addLayer({ id: 'traveled', type: 'line', source: 'traveled', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#6b7280', 'line-width': w(3, 7) } });
  map.addSource('endpoints', { type: 'geojson', data: empty() });
  map.addLayer({ id: 'endpoints', type: 'circle', source: 'endpoints', paint: { 'circle-radius': 7, 'circle-color': ['get', 'c'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
  map.addSource('pings', { type: 'geojson', data: empty() });
  map.addLayer({ id: 'pings', type: 'circle', source: 'pings', paint: { 'circle-radius': 4, 'circle-color': '#ef4444', 'circle-opacity': ['get', 'o'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1 } });
  map.addSource('trucks', { type: 'geojson', data: empty() });
  map.addLayer({ id: 'trucks', type: 'symbol', source: 'trucks', layout: {
    'icon-image': ['get', 'icon'], 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map',
    'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.8, 12, 1.3],
    'text-field': ['get', 'plate'], 'text-size': 11, 'text-offset': [0, 2.2], 'text-allow-overlap': true, 'text-font': ['Noto Sans Bold'] },
    paint: { 'text-color': '#111', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
  map.addSource('roadEvents', { type: 'geojson', data: empty() });
  map.addLayer({ id: 'roadEventLines', type: 'line', source: 'roadEvents',
    filter: ['==', ['geometry-type'], 'LineString'],
    paint: { 'line-color': '#b91c1c', 'line-width': 4 } });
  map.addLayer({ id: 'roadEventPoints', type: 'circle', source: 'roadEvents', filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-color': '#b91c1c', 'circle-radius': 5, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  map.addSource('tripReplay', { type: 'geojson', data: empty() });
  map.addLayer({ id: 'replayTrail', type: 'line', source: 'tripReplay', filter: ['==', '$type', 'LineString'],
    paint: { 'line-color': '#7e22ce', 'line-width': 4, 'line-dasharray': [1, 1.5] } });
  map.addLayer({ id: 'replayCursor', type: 'circle', source: 'tripReplay', filter: ['==', '$type', 'Point'],
    paint: { 'circle-color': '#7e22ce', 'circle-radius': 6, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });

  // generous hit box so a truck can be tapped with a finger; nearest truck to the tap wins
  map.on('click', (e) => {
    const { x, y } = e.point;
    let hits = map.queryRenderedFeatures(e.point, { layers: ['trucks'] });
    if (!hits.length) {
      const [event] = map.queryRenderedFeatures(e.point, { layers: ['roadEventPoints', 'roadEventLines'] });
      if (event) {
        showRoadPopup(event.properties ?? {}, e.lngLat);
        return;
      }
      hits = map.queryRenderedFeatures([[x - TAP_PX, y - TAP_PX], [x + TAP_PX, y + TAP_PX]], { layers: ['trucks'] });
    }
    if (!hits.length) return;
    const d = (f) => { const q = map.project(f.geometry.coordinates); return (q.x - x) ** 2 + (q.y - y) ** 2; };
    hits.sort((a, b) => d(a) - d(b));
    select(hits[0].properties.id, map.getCanvas());
  });
  map.on('mouseenter', 'trucks', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'trucks', () => { map.getCanvas().style.cursor = ''; });
  // user panning/zooming turns off follow mode instead of fighting the camera
  map.on('dragstart', () => setFollow(false));
  map.on('resize', scheduleSelectionFit);
  syncPingsVisibility();
  paintRoadEvents();
  syncRoadEventListButtons();
  pingsDirty = trucksDirty = true;
  if (selectedId) renderSelectionMap(vehicles.get(selectedId));
  paintReplay();
}

function syncPingsVisibility() {
  map?.setLayoutProperty('pings', 'visibility', $('showPings').checked ? 'visible' : 'none');
}

function syncRoadEvents() {
  clearTimeout(roadTimer);
  roadRequest?.abort();
  roadRequest = null;
  const enabled = $('showRoadEvents').checked;
  $('roadEventsDetails').hidden = !enabled;
  if (enabled) refreshRoadEvents();
  else applyRoadEvents([]);
}

async function refreshRoadEvents() {
  if (roadRequest || !$('showRoadEvents').checked) return;
  clearTimeout(roadTimer);
  const request = roadRequest = new AbortController();
  const timer = setTimeout(() => request.abort(), ROAD_TIMEOUT_MS);
  $('retryRoadEvents').hidden = true;
  if (!roadFeatures.length) $('roadEventsStatus').textContent = 'Loading NZTA road events…';
  try {
    const events = await fetchRoadEvents(request.signal);
    if (roadRequest === request) applyRoadEvents(events);
  } catch {
    if (roadRequest === request) {
      request.abort();
      applyRoadEvents([]);
      $('roadEventsStatus').textContent = 'Road events unavailable. Truck tracking is unaffected.';
      $('retryRoadEvents').hidden = false;
    }
  } finally {
    clearTimeout(timer);
    if (roadRequest === request) {
      roadRequest = null;
      roadTimer = setTimeout(refreshRoadEvents, ROAD_REFRESH_MS);
    }
  }
}

function applyRoadEvents(events) {
  const previousEvents = roadFeatures;
  roadFeatures = events;
  affectedRoutes = events.length ? affectedRoadRoutes(events, [...routes].map(([id, r]) => [id, r.line.coords])) : new Set();
  $('roadEventsStatus').textContent = events.length
    ? `${events.length} ${events.length === 1 ? 'event' : 'events'} · ${affectedRoutes.size} ${affectedRoutes.size === 1 ? 'route' : 'routes'} possibly affected`
    : 'No active NZTA road events reported.';
  $('roadEventsLegend').hidden = !affectedRoutes.size;
  renderRoadEventList(events);
  if (roadPopup) {
    const current = roadPopup.key && events.find(event => roadEventKey(event.properties) === roadPopup.key);
    if (current) {
      const previous = previousEvents.find(event => roadEventKey(event.properties) === roadPopup.key);
      if (JSON.stringify(current.geometry) !== JSON.stringify(previous?.geometry)) {
        roadPopup.popup.setLngLat(roadEventAnchor(current.geometry));
      }
      updateRoadPopup(roadPopup, current.properties);
    }
    else roadPopup.popup.remove();
  }
  paintRoadEvents();
  renderList();
}

function paintRoadEvents() {
  if (!map) return;
  map.getSource('roadEvents').setData(fc(roadFeatures));
  map.getSource('affectedRoutes').setData(fc([...affectedRoutes].map(id => routes.get(id).feature)));
}

function renderRoadEventList(events) {
  const browse = $('roadEventsBrowse'), list = $('roadEventsList');
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.event : null;
  list.replaceChildren(...events.map(({ geometry, properties = {} }) => {
    const { locationArea, eventType, impact } = properties ?? {};
    const at = roadEventAnchor(geometry);
    const row = document.createElement('li'), button = document.createElement('button');
    button.type = 'button';
    button.dataset.event = roadEventKey(properties) ?? `${geometry.type}:${at.join(',')}`;
    button.textContent = [locationArea || 'NZTA road event', eventType, impact].filter(Boolean).join(' · ');
    button.onclick = () => locateRoadEvent(properties ?? {}, at);
    const label = document.createElement('span');
    label.className = 'road-event-label';
    label.textContent = button.textContent;
    row.append(button, label);
    return row;
  }));
  browse.hidden = !events.length;
  syncRoadEventListButtons();
  if (focused) {
    const match = [...list.querySelectorAll('button')].find(button => button.dataset.event === focused);
    (match ?? (browse.hidden ? $('showRoadEvents') : browse.querySelector('summary'))).focus();
  }
}

function syncRoadEventListButtons() {
  const list = $('roadEventsList');
  if (!map && list.contains(document.activeElement)) $('roadEventsBrowse').querySelector('summary').focus();
  list.toggleAttribute('data-map-unavailable', !map);
}

function locateRoadEvent(properties, at) {
  if (selectedId) select(null);
  setFollow(false);
  const browse = $('roadEventsBrowse'), summary = browse.querySelector('summary');
  browse.open = false;
  const y = isPhone() ? ($('roadEventsPanel').getBoundingClientRect().bottom + $('sidebar').getBoundingClientRect().top) / 2 : innerHeight / 2;
  map.easeTo({ center: at, zoom: Math.max(map.getZoom(), 9), offset: [0, y - innerHeight / 2],
    padding: { top: 0, right: 0, bottom: 0, left: 0 }, duration: reduceAnimation() ? 0 : 500 });
  showRoadPopup(properties, at, summary);
}

function showRoadPopup(properties, at, returnTarget) {
  const body = document.createElement('div');
  body.className = 'road-event-popup';
  const title = document.createElement('strong'), impact = document.createElement('p');
  body.append(title, impact);
  roadPopup?.popup.remove();
  const popup = new maplibregl.Popup({ className: 'road-event-map-popup', maxWidth: '220px' }).setLngLat(at).setDOMContent(body);
  roadPopup = { popup, key: roadEventKey(properties), title, impact };
  updateRoadPopup(roadPopup, properties);
  popup.on('close', () => {
    roadPopup = null;
    if (returnTarget && document.activeElement === document.body) {
      (returnTarget.closest('[hidden]') ? $('showRoadEvents') : returnTarget).focus();
    }
  });
  popup.addTo(map);
}

function updateRoadPopup({ title, impact }, properties) {
  const name = properties.locationArea || 'NZTA road event';
  const details = [properties.eventType, properties.impact].filter(Boolean).join(' · ');
  if (title.textContent !== name) title.textContent = name;
  if (impact.textContent !== details) impact.textContent = details;
}

function syncSidebar() {
  const sidebar = $('sidebar');
  const inert = isPhone() && !!selectedId;
  if (inert && sidebar.contains(document.activeElement)) $('closePanel').focus();
  sidebar.inert = inert;
}

function setFollow(on) { follow = on; $('follow').checked = on; }

function syncMotion() {
  $('pauseMotion').checked = $('panelPauseMotion').checked = motionPaused;
  document.documentElement.classList.toggle('motion-paused', motionPaused);
  if (reduceAnimation()) { setFollow(false); map?.stop(); }
  if (replay) {
    if (motionPaused) replay.nextAt = null;
    renderReplayCursor();
  }
}

function setStatus(state, text) {
  $('conn').className = 'dot ' + (state === 'live' ? 'on' : state === 'offline' ? 'err' : '');
  $('connText').textContent = text || { live: 'Live', connecting: 'Connecting…', offline: 'Offline – retrying…' }[state];
  if (state !== 'live' && fleetConnection === 'live') {
    previousAttention = null;
    $('fleetAnnouncement').textContent = '';
  }
  fleetConnection = state;
  renderFleetEmpty();
}

function onConfig(c) {
  simSpeed = Number(c.sim_speed) || 1;
  staleMs = Math.max(60000, 3 * (Number(c.ping_max_s) || 25) * 1000);
  $('simInfo').textContent = simSpeed === 1 ? 'real time' : `simulated ×${simSpeed}` + (config.mode === 'local' ? ' (in browser)' : '');
}

function onFeed(feed) {
  const headerTs = Number(feed.header?.timestamp) || Math.floor(Date.now() / 1000);
  const full = feed.header?.incrementality === 'FULL_DATASET';
  const firstSnapshot = full && !hasFleetSnapshot;
  if (full) {
    previousAttention = null;
    hasFleetSnapshot = true;
    // drop vehicles that are no longer reported
    const ids = new Set(feed.entity.map((e) => e.id));
    for (const id of vehicles.keys()) if (!ids.has(id)) vehicles.delete(id);
  }
  for (const ent of feed.entity) onEntity(ent, headerTs, full);
  pingsDirty = trucksDirty = true;
  if (selectedId && !vehicles.has(selectedId)) select(null);
  else renderList(firstSnapshot);
}

// Each ping: snap to the route -> new dead-reckoning anchor. The marker never jumps; it eases towards it.
function onEntity(ent, headerTs, full = false) {
  const v = ent.vehicle, route = v && routes.get(v.trip?.route_id);
  const lat = Number(v?.position?.latitude), lon = Number(v?.position?.longitude);
  if (!route || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
  let s = vehicles.get(ent.id);
  if (s && s.lastTs != null && v.timestamp < s.lastTs) return;          // out-of-order ping
  // Ping age measured on the server's own clock (header vs entity timestamp) -> immune to client clock skew.
  const ageMs = Math.max(0, (headerTs - Number(v.timestamp)) * 1000);
  const speed = Math.max(0, Number(v.position.speed) || 0);
  const newTrip = !s || s.tripId !== v.trip.trip_id || s.routeId !== v.trip.route_id;
  const raw = [lon, lat];
  const fwd = Math.max(5000, speed * simSpeed * ((now() - (s?.anchorAt ?? now())) / 1000 + ageMs / 1000 + 30) * 1.5);
  const snap = Geo.project(route.line, raw, { hint: newTrip ? null : s.anchorDist, fwd });
  if (newTrip) {
    s = { id: ent.id, pings: [], tripFixes: [], displayDist: snap.along, bearing: null, pos: null };
    vehicles.set(ent.id, s);
  } else if (full && snap.along < s.displayDist - 500) {
    s.displayDist = snap.along;   // resync after reconnect/server restart: allow one backward correction
  }
  Object.assign(s, {
    tripId: v.trip.trip_id, routeId: v.trip.route_id,
    plate: String(v.vehicle?.license_plate ?? ent.id), driver: String(v.vehicle?.label ?? ''),
    speed, status: v.current_status, lastTs: Number(v.timestamp),
    anchorDist: snap.along, anchorAt: now() - ageMs, snapErr: snap.distToLine,
  });
  if (!s.pos) s.pos = Geo.pointAt(route.line, s.displayDist).p;
  s.pings.push(raw); if (s.pings.length > 8) s.pings.shift();
  recordTripFix(s.tripFixes, s.lastTs, s.anchorDist);
}
const now = () => performance.now();

/** Dead-reckoned distance along the route right now (bounded so a lost signal does not run away). */
function targetDist(s, t, reduced) {
  const line = routes.get(s.routeId).line;
  if (reduced || s.status === 'STOPPED_AT') return s.anchorDist;
  const elapsed = Math.min(Math.max(0, t - s.anchorAt), staleMs);
  return Math.min(line.length, s.anchorDist + s.speed * simSpeed * elapsed / 1000);
}
const isStale = (s, t) => t - s.anchorAt > staleMs;

function frame(t) {
  const dt = lastFrame == null ? 0 : Math.min(0.25, (t - lastFrame) / 1000); lastFrame = t;
  const reduced = reduceAnimation();
  for (const s of vehicles.values()) {
    const line = routes.get(s.routeId).line;
    const target = targetDist(s, t, reduced), err = target - s.displayDist;
    const v = isStale(s, t) || s.status === 'STOPPED_AT' ? 0 : s.speed * simSpeed;
    if (reduced || Math.abs(err) > SNAP_JUMP_M || (err > 0 && err < 0.05)) s.displayDist = target;
    else if (err > 0) s.displayDist += Math.min(err, v * dt + err * Math.min(1, dt / CATCH_UP_S)); // ease forward, never past the target
    // err <= 0: marker is ahead of the estimate -> hold (never move backwards)
    s.displayDist = Math.min(line.length, Math.max(0, s.displayDist));
    if (s.pathDistance !== s.displayDist) {
      const pt = Geo.pointAt(line, s.displayDist);
      s.pathDistance = s.displayDist;
      s.pos = pt.p; s.heading = pt.bearing;
      trucksDirty = true;
    }
    const previous = s.bearing ?? s.heading;
    const d = ((s.heading - previous + 540) % 360) - 180;                    // shortest turn
    s.bearing = reduced || Math.abs(d) < 0.1
      ? s.heading : (previous + d * Math.min(1, dt * 6) + 360) % 360;
    if (s.bearing !== previous) trucksDirty = true;
  }
  if (map && trucksDirty && t - lastTrucksAt >= TRUCK_UPDATE_MS) {
    trucksDirty = false;
    lastTrucksAt = t;
    const feats = [...vehicles.values()].map(s => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: s.pos },
      properties: { id: s.id, icon: 'truck-' + s.routeId, bearing: s.bearing, plate: s.plate },
    }));
    map.getSource('trucks').setData(fc(feats));
  }
  if (map && pingsDirty) {
    pingsDirty = false;
    const pf = [];
    for (const s of vehicles.values()) s.pings.forEach((p, i) => pf.push({ type: 'Feature', geometry: { type: 'Point', coordinates: p }, properties: { o: (i + 1) / s.pings.length } }));
    map.getSource('pings').setData(fc(pf));
  }
  const s = selectedId && vehicles.get(selectedId);
  if (s) {
    if (map && traveledDist !== s.displayDist && t - lastTraveledAt >= 200) {
      lastTraveledAt = t;
      traveledDist = s.displayDist;
      map.getSource('traveled').setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: Geo.slice(routes.get(s.routeId).line, 0, s.displayDist) } });
    }
    if (map && follow && !replay && !map.isMoving() && t - lastFollowAt >= FOLLOW_UPDATE_MS) {
      lastFollowAt = t;
      if (map.project(map.getCenter()).dist(map.project(s.pos)) >= 1) map.jumpTo({ center: s.pos });
    }
    if (t - (s.panelAt || 0) > 500) { s.panelAt = t; renderPanel(s); }
  }
  if (replay?.nextAt != null && t >= replay.nextAt) {
    replay.index++;
    replay.nextAt = replay.index < replay.points.length - 1 ? t + REPLAY_STEP_MS : null;
    renderReplayCursor();
  }
  requestAnimationFrame(frame);
}

function stats(s) {
  const r = routes.get(s.routeId), L = r.line.length;
  const arrived = s.status === 'STOPPED_AT';
  const remainM = arrived ? 0 : Math.max(0, L - s.displayDist);
  const pct = arrived ? 100 : Math.min(100, (s.displayDist / L) * 100);
  // ETA in real-world terms: remaining share of the OSRM duration × truck factor
  const remainS = (remainM / L) * r.feature.properties.duration_s * TRUCK_FACTOR;
  return { pct, remainKm: remainM / 1000, remainS, arrived, eta: new Date(Date.now() + remainS * 1000) };
}
const fmtNum = (n, d = 0) => n.toLocaleString(LOCALE, { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtDur = (sec) => { const t = Math.round(sec / 60), h = Math.floor(t / 60), m = t % 60; return h ? `${h} h ${m} min` : `${m} min`; };
const fmtClock = (d) => d.toLocaleTimeString(LOCALE, { hour: 'numeric', minute: '2-digit', timeZone: NZ_TZ, timeZoneName: 'short' });
const replayClock = new Intl.DateTimeFormat(LOCALE, { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: NZ_TZ, timeZoneName: 'short' });
const fmtAgo = (ms) => { const sec = Math.max(0, Math.round(ms / 1000)); return sec < 5 ? 'just now' : sec < 60 ? `${sec} s ago` : `${Math.floor(sec / 60)} min ${sec % 60} s ago`; };
const kmh = (s, t) => (s.status === 'STOPPED_AT' || isStale(s, t) ? 0 : Math.round(s.speed * 3.6));

function renderPanel(s) {
  const r = routes.get(s.routeId), st = stats(s), t = now(), stale = isStale(s, t);
  $('pPlate').textContent = s.plate;
  $('pRoute').textContent = r.name;
  $('pDriver').textContent = `Driver: ${s.driver} · Trip ${s.tripId}`;
  $('pBar').style.width = st.pct.toFixed(1) + '%';
  $('pPct').textContent = fmtNum(st.pct) + '%';
  $('pFrom').textContent = r.from || ''; $('pTo').textContent = r.to || '';
  $('pSpeed').textContent = stale ? '—' : `${fmtNum(kmh(s, t))} km/h`;
  $('pRemain').textContent = `${fmtNum(st.remainKm, 1)} km`;
  $('pEta').textContent = stale ? 'Unavailable' : st.arrived ? 'Arrived' : `${fmtClock(st.eta)} (~${fmtDur(st.remainS)})`;
  $('pUpdated').textContent = fmtAgo(t - s.anchorAt);
  $('pStatus').className = 'status' + (st.arrived || stale ? ' stopped' : '');
  $('pStatus').textContent = stale ? '● Signal lost – holding estimated position'
    : st.arrived ? '● Arrived, unloading'
    : `● On the way · GPS fix ${fmtNum(s.snapErr)} m from route`;
  renderReplayPanel(s);
}

function toggleReplay() {
  const s = vehicles.get(selectedId);
  if (!s) return;
  if (replay) {
    endReplay(true);
    renderReplayPanel(s);
    return;
  }
  if (s.tripFixes.length < 2) return;
  const line = routes.get(s.routeId).line;
  replay = {
    truck: s, points: s.tripFixes.map(({ timestamp, distanceM }) => ({ timestamp, p: Geo.pointAt(line, distanceM).p })),
    index: 0, nextAt: null,
  };
  renderReplayPanel(s);
  renderReplayCursor();
  fitReplay();
}

function scheduleSelectionFit() {
  if (!selectedId || selectionFitFrame) return;
  selectionFitFrame = requestAnimationFrame(() => {
    selectionFitFrame = 0;
    if (replay) fitReplay({ layoutOnly: true });
    else if (map && selectedId) {
      const padding = liveSelectionPadding(), previous = map.getPadding();
      if (Object.keys(padding).some(side => padding[side] !== previous[side])) {
        if (map.isMoving()) {
          map.off('moveend', scheduleSelectionFit);
          map.once('moveend', scheduleSelectionFit);
        } else map.setPadding(padding);
      }
    }
  });
}

function sidePanelPadding() {
  const road = $('roadEventsPanel').getBoundingClientRect();
  const panel = $('panel').getBoundingClientRect();
  const gutter = panel.left - road.right;
  if (gutter >= 80) return { top: Math.max(24, road.top), bottom: 64, left: road.right + 8, right: innerWidth - panel.left + 8 };
  return {
    top: Math.max(24, road.bottom + 12),
    bottom: 32,
    left: 24,
    right: innerWidth - panel.left + 12,
  };
}

function liveSelectionPadding() {
  if (shortPhone.matches) return sidePanelPadding();
  if (!isPhone()) return { top: 0, bottom: 0, left: 0, right: 0 };
  const sidebar = $('sidebar');
  const panelTop = $('panel').getBoundingClientRect().top;
  const overlayTop = getComputedStyle(sidebar).visibility === 'visible'
    ? Math.min(panelTop, sidebar.getBoundingClientRect().top) : panelTop;
  return { top: $('roadEventsPanel').getBoundingClientRect().bottom, bottom: window.innerHeight - overlayTop, left: 0, right: 0 };
}

function fitReplay({ layoutOnly = false } = {}) {
  if (!map || !replay) return;
  const panel = $('panel').getBoundingClientRect();
  const roadPanelBottom = $('roadEventsPanel').getBoundingClientRect().bottom;
  const padding = isPhone()
    ? shortPhone.matches
      ? sidePanelPadding()
      : { top: Math.max(24, Math.min(roadPanelBottom + 12, panel.top - 64)), bottom: window.innerHeight - panel.top + 16, left: 24, right: 24 }
    : { top: 32, bottom: 50, left: 324, right: Math.min(370, window.innerWidth - 440) };
  const { clientWidth, clientHeight } = map.getCanvas();
  const viewport = [clientWidth, clientHeight, ...Object.values(padding)].join(':');
  if (replay.cameraMap !== map) {
    replay.cameraMap = map;
    replay.camera = { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch(), padding: map.getPadding() };
  } else if (layoutOnly && replay.viewport === viewport) return;
  replay.viewport = viewport;
  const bounds = new maplibregl.LngLatBounds();
  for (const { p } of replay.points) bounds.extend(p);
  const unpadded = { top: 0, bottom: 0, left: 0, right: 0 };
  const previousPadding = map.getPadding();
  if (Object.values(previousPadding).some(Boolean)) map.setPadding(unpadded);
  const camera = map.cameraForBounds(bounds, { maxZoom: 12.5, padding });
  if (camera) map.jumpTo(camera);
  else map.setPadding(previousPadding);
}

function endReplay(restoreCamera) {
  const { cameraMap, camera } = replay;
  replay = null;
  paintReplay();
  if (restoreCamera && map && cameraMap === map) {
    map.jumpTo(camera);
    scheduleSelectionFit();
  }
}

function renderReplayPanel(s) {
  const toggle = $('replayToggle'), controls = $('replayControls');
  const tripChanged = replay && replay.truck !== s;
  const restoreFocus = tripChanged && (controls.contains(document.activeElement) || document.activeElement === toggle);
  if (tripChanged) endReplay(true);
  const label = replay ? 'Back to live' : 'Replay this trip';
  if (toggle.textContent !== label) toggle.textContent = label;
  toggle.setAttribute('aria-expanded', String(Boolean(replay)));
  toggle.disabled = s.tripFixes.length < 2;
  $('replayWaiting').hidden = !toggle.disabled;
  $('liveDetails').hidden = Boolean(replay);
  controls.hidden = !replay;
  if (restoreFocus) (toggle.disabled ? $('closePanel') : toggle).focus();
}

function toggleReplayPlayback() {
  if (!replay || motionPaused) return;
  if (replay.nextAt != null) replay.nextAt = null;
  else {
    if (replay.index === replay.points.length - 1) replay.index = 0;
    replay.nextAt = now() + REPLAY_STEP_MS;
  }
  renderReplayCursor();
}

function renderReplayCursor() {
  const seek = $('replaySeek'), play = $('replayPlay');
  const label = `Fix ${replay.index + 1} of ${replay.points.length} · ${replayClock.format(replay.points[replay.index].timestamp * 1000)}`;
  seek.max = replay.points.length - 1;
  seek.value = replay.index;
  seek.setAttribute('aria-valuetext', label);
  $('replayTime').textContent = label;
  play.textContent = replay.nextAt == null ? 'Play' : 'Pause replay';
  play.disabled = motionPaused;
  $('replayMotionNote').hidden = !motionPaused;
  paintReplay();
}

function paintReplay() {
  if (map) map.getSource('tripReplay').setData(replay ? fc(tripReplayFeatures(replay.points, replay.index)) : empty());
}

const listItems = new Map();     // vehicle id -> reusable list entry
const fleetFilters = new Map([...$('fleetFilters').querySelectorAll('button')].map(button => [
  button.dataset.filter, { button, count: button.lastElementChild, label: button.firstChild.textContent.trim() },
]));
let activeFilter, fleetConnection = 'connecting', hasFleetSnapshot = false, previousAttention = null;
let searchTerms = [];

function syncTruckSearch() {
  searchTerms = truckSearchTerms($('truckSearch').value);
  if (activeFilter) renderList(true);
}

function syncFleetFilter() {
  const filter = fleetFilter(location.hash);
  if (filter === activeFilter) return;
  activeFilter = filter;
  for (const [key, { button }] of fleetFilters) button.setAttribute('aria-pressed', String(key === filter));
  renderList(true);
}

function renderFleetEmpty() {
  const empty = $('fleetEmpty');
  empty.hidden = $('truckList').childElementCount > 0;
  const message = !hasFleetSnapshot
    ? fleetConnection === 'offline' ? 'Vehicle data unavailable.' : 'Waiting for the first vehicle update…'
    : searchTerms.length ? 'No trucks match your search.' : activeFilter === ALL ? 'No trucks reported.' : 'No trucks match this filter.';
  if (empty.textContent !== message) empty.textContent = message;
}

function announceAttention(entries) {
  if (!hasFleetSnapshot) return;
  const staleTrucks = entries.filter(({ stale }) => stale).map(({ s }) => s);
  const { current, incoming, recovered } = staleSignalTransition(previousAttention, staleTrucks,
    fleetConnection === 'live' && document.visibilityState === 'visible');
  const announcement = $('fleetAnnouncement'), alert = $('staleSignalAlert');
  if (incoming.length) {
    const message = `GPS signal lost: ${incoming.map(({ plate }) => plate).join(', ')}.`;
    $('staleSignalMessage').textContent = message;
    alert.hidden = false;
    announcement.textContent = message;
  } else if (recovered) {
    announcement.textContent = '';
  }
  if (!alert.hidden) {
    const note = $('staleSignalNote');
    const detail = [
      searchTerms.length ? 'Your search still applies.' : '',
      $('sidebar').inert ? 'Close truck details to see the fleet list.' : '',
    ].filter(Boolean).join(' ');
    if (note.textContent !== detail) note.textContent = detail;
    note.hidden = !detail;
  }
  previousAttention = current;
}

function renderList(reorder = false) {
  const ul = $('truckList'), t = now();
  const focused = ul.contains(document.activeElement) ? document.activeElement : null;
  for (const [id, it] of listItems) if (!vehicles.has(id)) { it.li.remove(); listItems.delete(id); }
  const entries = [...vehicles.values()].map(s => {
    const st = stats(s), stale = isStale(s, t);
    return { s, st, stale, category: fleetCategory({ ...st, stale }) };
  });
  const counts = new Map([[ALL, entries.length]]);
  for (const { category } of entries) counts.set(category, (counts.get(category) ?? 0) + 1);
  for (const [filter, { count }] of fleetFilters) {
    const text = String(counts.get(filter) ?? 0);
    if (count.textContent !== text) count.textContent = text;
  }
  announceAttention(entries);
  const visible = entries.filter(({ category, s }) => {
    if ((activeFilter === ALL || activeFilter === category)
      && (!searchTerms.length || matchesTruckSearch(s.plate, routes.get(s.routeId).name, searchTerms))) return true;
    listItems.get(s.id)?.li.remove();
    return false;
  });
  if (reorder) visible.sort((a, b) => compareFleetEntries(activeFilter, a, b));
  visible.forEach(({ s, st, stale, category }, idx) => {
    const r = routes.get(s.routeId);
    let it = listItems.get(s.id);
    if (!it) {
      const el = (tag, cls) => { const e = document.createElement(tag); e.className = cls; return e; };
      const li = el('li', ''), button = el('button', '');
      button.type = 'button'; button.dataset.id = s.id;
      const pl = el('span', 'pl'), sw = el('i', 'sw'), plt = el('span', '');
      pl.append(sw, plt);
      const sp = el('span', 'sp'), rt = el('span', 'rt'), group = el('span', 'group');
      const mini = el('span', 'mini'), bar = el('i', '');
      mini.setAttribute('aria-hidden', 'true'); mini.append(bar); button.append(pl, sp, rt, group, mini); li.append(button);
      it = { li, button, sw, plt, sp, rt, group, bar }; listItems.set(s.id, it);
    }
    const speedText = stale ? 'No signal' : st.arrived ? '' : `${fmtNum(kmh(s, t))} km/h`;
    const label = fleetFilters.get(category).label;
    it.sw.style.background = r.color; it.bar.style.background = r.color;
    it.plt.textContent = s.plate; it.sp.textContent = speedText;
    it.rt.textContent = `${r.name} · ${fmtNum(st.pct)}%`; it.bar.style.width = st.pct.toFixed(1) + '%';
    const roadImpact = affectedRoutes.has(s.routeId) ? ' · Possibly affected (estimate)' : '';
    it.group.textContent = label + roadImpact; it.group.dataset.category = category;
    it.button.classList.toggle('active', s.id === selectedId);
    it.button.setAttribute('aria-pressed', String(s.id === selectedId));
    it.button.setAttribute('aria-label', `${s.plate}, ${r.name}, ${fmtNum(st.pct)}% complete, ${label}${roadImpact}${speedText ? `, ${speedText}` : ''}`);
    if (reorder) {
      if (ul.children[idx] !== it.li) ul.insertBefore(it.li, ul.children[idx] || null);
    } else if (!it.li.isConnected) ul.append(it.li);
  });
  renderFleetEmpty();
  const results = $('searchResults');
  const summary = hasFleetSnapshot && searchTerms.length
    ? `${visible.length} matching ${visible.length === 1 ? 'truck' : 'trucks'}.` : '';
  if (results.textContent !== summary) results.textContent = summary;
  if (focused && document.activeElement !== focused) {
    (focused.isConnected ? focused : fleetFilters.get(activeFilter).button).focus();
  }
}

function select(id, trigger) {
  if (id && !vehicles.has(id)) id = null;
  const wasSelected = selectedId;
  if (replay && id !== wasSelected) endReplay(false);
  selectedId = id;
  $('panel').classList.toggle('hidden', !id);
  syncSidebar();
  const s = vehicles.get(id);
  if (s) {
    if (trigger) returnFocus = trigger;
    if (id !== wasSelected) setFollow(!reduceAnimation());
    renderPanel(s);
    if (trigger) $('closePanel').focus();
  }
  renderSelectionMap(s);
  renderList();
  if (!id && wasSelected) {
    (returnFocus?.isConnected ? returnFocus : fleetFilters.get(activeFilter).button).focus();
    returnFocus = null;
  }
}

function renderSelectionMap(s) {
  if (!map) return;
  if (!s) {
    map.getSource('traveled').setData(empty()); map.getSource('endpoints').setData(empty());
    map.setPaintProperty('routes', 'line-opacity', 0.75);
    moveCamera(homeCamera()); return;
  }
  const r = routes.get(s.routeId), c = r.line.coords;
  map.setPaintProperty('routes', 'line-opacity', ['case', ['==', ['get', 'id'], s.routeId], 0.95, 0.15]);
  map.getSource('endpoints').setData(fc([
    { type: 'Feature', properties: { c: '#16a34a' }, geometry: { type: 'Point', coordinates: c[0] } },
    { type: 'Feature', properties: { c: '#dc2626' }, geometry: { type: 'Point', coordinates: c[c.length - 1] } }]));
  traveledDist = null; lastTraveledAt = -Infinity; lastFollowAt = -Infinity;
  if (replay) fitReplay();
  else moveCamera({ center: s.pos, zoom: 12.5, duration: 1500, padding: liveSelectionPadding() });
}

function moveCamera(options) {
  if (reduceAnimation()) map.jumpTo(options);
  else map.flyTo(options);
}

init();

// read-only debug handle (used by automated browser tests)
window.__tracker = { get map() { return map; }, vehicles, routes, get selectedId() { return selectedId; } };
