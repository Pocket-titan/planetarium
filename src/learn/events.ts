import * as Astronomy from 'astronomy-engine';
import { AU_KM } from '../math/constants';

/**
 * Astronomical events to jump to, found with astronomy-engine's searches (seasons, apsides,
 * eclipses, oppositions, conjunctions). For any time, each type gives the previous and the next
 * occurrence. All times are UTC milliseconds.
 */

export type EventGroup = 'Seasons' | 'Earth’s orbit' | 'Eclipses' | 'Planets';

export type EventView =
  | { kind: 'season' }
  | { kind: 'apsis' }
  | { kind: 'solar-eclipse' }
  | { kind: 'lunar-eclipse' }
  | { kind: 'alignment'; planet: 'mercury' | 'venus' | 'mars' | 'jupiter' | 'saturn' };

export interface EventType {
  id: string;
  group: EventGroup;
  name: string;
  /** Short explanation shown when the event is chosen. */
  explain: string;
  view: EventView;
  /** First occurrence strictly after `ms`, or null outside the searchable range. */
  next(ms: number): EventHit | null;
  /** Typical spacing (days), to know how far back to look for the previous one. */
  spacingDays: number;
}

export interface EventHit {
  ms: number;
  /** Extra detail, e.g. the eclipse kind or the planet's distance. */
  detail?: string;
}

const DAY_MS = 86_400_000;
const time = (ms: number) => Astronomy.MakeTime(new Date(ms));
const msOf = (t: Astronomy.AstroTime) => t.date.getTime();

function season(key: 'mar_equinox' | 'jun_solstice' | 'sep_equinox' | 'dec_solstice') {
  return (ms: number): EventHit | null => {
    const year = new Date(ms).getUTCFullYear();
    for (const y of [year, year + 1]) {
      const t = msOf(Astronomy.Seasons(y)[key]);
      if (t > ms) return { ms: t };
    }
    return null;
  };
}

function apsis(kind: 0 | 1) {
  return (ms: number): EventHit | null => {
    let a = Astronomy.SearchPlanetApsis(Astronomy.Body.Earth, time(ms + 1000));
    for (let i = 0; i < 3 && a.kind !== kind; i++) a = Astronomy.NextPlanetApsis(Astronomy.Body.Earth, a);
    return { ms: msOf(a.time), detail: `${((a.dist_au * AU_KM) / 1e6).toFixed(1)} million km` };
  };
}

const KIND_NAMES: Record<string, string> = { total: 'Total', annular: 'Annular', partial: 'Partial', penumbral: 'Penumbral' };

function solarEclipse(ms: number): EventHit | null {
  const e = Astronomy.SearchGlobalSolarEclipse(time(ms + 1000));
  return { ms: msOf(e.peak), detail: KIND_NAMES[e.kind] };
}

function lunarEclipse(ms: number): EventHit | null {
  // Penumbral eclipses barely dim the Moon: skip them.
  let e = Astronomy.SearchLunarEclipse(time(ms + 1000));
  for (let i = 0; i < 12 && e.kind === Astronomy.EclipseKind.Penumbral; i++) e = Astronomy.NextLunarEclipse(e.peak);
  return { ms: msOf(e.peak), detail: KIND_NAMES[e.kind] };
}

const BODY = { mercury: Astronomy.Body.Mercury, venus: Astronomy.Body.Venus, mars: Astronomy.Body.Mars, jupiter: Astronomy.Body.Jupiter, saturn: Astronomy.Body.Saturn };

/** Heliocentric longitude difference 0° from Earth: opposition (outer planets) or inferior conjunction (inner). */
function relLon(planet: keyof typeof BODY, target: number) {
  return (ms: number): EventHit | null => {
    const t = Astronomy.SearchRelativeLongitude(BODY[planet], target, time(ms + 60_000));
    const d = Astronomy.GeoVector(BODY[planet], t, false).Length();
    return { ms: msOf(t), detail: `${d.toFixed(2)} AU from Earth` };
  };
}

const opposition = (planet: 'mars' | 'jupiter' | 'saturn', name: string, every: string, spacingDays: number): EventType => ({
  id: `opp-${planet}`,
  group: 'Planets',
  name: `${name} opposition`,
  explain: `Earth passes between the Sun and ${name}. ${name} is opposite the Sun in our sky: up all night, closest and brightest. It happens every ${every}.`,
  view: { kind: 'alignment', planet },
  next: relLon(planet, 0),
  spacingDays,
});

