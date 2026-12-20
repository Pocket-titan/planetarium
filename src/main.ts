import { Guides } from './learn/Guides';
import { helioEcliptic, type EventHit, type EventType } from './learn/events';
import { EclipseShadow } from './scene/eclipseShadow';
import { LearnPanel } from './ui/LearnPanel';
import { RINGS } from './scene/rings';
import {
  AmbientLight,
  type Material,
  Matrix4,
  PerspectiveCamera,
  PointLight,
  Quaternion,
  Scene,
  SRGBColorSpace,
  Timer,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { ChebyshevEphemeris } from './ephemeris/ChebyshevEphemeris';
import { MoonModels } from './ephemeris/moons';
import { PlanetaryEphemeris } from './ephemeris/PlanetaryEphemeris';
import { BODIES, BODY_BY_ID, CHARON_MASS_FRACTION, isMoon, type BodyId, type PlanetId } from './ephemeris/bodies';
import type { Orientation, State } from './ephemeris/types';
import { AU_KM, DAY_S, JULIAN_YEAR_S } from './math/constants';
import { conicPath, conicState, GAUSS_K, keplerToConic, radToDeg, stateToElements, type ConicElements } from './math/kepler';
import { SAT_CATEGORIES, SAT_CATEGORY_INDEX } from './satellites/categories';
import { SatelliteLayer, temeToEcliptic } from './satellites/SatelliteLayer';
import { BodyView } from './scene/BodyView';
import { CameraRig } from './scene/CameraRig';
import { Sky } from './scene/Sky';
import { AsteroidLayer, type AsteroidInfo } from './smallbodies/AsteroidLayer';
import { CLASS_CODES, CLASS_NAMES, groupOfClass } from './smallbodies/classes';
import { COMET_CLASS_NAMES, COMET_COLOR, CometLayer } from './smallbodies/CometLayer';
import { bodyLink, cometDesignation, minorMoonLink, satelliteLink, sbdbLink, type InfoLink } from './ui/links';
import { MissionCatalog, missionLinks, roleAt, STATUS_LABEL, Trajectory, CENTER_BODY, type CraftState } from './missions/MissionCatalog';
import { MISSION_COLOR, MissionView } from './missions/MissionView';
import { fetchJson } from './util/fetchData';
import { blocksSight } from './scene/occlusion';
import { FrameBench } from './dev/bench';
import { PostPipeline } from './scene/PostPipeline';
import { bodyClass, bodySymbol, minorMoonClass } from './ephemeris/classification';
import { MINOR_MOON_COLOR, MinorMoonLayer } from './smallbodies/MinorMoonLayer';
import { SelectionView, type PathFiller } from './smallbodies/SelectionView';
import { jdTdb, tdbSecondsPastJ2000 } from './ephemeris/timescales';
import { DEFAULT_PRESET_INDEX, formatSimTime, parseSimTime, TimeController, utcMs } from './time/TimeController';
import { AsteroidPanel, LIMIT_MAG } from './ui/AsteroidPanel';
import { formatDistance, formatPeriod, Hud, type MissionItem, type MissionPanelData, type PanelData } from './ui/Hud';
import { normalizeName, matchScore } from './ui/fuzzy';
import { GoToBox, type GoToResult } from './ui/GoToBox';
import { LayersPanel } from './ui/LayersPanel';
import { SatellitePanel } from './ui/SatellitePanel';
import { AboutDialog } from './ui/About';
import { asteroidLinkId, asteroidMatches, decodeLink, encodeLink, type FocusRef } from './ui/link';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/600.css';
import './style.css';

/**
 * Anything the camera can focus on or the user can select: a major body, or a small object by
 * kind and catalog index (asteroid, comet, artificial satellite, one of the smaller moons, mission).
 */
type SmallKey = `ast:${number}` | `com:${number}` | `sat:${number}` | `mn:${number}` | `msn:${number}`;
type TargetKey = BodyId | SmallKey;
const isSmall = (k: TargetKey): k is SmallKey => k.includes(':');
const parseSmall = (k: SmallKey) => {
  const [kind, index] = k.split(':');
  return { kind: kind as 'ast' | 'com' | 'sat' | 'mn' | 'msn', index: Number(index) };
};

const EARTH_RADIUS_KM = 6378.137;
const J2000_JD = 2451545.0;

// --- Ephemeris & time --------------------------------------------------------------------
const base = import.meta.env.BASE_URL;
const deEphemeris = new ChebyshevEphemeris(`${base}data/ephemeris`);
const moonModels = new MoonModels(`${base}data/moons/moons.json`);
const ephemeris = new PlanetaryEphemeris(deEphemeris, moonModels);
deEphemeris.init().then(() => ephemeris.refreshRange());
moonModels.load();
// Shareable link state (see ui/link.ts): ?t=…&focus=…&rate=…&paused=1&d=…
const link = decodeLink(location.search, parseSimTime);
// Time is limited to the span of DE440 (1549-12-31 … 2650-01-25): outside it planet positions would
// only be approximate, and the small-body orbits (osculating elements at one epoch) drift anyway.
/** Rate preset at start-up and after Reset: +1 day/s. */
const DEFAULT_PRESET = DEFAULT_PRESET_INDEX; // +1 day/s
const time = new TimeController({ minMs: utcMs(1550, 1, 1), maxMs: utcMs(2650, 1, 1) }, link.timeMs ?? Date.now());
if (link.presetIndex !== undefined) time.presetIndex = link.presetIndex;
if (link.direction) time.direction = link.direction;
if (link.paused) time.paused = true;

// --- Renderer, camera, controls ----------------------------------------------------------
const app = document.getElementById('app')!;
// No canvas MSAA: the scene is drawn into the HDR target (multisampled there); the canvas only
// receives the final full-screen pass.
const renderer = new WebGLRenderer({ antialias: !PostPipeline.supported() || new URLSearchParams(location.search).has('nopost'), logarithmicDepthBuffer: true });
const pixelRatio = Math.min(window.devicePixelRatio, 2);
renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = SRGBColorSpace;
app.append(renderer.domElement);

const noPost = new URLSearchParams(location.search).has('nopost'); // dev: compare without the HDR pass
const post = new PostPipeline(renderer, noPost);
/** Strength of the asteroid glow layer (zoomed out). */
const GLOW_GAIN = 0.08;
const benchParam = new URLSearchParams(location.search).get('bench');
const bench = benchParam !== null ? new FrameBench(renderer, Number(benchParam) || 20) : null;

const labelRenderer = new CSS2DRenderer();
labelRenderer.setSize(window.innerWidth, window.innerHeight);
labelRenderer.domElement.className = 'label-layer';
app.append(labelRenderer.domElement);

// Units are km. Log depth lets one frustum span 10 m … 10¹² km.
const camera = new PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.005, 1e12);
camera.up.set(0, 0, 1); // ecliptic north is up; must be set before OrbitControls is created
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.zoomSpeed = 2.5;
controls.maxDistance = 2e10;
controls.minDistance = 0.001;

const scene = new Scene();
const sky = new Sky(base, pixelRatio);
scene.add(sky.milkyWay);
sky.loadStars().then((stars) => scene.add(stars), (err) => console.warn('[sky]', err));
const sunLight = new PointLight(0xffffff, 3.3, 0, 0); // no falloff: keep outer planets visible
scene.add(sunLight);
// Fill light: night sides stay clearly darker but never pitch black, so their surface still reads.
scene.add(new AmbientLight(0xffffff, 0.15));

// --- Major bodies ------------------------------------------------------------------------
interface BodyRuntime {
  view: BodyView;
  state: State;
  orientation: Orientation;
  screen: Vector2;
}
const runtime = new Map<BodyId, BodyRuntime>();
for (const def of BODIES) {
  const view = new BodyView(def, (d) => focusOn(d.id, undefined, false, true)); // clicking a label flies there, even if already focused
  scene.add(view.root);
  runtime.set(def.id, {
    view,
    state: { pos: new Vector3(), vel: new Vector3() },
    orientation: { north: new Vector3(0, 0, 1), meridian: new Vector3(1, 0, 0), spinDeg: 0 },
    screen: new Vector2(),
  });
}
const rt = (id: BodyId) => runtime.get(id)!;
// Label priority for decluttering: big/important bodies keep their labels when crowded.
const labelPriority = [...BODIES].sort((a, b) => {
  const rank = (id: BodyId) => (id === 'sun' ? 0 : BODY_BY_ID[id].parent === 'sun' ? 1 : 2);
  return rank(a.id) - rank(b.id) || b.radiusKm - a.radiusKm;
});

// --- Small-object layers -----------------------------------------------------------------
const asteroids = new AsteroidLayer(`${base}data/asteroids`, pixelRatio);
const comets = new CometLayer(`${base}data/comets/comets.json.gz`, pixelRatio);
const satellites = new SatelliteLayer(`${base}data/satellites/catalog.json.gz`, pixelRatio);
const minorMoons = new MinorMoonLayer(`${base}data/moons/minor.json.gz`, pixelRatio, (k) => void goToTarget(`mn:${k}`));
scene.add(asteroids.group, comets.group, satellites.group, minorMoons.group);

