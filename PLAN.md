# Solar System Simulator — Plan

A browser-based 3‑D model of the solar system that uses public data: planets, moons, asteroids, comets,
artificial satellites and spacecraft. You can scrub through time freely: pause, fast-forward,
rewind, or jump to any date. Target: **60 FPS on a mid-range laptop**.

---

## 1. Core architecture principles

1. **Position is a function of time.** Every object exposes `state(t) → (position, velocity)`.
   Nothing is stepped forward frame by frame, so jumping, rewinding and any playback rate (1 s/s
   up to 1000 yr/s) all cost the same. Use real numerical integration only in the optional sandbox
   (Phase 5).
2. **Do the precise math on the CPU in float64. Send only camera-relative values to the GPU.**
   - World frame: **heliocentric, J2000 mean ecliptic**, in **kilometres**, with +Z as ecliptic north.
   - Floating origin: every frame the focused object becomes the scene origin (0,0,0), and all
     other positions are uploaded relative to it. This avoids float32 jitter at 10⁹–10¹² km.
   - Logarithmic depth buffer, because scales run from metres to light-hours.
3. **Swap data sources behind interfaces.** `EphemerisProvider` hides where positions come from.
   Phase 1 uses `astronomy-engine` (VSOP87/ELP). Phase 4 replaces it with JPL DE440/441 Chebyshev
   segments without touching the renderer.
4. **Pre-process data offline and stream it in.** Large catalogs (asteroids, kernels) are converted
   into compact binary files, served statically, and loaded on demand: by time window for
   ephemerides, by brightness for asteroids.
5. **Make sizes readable, not just true to scale.** Spheres use true radii. Each body also has a
   screen-space marker and label, so it stays visible and clickable at any distance.

## 2. Tech stack

| Concern | Choice | Notes |
|---|---|---|
| Language / build | TypeScript + Vite | |
| Rendering | Three.js (`WebGLRenderer` now, `WebGPURenderer` from Phase 2/3) | WebGPU is needed for compute-shader propagation |
| Planet ephemeris (P1) | `astronomy-engine` | ~1′ accuracy, ~2 µs per body |
| Planet ephemeris (P4) | JPL DE440 (1550–2650) / DE441 (−13200…+17191), own Chebyshev evaluator | Pre-processed into per-century chunks |
| Moons / spacecraft (P4) | JPL SPICE kernels → Chebyshev/Hermite chunks | Offline Python pipeline (`spiceypy`) |
| Asteroids (P2) | MPC `MPCORB.DAT` / JPL SBDB | Kepler solved on the GPU in the vertex shader |
| Satellites (P3) | CelesTrak GP data (OMM JSON) → SGP4 (`satellite.js`) in Web Workers | Cache the data server-side; never fetch per client |
| Tests | Vitest | |
| Offline pipeline | Python: `spiceypy`, `skyfield`, `numpy` | `tools/` directory |

## 3. Phases

