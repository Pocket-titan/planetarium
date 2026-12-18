# Solar System

Browser-based 3-D solar system with free time control. See [PLAN.md](PLAN.md) for the roadmap.

```sh
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (vitest)
npm run build      # typecheck + production build
npm run data             # all catalogs below
npm run data:ephemeris   # JPL DE440 (kernel ~120 MB, auto-downloaded) → re-fitted chunks (22.8 MB)
npm run data:moons       # JPL mean elements + Horizons calibration → public/data/moons (~15 min)
npm run data:missions    # tools/missions.py + Horizons trajectories → public/data/missions (~45 min)
npm run data:summaries   # opening sentences from Wikipedia → public/data/summaries.json.gz
npm run data:asteroids   # JPL SBDB, ~110 MB cached in data/raw → public/data/asteroids (25.6 MB orbits + 11 MB names)
npm run data:comets      # JPL SBDB → public/data/comets (0.2 MB gzipped)
npm run data:satellites  # CelesTrak GP + SATCAT, cached 2 h → public/data/satellites (1.2 MB gzipped)
npm run data:refresh     # refresh what's due (satellites / comets / asteroids) in a local checkout
npm run data:spacecraft  # JPL Horizons trajectories → data/spacecraft (not deployed; not shown in the app)
npm run test:tools       # Python pipeline unit tests
```

Catalogs are generated, not committed (`public/data/` is gitignored). Without them the app still runs and
shows a hint in the relevant panel. Text catalogs are stored gzipped and un-gzipped in the browser
(`src/util/fetchData.ts`), so they're small on any static host.

## Deployment (GitHub Pages)

`.github/workflows/deploy.yml` builds every catalog from its public source, runs the tests, builds the site
and publishes it to GitHub Pages — on each push to `main`, every Monday and Thursday (fresh satellite
elements, new asteroid epoch), and on demand (Actions tab → "Build data and deploy" → Run workflow).
One-time setup: repository Settings → Pages → Source: **GitHub Actions**.

What a visitor downloads: ~0.2 MB code, 3.4 MB textures, 2 MB ephemeris (one century), 1.4 MB satellites and
comets, then asteroids streamed brightest-first (26 MB on desktop; 8 MB on phones, which start with the
brightest ~500k). Asteroid names (11 MB) only load when the search is used.

**Missions:** the info panel of the Sun, a planet, moon, asteroid or comet lists the missions to it; click one to
see its trajectory (from JPL Horizons, where it has the craft) and a panel with dates, status and links. Missions
are also in the search box. Nothing mission-related is drawn otherwise.

**Controls:** drag to rotate · right-drag to pan · scroll to zoom · click a label or list entry to focus ·
`/` go to anything (planets, moons, comets, asteroids, satellites) · `Space` play/pause · `[` `]` slower/faster (slowing down past real time runs backwards) · `N` now · `W` `A` `S` `D` move the view while staying with the focused body (Shift: faster) · `0`–`9` focus planets (0 = Sun) · `M` Moon ·
click an asteroid, comet or satellite to select it · `F` focus selection · `Esc` clear ·
drag the timeline to move through 1550–2650 · type a date (e.g. `1969-07-20 20:17`) and press Go.

**Share links** (the address bar always holds one for the current view):
`?t=1969-07-20T20:17Z&focus=moon&rate=1h` · `?focus=sat:25544` (NORAD ID) · `?focus=comet:1P/Halley&t=1986-02-09` ·
`?focus=ast:99942` (number) or `ast:2024 YR4` (designation) · `?focus=moon:802` (smaller moons, by NAIF ID) · `&paused=1` · `&d=42000` (camera distance, km) ·
rates `1s 1m 1h 6h 1d 1w 1mo 1y 10y 100y 1000y`, prefix `-` to run backwards.

## Layout
```
src/
  time/TimeController.ts            sim clock: signed rate ladder, pause, clamping, date parse/format
  ephemeris/types.ts                EphemerisProvider interface (swap point for DE440 in Phase 4)
  ephemeris/AstronomyEngineProvider.ts   VSOP87 fallback (+ precise Earth orientation)
  ephemeris/ChebyshevEphemeris.ts   DE440 chunk loader + Chebyshev evaluation
  ephemeris/PlanetaryEphemeris.ts   DE440 / VSOP87 / moons combined provider
  ephemeris/moons.ts                moon models (L1.2 Galilean, calibrated mean elements)
  smallbodies/MinorMoonLayer.ts     the ~440 smaller moons as points
  missions/MissionCatalog.ts        mission catalog; trajectory sampling (two-body from the nearest sample)
  missions/MissionView.ts           selected mission: craft marker, cruise path, path near a planet
  ui/links.ts                       info-panel title links (Wikipedia, JPL SBDB, N2YO)
  ephemeris/timescales.ts           UTC → TT → TDB
  spacecraft/SpacecraftLayer.ts     Horizons trajectories, Hermite interpolation (not used by the app)
  ephemeris/bodies.ts               body catalogue (radii, GM, colours, rings)
  math/kepler.ts                    osculating elements, Kepler + universal conic propagation, orbit paths
  scene/BodyView.ts                 sphere, rings, label, orbit line per body
  scene/CameraRig.ts                camera-relative origin, orbit controls, fly-to
  scene/Starfield.ts                placeholder background stars
  smallbodies/AsteroidLayer.ts      chunk streaming, GPU points, picking, names/search
  smallbodies/CometLayer.ts         CPU conic propagation, tails, picking
  smallbodies/asteroidShaders.ts    Kepler solver in GLSL (+ picking pass)
  smallbodies/SelectionView.ts      selected object marker + orbit path
  satellites/SatelliteLayer.ts      catalog, worker pool, GPU points, picking, exact SGP4 for the selection
  satellites/sgp4.worker.ts         SGP4 batch propagation (TEME → J2000 ecliptic)
  ui/LayersPanel.ts                 tabbed bottom-right panel
  ui/GoToBox.ts, ui/fuzzy.ts        unified fuzzy search
  ui/AsteroidPanel.ts               asteroid classes, comets, brightness, size limit (drives chunk loading)
  ui/SatellitePanel.ts              satellite categories, data age, search
  ui/link.ts                        share links: encode / decode the view in the query string
  ui/About.ts                       "About & credits" dialog (data sources, licences)
  util/fetchData.ts                 fetch with in-browser un-gzip
tools/build_asteroids.py            SBDB → binary chunks (stdlib Python)
tools/build_comets.py               SBDB → comets.json.gz
tools/build_satellites.py           CelesTrak → catalog.json.gz
tools/build_ephemeris.py            DE440 SPK → re-fitted Chebyshev chunks
tools/build_moons.py                moon elements (JPL table + Horizons calibration)
tools/build_minor_moons.py          the ~440 smaller moons (JPL table + Horizons)
tools/missions.py                   curated mission list (targets, dates, status, links)
tools/build_missions.py             mission catalog + spacecraft trajectories from Horizons
tools/build_spacecraft.py           Horizons → spacecraft trajectories
tools/refresh_data.py               refresh due catalogs in a local checkout
.github/workflows/deploy.yml        build data + test + deploy to GitHub Pages
  ui/Hud.ts                         DOM HUD
  main.ts                           wiring + frame loop
```
