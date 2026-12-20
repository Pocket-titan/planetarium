/** SBDB orbit class codes, in the order stored in the binary (see tools/build_asteroids.py). */
export const CLASS_CODES = ['AST', 'IEO', 'ATE', 'APO', 'AMO', 'MCA', 'IMB', 'MBA', 'OMB', 'TJN', 'CEN', 'TNO', 'PAA', 'HYA'] as const;
export type ClassCode = (typeof CLASS_CODES)[number];

export const CLASS_NAMES: Record<ClassCode, string> = {
  AST: 'Asteroid (other orbit)',
  IEO: 'Atira asteroid (near-Earth)',
  ATE: 'Aten asteroid (near-Earth)',
  APO: 'Apollo asteroid (near-Earth)',
  AMO: 'Amor asteroid (near-Earth)',
  MCA: 'Mars-crossing asteroid',
  IMB: 'Inner main-belt asteroid',
  MBA: 'Main-belt asteroid',
  OMB: 'Outer main-belt asteroid',
  TJN: 'Jupiter trojan',
  CEN: 'Centaur',
  TNO: 'Trans-Neptunian object',
  PAA: 'Object on a parabolic orbit',
  HYA: 'Object on a hyperbolic orbit',
};

export interface ClassGroup {
  id: string;
  name: string;
  codes: ClassCode[];
  color: string;
}

/** Display groups: one colour + one toggle each. */
export const CLASS_GROUPS: ClassGroup[] = [
  { id: 'neo', name: 'Near-Earth asteroids', codes: ['IEO', 'ATE', 'APO', 'AMO'], color: '#ff5b4d' },
  { id: 'mca', name: 'Mars-crossing asteroids', codes: ['MCA'], color: '#ffa24a' },
  { id: 'mb', name: 'Main-belt asteroids', codes: ['IMB', 'MBA', 'OMB'], color: '#8aa6dc' },
  { id: 'tjn', name: 'Jupiter trojans', codes: ['TJN'], color: '#6fdc8c' },
  { id: 'cen', name: 'Centaurs', codes: ['CEN'], color: '#d38cff' },
  { id: 'tno', name: 'Trans-Neptunian objects', codes: ['TNO'], color: '#4fd1d9' },
  { id: 'other', name: 'Other asteroids', codes: ['AST', 'PAA', 'HYA'], color: '#b5b5b5' },
];

export function groupOfClass(classIndex: number): ClassGroup {
  const code = CLASS_CODES[classIndex] ?? 'AST';
  return CLASS_GROUPS.find((g) => g.codes.includes(code))!;
}

/** H is stored as a u8 in 1/7 mag steps from −2; 255 = unknown. */
export const H_UNKNOWN = 255;
export const decodeH = (code: number): number | null => (code === H_UNKNOWN ? null : code / 7 - 2);
