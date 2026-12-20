import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';

// The equinox direction used by Guides: pole × ecliptic north. At J2000 the north celestial pole
// is at ecliptic longitude 90°, latitude 90° − ε, and the March equinox is the +x axis.
describe('equinox direction', () => {
  it('is +x for the J2000 pole', () => {
    const e = (23.4392911 * Math.PI) / 180;
    const pole = new Vector3(0, Math.sin(e), Math.cos(e));
    const eq = new Vector3().crossVectors(pole, new Vector3(0, 0, 1)).normalize();
    expect(eq.x).toBeCloseTo(1, 6);
    // RA 6h = pole × equinox should point to ecliptic longitude 90° (positive y).
    expect(new Vector3().crossVectors(pole, eq).y).toBeGreaterThan(0.9);
  });
});
