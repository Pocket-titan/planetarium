import { Vector3 } from 'three';
import { DEG } from './constants';

export interface OrbitalElements {
  /** Semi-major axis (km). Negative for hyperbolic orbits. */
  a: number;
  e: number;
  /** Inclination relative to the reference plane (rad). */
  i: number;
  /** Orbital period (s); Infinity when unbound. */
  period: number;
}

const _h = new Vector3();
const _e = new Vector3();
const _tmp = new Vector3();
const _P = new Vector3();
const _Q = new Vector3();

/**
 * Osculating two-body elements from a state vector relative to the central body.
 * @param r position (km), @param v velocity (km/s), @param mu GM of the system (km³/s²)
 */
export function stateToElements(r: Vector3, v: Vector3, mu: number): OrbitalElements {
  const rLen = r.length();
  _h.crossVectors(r, v);
  _e.crossVectors(v, _h).divideScalar(mu).sub(_tmp.copy(r).divideScalar(rLen));
  const energy = v.lengthSq() / 2 - mu / rLen;
  const a = -mu / (2 * energy);
  const e = _e.length();
  const i = Math.acos(Math.min(1, Math.max(-1, _h.z / _h.length())));
  const period = e < 1 ? 2 * Math.PI * Math.sqrt((a * a * a) / mu) : Infinity;
  return { a, e, i, period };
}

/**
 * Parameter samples on [lo, hi] that always include `anchor` (the body's current position on its
 * orbit), spaced `minStep` next to it and growing geometrically up to `maxStep`. Orbit lines built
 * this way pass exactly through the body and are smooth at any zoom; a fixed uniform sampling
 * would leave the body between vertices, and the line would jitter as the body moves.
 */
export function anchoredSamples(lo: number, hi: number, anchor: number, minStep: number, maxStep: number, growth = 1.15): number[] {
  const right: number[] = [];
  for (let x = anchor, step = minStep; x + step < hi; ) {
    x += step;
    right.push(x);
    step = Math.min(step * growth, maxStep);
  }
  right.push(hi);
  const left: number[] = [];
  for (let x = anchor, step = minStep; x - step > lo; ) {
    x -= step;
    left.push(x);
    step = Math.min(step * growth, maxStep);
  }
  left.push(lo);
  return [...left.reverse(), anchor, ...right];
}

const ORBIT_MIN_STEP = 1e-8; // rad of eccentric anomaly: ~1.5 km on Earth's orbit
const ORBIT_MAX_STEP = (2 * Math.PI) / 360;

/**
 * Write the osculating ellipse through the given state into `out` (xyz triplets) as an open
 * polyline that starts and ends on the far side and passes exactly through the body. Points are
 * relative to the body's own position (`point − r`), so vertices near the body are small numbers
 * and stay precise in float32.
 *
 * @returns the number of points written, or 0 if the orbit is unbound (e ≥ 1).
 */
export function osculatingEllipse(r: Vector3, v: Vector3, mu: number, out: Float32Array): number {
  const rLen = r.length();
  _h.crossVectors(r, v);
  _e.crossVectors(v, _h).divideScalar(mu).sub(_tmp.copy(r).divideScalar(rLen));
  const e = _e.length();
  const energy = v.lengthSq() / 2 - mu / rLen;
  if (e >= 0.999 || energy >= 0) return 0;
  const a = -mu / (2 * energy);
  const b = a * Math.sqrt(1 - e * e);

  // Perifocal basis: P toward periapsis, Q 90° ahead in the orbital plane.
  let E0 = 0;
  if (e > 1e-9) {
    _P.copy(_e).divideScalar(e);
    E0 = Math.atan2(r.dot(v) / Math.sqrt(mu * a), 1 - rLen / a); // (e·sinE, e·cosE)
  } else _P.copy(r).divideScalar(rLen);
  _Q.crossVectors(_h, _P).normalize();

  const samples = anchoredSamples(E0 - Math.PI, E0 + Math.PI, E0, ORBIT_MIN_STEP, ORBIT_MAX_STEP);
  const n = Math.min(samples.length, out.length / 3);
  for (let k = 0; k < n; k++) {
    const E = samples[k];
    const x = a * (Math.cos(E) - e);
    const y = b * Math.sin(E);
    out[3 * k] = _P.x * x + _Q.x * y - r.x;
    out[3 * k + 1] = _P.y * x + _Q.y * y - r.y;
    out[3 * k + 2] = _P.z * x + _Q.z * y - r.z;
  }
  return n;
}

