/**
 * "More information" links for the info panel title: Wikipedia for the Sun, planets and moons,
 * JPL's Small-Body Database for asteroids and comets, N2YO's live tracker for satellites.
 */
import type { BodyId } from '../ephemeris/bodies';

export interface InfoLink {
  url: string;
  site: string;
}

const WIKI = 'https://en.wikipedia.org/wiki/';

/** Wikipedia article titles where the plain name is ambiguous. */
const WIKI_TITLES: Partial<Record<BodyId, string>> = {
  mercury: 'Mercury_(planet)',
  phobos: 'Phobos_(moon)',
  deimos: 'Deimos_(moon)',
  io: 'Io_(moon)',
  europa: 'Europa_(moon)',
  ganymede: 'Ganymede_(moon)',
  callisto: 'Callisto_(moon)',
  mimas: 'Mimas_(moon)',
  tethys: 'Tethys_(moon)',
  dione: 'Dione_(moon)',
  rhea: 'Rhea_(moon)',
  titan: 'Titan_(moon)',
  iapetus: 'Iapetus_(moon)',
  miranda: 'Miranda_(moon)',
  ariel: 'Ariel_(moon)',
  titania: 'Titania_(moon)',
  oberon: 'Oberon_(moon)',
  triton: 'Triton_(moon)',
  charon: 'Charon_(moon)',
};

export function bodyLink(id: BodyId, name: string): InfoLink {
  return { url: WIKI + (WIKI_TITLES[id] ?? encodeURIComponent(name.replace(/ /g, '_'))), site: 'Wikipedia' };
}

/**
 * A smaller moon. Named moons' articles are almost all titled "Name (moon)"; provisional ones
 * ("S/2019 S 1") by the designation. Wikipedia's search jumps straight to an exact title match
 * and otherwise lists results, so a missing article degrades gracefully.
 */
export function minorMoonLink(name: string): InfoLink {
  const query = /^S\/\d{4} /.test(name) ? name : `${name} (moon)`;
  return { url: `${WIKI}Special:Search?go=Go&search=${encodeURIComponent(query)}`, site: 'Wikipedia' };
}

/** JPL Small-Body Database lookup; `sstr` is a number, designation or comet designation. */
export function sbdbLink(sstr: string): InfoLink {
  return { url: `https://ssd.jpl.nasa.gov/tools/sbdb_lookup.html#/?sstr=${encodeURIComponent(sstr)}`, site: 'JPL Small-Body Database' };
}

/** "1P/Halley" → "1P"; "C/2020 F3 (NEOWISE)" → "C/2020 F3"; "P/2020 G1 (Pimentel)" → "P/2020 G1". */
export function cometDesignation(name: string): string {
  const periodic = name.match(/^(\d+[PDI])(?:-\w+)?\//);
  if (periodic) return periodic[1];
  return name.replace(/\s*\(.*\)\s*$/, '').trim();
}

export function satelliteLink(norad: number | string): InfoLink {
  return { url: `https://www.n2yo.com/satellite/?s=${norad}`, site: 'N2YO (live tracker)' };
}
