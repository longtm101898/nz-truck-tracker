export const REPLAY_FIX_LIMIT = 300;
export const REPLAY_WINDOW_S = 30 * 60;

export function recordTripFix(fixes, timestamp, distanceM) {
  if (!Number.isFinite(timestamp) || !Number.isFinite(distanceM) || distanceM < 0
    || (fixes.length && timestamp <= fixes.at(-1).timestamp)) return;
  const oldest = fixes.findIndex(fix => fix.timestamp >= timestamp - REPLAY_WINDOW_S);
  const expired = oldest < 0 ? fixes.length : oldest;
  const discard = Math.max(expired, fixes.length + 1 - REPLAY_FIX_LIMIT);
  if (discard > 0) fixes.splice(0, discard);
  fixes.push({ timestamp, distanceM });
}

export function tripReplayFeatures(points, index) {
  const trail = points.slice(0, index + 1).map(({ p }) => p);
  if (!trail.length) return [];
  const point = { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: trail.at(-1) } };
  if (trail.length === 1) return [point];
  return [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: trail } }, point];
}
