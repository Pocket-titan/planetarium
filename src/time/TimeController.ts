import { DAY_S, JULIAN_YEAR_S } from '../math/constants';

export interface RatePreset {
  /** Simulated seconds per real second. */
  seconds: number;
  label: string;
}

export const RATE_PRESETS: RatePreset[] = [
  { seconds: 1, label: 'real time' },
  { seconds: 60, label: '1 min/s' },
  { seconds: 600, label: '10 min/s' },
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

/** The default rate, +1 day/s. */
export const DEFAULT_PRESET_INDEX = RATE_PRESETS.findIndex((p) => p.seconds === DAY_S);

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
  /** Index into RATE_PRESETS (default: +1 day/s). */
  presetIndex = DEFAULT_PRESET_INDEX;
  direction: 1 | -1 = 1;
  /** Set when the last tick hit the edge of the supported range. */
  hitLimit = false;
  /** Where a smooth seek is heading (null when not seeking). */
  targetMs: number | null = null;
  /** Current seek speed, simulated ms per real second. */
  private seekVel = 0;

  constructor(
    readonly range: TimeRange,
    startMs = Date.now(),
  ) {
    this.timeMs = clamp(startMs, range.minMs, range.maxMs);
  }

  /** Effective rate in simulated seconds per real second (signed, 0 when paused; the glide speed while seeking). */
  get rate(): number {
    if (this.targetMs !== null) return this.seekVel / 1000;
    return this.paused ? 0 : this.velocity;
  }

  get seeking(): boolean {
    return this.targetMs !== null;
  }

  /** The set (signed) rate, whether or not time is paused. */
  get velocity(): number {
    return this.direction * RATE_PRESETS[this.presetIndex].seconds;
  }

  tick(realDtSeconds: number): void {
    if (this.targetMs !== null) {
      this.glide(realDtSeconds);
      return;
    }
    const next = this.timeMs + this.rate * realDtSeconds * 1000;
    const clamped = clamp(next, this.range.minMs, this.range.maxMs);
    this.hitLimit = clamped !== next;
    if (this.hitLimit) this.paused = true;
    this.timeMs = clamped;
  }

  /**
   * One step along the signed rate ladder: … −1 day/s, …, −real time, +real time, …, +1 day/s …
   * Stepping back from the slowest forward rate reverses; further steps run backwards faster.
   * Changing the speed while paused also plays (you pick a speed to see it).
   */
  faster(): void {
    if (this.direction === 1) this.presetIndex = Math.min(RATE_PRESETS.length - 1, this.presetIndex + 1);
    else if (this.presetIndex === 0) this.direction = 1;
    else this.presetIndex--;
    this.paused = false;
  }

  slower(): void {
    if (this.direction === -1) this.presetIndex = Math.min(RATE_PRESETS.length - 1, this.presetIndex + 1);
    else if (this.presetIndex === 0) this.direction = -1;
    else this.presetIndex--;
    this.paused = false;
  }

  togglePause(): void {
    this.paused = !this.paused;
    // Playing from the edge of the range in the direction of that edge would stop at once.
    if (!this.paused && this.atEdge(this.direction)) this.direction = this.direction === 1 ? -1 : 1;
  }

  /** True if time sits at the range edge that the given direction runs into. */
  atEdge(direction: 1 | -1): boolean {
    return direction === 1 ? this.timeMs >= this.range.maxMs : this.timeMs <= this.range.minMs;
  }

  /** Jump to a time instantly. */
  setTime(ms: number): void {
    this.timeMs = clamp(ms, this.range.minMs, this.range.maxMs);
    this.targetMs = null;
    this.seekVel = 0;
  }

  /**
   * Glide to a time: the clock sweeps there in well under a second whatever the distance, so the
   * scene visibly moves through the intervening time. Calling again mid-way (e.g. while dragging
   * the timeline) retargets without a jolt. Playback resumes from the target.
   */
  seek(ms: number): void {
    this.targetMs = clamp(ms, this.range.minMs, this.range.maxMs);
    this.hitLimit = false;
  }

  /** Critically damped spring towards targetMs (as Unity's SmoothDamp). */
  private glide(dt: number): void {
    const target = this.targetMs!;
    const omega = 2 / SEEK_SMOOTH_TIME;
    const x = omega * dt;
    const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = this.timeMs - target;
    const temp = (this.seekVel + omega * change) * dt;
    this.seekVel = (this.seekVel - omega * temp) * decay;
    this.timeMs = target + (change + temp) * decay;
    // Done once the remainder is too small to see at the speed it's going.
    if (Math.abs(this.timeMs - target) < 60_000 + Math.abs(this.seekVel) * 0.02) this.setTime(target);
  }

  /** Go to the present and play forward in real time. */
  now(): void {
    this.seek(Date.now());
    this.presetIndex = 0;
    this.direction = 1;
    this.paused = false;
  }

  /** The set rate, e.g. "+1 day/s" or "−real time". */
  rateLabel(): string {
    const sign = this.direction === 1 ? '+' : '−';
    return `${sign}${RATE_PRESETS[this.presetIndex].label}`;
  }
}

/** Smoothing time of a seek, in real seconds (it settles in roughly 4× this). */
const SEEK_SMOOTH_TIME = 0.18;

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
  if (r <= 1200) return 'minute'; // up to 10 min/s, minutes still read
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
 * Parse "YYYY", "YYYY-MM", "YYYY-MM-DD", "YYYY-MM-DD HH:MM[:SS]" or "YYYY-MM-DDTHH:MM", with an
 * optional leading minus sign on the year; a missing month or day means the first. Returns null
 * if the text isn't a valid date.
 */
export function parseSimTime(text: string): number | null {
  const m = text
    .trim()
    .replace('−', '-')
    .match(/^(-?\d{1,6})(?:-(\d{1,2})(?:-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?)?)?(?:\s*UTC|Z)?$/i);
  if (!m) return null;
  const [, y, mo = '1', d = '1', h = '0', mi = '0', s = '0'] = m;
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
