import { describe, expect, it } from 'vitest';
import { decodeSnapshot, validityDays, weekOf } from './history';

describe('satellite history', () => {
  it('trusts low orbits for weeks and high ones for a year', () => {
    expect(validityDays(15.7, 0.0001)).toBe(30);
    expect(validityDays(12, 0.001)).toBe(90);
    expect(validityDays(1.0027, 0.0002)).toBe(365);
  });

  it('numbers weeks from j0', () => {
    expect(weekOf(2440591.5, 2440591.5)).toBe(0);
    expect(weekOf(2440591.5 + 6.99, 2440591.5)).toBe(0);
    expect(weekOf(2440591.5 + 7, 2440591.5)).toBe(1);
  });

  it('decodes a snapshot into element sets by catalog index', () => {
    const mid = 2461087.5;
    const buf = new ArrayBuffer(16 + 2 * 40);
    const v = new DataView(buf);
    'SH01'.split('').forEach((c, i) => v.setUint8(i, c.charCodeAt(0)));
    v.setUint32(4, 2, true);
    v.setFloat64(8, mid, true);
    const put = (k: number, norad: number, n: number) => {
      const o = 16 + k * 40;
      v.setUint32(o, norad, true);
      [-0.5, n, 0.0001, 53.16, 281.3, 78.4, 79.3, 0.0031, 0.0047].forEach((x, j) => v.setFloat32(o + 4 + 4 * j, x, true));
    };
    put(0, 49743, 15.06);
    put(1, 99999, 15.5); // not in the catalog: skipped
    const snap = decodeSnapshot(buf, new Map([[49743, 7]]));
    expect([...snap.keys()]).toEqual([7]);
    const o = snap.get(7)!;
    expect(o.NORAD_CAT_ID).toBe(49743);
    expect(Number(o.MEAN_MOTION)).toBeCloseTo(15.06, 4);
    expect(Date.parse(String(o.EPOCH)) / 86_400_000 + 2440587.5).toBeCloseTo(mid - 0.5, 5);
  });
});
