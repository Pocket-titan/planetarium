import * as Astronomy from 'astronomy-engine';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  type PerspectiveCamera,
  Points,
  ShaderMaterial,
  Sphere,
  Vector3,
  Vector4,
} from 'three';
import type { OMMJsonObject, SatRec } from 'satellite.js';
import { buildSatrec, propagateSafe, windowDaysOf } from './propagate';
import { SAT_CATEGORIES, SAT_CATEGORY_INDEX, type SatCategoryId } from './categories';
import { SatelliteHistory, weekOf } from './history';
import { HIDDEN, type WorkerRequest, type WorkerResponse } from './protocol';
import { fetchJson } from '../util/fetchData';

export interface SatelliteRecord extends OMMJsonObject {
  cat: SatCategoryId;
  launch?: string | null;
  decay?: string | null;
  owner?: string | null;
  type?: string | null;
}

interface Catalog {
  generated: string;
  source: string;
  medianEpoch: string | null;
  categories: { id: SatCategoryId; name: string; count: number }[];
  objects: SatelliteRecord[];
}

const UNIX_EPOCH_JD = 2440587.5;
/** Linear extrapolation between worker updates is only trusted for this many simulated seconds. */
const MAX_EXTRAPOLATION_S = 120;

export const msToJdUtc = (ms: number) => ms / 86_400_000 + UNIX_EPOCH_JD;

