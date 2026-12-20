import { AdditiveBlending, CanvasTexture, Color, DoubleSide, LinearMipmapLinearFilter, Mesh, MeshStandardMaterial, NormalBlending, RepeatWrapping, RingGeometry, Vector3 } from 'three';

/**
 * Planetary ring systems, drawn as one flat annulus in the equatorial plane with a texture:
 * u = radial fraction (inner → outer edge), v = east longitude / 360° (only Neptune's arcs use v).
 * The texture's alpha is the ring's opacity; rings narrower than a texel keep their total
 * coverage (opacity × width / texel), so they fade instead of vanishing or flickering.
 *
 * Sources: Saturn's main rings as a rough profile. Uranus: the nine narrow rings plus λ and the
 * dusty ζ ring (radii and widths from French et al. 1991 / de Pater et al. 2006). Neptune: Galle,
 * Le Verrier, Lassell, Arago and Adams (Voyager 2; de Pater et al. 2018), with the Adams ring's arcs
 * Fraternité, Égalité, Liberté and Courage. Uranus's and Neptune's rings are very dark (albedo
 * ~0.02–0.05), faint and only 1–100 km wide, far below a pixel at any useful zoom. They are drawn
 * wider (at least MIN_WIDTH_KM) and brighter so they read at all, keeping their real radii and
 * the real contrast between rings.
 */

export type RingSystem = 'saturn' | 'uranus' | 'neptune';

export interface RingDef {
  system: RingSystem;
  innerKm: number;
  outerKm: number;
}

/** Narrow rings are drawn at least this wide (km): wide enough to show from a few planet radii. */
const MIN_WIDTH_KM = 140;

interface NarrowRing {
  r: number; // km
  w: number; // km
  a: number; // opacity
}

const URANUS_RINGS: NarrowRing[] = [
  { r: 41_837, w: 1.5, a: 0.22 }, // 6
  { r: 42_234, w: 2, a: 0.22 }, // 5
  { r: 42_571, w: 2.5, a: 0.24 }, // 4
  { r: 44_718, w: 10, a: 0.32 }, // α
  { r: 45_661, w: 9, a: 0.3 }, // β
  { r: 47_176, w: 1.6, a: 0.2 }, // η (narrow core; the broad dusty part is too faint to show)
  { r: 47_627, w: 3, a: 0.32 }, // γ
  { r: 48_300, w: 6, a: 0.3 }, // δ
  { r: 50_023, w: 2, a: 0.1 }, // λ
  { r: 51_149, w: 58 * 5, a: 0.6 }, // ε (brightest and widest, 20–96 km; eccentric)
];

const NEPTUNE_RINGS: NarrowRing[] = [
  { r: 53_200, w: 113, a: 0.16 }, // Le Verrier
  { r: 57_200, w: 100, a: 0.08 }, // Arago
  { r: 62_932, w: 35, a: 0.16 }, // Adams (between the arcs)
];

/** Adams ring arcs: [start, end] in degrees of the arc frame (Voyager-era extents; they have since faded). */
const ADAMS_ARCS: [number, number, number][] = [
  [247, 257, 0.7], // Fraternité
  [261, 264, 0.65], // Égalité 1
  [265, 266.5, 0.6], // Égalité 2
  [276, 280, 0.6], // Liberté
  [284, 285, 0.5], // Courage
];
/** Mean motion of the Adams ring arcs about Neptune (°/day), locked to Galatea's 42:43 resonance. */
export const ADAMS_ARC_RATE = 820.1185;

export const RINGS: Record<RingSystem, { innerKm: number; outerKm: number; color: string }> = {
  saturn: { innerKm: 74_500, outerKm: 136_780, color: '#e3cf9a' },
  uranus: { innerKm: 37_850, outerKm: 51_400, color: '#bcbab6' },
  neptune: { innerKm: 40_900, outerKm: 63_100, color: '#c0c4ca' },
};

/** Draw narrow rings into a radial opacity profile, conserving coverage for sub-texel widths. */
function addNarrow(alpha: Float32Array, inner: number, outer: number, rings: NarrowRing[], cover = 1): void {
  const w = alpha.length;
  const texel = (outer - inner) / w;
  for (const ring of rings) {
    const widthKm = Math.max(ring.w, MIN_WIDTH_KM);
    const lo = (ring.r - widthKm / 2 - inner) / texel;
    const hi = (ring.r + widthKm / 2 - inner) / texel;
    for (let x = Math.max(0, Math.floor(lo)); x <= Math.min(w - 1, Math.floor(hi)); x++) {
      const overlap = Math.min(hi, x + 1) - Math.max(lo, x); // texels covered by the ring
      const a = ring.a * cover * Math.max(0, overlap);
      alpha[x] = 1 - (1 - alpha[x]) * (1 - a);
    }
  }
}

