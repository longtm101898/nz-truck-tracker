import { haversine } from './geo.js';

const SERVICE = 'https://services.arcgis.com/CXBb7LAjgIIdcsPt/arcgis/rest/services/NZTA_Highway_Information/FeatureServer';
const PAGE_SIZE = 2000;
const MATCH_M = 120;
const METRES_PER_DEGREE = 111195;
const CELL_DEG = 0.03;
const MARGIN_DEG = 0.002;
const cell = n => Math.floor(n / CELL_DEG);
const cellKey = (x, y) => `${x},${y}`;
const validPosition = p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])
  && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;

function eventLines(geometry) {
  if (geometry?.type === 'LineString') return [geometry.coordinates];
  if (geometry?.type === 'MultiLineString') return geometry.coordinates;
  return [];
}

function validGeometry(geometry) {
  if (geometry?.type === 'Point') return validPosition(geometry.coordinates);
  const lines = eventLines(geometry);
  return Array.isArray(lines) && lines.length > 0
    && lines.every(line => Array.isArray(line) && line.length > 1 && line.every(validPosition));
}

function readRoadEventPage(data) {
  if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error('Invalid road-event feed');
  return {
    features: data.features.filter(feature => feature?.type === 'Feature' && validGeometry(feature.geometry)),
    more: data.properties?.exceededTransferLimit || data.exceededTransferLimit,
  };
}

export function roadEventKey(properties) {
  const { roadEventLayer, OBJECTID } = properties ?? {};
  return Number.isInteger(roadEventLayer) && Number.isInteger(OBJECTID) ? `${roadEventLayer}:${OBJECTID}` : null;
}

export function roadEventAnchor({ type, coordinates }) {
  if (type === 'Point') return coordinates;
  return eventLines({ type, coordinates })[0][0];
}

export async function fetchRoadEvents(signal) {
  const pages = await Promise.all([0, 1].map(async layer => {
    const query = new URLSearchParams({
      where: "status='Active'", f: 'geojson', outSR: '4326', resultRecordCount: String(PAGE_SIZE),
      outFields: 'OBJECTID,eventType,impact,locationArea', orderByFields: 'OBJECTID',
    });
    const events = [];
    for (let page = 0; page < 5; page++) {
      query.set('resultOffset', String(page * PAGE_SIZE));
      const response = await fetch(`${SERVICE}/${layer}/query?${query}`, { signal });
      if (!response.ok) throw new Error(`Road-event request failed: ${response.status}`);
      const { features, more } = readRoadEventPage(await response.json());
      events.push(...features.map(feature => ({ ...feature, properties: { ...feature.properties, roadEventLayer: layer } })));
      if (!more) return events;
    }
    throw new Error('Incomplete road-event feed');
  }));
  return pages.flat();
}

function routeGrid(routes) {
  const grid = new Map();
  for (const [id, coordinates] of routes) {
    for (let i = 1; i < coordinates.length; i++) {
      const a = coordinates[i - 1], b = coordinates[i];
      for (let x = cell(Math.min(a[0], b[0]) - MARGIN_DEG); x <= cell(Math.max(a[0], b[0]) + MARGIN_DEG); x++) {
        for (let y = cell(Math.min(a[1], b[1]) - MARGIN_DEG); y <= cell(Math.max(a[1], b[1]) + MARGIN_DEG); y++) {
          const key = cellKey(x, y);
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push({ id, a, b });
        }
      }
    }
  }
  return grid;
}

function nearSegment(p, a, b) {
  const scale = METRES_PER_DEGREE * Math.cos(p[1] * Math.PI / 180);
  const ax = (a[0] - p[0]) * scale, ay = (a[1] - p[1]) * METRES_PER_DEGREE;
  const dx = (b[0] - a[0]) * scale, dy = (b[1] - a[1]) * METRES_PER_DEGREE;
  const along = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
  return (ax + dx * along) ** 2 + (ay + dy * along) ** 2 <= MATCH_M ** 2;
}

export function affectedRoadRoutes(features, routes) {
  const grid = routeGrid(routes);
  const affected = new Set();
  const visit = p => {
    const segments = grid.get(cellKey(cell(p[0]), cell(p[1]))) ?? [];
    for (const { id, a, b } of segments) {
      if (!affected.has(id) && nearSegment(p, a, b)) affected.add(id);
    }
  };
  for (const { geometry } of features) {
    if (geometry.type === 'Point') visit(geometry.coordinates);
    for (const line of eventLines(geometry)) {
      visit(line[0]);
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i];
        const steps = Math.max(1, Math.ceil(haversine(a, b) / MATCH_M));
        for (let j = 1; j <= steps; j++) {
          const f = j / steps;
          visit([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
        }
      }
    }
  }
  return affected;
}
