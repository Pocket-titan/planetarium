# Solar System

Browser-based 3-D solar system with free time control. See [PLAN.md](PLAN.md) for the roadmap.

```sh
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (vitest)
npm run build      # typecheck + production build
npm run data             # all catalogs below
npm run data:ephemeris   # JPL DE440 (kernel ~120 MB, auto-downloaded) → re-fitted chunks (22.8 MB)
npm run data:moons       # JPL mean elements + Horizons calibration → public/data/moons
npm run data:spacecraft  # JPL Horizons trajectories → public/data/spacecraft (11.2 MB)
npm run data:refresh     # refresh what's due (satellites / comets / asteroids); not scheduled
npm run data:asteroids   # JPL SBDB, ~110 MB cached in data/raw → public/data/asteroids (41.6 MB)
npm run data:comets      # JPL SBDB → public/data/comets (0.5 MB)
npm run data:satellites  # Space-Track full catalog if .env has credentials, else CelesTrak; cached 2 h
npm run test:tools       # Python pipeline unit tests
```

For the full satellite catalog, copy `.env.example` to `.env` (gitignored) and fill in your Space-Track
username and password, then run `npm run data:satellites -- --source spacetrack`.

Catalogs are generated, not committed (`public/data/` is gitignored). Without them the app still runs and
shows a hint in the relevant panel.

**Controls:** drag to rotate · right-drag to pan · scroll to zoom · click a label or list entry to focus ·
`/` go to anything (planets, moons, spacecraft, comets, asteroids, satellites) · `Space` play/pause · `[` `]` slower/faster · `R` reverse · `N` now · `0`–`9` focus planets (0 = Sun) · `M` Moon ·
click an asteroid, comet or satellite to select it · `F` focus selection · `Esc` clear ·
drag the jog slider to scrub (1 hour/s … 1000 years/s) · type a date (e.g. `1969-07-20 20:17` or `-0500-03-21`) and press Go.

Deep links: `?t=1969-07-20T20:17&focus=moon`

## Layout
```
src/
  time/TimeController.ts            sim clock: rate presets, reverse, jog, clamping, date parse/format
  ephemeris/types.ts                EphemerisProvider interface (swap point for DE440 in Phase 4)
  ephemeris/AstronomyEngineProvider.ts   VSOP87 fallback (+ precise Earth orientation)
  ephemeris/ChebyshevEphemeris.ts   DE440 chunk loader + Chebyshev evaluation
  ephemeris/PlanetaryEphemeris.ts   DE440 / VSOP87 / moons combined provider
  ephemeris/moons.ts                moon models (L1.2 Galilean, calibrated mean elements)
  ephemeris/timescales.ts           UTC → TT → TDB
  spacecraft/SpacecraftLayer.ts     Horizons trajectories, Hermite interpolation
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
  ui/AsteroidPanel.ts               asteroid classes, comets, brightness, search
  ui/SatellitePanel.ts              satellite categories, data age, search
tools/build_asteroids.py            SBDB → binary chunks (stdlib Python)
tools/build_comets.py               SBDB → comets.json
tools/build_satellites.py           Space-Track / CelesTrak → catalog.json
tools/build_ephemeris.py            DE440 SPK → re-fitted Chebyshev chunks
tools/build_moons.py                moon elements (JPL table + Horizons calibration)
tools/build_spacecraft.py           Horizons → spacecraft trajectories
tools/refresh_data.py               refresh due catalogs (for a future cron job)
  ui/Hud.ts                         DOM HUD
  main.ts                           wiring + frame loop
```