// --- Missions: listed in body panels; a mission's trajectory is only drawn while it is open. ---
const missions = new MissionCatalog(`${base}data/missions`);
const missionsLoaded = missions.load();
const missionView = new MissionView(() => {
  if (missionIndex !== null) focusOn(`msn:${missionIndex}`);
});
scene.add(missionView.root);
let missionIndex: number | null = null;
/** What the camera was pointed at for the open mission: its craft, or (no trajectory) a body. */
let missionAnchor: TargetKey | null = null;
let missionPanelClosed = false;
/** The panel the user closed with ✕; it comes back when a target is chosen again. */
let closedPanelFor: TargetKey | null = null;
let missionTraj: Trajectory | null = null;
/** The body whose panel stays in view while a mission is open (where it was picked from). */
let missionContext: TargetKey | null = null;
const craft: CraftState = { center: 'sun', centerId: 10, rel: new Vector3(), vel: new Vector3(), inFlight: false };
const selectionView = new SelectionView();
scene.add(selectionView.root);

let selected: SmallKey | null = null;
let selectedInfo: AsteroidInfo | null = null;
/** Per-frame time scalars shared by the state functions. */
let frameJdTdb = 0;
let frameTeme: number[][] = [];

interface SmallState {
  pos: Vector3; // world km
  vel: Vector3; // km/s
  rel: Vector3; // relative to parent (Sun or Earth), km
  ok: boolean; // false: satellite not in orbit at this time
}
const smallCache = new Map<SmallKey, SmallState>();

function conicOf(key: SmallKey): ConicElements | null {
  const { kind, index } = parseSmall(key);
  if (kind === 'com') return comets.comets[index]?.conic ?? null;
  if (kind === 'ast') {
    const el = asteroids.elements(index);
    return el ? keplerToConic(el, asteroids.epochJd) : null;
  }
  return null;
}

/** World state of a small object at the current frame time (cached per frame). */
function smallState(key: SmallKey): SmallState {
  let s = smallCache.get(key);
  if (s) return s;
  s = { pos: new Vector3(), vel: new Vector3(), rel: new Vector3(), ok: true };
  const { kind, index } = parseSmall(key);
  if (kind === 'msn') {
    // Before launch (or without a trajectory) the craft is shown nowhere; the camera waits at Earth.
    if (missionTraj && index === missionIndex && frameJdTdb - J2000_JD >= missionTraj.t0) {
      missionTraj.stateAt(frameJdTdb - J2000_JD, craft);
      s.rel.copy(craft.rel);
      s.pos.copy(rt(craft.center).state.pos).add(craft.rel);
      s.vel.copy(craft.vel).add(rt(craft.center).state.vel);
      s.ok = craft.inFlight;
    } else {
      s.pos.copy(rt('earth').state.pos);
      s.ok = false;
    }
  } else if (kind === 'sat') {
    const earth = rt('earth').state;
    s.ok = satellites.stateOf(index, time.timeMs, s.rel, s.vel, frameTeme);
    s.pos.copy(earth.pos).add(s.rel);
    s.vel.add(earth.vel);
  } else if (kind === 'mn') {
    const planet = rt(minorMoons.moons[index].planet).state;
    minorMoons.relState(index, frameJdTdb - 2451545.0, s.rel, s.vel);
    s.pos.copy(minorMoonCenter(minorMoons.moons[index].planet, new Vector3())).add(s.rel);
    s.vel.add(planet.vel);
  } else {
    const conic = conicOf(key);
    if (conic) {
      conicState(conic, frameJdTdb, s.rel, s.vel);
      s.rel.multiplyScalar(AU_KM);
      s.vel.multiplyScalar(AU_KM / DAY_S);
      s.pos.copy(s.rel); // heliocentric = world frame
    } else s.ok = false;
  }
  smallCache.set(key, s);
  return s;
}

/**
 * World position of the point a smaller moon orbits: the planet's centre, except for Pluto, whose
 * small moons circle the Pluto–Charon barycentre (tools/build_minor_moons.py fits them that way).
 */
function minorMoonCenter(planet: BodyId, out: Vector3): Vector3 {
  out.copy(rt(planet).state.pos);
  if (planet === 'pluto') out.lerp(rt('charon').state.pos, CHARON_MASS_FRACTION);
  return out;
}

function select(key: SmallKey): void {
  if (missionIndex !== null) closeMission(false); // picking another object ends the mission view
  const { kind, index } = parseSmall(key);
  selected = key;
  selectedInfo = null;
  if (kind === 'ast') {
    selectionView.show(groupOfClass(asteroids.classIndex(index)).color, '…');
    asteroids.info(index).then((info) => {
      if (selected !== key || !info) return;
      selectedInfo = info;
      selectionView.setName(info.name);
    });
  } else if (kind === 'com') {
    selectionView.show(COMET_COLOR, comets.comets[index].name);
  } else if (kind === 'mn') {
    selectionView.show(MINOR_MOON_COLOR, minorMoons.moons[index].name);
  } else {
    const rec = satellites.record(index)!;
    selectionView.show(SAT_CATEGORIES[SAT_CATEGORY_INDEX[rec.cat] ?? 8].color, rec.OBJECT_NAME);
  }
}

function clearSelection(): void {
  selected = null;
  selectedInfo = null;
  selectionView.hide();
}

function selectionPath(key: SmallKey, s: SmallState): PathFiller {
  const { kind, index } = parseSmall(key);
  if (kind === 'sat') {
    // One revolution ahead, sampled with SGP4, relative to the current position.
    return (out) => {
      const n = Math.min(361, out.length / 3);
      const periodMs = satellites.periodMinutes(index) * 60_000;
      const p = new Vector3(), v = new Vector3();
      let written = 0;
      for (let k = 0; k < n; k++) {
        if (!satellites.stateOf(index, time.timeMs + (k / (n - 1)) * periodMs, p, v, frameTeme)) break;
        out[3 * k] = p.x - s.rel.x;
        out[3 * k + 1] = p.y - s.rel.y;
        out[3 * k + 2] = p.z - s.rel.z;
        written++;
      }
      return written;
    };
  }
  if (kind === 'mn') {
    // One revolution around the planet, relative to the moon's current position.
    return (out) => {
      const n = Math.min(361, out.length / 3);
      const period = minorMoons.periodDays(index);
      const t0 = frameJdTdb - 2451545.0;
      const p = new Vector3();
      for (let k = 0; k < n; k++) {
        minorMoons.relState(index, t0 + (k / (n - 1)) * period, p);
        out[3 * k] = p.x - s.rel.x;
        out[3 * k + 1] = p.y - s.rel.y;
        out[3 * k + 2] = p.z - s.rel.z;
      }
      return n;
    };
  }
  const conic = conicOf(key)!;
  return (out) => conicPath(conic, frameJdTdb, AU_KM, s.pos, out);
}

// --- Focus -------------------------------------------------------------------------------
const linkBody = link.focus?.kind === 'body' && BODY_BY_ID[link.focus.id as BodyId] ? (link.focus.id as BodyId) : null;
const startKey: TargetKey = linkBody ?? 'sun';
// Phones start on the Sun with its panel closed (the view is small); a shared link to a body shows it.
const isPhoneLayout = () => matchMedia('(max-width: 900px)').matches;
if (!linkBody && isPhoneLayout()) closedPanelFor = startKey;
/**
 * The opening view (also where Reset goes): centred on the Sun from 3.2 AU, above the ecliptic,
 * looking down at the inner planets' orbits. Focusing the Sun itself flies in close instead.
 */
const HOME_DISTANCE = 3.2 * AU_KM;
const HOME_DIR = new Vector3(1, -1.6, 0.9).normalize();
const startDistance = linkBody ? (link.distanceKm ? Math.max(link.distanceKm, BODY_BY_ID[linkBody].radiusKm * 1.05) : defaultViewDistance(linkBody)) : HOME_DISTANCE;
const rig = new CameraRig<TargetKey>(camera, controls, startKey, HOME_DIR.clone().setLength(startDistance));
controls.minDistance = targetRadius(startKey) * 1.05;

function targetPosition(key: TargetKey): Vector3 {
  return isSmall(key) ? smallState(key).pos : rt(key).state.pos;
}

function targetRadius(key: TargetKey): number {
  // Irregular shapes reach well past their mean radius (Phobos: 13.8 km vs 11.1 km).
  if (!isSmall(key)) return BODY_BY_ID[key].radiusKm * (BODY_BY_ID[key].shape ? 1.35 : 1);
  const { kind, index } = parseSmall(key);
  if (kind === 'sat' || kind === 'msn') return 0.02;
  if (kind === 'com') return 2;
  if (kind === 'mn') return minorMoons.moons[index].radiusKm ?? 2;
  const d = selected === key ? selectedInfo?.diameterKm : null;
  return d ? d / 2 : 0.5;
}

function defaultViewDistance(key: TargetKey): number {
  if (isSmall(key)) {
    const { kind, index } = parseSmall(key);
    if (kind === 'msn') {
      // Near a planet or moon: frame the craft and the body; in cruise: a view of its path.
      const s = smallState(key);
      if (!s.ok) return 5e7;
      return craft.centerId === 10 ? 3e7 : Math.min(5e7, Math.max(2000, craft.rel.length() * 2.5));
    }
    // A smaller moon: close enough to see it move against its planet.
    if (kind === 'mn') return Math.min(2e6, Math.max(2e4, minorMoons.moons[index].orbit.a * 0.4));
    return kind === 'sat' ? 2500 : 2e6;
  }
  const def = BODY_BY_ID[key];
  return def.rings ? RINGS[def.rings].outerKm * 3.2 : def.radiusKm * 6;
}

