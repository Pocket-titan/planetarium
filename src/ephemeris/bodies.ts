import { GM } from '../math/constants';

export type PlanetId = 'sun' | 'mercury' | 'venus' | 'earth' | 'moon' | 'mars' | 'jupiter' | 'saturn' | 'uranus' | 'neptune' | 'pluto';
export type MoonId =
  | 'phobos'
  | 'deimos'
  | 'io'
  | 'europa'
  | 'ganymede'
  | 'callisto'
  | 'mimas'
  | 'enceladus'
  | 'tethys'
  | 'dione'
  | 'rhea'
  | 'titan'
  | 'iapetus'
  | 'miranda'
  | 'ariel'
  | 'umbriel'
  | 'titania'
  | 'oberon'
  | 'triton'
  | 'charon';
export type BodyId = PlanetId | MoonId;

export interface BodyDef {
  id: BodyId;
  name: string;
  /** Mean (volumetric) radius in km. */
  radiusKm: number;
  /** Display colour (sphere tint, marker, orbit line). */
  color: string;
  /** Body this one orbits; null for the Sun. */
  parent: BodyId | null;
  /** GM of the body + parent system, used for the osculating orbit (km³/s²). */
  muKm3s2: number;
  /** Equirectangular surface texture URL (lon −180…180 left to right). */
  texture?: string;
  /** Load the texture only once the body is a few pixels across (moons). */
  lazyTexture?: boolean;
  /** Shape model: a lat/lon grid of radii (public/shapes), loaded with the texture. */
  shape?: string;
  /** Multiplies the texture's brightness (both lit and night side). */
  brightness?: number;
  /** Equatorial ring system, if any (see scene/rings.ts). */
  rings?: 'saturn' | 'uranus' | 'neptune';
}

/** Planet-only GM (km³/s²), for moon orbit lines. */
const PLANET_GM: Partial<Record<BodyId, number>> = {
  mars: GM.mars,
  jupiter: GM.jupiter,
  saturn: GM.saturn,
  uranus: GM.uranus,
  neptune: GM.neptune,
  pluto: 869.6,
};

const tex = (name: string) => `${import.meta.env.BASE_URL}textures/${name}.jpg`;

/**
 * Moons with a global map (Caltech/JPL/USGS Voyager and Viking mosaics, public/textures/moons).
 * Titan has only a fictional map, and Charon only pre-New Horizons guesses, so they keep a colour.
 */
const MOON_TEXTURES = new Set<string>([
  'phobos', 'deimos', 'io', 'europa', 'ganymede', 'callisto', 'mimas', 'enceladus', 'tethys', 'dione', 'rhea',
  'iapetus', 'miranda', 'ariel', 'umbriel', 'titania', 'oberon', 'triton',
]);

/** Irregular moons with a shape model (Ernst et al. 2023, resampled to a 5° radius grid). */
const SHAPES = new Set<string>(['phobos', 'deimos']);


