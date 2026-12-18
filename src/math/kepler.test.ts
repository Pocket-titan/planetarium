import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { AU_KM, GM, JULIAN_YEAR_S } from './constants';
import { osculatingEllipse, stateToElements } from './kepler';

describe('stateToElements', () => {
  it('recovers a circular orbit at 1 AU with a ~1 year period', () => {
    const mu = GM.sun;
    const r = new Vector3(AU_KM, 0, 0);
    const v = new Vector3(0, Math.sqrt(mu / AU_KM), 0);
    const el = stateToElements(r, v, mu);
    expect(el.a / AU_KM).toBeCloseTo(1, 9);
    expect(el.e).toBeLessThan(1e-9);
    expect(el.i).toBeCloseTo(0, 9);
    expect(el.period / JULIAN_YEAR_S).toBeCloseTo(1, 2);
  });

  it('measures inclination and eccentricity', () => {
    const mu = GM.sun;
    const r = new Vector3(AU_KM, 0, 0);
    const speed = Math.sqrt(mu / AU_KM) * 1.1; // faster than circular → periapsis here
    const inc = 0.3;
    const v = new Vector3(0, speed * Math.cos(inc), speed * Math.sin(inc));
    const el = stateToElements(r, v, mu);
    expect(el.i).toBeCloseTo(inc, 9);
    expect(el.e).toBeCloseTo(1.1 ** 2 - 1, 9);
  });
});

describe('osculatingEllipse', () => {
  const mu = GM.sun;
  const r = new Vector3(0.8 * AU_KM, 0.3 * AU_KM, 0.05 * AU_KM);
  const v = new Vector3(-12, 31, 1.5);

  it('passes exactly through the body and stays on the conic', () => {
    const out = new Float32Array(1024 * 3);
    const n = osculatingEllipse(r, v, mu, out);
    expect(n).toBeGreaterThan(300);
    const { a, e } = stateToElements(r, v, mu);
    let best = Infinity;
    for (let k = 0; k < n; k++) {
      const d = Math.hypot(out[3 * k] + r.x, out[3 * k + 1] + r.y, out[3 * k + 2] + r.z);
      expect(d).toBeGreaterThan(a * (1 - e) * (1 - 1e-6));
      expect(d).toBeLessThan(a * (1 + e) * (1 + 1e-6));
      best = Math.min(best, Math.hypot(out[3 * k], out[3 * k + 1], out[3 * k + 2]));
    }
    expect(best).toBeLessThan(1); // a vertex sits on the body (km, float32-limited)
  });

  it('is dense next to the body: the neighbouring vertices are within a few km', () => {
    const out = new Float32Array(1024 * 3);
    const n = osculatingEllipse(r, v, mu, out);
    const dists = Array.from({ length: n }, (_, k) => Math.hypot(out[3 * k], out[3 * k + 1], out[3 * k + 2])).sort((x, y) => x - y);
    expect(dists[1]).toBeLessThan(10);
    expect(dists[2]).toBeLessThan(10);
  });

  it('refuses unbound orbits', () => {
    const rr = new Vector3(AU_KM, 0, 0);
    const vv = new Vector3(0, Math.sqrt((2 * GM.sun) / AU_KM) * 1.01, 0);
    expect(osculatingEllipse(rr, vv, GM.sun, new Float32Array(30))).toBe(0);
  });
});

describe('anchoredSamples', () => {
  it('includes the anchor and both ends, ascending, with small steps near the anchor', async () => {
    const { anchoredSamples } = await import('./kepler');
    const xs = anchoredSamples(-1, 2, 0.5, 1e-6, 0.05);
    expect(xs[0]).toBe(-1);
    expect(xs.at(-1)).toBe(2);
    expect(xs).toContain(0.5);
    for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeGreaterThan(xs[i - 1]);
    const i = xs.indexOf(0.5);
    expect(xs[i + 1] - xs[i]).toBeCloseTo(1e-6, 12);
    expect(Math.max(...xs.slice(1).map((x, k) => x - xs[k]))).toBeLessThanOrEqual(0.05 + 1e-12);
  });
});

describe('keplerState', () => {
  it('reproduces Earth at J2000 from its mean elements (vs astronomy-engine, ~0.01 AU)', async () => {
    const { keplerState } = await import('./kepler');
    const { AstronomyEngineProvider } = await import('../ephemeris/AstronomyEngineProvider');
    const { utcMs } = await import('../time/TimeController');
    const DEGR = Math.PI / 180;
    // JPL "Approximate Positions of the Planets", J2000 mean elements for the EM barycentre.
    const L = 100.46457166, varpi = 102.93768193, node = 0;
    const el = { a: 1.00000261, e: 0.01671123, i: -0.00001531 * DEGR, node, peri: (varpi - node) * DEGR, m0: (L - varpi) * DEGR };
    const p = keplerState(el, 0, new Vector3()).multiplyScalar(AU_KM);
    const ref = new AstronomyEngineProvider().state('earth', utcMs(2000, 1, 1, 12), { pos: new Vector3(), vel: new Vector3() }).pos;
    expect(p.distanceTo(ref) / AU_KM).toBeLessThan(0.01);
  });

  it('velocity matches a finite difference of position', async () => {
    const { keplerState } = await import('./kepler');
    const el = { a: 2.2, e: 0.4, i: 0.3, node: 1.1, peri: 2.0, m0: 0.7 };
    const v = new Vector3();
    keplerState(el, 10, new Vector3(), v);
    const p1 = keplerState(el, 10 - 1e-4, new Vector3());
    const p2 = keplerState(el, 10 + 1e-4, new Vector3());
    const fd = p2.sub(p1).divideScalar(2e-4);
    expect(fd.distanceTo(v)).toBeLessThan(1e-9);
  });
});

describe('propagateState', () => {
  it('returns to the start after one period and handles hyperbolas both ways', async () => {
    const { propagateState } = await import('./kepler');
    const { Vector3 } = await import('three');
    const mu = 398600.4418;
    const r0 = new Vector3(7000, 0, 0), v0 = new Vector3(0, 7.5, 1.0);
    const a = 1 / (2 / 7000 - v0.lengthSq() / mu);
    const T = 2 * Math.PI * Math.sqrt((a * a * a) / mu);
    const r = new Vector3(), v = new Vector3();
    propagateState(r0, v0, mu, T, r, v);
    expect(r.distanceTo(r0)).toBeLessThan(1e-3);
    expect(v.distanceTo(v0)).toBeLessThan(1e-6);
    // Hyperbolic flyby: forward then back again.
    const vh = new Vector3(0, 12, 0);
    propagateState(r0, vh, mu, 20000, r, v);
    const back = new Vector3(), vb = new Vector3();
    propagateState(r, v, mu, -20000, back, vb);
    expect(back.distanceTo(r0)).toBeLessThan(1e-3);
    // Energy is conserved.
    const energy = (rr: Vector3, vv: Vector3) => vv.lengthSq() / 2 - mu / rr.length();
    expect(energy(r, v)).toBeCloseTo(energy(r0, vh), 6);
  });
});
