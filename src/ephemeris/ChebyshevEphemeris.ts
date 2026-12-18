import type { Vector3 } from 'three';

interface BodyInfo {
  intervalDays: number;
  ncoef: number;
  grid0: number;
  records: number;
}

interface ChunkInfo {
  file: string;
  t0: number;
  t1: number;
  bodies: Record<string, { first: number; count: number; offset: number }>;
}

export interface ChebyshevManifest {
  source: string;
  toleranceKm: number;
  t0: number;
  t1: number;
  bodies: Record<string, BodyInfo>;
  chunks: ChunkInfo[];
}

/**
 * Re-fitted JPL ephemeris (see tools/build_ephemeris.py): Chebyshev records per body, served in
 * 100-year chunks that are fetched on demand. Time argument: TDB seconds past J2000. Positions in
 * km, J2000 mean ecliptic.
 */
export class ChebyshevEphemeris {
  manifest: ChebyshevManifest | null = null;
  error: string | null = null;
  private readonly data = new Map<string, Float64Array>();
  private readonly loading = new Set<string>();

  constructor(private readonly baseUrl: string) {}

  async init(): Promise<void> {
    try {
      const res = await fetch(`${this.baseUrl}/manifest.json`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.manifest = (await res.json()) as ChebyshevManifest;
    } catch (err) {
      this.error = 'DE440 ephemeris not built (npm run data:ephemeris): using VSOP87.';
      console.warn('[ephemeris]', err);
    }
  }

  covers(tdb: number): boolean {
    return !!this.manifest && tdb >= this.manifest.t0 && tdb <= this.manifest.t1;
  }

  private chunkIndex(tdb: number): number {
    const chunks = this.manifest!.chunks;
    let lo = 0, hi = chunks.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (chunks[mid].t0 <= tdb) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /**
   * While true, only forced requests load chunks: set during a time seek, so sweeping across
   * centuries doesn't download every chunk on the way (VSOP87 covers the sweep).
   */
  holdRequests = false;

  /**
   * Start loading the chunk for `tdb` (no-op if loaded or loading), plus a neighbour once `tdb`
   * is within 10% of the chunk's edge, so playback crosses the boundary without falling back.
   * (Each chunk is ~2 MB; loading only what's needed keeps the first visit light.)
   */
  request(tdb: number, force = false): void {
    if (!this.covers(tdb) || (this.holdRequests && !force)) return;
    const i = this.chunkIndex(tdb);
    const c = this.manifest!.chunks[i];
    const f = (tdb - c.t0) / (c.t1 - c.t0);
    const want = [i];
    if (f > 0.9) want.push(i + 1);
    if (f < 0.1) want.push(i - 1);
    for (const j of want) {
      const c = this.manifest!.chunks[j];
      if (!c || this.data.has(c.file) || this.loading.has(c.file)) continue;
      this.loading.add(c.file);
      fetch(`${this.baseUrl}/${c.file}`)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((buf) => this.addChunk(c.file, new Float64Array(buf)))
        .catch((err) => console.warn('[ephemeris] chunk', c.file, err))
        .finally(() => this.loading.delete(c.file));
    }
  }

  /** Provide chunk data directly (used by the loader, and by tests reading from disk). */
  addChunk(file: string, data: Float64Array): void {
    this.data.set(file, data);
  }

  /** True if `evaluate` can answer for this time right now. */
  ready(tdb: number): boolean {
    return this.covers(tdb) && this.data.has(this.manifest!.chunks[this.chunkIndex(tdb)].file);
  }

  /**
   * Position (km) and optionally velocity (km/s) of `body` at `tdb`. Returns false if the time is
   * outside the ephemeris or its chunk isn't loaded yet.
   */
  evaluate(body: string, tdb: number, pos: Vector3, vel?: Vector3): boolean {
    if (!this.covers(tdb)) return false;
    const m = this.manifest!;
    let chunk = m.chunks[this.chunkIndex(tdb)];
    const info = m.bodies[body];
    const L = info.intervalDays * 86400;
    const k = Math.min(info.records - 1, Math.max(0, Math.floor((tdb - info.grid0) / L)));
    let entry = chunk.bodies[body];
    // A record can straddle a chunk boundary; it then lives in the earlier chunk.
    if (!entry || k < entry.first) {
      chunk = m.chunks[this.chunkIndex(info.grid0 + k * L)];
      entry = chunk.bodies[body];
    }
    const data = this.data.get(chunk.file);
    if (!data || !entry || k < entry.first || k >= entry.first + entry.count) return false;
    const nc = info.ncoef;
    const off = entry.offset + (k - entry.first) * 3 * nc;
    const tau = (2 * (tdb - (info.grid0 + k * L))) / L - 1;
    pos.set(cheb(data, off, nc, tau), cheb(data, off + nc, nc, tau), cheb(data, off + 2 * nc, nc, tau));
    if (vel) {
      const s = 2 / L; // dτ/dt
      vel.set(chebDeriv(data, off, nc, tau) * s, chebDeriv(data, off + nc, nc, tau) * s, chebDeriv(data, off + 2 * nc, nc, tau) * s);
    }
    return true;
  }
}

/** Clenshaw summation of Σ c_j T_j(x). */
function cheb(c: Float64Array, off: number, n: number, x: number): number {
  let b1 = 0, b2 = 0;
  const x2 = 2 * x;
  for (let j = n - 1; j > 0; j--) {
    const t = x2 * b1 - b2 + c[off + j];
    b2 = b1;
    b1 = t;
  }
  return x * b1 - b2 + c[off];
}

/** d/dx Σ c_j T_j(x) = Σ j·c_j·U_{j−1}(x). */
function chebDeriv(c: Float64Array, off: number, n: number, x: number): number {
  let u0 = 1, u1 = 2 * x; // U_0, U_1
  let sum = n > 1 ? c[off + 1] : 0;
  for (let j = 2; j < n; j++) {
    sum += j * c[off + j] * u1;
    const u2 = 2 * x * u1 - u0;
    u0 = u1;
    u1 = u2;
  }
  return sum;
}
