// Mock backend: simulates truck GPS devices and streams GTFS-Realtime-like VehiclePosition
// messages over Server-Sent Events. No external dependencies.
// Production: replace the simulator with Traccar -> map matching -> PostGIS (see STACK-NZ.md).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FleetSimulator } from './public/sim.js';
import { SseClients } from './sse.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const ROUTES_FILE = path.join(__dirname, 'data', 'routes.geojson');

const num = (name, def) => { const v = Number(process.env[name] ?? def); if (!Number.isFinite(v) || v <= 0) throw new Error(`${name} must be a positive number`); return v; };
const PORT = process.env.PORT === '0' ? 0 : num('PORT', 8080);
if (!Number.isInteger(PORT) || PORT > 65535) throw new Error('PORT must be an integer between 0 and 65535');
const HOST = process.env.HOST || '0.0.0.0';
const SIM_SPEED = num('SIM_SPEED', 8);        // time compression (1 = real time)
const PING_MIN_S = num('PING_MIN_S', 10);     // GPS ping interval, real seconds
const PING_MAX_S = num('PING_MAX_S', 25);
const GPS_NOISE_M = num('GPS_NOISE_M', 15);   // GPS noise std-dev, metres
const MAX_CLIENTS = num('MAX_SSE_CLIENTS', 500);
const CORS_ORIGIN = process.env.CORS_ORIGIN || ''; // empty = same-origin only (no CORS header)

const routesJson = fs.readFileSync(ROUTES_FILE, 'utf8');
const sim = new FleetSimulator(JSON.parse(routesJson), { simSpeed: SIM_SPEED, pingMinS: PING_MIN_S, pingMaxS: PING_MAX_S, gpsNoiseM: GPS_NOISE_M });

// ---- SSE ----
const clients = new SseClients();
const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
sim.start(feed => clients.broadcast(sse('vehicle_positions', feed)));
setInterval(() => clients.broadcast(sse('heartbeat', {})), 10000).unref();

// ---- HTTP ----
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.geojson': 'application/geo+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const baseHeaders = () => ({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...(CORS_ORIGIN ? { 'Access-Control-Allow-Origin': CORS_ORIGIN, Vary: 'Origin' } : {}) });
const send = (res, code, body, type = 'text/plain; charset=utf-8', extra = {}) => { res.writeHead(code, { ...baseHeaders(), 'Content-Type': type, ...extra }); res.end(body); };

function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return send(res, 400, 'Bad request'); }
  if (rel.includes('\0')) return send(res, 400, 'Bad request');
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(PUBLIC_DIR, '.' + path.posix.normalize('/' + rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');   // path traversal guard
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found');
    res.writeHead(200, { ...baseHeaders(), 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', undefined, { Allow: 'GET, HEAD' });
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return send(res, 400, 'Bad request'); }

  if (url.pathname === '/api/stream') {
    const headers = { ...baseHeaders(), 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' };
    if (req.method === 'HEAD') { res.writeHead(200, headers); res.end(); return; }
    if (clients.size >= MAX_CLIENTS) return send(res, 503, 'Too many clients', undefined, { 'Retry-After': '10' });
    res.writeHead(200, headers);
    req.socket.setNoDelay(true); req.socket.setKeepAlive(true);
    clients.add(res);
    clients.send(res, ': ' + ' '.repeat(2048) + '\n'         // flush through proxy buffers
      + 'retry: 3000\n\n'
      + sse('config', { sim_speed: SIM_SPEED, ping_max_s: PING_MAX_S })
      + sse('vehicle_positions', sim.snapshot()));
    return;
  }
  if (url.pathname === '/api/vehicle-positions') return send(res, 200, JSON.stringify(sim.snapshot()), 'application/json', { 'Cache-Control': 'no-store' });
  if (url.pathname === '/api/routes') return send(res, 200, routesJson, 'application/geo+json', { 'Cache-Control': 'public, max-age=3600' });
  if (url.pathname.startsWith('/api/')) return send(res, 404, 'Not found');
  serveStatic(req, res, url.pathname);
});
server.listen(PORT, HOST, () => console.log(`NZ Truck Tracker: http://localhost:${server.address().port}  (SIM_SPEED=x${SIM_SPEED}, ping ${PING_MIN_S}-${PING_MAX_S}s, noise ${GPS_NOISE_M}m)`));

const shutdown = () => { sim.stop(); clients.end(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
