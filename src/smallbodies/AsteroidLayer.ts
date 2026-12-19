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
  type WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { AU_KM } from '../math/constants';
import type { KeplerElements } from '../math/kepler';
import { asteroidFragment, asteroidPickFragment, asteroidPickVertex, asteroidVertex } from './asteroidShaders';
import { normalizeName } from '../ui/fuzzy';
import { CLASS_CODES, CLASS_GROUPS, decodeH } from './classes';
import { COMPOSITIONS, hexRgb, OUTER_COLOR } from './composition';
import { fetchBytes, fetchJson, fetchText } from '../util/fetchData';

export interface AsteroidManifest {
  version: number;
  source: string;
  generated: string;
  epochJdTdb: number;
  count: number;
  classes: { code: string; count: number }[];
  chunks: { file: string; names: string; count: number; start: number; maxH: number | null }[];
}

export interface AsteroidInfo {
  name: string;
  H: number | null;
  diameterKm: number | null;
  neo: boolean;
  pha: boolean;
  /** Geometric albedo, where measured. */
  albedo: number | null;
  /** Spectral type with its taxonomy, e.g. "Sk (Bus)", where measured. */
  spectralType: string | null;
  /** Composition code (see composition.ts); 0 = not measured. */
  composition: number;
}

interface Chunk {
  file: string;
  start: number;
  count: number;
  /** Largest H in this chunk (chunks are sorted by H, brightest first). */
  maxH: number;
  namesFile: string;
  /** Set once the orbit data has been downloaded. */
  data?: ChunkData;
  loading?: Promise<void>;
  names?: string[];
  normalized?: string[];
}

interface ChunkData {
  semi: Float32Array; // a (AU)
  quant: Uint16Array; // e, i, node, peri (see decode in elements())
  mean: Uint16Array; // M at epoch
  meta: Uint8Array; // H code, class
  points: Points;
  pickMaterial: ShaderMaterial;
}

const TWO_PI = 2 * Math.PI;

const J2000_JD = 2451545.0;
const PICK_SIZE = 9;

/**
 * Streams the asteroid catalog in brightness order and draws it as GPU-propagated points.
 * The orbit data also stays on the CPU so a selected object can be propagated in float64.
 */
export class AsteroidLayer {
  readonly group = new Group();
  manifest: AsteroidManifest | null = null;
  loaded = 0;
  error: string | null = null;

  private chunks: Chunk[] = [];
  private maxH = 99;
  private readonly date = new Date();
  private dtDays = 0;
  private readonly uniforms = {
    uDt: { value: 0 },
    uOriginHi: { value: new Vector3() },
    uOriginLo: { value: new Vector3() },
    uKmPerAu: { value: AU_KM },
    uClassColor: { value: Array.from({ length: 16 }, () => new Vector4(1, 1, 1, 1)) },
    uColorMode: { value: 1 },
    uCompColor: { value: [new Vector3(0.7, 0.7, 0.7), ...COMPOSITIONS.map((c) => new Vector3(...hexRgb(c.color)))] },
    uOuterColor: { value: new Vector3(...hexRgb(OUTER_COLOR)) },
    uMaxH: { value: 99 },
    uPointScale: { value: 1 },
    uLimitMag: { value: 25.5 },
    uViewScaleKm: { value: AU_KM },
  };
  private readonly material: ShaderMaterial;
  private readonly groupVisible = new Map<string, boolean>(CLASS_GROUPS.map((g) => [g.id, true]));
  private readonly pickTarget = new WebGLRenderTarget(PICK_SIZE, PICK_SIZE);
  private readonly pickBuffer = new Uint8Array(PICK_SIZE * PICK_SIZE * 4);
  private namesPromise: Promise<void> | null = null;

  constructor(
    private readonly baseUrl: string,
    pixelRatio: number,
  ) {
    this.uniforms.uPointScale.value = pixelRatio;
    this.material = new ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: asteroidVertex,
      fragmentShader: asteroidFragment,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    this.refreshClassColors();
  }

  get epochJd(): number {
    return this.manifest?.epochJdTdb ?? 0;
  }

  get total(): number {
    return this.manifest?.count ?? 0;
  }

  /** Days since the catalog epoch for the current frame. */
  get dt(): number {
    return this.dtDays;
  }

