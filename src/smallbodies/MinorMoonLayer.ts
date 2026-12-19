import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  type PerspectiveCamera,
  Points,
  ShaderMaterial,
  Sphere,
  Vector3,
} from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import type { PlanetId } from '../ephemeris/bodies';
import { meanOrbitState, planeBasis, type MeanOrbit, type MeanRates, type PlaneBasis } from '../ephemeris/moons';
import { fetchJson } from '../util/fetchData';

export const MINOR_MOON_COLOR = '#c9c1b3';

const PLANETS: Record<number, PlanetId> = { 4: 'mars', 5: 'jupiter', 6: 'saturn', 7: 'uranus', 8: 'neptune', 9: 'pluto' };

export interface MinorMoon {
  naif: number;
  name: string;
  planet: PlanetId;
  /** Mean radius (km), where JPL lists one. */
  radiusKm: number | null;
  orbit: MeanOrbit;
  rates: MeanRates;
  basis: PlaneBasis;
}

/** Screen separation from the planet (px) over which a moon fades in, and from which it may get a label. */
const FADE_FROM_PX = 4;
const FADE_TO_PX = 14;
const LABEL_FROM_PX = 40;
/** Line segments per orbit outline. */
const ORBIT_SEGMENTS = 64;
/** On-screen orbit radius (px) over which a moon's orbit fades in. */
const ORBIT_FADE_FROM_PX = 25;
const ORBIT_FADE_TO_PX = 70;
/** Peak orbit brightness for moons with / without a known size (faint: there can be 100+). */
const ORBIT_ALPHA_SIZED = 0.32;
const ORBIT_ALPHA_SMALL = 0.18;

