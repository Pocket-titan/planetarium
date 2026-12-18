/** Satellite display categories; ids must match tools/build_satellites.py. Index = shader category. */
export const SAT_CATEGORIES = [
  { id: 'station', name: 'Space stations', color: '#ffffff' },
  { id: 'starlink', name: 'Starlink', color: '#6fc8ff' },
  { id: 'oneweb', name: 'OneWeb', color: '#b38cff' },
  { id: 'kuiper', name: 'Kuiper', color: '#ffb86b' },
  { id: 'gnss', name: 'Navigation (GNSS)', color: '#6fe39a' },
  { id: 'geo', name: 'Geostationary', color: '#ffd84d' },
  { id: 'debris', name: 'Debris', color: '#ff6b6b' },
  { id: 'rocket', name: 'Rocket bodies', color: '#ff9f43' },
  { id: 'other', name: 'Other satellites', color: '#c9d1e0' },
] as const;

export type SatCategoryId = (typeof SAT_CATEGORIES)[number]['id'];

export const SAT_CATEGORY_INDEX = Object.fromEntries(SAT_CATEGORIES.map((c, i) => [c.id, i])) as Record<SatCategoryId, number>;
