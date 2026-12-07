# NZ Truck Tracker – live truck-location demo on a New Zealand map

A live vehicle-location view: trucks move smoothly along real roads, each route is drawn as a polyline (the travelled part is shown in grey), and clicking a truck shows its licence plate, route, speed (**Speed**), progress %, distance left (**Remaining**), estimated arrival time (**ETA (NZ time)**, e.g. `5:47 pm NZDT (~3 h 16 min)`) and the time of the last update (**Last updated**: `just now` / `12 s ago`). The web UI is entirely in English (locale `en-NZ`).

![screenshot](screenshot.png)

There are two modes, sharing **the same client code**:

| Mode | Data source | Use it for |
|---|---|---|
| **Server (SSE)** – `npm start` | Node server simulates GPS devices and streams VehiclePosition over `/api/stream` | Development; mirrors the production architecture |
| **Static** – `npm run build` → `dist/` | The simulator runs in the browser (`sim.js`) | Free hosting on GitHub Pages / Netlify / Cloudflare Pages, no backend needed |

## Running in server mode

Requirements: **Node.js 24 LTS or newer** and internet access for the map (MapLibre is loaded from unpkg, the basemap from OpenFreeMap). No `npm install` and no API key needed.

```bash
cd nz-truck-tracker
npm start                 # or: node server.mjs
# open http://localhost:8080
```

| Environment variable | Default | Meaning |
|---|---|---|
| `PORT` / `HOST` | 8080 / 0.0.0.0 | Listening port and address |
| `SIM_SPEED` | 8 | Time compression (1 = real time) |
| `PING_MIN_S` / `PING_MAX_S` | 10 / 25 | Random GPS ping interval (seconds) |
| `GPS_NOISE_M` | 15 | GPS noise standard deviation (metres); set to 0 for no GPS noise |
| `MAX_SSE_CLIENTS` | 500 | Maximum number of concurrent SSE connections |
| `CORS_ORIGIN` | (empty) | Same-origin only by default; set e.g. `https://<your-domain>` if the client is served from another domain |

Slow SSE clients are disconnected rather than queued indefinitely. Reconnecting clients receive a fresh snapshot.

## Static mode + deployment

```bash
npm run build             # creates dist/ (index.html, app.js, sim.js, routes.geojson, config.js in 'local' mode, ...)
cd dist && python3 -m http.server 8090   # try it locally: http://localhost:8090
```

On **Node.js 24 LTS or newer**, `SIM_SPEED`, `PING_MIN_S`, `PING_MAX_S` and `GPS_NOISE_M` also apply at build time (they are written to `dist/config.js`). The build and SSE server both reject invalid values, including `PING_MAX_S` below `PING_MIN_S`. Use `OUT_DIR=/tmp/x npm run build` to build into a different directory. The target must be new, empty, or marked as output from a previous build. Successful builds replace that output, so don't store other files there.

The build includes a `_headers` file (Netlify/Cloudflare Pages): `nosniff`, `Referrer-Policy`, `Permissions-Policy`, and a 1-hour cache for `routes.geojson`. A strict CSP is deliberately **not** set, because MapLibre needs `blob:` workers and external tiles/fonts. MapLibre is loaded from unpkg with SRI (`integrity`) – if you change its version, recompute the hashes.

Deploy the `dist/` folder (requires your own account):
- **Netlify**: drag and drop `dist/` onto https://app.netlify.com/drop , or use the CLI: `npx netlify-cli deploy --dir=dist --prod --no-build`.
- **Cloudflare Pages**: `npx wrangler pages deploy dist --project-name nz-truck-tracker` (or upload directly in the dashboard).
- **GitHub Pages**: push the repo, then Settings → Pages → deploy from a branch using the `/docs` folder (rename/copy `dist` to `docs`), or upload `dist/` with GitHub Actions. A `.nojekyll` file is already included.

All paths are relative, so the site also works under a subpath (e.g. `https://<github-user>.github.io/nz-truck-tracker/`).

Run `npm test` for the local build, simulation, and SSE checks. CI also rebuilds and verifies that the committed `dist/` matches the current source.

Run `npm run build && node scripts/browser-smoke.mjs` for the Chrome scenarios also run by CI. The harness uses the installed Chrome (`CHROME_PATH` overrides `google-chrome`) and Node's built-in WebSocket with CDP for touch and pointer emulation, so it doesn't install another browser or npm dependencies. Setup downloads the same pinned MapLibre JS/CSS as the app; Chrome still checks their integrity, but the test page serves them locally, uses a tile-free map style and NZTA fixture, and blocks external requests during the scenarios.

## Project structure

```
server.mjs                 HTTP server + SSE (no dependencies), uses the shared simulator in public/sim.js
public/index.html          User interface (English)
public/app.js              MapLibre, feed handling, snapping + dead-reckoning + requestAnimationFrame, panel
public/source.js           Data-source adapters: sseSource (server) | localSource (browser)
public/sim.js              Fleet simulator → GTFS-RT-style FeedMessage (shared by Node and the browser)
public/geo.js              Geometry: project a point onto a polyline (≈ ST_LineLocatePoint), interpolate (≈ ST_LineInterpolatePoint)
public/config.js           mode 'sse' (the static build overrides it with 'local')
data/routes.geojson        7 real routes fetched from OSRM (stored statically; OSRM is not called at runtime)
scripts/fetch-routes.mjs   Re-fetches the routes from router.project-osrm.org (npm run fetch-routes)
scripts/build-static.mjs   Builds dist/ (npm run build)
STACK-NZ.md                Proposed stack for NZ + production pipeline + what to keep/drop for the MVP
```