export const EVENT_TYPES: EventType[] = [
  {
    id: 'mar-equinox',
    group: 'Seasons',
    name: 'March equinox',
    explain:
      'The Sun crosses the celestial equator heading north. Earth’s axis tilts neither towards nor away from the Sun, so the day–night line runs through both poles: day and night are about equal everywhere. Spring begins in the north, autumn in the south.',
    view: { kind: 'season' },
    next: season('mar_equinox'),
    spacingDays: 366,
  },
  {
    id: 'jun-solstice',
    group: 'Seasons',
    name: 'June solstice',
    explain:
      'Earth’s north pole tilts furthest towards the Sun (23.4°). The Sun stands overhead at the Tropic of Cancer and never sets inside the Arctic Circle: the longest day in the north, the shortest in the south.',
    view: { kind: 'season' },
    next: season('jun_solstice'),
    spacingDays: 366,
  },
  {
    id: 'sep-equinox',
    group: 'Seasons',
    name: 'September equinox',
    explain:
      'The Sun crosses the celestial equator heading south. Again the axis tilts neither towards nor away from the Sun and day and night are about equal everywhere. Autumn begins in the north, spring in the south.',
    view: { kind: 'season' },
    next: season('sep_equinox'),
    spacingDays: 366,
  },
  {
    id: 'dec-solstice',
    group: 'Seasons',
    name: 'December solstice',
    explain:
      'Earth’s south pole tilts furthest towards the Sun. The Sun stands overhead at the Tropic of Capricorn and never sets inside the Antarctic Circle: the longest day in the south, the shortest in the north.',
    view: { kind: 'season' },
    next: season('dec_solstice'),
    spacingDays: 366,
  },
  {
    id: 'perihelion',
    group: 'Earth’s orbit',
    name: 'Perihelion',
    explain:
      'Earth’s closest point to the Sun, in early January: during northern winter. Earth’s orbit is nearly circular (3% closer than at aphelion), so the seasons come from the tilt of its axis, not its distance.',
    view: { kind: 'apsis' },
    next: apsis(0),
    spacingDays: 366,
  },
  {
    id: 'aphelion',
    group: 'Earth’s orbit',
    name: 'Aphelion',
    explain: 'Earth’s farthest point from the Sun, in early July: during northern summer.',
    view: { kind: 'apsis' },
    next: apsis(1),
    spacingDays: 366,
  },
  {
    id: 'solar-eclipse',
    group: 'Eclipses',
    name: 'Solar eclipse',
    explain:
      'The new Moon passes between the Sun and Earth. Its dark core shadow (umbra) reaches Earth only along a narrow track: a total eclipse. When the Moon is far from Earth the umbra falls short and a ring of Sun stays visible: an annular eclipse. The wider penumbra gives a partial eclipse. Eclipses are rare because the Moon’s orbit is tilted 5° to Earth’s.',
    view: { kind: 'solar-eclipse' },
    next: solarEclipse,
    spacingDays: 200,
  },
  {
    id: 'lunar-eclipse',
    group: 'Eclipses',
    name: 'Lunar eclipse',
    explain:
      'The full Moon passes through Earth’s shadow. Inside the umbra it is lit only by sunlight bent through Earth’s atmosphere — every sunrise and sunset at once — which turns it red. Unlike a solar eclipse, it is visible from the whole night side of Earth.',
    view: { kind: 'lunar-eclipse' },
    next: lunarEclipse,
    spacingDays: 400,
  },
  opposition('mars', 'Mars', '~26 months', 800),
  opposition('jupiter', 'Jupiter', '~13 months', 410),
  opposition('saturn', 'Saturn', '~1 year and 2 weeks', 390),
  {
    id: 'conj-venus',
    group: 'Planets',
    name: 'Venus inferior conjunction',
    explain:
      'Venus passes between Earth and the Sun, every ~584 days. Its orbit is tilted 3.4°, so it usually passes just above or below the Sun as seen from Earth; when it lines up exactly we see a transit (next: December 2117).',
    view: { kind: 'alignment', planet: 'venus' },
    next: relLon('venus', 0),
    spacingDays: 600,
  },
  {
    id: 'conj-mercury',
    group: 'Planets',
    name: 'Mercury inferior conjunction',
    explain: 'Mercury passes between Earth and the Sun, three or four times a year (every ~116 days). About 13 times a century it lines up exactly: a transit (next: November 2032).',
    view: { kind: 'alignment', planet: 'mercury' },
    next: relLon('mercury', 0),
    spacingDays: 130,
  },
];

/** The last occurrence strictly before `ms`. */
export function previousEvent(type: EventType, ms: number): EventHit | null {
  let from = ms - type.spacingDays * DAY_MS;
  for (let tries = 0; tries < 4; tries++) {
    let hit = type.next(from);
    let last: EventHit | null = null;
    for (let i = 0; hit && hit.ms < ms && i < 50; i++) {
      last = hit;
      hit = type.next(hit.ms);
    }
    if (last) return last;
    from -= type.spacingDays * DAY_MS * 2;
  }
  return null;
}

/** Vector from the Sun to `body` at `ms` in the J2000 ecliptic frame (AU), as the scene uses. */
export function helioEcliptic(body: 'earth' | 'moon' | keyof typeof BODY, ms: number): Astronomy.Vector {
  const b = body === 'earth' ? Astronomy.Body.Earth : body === 'moon' ? Astronomy.Body.Moon : BODY[body];
  return Astronomy.RotateVector(Astronomy.Rotation_EQJ_ECL(), Astronomy.HelioVector(b, time(ms)));
}
