/**
 * Shareable links: the view is encoded in the query string, e.g.
 *
 *   ?t=1969-07-20T20:17Z&focus=moon&rate=1h
 *   ?focus=sat:25544&rate=1m&paused=1
 *   ?focus=ast:433                       (numbered asteroid: by number)
 *   ?focus=ast:2024%20YR4                (unnumbered asteroid: by provisional designation)
 *   ?focus=comet:1P/Halley&t=1986-02-09
 *   ?focus=earth&d=42000                 (camera distance in km)
 *   ?focus=moon:802                      (a smaller moon, by NAIF id: Nereid)
 *   ?focus=mission:parker                (a mission, by catalog id)
 *
 * Small objects are referenced by stable identifiers (NORAD ID, number, designation, name), never
 * by catalog index, so links keep working after the data is refreshed.
 */
import { RATE_PRESETS } from '../time/TimeController';

export type FocusRef =
  | { kind: 'body'; id: string }
  | { kind: 'sat'; norad: number }
  | { kind: 'comet'; name: string }
  | { kind: 'ast'; id: string } // number ("433") or provisional designation ("2024 YR4")
  | { kind: 'minor'; naif: number } // one of the smaller moons
  | { kind: 'mission'; id: string }; // a mission by catalog id (tools/missions.py)

export interface LinkState {
  timeMs?: number;
  focus?: FocusRef;
  /** Index into RATE_PRESETS. */
  presetIndex?: number;
  direction?: 1 | -1;
  paused?: boolean;
  distanceKm?: number;
}

/** Short codes for RATE_PRESETS, in the same order. */
export const RATE_CODES = ['1s', '1m', '10m', '1h', '6h', '1d', '1w', '1mo', '1y', '10y', '100y', '1000y'];
if (RATE_CODES.length !== RATE_PRESETS.length) throw new Error('RATE_CODES out of sync with RATE_PRESETS');

/** UTC time to minute precision: "2026-12-18T15:45Z", "-0500-03-01T00:00Z". */
export function formatLinkTime(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const year = (y < 0 ? '-' : '') + String(Math.abs(y)).padStart(4, '0');
  const p = (n: number) => String(n).padStart(2, '0');
  return `${year}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}Z`;
}

export function formatFocus(f: FocusRef): string {
  switch (f.kind) {
    case 'body':
      return f.id;
    case 'sat':
      return `sat:${f.norad}`;
    case 'comet':
      return `comet:${f.name}`;
    case 'ast':
      return `ast:${f.id}`;
    case 'minor':
      return `moon:${f.naif}`;
    case 'mission':
      return `mission:${f.id}`;
  }
}

export function parseFocus(text: string): FocusRef | null {
  const s = text.trim();
  if (!s) return null;
  const colon = s.indexOf(':');
  if (colon < 0) return /^[a-z]+$/i.test(s) ? { kind: 'body', id: s.toLowerCase() } : null;
  const kind = s.slice(0, colon).toLowerCase();
  const rest = s.slice(colon + 1).trim();
  if (!rest) return null;
  if (kind === 'sat') return /^\d+$/.test(rest) ? { kind: 'sat', norad: Number(rest) } : null;
  if (kind === 'comet') return { kind: 'comet', name: rest };
  if (kind === 'ast') return { kind: 'ast', id: rest };
  if (kind === 'mission') return /^[\w-]+$/.test(rest) ? { kind: 'mission', id: rest } : null;
  if (kind === 'moon') return /^\d+$/.test(rest) ? { kind: 'minor', naif: Number(rest) } : null;
  return null;
}

/** Query string (without '?') for a view. */
export function encodeLink(s: LinkState): string {
  const q = new URLSearchParams();
  if (s.timeMs !== undefined) q.set('t', formatLinkTime(s.timeMs));
  if (s.focus) q.set('focus', formatFocus(s.focus));
  if (s.presetIndex !== undefined) q.set('rate', (s.direction === -1 ? '-' : '') + RATE_CODES[s.presetIndex]);
  if (s.paused) q.set('paused', '1');
  if (s.distanceKm !== undefined && Number.isFinite(s.distanceKm)) q.set('d', String(Number(s.distanceKm.toPrecision(3))));
  // Keep ':' and '/' readable; URLSearchParams escapes them, browsers accept them unescaped.
  return q.toString().replace(/%3A/gi, ':').replace(/%2F/gi, '/');
}

/** Parse a query string; unknown or malformed parameters are ignored. */
export function decodeLink(search: string, parseTime: (text: string) => number | null): LinkState {
  const q = new URLSearchParams(search);
  const out: LinkState = {};
  const t = q.get('t');
  if (t) {
    const ms = parseTime(t);
    if (ms !== null) out.timeMs = ms;
  }
  const focus = q.get('focus');
  if (focus) out.focus = parseFocus(focus) ?? undefined;
  const rate = q.get('rate');
  if (rate) {
    const neg = rate.startsWith('-') || rate.startsWith('−');
    const k = RATE_CODES.indexOf(rate.replace(/^[-−+]/, '').toLowerCase());
    if (k >= 0) {
      out.presetIndex = k;
      out.direction = neg ? -1 : 1;
    }
  }
  const paused = q.get('paused');
  if (paused === '1' || paused === 'true') out.paused = true;
  const d = Number(q.get('d'));
  if (q.has('d') && Number.isFinite(d) && d > 0) out.distanceKm = d;
  return out;
}

/**
 * Stable link id for an asteroid from its catalog name: the number for numbered objects
 * ("99942 Apophis (2004 MN4)" → "99942"), else the designation ("(2024 YR4)" → "2024 YR4").
 */
export function asteroidLinkId(name: string): string {
  const num = name.match(/^(\d+)(?:\s|$)/);
  if (num) return num[1];
  const des = name.match(/\(([^)]+)\)/);
  return des ? des[1] : name;
}

/** Does a catalog name match an asteroid link id? */
export function asteroidMatches(name: string, id: string): boolean {
  if (/^\d+$/.test(id)) return name === id || name.startsWith(`${id} `);
  return name.includes(`(${id})`) || name === id;
}
