import { describe, expect, it } from 'vitest';
import type { OMMJsonObject } from 'satellite.js';
import { buildSatrec, propagateSafe } from './propagate';

// ISS-like low orbit with strong drag.
const omm: OMMJsonObject = {
  OBJECT_NAME: 'TEST LEO', OBJECT_ID: '1998-067A', EPOCH: '2026-12-01T00:00:00', MEAN_MOTION: 15.5,
  ECCENTRICITY: 0.0005, INCLINATION: 51.6, RA_OF_ASC_NODE: 100, ARG_OF_PERICENTER: 90, MEAN_ANOMALY: 0,
  EPHEMERIS_TYPE: 0, CLASSIFICATION_TYPE: 'U' as const, NORAD_CAT_ID: 25544, ELEMENT_SET_NO: 999, REV_AT_EPOCH: 1,
  BSTAR: 0.0005, MEAN_MOTION_DOT: 0.0002, MEAN_MOTION_DDOT: 0,
};

describe('propagateSafe', () => {
  const rec = buildSatrec(omm)!;
  const free = () => buildSatrec(omm, true);
  it('uses the published elements near the epoch', () => {
    const s = propagateSafe(rec, free, rec.jdsatepoch + 2)!;
    expect(s.extrapolated).toBe(false);
  });
  it('falls back to a drag-free orbit far from the epoch (2050)', () => {
    const s = propagateSafe(rec, free, rec.jdsatepoch + 24 * 365.25)!;
    expect(s).not.toBeNull();
    expect(s.extrapolated).toBe(true);
    const r = Math.hypot(s.position.x, s.position.y, s.position.z);
    expect(r).toBeGreaterThan(6378 + 300);
    expect(r).toBeLessThan(6378 + 500);
  });
  it('works before the epoch too (history gaps)', () => {
    expect(propagateSafe(rec, free, rec.jdsatepoch - 3000)?.extrapolated).toBe(true);
  });
});
