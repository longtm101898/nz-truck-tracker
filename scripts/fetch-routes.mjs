// Calls the public OSRM demo server ONCE to get real road geometries and saves them as static GeoJSON.
// The demo server is rate-limited (max 1 req/s) – do not call it at runtime.
import fs from 'node:fs';
const routes = [
  { id: 'AKL-HLZ', name: 'Auckland → Hamilton', from: [174.7633, -36.8485], to: [175.2793, -37.7870] },
  { id: 'AKL-TRG', name: 'Auckland → Tauranga', from: [174.7633, -36.8485], to: [176.1654, -37.6878] },
  { id: 'WLG-PMR', name: 'Wellington → Palmerston North', from: [174.7762, -41.2865], to: [175.6082, -40.3523] },
  { id: 'CHC-DUD', name: 'Christchurch → Dunedin', from: [172.6362, -43.5321], to: [170.5028, -45.8788] },
  { id: 'NPE-TUO', name: 'Napier → Taupō', from: [176.9120, -39.4928], to: [176.0702, -38.6857] },
  { id: 'HLZ-NPL', name: 'Hamilton → New Plymouth', from: [175.2793, -37.7870], to: [174.0752, -39.0556] },
  { id: 'CHC-NSN', name: 'Christchurch → Nelson', from: [172.6362, -43.5321], to: [173.2840, -41.2706] },
];
const features = [];
for (const r of routes) {
  const url = `https://router.project-osrm.org/route/v1/driving/${r.from.join(',')};${r.to.join(',')}?overview=full&geometries=geojson`;
  const res = await fetch(url, { headers: { 'User-Agent': 'nz-truck-tracker-demo' }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`${r.id}: HTTP ${res.status}`);
  const j = await res.json();
  if (j.code !== 'Ok' || !j.routes?.length) throw new Error(`${r.id}: OSRM ${j.code} ${j.message || ''}`);
  const rt = j.routes[0];
  features.push({ type: 'Feature', properties: { id: r.id, name: r.name, distance_m: rt.distance, duration_s: rt.duration }, geometry: rt.geometry });
  console.log(r.id, (rt.distance/1000).toFixed(1)+' km', (rt.duration/60).toFixed(0)+' min', rt.geometry.coordinates.length+' pts');
  await new Promise(s => setTimeout(s, 1200));
}
// write atomically so a failed run never leaves a half-written file
const dest = new URL('../data/routes.geojson', import.meta.url), tmp = new URL('../data/routes.geojson.tmp', import.meta.url);
fs.writeFileSync(tmp, JSON.stringify({ type: 'FeatureCollection', features }));
fs.renameSync(tmp, dest);
