import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { AU_KM } from './constants';
import { conicPath, conicState, keplerState, keplerToConic, type ConicElements } from './kepler';

const D = Math.PI / 180;
const JD_2026_12_09 = 2461383.5;

describe('conicState', () => {
  it('matches keplerState for elliptic orbits (asteroid path ≡ comet path)', () => {
    const el = { a: 2.4, e: 0.3, i: 0.2, node: 1.0, peri: 2.0, m0: 5.5 };
    const epoch = 2461200.5;
    const conic = keplerToConic(el, epoch);
    for (const dt of [-3000, -10, 0, 77, 5000]) {
      const a = keplerState(el, dt, new Vector3());
      const b = conicState(conic, epoch + dt, new Vector3());
      expect(a.distanceTo(b)).toBeLessThan(1e-10);
    }
  });

  it('is at distance q at perihelion for every branch', () => {
    for (const e of [0.5, 1, 1.0000001, 0.9999999, 3]) {
      const el: ConicElements = { q: 1.3, e, i: 0.4, node: 0.3, peri: 1.2, tp: JD_2026_12_09 };
      expect(conicState(el, JD_2026_12_09, new Vector3()).length()).toBeCloseTo(1.3, 9);
    }
  });

  it('is continuous across the parabolic boundary', () => {
    const base = { q: 0.8, i: 0.4, node: 0.3, peri: 1.2, tp: JD_2026_12_09 };
    for (const dt of [-200, -5, 30, 400]) {
      const p = conicState({ ...base, e: 1 }, JD_2026_12_09 + dt, new Vector3());
      const lo = conicState({ ...base, e: 1 - 2e-6 }, JD_2026_12_09 + dt, new Vector3());
      const hi = conicState({ ...base, e: 1 + 2e-6 }, JD_2026_12_09 + dt, new Vector3());
      expect(p.distanceTo(lo)).toBeLessThan(1e-4);
      expect(p.distanceTo(hi)).toBeLessThan(1e-4);
    }
  });

  it('velocity matches a finite difference on all branches', () => {
    for (const e of [0.6, 1, 2.2]) {
      const el: ConicElements = { q: 1.1, e, i: 0.7, node: 2.1, peri: 0.4, tp: JD_2026_12_09 };
      const t = JD_2026_12_09 + 37;
      const v = new Vector3();
      conicState(el, t, new Vector3(), v);
      // h = 0.01 d: JD ≈ 2.46e6 carries only ~5e-10 d of resolution, so tiny steps are rounding-limited.
      const fd = conicState(el, t + 1e-2, new Vector3()).sub(conicState(el, t - 1e-2, new Vector3())).divideScalar(2e-2);
      expect(fd.distanceTo(v)).toBeLessThan(2e-9);
    }
  });

  // 2I/Borisov = C/2019 Q4: SBDB elements vs JPL Horizons heliocentric ecliptic J2000 vectors.
  // Near perihelion the two-body hyperbola should match closely; seven years later (~50 AU out)
  // the heliocentric two-body model drifts because it ignores the Sun's ~0.01 AU barycentric
  // wobble and planetary perturbations.
  const borisov = (): ConicElements => ({
    q: 2.006520878500843,
    e: 3.356475782676596,
    i: 44.05264247909138 * D,
    node: 308.1477292269942 * D,
    peri: 209.1236864378081 * D,
    tp: 2458826.052845906,
  });

  it('2I/Borisov (hyperbolic) matches Horizons to < 1e-4 AU five weeks after perihelion', () => {
    const p = conicState(borisov(), 2458863.5, new Vector3());
    expect(p.distanceTo(new Vector3(-1.776358965453927, 0.1961370859973715, -1.234306009643403))).toBeLessThan(1e-4);
  });

  it('2I/Borisov (hyperbolic) stays within 0.05 AU (0.06°) of Horizons seven years after perihelion', () => {
    // SBDB elements (q, e, i, Ω, ω, tp) and a Horizons heliocentric ecliptic J2000 vector, 2026-12-09.
    const el = borisov();
    const p = conicState(el, JD_2026_12_09, new Vector3());
    const ref = new Vector3(0.6342526891840171, -43.08061022072643, -25.24567702795116);
    expect(p.distanceTo(ref)).toBeLessThan(0.05);
  });
});

describe('conicPath', () => {
  it('passes exactly through the body for elliptic, parabolic and hyperbolic orbits', () => {
    for (const e of [0.4, 1, 2.5]) {
      const el: ConicElements = { q: 1, e, i: 0.3, node: 0.5, peri: 0.9, tp: JD_2026_12_09 };
      const jd = JD_2026_12_09 + 20;
      const body = conicState(el, jd, new Vector3()).multiplyScalar(AU_KM);
      const out = new Float32Array(1024 * 3);
      const n = conicPath(el, jd, AU_KM, body, out);
      let best = Infinity;
      for (let k = 0; k < n; k++) best = Math.min(best, Math.hypot(out[3 * k], out[3 * k + 1], out[3 * k + 2]));
      expect(best).toBeLessThan(5); // km: a vertex sits on the body
    }
  });
});
