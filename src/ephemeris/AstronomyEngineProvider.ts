import * as Astronomy from 'astronomy-engine';
import { AU_KM, DAY_S } from '../math/constants';
import { utcMs } from '../time/TimeController';
import type { PlanetId } from './bodies';
import type { EphemerisProvider, EphemerisRange, Orientation, State } from './types';

const AU_PER_DAY_TO_KM_S = AU_KM / DAY_S;

const ASTRO_BODY: Record<PlanetId, Astronomy.Body> = {
  sun: Astronomy.Body.Sun,
  mercury: Astronomy.Body.Mercury,
  venus: Astronomy.Body.Venus,
  earth: Astronomy.Body.Earth,
  moon: Astronomy.Body.Moon,
  mars: Astronomy.Body.Mars,
  jupiter: Astronomy.Body.Jupiter,
  saturn: Astronomy.Body.Saturn,
  uranus: Astronomy.Body.Uranus,
  neptune: Astronomy.Body.Neptune,
  pluto: Astronomy.Body.Pluto,
};

/**
 * Ephemeris based on astronomy-engine (truncated VSOP87 for planets, ELP/MPP02-derived lunar
 * theory, numerically integrated Pluto). Accuracy is about an arcminute, which is plenty for
 * visualisation. Results are rotated from J2000 equatorial (EQJ) to the J2000 mean ecliptic.
 */
export class AstronomyEngineProvider implements EphemerisProvider<PlanetId> {
  readonly name = 'astronomy-engine (VSOP87)';
  readonly bodies = Object.keys(ASTRO_BODY) as PlanetId[];
  readonly range: EphemerisRange = {
    minMs: utcMs(-4000, 1, 1),
    maxMs: utcMs(6000, 1, 1),
    preciseMinMs: utcMs(1700, 1, 1),
    preciseMaxMs: utcMs(2200, 1, 1),
  };

  private readonly eqjToEcl = Astronomy.Rotation_EQJ_ECL();
  private readonly date = new Date();

  state(id: PlanetId, timeMs: number, out: State): State {
    if (id === 'sun') {
      out.pos.set(0, 0, 0);
      out.vel.set(0, 0, 0);
      return out;
    }
    this.date.setTime(timeMs);
    let s: Astronomy.StateVector;
    if (id === 'moon') {
      const earth = Astronomy.HelioState(Astronomy.Body.Earth, this.date);
      const geo = Astronomy.GeoMoonState(this.date);
      s = new Astronomy.StateVector(
        earth.x + geo.x,
        earth.y + geo.y,
        earth.z + geo.z,
        earth.vx + geo.vx,
        earth.vy + geo.vy,
        earth.vz + geo.vz,
        earth.t,
      );
    } else {
      s = Astronomy.HelioState(ASTRO_BODY[id], this.date);
    }
    const e = Astronomy.RotateState(this.eqjToEcl, s);
    out.pos.set(e.x * AU_KM, e.y * AU_KM, e.z * AU_KM);
    out.vel.set(e.vx * AU_PER_DAY_TO_KM_S, e.vy * AU_PER_DAY_TO_KM_S, e.vz * AU_PER_DAY_TO_KM_S);
    return out;
  }

  orientation(id: PlanetId, timeMs: number, out: Orientation): Orientation {
    this.date.setTime(timeMs);
    if (id === 'earth') return earthOrientation(this.date, this.eqjToEcl, out);
    const axis = Astronomy.RotationAxis(ASTRO_BODY[id], this.date);
    iauOrientation(axis.north, axis.spin, this.eqjToEcl, out);
    return out;
  }
}

/**
 * IAU (WGCCRE) body frame from a J2000-equatorial pole and prime-meridian angle W: W is measured
 * along the body's equator from Q, the ascending node of the body's equator on the J2000 equator
 * (Q = ẑ × pole). Writes ecliptic north + meridian vectors into `out`.
 */
export function iauOrientation(
  northEqj: { x: number; y: number; z: number },
  spinDeg: number,
  eqjToEcl: Astronomy.RotationMatrix,
  out: Orientation,
): void {
  const n = { x: northEqj.x, y: northEqj.y, z: northEqj.z };
  const nl = Math.hypot(n.x, n.y, n.z);
  n.x /= nl; n.y /= nl; n.z /= nl;
  // Q = ẑ × N, normalised.
  let qx = -n.y, qy = n.x;
  const ql = Math.hypot(qx, qy) || 1;
  qx /= ql; qy /= ql;
  // N × Q
  const px = -n.z * qy, py = n.z * qx, pz = n.x * qy - n.y * qx;
  const W = (spinDeg * Math.PI) / 180;
  const c = Math.cos(W), s = Math.sin(W);
  const m = new Astronomy.Vector(qx * c + px * s, qy * c + py * s, pz * s, Astronomy.MakeTime(0));
  const nv = Astronomy.RotateVector(eqjToEcl, new Astronomy.Vector(n.x, n.y, n.z, m.t));
  const mv = Astronomy.RotateVector(eqjToEcl, m);
  out.north.set(nv.x, nv.y, nv.z).normalize();
  out.meridian.set(mv.x, mv.y, mv.z).normalize();
  out.spinDeg = spinDeg;
}

/**
 * Precise Earth orientation: true pole of date, with the Greenwich meridian at right ascension
 * GAST along the true equator of date. (The WGCCRE formula used for other bodies is a low-precision
 * model, ~0.8° off for Earth in 2026, i.e. ~85 km at the equator.)
 */
export function earthOrientation(date: Date, eqjToEcl: Astronomy.RotationMatrix, out: Orientation): Orientation {
  const time = Astronomy.MakeTime(date);
  const eqdToEcl = Astronomy.CombineRotation(Astronomy.Rotation_EQD_EQJ(time), eqjToEcl);
  const gast = (Astronomy.SiderealTime(time) * 15 * Math.PI) / 180;
  const north = Astronomy.RotateVector(eqdToEcl, new Astronomy.Vector(0, 0, 1, time));
  const meridian = Astronomy.RotateVector(eqdToEcl, new Astronomy.Vector(Math.cos(gast), Math.sin(gast), 0, time));
  out.north.set(north.x, north.y, north.z).normalize();
  out.meridian.set(meridian.x, meridian.y, meridian.z).normalize();
  out.spinDeg = (gast * 180) / Math.PI;
  return out;
}
