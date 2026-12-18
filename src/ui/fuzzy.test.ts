import { describe, expect, it } from 'vitest';
import { editDistance, matchScore, normalizeName } from './fuzzy';

const score = (q: string, name: string, fuzzy = true) => matchScore(normalizeName(q), normalizeName(name), fuzzy);

describe('fuzzy matching', () => {
  it('normalizes punctuation and case', () => {
    expect(normalizeName('C/2020 F3 (NEOWISE)')).toBe('c 2020 f3 neowise');
    expect(normalizeName('ʻOumuamua')).toBe('oumuamua');
  });

  it('ranks exact > prefix > word prefix > substring', () => {
    expect(score('mars', 'Mars')).toBeGreaterThan(score('mars', 'Mars-crosser 1'));
    expect(score('mars', 'Mars-crosser 1')).toBeGreaterThan(score('mars', 'Big Mars'));
    expect(score('mars', 'Big Mars')).toBeGreaterThan(score('mars', 'Amarsx'));
  });

  it('tolerates typos and abbreviations', () => {
    expect(score('jupyter', 'Jupiter')).toBeGreaterThan(0);
    expect(score('satrun', 'Saturn')).toBeGreaterThan(0); // transposition
    expect(score('nhorizons', 'New Horizons')).toBeGreaterThan(0);
    expect(score('2020f3', 'C/2020 F3 (NEOWISE)')).toBeGreaterThan(0);
    expect(score('xyz', 'Mars')).toBe(0);
  });

  it('can disable fuzzy tiers for large catalogs', () => {
    expect(score('jupyter', 'Jupiter', false)).toBe(0);
    expect(score('star', 'STARLINK-1007', false)).toBeGreaterThan(0);
  });

  it('edit distance', () => {
    expect(editDistance('kitten', 'sitting', 3)).toBe(3);
    expect(editDistance('ab', 'ba', 2)).toBe(1);
    expect(editDistance('abc', 'xyzxyz', 1)).toBe(2);
  });
});
