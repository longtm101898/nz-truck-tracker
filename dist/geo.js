// Polyline geometry shared by the browser client and the Node simulator (ES module).
// cumulative length, interpolation (~ PostGIS ST_LineInterpolatePoint), point projection (~ ST_LineLocatePoint).
const R = 6371008.8;
const rad = d => d * Math.PI / 180;
const deg = r => r * 180 / Math.PI;

export function haversine(a, b) {
  const dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function bearing(a, b) {
  const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1]));
  const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0]));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Offset a lon/lat point by metres north/east (small distances). */
export function offsetMetres([lon, lat], north, east) {
  return [lon + deg(east / (R * Math.cos(rad(lat)))), lat + deg(north / R)];
}

export function prepare(coords) {
  // drop consecutive duplicate vertices (zero-length segments break bearings)
  const pts = coords.filter((c, i) => i === 0 || c[0] !== coords[i - 1][0] || c[1] !== coords[i - 1][1]);
  if (pts.length < 2) throw new Error('Route needs at least 2 distinct points');
  const cum = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + haversine(pts[i - 1], pts[i]);
  return { coords: pts, cum, length: cum[pts.length - 1] };
}

/** Index i of the segment [i, i+1] containing distance d (always 0..n-2). */
export function segmentAt(line, d) {
  const { cum } = line;
  let lo = 0, hi = cum.length - 1;
  while (lo < hi - 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; }
  return lo;
}

/**
 * Position and heading at distance d (m) along the line.
 * Heading looks ~LOOK_AHEAD m forward so the icon does not twitch on tiny zig-zags.
 */
export function pointAt(line, d, lookAhead = 150, lookBehind = 30) {
  d = Math.max(0, Math.min(line.length, d));
  const i = segmentAt(line, d), a = line.coords[i], b = line.coords[i + 1];
  const t = (d - line.cum[i]) / (line.cum[i + 1] - line.cum[i]);
  const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  // window clamped inside the line so the heading stays valid at both ends
  const d0 = Math.max(0, Math.min(d - lookBehind, line.length - lookAhead - lookBehind));
  const d1 = Math.min(line.length, d0 + lookAhead + lookBehind);
  const i0 = segmentAt(line, d0), i1 = segmentAt(line, d1) + 1;
  return { p, bearing: bearing(line.coords[i0], line.coords[i1]), index: i };
}

/**
 * Project a GPS point onto the line. Searches only [hint - back, hint + fwd] when a hint is
 * given (prevents jumping to a different part of a route that passes nearby), and falls back
 * to the whole line if nothing in the window is within maxDist.
 * Returns { along (m from start), distToLine (m) }.
 */
export function project(line, pt, { hint = null, back = 3000, fwd = 30000, maxDist = 300 } = {}) {
  const kx = Math.cos(rad(pt[1])) * R * Math.PI / 180, ky = R * Math.PI / 180;
  const search = (from, to) => {
    const i0 = segmentAt(line, Math.max(0, from)), i1 = segmentAt(line, Math.min(line.length, to));
    let best = { distToLine: Infinity, along: 0 };
    for (let i = i0; i <= i1; i++) {
      const a = line.coords[i], b = line.coords[i + 1];
      const ax = (a[0] - pt[0]) * kx, ay = (a[1] - pt[1]) * ky, bx = (b[0] - pt[0]) * kx, by = (b[1] - pt[1]) * ky;
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
      const dist = Math.hypot(ax + t * dx, ay + t * dy);
      if (dist < best.distToLine) best = { distToLine: dist, along: line.cum[i] + t * (line.cum[i + 1] - line.cum[i]) };
    }
    return best;
  };
  let r = hint == null ? null : search(hint - back, hint + fwd);
  if (!r || r.distToLine > maxDist) {
    const g = search(0, line.length);
    if (!r || g.distToLine < r.distToLine) r = g;
  }
  return r;
}

/** Coordinates of the sub-line between d0 and d1. */
export function slice(line, d0, d1) {
  const a = pointAt(line, d0), b = pointAt(line, d1);
  return [a.p, ...line.coords.slice(a.index + 1, b.index + 1), b.p];
}