/**
 * Point the camera at `key`. Focusing anything other than the open mission's craft (or, for a
 * mission without a trajectory, the body it was shown at) closes that mission.
 */
function focusOn(key: TargetKey, distance?: number, keepMission = false, force = false, dir: Vector3 | null = null): void {
  if (skyView) exitSkyView(false);
  if (!keepMission && missionIndex !== null && key !== missionAnchor) closeMission(false);
  if (!isSmall(key)) clearSelection(); // clicking a planet replaces a small-object selection
  closedPanelFor = null; // choosing a target again brings its panel back
  hud.setFocus(key);
  if (key === rig.focus && !rig.transitioning && !force) {
    rig.recenter(); // already there: no new flight, just undo any WASD panning
    return;
  }
  distance ??= defaultViewDistance(key);
  let endDir: Vector3 | null = dir;
  if (isSmall(key) && parseSmall(key).kind === 'sat') {
    // Arrive above and behind a satellite, so Earth is in view below it.
    const s = smallState(key);
    if (s.ok) {
      const up = s.rel.clone().normalize();
      const back = new Vector3().subVectors(s.vel, rt('earth').state.vel).normalize().multiplyScalar(-1.2);
      endDir = up.add(back).normalize();
    }
  }
  controls.minDistance = targetRadius(key) * 1.05;
  rig.flyTo(key, distance, targetPosition, endDir);
  for (const [bid, b] of runtime) b.view.setFocused(bid === key);
  hud.setFocus(key);
}

const hud = new Hud(
  app,
  time,
  BODIES.filter((b) => !isMoon(b) || b.id === 'moon'),
  (t) => {
    const source = ephemeris.source(t);
    if (source === 'DE440') return ['DE440', ''];
    const inside = t >= ephemeris.range.preciseMinMs && t <= ephemeris.range.preciseMaxMs && deEphemeris.manifest;
    return ['VSOP87', inside ? 'Loading DE440…' : ''];
  },
  {
    onFocus: (id) => focusOn(id, undefined, false, true), // the Focus list always flies there, even if already focused
    onFocusShown: () => {
      if (selected) focusOn(selected);
    },
    onReset: () => {
      time.seek(Date.now());
      time.presetIndex = DEFAULT_PRESET;
      time.direction = 1;
      time.paused = false;
      if (missionIndex !== null) closeMission(false);
      clearSelection();
      exitSkyView(false);
      focusOn('sun', HOME_DISTANCE, false, true, HOME_DIR); // the opening view
      learn.clearActive(true);
      closedPanelFor = 'sun'; // Reset shows the overview, not the Sun's panel
    },
    onClosePanel: () => {
      if (selected) clearSelection();
      else closedPanelFor = shownKey();
    },
    onMission: (i) => openMission(i, true),
    onMissionAction,
  },
);
hud.setFocus(rig.focus);
if (!isSmall(rig.focus)) rt(rig.focus).view.setFocused(true);

// --- Learn: events, guides, eclipse shadows ------------------------------------------------
const guides = new Guides();
scene.add(guides.group);
const earthEclipse = new EclipseShadow(BODY_BY_ID.moon.radiusKm, false); // the Moon's shadow on Earth
const moonEclipse = new EclipseShadow(BODY_BY_ID.earth.radiusKm, true); // Earth's shadow on the Moon
earthEclipse.patch(rt('earth').view.surface.material as Material);
moonEclipse.patch(rt('moon').view.surface.material as Material);
const earthDetails = rt('earth').view.details;
if (earthDetails) earthDetails.onCloudMaterial = (m) => earthEclipse.patch(m);
let eventPlanet: BodyId | null = null;

function goToEvent(type: EventType, hit: EventHit): void {
  time.seek(hit.ms);
  time.paused = true;
  const v = type.view;
  guides.overlay = v.kind;
  eventPlanet = v.kind === 'alignment' ? v.planet : null;
  const Z = new Vector3(0, 0, 1);
  const e = helioEcliptic('earth', hit.ms);
  const earthDir = new Vector3(e.x, e.y, e.z).normalize(); // Sun → Earth
  const R = (id: BodyId) => BODY_BY_ID[id].radiusKm;
  if (v.kind === 'season') {
    // From the side, perpendicular to the sunlight: the tilt and the day–night line both show.
    const side = new Vector3().crossVectors(Z, earthDir).normalize();
    focusOn('earth', R('earth') * 5.5, false, true, side.addScaledVector(earthDir, -0.45).addScaledVector(Z, 0.2).normalize());
  } else if (v.kind === 'apsis') {
    focusOn('sun', 2.4 * AU_KM, false, true, new Vector3(-earthDir.x * 0.45, -earthDir.y * 0.45, 1).normalize());
  } else if (v.kind === 'solar-eclipse') {
    // Looking down the Moon's shadow, 25° off its axis: the dark spot near the middle of the disc
    // and the shadow cones converging on it.
    const m = helioEcliptic('moon', hit.ms);
    const toMoon = new Vector3(m.x - e.x, m.y - e.y, m.z - e.z).normalize();
    const side = new Vector3().crossVectors(Z, toMoon).normalize();
    focusOn('earth', R('earth') * 4.5, false, true, toMoon.multiplyScalar(Math.cos(0.44)).addScaledVector(side, Math.sin(0.44)).addScaledVector(Z, 0.1).normalize());
  } else if (v.kind === 'lunar-eclipse') {
    const m = helioEcliptic('moon', hit.ms);
    // 60° off the shadow's axis, well outside the cones: the Moon's Earth-facing side in the shadow,
    // and the umbra and penumbra around it.
    const toEarth = new Vector3(e.x - m.x, e.y - m.y, e.z - m.z).normalize();
    const side = new Vector3().crossVectors(Z, toEarth).normalize();
    focusOn('moon', R('moon') * 30, false, true, toEarth.multiplyScalar(0.5).addScaledVector(side, 0.866).addScaledVector(Z, 0.15).normalize());
  } else {
    // Top-down, the Sun–Earth–planet line across the view.
    const p = helioEcliptic(v.planet, hit.ms);
    const reach = Math.max(Math.hypot(p.x, p.y, p.z), 1);
    const across = new Vector3().crossVectors(Z, earthDir).normalize();
    focusOn('sun', reach * AU_KM * 2.2, false, true, Z.clone().addScaledVector(across, 0.35).normalize());
  }
}

const learn = new LearnPanel(document.querySelector<HTMLElement>('.hud-left')!, {
  onEvent: goToEvent,
  onCloseEvent: () => {
    guides.overlay = 'none';
    eventPlanet = null;
  },
  onSkyView: (on) => (on ? enterSkyView() : exitSkyView()),
  onGuide: (id, on) => {
    if (id === 'ecliptic') guides.showEcliptic = on;
    else if (id === 'equatorial') guides.showEquatorial = on;
    else if (id === 'galactic') guides.showGalactic = on;
    else guides.showEarthAxis = on;
  },
});

let learnTick = 0;
function updateLearn(o: Vector3): void {
  const sun = rt('sun').state.pos, earth = rt('earth').state, moon = rt('moon').state;
  earthEclipse.update(tmpA.subVectors(sun, o), tmpB.subVectors(moon.pos, o));
  earthEclipse.marked = guides.overlay === 'solar-eclipse';
  moonEclipse.marked = guides.overlay === 'lunar-eclipse';
  moonEclipse.update(tmpA.subVectors(sun, o), tmpB.subVectors(earth.pos, o));
  guides.update({
    origin: o,
    sun,
    earth: earth.pos,
    earthNorth: rt('earth').orientation.north,
    earthRadiusKm: BODY_BY_ID.earth.radiusKm,
    moon: moon.pos,
    moonRadiusKm: BODY_BY_ID.moon.radiusKm,
    sunRadiusKm: BODY_BY_ID.sun.radiusKm,
    planet: eventPlanet ? rt(eventPlanet).state.pos : null,
  });
  if (performance.now() - learnTick > 250) {
    learnTick = performance.now();
    learn.update(time.timeMs);
  }
}
const tmpA = new Vector3();
const tmpB = new Vector3();

// --- View from Earth: the camera at Earth's centre, looking out at the sky ----------------------
// Drag turns the view (ecliptic north stays up), the wheel zooms (field of view). Earth and its
// satellites are hidden; focusing anything, the panel button or Esc leaves.
let skyView = false;
let satellitesWereVisible = true;
const skyLook = new Quaternion();
const SKY_FOV = { min: 1, max: 100, normal: camera.fov };
const SKY_LIMIT_MAG = 11;

function skyForward(out = new Vector3()): Vector3 {
  return out.set(0, 0, -1).applyQuaternion(skyLook);
}

function enterSkyView(): void {
  if (skyView) return;
  if (missionIndex !== null) closeMission(false);
  clearSelection();
  const earth = rt('earth');
  // Look towards what was in view (the focused target), or the Sun when that was Earth itself.
  const toward = rig.focus !== 'earth' ? targetPosition(rig.focus) : rt('sun').state.pos;
  const dir = new Vector3().subVectors(toward, earth.state.pos).normalize();
  const m = new Matrix4().lookAt(new Vector3(), dir, camera.up);
  skyLook.setFromRotationMatrix(m);
  skyView = true;
  rig.focus = 'earth';
  hud.setFocus('earth');
  closedPanelFor = 'earth';
  controls.enabled = false;
  earth.view.root.visible = false;
  satellitesWereVisible = satellites.group.visible;
  satellites.setVisible(false);
  // From Earth, only the brightest asteroids and comets (binocular range), not the whole catalog.
  asteroids.setLimitMag(SKY_LIMIT_MAG);
  comets.setLimitMag(SKY_LIMIT_MAG);
  learn.setSkyView(true);
}

