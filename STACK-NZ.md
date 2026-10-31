# Stack for New Zealand – live truck-location tracking

## Changes from the original research (Vietnam → NZ)

| Item | Replaced with | License | Notes |
|---|---|---|---|
| Base data | [Geofabrik – New Zealand extract](https://download.geofabrik.de/australia-oceania/new-zealand.html) (`new-zealand-latest.osm.pbf`, ~386 MB, updated daily) | ODbL | Replaces the Vietnam extract. Used by Planetiler (tiles) and Valhalla/OSRM/GraphHopper (routing + map matching). Attribution "© OpenStreetMap contributors" is mandatory. |
| NZ government data (optional) | [LINZ Data Service](https://data.linz.govt.nz/) – e.g. [NZ Road Centrelines (Topo, 1:50k)](https://data.linz.govt.nz/layer/50329-nz-road-centrelines-topo-150k/) | CC BY 4.0 | Commercial use allowed with attribution: *"Sourced from the LINZ Data Service and licensed for reuse under the CC BY 4.0 licence"* ([attribution guide](https://www.linz.govt.nz/products-services/data/licensing-and-using-data/attributing-linz-data)). Useful for cross-checking/enrichment (road names, sealed/metalled surface, lane count); it has **no** topology or turn restrictions, so routing still uses OSM. Aerial imagery: [LINZ Basemaps](https://basemaps.linz.govt.nz/). |
| Planetiler | Build tiles for **NZ only** instead of Vietnam | Apache-2.0 | `java -jar planetiler.jar --area=new-zealand --download --output=nz.pmtiles` |
| Truck routing | Prefer **Valhalla** (has `truck` costing: height, weight, length) | MIT | OSRM only ships a car profile by default → a truck profile would have to be written. |
| Time zone + language | `Pacific/Auckland` (NZST/NZDT, with DST), locale `en-NZ` | — | English UI; ETA shown in NZ time, e.g. `5:47 pm NZDT`. |

## Proposed production pipeline

```
On-board GPS device (Teltonika/Queclink… or a driver app)
   │  TCP/UDP, device protocol, ping every 10–30 s
   ▼
Traccar  ── supports 200+ protocols, filters noise, stores history, REST + WebSocket
   │  webhook / forward (position events)
   ▼
Map matching: Valhalla trace_route (costing=truck)  [or OSRM /match]
   │  points snapped onto real roads
   ▼
PostGIS: ST_LineLocatePoint(route_geom, point) → progress %, km remaining
         ETA = route duration (Valhalla/OSRM) × remaining share, adjusted by actual speed
   │  emit VehiclePosition (GTFS-RT, JSON or protobuf)
   ▼
WebSocket / SSE gateway (Node/Go)
   ▼
MapLibre GL JS client (web) / maplibre-native or flutter_map (app)
   - basemap: OpenFreeMap (MVP) → self-hosted NZ PMTiles (production)
   - dead-reckoning along the polyline + requestAnimationFrame so trucks move smoothly between pings
```

## MVP: what to keep, what to drop

**Keep:** MapLibre GL JS · OpenFreeMap (free basemap, no API key – no SLA) · OSM NZ (Geofabrik) · GTFS-RT VehiclePosition (as the message schema) · Traccar · Valhalla (both truck routing and map matching) · PostGIS · DIY dead-reckoning.

**Drop / defer:**
- Leaflet, OpenLayers – same role as MapLibre.
- deck.gl, supercluster – only needed with thousands of vehicles.
- OSRM *and* GraphHopper – one engine (Valhalla) is enough; OSRM is only useful if you need very fast routing with the car profile.
- Planetiler + OpenMapTiles + Martin / tileserver-gl + PMTiles – defer to phase 2 when an SLA or a self-hosted basemap is needed (then: Planetiler → `nz.pmtiles` → served statically via a CDN, no tile server required).
- gtfs-realtime-bindings (protobuf) – JSON is enough for the MVP; switch to protobuf when bandwidth matters or when sharing a standard feed.
- maplibre-native / flutter_map – only when building a mobile app.

## References
- GTFS-RT VehiclePosition: https://gtfs.org/documentation/realtime/reference/
- Valhalla map matching: https://valhalla.github.io/valhalla/api/map-matching/api-reference/
- OSRM API: https://project-osrm.org/docs/v5.24.0/api/
- PostGIS: https://postgis.net/docs/ST_LineLocatePoint.html · https://postgis.net/docs/ST_LineInterpolatePoint.html
- Traccar: https://www.traccar.org/ · OpenFreeMap: https://openfreemap.org/ · OSM copyright: https://www.openstreetmap.org/copyright
