import { describe, expect, it } from 'vitest';
import { DAY_S } from '../math/constants';
import { formatSimTime, parseSimTime, precisionForRate, RATE_PRESETS, TimeController, utcMs } from './TimeController';

const range = { minMs: utcMs(-4000, 1, 1), maxMs: utcMs(6000, 1, 1) };

describe('TimeController', () => {
  it('advances by rate × dt and runs backwards when reversed', () => {
    const t = new TimeController(range, utcMs(2000, 1, 1));
    t.presetIndex = RATE_PRESETS.findIndex((p) => p.seconds === DAY_S);
    t.tick(2);
    expect(t.timeMs).toBe(utcMs(2000, 1, 3));
    t.direction = -1;
    t.tick(1);
    expect(t.timeMs).toBe(utcMs(2000, 1, 2));
  });

  it('does not move when paused and resumes at the set rate', () => {
    const t = new TimeController(range, 0);
    t.faster();
    t.togglePause();
    t.tick(1);
    expect(t.timeMs).toBe(0);
    expect(t.velocity).toBe(7 * DAY_S);
    t.togglePause();
    t.tick(1);
    expect(t.timeMs).toBe(7 * DAY_S * 1000);
  });

  it('reverses when slowing down past real time, then runs backwards faster', () => {
    const t = new TimeController(range, 0);
    t.presetIndex = 1;
    t.slower();
    expect(t.velocity).toBe(1);
    t.slower();
    expect(t.velocity).toBe(-1);
    t.slower();
    expect(t.velocity).toBe(-60);
    t.faster();
    t.faster();
    expect(t.velocity).toBe(1);
    expect(t.rateLabel()).toBe('+real time');
  });

  it('glides to a seek target, then plays on from there', () => {
    const t = new TimeController(range, utcMs(2000, 1, 1));
    const target = utcMs(1600, 1, 1);
    t.seek(target);
    t.tick(1 / 60);
    expect(t.seeking).toBe(true);
    expect(t.timeMs).toBeLessThan(utcMs(2000, 1, 1));
    expect(t.timeMs).toBeGreaterThan(target);
    let frames = 0;
    while (t.seeking && frames < 600) {
      t.tick(1 / 60);
      frames++;
    }
    expect(t.timeMs).toBe(target);
    expect(frames).toBeLessThan(150); // under 2.5 s to settle, even for 400 years
    t.tick(1);
    expect(t.timeMs).toBe(target + DAY_S * 1000);
  });

  it('plays when the speed is changed while paused', () => {
    const t = new TimeController(range, range.minMs + DAY_S * 1000 * 400);
    t.paused = true;
    t.faster();
    expect(t.paused).toBe(false);
    t.paused = true;
    t.slower();
    expect(t.paused).toBe(false);
  });

  it('plays away from the range edge it stopped at', () => {
    const t = new TimeController(range, range.maxMs);
    t.paused = true;
    t.togglePause();
    expect(t.direction).toBe(-1);
  });

  it('clamps at the range edge and pauses', () => {
    const t = new TimeController(range, range.maxMs - 1000);
    t.presetIndex = RATE_PRESETS.length - 1;
    t.tick(1);
    expect(t.timeMs).toBe(range.maxMs);
    expect(t.paused).toBe(true);
    expect(t.hitLimit).toBe(true);
  });

  it('steps rate presets within bounds', () => {
    const t = new TimeController(range, 0);
    for (let i = 0; i < 50; i++) t.faster();
    expect(t.rate).toBe(RATE_PRESETS.at(-1)!.seconds);
    for (let i = 0; i < 50; i++) t.slower();
    expect(t.rate).toBe(-RATE_PRESETS.at(-1)!.seconds);
  });
});

describe('date formatting/parsing', () => {
  it('round-trips modern and negative years', () => {
    for (const text of ['2026-12-09 15:04 UTC', '−0500-03-21 00:00 UTC', '0000-01-01 12:00 UTC']) {
      const ms = parseSimTime(text);
      expect(ms).not.toBeNull();
      expect(formatSimTime(ms!)).toBe(text);
    }
  });

  it('accepts short forms and rejects garbage', () => {
    expect(parseSimTime('1969-07-20')).toBe(utcMs(1969, 7, 20));
    expect(parseSimTime('1969-07-20T20:17')).toBe(utcMs(1969, 7, 20, 20, 17));
    expect(parseSimTime('-1200-1-1')).toBe(utcMs(-1200, 1, 1));
    expect(parseSimTime('2026')).toBe(utcMs(2026, 1, 1));
    expect(parseSimTime('2026-02')).toBe(utcMs(2026, 2, 1));
    expect(parseSimTime('-0500')).toBe(utcMs(-500, 1, 1));
    expect(parseSimTime('2026-13')).toBeNull();
    expect(parseSimTime('yesterday')).toBeNull();
    expect(parseSimTime('2020-13-01')).toBeNull();
  });

  it('formats at every precision', () => {
    const t = utcMs(2026, 12, 9, 15, 4, 59);
    expect(formatSimTime(t)).toBe('2026-12-09 15:04 UTC');
    expect(formatSimTime(t, 'hour')).toBe('2026-12-09 15h UTC');
    expect(formatSimTime(t, 'day')).toBe('2026-12-09');
    expect(formatSimTime(t, 'month')).toBe('Dec 2026');
    expect(formatSimTime(utcMs(-500, 3, 21), 'year')).toBe('−0500');
  });
});

describe('precisionForRate', () => {
  it('never lets the shown digits change more than ~2×/s', () => {
    expect(precisionForRate(0)).toBe('minute');
    expect(precisionForRate(60)).toBe('minute');
    expect(precisionForRate(3600)).toBe('hour');
    expect(precisionForRate(-DAY_S)).toBe('day');
    expect(precisionForRate(7 * DAY_S)).toBe('month');
    expect(precisionForRate(365.25 * DAY_S)).toBe('year');
  });
});