const vertex = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>
  attribute vec3 aVel;
  attribute float aCat;
  uniform float uExtrapS;
  uniform vec4 uCatColor[16];
  uniform float uPointScale;
  varying vec4 vColor;
  void main() {
    vec4 col = uCatColor[int(aCat + 0.5)];
    if (position.x > 1e29 || col.a < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
    vec4 mv = modelViewMatrix * vec4(position + aVel * uExtrapS, 1.0);
    // Fade out as the camera moves away from Earth, so the swarm doesn't become one bright blob.
    float alpha = clamp(4.0e5 / -mv.z, 0.0, 1.0);
    if (alpha < 0.02) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
    gl_Position = projectionMatrix * mv;
    gl_PointSize = (aCat < 0.5 ? 4.0 : 2.0) * uPointScale; // stations stand out
    vColor = vec4(col.rgb, alpha * 0.9);
    #include <logdepthbuf_vertex>
  }
`;

const fragment = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  varying vec4 vColor;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = dot(c, c);
    if (d > 0.25) discard;
    float a = vColor.a * (1.0 - smoothstep(0.1, 0.25, d));
    gl_FragColor = vec4(vColor.rgb * a, a);
    #include <logdepthbuf_fragment>
  }
`;

/**
 * Artificial satellites from CelesTrak GP data. SGP4 runs in a pool of Web Workers; the main
 * thread renders the latest batch, extrapolating linearly (in the vertex shader) for the short
 * time between batches. Positions are Earth-centred, and the Points object sits at
 * (Earth − origin), so precision near Earth is excellent.
 */
export class SatelliteLayer {
  readonly group = new Group();
  catalog: Catalog | null = null;
  error: string | null = null;
  ready = false;

  private workers: { worker: Worker; start: number; count: number }[] = [];
  private points: Points | null = null;
  private posAttr: BufferAttribute | null = null;
  private velAttr: BufferAttribute | null = null;
  private requestId = 0;
  private pending = 0;
  private pendingMs = 0;
  private computedMs: number | null = null;
  private readonly visible = new Map<string, boolean>(SAT_CATEGORIES.map((c) => [c.id, true]));
  private readonly uniforms = {
    uExtrapS: { value: 0 },
    uCatColor: { value: Array.from({ length: 16 }, () => new Vector4(1, 1, 1, 1)) },
    uPointScale: { value: 1 },
  };
  private readonly satrecCache = new Map<number, { omm: OMMJsonObject; rec: SatRec | null; free?: SatRec | null } | null>();
  private launchJd = new Float64Array(0);
  private decayJd = new Float64Array(0);
  /** Historical element sets (weekly snapshots), used far from the catalog's own epoch. */
  private readonly history: SatelliteHistory;
  private indexOfNorad = new Map<number, number>();
  private catalogEpochJd = NaN;
  /** Week whose element sets are in use (null: the catalog's own), and its sets by catalog index. */
  private activeWeek: number | null = null;
  private overrides: Map<number, OMMJsonObject> | null = null;
  private wantedWeek: number | null = null;
  private wantedSince = 0;
  private readonly tmp = new Vector3();
  private readonly tmp2 = new Vector3();

  constructor(
    private readonly url: string,
    pixelRatio: number,
  ) {
    this.history = new SatelliteHistory(url.replace(/[^/]*$/, 'history/'));
    this.uniforms.uPointScale.value = pixelRatio;
    this.refreshColors();
  }

  get count(): number {
    return this.catalog?.objects.length ?? 0;
  }

  /** Time (ms) of the batch currently displayed, or null before the first batch. */
  get displayedMs(): number | null {
    return this.computedMs;
  }

  async load(): Promise<void> {
    try {
      this.catalog = await fetchJson<Catalog>(this.url);
    } catch (err) {
      this.error = 'Satellite catalog not found. Run: npm run data:satellites';
      console.warn('[satellites]', err);
      return;
    }
    const objs = this.catalog.objects;
    const n = objs.length;
    this.indexOfNorad = new Map(objs.map((o, i) => [Number(o.NORAD_CAT_ID), i]));
    if (this.catalog.medianEpoch) this.catalogEpochJd = msToJdUtc(Date.parse(`${this.catalog.medianEpoch}Z`));
    void this.history.load();

    const geometry = new BufferGeometry();
    const pos = new Float32Array(n * 3).fill(HIDDEN);
    this.posAttr = new BufferAttribute(pos, 3);
    this.velAttr = new BufferAttribute(new Float32Array(n * 3), 3);
    geometry.setAttribute('position', this.posAttr);
    geometry.setAttribute('aVel', this.velAttr);
    // Positions are GPU-side / sentinel-filled; give three.js a fixed bound instead of computing one.
    geometry.boundingSphere = new Sphere(new Vector3(), 1e6);
    geometry.setAttribute('aCat', new BufferAttribute(new Uint8Array(objs.map((o) => SAT_CATEGORY_INDEX[o.cat] ?? 8)), 1));
    this.points = new Points(
      geometry,
      new ShaderMaterial({
        uniforms: this.uniforms,
        vertexShader: vertex,
        fragmentShader: fragment,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
      }),
    );
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
    this.group.add(this.points);

    const launchJd = new Float64Array(objs.map((o) => (o.launch ? Date.parse(`${o.launch}T00:00:00Z`) / 86_400_000 + UNIX_EPOCH_JD : -Infinity)));
    const decayJd = new Float64Array(objs.map((o) => (o.decay ? Date.parse(`${o.decay}T00:00:00Z`) / 86_400_000 + UNIX_EPOCH_JD : Infinity)));
    this.launchJd = launchJd;
    this.decayJd = decayJd;

    const nWorkers = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
    const per = Math.ceil(n / nWorkers);
    let readyCount = 0;
    await new Promise<void>((resolve) => {
      for (let w = 0; w < nWorkers; w++) {
        const start = w * per;
        const count = Math.max(0, Math.min(per, n - start));
        const worker = new Worker(new URL('./sgp4.worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
          const msg = ev.data;
          if (msg.type === 'ready') {
            if (++readyCount === nWorkers) resolve();
          } else this.onResult(start, msg);
        };
        const init: WorkerRequest = {
          type: 'init',
          omms: objs.slice(start, start + count),
          launchJd: launchJd.slice(start, start + count),
          decayJd: decayJd.slice(start, start + count),
        };
        worker.postMessage(init);
        this.workers.push({ worker, start, count });
      }
    });
    this.ready = true;
  }

  private onResult(start: number, msg: Extract<WorkerResponse, { type: 'result' }>): void {
    if (msg.id !== this.requestId || !this.posAttr || !this.velAttr) return;
    (this.posAttr.array as Float32Array).set(msg.pos, start * 3);
    (this.velAttr.array as Float32Array).set(msg.vel, start * 3);
    if (--this.pending === 0) {
      this.posAttr.needsUpdate = true;
      this.velAttr.needsUpdate = true;
      this.computedMs = this.pendingMs;
    }
  }

  /**
   * Per frame: position the layer at Earth, update extrapolation, and request a new batch when
   * the previous one has arrived.
   */
  update(timeMs: number, earthMinusOrigin: Vector3): void {
    if (!this.points || !this.group.visible) return;
    this.points.position.copy(earthMinusOrigin);
    if (this.ready) this.chooseElements(timeMs);
    if (this.ready && this.pending === 0) this.request(timeMs);
    const dtS = this.computedMs === null ? 0 : (timeMs - this.computedMs) / 1000;
    this.uniforms.uExtrapS.value = Math.abs(dtS) <= MAX_EXTRAPOLATION_S ? dtS : 0;
  }

  /**
   * Near the catalog's epoch its own element sets are best; further away, the historical snapshot
   * for the displayed week (fetched once the time has settled on it for a moment, so scrubbing
   * through years doesn't download every week on the way).
   */
  private chooseElements(timeMs: number): void {
    const jd = msToJdUtc(timeMs);
    const m = this.history.manifest;
    let want: number | null = null;
    if (m && !(Math.abs(jd - this.catalogEpochJd) <= 3.5)) {
      const w = weekOf(jd, m.j0);
      if (this.history.has(w)) want = w;
    }
    if (want === this.activeWeek) return;
    const snap = want === null ? null : this.history.cached(want);
    if (want === null || snap) {
      this.applyElements(want, snap);
      return;
    }
    const now = performance.now();
    if (want !== this.wantedWeek) {
      this.wantedWeek = want;
      this.wantedSince = now;
    } else if (now - this.wantedSince > 150) void this.history.fetch(want, this.indexOfNorad);
  }

  private applyElements(week: number | null, snap: Map<number, OMMJsonObject> | null): void {
    this.activeWeek = week;
    this.overrides = snap;
    this.satrecCache.clear();
    for (const w of this.workers) {
      const omms = Array.from({ length: w.count }, (_, i) => snap?.get(w.start + i) ?? null);
      w.worker.postMessage({ type: 'elements', omms } satisfies WorkerRequest);
    }
  }

  /** The element set in use for an object: its historical one for the displayed week, else the catalog's. */
  elements(index: number): { epoch: string; meanMotion: number; historical: boolean } | null {
    const h = this.overrides?.get(index);
    if (h) return { epoch: String(h.EPOCH), meanMotion: Number(h.MEAN_MOTION), historical: true };
    const o = this.record(index);
    return o ? { epoch: o.EPOCH, meanMotion: Number(o.MEAN_MOTION), historical: false } : null;
  }

  private request(timeMs: number): void {
    this.requestId++;
    this.pending = this.workers.length;
    this.pendingMs = timeMs;
    const rot = temeToEcliptic(timeMs).flat();
    for (const w of this.workers) {
      const msg: WorkerRequest = { type: 'propagate', id: this.requestId, jdUtc: msToJdUtc(timeMs), rot };
      w.worker.postMessage(msg);
    }
  }

  setVisible(v: boolean): void {
    this.group.visible = v;
  }

  setCategoryVisible(id: string, v: boolean): void {
    this.visible.set(id, v);
    this.refreshColors();
  }

  private refreshColors(): void {
    SAT_CATEGORIES.forEach((c, i) => {
      const col = new Color().setStyle(c.color, 'srgb-linear');
      this.uniforms.uCatColor.value[i].set(col.r, col.g, col.b, this.visible.get(c.id) ? 1 : 0);
    });
  }

  record(index: number): SatelliteRecord | null {
    return this.catalog?.objects[index] ?? null;
  }

  private satrecEntry(index: number) {
    let entry = this.satrecCache.get(index);
    if (entry === undefined) {
      const o = this.overrides?.get(index) ?? this.record(index);
      entry = o ? { omm: o, rec: buildSatrec(o) } : null;
      this.satrecCache.set(index, entry);
    }
    return entry;
  }

  /** Days from the current element epoch within which SGP4 is trusted as published. */
  windowDays(index: number): number {
    const rec = this.satrecEntry(index)?.rec;
    return rec ? windowDaysOf(rec) : Infinity;
  }

  /**
   * Exact SGP4 state on the main thread (for the selected object): Earth-centred J2000
   * ecliptic, km and km/s. Returns false before launch, after decay or if SGP4 gives no plausible
   * position. Beyond the validity window the drag-free orbit is used, as in the worker.
   */
  stateOf(index: number, timeMs: number, pos: Vector3, vel: Vector3, rot = temeToEcliptic(timeMs)): boolean {
    const entry = this.satrecEntry(index);
    if (!entry?.rec) return false;
    const e = entry;
    const jd = msToJdUtc(timeMs);
    if (jd < (this.launchJd[index] ?? -Infinity) || jd > (this.decayJd[index] ?? Infinity)) return false;
    const pv = propagateSafe(e.rec!, () => (e.free === undefined ? (e.free = buildSatrec(e.omm, true)) : e.free), jd);
    if (!pv) return false;
    applyRot(rot, pv.position, pos);
    applyRot(rot, pv.velocity, vel);
    return true;
  }

  /** Orbital period in minutes from the mean motion (rev/day). */
  periodMinutes(index: number): number {
    const e = this.elements(index);
    return e ? 1440 / e.meanMotion : 90;
  }

  /** Screen-space pick among drawn satellites: nearest within `radiusPx`. */
  /** Screen-space pick: nearest within `radiusPx` among objects `isVisible` accepts (scene position, camera at the origin). */
  pick(camera: PerspectiveCamera, x: number, y: number, w: number, h: number, radiusPx = 7, isVisible?: (p: Vector3) => boolean): { index: number; distPx: number } | null {
    if (!this.points || !this.posAttr || !this.group.visible || !this.catalog) return null;
    const P = this.posAttr.array as Float32Array;
    const V = (this.velAttr!.array as Float32Array);
    const ex = this.uniforms.uExtrapS.value;
    const base = this.points.position;
    let best: { index: number; distPx: number } | null = null;
    for (let i = 0; i < this.catalog.objects.length; i++) {
      if (P[3 * i] > 1e29 || !this.visible.get(this.catalog.objects[i].cat)) continue;
      this.tmp.set(base.x + P[3 * i] + V[3 * i] * ex, base.y + P[3 * i + 1] + V[3 * i + 1] * ex, base.z + P[3 * i + 2] + V[3 * i + 2] * ex);
      const dist = this.tmp.distanceTo(camera.position);
      if (4e5 / dist < 0.1) continue; // faded out in the shader
      this.tmp2.copy(this.tmp);
      this.tmp.project(camera);
      if (this.tmp.z > 1) continue;
      const d = Math.hypot(((this.tmp.x + 1) / 2) * w - x, ((1 - this.tmp.y) / 2) * h - y);
      if (d <= radiusPx && (!best || d < best.distPx) && (!isVisible || isVisible(this.tmp2))) best = { index: i, distPx: d };
    }
    return best;
  }

}

/** Rotation TEME (≈ true equator of date) → J2000 mean ecliptic, as astronomy-engine rot[i][j]. */
export function temeToEcliptic(timeMs: number): number[][] {
  const t = new Date(timeMs);
  return Astronomy.CombineRotation(Astronomy.Rotation_EQD_EQJ(t), Astronomy.Rotation_EQJ_ECL()).rot;
}

function applyRot(rot: number[][], v: { x: number; y: number; z: number }, out: Vector3): void {
  out.set(
    rot[0][0] * v.x + rot[1][0] * v.y + rot[2][0] * v.z,
    rot[0][1] * v.x + rot[1][1] * v.y + rot[2][1] * v.z,
    rot[0][2] * v.x + rot[1][2] * v.y + rot[2][2] * v.z,
  );
}
