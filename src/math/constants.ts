/** Astronomical unit in km (IAU 2012, exact). */
export const AU_KM = 149_597_870.7;
export const DAY_S = 86_400;
export const JULIAN_YEAR_S = 365.25 * DAY_S;
export const DEG = Math.PI / 180;

/** Gravitational parameters GM in km³/s² (JPL DE440 / IAU values). */
export const GM = {
  sun: 1.32712440041e11,
  mercury: 22_031.868,
  venus: 324_858.592,
  earth: 398_600.435,
  moon: 4_902.800,
  mars: 42_828.375,
  jupiter: 126_712_764.1,
  saturn: 37_940_584.8,
  uranus: 5_794_556.4,
  neptune: 6_836_527.1,
  pluto: 975.5, // Pluto + Charon system
} as const;
