import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { AU_KM } from '../math/constants';
import { utcMs } from '../time/TimeController';
import { AstronomyEngineProvider } from './AstronomyEngineProvider';
import type { State } from './types';

const eph = new AstronomyEngineProvider();
const s = (): State => ({ pos: new Vector3(), vel: new Vector3() });
const J2000 = utcMs(2000, 1, 1, 12);

describe('AstronomyEngineProvider', () => {
  it('puts Earth ~1 AU from the Sun, near the ecliptic, moving ~30 km/s', () => {
    const e = eph.state('earth', J2000, s());
    expect(e.pos.length() / AU_KM).toBeGreaterThan(0.98);
    expect(e.pos.length() / AU_KM).toBeLessThan(1.02);
    expect(Math.abs(e.pos.z)).toBeLessThan(10_000); // ecliptic frame: Earth stays in the plane
    expect(e.vel.length()).toBeGreaterThan(29);
    expect(e.vel.length()).toBeLessThan(31);
  });

  it('keeps the Moon 356,000–407,000 km from Earth', () => {
    for (let d = 0; d < 60; d += 3) {
      const t = J2000 + d * 86_400_000;
      const dist = eph.state('moon', t, s()).pos.distanceTo(eph.state('earth', t, s()).pos);
      expect(dist).toBeGreaterThan(356_000);
      expect(dist).toBeLessThan(407_000);
    }
  });

  it('matches known geometry: Earth at J2000 has ecliptic longitude ≈ 100.4°', () => {
    const e = eph.state('earth', J2000, s()).pos;
    const lon = ((Math.atan2(e.y, e.x) * 180) / Math.PI + 360) % 360;
    expect(lon).toBeCloseTo(100.4, 0);
  });

  it('works across the full supported range', () => {
    for (const t of [eph.range.minMs, eph.range.maxMs]) {
      for (const id of eph.bodies) {
        const st = eph.state(id, t, s());
        expect(Number.isFinite(st.pos.x)).toBe(true);
      }
    }
  });

  it('orients Earth with ~23.4° obliquity relative to the ecliptic', () => {
    const o = eph.orientation('earth', J2000, { north: new Vector3(), meridian: new Vector3(), spinDeg: 0 });
    expect((Math.acos(o.north.z) * 180) / Math.PI).toBeCloseTo(23.44, 1);
  });

  it('puts the subsolar point at the right longitude (texture alignment): 2026-03-20 12:00 UTC', () => {
    // Equation of time ≈ −7.4 min that day, so at 12:00 UTC the Sun is 1.859° east of Greenwich
    // (RA_sun − GAST), and the March equinox (14:46 UTC) puts it on the equator.
    const t = utcMs(2026, 3, 20, 12);
    const o = eph.orientation('earth', t, { north: new Vector3(), meridian: new Vector3(), spinDeg: 0 });
    const toSun = eph.state('earth', t, s()).pos.clone().negate().normalize();
    const east = new Vector3().crossVectors(o.north, o.meridian);
    const lon = (Math.atan2(toSun.dot(east), toSun.dot(o.meridian)) * 180) / Math.PI;
    const lat = (Math.asin(toSun.dot(o.north)) * 180) / Math.PI;
    expect(Math.abs(o.north.dot(o.meridian))).toBeLessThan(1e-12);
    expect(Math.abs(lon - 1.859)).toBeLessThan(0.02); // < 2 km at the equator
    expect(Math.abs(lat)).toBeLessThan(0.1);
  });
});
