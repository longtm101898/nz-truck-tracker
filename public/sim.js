// Fleet GPS simulator, shared by the Node SSE server and the static (browser-only) build.
// Emits GTFS-Realtime-like FeedMessage objects (JSON form of gtfs-realtime.proto VehiclePosition).
import { prepare, pointAt, offsetMetres } from './geo.js';

const PLATES = ['KTR482', 'MHL915', 'NZT207', 'HWY361', 'FRT558', 'DUN724', 'NSN139', 'RTE840'];
const DRIVERS = ['Aroha Ngata', 'James Wilson', 'Mere Tane', 'Liam Smith', 'Sione Fifita', 'Emma Brown', 'Tama Parata', 'Olivia Chen'];
const gauss = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const nowS = () => Math.floor(Date.now() / 1000);

export const DEFAULTS = { simSpeed: 8, pingMinS: 10, pingMaxS: 25, gpsNoiseM: 15, dwellS: 30, tickMs: 1000 };

export class FleetSimulator {
  constructor(routesFC, opts = {}) {
    this.o = { ...DEFAULTS, ...opts };
    if (!(this.o.pingMaxS >= this.o.pingMinS && this.o.pingMinS > 0)) throw new Error('Invalid ping interval');
    this.lines = new Map(routesFC.features.map(f => [f.properties.id, prepare(f.geometry.coordinates)]));
    const day = new Date().toISOString().slice(0, 10);
    this.trucks = routesFC.features.map((f, i) => {
      const cruise = 21 + Math.random() * 3;                         // m/s, ~75-86 km/h
      return {
        id: `truck-${i + 1}`, plate: PLATES[i % PLATES.length], driver: DRIVERS[i % DRIVERS.length],
        routeId: f.properties.id, day, tripSeq: 1,
        dist: this.lines.get(f.properties.id).length * (0.05 + Math.random() * 0.6),
        speed: cruise, cruise, slowUntil: 0, dwellUntil: 0, nextPingAt: Date.now() + Math.random() * 3000, last: null,
      };
    });
    this.timer = null; this.lastTick = Date.now();
  }

  tripId(t) { return `${t.routeId}-${t.day}-${t.id.split('-')[1]}-${t.tripSeq}`; }

  step(dtS) {
    const now = Date.now();
    for (const t of this.trucks) {
      const line = this.lines.get(t.routeId);
      if (t.dwellUntil) {                       // arrived: unload, then start a new trip
        if (now < t.dwellUntil) continue;
        t.dwellUntil = 0; t.dist = 0; t.tripSeq++; t.speed = 0; t.nextPingAt = now;
      }
      // occasional slow-down episode (junction, hill, roadworks) lasting 10-40 s of sim time
      if (!t.slowUntil && Math.random() < 0.01) t.slowUntil = now + (10 + Math.random() * 30) * 1000 / this.o.simSpeed;
      if (t.slowUntil && now > t.slowUntil) t.slowUntil = 0;
      const target = t.slowUntil ? t.cruise * 0.35 : t.cruise;
      t.speed = Math.max(0, Math.min(27, t.speed + (target - t.speed) * Math.min(1, 0.15 * dtS) + gauss() * 0.3));
      t.dist += t.speed * dtS * this.o.simSpeed;
      if (t.dist >= line.length) {
        t.dist = line.length; t.speed = 0; t.slowUntil = 0;
        t.dwellUntil = now + this.o.dwellS * 1000; t.nextPingAt = now;   // report arrival immediately
      }
    }
  }

  entity(t) {
    const line = this.lines.get(t.routeId), p = pointAt(line, t.dist);
    const [lon, lat] = offsetMetres(p.p, gauss() * this.o.gpsNoiseM, gauss() * this.o.gpsNoiseM);
    return {
      id: t.id,
      vehicle: {
        trip: { trip_id: this.tripId(t), route_id: t.routeId, schedule_relationship: 'SCHEDULED' },
        vehicle: { id: t.id, label: t.driver, license_plate: t.plate },
        position: {
          latitude: +lat.toFixed(6), longitude: +lon.toFixed(6),
          bearing: +((p.bearing + gauss() * 4 + 360) % 360).toFixed(1),
          speed: +t.speed.toFixed(2),            // m/s, as in GTFS-RT
          odometer: Math.round(t.dist),          // demo: metres since trip start
        },
        current_status: t.dwellUntil ? 'STOPPED_AT' : 'IN_TRANSIT_TO',
        timestamp: nowS(),
      },
    };
  }

  feed(entities, incrementality) {
    return { header: { gtfs_realtime_version: '2.0', incrementality, timestamp: nowS() }, entity: entities };
  }

  /** Full snapshot: last ping of every vehicle (old pings keep their original timestamp). */
  snapshot() { return this.feed(this.trucks.map(t => t.last || (t.last = this.entity(t))), 'FULL_DATASET'); }

  tick() {
    const now = Date.now();
    this.step(Math.min(60, (now - this.lastTick) / 1000)); this.lastTick = now;
    const due = this.trucks.filter(t => now >= t.nextPingAt);
    if (!due.length) return null;
    const { pingMinS, pingMaxS } = this.o;
    for (const t of due) { t.nextPingAt = now + (pingMinS + Math.random() * (pingMaxS - pingMinS)) * 1000; t.last = this.entity(t); }
    return this.feed(due.map(t => t.last), 'DIFFERENTIAL');
  }

  start(onFeed) {
    this.stop(); this.lastTick = Date.now();
    this.timer = setInterval(() => { const f = this.tick(); if (f) onFeed(f); }, this.o.tickMs);
    return this;
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}
