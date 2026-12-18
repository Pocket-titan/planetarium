import { describe, expect, it } from 'vitest';
import { utcMs } from '../time/TimeController';
import { temeToEcliptic } from './SatelliteLayer';

const apply = (R: number[][], v: number[]) => [0, 1, 2].map((j) => R[0][j] * v[0] + R[1][j] * v[1] + R[2][j] * v[2]);

describe('temeToEcliptic', () => {
  const R = temeToEcliptic(utcMs(2026, 12, 9));

  it('is a proper rotation (orthonormal, det = +1)', () => {
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        const dot = R[i][0] * R[j][0] + R[i][1] * R[j][1] + R[i][2] * R[j][2];
        expect(dot).toBeCloseTo(i === j ? 1 : 0, 12);
      }
    const det =
      R[0][0] * (R[1][1] * R[2][2] - R[1][2] * R[2][1]) -
      R[0][1] * (R[1][0] * R[2][2] - R[1][2] * R[2][0]) +
      R[0][2] * (R[1][0] * R[2][1] - R[1][1] * R[2][0]);
    expect(det).toBeCloseTo(1, 12);
  });

  it("maps Earth's rotation axis (TEME +Z) to ~23.44° from the ecliptic pole", () => {
    const pole = apply(R, [0, 0, 1]);
    expect((Math.acos(pole[2]) * 180) / Math.PI).toBeCloseTo(23.44, 1);
  });

  it('moves the equinox back by ~27 years of precession (50.3″/yr ≈ 0.377°)', () => {
    // The equinox regresses (westward) along the ecliptic, so the equinox of date lies at a
    // negative J2000 ecliptic longitude.
    const x = apply(R, [1, 0, 0]);
    const lon = (Math.atan2(x[1], x[0]) * 180) / Math.PI;
    expect(lon).toBeCloseTo(-0.377, 2);
  });
});