/** Leave the sky view; unless `fly` is false, back out above Earth looking the same way. */
function exitSkyView(fly = true): void {
  if (!skyView) return;
  skyView = false;
  camera.fov = SKY_FOV.normal;
  camera.updateProjectionMatrix();
  rt('earth').view.root.visible = true;
  satellites.setVisible(satellitesWereVisible);
  asteroids.setLimitMag(LIMIT_MAG);
  comets.setLimitMag(LIMIT_MAG);
  learn.setSkyView(false);
  const fwd = skyForward();
  const earthPos = rt('earth').state.pos;
  rig.world.copy(earthPos).addScaledVector(fwd, -BODY_BY_ID.earth.radiusKm * 1.2);
  rig.offset.subVectors(rig.world, earthPos);
  camera.position.copy(rig.offset);
  camera.quaternion.copy(skyLook);
  controls.enabled = true;
  if (fly) focusOn('earth', defaultViewDistance('earth'), false, true, fwd.negate());
}

{
  const el = renderer.domElement;
  let dragging = false;
  let last = new Vector2();
  el.addEventListener('pointerdown', (ev) => {
    if (!skyView) return;
    dragging = true;
    last.set(ev.clientX, ev.clientY);
  });
  window.addEventListener('pointerup', () => (dragging = false));
  window.addEventListener('pointermove', (ev) => {
    if (!skyView || !dragging) return;
    const k = ((camera.fov * Math.PI) / 180) / el.clientHeight; // the sky follows the pointer
    const dx = (ev.clientX - last.x) * k, dy = (ev.clientY - last.y) * k;
    last = new Vector2(ev.clientX, ev.clientY);
    skyLook.premultiply(new Quaternion().setFromAxisAngle(camera.up, dx));
    const pitched = skyLook.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), dy));
    if (Math.abs(new Vector3(0, 0, -1).applyQuaternion(pitched).dot(camera.up)) < 0.995) skyLook.copy(pitched);
  });
  el.addEventListener(
    'wheel',
    (ev) => {
      if (!skyView) return;
      ev.preventDefault();
      camera.fov = Math.min(SKY_FOV.max, Math.max(SKY_FOV.min, camera.fov * Math.exp(ev.deltaY * 0.0015)));
      camera.updateProjectionMatrix();
    },
    { passive: false },
  );
}

const layers = new LayersPanel(app);
// Phones and small-memory devices start with the brighter ~500k asteroids (8 MB instead of 26 MB,
// and a third of the vertex work); the size-limit slider loads the rest on demand.
const lowPower = matchMedia('(pointer: coarse)').matches || ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4;
const asteroidPanel = new AsteroidPanel(layers.add('small', 'Asteroids & comets'), asteroids, comets, lowPower ? 17 : 30);
const satellitePanel = new SatellitePanel(layers.add('sat', 'Satellites'), satellites);
const asteroidsLoaded = asteroids.load();
const cometsLoaded = comets.load();
const satellitesLoaded = satellites.load();
const minorMoonsLoaded = minorMoons.load();
/** One-to-three-line descriptions from Wikipedia (tools/build_summaries.py), by "body:mars", "moon:802", "mission:parker". */
let summaries: Record<string, string> = {};
fetchJson<{ summaries: Record<string, string> }>(`${base}data/summaries.json.gz`)
  .then((j) => (summaries = j.summaries))
  .catch((err) => console.warn('[summaries]', err));

// --- Go to: one fuzzy search over everything ----------------------------------------------
interface SearchEntry {
  key: TargetKey;
  name: string;
  norm: string;
  kind: string;
  color: string;
}
const BODY_KINDS: Record<string, string> = { sun: 'Star', pluto: 'Dwarf planet' };
let smallEntries: SearchEntry[] | null = null;
const bodyEntries: SearchEntry[] = BODIES.map((d) => ({
  key: d.id,
  name: d.name,
  norm: normalizeName(d.name),
  kind: BODY_KINDS[d.id] ?? (d.parent && d.parent !== 'sun' ? 'Moon' : 'Planet'),
  color: d.color,
}));

/** Comets and satellites (built lazily once their catalogs are in). */
function getSmallEntries(): SearchEntry[] {
  if (smallEntries && smallEntries.length) return smallEntries;
  const out: SearchEntry[] = [];
  comets.comets.forEach((c, i) => out.push({ key: `com:${i}`, name: c.name, norm: normalizeName(c.name), kind: 'Comet', color: COMET_COLOR }));
  satellites.catalog?.objects.forEach((o, i) => {
    const name = `${o.OBJECT_NAME} (${o.NORAD_CAT_ID})`;
    out.push({ key: `sat:${i}`, name, norm: normalizeName(name), kind: 'Satellite', color: SAT_CATEGORIES[SAT_CATEGORY_INDEX[o.cat] ?? 8].color });
  });
  minorMoons.moons.forEach((m, i) =>
    out.push({ key: `mn:${i}`, name: m.name, norm: normalizeName(m.name), kind: `Moon of ${BODY_BY_ID[m.planet].name}`, color: MINOR_MOON_COLOR }),
  );
  missions.missions.forEach((m, i) =>
    out.push({ key: `msn:${i}`, name: m.name, norm: normalizeName(m.name), kind: `Mission · ${m.agency}`, color: MISSION_COLOR }),
  );
  if (comets.count && satellites.catalog && minorMoons.count && missions.missions.length) smallEntries = out;
  return out;
}

function searchEverything(query: string, limit: number): GoToResult[] {
  const q = normalizeName(query);
  if (!q) return [];
  const scored: { r: GoToResult; score: number }[] = [];
  // Major bodies win ties and get typo tolerance; huge catalogs use the fast tiers only.
  for (const e of bodyEntries) {
    const sc = matchScore(q, e.norm, true);
    if (sc) scored.push({ r: e, score: sc + 3 });
  }
  // Numbered names ("433 Eros", "1P/Halley") also score as if the number weren't there.
  const unnumbered = (n: string) => n.replace(/^\d+[pdi]? /, '');
  for (const e of getSmallEntries()) {
    const comet = e.kind === 'Comet' || e.key.startsWith('mn:') || e.key.startsWith('msn:');
    const sc = comet ? Math.max(matchScore(q, e.norm, true), matchScore(q, unnumbered(e.norm), true)) : matchScore(q, e.norm, false);
    if (sc) scored.push({ r: e, score: sc + (comet ? 1 : 0) });
  }
  for (const a of asteroids.search(q, limit, (qq, n) => Math.max(matchScore(qq, n, false), matchScore(qq, unnumbered(n), false)))) {
    scored.push({
      r: { key: `ast:${a.index}`, name: a.name, kind: 'Asteroid', color: groupOfClass(asteroids.classIndex(a.index)).color },
      score: a.score + 0.5,
    });
  }
  scored.sort((a, b) => b.score - a.score || a.r.name.length - b.r.name.length);
  return scored.slice(0, limit).map((s) => ({ key: s.r.key, name: s.r.name, kind: s.r.kind, color: s.r.color }));
}

const goTo = new GoToBox(
  app,
  searchEverything,
  (key) => void goToTarget(key as TargetKey),
  async () => {
    // Asteroid names (~11 MB gzipped) are only fetched when the search is first used.
    await asteroidsLoaded;
    await asteroids.loadAllNames();
  },
);

/** Select (small objects) and fly to a target; loads an asteroid's orbit chunk first if needed. */
async function goToTarget(key: TargetKey, distance?: number): Promise<void> {
  if (isSmall(key)) {
    const { kind, index } = parseSmall(key);
    if (kind === 'msn') return openMission(index, true, distance);
    if (kind === 'ast' && !(await asteroids.ensureLoaded(index))) return;
    select(key);
  }
  focusOn(key, distance ?? defaultViewDistance(key));
}

/** Resolve a link's small-object focus once its catalog is in. */
async function resolveLinkFocus(f: FocusRef): Promise<SmallKey | null> {
  if (f.kind === 'sat') {
    await satellitesLoaded;
    const i = satellites.catalog?.objects.findIndex((o) => Number(o.NORAD_CAT_ID) === f.norad) ?? -1;
    return i >= 0 ? `sat:${i}` : null;
  }
  if (f.kind === 'comet') {
    await cometsLoaded;
    const want = normalizeName(f.name);
    const i = comets.comets.findIndex((c) => c.name === f.name || normalizeName(c.name) === want);
    return i >= 0 ? `com:${i}` : null;
  }
  if (f.kind === 'mission') {
    await missionsLoaded;
    const i = missions.indexOf(f.id);
    return i >= 0 ? `msn:${i}` : null;
  }
  if (f.kind === 'minor') {
    await minorMoonsLoaded;
    const i = minorMoons.moons.findIndex((m) => m.naif === f.naif);
    return i >= 0 ? `mn:${i}` : null;
  }
  if (f.kind === 'ast') {
    await asteroidsLoaded;
    const i = await asteroids.findIndex((name) => asteroidMatches(name, f.id));
    return i !== null ? `ast:${i}` : null;
  }
  return null;
}

