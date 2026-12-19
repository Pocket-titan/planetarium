/**
 * SGP4 with a fallback for times far from the element epoch. Within the validity window
 * (validityDays) the elements are propagated as published. Beyond it, drag (B*) makes SGP4
 * diverge for low orbits, so the object is propagated on its last known orbit without drag:
 * an illustrative position (right altitude and orbital plane, with J2 precession), not a real one.
 * Shared by the worker and the main thread so both apply the same rules.
 */
import { json2satrec, sgp4, type OMMJsonObject, type SatRec } from 'satellite.js';
import { validityDays } from './history';

export const EARTH_RADIUS_SGP4 = 6378.135;

export function buildSatrec(o: OMMJsonObject, dragFree = false): SatRec | null {
  try {
    return json2satrec(dragFree ? { ...o, BSTAR: 0 } : o);
  } catch {
    return null;
  }
}

export interface PropagatedState {
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  /** True when outside the validity window (drag-free extrapolation). */
  extrapolated: boolean;
}

/** Days from the epoch within which the published elements are trusted. */
export function windowDaysOf(rec: SatRec): number {
  return validityDays((rec.no * 1440) / (2 * Math.PI), rec.ecco);
}

/** Largest plausible distance from Earth's centre (apogee with slack), km. */
export function maxRadiusOf(rec: SatRec): number {
  return rec.a * EARTH_RADIUS_SGP4 * (1 + rec.ecco) * 1.25 + 200;
}

/**
 * Position at `jdUtc`, or null if SGP4 fails or the result is physically implausible.
 * `dragFree` is called (and should cache) only when the time is outside the window.
 */
export function propagateSafe(rec: SatRec, dragFree: () => SatRec | null, jdUtc: number, windowDays = windowDaysOf(rec), maxRadius = maxRadiusOf(rec)): PropagatedState | null {
  const extrapolated = Math.abs(jdUtc - rec.jdsatepoch) > windowDays;
  const r0 = extrapolated ? dragFree() : rec;
  if (!r0) return null;
  const pv = sgp4(r0, (jdUtc - r0.jdsatepoch) * 1440);
  if (!pv) return null;
  const r = Math.hypot(pv.position.x, pv.position.y, pv.position.z);
  if (!(r > EARTH_RADIUS_SGP4 + 80 && r < maxRadius)) return null;
  return { position: pv.position, velocity: pv.velocity, extrapolated };
}
