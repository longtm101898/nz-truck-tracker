// Runtime configuration. The static build (npm run build) overwrites this file with mode: 'local'.
export default {
  mode: 'sse',                    // 'sse' = Node server (/api/stream) · 'local' = in-browser simulator
  routesUrl: 'api/routes',
  streamUrl: 'api/stream',
  sim: { simSpeed: 8, pingMinS: 10, pingMaxS: 25, gpsNoiseM: 15 },   // used by 'local' mode only
};