if (link.focus && link.focus.kind !== 'body') {
  resolveLinkFocus(link.focus).then((key) => {
    if (key) void goToTarget(key, link.distanceKm);
    else console.warn('[link] not found:', link.focus);
  });
}

/** Link to the current view: time, focused target, rate and camera distance. */
async function currentLink(): Promise<string> {
  const key = rig.focus;
  let focus: FocusRef | undefined;
  if (!isSmall(key)) focus = { kind: 'body', id: key };
  else {
    const { kind, index } = parseSmall(key);
    if (kind === 'sat') focus = { kind: 'sat', norad: Number(satellites.record(index)!.NORAD_CAT_ID) };
    else if (kind === 'com') focus = { kind: 'comet', name: comets.comets[index].name };
    else if (kind === 'mn') focus = { kind: 'minor', naif: minorMoons.moons[index].naif };
    else if (kind === 'msn') focus = { kind: 'mission', id: missions.missions[index].id };
    else {
      const info = await asteroids.info(index);
      if (info) focus = { kind: 'ast', id: asteroidLinkId(info.name) };
    }
  }
  const qs = encodeLink({
    timeMs: time.timeMs,
    focus,
    presetIndex: time.presetIndex,
    direction: time.direction,
    paused: time.paused,
    distanceKm: rig.restingDistance(targetPosition),
  });
  return `${location.origin}${location.pathname}?${qs}${DEV_PARAMS}`;
}

/** Developer switches survive the address-bar updates (they are not part of a shared view). */
const DEV_PARAMS = (() => {
  const q = new URLSearchParams(location.search);
  const keep = new URLSearchParams();
  for (const k of ['nopost', 'bench']) if (q.has(k)) keep.set(k, q.get(k) ?? '');
  const s = keep.toString().replace(/=(&|$)/g, '$1');
  return s ? `&${s}` : '';
})();

/*
 * Keep the address bar pointing at the current view, so copying it shares what's on screen, but
 * without rewriting it every few seconds while time runs (that made it impossible to select).
 * The URL is written when the view changes (focus, speed, pause, distance; while playing, the
 * time alone doesn't count), and refreshed with the current time the moment the page loses the
 * pointer or focus: on the way to the address bar, a share menu or another app.
 */
let lastKey = '';
async function syncLink(force: boolean): Promise<void> {
  const url = await currentLink();
  const key = time.paused ? url : url.replace(/([?&])t=[^&]*/, '$1');
  if ((force || key !== lastKey) && url !== location.href) history.replaceState(null, '', url);
  lastKey = key;
}
setInterval(() => void syncLink(false), 1000);
window.addEventListener('blur', () => void syncLink(true));
document.documentElement.addEventListener('mouseleave', () => void syncLink(true));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) void syncLink(true);
});

new AboutDialog(app);

// --- Input -------------------------------------------------------------------------------
const FOCUS_KEYS: BodyId[] = ['sun', 'mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'];
// No page zoom (pinch on panels, double-tap) in iOS Safari, which ignores maximum-scale for gestures;
// pinching the 3-D view zooms the camera instead.
for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });

// WASD: move the view around while staying in the focused body's frame (see CameraRig.pan).
const panKeys = new Set<string>();
const PAN_KEYS = new Set(['w', 'a', 's', 'd']);
window.addEventListener('keyup', (ev) => panKeys.delete(ev.key.toLowerCase()));
window.addEventListener('blur', () => panKeys.clear());
const panForward = new Vector3();
const panRight = new Vector3();
const panStep = new Vector3();
function applyPanKeys(dt: number): void {
  if (!panKeys.size) return;
  panForward.set(0, 0, -1).applyQuaternion(camera.quaternion);
  panRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
  panStep.set(0, 0, 0);
  if (panKeys.has('w')) panStep.add(panForward);
  if (panKeys.has('s')) panStep.sub(panForward);
  if (panKeys.has('d')) panStep.add(panRight);
  if (panKeys.has('a')) panStep.sub(panRight);
  if (panStep.lengthSq() === 0) return;
  // About the zoom distance per second (three times faster with Shift), so it feels the same at any scale.
  const speed = rig.orbitDistance * (panKeys.has('shift') ? 2.4 : 0.8);
  rig.panBy(panStep.normalize().multiplyScalar(speed * dt));
}

window.addEventListener('keydown', (ev) => {
  // Ignore shortcuts while typing (but not when a checkbox or slider has focus).
  if (ev.target instanceof HTMLInputElement && (ev.target.type === 'text' || ev.target.type === 'search')) return;
  const k = ev.key.toLowerCase();
  if (PAN_KEYS.has(k) && !ev.metaKey && !ev.ctrlKey) {
    panKeys.add(k);
    return;
  }
  if (k === 'shift') panKeys.add('shift');
  switch (ev.key) {
    case ' ':
      time.togglePause();
      ev.preventDefault();
      break;
    case ']':
    case 'ArrowRight':
      if (ev.key.startsWith('Arrow') && ev.target instanceof HTMLInputElement) break; // the timeline slider uses arrows
      time.faster();
      ev.preventDefault();
      break;
    case '[':
    case 'ArrowLeft':
      if (ev.key.startsWith('Arrow') && ev.target instanceof HTMLInputElement) break;
      time.slower();
      ev.preventDefault();
      break;
    case 'n':
    case 'N':
      time.now();
      break;
    case 'm':
    case 'M':
      focusOn('moon');
      break;
    case 'f':
    case 'F':
      if (selected) focusOn(selected);
      break;
    case 'Escape':
      if (skyView && !selected) exitSkyView();
      else if (selected || missionIndex === null) clearSelection();
      else closeMission();
      break;
    case '/':
      goTo.focus();
      ev.preventDefault();
      break;
    default:
      if (/^[0-9]$/.test(ev.key)) focusOn(FOCUS_KEYS[Number(ev.key)]);
  }
});

/**
 * True if nothing solid lies between the camera (the scene origin) and scene point `p`: the line of
 * sight must miss every planet and moon sphere in front of it. A slightly shrunken sphere keeps
 * objects just above the limb pickable.
 */
function inSight(p: Vector3): boolean {
  for (const [, b] of runtime) if (blocksSight(p, b.view.root.position, b.view.def.radiusKm * 0.98)) return false;
  return true;
}

/** The planet whose smaller moons get orbit outlines: the focused planet, or that of a focused small moon. */
function minorMoonOrbitPlanet(): PlanetId | null {
  const key = rig.focus;
  if (isSmall(key)) {
    const { kind, index } = parseSmall(key);
    return kind === 'mn' ? minorMoons.moons[index].planet : null;
  }
  const def = BODY_BY_ID[key as BodyId];
  // Focused on a major moon (e.g. Titan): show its planet's small moons too.
  const planet = def.parent && def.parent !== 'sun' ? def.parent : def.id;
  return planet as PlanetId;
}

/** The nearest planet or moon whose visible disc is under the pointer (scene space), if any. */
function bodyUnderPointer(x: number, y: number, w: number, h: number): BodyId | null {
  const ndc = new Vector3((x / w) * 2 - 1, -(y / h) * 2 + 1, 0.5);
  let best: { id: BodyId; dist: number } | null = null;
  rig.inSceneSpace(() => {
    const dir = ndc.unproject(camera).normalize(); // camera at the origin
    for (const [id, b] of runtime) {
      if (b.view.pixelRadius < 4) continue; // only bodies drawn as discs
      const c = b.view.root.position;
      const t = c.dot(dir);
      if (t <= 0) continue;
      const d2 = c.lengthSq() - t * t, r = b.view.def.radiusKm;
      if (d2 < r * r) {
        const dist = t - Math.sqrt(r * r - d2);
        if (!best || dist < best.dist) best = { id, dist };
      }
    }
  });
  return (best as { id: BodyId } | null)?.id ?? null;
}

// Click (without dragging) on the canvas picks the nearest small object in sight; a body's disc focuses it.
const downAt = new Vector2();
renderer.domElement.addEventListener('pointerdown', (ev) => downAt.set(ev.clientX, ev.clientY));
renderer.domElement.addEventListener('pointerup', (ev) => {
  if (ev.button !== 0 || downAt.distanceTo(new Vector2(ev.clientX, ev.clientY)) > 4) return;
  const rect = renderer.domElement.getBoundingClientRect();
  const x = ev.clientX - rect.left, y = ev.clientY - rect.top;
  const w = rect.width, h = rect.height;
  // Each class has its own hit radius, and a weight that divides its pointer distance: prominent
  // objects (bright comets with tails, moons) win over the faint asteroid or satellite dot that
  // happens to be a few pixels nearer the pointer.
  const candidates: { key: SmallKey; score: number }[] = [];
  const add = (key: SmallKey, distPx: number, weight: number) => candidates.push({ key, score: distPx / weight });
  rig.inSceneSpace(() => {
    // Only objects in plain sight: anything behind a planet or moon can't be picked.
    const moon = minorMoons.pick(camera, x, y, w, h, 12, inSight);
    if (moon) add(`mn:${moon.index}`, moon.distPx, 2);
    const sat = satellites.pick(camera, x, y, w, h, 7, inSight);
    if (sat) add(`sat:${sat.index}`, sat.distPx, 1);
    const com = comets.pick(camera, x, y, w, h, 18, inSight);
    if (com) add(`com:${com.index}`, com.distPx, 1 + 2.5 * Math.min(1, com.alpha * 2));
    if (asteroids.group.visible) {
      const ast = asteroids.pick(renderer, camera, x, y);
      if (ast) {
        // The GPU pick measures to the sprite's edge; score asteroids by their centre like the rest.
        const p = tmpR.subVectors(smallState(`ast:${ast.index}`).pos, origin);
        if (inSight(p)) {
          p.project(camera);
          const d = Math.hypot(((p.x + 1) / 2) * w - x, ((1 - p.y) / 2) * h - y);
          if (d <= 8) add(`ast:${ast.index}`, d, 1);
        }
      }
    }
  });
  candidates.sort((a, b) => a.score - b.score);
  if (candidates[0]) select(candidates[0].key);
  else {
    // Nothing small under the pointer: a tap on a planet's or moon's disc focuses it.
    // Tapping the focused body again flies back to its default view.
    const body = bodyUnderPointer(x, y, w, h);
    if (body) focusOn(body, undefined, false, true);
    else if (!body) clearSelection();
  }
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  post.setSize();
  labelRenderer.setSize(window.innerWidth, window.innerHeight);
});

