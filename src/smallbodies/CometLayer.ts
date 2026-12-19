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
import { AU_KM, DEG } from '../math/constants';
import { conicState, type ConicElements } from '../math/kepler';
import { fetchJson } from '../util/fetchData';

export const COMET_COLOR = '#9ff3ff';

export const COMET_CLASS_NAMES: Record<string, string> = {
  JFc: 'Jupiter-family comet',
  JFC: 'Jupiter-family comet',
  HTC: 'Halley-type comet',
  ETc: 'Encke-type comet',
  CTc: 'Chiron-type comet',
  COM: 'Comet',
  PAR: 'Comet (parabolic orbit)',
  HYP: 'Comet (hyperbolic orbit)',
};

export interface Comet {
  name: string;
  conic: ConicElements;
  /** Total-magnitude parameters: m = M1 + 5·log10(Δ) + K1·log10(r). */
  M1: number | null;
  K1: number | null;
  cls: string;
}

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
    float a = vAlpha * (1.0 - smoothstep(0.02, 0.25, d));
    gl_FragColor = vec4(uColor * a, a);
    #include <logdepthbuf_fragment>
  }
`;

/** Line segments per comet tail, and the most tails drawn at once. */
const TAIL_SEGMENTS = 16;
const MAX_TAILS = 512;
/** How far the tail tip bends away from the Sun, as a fraction of the tail length. */
const TAIL_BEND = 0.15;

/**
 * ~4k comets, propagated on the CPU every frame (all conic types), drawn as points with a tail
 * when close to the Sun. Positions are subtracted from the floating origin in
 * float64 before upload, so they're precise at any zoom.
 */
export class CometLayer {
  readonly group = new Group();
  comets: Comet[] = [];
  error: string | null = null;
  /** Heliocentric positions (AU) for the current frame. */
  private helio = new Float64Array(0);
  private alpha = new Float32Array(0);
  /** Which comet each drawn tail belongs to, for this frame's `tailCount` tails. */
  private readonly tailOwner = new Int32Array(MAX_TAILS);
  private tailCount = 0;
  private points: Points | null = null;
  private tails: LineSegments | null = null;
  private limitMag = 25.5;
  private readonly vis = new Vector3();
  private readonly tmp = new Vector3();
  private readonly tmpVel = new Vector3();
  private readonly tmpTail = new Vector3();
  private readonly pointScale: number;

  constructor(
    private readonly url: string,
    pixelRatio: number,
  ) {
    this.pointScale = pixelRatio;
  }

  get count(): number {
    return this.comets.length;
  }

  async load(): Promise<void> {
    try {
      const json = await fetchJson<{ data: [string, number, number, number, number, number, number, number | null, number | null, string][] }>(this.url);
      this.comets = json.data.map(([name, q, e, i, node, peri, tp, M1, K1, cls]) => ({
        name,
        conic: { q, e, i: i * DEG, node: node * DEG, peri: peri * DEG, tp },
        M1,
        K1,
        cls,
      }));
    } catch (err) {
      this.error = 'Comet catalog not found. Run: npm run data:comets';
      console.warn('[comets]', err);
      return;
    }
    const n = this.comets.length;
    this.helio = new Float64Array(n * 3);
    this.alpha = new Float32Array(n);

    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('aAlpha', new BufferAttribute(this.alpha, 1));
    g.setAttribute('aSize', new BufferAttribute(new Float32Array(n), 1));
    g.boundingSphere = new Sphere(new Vector3(), 1e12); // positions change every frame
    const mat = new ShaderMaterial({
      uniforms: { uColor: { value: hexToRgb(COMET_COLOR) } },
      vertexShader: vertex,
      fragmentShader: fragment,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    this.points = new Points(g, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    this.group.add(this.points);

    const tg = new BufferGeometry();
    const verts = Math.min(n, MAX_TAILS) * TAIL_SEGMENTS * 2;
    tg.setAttribute('position', new BufferAttribute(new Float32Array(verts * 3), 3));
    tg.setAttribute('color', new BufferAttribute(new Float32Array(verts * 4), 4));
    tg.boundingSphere = new Sphere(new Vector3(), 1e12);
    this.tails = new LineSegments(
      tg,
      new LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: AdditiveBlending }),
    );
    this.tails.frustumCulled = false;
    this.tails.renderOrder = 2;
    this.group.add(this.tails);
  }

  setLimitMag(m: number): void {
    this.limitMag = m;
  }

  setVisible(v: boolean): void {
    this.group.visible = v;
  }

  /**
   * @param jdTdb current time
   * @param origin floating origin (world km)
   * @param cameraWorld camera position (world km), for apparent brightness
   */
  update(jdTdb: number, origin: Vector3, cameraWorld: Vector3, viewScaleKm: number): void {
    if (!this.points || !this.tails || !this.group.visible) return;
    const pos = this.points.geometry.getAttribute('position') as BufferAttribute;
    const size = this.points.geometry.getAttribute('aSize') as BufferAttribute;
    const tailPos = this.tails.geometry.getAttribute('position') as BufferAttribute;
    const tailCol = this.tails.geometry.getAttribute('color') as BufferAttribute;
    const P = pos.array as Float32Array;
    const S = size.array as Float32Array;
    const TP = tailPos.array as Float32Array;
    const TC = tailCol.array as Float32Array;
    const [cr, cg, cb] = hexToRgb(COMET_COLOR).toArray();
    let tails = 0;

    for (let k = 0; k < this.comets.length; k++) {
      const c = this.comets[k];
      const p = conicState(c.conic, jdTdb, this.tmp, this.tmpVel);
      this.helio[3 * k] = p.x;
      this.helio[3 * k + 1] = p.y;
      this.helio[3 * k + 2] = p.z;
      const xKm = p.x * AU_KM, yKm = p.y * AU_KM, zKm = p.z * AU_KM;
      P[3 * k] = xKm - origin.x;
      P[3 * k + 1] = yKm - origin.y;
      P[3 * k + 2] = zKm - origin.z;

      // Total magnitude with the real Δ term and a softened r term (as in the asteroid shader).
      const r = Math.max(p.length(), 1e-6);
      const delta = Math.max(Math.hypot(xKm - cameraWorld.x, yKm - cameraWorld.y, zKm - cameraWorld.z) / AU_KM, 1e-7);
      const m = (c.M1 ?? 15) + 5 * Math.log10(delta) + ((c.K1 ?? 10) / 2) * Math.log10(r);
      let a = Math.min(1, Math.max(0, (this.limitMag - m) / 6));
      a *= a;
      a *= Math.min(1, Math.max(0, 1 + 0.35 * Math.log10((30 * viewScaleKm) / (delta * AU_KM)))); // see asteroid shader
      this.alpha[k] = a < 0.004 ? 0 : a;
      S[k] = (2 + 3 * a) * this.pointScale;

      // Tail: the path the comet just travelled along its orbit, fading out, bent slightly away
      // from the Sun towards the tip (dust released earlier drifts outwards). Longer when closer
      // to the Sun and brighter.
      if (a > 0.03 && r < 5 && tails < MAX_TAILS) {
        const lenKm = Math.min(0.5, 0.12 / (r * r)) * AU_KM * Math.min(1, a * 2);
        const speedKmPerDay = Math.max(this.tmpVel.length() * AU_KM, 1);
        const spanDays = lenKm / speedKmPerDay;
        const ox = p.x / r, oy = p.y / r, oz = p.z / r; // anti-sunward unit vector
        const vo = tails * TAIL_SEGMENTS * 6;
        const co = tails * TAIL_SEGMENTS * 8;
        let px = P[3 * k], py = P[3 * k + 1], pz = P[3 * k + 2];
        let pa = a;
        for (let j = 1; j <= TAIL_SEGMENTS; j++) {
          const f = j / TAIL_SEGMENTS;
          const q = conicState(c.conic, jdTdb - spanDays * f, this.tmpTail);
          const bend = TAIL_BEND * lenKm * f * f;
          const x = q.x * AU_KM + ox * bend - origin.x;
          const y = q.y * AU_KM + oy * bend - origin.y;
          const z = q.z * AU_KM + oz * bend - origin.z;
          const na = a * (1 - f) * (1 - f);
          const o = vo + (j - 1) * 6;
          TP[o] = px;
          TP[o + 1] = py;
          TP[o + 2] = pz;
          TP[o + 3] = x;
          TP[o + 4] = y;
          TP[o + 5] = z;
          const oc = co + (j - 1) * 8;
          TC[oc] = cr * pa;
          TC[oc + 1] = cg * pa;
          TC[oc + 2] = cb * pa;
          TC[oc + 3] = pa;
          TC[oc + 4] = cr * na;
          TC[oc + 5] = cg * na;
          TC[oc + 6] = cb * na;
          TC[oc + 7] = na;
          px = x;
          py = y;
          pz = z;
          pa = na;
        }
        this.tailOwner[tails] = k;
        tails++;
      }
    }
    this.tailCount = tails;
    pos.needsUpdate = true;
    size.needsUpdate = true;
    (this.points.geometry.getAttribute('aAlpha') as BufferAttribute).needsUpdate = true;
    // Upload only the part of the tail buffers in use.
    const used = tails * TAIL_SEGMENTS * 2;
    tailPos.clearUpdateRanges();
    tailPos.addUpdateRange(0, used * 3);
    tailCol.clearUpdateRanges();
    tailCol.addUpdateRange(0, used * 4);
    tailPos.needsUpdate = true;
    tailCol.needsUpdate = true;
    this.tails.geometry.setDrawRange(0, used);
  }

  /** Heliocentric position (AU) and velocity (AU/day) of comet `k` at `jdTdb`. */
  state(k: number, jdTdb: number, pos: Vector3, vel: Vector3): void {
    conicState(this.comets[k].conic, jdTdb, pos, vel);
  }

  /** Screen-space pick among visible comets: nearest within `radiusPx`. */
  /**
   * The comet nearest to the pointer within `radiusPx`: either its nucleus or the bright first half
   * of its tail (the tail is what you see of a comet, so clicking it should pick the comet). Returns
   * its brightness (0–1) as well, so callers can favour prominent comets.
   */
  pick(camera: PerspectiveCamera, x: number, y: number, w: number, h: number, radiusPx = 8, isVisible?: (p: Vector3) => boolean): { index: number; distPx: number; alpha: number } | null {
    if (!this.points || !this.group.visible) return null;
    const P = (this.points.geometry.getAttribute('position') as BufferAttribute).array as Float32Array;
    const toPx = (v: Vector3): [number, number] | null => (v.project(camera).z > 1 ? null : [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h]);
    const dist = new Map<number, number>();
    for (let k = 0; k < this.comets.length; k++) {
      if (this.alpha[k] < 0.06) continue;
      const q = toPx(this.tmp.set(P[3 * k], P[3 * k + 1], P[3 * k + 2]));
      if (!q) continue;
      const d = Math.hypot(q[0] - x, q[1] - y);
      if (d <= radiusPx) dist.set(k, d);
    }
    if (this.tails) {
      const TP = (this.tails.geometry.getAttribute('position') as BufferAttribute).array as Float32Array;
      for (let t = 0; t < this.tailCount; t++) {
        const k = this.tailOwner[t];
        for (let j = 0; j < TAIL_SEGMENTS / 2; j++) {
          const o = (t * TAIL_SEGMENTS + j) * 6;
          const a = toPx(this.tmp.set(TP[o], TP[o + 1], TP[o + 2]));
          const b = toPx(this.tmp.set(TP[o + 3], TP[o + 4], TP[o + 5]));
          if (!a || !b) continue;
          // Slightly behind the nucleus in priority: +2 px.
          const d = segmentDistance(x, y, a[0], a[1], b[0], b[1]) + 2;
          if (d <= radiusPx && d < (dist.get(k) ?? Infinity)) dist.set(k, d);
        }
      }
    }
    let best: { index: number; distPx: number; alpha: number } | null = null;
    for (const [k, d] of dist) {
      if ((!best || d < best.distPx) && (!isVisible || isVisible(this.vis.set(P[3 * k], P[3 * k + 1], P[3 * k + 2]))))
        best = { index: k, distPx: d, alpha: this.alpha[k] };
    }
    return best;
  }

}

/** Distance in px from (px, py) to the segment (ax, ay)–(bx, by). */
function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

function hexToRgb(hex: string): Vector3 {
  const v = parseInt(hex.slice(1), 16);
  return new Vector3(((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255);
}