  /** Number of objects in chunks needed for the current size limit (what `loaded` is heading to). */
  get wanted(): number {
    return this.chunks.filter((_, k) => this.needs(k)).reduce((n, c) => n + c.count, 0);
  }

  /**
   * Fetch the manifest, then the orbit chunks needed for the current size limit, in order
   * (brightest first). Raising the limit later with setMaxH() loads more.
   */
  async load(): Promise<void> {
    try {
      this.manifest = await fetchJson<AsteroidManifest>(`${this.baseUrl}/manifest.json`);
      if (this.manifest.version !== 2) throw new Error(`unsupported catalog version ${this.manifest.version}`);
      this.chunks = this.manifest.chunks.map((c) => ({
        file: c.file,
        start: c.start,
        count: c.count,
        maxH: c.maxH ?? 99,
        namesFile: c.names,
      }));
      await this.loadNeeded();
    } catch (err) {
      this.error = 'Asteroid catalog not found. Run: npm run data:asteroids';
      console.warn('[asteroids]', err);
    }
  }

  /** A chunk is needed if it holds any object with H ≤ the size limit (chunk k starts after chunk k−1's max H). */
  private needs(k: number): boolean {
    return k === 0 || this.chunks[k - 1].maxH < this.maxH;
  }

  private async loadNeeded(): Promise<void> {
    for (let k = 0; k < this.chunks.length; k++) {
      if (this.needs(k)) await this.loadChunk(this.chunks[k]);
    }
  }

  private loadChunk(chunk: Chunk): Promise<void> {
    chunk.loading ??= fetchBytes(`${this.baseUrl}/${chunk.file}`)
      .then((buf) => this.addChunk(chunk, buf))
      .catch((err) => {
        chunk.loading = undefined;
        console.warn('[asteroids] chunk', chunk.file, err);
      });
    return chunk.loading;
  }

  /** Make sure the orbit chunk holding `index` is loaded (e.g. for a search result beyond the size limit). */
  async ensureLoaded(index: number): Promise<boolean> {
    const chunk = this.chunks.find((c) => index >= c.start && index < c.start + c.count);
    if (!chunk) return false;
    await this.loadChunk(chunk);
    return !!chunk.data;
  }

  private addChunk(chunk: Chunk, buf: ArrayBuffer): void {
    const magic = new TextDecoder().decode(new Uint8Array(buf, 0, 4));
    if (magic !== 'SSB2') throw new Error(`bad chunk magic ${magic}`);
    const count = new DataView(buf).getUint32(4, true);
    const semi = new Float32Array(buf, 8, count);
    const quant = new Uint16Array(buf, 8 + count * 4, count * 4);
    const mean = new Uint16Array(buf, 8 + count * 12, count);
    const meta = new Uint8Array(buf, 8 + count * 14, count * 2);
    const start = chunk.start;

    const geometry = new BufferGeometry();
    geometry.setAttribute('aSemi', new BufferAttribute(semi, 1));
    geometry.setAttribute('aQuant', new BufferAttribute(quant, 4, true)); // normalized: q / 65535
    geometry.setAttribute('aMean', new BufferAttribute(mean, 1, true));
    geometry.setAttribute('aMeta', new BufferAttribute(meta, 2));
    geometry.setDrawRange(0, count);
    geometry.boundingSphere = new Sphere(new Vector3(), 1e12); // positions are computed on the GPU

    const points = new Points(geometry, this.material);
    points.frustumCulled = false; // positions are computed on the GPU
    points.renderOrder = 1;
    this.group.add(points);

    const pickMaterial = new ShaderMaterial({
      uniforms: { ...this.uniforms, uChunkStart: { value: start } },
      vertexShader: asteroidPickVertex,
      fragmentShader: asteroidPickFragment,
    });
    chunk.data = { semi, quant, mean, meta, points, pickMaterial };
    this.loaded += count;
  }

  /** Per-frame: set the catalog time offset. Call before positions are queried. */
  setTime(timeMs: number): void {
    this.date.setTime(timeMs);
    const jdTt = Astronomy.MakeTime(this.date).tt + J2000_JD; // TT ≈ TDB to within 2 ms
    this.dtDays = this.manifest ? jdTt - this.manifest.epochJdTdb : 0;
    this.uniforms.uDt.value = this.dtDays;
  }