// --- Frame loop --------------------------------------------------------------------------
const timer = new Timer();
timer.connect(document); // ignore time spent in a hidden tab
const origin = new Vector3();
const sunState: State = { pos: new Vector3(), vel: new Vector3() };
const tmpR = new Vector3();
const tmpV = new Vector3();
const projected = new Vector3();
/** Planet centres relative to the floating origin, for the smaller-moon layer. */
const planetScene = new Map<BodyId, Vector3>((['mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'] as BodyId[]).map((p) => [p, new Vector3()]));

/** Sidereal rotation periods (hours) of bodies that spin independently of their orbit. */
const ROTATION_HOURS: Partial<Record<BodyId, number>> = {
  sun: 609.12, mercury: 1407.6, venus: 5832.5, earth: 23.934, mars: 24.623, jupiter: 9.925,
  saturn: 10.656, uranus: 17.24, neptune: 16.11, pluto: 153.29,
};
const heldMeridian = new Map<BodyId, Vector3>();
/**
 * Above about a fifth of a turn per frame a planet's rotation can't be shown: successive frames
 * catch the texture at unrelated angles and it strobes (Earth at 1 month/s turns half a revolution
 * per frame). Then hold the prime meridian still — the axis and lighting stay correct.
 */
function holdFastSpin(id: BodyId, b: BodyRuntime, dt: number): void {
  const hours = ROTATION_HOURS[id];
  if (!hours) return;
  const turnsPerFrame = (Math.abs(time.rate) * Math.max(dt, 1 / 60)) / (hours * 3600);
  let held = heldMeridian.get(id);
  if (!held) heldMeridian.set(id, (held = new Vector3()));
  if (turnsPerFrame < 0.2 || held.lengthSq() === 0) {
    held.copy(b.orientation.meridian);
    return;
  }
  const n = b.orientation.north;
  held.addScaledVector(n, -held.dot(n)).normalize(); // keep it on the (slowly moving) equator
  b.orientation.meridian.copy(held);
}

function frame(): void {
  timer.update();
  const dt = Math.min(timer.getDelta(), 0.1);
  time.tick(dt);
  const t = time.timeMs;
  deEphemeris.holdRequests = time.seeking;
  if (time.targetMs !== null) deEphemeris.request(tdbSecondsPastJ2000(time.targetMs), true);

  // 1. Ephemeris: float64 heliocentric states for every body at time t.
  for (const [id, b] of runtime) {
    ephemeris.state(id, t, b.state);
    ephemeris.orientation(id, t, b.orientation);
    holdFastSpin(id, b, dt);
  }
  frameJdTdb = jdTdb(t);
  frameTeme = temeToEcliptic(t);
  asteroids.setTime(t);
  smallCache.clear();

  // 2. Camera: the floating origin is the camera's own world position.
  if (skyView) {
    rig.world.copy(rt('earth').state.pos);
    rig.offset.set(0, 0, 0);
    camera.position.set(0, 0, 0);
    camera.quaternion.copy(skyLook);
    camera.updateMatrixWorld();
  } else {
    applyPanKeys(dt);
    rig.update(dt, targetPosition);
  }
  origin.copy(rig.world);

  // 3. Place everything relative to the origin.
  const h = renderer.domElement.clientHeight;
  for (const [, b] of runtime) {
    const parent = b.view.def.parent ? rt(b.view.def.parent).state : sunState;
    b.view.update({ state: b.state, parentState: parent, orientation: b.orientation, origin, sunPos: rt('sun').state.pos, days: frameJdTdb - 2451545.0 }, camera, h);
  }
  const viewScale = skyView ? AU_KM : rig.distance(targetPosition); // from Earth: the belt as a background
  asteroids.setOrigin(origin, viewScale);
  comets.update(frameJdTdb, origin, origin, viewScale);
  satellites.update(t, tmpR.subVectors(rt('earth').state.pos, origin));
  minorMoons.update(
    frameJdTdb - 2451545.0,
    (p) => minorMoonCenter(p, planetScene.get(p)!).sub(origin),
    camera,
    h,
    selected && parseSmall(selected).kind === 'mn' ? parseSmall(selected).index : null,
    minorMoonOrbitPlanet(),
    inSight,
  );
  if (selected) {
    const s = smallState(selected);
    selectionView.update(tmpR.subVectors(s.pos, origin), s.ok ? selectionPath(selected, s) : null);
  }
  if (missionIndex !== null) {
    smallState(`msn:${missionIndex}`); // updates `craft`
    const launched = !!missionTraj && frameJdTdb - J2000_JD >= missionTraj.t0;
    missionView.update(frameJdTdb - J2000_JD, launched ? craft : null, tmpR.subVectors(rt(craft.center).state.pos, origin), origin);
  }
  sunLight.position.subVectors(rt('sun').state.pos, origin);
  updateLearn(origin);

  declutter();

  // 4. Render. The asteroid glow (see PostPipeline) is full from ~2 AU out and gone inside ~0.2 AU,
  // where the belt is no longer one band but individual points around the camera.
  post.glowSource = asteroids.group;
  post.glowStrength = skyView ? 0 : GLOW_GAIN * Math.min(1, Math.max(0, Math.log10(viewScale / (0.2 * AU_KM))));
  bench?.begin();
  post.render(scene, camera);
  bench?.end();
  labelRenderer.render(scene, camera);
  rig.afterRender();

  // 5. HUD: the selection if there is one, otherwise the focused target.
  if (pendingMissionFocus !== null && !time.seeking) {
    const k = pendingMissionFocus;
    pendingMissionFocus = null;
    if (k === missionIndex) focusOn(`msn:${k}`, undefined, true);
  }
  // While a mission is open, the body it was picked from keeps the main panel.
  const shown = shownKey();
  hud.update(dt, shown === closedPanelFor ? null : isSmall(shown) ? smallPanelData(shown) : bodyPanelData(shown));
  hud.updateMission(missionIndex !== null && !missionPanelClosed ? missionPanelData(missionIndex) : null);
  asteroidPanel.update();
  satellitePanel.update(t);

  requestAnimationFrame(frame);
}

// --- Info panel content ------------------------------------------------------------------

function bodyPanelData(id: BodyId): PanelData {
  const b = rt(id);
  const def = b.view.def;
  const rows: [string, string][] = [];
  if (id !== 'sun') rows.push(['From Sun', formatDistance(b.state.pos.distanceTo(rt('sun').state.pos))]);
  if (id !== 'earth') rows.push(['From Earth', formatDistance(b.state.pos.distanceTo(rt('earth').state.pos))]);
  if (id !== 'sun') rows.push(['Heliocentric speed', `${b.state.vel.length().toFixed(2)} km/s`]);
  rows.push(['Radius', `${def.radiusKm.toLocaleString('en-US')} km`]);
  if (def.parent) {
    const p = rt(def.parent).state;
    const el = stateToElements(tmpR.subVectors(b.state.pos, p.pos), tmpV.subVectors(b.state.vel, p.vel), def.muKm3s2);
    rows.push([`Orbit (around ${BODY_BY_ID[def.parent].name})`, '']);
    rows.push(['Semi-major axis', formatDistance(el.a)]);
    rows.push(['Eccentricity', el.e.toFixed(4)]);
    rows.push(['Inclination', `${radToDeg(el.i).toFixed(2)}°`]);
    rows.push(['Period', formatPeriod(el.period)]);
  }
  return { title: def.name, symbol: bodySymbol(id), subtitle: bodyClass(id), link: bodyLink(id, def.name), summary: summaries[`body:${id}`], color: def.color, rows, canFocus: false, canClear: false, missions: missionItems(id) };
}

