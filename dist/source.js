// Data-source adapters. Both deliver the same events to the client:
//   onConfig({ sim_speed, ping_max_s }), onFeed(FeedMessage), onStatus('live' | 'connecting' | 'offline')
// so app.js has a single code path whether data comes from the SSE server or the in-browser simulator.

/** Server mode: Server-Sent Events with manual reconnect + exponential backoff. */
export function sseSource(url, { onConfig, onFeed, onStatus }) {
  let es = null, retryMs = 1000, timer = null, closed = false;
  const parse = (fn) => (e) => { try { fn(JSON.parse(e.data)); } catch (err) { console.error('Bad SSE message', err); } };
  const open = () => {
    onStatus('connecting');
    es = new EventSource(url);
    es.onopen = () => { retryMs = 1000; onStatus('live'); };
    es.addEventListener('config', parse(onConfig));
    es.addEventListener('vehicle_positions', parse(onFeed));
    es.onerror = () => {
      // The browser retries by itself while readyState is CONNECTING; if it gave up (CLOSED), we retry.
      if (es.readyState === EventSource.CLOSED && !closed) {
        onStatus('offline');
        clearTimeout(timer); timer = setTimeout(open, retryMs); retryMs = Math.min(retryMs * 2, 30000);
      } else onStatus('connecting');
    };
  };
  open();
  return { close() { closed = true; clearTimeout(timer); es?.close(); } };
}

/** Static mode: the same simulator as the server, running in the page. Messages go through
 *  JSON serialisation so the client sees exactly what it would receive over the wire. */
export async function localSource(routesFC, simOpts, { onConfig, onFeed, onStatus }) {
  const { FleetSimulator } = await import('./sim.js');
  const sim = new FleetSimulator(routesFC, simOpts);
  const wire = (feed) => onFeed(JSON.parse(JSON.stringify(feed)));
  onConfig({ sim_speed: sim.o.simSpeed, ping_max_s: sim.o.pingMaxS });
  onStatus('live');
  wire(sim.snapshot());
  sim.start(wire);
  return { close() { sim.stop(); } };
}
