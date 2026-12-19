import type { BodyId } from './bodies';

/**
 * Astronomical symbols, as listed in the IAU Style Manual (Wilkins 1989, table 4) and used by
 * NASA. The trailing U+FE0E asks for the text glyph, so ♀ ♂ don't render as coloured emoji.
 */
export const BODY_SYMBOLS: Partial<Record<BodyId, string>> = {
  sun: '☉',
  mercury: '☿',
  venus: '♀',
  earth: '⊕',
  moon: '☾',
  mars: '♂',
  jupiter: '♃',
  saturn: '♄',
  uranus: '♅',
  neptune: '♆',
  pluto: '♇',
};

export function bodySymbol(id: BodyId): string | undefined {
  const s = BODY_SYMBOLS[id];
  return s ? s + '︎' : undefined;
}

/**
 * One-line classification under a body's name. Only established terms with a citable source:
 * - Sun: spectral type G2 V (NASA Sun Fact Sheet), i.e. a main-sequence (dwarf) star.
 * - Planets: IAU 2006 Resolution B5 (planet / dwarf planet); terrestrial planet, gas giant and
 *   ice giant as used by NASA Science's planet pages.
 * - Pluto: dwarf planet (IAU 2006 B5/B6), in the Kuiper belt.
 * - Galilean moons: the IAU name for Jupiter's four large moons.
 * - Ocean world: moons with evidence of a present-day subsurface ocean, per NASA's Roadmaps to Ocean
 *   Worlds (Hendrix et al. 2019, Astrobiology 19:1): Europa, Ganymede, Enceladus, Titan.
 * - Retrograde: orbit opposite to the planet's rotation (Triton).
 */
const BODY_CLASSES: Partial<Record<BodyId, string>> = {
  sun: 'G2 V main-sequence star',
  mercury: 'Terrestrial planet',
  venus: 'Terrestrial planet',
  earth: 'Terrestrial planet',
  moon: 'Moon of Earth',
  mars: 'Terrestrial planet',
  jupiter: 'Gas giant',
  saturn: 'Gas giant',
  uranus: 'Ice giant',
  neptune: 'Ice giant',
  pluto: 'Dwarf planet · Kuiper belt',
  phobos: 'Moon of Mars',
  deimos: 'Moon of Mars',
  io: 'Galilean moon of Jupiter',
  europa: 'Galilean moon of Jupiter · ocean world',
  ganymede: 'Galilean moon of Jupiter · ocean world',
  callisto: 'Galilean moon of Jupiter',
  mimas: 'Moon of Saturn',
  enceladus: 'Moon of Saturn · ocean world',
  tethys: 'Moon of Saturn',
  dione: 'Moon of Saturn',
  rhea: 'Moon of Saturn',
  titan: 'Moon of Saturn · ocean world',
  iapetus: 'Moon of Saturn',
  miranda: 'Moon of Uranus',
  ariel: 'Moon of Uranus',
  umbriel: 'Moon of Uranus',
  titania: 'Moon of Uranus',
  oberon: 'Moon of Uranus',
  triton: 'Retrograde moon of Neptune',
  charon: 'Moon of Pluto',
};

export function bodyClass(id: BodyId): string | undefined {
  return BODY_CLASSES[id];
}

/**
 * Smaller moons: JPL's satellite mean-element tables refer irregular satellites' orbits to the
 * ecliptic and regular ones to their Laplace plane, so JPL's own grouping decides "irregular".
 */
export function minorMoonClass(planetName: string, irregular: boolean, inclinationDeg: number): string {
  const retro = inclinationDeg > 90;
  if (irregular) return `Irregular moon of ${planetName}${retro ? ' · retrograde' : ''}`;
  return `${retro ? 'Retrograde moon' : 'Moon'} of ${planetName}`;
}
