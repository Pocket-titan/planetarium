import * as Astronomy from 'astronomy-engine';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  InterleavedBuffer,
  InterleavedBufferAttribute,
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
}

interface Chunk {
  start: number;
  count: number;
  orbits: Float32Array;
  meta: Uint8Array;
  points: Points;
  pickMaterial: ShaderMaterial;
  namesFile: string;
  names?: string[];
  normalized?: string[];
}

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

  private readonly chunks: Chunk[] = [];
  private readonly date = new Date();
  private dtDays = 0;
  private readonly uniforms = {
    uDt: { value: 0 },
    uOriginHi: { value: new Vector3() },
    uOriginLo: { value: new Vector3() },
    uKmPerAu: { value: AU_KM },
    uClassColor: { value: Array.from({ length: 16 }, () => new Vector4(1, 1, 1, 1)) },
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

  /** Fetch the manifest, then every chunk in order (brightest first). */
  async load(onChunk?: () => void): Promise<void> {
    try {
      const res = await fetch(`${this.baseUrl}/manifest.json`);
      if (!res.ok) throw new Error(`manifest: HTTP ${res.status}`);
      this.manifest = (await res.json()) as AsteroidManifest;
      for (const c of this.manifest.chunks) {
        const buf = await (await fetch(`${this.baseUrl}/${c.file}`)).arrayBuffer();
        this.addChunk(buf, c.start, c.names);
        onChunk?.();
      }
    } catch (err) {
      this.error = 'Asteroid catalog not found. Run: npm run data:asteroids';
      console.warn('[asteroids]', err);
    }
  }

  private addChunk(buf: ArrayBuffer, start: number, namesFile: string): void {
    const magic = new TextDecoder().decode(new Uint8Array(buf, 0, 4));
    if (magic !== 'SSB1') throw new Error(`bad chunk magic ${magic}`);
    const count = new DataView(buf).getUint32(4, true);
    const orbits = new Float32Array(buf, 8, count * 6);
    const meta = new Uint8Array(buf, 8 + count * 24, count * 2);

    const geometry = new BufferGeometry();
    const interleaved = new InterleavedBuffer(orbits, 6);
    geometry.setAttribute('aOrbitA', new InterleavedBufferAttribute(interleaved, 3, 0));
    geometry.setAttribute('aOrbitB', new InterleavedBufferAttribute(interleaved, 3, 3));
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
    this.chunks.push({ start, count, orbits, meta, points, pickMaterial, namesFile });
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
  setLimitMag(m: number): void {
    this.uniforms.uLimitMag.value = m;
  }

  setMaxH(h: number): void {
    this.uniforms.uMaxH.value = h;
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
    if (!loc) return null;
    const o = loc.chunk.orbits;
    const k = loc.local * 6;
    return { a: o[k], e: o[k + 1], i: o[k + 2], node: o[k + 3], peri: o[k + 4], m0: o[k + 5] };
  }

  classIndex(index: number): number {
    const loc = this.locate(index);
    return loc ? loc.chunk.meta[loc.local * 2 + 1] : 0;
  }

  /** Name and physical data; downloads the chunk's name table on first use. */
  async info(index: number): Promise<AsteroidInfo | null> {
    const loc = this.locate(index);
    if (!loc) return null;
    const names = await this.loadNames(loc.chunk);
    const [name, h, d, flags = ''] = (names[loc.local] ?? '').split('\t');
    return {
      name: name || `#${index}`,
      H: h ? Number(h) : decodeH(loc.chunk.meta[loc.local * 2]),
      diameterKm: d ? Number(d) : null,
      neo: flags.includes('N'),
      pha: flags.includes('P'),
    };
  }

  private async loadNames(chunk: Chunk): Promise<string[]> {
    if (!chunk.names) {
      const text = await (await fetch(`${this.baseUrl}/${chunk.namesFile}`)).text();
      chunk.names = text.split('\n');
      normalizeChunk(chunk);
    }
    return chunk.names;
  }

  /** Download all name tables (for search). */
  loadAllNames(): Promise<void> {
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
    if (this.chunks.length === 0) return null;
    const w = renderer.domElement.clientWidth;
    const h = renderer.domElement.clientHeight;
    const half = Math.floor(PICK_SIZE / 2);
    camera.setViewOffset(w, h, x - half, y - half, PICK_SIZE, PICK_SIZE);

    const prevTarget = renderer.getRenderTarget();
    const prevAlpha = renderer.getClearAlpha();
    const prevColor = renderer.getClearColor(new Color());
    for (const c of this.chunks) c.points.material = c.pickMaterial;
    renderer.setRenderTarget(this.pickTarget);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(this.group, camera);
    renderer.readRenderTargetPixels(this.pickTarget, 0, 0, PICK_SIZE, PICK_SIZE, this.pickBuffer);
    for (const c of this.chunks) c.points.material = this.material;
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

/** Pre-normalized names for search (done once, when a name table loads). */
function normalizeChunk(chunk: Chunk): string[] {
  chunk.normalized ??= (chunk.names ?? []).map((line) => {
    const tab = line.indexOf('\t');
    return normalizeName(tab >= 0 ? line.slice(0, tab) : line);
  });
  return chunk.normalized;
}
