import {
  AmbientLight,
  PerspectiveCamera,
  PointLight,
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
import { BODIES, BODY_BY_ID, isMoon, type BodyId } from './ephemeris/bodies';
import type { Orientation, State } from './ephemeris/types';
import { AU_KM, DAY_S, JULIAN_YEAR_S } from './math/constants';
import { conicPath, conicState, GAUSS_K, keplerToConic, radToDeg, stateToElements, type ConicElements } from './math/kepler';
import { SAT_CATEGORIES, SAT_CATEGORY_INDEX } from './satellites/categories';
import { SatelliteLayer, temeToEcliptic } from './satellites/SatelliteLayer';
import { BodyView } from './scene/BodyView';
import { CameraRig } from './scene/CameraRig';
import { createStarfield } from './scene/Starfield';
import { AsteroidLayer, type AsteroidInfo } from './smallbodies/AsteroidLayer';
import { CLASS_CODES, CLASS_NAMES, groupOfClass } from './smallbodies/classes';
import { COMET_CLASS_NAMES, COMET_COLOR, CometLayer } from './smallbodies/CometLayer';
import { SelectionView, type PathFiller } from './smallbodies/SelectionView';
import { jdTdb, tdbSecondsPastJ2000 } from './ephemeris/timescales';
import { formatSimTime, parseSimTime, TimeController, utcMs } from './time/TimeController';
import { AsteroidPanel } from './ui/AsteroidPanel';
import { formatDistance, formatPeriod, Hud, type PanelData } from './ui/Hud';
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
 * kind and catalog index (asteroid, comet, artificial satellite).
 */
type SmallKey = `ast:${number}` | `com:${number}` | `sat:${number}`;
type TargetKey = BodyId | SmallKey;
const isSmall = (k: TargetKey): k is SmallKey => k.includes(':');
const parseSmall = (k: SmallKey) => {
  const [kind, index] = k.split(':');
  return { kind: kind as 'ast' | 'com' | 'sat', index: Number(index) };
};

const EARTH_RADIUS_KM = 6378.137;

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
const time = new TimeController({ minMs: utcMs(1550, 1, 1), maxMs: utcMs(2650, 1, 1) }, link.timeMs ?? Date.now());
if (link.presetIndex !== undefined) time.presetIndex = link.presetIndex;
if (link.direction) time.direction = link.direction;
if (link.paused) time.paused = true;

// --- Renderer, camera, controls ----------------------------------------------------------
const app = document.getElementById('app')!;
const renderer = new WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
const pixelRatio = Math.min(window.devicePixelRatio, 2);
renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = SRGBColorSpace;
app.append(renderer.domElement);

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
const stars = createStarfield();
scene.add(stars);
const sunLight = new PointLight(0xffffff, 3.3, 0, 0); // no falloff: keep outer planets visible
scene.add(sunLight);
scene.add(new AmbientLight(0xffffff, 0.12));

// --- Major bodies ------------------------------------------------------------------------
interface BodyRuntime {
  view: BodyView;
  state: State;
  orientation: Orientation;
  screen: Vector2;
}
const runtime = new Map<BodyId, BodyRuntime>();
for (const def of BODIES) {
  const view = new BodyView(def, (d) => focusOn(d.id));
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
scene.add(asteroids.group, comets.group, satellites.group);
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
  if (kind === 'sat') {
    const earth = rt('earth').state;
    s.ok = satellites.stateOf(index, time.timeMs, s.rel, s.vel, frameTeme);
    s.pos.copy(earth.pos).add(s.rel);
    s.vel.add(earth.vel);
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

function select(key: SmallKey): void {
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
  const conic = conicOf(key)!;
  return (out) => conicPath(conic, frameJdTdb, AU_KM, s.pos, out);
}

// --- Focus -------------------------------------------------------------------------------
const linkBody = link.focus?.kind === 'body' && BODY_BY_ID[link.focus.id as BodyId] ? (link.focus.id as BodyId) : null;
const startKey: TargetKey = linkBody ?? 'sun';
const startDistance = linkBody && link.distanceKm ? Math.max(link.distanceKm, BODY_BY_ID[linkBody].radiusKm * 1.05) : defaultViewDistance(startKey);
const rig = new CameraRig<TargetKey>(camera, controls, startKey, new Vector3(1, -1.6, 0.9).setLength(startDistance));
controls.minDistance = targetRadius(startKey) * 1.05;

function targetPosition(key: TargetKey): Vector3 {
  return isSmall(key) ? smallState(key).pos : rt(key).state.pos;
}

function targetRadius(key: TargetKey): number {
  if (!isSmall(key)) return BODY_BY_ID[key].radiusKm;
  const { kind } = parseSmall(key);
  if (kind === 'sat') return 0.02;
  if (kind === 'com') return 2;
  const d = selected === key ? selectedInfo?.diameterKm : null;
  return d ? d / 2 : 0.5;
}

function defaultViewDistance(key: TargetKey): number {
  if (isSmall(key)) {
    const kind = parseSmall(key).kind;
    return kind === 'sat' ? 2500 : 2e6;
  }
  const def = BODY_BY_ID[key];
  if (key === 'sun') return 3.2 * AU_KM;
  return def.rings ? def.rings.outerKm * 3.2 : def.radiusKm * 6;
}

function focusOn(key: TargetKey, distance: number = defaultViewDistance(key)): void {
  if (!isSmall(key)) clearSelection(); // clicking a planet replaces a small-object selection
  let endDir: Vector3 | null = null;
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
    onFocus: (id) => focusOn(id),
    onFocusShown: () => {
      if (selected) focusOn(selected);
    },
    onClearSelection: clearSelection,
  },
);
hud.setFocus(rig.focus);
if (!isSmall(rig.focus)) rt(rig.focus).view.setFocused(true);

const layers = new LayersPanel(app);
// Phones and small-memory devices start with the brighter ~500k asteroids (8 MB instead of 26 MB,
// and a third of the vertex work); the size-limit slider loads the rest on demand.
const lowPower = matchMedia('(pointer: coarse)').matches || ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4;
const asteroidPanel = new AsteroidPanel(layers.add('small', 'Asteroids & comets'), asteroids, comets, lowPower ? 17 : 30);
const satellitePanel = new SatellitePanel(layers.add('sat', 'Satellites'), satellites);
const asteroidsLoaded = asteroids.load();
const cometsLoaded = comets.load();
const satellitesLoaded = satellites.load();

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
  if (comets.count && satellites.catalog) smallEntries = out;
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
    const comet = e.kind === 'Comet';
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
  return `${location.origin}${location.pathname}?${qs}`;
}

// Keep the address bar pointing at the current view, so copying it shares what's on screen.
let lastLink = '';
setInterval(async () => {
  const url = await currentLink();
  if (url !== lastLink && url !== location.href) history.replaceState(null, '', url);
  lastLink = url;
}, 2000);

new AboutDialog(app);

// --- Input -------------------------------------------------------------------------------
const FOCUS_KEYS: BodyId[] = ['sun', 'mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'];
window.addEventListener('keydown', (ev) => {
  // Ignore shortcuts while typing (but not when a checkbox or slider has focus).
  if (ev.target instanceof HTMLInputElement && (ev.target.type === 'text' || ev.target.type === 'search')) return;
  switch (ev.key) {
    case ' ':
      time.togglePause();
      ev.preventDefault();
      break;
    case ']':
      time.faster();
      break;
    case '[':
      time.slower();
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
      clearSelection();
      break;
    case '/':
      goTo.focus();
      ev.preventDefault();
      break;
    default:
      if (/^[0-9]$/.test(ev.key)) focusOn(FOCUS_KEYS[Number(ev.key)]);
  }
});

// Click (without dragging) on the canvas picks the nearest small object; empty space deselects.
const downAt = new Vector2();
renderer.domElement.addEventListener('pointerdown', (ev) => downAt.set(ev.clientX, ev.clientY));
renderer.domElement.addEventListener('pointerup', (ev) => {
  if (ev.button !== 0 || downAt.distanceTo(new Vector2(ev.clientX, ev.clientY)) > 4) return;
  const rect = renderer.domElement.getBoundingClientRect();
  const x = ev.clientX - rect.left, y = ev.clientY - rect.top;
  const w = rect.width, h = rect.height;
  const candidates: { key: SmallKey; distPx: number }[] = [];
  rig.inSceneSpace(() => {
    const sat = satellites.pick(camera, x, y, w, h);
    if (sat) candidates.push({ key: `sat:${sat.index}`, distPx: sat.distPx - 1 }); // slight preference
    const com = comets.pick(camera, x, y, w, h);
    if (com) candidates.push({ key: `com:${com.index}`, distPx: com.distPx - 0.5 });
    if (asteroids.group.visible) {
      const ast = asteroids.pick(renderer, camera, x, y);
      if (ast) candidates.push({ key: `ast:${ast.index}`, distPx: ast.distPx });
    }
  });
  candidates.sort((a, b) => a.distPx - b.distPx);
  if (candidates[0]) select(candidates[0].key);
  else clearSelection();
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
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
  }
  frameJdTdb = jdTdb(t);
  frameTeme = temeToEcliptic(t);
  asteroids.setTime(t);
  smallCache.clear();

  // 2. Camera: the floating origin is the camera's own world position.
  rig.update(dt, targetPosition);
  origin.copy(rig.world);

  // 3. Place everything relative to the origin.
  const h = renderer.domElement.clientHeight;
  for (const [, b] of runtime) {
    const parent = b.view.def.parent ? rt(b.view.def.parent).state : sunState;
    b.view.update({ state: b.state, parentState: parent, orientation: b.orientation, origin }, camera, h);
  }
  const viewScale = rig.distance(targetPosition);
  asteroids.setOrigin(origin, viewScale);
  comets.update(frameJdTdb, origin, origin, viewScale);
  satellites.update(t, tmpR.subVectors(rt('earth').state.pos, origin));
  if (selected) {
    const s = smallState(selected);
    selectionView.update(tmpR.subVectors(s.pos, origin), s.ok ? selectionPath(selected, s) : null);
  }
  sunLight.position.subVectors(rt('sun').state.pos, origin);

  declutter();

  // 4. Render.
  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
  rig.afterRender();

  // 5. HUD: the selection if there is one, otherwise the focused target.
  const shown: TargetKey = selected ?? rig.focus;
  hud.update(dt, isSmall(shown) ? smallPanelData(shown) : bodyPanelData(shown));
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
  rows.push(['Camera distance', formatDistance(b.view.root.position.length())]);
  return { title: def.name, color: def.color, rows, canFocus: false, canClear: false };
}

function smallPanelData(key: SmallKey): PanelData {
  const { kind, index } = parseSmall(key);
  const s = smallState(key);
  const common = { canFocus: rig.focus !== key, canClear: true };
  const camDist: [string, string] = ['Camera distance', formatDistance(selectionView.root.position.length())];


  if (kind === 'sat') {
    const rec = satellites.record(index)!;
    const cat = SAT_CATEGORIES[SAT_CATEGORY_INDEX[rec.cat] ?? 8];
    const n = (Number(rec.MEAN_MOTION) * 2 * Math.PI) / DAY_S; // rad/s
    const a = Math.cbrt(398600.4418 / (n * n));
    const e = Number(rec.ECCENTRICITY);
    const epochMs = Date.parse(`${rec.EPOCH}Z`);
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
    rows.push(['Period', `${(1440 / Number(rec.MEAN_MOTION)).toFixed(1)} min`]);
    rows.push(['Element epoch', `${rec.EPOCH.slice(0, 16).replace('T', ' ')} UTC`]);
    rows.push(camDist);
    let note: string | undefined;
    if (!s.ok) note = 'Not in orbit at this time (before launch, after decay, or SGP4 cannot propagate this far).';
    else if (Math.abs(ageDays) > 14)
      note = `Elements are ${Math.round(Math.abs(ageDays)).toLocaleString('en-US')} days from this time; SGP4 error grows by roughly 1–3 km per day (more for low orbits).`;
    return { title: rec.OBJECT_NAME, subtitle: cat.name, color: cat.color, rows, note, ...common };
  }

  const conic = conicOf(key)!;
  const rows: [string, string][] = [
    ['From Sun', formatDistance(s.pos.length())],
    ['From Earth', formatDistance(s.pos.distanceTo(rt('earth').state.pos))],
    ['Heliocentric speed', `${s.vel.length().toFixed(2)} km/s`],
  ];
  let title: string, subtitle: string, color: string;
  if (kind === 'ast') {
    const cls = asteroids.classIndex(index);
    title = selectedInfo?.name ?? 'Loading…';
    subtitle = CLASS_NAMES[CLASS_CODES[cls] ?? 'AST'];
    color = groupOfClass(cls).color;
    if (selectedInfo?.H != null) rows.push(['Absolute magnitude H', selectedInfo.H.toFixed(2)]);
    if (selectedInfo?.diameterKm) rows.push(['Diameter', `${selectedInfo.diameterKm.toLocaleString('en-US')} km`]);
    if (selectedInfo?.pha) rows.push(['Hazard class', 'Potentially hazardous']);
  } else {
    const c = comets.comets[index];
    title = c.name;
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
  rows.push(camDist);

  const refJd = kind === 'ast' ? asteroids.epochJd : conic.tp;
  const years = (Math.abs(frameJdTdb - refJd) * DAY_S) / JULIAN_YEAR_S;
  const note =
    years > 50
      ? `Two-body orbit, ${Math.round(years).toLocaleString('en-US')} years from its reference epoch: the position is approximate.`
      : undefined;
  return { title, subtitle, color, rows, note, ...common };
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
    const crowded = shown.some((s) => s.screen.distanceTo(b.screen) < 18);
    const visible = !crowded || def.id === focusedBody;
    b.view.setLabelVisible(visible);
    if (visible) shown.push(b);
  }
}

requestAnimationFrame(frame);
