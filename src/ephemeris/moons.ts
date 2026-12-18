import * as Astronomy from 'astronomy-engine';
import { Vector3 } from 'three';
import { AU_KM, DAY_S } from '../math/constants';
import { solveKepler } from '../math/kepler';
import type { BodyId } from './bodies';

const DEG = Math.PI / 180;

/** One row of JPL's planetary-satellite mean elements (see tools/build_moons.py). */
export interface MoonElements {
  naif: number;
  name: string;
  frame: string;
  a: number;
  e: number;
  w: number;
  M: number;
  i: number;
  node: number;
  periodDays: number;
  apsisYears: number | null;
  nodeYears: number | null;
  poleRa: number | null;
  poleDec: number | null;
  /** Secular rates (deg/day), calibrated against Horizons by tools/build_moons.py. */
  rates?: { node: number; w: number; M: number };
}

/** Moons modelled from mean elements, by app id → NAIF id. */
export const MEAN_ELEMENT_MOONS: Partial<Record<BodyId, number>> = {
  phobos: 401,
  deimos: 402,
  mimas: 601,
  enceladus: 602,
  tethys: 603,
  dione: 604,
  rhea: 605,
  titan: 606,
  iapetus: 608,
  ariel: 701,
  umbriel: 702,
  titania: 703,
  oberon: 704,
  miranda: 705,
  triton: 801,
  charon: 901,
};

const GALILEAN: Partial<Record<BodyId, 'io' | 'europa' | 'ganymede' | 'callisto'>> = {
  io: 'io',
  europa: 'europa',
  ganymede: 'ganymede',
  callisto: 'callisto',
};

/** Planet whose equator defines "equatorial"-frame elements (pole from the IAU model at J2000). */
const EQUATORIAL_PARENT: Record<number, Astronomy.Body> = {
  7: Astronomy.Body.Uranus,
  8: Astronomy.Body.Neptune,
  9: Astronomy.Body.Pluto,
};

/** A reference plane as an orthonormal basis in the app's ecliptic frame (Z = pole). */
export interface PlaneBasis {
  X: Vector3;
  Y: Vector3;
  Z: Vector3;
}

interface Prepared extends PlaneBasis {
  el: MoonElements;
}

/** Mean orbit: a (km), e, angles in degrees at J2000 TDB, secular rates in deg/day. */
export interface MeanOrbit {
  a: number;
  e: number;
  i: number;
  node: number;
  w: number;
  M: number;
}
export interface MeanRates {
  node: number;
  w: number;
  M: number;
}

const ECLIPTIC_BASIS: PlaneBasis = { X: new Vector3(1, 0, 0), Y: new Vector3(0, 1, 0), Z: new Vector3(0, 0, 1) };
const EQJ_TO_ECL = Astronomy.Rotation_EQJ_ECL();

/**
 * Basis of the plane whose pole has ICRF (J2000 equatorial) coordinates (ra, dec) in degrees,
 * with X at its ascending node on the J2000 equator (JPL's convention). Null: the J2000 ecliptic.
 */
export function planeBasis(ra: number | null, dec: number | null): PlaneBasis {
  if (ra === null || dec === null) return ECLIPTIC_BASIS;
  const zEq = new Astronomy.Vector(Math.cos(dec * DEG) * Math.cos(ra * DEG), Math.cos(dec * DEG) * Math.sin(ra * DEG), Math.sin(dec * DEG), Astronomy.MakeTime(0));
  const xLen = Math.hypot(zEq.x, zEq.y);
  const xEq = new Astronomy.Vector(-zEq.y / xLen, zEq.x / xLen, 0, zEq.t); // ẑ × pole
  const toEcl = (v: Astronomy.Vector) => {
    const r = Astronomy.RotateVector(EQJ_TO_ECL, v);
    return new Vector3(r.x, r.y, r.z);
  };
  const Z = toEcl(zEq).normalize();
  const X = toEcl(xEq).normalize();
  return { X, Y: new Vector3().crossVectors(Z, X), Z };
}

