import { describe, expect, it } from 'vitest';
import { EVENT_TYPES, previousEvent } from './events';

const type = (id: string) => EVENT_TYPES.find((t) => t.id === id)!;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const NOW = Date.UTC(2026, 11, 20);

describe('events', () => {
  it('finds the seasons around a date', () => {
    expect(day(type('mar-equinox').next(NOW)!.ms)).toBe('2027-03-20');
    expect(day(previousEvent(type('dec-solstice'), NOW)!.ms)).toBe('2025-12-21');
    expect(day(type('dec-solstice').next(NOW)!.ms)).toBe('2026-12-21');
  });
  it('finds eclipses with their kind', () => {
    const s = type('solar-eclipse').next(NOW)!;
    expect(day(s.ms)).toBe('2027-02-06');
    expect(s.detail).toBe('Annular');
    const t = type('solar-eclipse').next(s.ms)!;
    expect([day(t.ms), t.detail]).toEqual(['2027-08-02', 'Total']);
    // Penumbral lunar eclipses are skipped.
    expect(type('lunar-eclipse').next(NOW)!.detail).not.toBe('Penumbral');
  });
  it('finds oppositions and conjunctions', () => {
    expect(day(type('opp-mars').next(NOW)!.ms)).toBe('2027-02-19');
    expect(day(previousEvent(type('opp-mars'), NOW)!.ms)).toBe('2025-01-16');
    expect(day(type('conj-venus').next(NOW)!.ms)).toMatch(/^2026-10|^2028-0/);
  });
  it('works far from the present', () => {
    expect(day(type('jun-solstice').next(Date.UTC(1600, 0, 1))!.ms)).toMatch(/^1600-06-(20|21)/);
    expect(type('perihelion').next(Date.UTC(2600, 0, 1))!.ms).toBeGreaterThan(Date.UTC(2600, 0, 1));
  });
});
