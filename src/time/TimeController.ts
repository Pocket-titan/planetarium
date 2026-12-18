import { DAY_S, JULIAN_YEAR_S } from '../math/constants';

export interface RatePreset {
  /** Simulated seconds per real second. */
  seconds: number;
  label: string;
}

export const RATE_PRESETS: RatePreset[] = [
  { seconds: 1, label: 'real time' },
  { seconds: 60, label: '1 min/s' },
  { seconds: 3600, label: '1 hour/s' },
  { seconds: 6 * 3600, label: '6 hours/s' },
  { seconds: DAY_S, label: '1 day/s' },
  { seconds: 7 * DAY_S, label: '1 week/s' },
  { seconds: 30 * DAY_S, label: '1 month/s' },
  { seconds: JULIAN_YEAR_S, label: '1 year/s' },
  { seconds: 10 * JULIAN_YEAR_S, label: '10 years/s' },
  { seconds: 100 * JULIAN_YEAR_S, label: '100 years/s' },
  { seconds: 1000 * JULIAN_YEAR_S, label: '1000 years/s' },
];

/** Jog slider: |x| in (0,1] maps logarithmically onto this range of rates (sim s per real s). */
const JOG_MIN = 3600;
const JOG_MAX = 1000 * JULIAN_YEAR_S;

export interface TimeRange {
  minMs: number;
  maxMs: number;
}

/**
 * Owns simulation time. Time is a float64 count of milliseconds since the Unix epoch (UTC,
 * proleptic Gregorian). Nothing is integrated: the scene is a pure function of `timeMs`,
 * so any rate or direction is equally cheap.
 */
export class TimeController {
  timeMs: number;
  paused = false;
  /** Index into RATE_PRESETS. */
  presetIndex = 4;
  direction: 1 | -1 = 1;
  /** Jog value in [-1, 1]; 0 = inactive. Overrides the preset rate while non-zero. */
  jog = 0;
  /** Set when the last tick hit the edge of the supported range. */
  hitLimit = false;

  constructor(
    readonly range: TimeRange,
    startMs = Date.now(),
  ) {
    this.timeMs = clamp(startMs, range.minMs, range.maxMs);
  }

  /** Effective rate in simulated seconds per real second (signed, 0 when paused). */
  get rate(): number {
    if (this.jog !== 0) {
      const mag = JOG_MIN * Math.pow(JOG_MAX / JOG_MIN, Math.abs(this.jog));
      return Math.sign(this.jog) * mag;
    }
    if (this.paused) return 0;
    return this.direction * RATE_PRESETS[this.presetIndex].seconds;
  }

  tick(realDtSeconds: number): void {
    const next = this.timeMs + this.rate * realDtSeconds * 1000;
    const clamped = clamp(next, this.range.minMs, this.range.maxMs);
    this.hitLimit = clamped !== next;
    if (this.hitLimit && this.jog === 0) this.paused = true;
    this.timeMs = clamped;
  }

  faster(): void {
    this.presetIndex = Math.min(RATE_PRESETS.length - 1, this.presetIndex + 1);
    this.paused = false;
  }

  slower(): void {
    this.presetIndex = Math.max(0, this.presetIndex - 1);
    this.paused = false;
  }

  reverse(): void {
    this.direction = this.direction === 1 ? -1 : 1;
    this.paused = false;
  }

  togglePause(): void {
    this.paused = !this.paused;
  }

  setTime(ms: number): void {
    this.timeMs = clamp(ms, this.range.minMs, this.range.maxMs);
  }

  /** Jump to the present and play forward in real time. */
  now(): void {
    this.setTime(Date.now());
    this.presetIndex = 0;
    this.direction = 1;
    this.paused = false;
  }

  setJog(x: number): void {
    this.jog = clamp(x, -1, 1);
  }

  /** Human-readable rate, e.g. "−1 day/s", "paused", or "+37.2 years/s" while jogging. */
  rateLabel(): string {
    if (this.jog === 0) {
      if (this.paused) return 'paused';
      const sign = this.direction === 1 ? '+' : '−';
      return `${sign}${RATE_PRESETS[this.presetIndex].label}`;
    }
    return formatRate(this.rate);
  }
}

export function formatRate(rate: number): string {
  const sign = rate < 0 ? '−' : '+';
  const r = Math.abs(rate);
  const units: [number, string][] = [
    [JULIAN_YEAR_S, 'years'],
    [DAY_S, 'days'],
    [3600, 'hours'],
    [60, 'min'],
    [1, 's'],
  ];
  for (const [size, name] of units) {
    if (r >= size) return `${sign}${(r / size).toPrecision(3)} ${name}/s`;
  }
  return `${sign}${r.toPrecision(3)} s/s`;
}

/** Milliseconds since the Unix epoch for a UTC calendar date; supports negative years. */
export function utcMs(year: number, month = 1, day = 1, hour = 0, minute = 0, second = 0): number {
  const d = new Date(Date.UTC(2000, month - 1, day, hour, minute, second));
  d.setUTCFullYear(year);
  return d.getTime();
}

export type ClockPrecision = 'minute' | 'hour' | 'day' | 'month' | 'year';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Coarsest-useful display precision for a playback rate: the finest unit whose digits change at
 * most about twice per second, so the clock stays readable at any speed.
 */
export function precisionForRate(rateSimSecondsPerSecond: number): ClockPrecision {
  const r = Math.abs(rateSimSecondsPerSecond);
  if (r <= 120) return 'minute';
  if (r <= 2 * 3600) return 'hour';
  if (r <= 2 * DAY_S) return 'day';
  if (r <= 60 * DAY_S) return 'month';
  return 'year';
}

/**
 * Format a time at the given precision, e.g. "2026-12-09 15:04 UTC", "2026-12-09 15h UTC",
 * "2026-12-09", "Dec 2026", "2026". Uses astronomical year numbering (year 0 = 1 BCE,
 * −1 = 2 BCE) and the proleptic Gregorian calendar.
 */
export function formatSimTime(ms: number, precision: ClockPrecision = 'minute'): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const year = y < 0 ? `−${String(-y).padStart(4, '0')}` : String(y).padStart(4, '0');
  const p = (n: number) => String(n).padStart(2, '0');
  const date = `${year}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
  switch (precision) {
    case 'year':
      return year;
    case 'month':
      return `${MONTHS[d.getUTCMonth()]} ${year}`;
    case 'day':
      return date;
    case 'hour':
      return `${date} ${p(d.getUTCHours())}h UTC`;
    default:
      return `${date} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
  }
}

/**
 * Parse "YYYY-MM-DD", "YYYY-MM-DD HH:MM[:SS]" or "YYYY-MM-DDTHH:MM", with an optional
 * leading minus sign on the year. Returns null if the text isn't a valid date.
 */
export function parseSimTime(text: string): number | null {
  const m = text
    .trim()
    .replace('−', '-')
    .match(/^(-?\d{1,6})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s*UTC|Z)?$/i);
  if (!m) return null;
  const [, y, mo, d, h = '0', mi = '0', s = '0'] = m;
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31 || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) {
    return null;
  }
  return utcMs(Number(y), month, day, Number(h), Number(mi), Number(s));
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}