  /**
   * Per-frame: set the floating origin (world km) and the view scale (camera distance to the
   * focused target, km), which drives the background fade.
   */
  setOrigin(originKm: Vector3, viewScaleKm: number): void {
    this.uniforms.uViewScaleKm.value = viewScaleKm;
    for (const axis of ['x', 'y', 'z'] as const) {
      const v = originKm[axis] / AU_KM;
      const hi = Math.fround(v);
      this.uniforms.uOriginHi.value[axis] = hi;
      this.uniforms.uOriginLo.value[axis] = v - hi;
    }
  }

  setGroupVisible(groupId: string, visible: boolean): void {
    this.groupVisible.set(groupId, visible);
    this.refreshClassColors();
  }

  isGroupVisible(groupId: string): boolean {
    return this.groupVisible.get(groupId) ?? true;
  }

  /** Display limiting magnitude: higher shows more (fainter / more distant) objects. */
  /** Colour points by orbit class (legend colours) or by composition. */
  setColorMode(mode: 'class' | 'composition'): void {
    this.uniforms.uColorMode.value = mode === 'composition' ? 1 : 0;
  }

  setLimitMag(m: number): void {
    this.uniforms.uLimitMag.value = m;
  }

  /** Size limit: only objects with absolute magnitude H ≤ h are drawn (and downloaded). */
  setMaxH(h: number): void {
    this.maxH = h;
    this.uniforms.uMaxH.value = h;
    if (this.manifest) void this.loadNeeded();
  }

  private refreshClassColors(): void {
    CLASS_CODES.forEach((code, idx) => {
      const g = CLASS_GROUPS.find((gr) => gr.codes.includes(code))!;
      const c = new Color().setStyle(g.color, 'srgb-linear'); // raw sRGB values; shader does no conversion
      this.uniforms.uClassColor.value[idx].set(c.r, c.g, c.b, this.groupVisible.get(g.id) ? 1 : 0);
    });
  }

  // --- Per-object access -----------------------------------------------------------------

  private locate(index: number): { chunk: Chunk; local: number } | null {
    for (const chunk of this.chunks) {
      if (index >= chunk.start && index < chunk.start + chunk.count) return { chunk, local: index - chunk.start };
    }
    return null;
  }

  elements(index: number): KeplerElements | null {
    const loc = this.locate(index);
    const d = loc?.chunk.data;
    if (!loc || !d) return null;
    return decodeElements(d.semi, d.quant, d.mean, loc.local);
  }

  classIndex(index: number): number {
    const loc = this.locate(index);
    return loc?.chunk.data ? loc.chunk.data.meta[loc.local * 2 + 1] & 15 : 0;
  }

  /** Name and physical data; downloads the chunk's name table on first use. */
  async info(index: number): Promise<AsteroidInfo | null> {
    const loc = this.locate(index);
    if (!loc) return null;
    const names = await this.loadNames(loc.chunk);
    const [name, h, d, flags = '', albedo = '', spec = ''] = (names[loc.local] ?? '').split('\t');
    return {
      name: name || `#${index}`,
      H: h ? Number(h) : loc.chunk.data ? decodeH(loc.chunk.data.meta[loc.local * 2]) : null,
      diameterKm: d ? Number(d) : null,
      neo: flags.includes('N'),
      pha: flags.includes('P'),
      albedo: albedo ? Number(albedo) : null,
      spectralType: spec || null,
      composition: loc.chunk.data ? loc.chunk.data.meta[loc.local * 2 + 1] >> 4 : 0,
    };
  }

  private async loadNames(chunk: Chunk): Promise<string[]> {
    if (!chunk.names) {
      const text = await fetchText(`${this.baseUrl}/${chunk.namesFile}`);
      chunk.names = text.split('\n');
      normalizeChunk(chunk);
    }
    return chunk.names;
  }

  /**
   * Catalog index of the first object whose name satisfies `match`, loading name tables one
   * chunk at a time (brightest first, so well-known objects resolve after a small download).
   */
  async findIndex(match: (name: string) => boolean): Promise<number | null> {
    for (const chunk of this.chunks) {
      const names = await this.loadNames(chunk);
      for (let i = 0; i < chunk.count; i++) {
        const line = names[i];
        const tab = line.indexOf('\t');
        if (match(tab >= 0 ? line.slice(0, tab) : line)) return chunk.start + i;
      }
    }
    return null;
  }

