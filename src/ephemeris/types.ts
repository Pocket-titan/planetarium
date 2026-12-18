import type { Vector3 } from 'three';
import type { BodyId } from './bodies';

/**
 * State in the world frame: heliocentric, J2000 mean ecliptic, +Z = ecliptic north.
 * Position in km, velocity in km/s. Components are float64 (plain JS numbers).
 */
export interface State {
  pos: Vector3;
  vel: Vector3;
}

export interface Orientation {
  /** Unit vector of the body's north pole, in the world frame. */
  north: Vector3;
  /** Unit vector from the body's centre through (0° lat, 0° lon), in the world frame. */
  meridian: Vector3;
  /** Prime meridian rotation angle W (degrees), IAU convention. */
  spinDeg: number;
}

export interface EphemerisRange {
  /** Hard limits: time is clamped to this range. */
  minMs: number;
  maxMs: number;
  /** Range where the provider is at its best; outside it the UI warns about precision. */
  preciseMinMs: number;
  preciseMaxMs: number;
}

/**
 * Any source of body positions as a pure function of time. Phase 1 uses astronomy-engine;
 * Phase 4 swaps in JPL DE440/441 Chebyshev segments behind this same interface.
 */
export interface EphemerisProvider<Id extends string = BodyId> {
  readonly name: string;
  readonly range: EphemerisRange;
  readonly bodies: readonly Id[];
  /** Write the heliocentric state of `id` at `timeMs` into `out` and return it. */
  state(id: Id, timeMs: number, out: State): State;
  /** Write the rotational orientation of `id` at `timeMs` into `out` and return it. */
  orientation(id: Id, timeMs: number, out: Orientation): Orientation;
}
