// Data-source adapters. Both deliver the same events to the client:
//   onConfig({ sim_speed, ping_max_s }), onFeed(FeedMessage), onStatus('live' | 'connecting' | 'offline')
// so app.js has a single code path whether data comes from the SSE server or the in-browser simulator.

/** Server mode: Server-Sent Events with manual reconnect + exponential backoff. */
export function sseSource(url, { onConfig, onFeed, onStatus }) {
  const idleMs = 35000;
  let es = null, retryMs = 1000, retryTimer, idleTimer, closed = false;
  const open = () => {
    const stream = es = new EventSource(url);
    let hasSnapshot = false;
    const isCurrent = () => !closed && es === stream;
    const reconnect = () => {
      if (!isCurrent()) return;
      clearTimeout(idleTimer);
      es = null;
      stream.close();
      onStatus('offline');
      retryTimer = setTimeout(open, retryMs);
      retryMs = Math.min(retryMs * 2, 30000);
    };
    const resetIdleTimer = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(reconnect, idleMs);
    };
    const parse = (fn) => (e) => {
      if (!isCurrent()) return;
      try { fn(JSON.parse(e.data)); } catch (err) { console.error('Bad SSE message', err); }
    };
    onStatus('connecting');
    resetIdleTimer();
    stream.addEventListener('config', parse(onConfig));
    stream.addEventListener('heartbeat', () => { if (isCurrent() && hasSnapshot) resetIdleTimer(); });
    stream.addEventListener('vehicle_positions', parse(feed => {
      if (!Array.isArray(feed?.entity) || (!hasSnapshot && feed.header?.incrementality !== 'FULL_DATASET')) return;
      onFeed(feed);
      resetIdleTimer();
      if (!hasSnapshot) {
        hasSnapshot = true;
        retryMs = 1000;
        onStatus('live');
      }
    }));
    stream.onerror = () => {
      if (!isCurrent()) return;
      if (stream.readyState === EventSource.CLOSED) reconnect();
      else {
        hasSnapshot = false;
        onStatus('connecting');
      }
    };
  };
  open();
  return { close() {
    closed = true;
    clearTimeout(idleTimer);
    clearTimeout(retryTimer);
    es?.close();
  } };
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