### Phase 1 — Planets and time control ✅
- [x] Vite + TS + Three.js scaffold
- [x] `TimeController`: sim time (ms since epoch, float64), signed rate, pause, rate presets, jump to date / now, jog slider
- [x] `EphemerisProvider` interface + `astronomy-engine` implementation (Sun, 8 planets, Moon, Pluto)
- [x] Floating origin centred on the focused body, with smooth focus transitions
- [x] Log depth buffer, true-radius spheres, IAU pole orientation (Saturn's rings tilt correctly)
- [x] Labels and markers (CSS2D); click a label to focus that body
- [x] Orbit lines = **osculating Kepler ellipses** computed from the current state vector. They are cheap, so they're rebuilt every frame and stay correct at any time rate
- [x] Starfield, HUD (date, rate, focused-body info)
- [x] Unit tests: Kepler/ellipse math, time controller, ephemeris sanity checks
- Supported range: years −4000…+6000. Precision degrades outside about 1700–2200, which the HUD flags.

**Acceptance:** 60 FPS, scrubbing −1000 yr/s…+1000 yr/s with no jitter when zoomed in on any planet.

### Phase 2 — Asteroids and comets ✅
- [x] `tools/build_asteroids.py` (`npm run data:asteroids`). Source: **JPL SBDB Query API** (the MPC server
      didn't respond from here; SBDB has the same objects with full-precision elements and orbit classes).
      Output: 1,598,479 asteroids, 41.6 MB binary in 9 chunks sorted by H (brightest first) + per-chunk name tables
- [x] Binary format `SSB1`: f32 (a, e, i, Ω, ω, M) + u8 (H code, class) = 26 B/object; every M moved to one common epoch
- [x] GPU propagation: Kepler's equation (Newton) solved in the vertex shader for all 1.6M points; floating origin as a hi/lo float pair
- [x] Colour by orbit-class group (NEO, Mars-crossers, main belt, Trojans, Centaurs, TNOs), group toggles, size (H) limit
- [x] Brightness model: apparent magnitude m = H + 5·log10(Δ) + 2.5·log10(r) against an adjustable limit.
      The inverse-square Δ term keeps surface brightness constant when zooming out (no glowing blob).
      A "depth of field" fade dims objects far beyond the current view scale (e.g. the belt seen from Earth orbit)
- [x] GPU picking (ID render pass into a 9×9 target) → selection with orbit ellipse, info panel, Focus
- [x] Name search (`/`): numbers, names, provisional designations; name tables are loaded lazily
- [x] Validated against JPL Horizons (`src/smallbodies/propagation.test.ts`)
- [x] Comets: `tools/build_comets.py` (`npm run data:comets`), 4,094 from SBDB as perihelion elements (q, e, i, Ω, ω, tp)
- [x] Universal conic propagator (`conicState`): elliptic, parabolic (Barker; 1,763 comets have e = 1) and hyperbolic (523).
      CPU every frame (~1 ms), anti-sunward tails within 5 AU, total-magnitude brightness (M1, K1), picking + search
- [x] Validated: 2I/Borisov (hyperbolic) within 1e-4 AU of Horizons five weeks after perihelion (`src/math/conic.test.ts`)
- [ ] Smaller download: quantise elements (u16 angles) + brotli; currently 41.6 MB, fine locally but heavy for the web
- **Measured:** about 86–120 FPS with all 1.6M objects on the dev machine (Apple Silicon, Chrome)

**Two-body accuracy (measured against Horizons, catalog epoch JD 2461200.5 = 2026-06-04):**

| Object | +6 months | +10 years |
|---|---|---|
| Ceres | 20,400 km | ~6 million km (0.04 AU) |
| Apophis | 24,100 km | ~1 AU (the 2029 Earth flyby changes its orbit) |

That's fine for showing the population at any date, but not for individual close approaches.
Improvement path: refresh the catalog regularly (new epoch), and for a curated set of objects
(close approachers, mission targets) use offline N-body-integrated Chebyshev fits (Phase 4 machinery).

### Phase 3 — Artificial satellites ✅ (core)
- [x] `tools/build_satellites.py` (`npm run data:satellites`): CelesTrak GP (OMM JSON) for `active` plus the big public
      debris groups, joined with SATCAT (launch/decay date, owner, type). 19,597 objects, 9.8 MB JSON.
      Respects CelesTrak's 2-hour rule (cached in `data/raw/celestrak`). Browsers never call CelesTrak.
- [x] SGP4 (`satellite.js` 7) in a pool of up to 4 module Web Workers; the main thread shows the latest batch and
      extrapolates linearly in the vertex shader between batches (≤ 120 s of simulated time)
- [x] TEME → J2000 ecliptic via astronomy-engine (`Rotation_EQD_EQJ` × `Rotation_EQJ_ECL`); validated: obliquity 23.44°, precession 0.377°
- [x] Layer positioned at (Earth − origin): Earth-relative float32 positions stay precise when zoomed in
- [x] Categories (stations, Starlink, OneWeb, Kuiper, GNSS, GEO, debris, rocket bodies, other) with toggles, search by name or NORAD ID
- [x] Picking, selection with SGP4-sampled orbit (one revolution ahead), info panel (altitude, speed, perigee/apogee, epoch age), Focus
      places the camera above and behind the satellite so Earth is in view; "Earth orbit" view preset
- [x] Launch/decay dates hide objects that weren't in orbit; panel warns when > 30 days from the element epoch
- **Measured:** SGP4 for all 19.6k objects ≈ 8–19 ms on one core in Node, split over the worker pool; app stays at ~120 FPS
- [x] Earth texture (NASA Blue Marble, public domain, `public/textures/`) with sunlit day/night terminator. Earth's
      orientation uses the true pole of date + GAST (validated: subsolar longitude within 0.02°; the low-precision
      IAU Earth model was 0.77° ≈ 85 km off)
- [x] Full-catalog support: `tools/build_satellites.py` uses Space-Track's full on-orbit GP catalog when
      `SPACETRACK_USERNAME` / `SPACETRACK_PASSWORD` are set (env or `.env`, see `.env.example`), else CelesTrak.
      **Not yet run with credentials.** Note: Space-Track's terms restrict redistribution — check before publishing
- [x] Refresh script `tools/refresh_data.py` (`npm run data:refresh`): satellites every run, comets daily, asteroids
      weekly. **Not scheduled**; cron / GitHub Actions examples are in its docstring
- [ ] Scheduled refresh + deploy of the static data
- [ ] Historical element sets for a curated set (ISS, Hubble, …), within Space-Track licence limits
- [ ] Orbit trails for many objects at high time rates; WebGPU compute SGP4 if the catalog grows past ~50k

### Phase 4 — High-precision ephemerides ✅
- [x] `tools/build_ephemeris.py` (`npm run data:ephemeris`): pure-Python DAF/SPK reader for JPL **DE440** (1550–2650,
      kernel auto-downloaded, 120 MB, gitignored). Chebyshev polynomials are **re-fitted to 0.5 km** with the cheapest
      (degree, interval) per body; Sun fitted separately so the planets aren't burdened by its wobble.
      Result: 22.8 MB in 12 century chunks (vs ~110 MB raw), max fit error 0.34 km, builds in ~20 s
- [x] `ChebyshevEphemeris` (chunk loader, prefetches neighbouring centuries) + `PlanetaryEphemeris`: DE440 where loaded,
      astronomy-engine (VSOP87) outside 1550–2650 or while a chunk downloads; the clock panel shows which one is active
- [x] Timescales: UTC → TT (astronomy-engine ΔT) → TDB (periodic term) in `src/ephemeris/timescales.ts`
- [x] Validated vs JPL Horizons (`src/ephemeris/de440.test.ts`): Mars, Moon (geocentric), Neptune in 1600 all < 1 km
- [x] 20 major moons. Galilean: astronomy-engine L1.2 (< 300 km). Others (`tools/build_moons.py`): reference planes,
      periods and precession from JPL's mean-element table; epoch orbit from Horizons' J2000 state; mean-longitude and
      node rates calibrated against Horizons over 25 years (the table's periods are rounded and its angle conventions
      differ per planet). In 2026: Titan, Iapetus, Triton, Charon within 2% of their orbit radius; Phobos within 10%
      (its orbit is decaying). Pluto is shifted from the Pluto–Charon barycentre to its centre
- [x] Tidally locked moon orientation; moons decluttered (label + orbit hidden) when they overlap their planet on screen
- [x] Spacecraft (`tools/build_spacecraft.py`): Voyager 1/2, Pioneer 10/11, New Horizons, Cassini, Juno, Parker Solar
      Probe, JWST, Rosetta from Horizons (daily; 2–6 h for close-pass missions), coverage probed automatically,
      11.2 MB. **Not shown in the app (removed on request)**; `src/spacecraft/SpacecraftLayer.ts` and the data script remain for later
- [ ] Use DE441 (−13,200…+17,191) for deep time (3 GB kernel → same re-fit pipeline)
- [ ] Finer spacecraft sampling around flybys (adaptive steps)

- [x] Textures for the Moon and all major planets: Solar System Scope 2k set (CC BY 4.0, credited in the help box),
      2048×1024, 77–540 kB each (3.4 MB including Earth)

### UX (done along the way)
- [x] One fuzzy "Go to" box (`/`) over planets, moons, spacecraft, comets, asteroids and satellites (max 5 results, typo-tolerant)
- [x] Camera rig: the camera itself is the floating origin; fly-to turns toward the target first, then travels on a
      log-distance curve with the target kept centred; orbiting always keeps the focused body centred (pan disabled)
- [x] Orbit lines anchored at the body (dense sampling next to it), so they pass exactly through it and don't jitter
- [x] Clock precision adapts to speed (minutes → hours → date → month → year), no seconds

### Phase 5 — N-body sandbox (optional / fun)
- [ ] REBOUND (WHFast / IAS15) compiled to WASM, ~10 massive bodies
- [ ] Test particles (asteroids) integrated in a WebGPU compute shader, O(N·M)
- [ ] "What if" scenarios: change masses, add a rogue star, remove Jupiter

### Later / ideas
- Atmospheres, ring shading/shadows, eclipses, textures for major moons
- Real star catalog (HYG / Gaia bright stars) instead of random stars
- Deep links (`?t=1969-07-20T20:17Z&focus=moon`), bookmarks, guided tours
- Move rendering to WebGPU

## 4. Performance budget (16.6 ms frame)

| Item | Budget |
|---|---|
| Planets + moons ephemeris (CPU) | < 0.5 ms |
| Asteroids (GPU) | < 3 ms |
| Satellites SGP4 (workers) | < 8 ms off main thread |
| Render + UI | < 6 ms |

## 5. Risks and open questions
- **float32 precision**: handled with the floating origin. Points propagated on the GPU need a hi/lo split (Phase 2).
- **Asteroid accuracy far from epoch**: two-body drift of degrees per century. That's acceptable visually; offline-integrated Chebyshev fits are an option for a curated subset.
- **Satellite history licensing**: check Space-Track's redistribution terms before shipping archives.
- **Download size**: aim for < 5 MB for first render. Everything else streams in progressively.
- **Data refresh**: CelesTrak rate limits require a cache or proxy (Phase 3 needs a tiny backend or a scheduled static build).
