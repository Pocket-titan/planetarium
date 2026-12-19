/**
 * Asteroid composition colours (codes from tools/build_asteroids.py, high nibble of the class
 * byte). Measured objects get their complex's colour; the rest get the belt's known compositional
 * gradient for their orbit (Gradie & Tedesco 1982; DeMeo & Carry 2014): stony S-types dominate
 * the inner belt and near-Earth space, dark carbonaceous C-types the outer belt, and dark red
 * D/P-types the Hildas and Jupiter Trojans. Colours are visual approximations of each complex's
 * reflectance, pushed apart in hue so the six complexes stay distinguishable: C blue-grey (flat,
 * slightly blue spectra), X lavender, E near-white (high albedo), S golden ochre, D/P brick red
 * (the reddest spectra), V teal (basaltic Vesta fragments; not a "redder S", so a separate hue).
 */
export const COMPOSITIONS = [
  { code: 1, id: 'C', name: 'C · carbonaceous', color: '#7d9cd6' },
  { code: 2, id: 'S', name: 'S · stony', color: '#e8b45a' },
  { code: 3, id: 'X', name: 'X · metallic / other', color: '#b59be6' },
  { code: 4, id: 'E', name: 'E · bright (enstatite)', color: '#f4f6ff' },
  { code: 5, id: 'DP', name: 'D/P · primitive, red', color: '#dc5a3c' },
  { code: 6, id: 'V', name: 'V · basaltic (Vesta)', color: '#4fd2b0' },
] as const;

/** Red-grey for unmeasured centaurs and trans-Neptunian objects (mostly red surfaces). */
export const OUTER_COLOR = '#c99c88';

export function hexRgb(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
