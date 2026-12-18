import * as Astronomy from 'astronomy-engine';

const DEG = Math.PI / 180;
const _date = new Date();

/**
 * UTC (ms since the Unix epoch) → TDB seconds past J2000, the time argument of JPL ephemerides.
 * UTC → TT uses astronomy-engine's ΔT model (leap seconds / Earth rotation history); TDB − TT is the
 * standard periodic term (≤ 1.7 ms).
 */
export function tdbSecondsPastJ2000(utcMs: number): number {
  _date.setTime(utcMs);
  const ttDays = Astronomy.MakeTime(_date).tt;
  const g = (357.53 + 0.98560028 * ttDays) * DEG;
  return ttDays * 86400 + 0.001657 * Math.sin(g) + 0.000014 * Math.sin(2 * g);
}

/** TDB Julian date for a UTC time. */
export function jdTdb(utcMs: number): number {
  return 2451545.0 + tdbSecondsPastJ2000(utcMs) / 86400;
}
