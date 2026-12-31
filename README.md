# Living Toronto

![City feeds to Live state to 3D scene](docs/overview.svg)

**A live 3D miniature of Toronto driven by real-time city data.** TTC buses and streetcars move along their routes, flights approach Pearson and Billy Bishop, ships cross Toronto Harbour, Lake Ontario's gauge sets the water level, and the CN Tower glows with tonight's lighting schedule.

**See it live: [living-toronto.onrender.com](https://living-toronto.onrender.com)**

Built on Philip Anderson's [Living Boston](https://github.com/RealMithrandir/living-boston). Part of [Living World](https://world.pja.fyi).

![Downtown Toronto, CN Tower, and Inner Harbour at golden hour](docs/media/toronto/skyline.jpg)

| | |
|---|---|
| ![Toronto Harbour, Toronto Islands, and Billy Bishop Airport](docs/media/toronto/harbour.jpg) | ![Downtown Toronto and CN Tower at night with harbour reflections](docs/media/toronto/night.jpg) |

## From city feeds to the scene

Select a vehicle to inspect its source and age. Compare that timestamp with a station departure. One can describe a measured position while the other describes a scheduled event.

```mermaid
flowchart LR
  A[Transit and aircraft feeds] --> B[Position and time]
  C[Lake gauge and weather] --> D[Environmental conditions]
  B --> E[3D Toronto scene]
  D --> E
  F[Building and route geometry] --> E
  E --> G[Inspect source and age]
```

I adapted the original Living Boston project for Toronto using local geometry, transit feeds and harbour conditions. The city model includes a 553 m CN Tower. Smooth motion between updates can represent an estimate, so check the source time before interpreting a position.

## Checking a transit feed

![The recorded TTC sample matched 1,592 of 1,813 vehicles to routes, leaving 221 unmatched.](docs/route-matching.svg)

For Toronto, I paired bus and streetcar positions with a static route file. The [source registry](cities/toronto/registry/sources.json) records a **14 December 2026** sample. The 223 matched streetcars are already included in the 1,592 matches. This check measures route matching, not service reliability. Subway positions are outside this feed.

Recalculate the recorded result from the repository root without contacting a live service. The command reads the saved test summary. It does not replay the original vehicle feed.

```sh
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
const sources = JSON.parse(readFileSync('cities/toronto/registry/sources.json', 'utf8'))
const sample = sources.find(s => s.id === 'transit-ttc').tested
const counts = sample.result.replaceAll(',', '').match(/(\d+) vehicles;?\s+(\d+) matched/)
if (!counts) throw Error('Review the updated TTC sample format')
const [, total, matched] = counts.map(Number)
console.log(sample.at, total - matched, 'unmatched', (100 * matched / total).toFixed(1) + '% matched')
JS
```

## What it does

- **A 3D Toronto.** City of Toronto 2026 3D Massing, OpenStreetMap 3D building parts, Overture Maps, and open elevation data across Greater Toronto — including a multi-part 553.3 m CN Tower, Rogers Centre, Union Station, and Toronto Islands.
- **Live transit & mobility.** TTC buses and streetcars from GTFS-realtime, TTC subway & LRT next-train station departures (Lines 1, 2, 4, 5, and 6), live TTC service alerts and elevator/escalator outages, 1,084 Bike Share Toronto docks, and optional GO Transit / UP Express rail positions with a free Metrolinx key.
- **Sky, lake & conditions.** Live aircraft around Pearson (CYYZ) and Billy Bishop (CYTZ), Lake Ontario vessels via AIS, Toronto Harbour water levels from Fisheries and Oceans Canada (CHS IWLS station 13320), Environment Canada surface weather stations and alerts, plus sun, moon, rain, snow, and skyline reflections on the lake.
- **City activity & landmarks.** A rules engine correlates transit disruptions, road restrictions, weather, lake levels, and CN Tower nightly lighting themes. Click any building, vehicle, dock, weather station, or RESCU traffic camera to inspect its source and age, or double-click a vehicle to ride along.
- **Time, playback & exploration.** Playback across recorded history, weather and lighting previews, neighborhood boundaries, search (`/`), transit route explorer (`L`), saved views (`P`), ambient mode (`M`), and underground mode (`U`).

Every item shows its source, its age, and whether it is *observed, estimated, scheduled, historical*, or *simulated*.

## Toronto data flow

```mermaid
flowchart TD
    A["Toronto feed adapters"] --> B["Current city state"]
    B --> C["Server-sent updates"]
    C --> D["Three.js scene"]
    B --> E["SQLite history"]
    E --> F["Playback"]
    G["Prebuilt Toronto tiles"] --> D
```

The arrows trace live updates and stored history. The tiles supply the backdrop. For a quick check, select a vehicle, inspect its source and age, then switch to playback with **T**. A moving marker alone cannot establish when a provider last reported a position.

### Review the Toronto adaptation

Start with [local feeds and rules](cities/toronto/), then compare the [shared architecture](ARCHITECTURE.md) with [source attribution](DATA_SOURCES.md). The project builds on Living Boston. City-specific data belongs in the city pack so changes to the shared renderer can be tested across cities.

After installing dependencies, run these checks from the repository root.

```sh
CITY=toronto npm run typecheck
CITY=toronto npm test
```

The [unit tests](tests/units.test.ts) distinguish a temperature from a change in temperature. Freezing is 32 °F, but a rise of 5 °C is a rise of 9 °F. Both display modes must preserve a zero change.

## Run it

Needs Node 22.12 or newer (Node 20.19+ also works).

```sh
git clone https://github.com/KVishal1012/living-toronto && cd living-toronto
npm ci
CITY=toronto sh tools/get-city.sh   # downloads pinned Toronto tiles, checksum verified
CITY=toronto npm run build
CITY=toronto npm start               # http://localhost:8787
```

No API keys are required to run Living Toronto. `CITY=toronto npm run dev` starts the server and Vite dev server with hot reload on port 5173.

Optional keys in `.env` (copy `.env.example`):

- `METROLINX_API_KEY`: enables live GO Transit and UP Express train positions.
- `AIRCRAFT_PROVIDER=adsb.lol`: uses ODbL aircraft feeds (recommended for public deployments).

## How it works

```
 public feeds ──► adapters ──► store ──► shared SSE stream ──► browser
                      │          ├──► rules ──► city activity
                      │          └──► SQLite history
 OSM · 3D Massing · DEM ──► bake ──► compressed tiles ──► Three.js + custom shaders
```

Custom Three.js renderer with hand-written GLSL shaders, a single Node process, SQLite history, and server-sent events. Toronto-specific adapters, rules, static transit geometry, and tests live under [`cities/toronto/`](cities/toronto/). See [ARCHITECTURE.md](ARCHITECTURE.md) for engine details.

## Data & licenses

All Toronto data sources are documented in [`cities/toronto/registry/sources.json`](cities/toronto/registry/sources.json) and engine-wide feeds in [`registry/engine.json`](registry/engine.json). See [DATA_LICENSES.md](DATA_LICENSES.md) for attribution and licensing terms.

## Using it

Drag to pan, right-drag to rotate and tilt, scroll to zoom (pinch and twist on touch). Click anything for details; double-click a vehicle to ride along.

`/` search · `L` layers & TTC routes · `P` places · `T` time & playback · `U` underground · `M` ambient · `H` hide interface · `?` about

## Development

`npm run typecheck` · `npm test` · `CITY=toronto npm run probe -- '^ttc' 20` · `CITY=toronto npm run registry`

Code is [MIT](LICENSE). Data keeps its own licenses. Not affiliated with or endorsed by the TTC, Metrolinx, the City of Toronto, Environment and Climate Change Canada, or any data provider. Not for navigation, safety, or travel decisions.
