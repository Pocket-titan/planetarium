import { describe, expect, it } from 'vitest';
import { parseSimTime, utcMs } from '../time/TimeController';
import { asteroidLinkId, asteroidMatches, decodeLink, encodeLink, formatLinkTime } from './link';

describe('share links', () => {
  it('round-trips a full view', () => {
    const state = {
      timeMs: utcMs(1969, 7, 20, 20, 17),
      focus: { kind: 'body', id: 'moon' } as const,
      presetIndex: 3, // 1 hour/s
      direction: -1 as const,
      paused: true,
      distanceKm: 12345.678,
    };
    const qs = encodeLink(state);
    expect(qs).toBe('t=1969-07-20T20:17Z&focus=moon&rate=-1h&paused=1&d=12300');
    expect(decodeLink(qs, parseSimTime)).toEqual({ ...state, distanceKm: 12300 });
  });

  it('encodes the 10 min/s rate', () => {
    const qs = encodeLink({ presetIndex: 2, direction: 1 });
    expect(qs).toBe('rate=10m');
    expect(decodeLink(qs, parseSimTime).presetIndex).toBe(2);
  });

  it('formats years before 1000 and BCE', () => {
    expect(formatLinkTime(utcMs(812, 3, 1))).toBe('0812-03-01T00:00Z');
    const bce = formatLinkTime(utcMs(-500, 3, 1));
    expect(bce).toBe('-0500-03-01T00:00Z');
    expect(parseSimTime(bce)).toBe(utcMs(-500, 3, 1));
  });

  it('keeps small-object ids readable and parses them back', () => {
    expect(encodeLink({ focus: { kind: 'sat', norad: 25544 } })).toBe('focus=sat:25544');
    expect(encodeLink({ focus: { kind: 'comet', name: '1P/Halley' } })).toBe('focus=comet:1P/Halley');
    expect(decodeLink('focus=comet:1P/Halley', parseSimTime).focus).toEqual({ kind: 'comet', name: '1P/Halley' });
    expect(decodeLink('focus=ast:2024%20YR4', parseSimTime).focus).toEqual({ kind: 'ast', id: '2024 YR4' });
    expect(encodeLink({ focus: { kind: 'minor', naif: 802 } })).toBe('focus=moon:802');
    expect(decodeLink('focus=moon:802', parseSimTime).focus).toEqual({ kind: 'minor', naif: 802 });
    expect(decodeLink('focus=moon', parseSimTime).focus).toEqual({ kind: 'body', id: 'moon' });
    expect(decodeLink('focus=Mars', parseSimTime).focus).toEqual({ kind: 'body', id: 'mars' });
  });

  it('ignores junk', () => {
    expect(decodeLink('t=yesterday&rate=fast&d=-3&focus=sat:abc', parseSimTime)).toEqual({});
    expect(decodeLink('t=2026-12-18', parseSimTime).timeMs).toBe(utcMs(2026, 12, 18));
  });

  it('identifies asteroids by number or designation', () => {
    expect(asteroidLinkId('99942 Apophis (2004 MN4)')).toBe('99942');
    expect(asteroidLinkId('(2024 YR4)')).toBe('2024 YR4');
    expect(asteroidMatches('433 Eros (A898 PA)', '433')).toBe(true);
    expect(asteroidMatches('4330 Vivaldi (1982 UU8)', '433')).toBe(false);
    expect(asteroidMatches('(2024 YR4)', '2024 YR4')).toBe(true);
  });
});
