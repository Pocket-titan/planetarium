import { Vector3 } from 'three';
import type { BodyId } from '../ephemeris/bodies';
import { DAY_S, GM } from '../math/constants';
import { propagateState } from '../math/kepler';
import { fetchBytes, fetchJson } from '../util/fetchData';

/** One target of a mission: an app body id, or "sb:<number or comet designation>". */
export interface MissionTarget {
  body: string;
  name?: string;
  role: string;
  date: string | null;
}

export interface Mission {
  id: string;
  name: string;
  agency: string;
  launch: string | null;
  end: string | null;
  status: 'active' | 'en route' | 'ended' | 'failed' | 'lost';
  targets: MissionTarget[];
  wiki: string;
  cospar: string | null;
  horizons: number | null;
  trajectory: { file: string; t0: number; t1: number; samples: number; centers: number[] } | null;
}

/** Horizons centre ids used by tools/build_missions.py → app body and GM (km³/s²). */
export const CENTER_BODY: Record<number, BodyId> = {
  10: 'sun', 199: 'mercury', 299: 'venus', 399: 'earth', 301: 'moon', 499: 'mars', 599: 'jupiter',
  699: 'saturn', 799: 'uranus', 899: 'neptune', 999: 'pluto', 606: 'titan', 503: 'ganymede',
};
const CENTER_GM: Record<number, number> = {
  10: GM.sun, 199: GM.mercury, 299: GM.venus, 399: GM.earth, 301: GM.moon, 499: GM.mars, 599: GM.jupiter,
  699: GM.saturn, 799: GM.uranus, 899: GM.neptune, 999: 869.3, 606: 8978.1, 503: 9887.8,
};

export const STATUS_LABEL: Record<Mission['status'], string> = {
  active: 'Active',
  'en route': 'En route',
  ended: 'Ended',
  failed: 'Failed',
  lost: 'Contact lost',
};

/** Where a craft is: relative to a centre body (km, km/s). */
export interface CraftState {
  center: BodyId;
  centerId: number;
  rel: Vector3;
  vel: Vector3;
  /** False before the first or after the last sample (the state is then the nearest sample's). */
  inFlight: boolean;
}

/**
 * A spacecraft trajectory: daily (hourly near flybys) states from JPL Horizons, each relative to
 * the body whose sphere of influence the craft was in. Between samples the craft moves on a
 * two-body orbit about that body, propagated from the nearest sample.
 */
export class Trajectory {
  readonly t: Float64Array;
  private readonly rec: Float64Array;
  private readonly r0 = new Vector3();
  private readonly v0 = new Vector3();

  constructor(buf: Float64Array) {
    this.rec = buf;
    const n = buf.length / 8;
    this.t = new Float64Array(n);
    for (let k = 0; k < n; k++) this.t[k] = buf[8 * k];
  }

  get count(): number {
    return this.t.length;
  }
  get t0(): number {
    return this.t[0];
  }
  get t1(): number {
    return this.t[this.t.length - 1];
  }

  centerId(k: number): number {
    return this.rec[8 * k + 1];
  }

  /** Raw sample k: position and velocity relative to its centre. */
  sample(k: number, pos: Vector3, vel?: Vector3): number {
    const o = 8 * k;
    pos.set(this.rec[o + 2], this.rec[o + 3], this.rec[o + 4]);
    vel?.set(this.rec[o + 5], this.rec[o + 6], this.rec[o + 7]);
    return this.rec[o + 1];
  }

  /** Index of the sample nearest to `tDays` (TDB days past J2000). */
  nearest(tDays: number): number {
    const t = this.t;
    let lo = 0, hi = t.length - 1;
    if (tDays <= t[0]) return 0;
    if (tDays >= t[hi]) return hi;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (t[mid] <= tDays) lo = mid;
      else hi = mid;
    }
    return tDays - t[lo] < t[hi] - tDays ? lo : hi;
  }

  /** State at `tDays`, propagated from the nearest sample about its centre. */
  stateAt(tDays: number, out: CraftState): CraftState {
    const k = this.nearest(tDays);
    const cid = this.sample(k, this.r0, this.v0);
    out.centerId = cid;
    out.center = CENTER_BODY[cid] ?? 'sun';
    out.inFlight = tDays >= this.t0 && tDays <= this.t1;
    const dt = out.inFlight ? (tDays - this.t[k]) * DAY_S : 0;
    propagateState(this.r0, this.v0, CENTER_GM[cid] ?? GM.sun, dt, out.rel, out.vel);
    return out;
  }

  /** Propagate sample k by `dtDays` about its centre (for drawing smooth paths between samples). */
  propagateSample(k: number, dtDays: number, pos: Vector3): Vector3 {
    const cid = this.sample(k, this.r0, this.v0);
    return propagateState(this.r0, this.v0, CENTER_GM[cid] ?? GM.sun, dtDays * DAY_S, pos);
  }

  gm(cid: number): number {
    return CENTER_GM[cid] ?? GM.sun;
  }
}

/** The mission catalog (tools/build_missions.py), with trajectories loaded on demand. */
export class MissionCatalog {
  missions: Mission[] = [];
  error: string | null = null;
  private readonly byTarget = new Map<string, number[]>();
  private readonly trajectories = new Map<number, Promise<Trajectory | null>>();

  constructor(private readonly baseUrl: string) {}

  async load(): Promise<void> {
    try {
      const json = await fetchJson<{ missions: Mission[] }>(`${this.baseUrl}/index.json.gz`);
      this.missions = json.missions;
    } catch (err) {
      this.error = 'Mission catalog not built (npm run data:missions).';
      console.warn('[missions]', err);
      return;
    }
    this.missions.forEach((m, i) => {
      for (const t of m.targets) {
        const list = this.byTarget.get(t.body) ?? [];
        if (!list.includes(i)) list.push(i);
        this.byTarget.set(t.body, list);
      }
    });
  }

  /** Missions to a body ("mars", or "sb:433" / "sb:1P"), newest launch first. */
  forTarget(key: string): number[] {
    const list = [...(this.byTarget.get(key) ?? [])];
    return list.sort((a, b) => (this.missions[b].launch ?? '9999').localeCompare(this.missions[a].launch ?? '9999'));
  }

  indexOf(id: string): number {
    return this.missions.findIndex((m) => m.id === id);
  }

  trajectory(i: number): Promise<Trajectory | null> {
    let p = this.trajectories.get(i);
    if (!p) {
      const m = this.missions[i];
      p = m.trajectory
        ? fetchBytes(`${this.baseUrl}/${m.trajectory.file}`)
            .then((buf) => new Trajectory(new Float64Array(buf)))
            .catch((err) => {
              console.warn('[missions] trajectory', m.id, err);
              return null;
            })
        : Promise.resolve(null);
      this.trajectories.set(i, p);
    }
    return p;
  }
}

/** The role and date of a mission at a target, e.g. "orbiter · 2006". */
export function roleAt(m: Mission, key: string): MissionTarget | undefined {
  return m.targets.find((t) => t.body === key);
}

/** Wikipedia and NASA NSSDCA links for a mission. */
export function missionLinks(m: Mission): { wiki: string; nssdca: string | null } {
  return {
    wiki: `https://en.wikipedia.org/wiki/${encodeURIComponent(m.wiki).replace(/%2F/g, '/')}`,
    nssdca: m.cospar ? `https://nssdc.gsfc.nasa.gov/nmc/spacecraft/display.action?id=${m.cospar}` : null,
  };
}