  /** Download all name tables (for search), independent of which orbit chunks are loaded. */
  loadAllNames(): Promise<void> {
    if (!this.manifest) return Promise.resolve();
    this.namesPromise ??= Promise.all(this.chunks.map((c) => this.loadNames(c))).then(() => undefined);
    return this.namesPromise;
  }

  /**
   * Search loaded names (call loadAllNames() first). `q` must be normalized (see ui/fuzzy). Uses
   * the fast tiers only (exact / prefix / word / substring) since there are 1.6M names; brighter
   * objects come first within a tier.
   */
  search(q: string, limit: number, score: (q: string, name: string) => number): { index: number; name: string; score: number }[] {
    if (!q) return [];
    const best: { index: number; name: string; score: number }[] = [];
    let floor = 0;
    for (const chunk of this.chunks) {
      if (!chunk.names) continue;
      const norm = chunk.normalized ?? normalizeChunk(chunk);
      for (let i = 0; i < chunk.count; i++) {
        const n = norm[i];
        if (!n.includes(q[0])) continue;
        const sc = score(q, n);
        if (sc <= floor) continue;
        const line = chunk.names[i];
        const tab = line.indexOf('\t');
        best.push({ index: chunk.start + i, name: tab >= 0 ? line.slice(0, tab) : line, score: sc });
        if (best.length > limit * 4) {
          best.sort((a, b) => b.score - a.score);
          best.length = limit;
          floor = best[best.length - 1].score;
        }
      }
    }
    return best.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /**
   * GPU picking: render the points with ID colours into a 9×9 target around the cursor and
   * return the global index of the hit closest to the centre, or null.
   */
  pick(renderer: WebGLRenderer, camera: PerspectiveCamera, x: number, y: number): { index: number; distPx: number } | null {
    const loaded = this.chunks.filter((c) => c.data);
    if (loaded.length === 0) return null;
    const w = renderer.domElement.clientWidth;
    const h = renderer.domElement.clientHeight;
    const half = Math.floor(PICK_SIZE / 2);
    camera.setViewOffset(w, h, x - half, y - half, PICK_SIZE, PICK_SIZE);

    const prevTarget = renderer.getRenderTarget();
    const prevAlpha = renderer.getClearAlpha();
    const prevColor = renderer.getClearColor(new Color());
    for (const c of loaded) c.data!.points.material = c.data!.pickMaterial;
    renderer.setRenderTarget(this.pickTarget);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(this.group, camera);
    renderer.readRenderTargetPixels(this.pickTarget, 0, 0, PICK_SIZE, PICK_SIZE, this.pickBuffer);
    for (const c of loaded) c.data!.points.material = this.material;
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevColor, prevAlpha);
    camera.clearViewOffset();

    let best: { index: number; distPx: number } | null = null;
    let bestD = Infinity;
    for (let py = 0; py < PICK_SIZE; py++) {
      for (let px = 0; px < PICK_SIZE; px++) {
        const o = (py * PICK_SIZE + px) * 4;
        const id = this.pickBuffer[o] | (this.pickBuffer[o + 1] << 8) | (this.pickBuffer[o + 2] << 16);
        if (id === 0) continue;
        const d = (px - half) ** 2 + (py - half) ** 2;
        if (d < bestD) {
          bestD = d;
          best = { index: id - 1, distPx: Math.sqrt(d) };
        }
      }
    }
    return best;
  }
}

/** Decode one object's quantised elements (format SSB2, see tools/build_asteroids.py). */
export function decodeElements(semi: Float32Array, quant: Uint16Array, mean: Uint16Array, k: number): KeplerElements {
  const q = k * 4;
  return {
    a: semi[k],
    e: quant[q] / 65535,
    i: (quant[q + 1] / 65535) * Math.PI,
    node: (quant[q + 2] / 65536) * TWO_PI,
    peri: (quant[q + 3] / 65536) * TWO_PI,
    m0: (mean[k] / 65536) * TWO_PI,
  };
}

/** Pre-normalized names for search (done once, when a name table loads). */
function normalizeChunk(chunk: Chunk): string[] {
  chunk.normalized ??= (chunk.names ?? []).map((line) => {
    const tab = line.indexOf('\t');
    return normalizeName(tab >= 0 ? line.slice(0, tab) : line);
  });
  return chunk.normalized;
}
