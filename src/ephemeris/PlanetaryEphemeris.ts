import { Vector3 } from 'three';
import { AstronomyEngineProvider } from './AstronomyEngineProvider';
import { BODIES, BODY_BY_ID, CHARON_MASS_FRACTION, type BodyId, type PlanetId } from './bodies';
import type { ChebyshevEphemeris } from './ChebyshevEphemeris';
import type { MoonModels } from './moons';
import { tdbSecondsPastJ2000 } from './timescales';
import type { EphemerisProvider, EphemerisRange, Orientation, State } from './types';

/** DE body name for planets whose DE target is the body itself (or its system barycentre). */
const DE_PLANET: Partial<Record<PlanetId, string>> = {
  mercury: 'mercury',
  venus: 'venus',
  mars: 'mars',
  jupiter: 'jupiter',
  saturn: 'saturn',
  uranus: 'uranus',
  neptune: 'neptune',
};

export type EphemerisSource = 'DE440' | 'VSOP87';

/**
 * The app's ephemeris: JPL DE440 (re-fitted Chebyshev chunks, ~0.5 km) wherever its chunk is
 * loaded, astronomy-engine (VSOP87, ~1′) elsewhere — outside 1550–2650, or while a chunk downloads.
 * Moons: Galilean from L1.2, others from JPL mean elements, added to their planet.
 * World frame: heliocentric J2000 ecliptic, km and km/s.
 */
export class PlanetaryEphemeris implements EphemerisProvider {
  readonly name = 'DE440 + VSOP87 fallback';
  readonly bodies: BodyId[] = BODIES.map((b) => b.id);
  readonly range: EphemerisRange;

  private readonly ae = new AstronomyEngineProvider();
  private cacheTdb = NaN;
  private readonly sun: State = { pos: new Vector3(), vel: new Vector3() };
  private readonly tmp: State = { pos: new Vector3(), vel: new Vector3() };
  private readonly tmp2: State = { pos: new Vector3(), vel: new Vector3() };
  private readonly parentState: State = { pos: new Vector3(), vel: new Vector3() };

  constructor(
    private readonly de: ChebyshevEphemeris,
    private readonly moons: MoonModels,
  ) {
    this.range = { ...this.ae.range };
  }

  /** Call once the DE manifest has loaded, to report its span as the precise range. */
  refreshRange(): void {
    const m = this.de.manifest;
    if (!m) return;
    const toMs = (tdb: number) => (tdb / 86400 + 2451545.0 - 2440587.5) * 86_400_000;
    this.range.preciseMinMs = toMs(m.t0);
    this.range.preciseMaxMs = toMs(m.t1);
  }

  /** Which ephemeris answers at this time (also kicks off chunk loading). */
  source(timeMs: number): EphemerisSource {
    const tdb = tdbSecondsPastJ2000(timeMs);
    this.de.request(tdb);
    return this.de.ready(tdb) ? 'DE440' : 'VSOP87';
  }

  state(id: BodyId, timeMs: number, out: State): State {
    const def = BODY_BY_ID[id];
    if (def.parent && def.parent !== 'sun' && id !== 'moon') {
      // A planetary moon: planet centre + moon model.
      this.state(def.parent, timeMs, this.parentState);
      const tdbDays = tdbSecondsPastJ2000(timeMs) / 86400;
      if (!this.moons.relState(id, timeMs, tdbDays, out.pos, out.vel)) {
        out.pos.set(0, 0, 0);
        out.vel.set(0, 0, 0);
      }
      out.pos.add(this.parentState.pos);
      out.vel.add(this.parentState.vel);
      return out;
    }
    const planet = id as PlanetId;
    const tdb = tdbSecondsPastJ2000(timeMs);
    if (!this.de.ready(tdb)) {
      this.de.request(tdb);
      return this.ae.state(planet, timeMs, out);
    }
    if (this.cacheTdb !== tdb) {
      this.de.evaluate('sun', tdb, this.sun.pos, this.sun.vel);
      this.cacheTdb = tdb;
    }
    if (planet === 'sun') {
      out.pos.set(0, 0, 0);
      out.vel.set(0, 0, 0);
      return out;
    }
    const deName = DE_PLANET[planet];
    if (deName) {
      this.de.evaluate(deName, tdb, out.pos, out.vel);
    } else if (planet === 'earth' || planet === 'moon') {
      this.de.evaluate('emb', tdb, out.pos, out.vel);
      this.de.evaluate(planet === 'earth' ? 'earth_emb' : 'moon_emb', tdb, this.tmp.pos, this.tmp.vel);
      out.pos.add(this.tmp.pos);
      out.vel.add(this.tmp.vel);
    } else if (planet === 'pluto') {
      // DE gives the Pluto–Charon barycentre; shift to Pluto's centre using Charon's orbit.
      this.de.evaluate('pluto_bary', tdb, out.pos, out.vel);
      if (this.moons.relState('charon', timeMs, tdb / 86400, this.tmp2.pos, this.tmp2.vel)) {
        out.pos.addScaledVector(this.tmp2.pos, -CHARON_MASS_FRACTION);
        out.vel.addScaledVector(this.tmp2.vel, -CHARON_MASS_FRACTION);
      }
    }
    out.pos.sub(this.sun.pos);
    out.vel.sub(this.sun.vel);
    return out;
  }

  orientation(id: BodyId, timeMs: number, out: Orientation): Orientation {
    const def = BODY_BY_ID[id];
    if (def.parent && def.parent !== 'sun' && id !== 'moon') {
      // Major moons are tidally locked: north ≈ orbit normal, prime meridian faces the planet.
      const tdbDays = tdbSecondsPastJ2000(timeMs) / 86400;
      this.moons.relState(id, timeMs, tdbDays, this.tmp.pos, this.tmp.vel);
      out.north.crossVectors(this.tmp.pos, this.tmp.vel).normalize();
      out.meridian.copy(this.tmp.pos).negate().normalize();
      out.spinDeg = 0;
      return out;
    }
    return this.ae.orientation(id as PlanetId, timeMs, out);
  }
}