Routes: Auckland→Hamilton, Auckland→Tauranga, Wellington→Palmerston North, Christchurch→Dunedin, Napier→Taupō, Hamilton→New Plymouth, Christchurch→Nelson.

## NZTA road events

Enable **Show NZTA road events** to see active state highway incidents and works as red points and lines. Both modes fetch GeoJSON directly from the public [NZTA Highway Information service](https://www.arcgis.com/home/item.html?id=ff0c25d3abcc49668703f0e8c2cfdf83) (Road Events and Road Area Events), which supports browser CORS without a key or proxy. Data: Waka Kotahi NZ Transport Agency, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Dashed routes and truck-list labels mark routes **possibly affected (estimate)** when event geometry is within roughly 120 metres of the saved route. This compares the full route, including travelled sections; it can match nearby roads or miss events, and does not change ETAs or indicate whether a route is safe to drive. Events refresh every two minutes while enabled. If either feed fails, the app clears the event and impact overlays and offers **Retry road events**; truck tracking continues.

Use **Browse road events** to read event details even when the map is unavailable. With a working map, choosing an event opens a popup that stays open across refreshes while that event remains active.

## How it works

1. **The simulator** sends a noisy GPS ping for each truck every 10–25 seconds, as a GTFS-RT `FeedMessage` (JSON):
   `entity[].vehicle = { trip{trip_id, route_id}, vehicle{id, label, license_plate}, position{latitude, longitude, bearing, speed(m/s), odometer}, current_status, timestamp }`.
   Server: `GET /api/stream` (SSE; FULL_DATASET first, then DIFFERENTIAL, 10 s heartbeat), `GET /api/vehicle-positions` (snapshot), `GET /api/routes`.
2. **The client** snaps each ping onto the polyline (searching only a window around the previous position, sized by speed) → the "anchor" is the distance along the route. The ping's age is computed as `header.timestamp − entity.timestamp` (both from the server clock), so client clock skew has no effect.
3. The marker normally eases toward an estimated position (**dead-reckoning**) capped at the stale-signal threshold (75 s with default settings). A fresh trip or a resynchronisation can reset the position. When a fix goes stale, the display holds the estimate, marks the signal lost, and withholds live speed and ETA.
4. **Progress / Remaining / ETA** are computed from the distance along the route; ETA = remaining share × OSRM duration × 1.1 (truck factor), shown in `Pacific/Auckland` time (NZST/NZDT). The ETA is the *equivalent real-world* time – with `SIM_SPEED>1` the demo trucks arrive earlier.
5. On arrival a truck reports `STOPPED_AT` (`Arrived, unloading`), waits 30 seconds (real time) and then starts a new trip (new trip_id).
6. SSE reports `Live` after a full snapshot. If the stream disconnects or goes 35 s without a feed or heartbeat, the client reconnects automatically (backoff up to 30 s) and waits for another full snapshot.

## Going to production

Replace the simulator with: GPS devices → **Traccar** → map matching (**Valhalla** `trace_route`, `truck` costing) → **PostGIS** for progress/ETA → WebSocket/SSE. The client keeps the same VehiclePosition format. Details: `STACK-NZ.md`.

## Notes

- The truck list remains available when the map cannot load. A stalled MapLibre download times out after 4 seconds; use **Retry map** to try again. OpenFreeMap is free but has no SLA. For production, self-host an NZ PMTiles file (Planetiler).
- `router.project-osrm.org` is a demo server (usage-limited) – it is only used once to generate `routes.geojson`.
- Licensing: © OpenStreetMap contributors (ODbL), OpenFreeMap, OpenMapTiles. Expand the compact attribution control at the bottom right of the map to see the credits.
- `data/routes.geojson` is generated by OSRM from OSM data ⇒ it is an ODbL derivative database (© OpenStreetMap contributors). MapLibre GL JS is licensed under BSD-3-Clause.
- Mobile UI: trucks have an enlarged tap area (±18 px); when a truck is selected, the map shifts so the truck is not hidden behind the bottom sheet. Keyboard: Enter/Space selects a truck in the list, Esc closes the panel.
- The fleet filters show counts for the whole fleet. **Needs attention** means the last GPS fix is stale, even if it reported arrival. **Arriving soon** means an estimated ETA of 30 minutes or less, not a countdown at the demo's accelerated speed. Opening these filters brings the oldest fix or nearest ETA to the top; updates don't reshuffle the rows you're viewing. Copy the URL to share the filter (for example, `#fleet=needs-attention`), not the current truck positions or simulation session.
- **Replay this trip** in truck details steps through GPS fixes recorded in the current tab, up to 30 minutes and 300 fixes per truck. The dotted line connects recorded fixes snapped to the route; it is not a reconstruction of the road taken between fixes. Live tracking continues while replaying. A new trip or page reload starts a new history, and **Pause map animation** stops automatic playback without disabling the slider.
- **GPS signal lost** groups trucks newly losing signal while the tab is visible and the feed is live. The banner works without the map and stays visible while searching, filtering or viewing truck details. **View needs attention** selects that fleet filter without clearing your search or leaving replay; close truck details to see the list on phones. **Dismiss** hides the banner. Initial data, SSE reconnection and returning to the tab do not announce existing signal losses. There are no background, sound or system notifications.
- Search by licence plate or route; use an arrow (e.g. `Auckland → Hamilton`, `Auckland -> Hamilton` or `Auckland > Hamilton`) to match the origin and destination in that order. Results also respect the selected fleet filter, but chip counts still represent the whole fleet. Press `/` to focus the search and `Escape` in the field to clear it. Search text stays on the page, not in the shareable URL.
- **Pause map animation** (or the system reduced-motion preference) replaces smooth movement with updates at GPS fixes, removes camera flights, and turns off automatic camera follow until explicitly enabled.