export const BODIES: BodyDef[] = [
  { id: 'sun', name: 'Sun', radiusKm: 695_700, color: '#ffd27a', parent: null, muKm3s2: GM.sun },
  { id: 'mercury', name: 'Mercury', radiusKm: 2_439.7, color: '#a9a39b', parent: 'sun', muKm3s2: GM.sun + GM.mercury, texture: tex('mercury') },
  { id: 'venus', name: 'Venus', radiusKm: 6_051.8, color: '#e6c98f', parent: 'sun', muKm3s2: GM.sun + GM.venus, texture: tex('venus') },
  {
    id: 'earth',
    name: 'Earth',
    radiusKm: 6_371.0,
    color: '#4f8fe6',
    parent: 'sun',
    muKm3s2: GM.sun + GM.earth + GM.moon,
    texture: tex('earth_day'),
    brightness: 0.62, // linear; ≈ 15% dimmer on screen. The Blue Marble map is bright for a planet seen from space.
  },
  { id: 'moon', name: 'Moon', radiusKm: 1_737.4, color: '#c8c8c8', parent: 'earth', muKm3s2: GM.earth + GM.moon, texture: tex('moon') },
  { id: 'mars', name: 'Mars', radiusKm: 3_389.5, color: '#d0643c', parent: 'sun', muKm3s2: GM.sun + GM.mars, texture: tex('mars') },
  { id: 'jupiter', name: 'Jupiter', radiusKm: 69_911, color: '#d8b48a', parent: 'sun', muKm3s2: GM.sun + GM.jupiter, texture: tex('jupiter') },
  {
    id: 'saturn',
    name: 'Saturn',
    radiusKm: 58_232,
    color: '#e3cf9a',
    parent: 'sun',
    muKm3s2: GM.sun + GM.saturn,
    texture: tex('saturn'),
    rings: 'saturn',
  },
  // Uranus and Neptune: no texture; their cloud bands, polar cap and storms are drawn by a shader (planetDetails.ts).
  { id: 'uranus', name: 'Uranus', radiusKm: 25_362, color: '#9fd9e0', parent: 'sun', muKm3s2: GM.sun + GM.uranus, rings: 'uranus' },
  { id: 'neptune', name: 'Neptune', radiusKm: 24_622, color: '#4a6fe0', parent: 'sun', muKm3s2: GM.sun + GM.neptune, rings: 'neptune' },
  { id: 'pluto', name: 'Pluto', radiusKm: 1_188.3, color: '#cbb59a', parent: 'sun', muKm3s2: GM.sun + GM.pluto, texture: tex('pluto'), lazyTexture: true },
  ...moons([
    // id, name, parent, radius km, GM km³/s², colour
    ['phobos', 'Phobos', 'mars', 11.1, 7.1e-4, '#9c8f84'],
    ['deimos', 'Deimos', 'mars', 6.2, 9.6e-5, '#b0a294'],
    ['io', 'Io', 'jupiter', 1821.6, 5959.9, '#e8d36a'],
    ['europa', 'Europa', 'jupiter', 1560.8, 3202.7, '#d9c9a8'],
    ['ganymede', 'Ganymede', 'jupiter', 2634.1, 9887.8, '#a89f92'],
    ['callisto', 'Callisto', 'jupiter', 2410.3, 7179.3, '#7d7366'],
    ['mimas', 'Mimas', 'saturn', 198.2, 2.5, '#c9c9c9'],
    ['enceladus', 'Enceladus', 'saturn', 252.1, 7.21, '#f2f6fa'],
    ['tethys', 'Tethys', 'saturn', 531.1, 41.2, '#dcdcdc'],
    ['dione', 'Dione', 'saturn', 561.4, 73.1, '#cfcfcf'],
    ['rhea', 'Rhea', 'saturn', 763.8, 153.9, '#c7c3be'],
    ['titan', 'Titan', 'saturn', 2574.7, 8978.1, '#e0a54a'],
    ['iapetus', 'Iapetus', 'saturn', 734.5, 120.5, '#a3988a'],
    ['miranda', 'Miranda', 'uranus', 235.8, 4.3, '#bdbdbd'],
    ['ariel', 'Ariel', 'uranus', 578.9, 83.5, '#c4c4c4'],
    ['umbriel', 'Umbriel', 'uranus', 584.7, 85.1, '#8e8e8e'],
    ['titania', 'Titania', 'uranus', 788.9, 226.9, '#b8b0a8'],
    ['oberon', 'Oberon', 'uranus', 761.4, 205.3, '#a69c94'],
    ['triton', 'Triton', 'neptune', 1353.4, 1428.5, '#d8c8c0'],
    ['charon', 'Charon', 'pluto', 606.0, 106.1, '#a8a29a'],
  ]),
];

function moons(rows: [MoonId, string, PlanetId, number, number, string][]): BodyDef[] {
  return rows.map(([id, name, parent, radiusKm, gm, color]) => ({
    id,
    name,
    radiusKm,
    color,
    parent,
    muKm3s2: (PLANET_GM[parent] ?? 0) + gm,
    ...(MOON_TEXTURES.has(id) ? { texture: tex(`moons/${id}`), lazyTexture: true } : {}),
    ...(SHAPES.has(id) ? { shape: `${import.meta.env.BASE_URL}shapes/${id}.json` } : {}),
  }));
}

/** Pluto's share of the Pluto–Charon barycentre offset: Pluto = barycentre − (m_C / m_total)·r_Charon. */
export const CHARON_MASS_FRACTION = 106.1 / 975.5;

export const isMoon = (d: BodyDef) => d.parent !== null && d.parent !== 'sun';

export const BODY_BY_ID = Object.fromEntries(BODIES.map((b) => [b.id, b])) as Record<BodyId, BodyDef>;