/** Planet-centric position (km) and velocity (km/s) from a precessing mean orbit at `tdbDays` past J2000. */
export function meanOrbitState(el: MeanOrbit, rates: MeanRates, basis: PlaneBasis, tdbDays: number, pos: Vector3, vel?: Vector3): Vector3 {
  const t = tdbDays;
  const M = (el.M + rates.M * t) * DEG;
  const node = (el.node + rates.node * t) * DEG;
  const w = (el.w + rates.w * t) * DEG;
  const nDeg = rates.M + rates.w; // ≈ in-orbit angular rate, for the velocity
  const inc = el.i * DEG;
  const E = solveKepler(M, el.e);
  const cE = Math.cos(E), sE = Math.sin(E), s = Math.sqrt(1 - el.e * el.e);
  const x = el.a * (cE - el.e), y = el.a * s * sE;
  // Perifocal → reference plane (classical 3-1-3 rotation), then → ecliptic via the plane basis.
  const cO = Math.cos(node), sO = Math.sin(node), cw = Math.cos(w), sw = Math.sin(w), ci = Math.cos(inc), si = Math.sin(inc);
  const P0 = cO * cw - sO * sw * ci, P1 = sO * cw + cO * sw * ci, P2 = sw * si;
  const Q0 = -cO * sw - sO * cw * ci, Q1 = -sO * sw + cO * cw * ci, Q2 = cw * si;
  const local = (a: number, b: number, out: Vector3) => {
    const lx = P0 * a + Q0 * b, ly = P1 * a + Q1 * b, lz = P2 * a + Q2 * b;
    out.set(
      basis.X.x * lx + basis.Y.x * ly + basis.Z.x * lz,
      basis.X.y * lx + basis.Y.y * ly + basis.Z.y * lz,
      basis.X.z * lx + basis.Y.z * ly + basis.Z.z * lz,
    );
  };
  local(x, y, pos);
  if (vel) {
    const nRad = (nDeg * DEG) / DAY_S;
    const k = (nRad * el.a) / (1 - el.e * cE);
    local(-k * sE, k * s * cE, vel);
  }
  return pos;
}

/**
 * Positions of moons relative to their planet's centre, in the J2000 ecliptic frame (km, km/s).
 * Galilean moons: astronomy-engine (L1.2 theory). Others: JPL mean elements with apsidal and nodal
 * precession, in each moon's Laplace (or planet-equatorial) plane — good to ~0.1–0.5° of orbit.
 */
export class MoonModels {
  private readonly prepared = new Map<BodyId, Prepared>();
  private readonly eqjToEcl = Astronomy.Rotation_EQJ_ECL();
  private readonly date = new Date();
  private galileanAt = NaN;
  private galilean: Astronomy.JupiterMoonsInfo | null = null;
  error: string | null = null;

  constructor(private readonly url: string) {}

  async load(): Promise<void> {
    try {
      const res = await fetch(this.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.ingest((await res.json()) as { moons: MoonElements[] });
    } catch (err) {
      this.error = 'Moon elements not built (npm run data:moons).';
      console.warn('[moons]', err);
    }
  }

  /** Use parsed moons.json content (from load(), or directly in tests). */
  ingest(json: { moons: MoonElements[] }): void {
    const byNaif = new Map(json.moons.map((m) => [m.naif, m]));
    for (const [id, naif] of Object.entries(MEAN_ELEMENT_MOONS) as [BodyId, number][]) {
      const el = byNaif.get(naif);
      if (el) this.prepared.set(id, { el, ...this.referencePlane(el) });
    }
  }

  has(id: BodyId): boolean {
    return id in GALILEAN || this.prepared.has(id);
  }

  private referencePlane(el: MoonElements): PlaneBasis {
    let ra = el.poleRa, dec = el.poleDec;
    if (ra === null || dec === null) {
      const axis = Astronomy.RotationAxis(EQUATORIAL_PARENT[Math.floor(el.naif / 100)], new Date(Date.UTC(2000, 0, 1, 12)));
      ra = axis.ra * 15;
      dec = axis.dec;
    }
    return planeBasis(ra, dec);
  }

  /** Planet-centric state of a moon at `utcMs` / `tdbDays` (days past J2000 TDB). */
  relState(id: BodyId, utcMs: number, tdbDays: number, pos: Vector3, vel: Vector3): boolean {
    const g = GALILEAN[id];
    if (g) {
      if (this.galileanAt !== utcMs) {
        this.date.setTime(utcMs);
        this.galilean = Astronomy.JupiterMoons(this.date);
        this.galileanAt = utcMs;
      }
      const s = Astronomy.RotateState(this.eqjToEcl, this.galilean![g]);
      pos.set(s.x * AU_KM, s.y * AU_KM, s.z * AU_KM);
      vel.set((s.vx * AU_KM) / DAY_S, (s.vy * AU_KM) / DAY_S, (s.vz * AU_KM) / DAY_S);
      return true;
    }
    const p = this.prepared.get(id);
    if (!p) return false;
    const { el } = p;
    meanOrbitState(el, el.rates ?? { node: 0, w: 0, M: 360 / el.periodDays }, p, tdbDays, pos, vel);
    return true;
  }
}
