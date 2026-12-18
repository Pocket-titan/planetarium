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

/**
 * ~4k comets, propagated on the CPU every frame (all conic types), drawn as points with a simple
 * anti-sunward tail when close to the Sun. Positions are subtracted from the floating origin in
 * float64 before upload, so they're precise at any zoom.
 */
export class CometLayer {
  readonly group = new Group();
  comets: Comet[] = [];
  error: string | null = null;
  /** Heliocentric positions (AU) for the current frame. */
  private helio = new Float64Array(0);
  private alpha = new Float32Array(0);
  private points: Points | null = null;
  private tails: LineSegments | null = null;
  private limitMag = 25.5;
  private readonly tmp = new Vector3();
  private readonly tmpVel = new Vector3();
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
      const res = await fetch(this.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data: [string, number, number, number, number, number, number, number | null, number | null, string][] };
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
    tg.setAttribute('position', new BufferAttribute(new Float32Array(n * 6), 3));
    tg.setAttribute('color', new BufferAttribute(new Float32Array(n * 8), 4));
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

      // Tail: trails behind the comet, swept away from the Sun — like a dust tail, which lies
      // between the anti-sunward direction and the reverse of the comet's motion. Longer when
      // closer to the Sun and brighter.
      if (a > 0.03 && r < 5) {
        const lenKm = Math.min(0.5, 0.12 / (r * r)) * AU_KM * Math.min(1, a * 2);
        const v = this.tmpVel;
        const vl = v.length() || 1;
        let ux = -v.x / vl + (0.5 * p.x) / r, uy = -v.y / vl + (0.5 * p.y) / r, uz = -v.z / vl + (0.5 * p.z) / r;
        const ul = Math.hypot(ux, uy, uz) || 1;
        ux /= ul;
        uy /= ul;
        uz /= ul;
        const o = tails * 6;
        TP[o] = P[3 * k];
        TP[o + 1] = P[3 * k + 1];
        TP[o + 2] = P[3 * k + 2];
        TP[o + 3] = P[3 * k] + ux * lenKm;
        TP[o + 4] = P[3 * k + 1] + uy * lenKm;
        TP[o + 5] = P[3 * k + 2] + uz * lenKm;
        const oc = tails * 8;
        TC.set([cr * a, cg * a, cb * a, a, 0, 0, 0, 0], oc);
        tails++;
      }
    }
    pos.needsUpdate = true;
    size.needsUpdate = true;
    (this.points.geometry.getAttribute('aAlpha') as BufferAttribute).needsUpdate = true;
    tailPos.needsUpdate = true;
    tailCol.needsUpdate = true;
    this.tails.geometry.setDrawRange(0, tails * 2);
  }

  /** Heliocentric position (AU) and velocity (AU/day) of comet `k` at `jdTdb`. */
  state(k: number, jdTdb: number, pos: Vector3, vel: Vector3): void {
    conicState(this.comets[k].conic, jdTdb, pos, vel);
  }

  /** Screen-space pick among visible comets: nearest within `radiusPx`. */
  pick(camera: PerspectiveCamera, x: number, y: number, w: number, h: number, radiusPx = 8): { index: number; distPx: number } | null {
    if (!this.points || !this.group.visible) return null;
    const P = (this.points.geometry.getAttribute('position') as BufferAttribute).array as Float32Array;
    let best: { index: number; distPx: number } | null = null;
    for (let k = 0; k < this.comets.length; k++) {
      if (this.alpha[k] < 0.06) continue;
      this.tmp.set(P[3 * k], P[3 * k + 1], P[3 * k + 2]).project(camera);
      if (this.tmp.z > 1) continue;
      const d = Math.hypot(((this.tmp.x + 1) / 2) * w - x, ((1 - this.tmp.y) / 2) * h - y);
      if (d <= radiusPx && (!best || d < best.distPx)) best = { index: k, distPx: d };
    }
    return best;
  }
}

function hexToRgb(hex: string): Vector3 {
  const v = parseInt(hex.slice(1), 16);
  return new Vector3(((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255);
}