export const radToDeg = (rad: number) => rad / DEG;

// ---------------------------------------------------------------------------------------------
// Classical elements (used for small bodies). Must stay in sync with the GPU shader in
// src/smallbodies/asteroidShaders.ts.

/** Gaussian gravitational constant: mean motion n = GAUSS_K / a^1.5 rad/day, a in AU. */
export const GAUSS_K = 0.01720209895;

export interface KeplerElements {
  /** Semi-major axis (AU). */
  a: number;
  e: number;
  /** Inclination, longitude of ascending node, argument of perihelion, mean anomaly at epoch (rad). */
  i: number;
  node: number;
  peri: number;
  m0: number;
}

/** Solve Kepler's equation M = E − e·sin E for E (elliptic, e < 1). */
export function solveKepler(M: number, e: number): number {
  M = ((((M + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
  let E = e < 0.8 ? M : Math.sign(M) * Math.PI;
  for (let k = 0; k < 30; k++) {
    const d = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    E -= d;
    if (Math.abs(d) < 1e-14) break;
  }
  return E;
}

/** Perifocal unit vectors P (toward perihelion) and Q (90° ahead) in the reference frame. */
export function perifocalBasis(el: KeplerElements, P: Vector3, Q: Vector3): void {
  const cO = Math.cos(el.node), sO = Math.sin(el.node);
  const cw = Math.cos(el.peri), sw = Math.sin(el.peri);
  const ci = Math.cos(el.i), si = Math.sin(el.i);
  P.set(cO * cw - sO * sw * ci, sO * cw + cO * sw * ci, sw * si);
  Q.set(-cO * sw - sO * cw * ci, -sO * sw + cO * cw * ci, cw * si);
}

/**
 * Two-body position (AU) and optionally velocity (AU/day) at `dtDays` after the elements' epoch.
 */
export function keplerState(el: KeplerElements, dtDays: number, pos: Vector3, vel?: Vector3): Vector3 {
  const n = GAUSS_K / (el.a * Math.sqrt(el.a));
  const E = solveKepler(el.m0 + n * dtDays, el.e);
  const cE = Math.cos(E), sE = Math.sin(E);
  const s = Math.sqrt(1 - el.e * el.e);
  perifocalBasis(el, _P, _Q);
  const x = el.a * (cE - el.e);
  const y = el.a * s * sE;
  pos.set(_P.x * x + _Q.x * y, _P.y * x + _Q.y * y, _P.z * x + _Q.z * y);
  if (vel) {
    const k = (n * el.a) / (1 - el.e * cE);
    const vx = -k * sE, vy = k * s * cE;
    vel.set(_P.x * vx + _Q.x * vy, _P.y * vx + _Q.y * vy, _P.z * vx + _Q.z * vy);
  }
  return pos;
}

// ---------------------------------------------------------------------------------------------
// Perihelion ("conic") elements: valid for elliptic, parabolic and hyperbolic orbits. Used for
// comets, and for any selected small body on the CPU.

export interface ConicElements {
  /** Perihelion distance (AU). */
  q: number;
  e: number;
  i: number;
  node: number;
  peri: number;
  /** Time of perihelion passage, JD (TDB). */
  tp: number;
}

const PARABOLIC_TOL = 1e-6;

/** Convert mean-anomaly elements (epoch JD) to perihelion elements (nearest perihelion). */
export function keplerToConic(el: KeplerElements, epochJd: number): ConicElements {
  const n = GAUSS_K / (el.a * Math.sqrt(el.a));
  const M = ((((el.m0 + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
  return { q: el.a * (1 - el.e), e: el.e, i: el.i, node: el.node, peri: el.peri, tp: epochJd - M / n };
}

/**
 * Position (AU) and optionally velocity (AU/day) at Julian date `jd` (TDB), heliocentric,
 * in the elements' reference frame. Handles e < 1, e ≈ 1 and e > 1.
 */
export function conicState(el: ConicElements, jd: number, pos: Vector3, vel?: Vector3): Vector3 {
  const { q, e } = el;
  const dt = jd - el.tp;
  let x: number, y: number, vx = 0, vy = 0;

  if (Math.abs(e - 1) < PARABOLIC_TOL) {
    // Barker's equation: s³/3 + s = W, with s = tan(ν/2).
    const W = (GAUSS_K * dt) / Math.sqrt(2 * q * q * q);
    const A = 1.5 * W;
    const B = Math.cbrt(A + Math.sqrt(A * A + 1));
    const s = B - 1 / B;
    x = q * (1 - s * s);
    y = 2 * q * s;
    if (vel) {
      const ds = GAUSS_K / (Math.sqrt(2 * q * q * q) * (1 + s * s));
      vx = -2 * q * s * ds;
      vy = 2 * q * ds;
    }
  } else if (e < 1) {
    const a = q / (1 - e);
    const n = GAUSS_K / (a * Math.sqrt(a));
    const E = solveKepler(n * dt, e);
    const cE = Math.cos(E), sE = Math.sin(E), s = Math.sqrt(1 - e * e);
    x = a * (cE - e);
    y = a * s * sE;
    if (vel) {
      const k = (n * a) / (1 - e * cE);
      vx = -k * sE;
      vy = k * s * cE;
    }
  } else {
    const a = q / (e - 1); // |a|
    const n = GAUSS_K / (a * Math.sqrt(a));
    const N = n * dt;
    // Solve e·sinh F − F = N.
    let F = Math.asinh(N / e);
    for (let k = 0; k < 50; k++) {
      const d = (e * Math.sinh(F) - F - N) / (e * Math.cosh(F) - 1);
      F -= d;
      if (Math.abs(d) < 1e-13 * Math.max(1, Math.abs(F))) break;
    }
    const cF = Math.cosh(F), sF = Math.sinh(F), s = Math.sqrt(e * e - 1);
    x = a * (e - cF);
    y = a * s * sF;
    if (vel) {
      const dF = n / (e * cF - 1);
      vx = -a * sF * dF;
      vy = a * s * cF * dF;
    }
  }

  perifocalBasis(el as unknown as KeplerElements, _P, _Q);
  pos.set(_P.x * x + _Q.x * y, _P.y * x + _Q.y * y, _P.z * x + _Q.z * y);
  if (vel) vel.set(_P.x * vx + _Q.x * vy, _P.y * vx + _Q.y * vy, _P.z * vx + _Q.z * vy);
  return pos;
}

/**
 * Orbit path for any conic at Julian date `jd`, scaled by `scale` and written relative to `rel`
 * (the body's current scaled position). Sampling is anchored at the body (see anchoredSamples).
 * Ellipses are drawn all the way round; open orbits out to `rMaxAu` from the Sun (or further if the
 * body itself is further out).
 * @returns the number of points written.
 */
export function conicPath(el: ConicElements, jd: number, scale: number, rel: Vector3, out: Float32Array, rMaxAu = 60): number {
  const { q, e } = el;
  perifocalBasis(el as unknown as KeplerElements, _P, _Q);
  const maxN = out.length / 3;
  let n = 0;
  const write = (x: number, y: number) => {
    if (n >= maxN) return;
    out[3 * n] = (_P.x * x + _Q.x * y) * scale - rel.x;
    out[3 * n + 1] = (_P.y * x + _Q.y * y) * scale - rel.y;
    out[3 * n + 2] = (_P.z * x + _Q.z * y) * scale - rel.z;
    n++;
  };
  const dt = jd - el.tp;
  const rMax = Math.max(rMaxAu, 4 * q);
  if (e < 1 - PARABOLIC_TOL) {
    const a = q / (1 - e), b = a * Math.sqrt(1 - e * e);
    const E0 = solveKepler((GAUSS_K / (a * Math.sqrt(a))) * dt, e);
    for (const E of anchoredSamples(E0 - Math.PI, E0 + Math.PI, E0, ORBIT_MIN_STEP, ORBIT_MAX_STEP)) {
      write(a * (Math.cos(E) - e), b * Math.sin(E));
    }
  } else if (e <= 1 + PARABOLIC_TOL) {
    const W = (GAUSS_K * dt) / Math.sqrt(2 * q * q * q);
    const A = 1.5 * W, B = Math.cbrt(A + Math.sqrt(A * A + 1));
    const s0 = B - 1 / B;
    const sMax = Math.max(Math.sqrt(rMax / q - 1), Math.abs(s0) * 1.05); // r = q(1 + s²)
    for (const s of anchoredSamples(-sMax, sMax, s0, ORBIT_MIN_STEP, (2 * sMax) / 400)) write(q * (1 - s * s), 2 * q * s);
  } else {
    const a = q / (e - 1), sq = Math.sqrt(e * e - 1);
    const N = (GAUSS_K / (a * Math.sqrt(a))) * dt;
    let F0 = Math.asinh(N / e);
    for (let k = 0; k < 50; k++) {
      const d = (e * Math.sinh(F0) - F0 - N) / (e * Math.cosh(F0) - 1);
      F0 -= d;
      if (Math.abs(d) < 1e-13 * Math.max(1, Math.abs(F0))) break;
    }
    const fMax = Math.max(Math.acosh((rMax / a + 1) / e), Math.abs(F0) * 1.05); // r = a(e·cosh F − 1)
    for (const F of anchoredSamples(-fMax, fMax, F0, ORBIT_MIN_STEP, (2 * fMax) / 400)) {
      write(a * (e - Math.cosh(F)), a * sq * Math.sinh(F));
    }
  }
  return n;
}

/** Stumpff functions C(z), S(z) for the universal-variable formulation. */
function stumpff(z: number): [number, number] {
  if (z > 1e-6) {
    const s = Math.sqrt(z);
    return [(1 - Math.cos(s)) / z, (s - Math.sin(s)) / (s * s * s)];
  }
  if (z < -1e-6) {
    const s = Math.sqrt(-z);
    return [(Math.cosh(s) - 1) / -z, (Math.sinh(s) - s) / (s * s * s)];
  }
  return [1 / 2 - z / 24, 1 / 6 - z / 120];
}

/**
 * Two-body propagation of a state (km, km/s) by `dt` seconds about a body of gravitational
 * parameter `mu` — any conic, forward or backward (universal variables, Lagrange f and g).
 * `outR`/`outV` may alias `r0`/`v0`.
 */
export function propagateState(r0: Vector3, v0: Vector3, mu: number, dt: number, outR: Vector3, outV?: Vector3): Vector3 {
  const rx = r0.x, ry = r0.y, rz = r0.z, vx = v0.x, vy = v0.y, vz = v0.z;
  if (dt === 0) {
    outR.set(rx, ry, rz);
    outV?.set(vx, vy, vz);
    return outR;
  }
  const r0n = Math.hypot(rx, ry, rz);
  const vr0 = (rx * vx + ry * vy + rz * vz) / r0n;
  const alpha = 2 / r0n - (vx * vx + vy * vy + vz * vz) / mu; // 1/a
  const sqmu = Math.sqrt(mu);
  // Newton on the universal Kepler equation for χ.
  let chi = alpha > 1e-12 ? sqmu * Math.abs(alpha) * dt : (sqmu * dt) / r0n;
  for (let k = 0; k < 50; k++) {
    const z = alpha * chi * chi;
    const [C, S] = stumpff(z);
    const chi2 = chi * chi, chi3 = chi2 * chi;
    const F = (r0n * vr0 / sqmu) * chi2 * C + (1 - alpha * r0n) * chi3 * S + r0n * chi - sqmu * dt;
    const dF = (r0n * vr0 / sqmu) * chi * (1 - z * S) + (1 - alpha * r0n) * chi2 * C + r0n;
    const step = F / dF;
    chi -= step;
    if (Math.abs(step) < 1e-9 * (1 + Math.abs(chi))) break;
  }
  const z = alpha * chi * chi;
  const [C, S] = stumpff(z);
  const f = 1 - (chi * chi / r0n) * C;
  const g = dt - (chi * chi * chi / sqmu) * S;
  const x = f * rx + g * vx, y = f * ry + g * vy, zz = f * rz + g * vz;
  const rn = Math.hypot(x, y, zz);
  if (outV) {
    const fd = (sqmu / (rn * r0n)) * (alpha * chi * chi * chi * S - chi);
    const gd = 1 - (chi * chi / rn) * C;
    outV.set(fd * rx + gd * vx, fd * ry + gd * vy, fd * rz + gd * vz);
  }
  return outR.set(x, y, zz);
}