function radialProfile(system: RingSystem, width: number): Float32Array {
  const { innerKm: inner, outerKm: outer } = RINGS[system];
  const alpha = new Float32Array(width);
  const span = outer - inner;
  if (system === 'saturn') {
    for (let x = 0; x < width; x++) {
      const f = x / width;
      // Rough C ring / B ring / Cassini division / A ring / Encke gap profile.
      let a = f < 0.22 ? 0.25 : f < 0.55 ? 0.9 : f < 0.6 ? 0.05 : f < 0.93 ? 0.7 : 0.4;
      if (f > 0.88 && f < 0.89) a = 0.05;
      a *= 0.85 + 0.15 * Math.sin(x * 1.7) * Math.sin(x * 0.31);
      alpha[x] = a;
    }
  } else if (system === 'uranus') {
    for (let x = 0; x < width; x++) {
      const r = inner + ((x + 0.5) / width) * span;
      if (r < 41_350) alpha[x] = 0.035 * Math.min(1, (r - inner) / 1500); // ζ, dusty, fading inwards
    }
    addNarrow(alpha, inner, outer, URANUS_RINGS);
  } else {
    for (let x = 0; x < width; x++) {
      const r = inner + ((x + 0.5) / width) * span;
      if (r > 40_900 && r < 42_900) alpha[x] = 0.05; // Galle, broad and faint
      if (r > 53_200 && r < 57_200) alpha[x] = 0.04; // Lassell, a faint sheet out to Arago
    }
    addNarrow(alpha, inner, outer, NEPTUNE_RINGS);
  }
  return alpha;
}

export function makeRings(system: RingSystem): Mesh<RingGeometry, MeshStandardMaterial> {
  const { innerKm, outerKm, color } = RINGS[system];
  const thetaSegments = 256;
  const geometry = new RingGeometry(innerKm, outerKm, thetaSegments, 1);
  // u = radial fraction; v = east longitude / 360 (RingGeometry runs θ from +X towards +Y, which
  // after the rotation below is towards −Z = 90°E, as on the spheres).
  const pos = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getY(i));
    uv.setXY(i, (r - innerKm) / (outerKm - innerKm), (i % (thetaSegments + 1)) / thetaSegments);
  }
  geometry.rotateX(-Math.PI / 2); // ring normal → local +Y = body's north pole

  const width = system === 'saturn' ? 512 : 4096;
  const height = system === 'neptune' ? 512 : 1;
  const alpha = radialProfile(system, width);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(width, height);
  const adams = system === 'neptune' ? Math.floor(((62_932 - innerKm) / (outerKm - innerKm)) * width) : -1;
  const adamsHalf = Math.max(2, Math.ceil(((MIN_WIDTH_KM / 2) / (outerKm - innerKm)) * width));
  for (let y = 0; y < height; y++) {
    const lon = ((y + 0.5) / height) * 360;
    let arc = 0;
    for (const [a0, a1, a] of ADAMS_ARCS) if (lon >= a0 && lon <= a1) arc = Math.max(arc, a);
    for (let x = 0; x < width; x++) {
      let a = alpha[x];
      if (arc > 0 && Math.abs(x - adams) <= adamsHalf) a = Math.max(a, arc);
      const k = 4 * (y * width + x);
      img.data[k] = img.data[k + 1] = img.data[k + 2] = 255;
      img.data[k + 3] = Math.round(Math.min(1, a) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const map = new CanvasTexture(canvas);
  map.wrapT = RepeatWrapping;
  map.minFilter = LinearMipmapLinearFilter;
  map.anisotropy = 8;
  const material = new MeshStandardMaterial({
    map,
    color: new Color(color),
    side: DoubleSide,
    transparent: true,
    depthWrite: false,
    // Saturn's dense rings block what is behind them; the faint dusty rings of Uranus and Neptune
    // would only darken the sky as a dim veil, so they add their scattered light instead.
    blending: system === 'saturn' ? NormalBlending : AdditiveBlending,
    roughness: 1,
    metalness: 0,
  });
  return new Mesh(geometry, material);
}

const _ref = new Vector3();
const _node = new Vector3();

/**
 * Turn Neptune's ring texture so the Adams arcs orbit at their own rate rather than with the
 * planet's spin. `meridian`/`east` are the body-fixed axes (world); `days` since J2000 (TDB).
 * The arcs' absolute longitude is illustrative (no published ephemeris in this frame).
 */
export function updateArcs(rings: Mesh<RingGeometry, MeshStandardMaterial>, north: Vector3, meridian: Vector3, east: Vector3, days: number): void {
  const map = rings.material.map;
  if (!map) return;
  // A fixed inertial direction in the equatorial plane, measured in body longitude.
  _ref.set(0, 0, 1);
  if (Math.abs(north.dot(_ref)) > 0.99) _ref.set(1, 0, 0);
  _node.crossVectors(_ref, north).normalize();
  const refLon = Math.atan2(_node.dot(east), _node.dot(meridian)) / (2 * Math.PI);
  const arcLon = (((ADAMS_ARC_RATE * days) % 360) + 360) % 360 / 360;
  // Texture row v holds arc-frame longitude; body longitude θ shows row θ − (refLon + arcLon).
  const off = -(refLon + arcLon);
  map.offset.y = off - Math.floor(off);
}
