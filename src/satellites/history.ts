import type { OMMJsonObject } from 'satellite.js';
import { fetchBytes, fetchJson } from '../util/fetchData';

/**
 * Historical element sets (tools/build_sat_history.py): one snapshot file per week, holding for
 * each object the element set nearest the middle of that week. Used when the displayed time is
 * far from the catalog's own (current) element sets.
 */

export interface HistoryManifest {
  version: number;
  generated: string;
  source: string;
  j0: number;
  weeks: number[];
  objects: number;
  /** Weeks fetched from Space-Track so far. */
  windows: number;
}

const UNIX_EPOCH_JD = 2440587.5;

/** How far from its epoch an element set is trusted; keep in sync with tools/build_sat_history.py. */
export function validityDays(meanMotionRevDay: number, ecc: number): number {
  const n = (meanMotionRevDay * 2 * Math.PI) / 86400;
  const a = Math.cbrt(398600.4418 / (n * n));
  const perigee = a * (1 - ecc) - 6378.135;
  return perigee < 600 ? 30 : perigee < 2000 ? 90 : 365;
}

export function weekOf(jdUtc: number, j0: number): number {
  return Math.floor((jdUtc - j0) / 7);
}

/** Decode a week's snapshot into element sets, keyed by catalog index (objects not in the catalog are skipped). */
export function decodeSnapshot(buf: ArrayBuffer, indexOfNorad: Map<number, number>): Map<number, OMMJsonObject> {
  const view = new DataView(buf);
  if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== 'SH01') throw new Error('satellite history: bad magic');
  const count = view.getUint32(4, true);
  const mid = view.getFloat64(8, true);
  const out = new Map<number, OMMJsonObject>();
  for (let k = 0; k < count; k++) {
    const o = 16 + k * 40;
    const norad = view.getUint32(o, true);
    const index = indexOfNorad.get(norad);
    if (index === undefined) continue;
    const f = (j: number) => view.getFloat32(o + 4 + 4 * j, true);
    const epochJd = mid + f(0);
    out.set(index, {
      OBJECT_NAME: '',
      OBJECT_ID: '',
      EPOCH: new Date((epochJd - UNIX_EPOCH_JD) * 86_400_000).toISOString(),
      MEAN_MOTION: f(1),
      ECCENTRICITY: f(2),
      INCLINATION: f(3),
      RA_OF_ASC_NODE: f(4),
      ARG_OF_PERICENTER: f(5),
      MEAN_ANOMALY: f(6),
      EPHEMERIS_TYPE: 0,
      CLASSIFICATION_TYPE: 'U',
      NORAD_CAT_ID: norad,
      ELEMENT_SET_NO: 999,
      REV_AT_EPOCH: 0,
      BSTAR: f(7),
      MEAN_MOTION_DOT: f(8),
      MEAN_MOTION_DDOT: 0,
    } as OMMJsonObject);
  }
  return out;
}

export class SatelliteHistory {
  manifest: HistoryManifest | null = null;
  private weeks = new Set<number>();
  private readonly cache = new Map<number, Map<number, OMMJsonObject>>();
  private readonly loading = new Map<number, Promise<Map<number, OMMJsonObject> | null>>();

  constructor(private readonly base: string) {}

  async load(): Promise<void> {
    try {
      this.manifest = await fetchJson<HistoryManifest>(`${this.base}manifest.json`);
      this.weeks = new Set(this.manifest.weeks);
    } catch {
      this.manifest = null; // no history published: the catalog's own elements (with validity windows) only
    }
  }

  has(week: number): boolean {
    return this.weeks.has(week);
  }

  cached(week: number): Map<number, OMMJsonObject> | null {
    return this.cache.get(week) ?? null;
  }

  /** Fetch (once) and decode a week's snapshot; keeps the last few in memory. */
  fetch(week: number, indexOfNorad: Map<number, number>): Promise<Map<number, OMMJsonObject> | null> {
    const hit = this.cache.get(week);
    if (hit) return Promise.resolve(hit);
    let p = this.loading.get(week);
    if (!p) {
      p = fetchBytes(`${this.base}w${week}.bin`)
        .then((buf) => {
          const snap = decodeSnapshot(buf, indexOfNorad);
          this.cache.set(week, snap);
          while (this.cache.size > 6) this.cache.delete(this.cache.keys().next().value!);
          return snap;
        })
        .catch((err) => {
          console.warn('[satellites] history week', week, err);
          return null;
        })
        .finally(() => this.loading.delete(week));
      this.loading.set(week, p);
    }
    return p;
  }
}