function smallPanelData(key: SmallKey): PanelData {
  const { kind, index } = parseSmall(key);
  const s = smallState(key);
  const common = { canFocus: rig.focus !== key, canClear: true };

  if (kind === 'mn') return minorMoonPanelData(index, s, common);

  if (kind === 'sat') {
    const rec = satellites.record(index)!;
    const cat = SAT_CATEGORIES[SAT_CATEGORY_INDEX[rec.cat] ?? 8];
    const el = satellites.elements(index)!; // historical set for this week, or the catalog's
    const n = (el.meanMotion * 2 * Math.PI) / DAY_S; // rad/s
    const a = Math.cbrt(398600.4418 / (n * n));
    const e = Number(rec.ECCENTRICITY);
    const epochMs = Date.parse(el.epoch.endsWith('Z') ? el.epoch : `${el.epoch}Z`);
    const ageDays = (time.timeMs - epochMs) / 86_400_000;
    const rows: [string, string][] = [
      ['NORAD ID', String(rec.NORAD_CAT_ID)],
      ['International designator', rec.OBJECT_ID],
    ];
    if (rec.owner) rows.push(['Owner', rec.owner]);
    if (rec.launch) rows.push(['Launched', rec.launch]);
    if (s.ok) {
      rows.push(['Altitude', `${Math.round(s.rel.length() - EARTH_RADIUS_KM).toLocaleString('en-US')} km`]);
      rows.push(['Speed (inertial)', `${tmpV.subVectors(s.vel, rt('earth').state.vel).length().toFixed(2)} km/s`]);
    }
    rows.push(['Orbit (around Earth)', '']);
    rows.push(['Perigee / apogee', `${Math.round(a * (1 - e) - EARTH_RADIUS_KM).toLocaleString('en-US')} / ${Math.round(a * (1 + e) - EARTH_RADIUS_KM).toLocaleString('en-US')} km`]);
    rows.push(['Inclination', `${Number(rec.INCLINATION).toFixed(2)}°`]);
    rows.push(['Period', `${(1440 / el.meanMotion).toFixed(1)} min`]);
    rows.push([el.historical ? 'Element epoch (history)' : 'Element epoch', `${new Date(epochMs).toISOString().slice(0, 16).replace('T', ' ')} UTC`]);
    let note: string | undefined;
    if (!s.ok)
      note =
        time.timeMs < Date.parse(`${rec.launch ?? '0000-01-01'}T00:00:00Z`) || (rec.decay && time.timeMs > Date.parse(`${rec.decay}T00:00:00Z`))
          ? 'Not in orbit at this time (before launch or after decay).'
          : 'No plausible position from these elements at this time.';
    else if (Math.abs(ageDays) > satellites.windowDays(index))
      note = `Approximate: the nearest element set is ${Math.round(Math.abs(ageDays)).toLocaleString('en-US')} days from this time, so the satellite is shown on that orbit without atmospheric drag (right altitude and orbital plane, but not its real position along the orbit).`;
    else if (Math.abs(ageDays) >= 30)
      note = `Elements are ${Math.round(Math.abs(ageDays)).toLocaleString('en-US')} days from this time; SGP4 error grows by roughly 1–3 km per day (more for low orbits).`;
    return { title: rec.OBJECT_NAME, link: satelliteLink(rec.NORAD_CAT_ID), subtitle: cat.name, color: cat.color, rows, note, ...common };
  }

  const conic = conicOf(key)!;
  const rows: [string, string][] = [
    ['From Sun', formatDistance(s.pos.length())],
    ['From Earth', formatDistance(s.pos.distanceTo(rt('earth').state.pos))],
    ['Heliocentric speed', `${s.vel.length().toFixed(2)} km/s`],
  ];
  let title: string, subtitle: string, color: string;
  let link: InfoLink | undefined;
  if (kind === 'ast') {
    const cls = asteroids.classIndex(index);
    title = selectedInfo?.name ?? 'Loading…';
    if (selectedInfo) link = sbdbLink(asteroidLinkId(selectedInfo.name));
    subtitle = CLASS_NAMES[CLASS_CODES[cls] ?? 'AST'];
    color = groupOfClass(cls).color;
    if (selectedInfo?.H != null) rows.push(['Absolute magnitude H', selectedInfo.H.toFixed(2)]);
    if (selectedInfo?.diameterKm) rows.push(['Diameter', `${selectedInfo.diameterKm.toLocaleString('en-US')} km`]);
    if (selectedInfo?.spectralType) rows.push(['Spectral type', selectedInfo.spectralType]);
    if (selectedInfo?.albedo != null) rows.push(['Albedo', selectedInfo.albedo.toFixed(3)]);
    if (selectedInfo?.pha) rows.push(['Hazard class', 'Potentially hazardous']);
  } else {
    const c = comets.comets[index];
    title = c.name;
    link = sbdbLink(cometDesignation(c.name));
    subtitle = COMET_CLASS_NAMES[c.cls] ?? 'Comet';
    color = COMET_COLOR;
    if (c.M1 != null) rows.push(['Total magnitude M1', c.M1.toFixed(1)]);
  }
  rows.push(['Orbit (around Sun)', '']);
  rows.push(['Perihelion distance q', `${conic.q.toFixed(4)} AU`]);
  rows.push(['Eccentricity', conic.e.toFixed(4)]);
  rows.push(['Inclination', `${radToDeg(conic.i).toFixed(2)}°`]);
  rows.push(['Perihelion', formatSimTime((conic.tp - 2440587.5) * 86_400_000, 'day')]);
  if (conic.e < 1) {
    const a = conic.q / (1 - conic.e);
    rows.push(['Aphelion distance', `${(a * (1 + conic.e)).toFixed(3)} AU`]);
    rows.push(['Period', formatPeriod(((2 * Math.PI) / (GAUSS_K / (a * Math.sqrt(a)))) * DAY_S)]);
  } else rows.push(['Orbit', conic.e > 1 ? 'Hyperbolic (unbound)' : 'Parabolic']);

  const refJd = kind === 'ast' ? asteroids.epochJd : conic.tp;
  const years = (Math.abs(frameJdTdb - refJd) * DAY_S) / JULIAN_YEAR_S;
  const note =
    years > 50
      ? `Two-body orbit, ${Math.round(years).toLocaleString('en-US')} years from its reference epoch: the position is approximate.`
      : undefined;
  // Missions to this asteroid or comet, matched by number or designation.
  const sbKey = kind === 'ast' ? (selectedInfo ? `sb:${asteroidLinkId(selectedInfo.name)}` : null) : `sb:${cometDesignation(comets.comets[index].name)}`;
  return { title, link, subtitle, color, rows, note, ...common, missions: sbKey ? missionItems(sbKey) : undefined };
}

function minorMoonPanelData(index: number, s: SmallState, common: { canFocus: boolean; canClear: boolean }): PanelData {
  const m = minorMoons.moons[index];
  const planet = BODY_BY_ID[m.planet];
  const rows: [string, string][] = [
    [`From ${planet.name}`, formatDistance(s.rel.length())],
    ['From Earth', formatDistance(s.pos.distanceTo(rt('earth').state.pos))],
  ];
  if (m.radiusKm) rows.push(['Radius', `${m.radiusKm.toLocaleString('en-US')} km`]);
  rows.push(['NAIF ID', String(m.naif)]);
  rows.push([`Orbit (around ${planet.name})`, '']);
  rows.push(['Semi-major axis', formatDistance(m.orbit.a)]);
  rows.push(['Eccentricity', m.orbit.e.toFixed(4)]);
  rows.push(['Inclination', `${m.orbit.i.toFixed(2)}°${m.orbit.i > 90 ? ' (retrograde)' : ''}`]);
  rows.push(['Period', formatPeriod(minorMoons.periodDays(index) * DAY_S)]);
  // Irregular moons (orbits referred to the ecliptic) are strongly perturbed by the Sun.
  const irregular = m.basis.Z.z === 1;
  const years = Math.abs(frameJdTdb - (irregular ? 2460676.5 : 2451545.0)) / 365.25;
  const note =
    irregular && years > 15
      ? `Mean orbit fitted at 2025; the Sun perturbs this moon strongly, so ${Math.round(years)} years away its position along the orbit is only approximate.`
      : undefined;
  return { title: m.name, link: minorMoonLink(m.name), summary: summaries[`moon:${m.naif}`], subtitle: minorMoonClass(planet.name, irregular, m.orbit.i), color: MINOR_MOON_COLOR, rows, note, ...common };
}

// --- Missions ------------------------------------------------------------------------------

/** What the info panel shows: the selection, else the focused target (for a mission: its body). */
function shownKey(): TargetKey {
  if (selected) return selected;
  const focusIsMission = isSmall(rig.focus) && parseSmall(rig.focus).kind === 'msn';
  return focusIsMission ? (missionContext ?? 'sun') : rig.focus;
}

