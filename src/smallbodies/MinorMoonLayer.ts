import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Group,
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
  update(tdbDays: number, planetPos: (p: PlanetId) => Vector3, camera: PerspectiveCamera, heightPx: number, selected: number | null): void {
    if (!this.points || !this.group.visible) return;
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
        label.visible = sepPx > LABEL_FROM_PX && k !== selected;
        if (label.visible) label.position.set(x, y, z);
      }
    }
    pos.needsUpdate = true;
    size.needsUpdate = true;
    (this.points.geometry.getAttribute('aAlpha') as BufferAttribute).needsUpdate = true;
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

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

function hexToRgb(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