const vertex = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  attribute float aAlpha;
  attribute float aSize;
  varying float vAlpha;
  void main() {
    if (aAlpha <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize;
    vAlpha = aAlpha;
    #include <logdepthbuf_vertex>
  }
`;

const fragment = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  uniform vec3 uColor;
  varying float vAlpha;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = dot(c, c);
    if (d > 0.25) discard;
    float a = vAlpha * (1.0 - smoothstep(0.05, 0.25, d));
    gl_FragColor = vec4(uColor * a, a);
    #include <logdepthbuf_fragment>
  }
`;

/**
 * The ~440 smaller moons (everything but the 20 major moons): precessing mean orbits from
 * tools/build_minor_moons.py, propagated on the CPU and drawn as points, like asteroids. A moon
 * only shows once it separates from its planet on screen; moons with a known size also get a
 * label once well clear of the planet, the rest stay unlabelled until selected.
 */
export class MinorMoonLayer {
  readonly group = new Group();
  moons: MinorMoon[] = [];
  error: string | null = null;
  /** Planet-centric positions (km) at the current frame time. */
  private rel = new Float64Array(0);
  private alpha = new Float32Array(0);
  private points: Points | null = null;
  /** Orbits of the focused planet's moons, drawn about that planet (line positions are planet-centric). */
  private orbits: LineSegments | null = null;
  private orbitMoons: number[] = [];
  private orbitPlanet: PlanetId | null = null;
  private orbitBuiltTdb = NaN;
  private orbitBuiltAt = 0;
  private labels: (CSS2DObject | null)[] = [];
  private readonly vis = new Vector3();
  private readonly tmp = new Vector3();
  private readonly tmp2 = new Vector3();

  constructor(
    private readonly url: string,
    private readonly pixelRatio: number,
    /** Called when a moon's label is clicked. */
    private readonly onLabelClick: (index: number) => void,
  ) {}

  get count(): number {
    return this.moons.length;
  }

  async load(): Promise<void> {
    type Row = [number, string, number, number | null, number, number, number, number, number, number, number, number, number, number | null, number | null];
    try {
      const json = await fetchJson<{ data: Row[] }>(this.url);
      this.moons = json.data
        .filter((r) => PLANETS[r[2]])
        .map(([naif, name, planet, radiusKm, a, e, i, node, w, M, rn, rw, rM, ra, dec]) => ({
          naif,
          name,
          planet: PLANETS[planet],
          radiusKm,
          orbit: { a, e, i, node, w, M },
          rates: { node: rn, w: rw, M: rM },
          basis: planeBasis(ra, dec),
        }));
    } catch (err) {
      this.error = 'Moon catalog not found. Run: npm run data:moons';
      console.warn('[minor moons]', err);
      return;
    }
    const n = this.moons.length;
    this.rel = new Float64Array(n * 3);
    this.alpha = new Float32Array(n);
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('aAlpha', new BufferAttribute(this.alpha, 1));
    g.setAttribute('aSize', new BufferAttribute(new Float32Array(n), 1));
    g.boundingSphere = new Sphere(new Vector3(), 1e12);
    const [r, gr, b] = hexToRgb(MINOR_MOON_COLOR);
    this.points = new Points(
      g,
      new ShaderMaterial({
        uniforms: { uColor: { value: new Vector3(r, gr, b) } },
        vertexShader: vertex,
        fragmentShader: fragment,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
      }),
    );
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    this.group.add(this.points);

    // Orbit outlines: sized for the planet with the most small moons, filled for one planet at a time.
    const perPlanet = new Map<PlanetId, number>();
    for (const m of this.moons) perPlanet.set(m.planet, (perPlanet.get(m.planet) ?? 0) + 1);
    const maxMoons = Math.max(0, ...perPlanet.values());
    const og = new BufferGeometry();
    og.setAttribute('position', new BufferAttribute(new Float32Array(maxMoons * ORBIT_SEGMENTS * 2 * 3), 3));
    og.setAttribute('color', new BufferAttribute(new Float32Array(maxMoons * ORBIT_SEGMENTS * 2 * 4), 4));
    og.boundingSphere = new Sphere(new Vector3(), 1e12);
    og.setDrawRange(0, 0);
    this.orbits = new LineSegments(og, new LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: AdditiveBlending }));
    this.orbits.frustumCulled = false;
    this.orbits.renderOrder = 1;
    this.orbits.visible = false;
    this.group.add(this.orbits);

    // Labels only for moons with a known size (the larger, named ones).
    this.labels = this.moons.map((m, k) => {
      if (!m.radiusKm) return null;
      const el = document.createElement('div');
      el.className = 'body-label minor-moon-label';
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = MINOR_MOON_COLOR;
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = m.name;
      el.append(dot, name);
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.onLabelClick(k);
      });
      const label = new CSS2DObject(el);
      label.center.set(0, 0.5); // the dot sits on the moon (see .minor-moon-label)
      label.visible = false;
      this.group.add(label);
      return label;
    });
  }

  setVisible(v: boolean): void {
    this.group.visible = v;
  }

  /** Planet-centric position (km) and velocity (km/s) of moon k. */
  relState(k: number, tdbDays: number, pos: Vector3, vel?: Vector3): Vector3 {
    const m = this.moons[k];
    return meanOrbitState(m.orbit, m.rates, m.basis, tdbDays, pos, vel);
  }

  /** Orbital period (days): one turn of the mean longitude. */
  periodDays(k: number): number {
    const r = this.moons[k].rates;
    return 360 / Math.abs(r.M + r.w + r.node);
  }

  /**
   * @param tdbDays days past J2000 TDB
   * @param planetPos planet centre relative to the floating origin (km), by planet
   */
  update(
    tdbDays: number,
    planetPos: (p: PlanetId) => Vector3,
    camera: PerspectiveCamera,
    heightPx: number,
    selected: number | null,
    orbitPlanet: PlanetId | null = null,
    /** False if a scene point is hidden behind a planet or moon: its label is hidden too. */
    isVisible?: (p: Vector3) => boolean,
  ): void {
    if (!this.points || !this.group.visible) return;
    this.updateOrbits(tdbDays, orbitPlanet, planetPos, camera, heightPx);
    const pos = this.points.geometry.getAttribute('position') as BufferAttribute;
    const size = this.points.geometry.getAttribute('aSize') as BufferAttribute;
    const P = pos.array as Float32Array;
    const S = size.array as Float32Array;
    // Pixels per km at unit distance, to turn an offset into an approximate on-screen separation.
    const pxPerRad = heightPx / (2 * Math.tan((camera.fov * Math.PI) / 360));
    for (let k = 0; k < this.moons.length; k++) {
      const m = this.moons[k];
      const p = this.relState(k, tdbDays, this.tmp);
      this.rel[3 * k] = p.x;
      this.rel[3 * k + 1] = p.y;
      this.rel[3 * k + 2] = p.z;
      const c = planetPos(m.planet);
      const x = c.x + p.x, y = c.y + p.y, z = c.z + p.z;
      P[3 * k] = x;
      P[3 * k + 1] = y;
      P[3 * k + 2] = z;
      // The camera sits at the origin: separation ≈ |offset ⟂ line of sight| / distance.
      const dist = Math.hypot(x, y, z) || 1;
      const along = (p.x * x + p.y * y + p.z * z) / dist;
      const perp = Math.sqrt(Math.max(0, p.lengthSq() - along * along));
      const sepPx = (perp / dist) * pxPerRad;
      const fade = clamp01((sepPx - FADE_FROM_PX) / (FADE_TO_PX - FADE_FROM_PX));
      const a = k === selected ? 1 : fade * (m.radiusKm ? 1 : 0.8);
      this.alpha[k] = a < 0.01 ? 0 : a;
      S[k] = (m.radiusKm ? 4 : 3.5) * this.pixelRatio;
      const label = this.labels[k];
      if (label) {
        label.visible = sepPx > LABEL_FROM_PX && k !== selected && (!isVisible || isVisible(this.vis.set(x, y, z)));
        if (label.visible) label.position.set(x, y, z);
      }
    }
    pos.needsUpdate = true;
    size.needsUpdate = true;
    (this.points.geometry.getAttribute('aAlpha') as BufferAttribute).needsUpdate = true;
  }

  /**
   * Orbit outlines for `planet`'s regular moons (none if null). The shapes follow the slow precession:
   * rebuilt when the date has moved, at most ~10 times a second; brightness is set every frame
   * from how large each orbit is on screen, so they appear as you zoom in on the planet.
   */
  private updateOrbits(tdbDays: number, planet: PlanetId | null, planetPos: (p: PlanetId) => Vector3, camera: PerspectiveCamera, heightPx: number): void {
    const lines = this.orbits;
    if (!lines) return;
    if (!planet || !this.moons.some((m) => m.planet === planet && isRegular(m))) {
      lines.visible = false;
      this.orbitPlanet = null;
      return;
    }
    const geom = lines.geometry;
    const posAttr = geom.getAttribute('position') as BufferAttribute;
    const colAttr = geom.getAttribute('color') as BufferAttribute;
    const now = performance.now();
    const stale = planet !== this.orbitPlanet || (Math.abs(tdbDays - this.orbitBuiltTdb) > 0.01 && now - this.orbitBuiltAt > 100);
    if (stale) {
      this.orbitPlanet = planet;
      this.orbitBuiltTdb = tdbDays;
      this.orbitBuiltAt = now;
      this.orbitMoons = [];
      const P = posAttr.array as Float32Array;
      const el = { a: 0, e: 0, i: 0, node: 0, w: 0, M: 0 };
      const rates = { node: 0, w: 0, M: 0 };
      let o = 0;
      for (let k = 0; k < this.moons.length; k++) {
        const m = this.moons[k];
        if (m.planet !== planet || !isRegular(m)) continue;
        this.orbitMoons.push(k);
        Object.assign(el, m.orbit);
        rates.node = m.rates.node;
        rates.w = m.rates.w; // node and periapsis at this date; mean anomaly swept below
        for (let j = 0; j <= ORBIT_SEGMENTS; j++) {
          el.M = (j / ORBIT_SEGMENTS) * 360;
          const q = meanOrbitState(el, rates, m.basis, tdbDays, this.tmp2);
          if (j > 0) {
            P[o] = this.tmp.x; P[o + 1] = this.tmp.y; P[o + 2] = this.tmp.z;
            P[o + 3] = q.x; P[o + 4] = q.y; P[o + 5] = q.z;
            o += 6;
          }
          this.tmp.copy(q);
        }
      }
      posAttr.clearUpdateRanges();
      posAttr.addUpdateRange(0, o);
      posAttr.needsUpdate = true;
      geom.setDrawRange(0, o / 3);
    }
    // Brightness: fade in with the orbit's on-screen radius.
    const c = planetPos(planet);
    lines.position.copy(c);
    const dist = c.length() || 1;
    const pxPerKm = heightPx / (2 * Math.tan((camera.fov * Math.PI) / 360)) / dist;
    const C = colAttr.array as Float32Array;
    const [r, g, b] = hexToRgb(MINOR_MOON_COLOR);
    let any = false;
    let o = 0;
    for (const k of this.orbitMoons) {
      const m = this.moons[k];
      const fade = clamp01((m.orbit.a * pxPerKm - ORBIT_FADE_FROM_PX) / (ORBIT_FADE_TO_PX - ORBIT_FADE_FROM_PX));
      const a = fade * (m.radiusKm ? ORBIT_ALPHA_SIZED : ORBIT_ALPHA_SMALL);
      if (a > 0) any = true;
      for (let v = 0; v < ORBIT_SEGMENTS * 2; v++, o += 4) {
        C[o] = r * a; C[o + 1] = g * a; C[o + 2] = b * a; C[o + 3] = a;
      }
    }
    colAttr.clearUpdateRanges();
    colAttr.addUpdateRange(0, o);
    colAttr.needsUpdate = true;
    lines.visible = any;
  }

  /** Screen-space pick among visible moons: nearest within `radiusPx`. */
  pick(camera: PerspectiveCamera, x: number, y: number, w: number, h: number, radiusPx = 8, isVisible?: (p: Vector3) => boolean): { index: number; distPx: number } | null {
    if (!this.points || !this.group.visible) return null;
    const P = (this.points.geometry.getAttribute('position') as BufferAttribute).array as Float32Array;
    let best: { index: number; distPx: number } | null = null;
    for (let k = 0; k < this.moons.length; k++) {
      if (this.alpha[k] < 0.1) continue;
      this.tmp2.set(P[3 * k], P[3 * k + 1], P[3 * k + 2]).project(camera);
      if (this.tmp2.z > 1) continue;
      const d = Math.hypot(((this.tmp2.x + 1) / 2) * w - x, ((1 - this.tmp2.y) / 2) * h - y);
      if (d <= radiusPx && (!best || d < best.distPx) && (!isVisible || isVisible(this.vis.set(P[3 * k], P[3 * k + 1], P[3 * k + 2]))))
        best = { index: k, distPx: d };
    }
    return best;
  }
}

/**
 * Regular moons (near-circular, near the planet's equator: ring moons, Neptune's and Uranus's inner
 * moons) get orbit outlines. The ~300 irregular captured moons on wide, tilted, eccentric orbits would
 * just tangle the view; theirs shows only when one is selected.
 */
function isRegular(m: MinorMoon): boolean {
  return m.orbit.e < 0.1 && (m.orbit.i < 12 || m.orbit.i > 168);
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

function hexToRgb(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