/** Open a mission: its panel, its trajectory (once loaded) and, with `fly`, the camera on the craft. */
async function openMission(i: number, fly: boolean, distance?: number): Promise<void> {
  const m = missions.missions[i];
  if (!m) return;
  // Keep the body panel the mission was picked from; from search, its first planet or moon target.
  const shownNow: TargetKey = selected ?? rig.focus;
  const fromBody = !isSmall(shownNow) || parseSmall(shownNow).kind !== 'msn' ? shownNow : missionContext;
  const firstBody = m.targets.map((t) => t.body).find((b): b is BodyId => b in BODY_BY_ID);
  const pickedFromBody = !!(fly && fromBody && missionTargets(m).includes(targetKeyOf(fromBody)));
  missionContext = pickedFromBody ? fromBody : (firstBody ?? fromBody ?? 'sun');
  missionIndex = i;
  missionTraj = null;
  missionPanelClosed = false;
  missionAnchor = `msn:${i}`;
  missionView.show(m.name, null);
  const traj = await missions.trajectory(i);
  if (missionIndex !== i) return;
  missionTraj = traj;
  missionView.show(m.name, traj);
  smallCache.delete(`msn:${i}`); // computed this frame without the trajectory
  if (!pickedFromBody) {
    // Opened from search or a link: show the body the craft is at, else the target nearest in time.
    const now = time.timeMs / 86_400_000 + 2440587.5 - J2000_JD;
    const at = traj && now >= traj.t0 && now <= traj.t1 ? traj.stateAt(now, craft).center : 'sun';
    const dated = m.targets
      .filter((t) => t.body in BODY_BY_ID && t.date)
      .map((t) => ({ body: t.body as BodyId, d: Math.abs((parseSimTime(t.date!) ?? 0) - time.timeMs) }))
      .sort((a, b) => a.d - b.d);
    missionContext = at !== 'sun' ? at : (dated[0]?.body ?? missionContext);
  }
  if (fly && !traj) {
    // No trajectory: show the body the mission went to (the one it was picked from), else Earth.
    const body = missionContext && !isSmall(missionContext) ? missionContext : (firstBody ?? 'earth');
    missionAnchor = body;
    focusOn(body, undefined, true);
  }
  if (fly && traj) {
    // Not flying yet (or long finished)? Bring time to the mission first.
    const t = time.timeMs;
    const msOf = (days: number) => (days + J2000_JD - 2440587.5) * 86_400_000;
    if (t < msOf(traj.t0) || t > msOf(traj.t1)) time.seek(msOf(arrivalDays(m, traj) ?? traj.t0 + 1));
    else focusOn(`msn:${i}`, distance, true);
    pendingMissionFocus = t < msOf(traj.t0) || t > msOf(traj.t1) ? i : null;
  }
}
/** Set while time glides to a mission; the camera follows once it arrives. */
let pendingMissionFocus: number | null = null;

/** End the mission view (trajectory and panel); with `refocus`, return the camera to the mission's body. */
function closeMission(refocus = true): void {
  const wasFocused = isSmall(rig.focus) && parseSmall(rig.focus).kind === 'msn';
  missionIndex = null;
  missionTraj = null;
  missionAnchor = null;
  pendingMissionFocus = null;
  missionView.hide();
  if (refocus && wasFocused) {
    if (missionContext && !isSmall(missionContext)) focusOn(missionContext);
    else focusOn('sun', HOME_DISTANCE); // no body to return to: the overview
  }
}

/** Target keys a mission lists ("mars", "sb:433"). */
function missionTargets(m: { targets: { body: string }[] }): string[] {
  return m.targets.map((t) => t.body);
}

/** The mission-catalog key of a focus target: a body id, or "sb:<id>" for an asteroid or comet. */
function targetKeyOf(key: TargetKey): string {
  if (!isSmall(key)) return key;
  const { kind, index } = parseSmall(key);
  if (kind === 'com') return `sb:${cometDesignation(comets.comets[index].name)}`;
  if (kind === 'ast' && selectedInfo) return `sb:${asteroidLinkId(selectedInfo.name)}`;
  return key;
}

/** Days past J2000 of the mission's arrival at its context body (or first dated target), within the trajectory. */
function arrivalDays(m: (typeof missions.missions)[number], traj: Trajectory | null): number | null {
  const ctx = missionContext ? targetKeyOf(missionContext) : null;
  const target = (ctx && roleAt(m, ctx)?.date ? roleAt(m, ctx) : null) ?? m.targets.find((t) => t.date);
  if (!target?.date) return null;
  const ms = parseSimTime(target.date);
  if (ms === null) return null;
  const days = ms / 86_400_000 + 2440587.5 - J2000_JD;
  return traj ? Math.min(traj.t1, Math.max(traj.t0, days)) : days;
}

function onMissionAction(action: string): void {
  if (missionIndex === null) return;
  const m = missions.missions[missionIndex];
  const msOf = (days: number) => (days + J2000_JD - 2440587.5) * 86_400_000;
  if (action === 'close') missionPanelClosed = true; // the mission stays shown until something else is focused
  else if (action === 'focus') focusOn(`msn:${missionIndex}`);
  else if (action === 'launch' && m.launch) {
    const ms = parseSimTime(m.launch);
    if (ms !== null) time.seek(Math.max(ms, missionTraj ? msOf(missionTraj.t0) : ms) + 3_600_000);
  } else if (action === 'arrival') {
    const d = arrivalDays(m, missionTraj);
    if (d !== null) time.seek(msOf(d));
  }
}

const ROLE_LABEL = (role: string) => {
  const r = role === 'solar observatory' ? 'observatory' : role;
  return r.charAt(0).toUpperCase() + r.slice(1);
};

/** The mission list for a body's panel. */
function missionItems(key: string): MissionItem[] | undefined {
  const list = missions.forTarget(key);
  if (!list.length) return undefined;
  return list.map((i) => {
    const m = missions.missions[i];
    const role = roleAt(m, key);
    const year = (role?.date ?? m.launch ?? '').slice(0, 4);
    return {
      index: i,
      name: m.name,
      detail: [role ? ROLE_LABEL(role.role) : '', year].filter(Boolean).join(' · '),
      status: m.status,
      hasPath: !!m.trajectory,
      selected: i === missionIndex,
    };
  });
}

function missionPanelData(i: number): MissionPanelData {
  const m = missions.missions[i];
  const links = missionLinks(m);
  const rows: [string, string][] = [];
  if (m.launch) rows.push(['Launched', m.launch]);
  if (m.end) rows.push([m.status === 'lost' ? 'Contact lost' : m.status === 'failed' ? 'Failed' : 'Ended', m.end]);
  rows.push(['Status', STATUS_LABEL[m.status]]);
  rows.push(['Targets', '']);
  for (const t of m.targets) {
    const name = t.name ?? BODY_BY_ID[t.body as BodyId]?.name ?? t.body.replace(/^sb:/, '');
    rows.push([name, [ROLE_LABEL(t.role), t.date ?? ''].filter(Boolean).join(' · ')]);
  }
  let note: string | undefined;
  const tDays = frameJdTdb - J2000_JD;
  if (!m.trajectory) note = 'No trajectory: JPL Horizons has no ephemeris for this spacecraft.';
  else if (!missionTraj) note = 'Loading trajectory…';
  else if (tDays < missionTraj.t0) note = `Not launched yet at this date (trajectory starts ${formatSimTime(msOfDays(missionTraj.t0), 'day')}).`;
  else {
    const center = BODY_BY_ID[CENTER_BODY[craft.centerId] ?? 'sun'];
    rows.push(['Now', '']);
    if (craft.centerId !== 10) rows.push([`From ${center.name}`, formatDistance(craft.rel.length())]);
    const pos = tmpV.copy(rt(craft.center).state.pos).add(craft.rel);
    rows.push(['From Sun', formatDistance(pos.length())]);
    rows.push(['From Earth', formatDistance(pos.distanceTo(rt('earth').state.pos))]);
    rows.push([craft.centerId === 10 ? 'Heliocentric speed' : `Speed rel. to ${center.name}`, `${craft.vel.length().toFixed(2)} km/s`]);
    if (tDays > missionTraj.t1) note = `Trajectory data ends ${formatSimTime(msOfDays(missionTraj.t1), 'day')}; shown at its last position.`;
  }
  const actions: [string, string][] = [];
  if (m.trajectory) actions.push(['focus', 'Focus']);
  if (m.launch) actions.push(['launch', 'Launch']);
  if (m.targets.some((t) => t.date)) actions.push(['arrival', 'Arrival']);
  return {
    title: m.name,
    subtitle: m.agency,
    link: { url: links.wiki, site: 'Wikipedia' },
    summary: summaries[`mission:${m.id}`],
    rows,
    links: links.nssdca ? [{ label: 'NASA spacecraft catalog (NSSDCA)', url: links.nssdca }] : [],
    note,
    actions,
  };
}

function msOfDays(days: number): number {
  return (days + J2000_JD - 2440587.5) * 86_400_000;
}

/** Hide labels/orbits that would overlap on screen, keeping higher-priority bodies. */
function declutter(): void {
  const w = renderer.domElement.clientWidth;
  const h = renderer.domElement.clientHeight;
  for (const [, b] of runtime) {
    projected.copy(b.view.root.position).project(camera);
    b.screen.set(((projected.x + 1) / 2) * w, ((1 - projected.y) / 2) * h);
  }
  const shown: BodyRuntime[] = [];
  const focusedBody = isSmall(rig.focus) ? null : rig.focus;
  const order = [
    ...(focusedBody ? [rt(focusedBody)] : []),
    ...labelPriority.filter((d) => d.id !== focusedBody).map((d) => rt(d.id)),
  ];
  for (const b of order) {
    const def = b.view.def;
    // A moon's orbit and label are noise when it sits on top of its planet.
    if (def.parent && def.parent !== 'sun') {
      const close = b.screen.distanceTo(rt(def.parent).screen) < 24 && def.id !== focusedBody;
      b.view.setOrbitVisible(!close);
    }
    // Behind another body (e.g. a moon passing behind its planet): no label or marker dot.
    let hidden = false;
    for (const [id, o] of runtime) {
      if (id !== def.id && blocksSight(b.view.root.position, o.view.root.position, o.view.def.radiusKm)) {
        hidden = true;
        break;
      }
    }
    const crowded = shown.some((s) => s.screen.distanceTo(b.screen) < 18);
    const visible = !hidden && (!crowded || def.id === focusedBody);
    b.view.setLabelVisible(visible);
    if (visible) shown.push(b);
  }
}

requestAnimationFrame(frame);
