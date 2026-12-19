/// <reference lib="webworker" />
/**
 * SGP4 worker: owns a slice of the satellite catalog and propagates it on request.
 * Output positions/velocities are Earth-centred, already rotated from TEME into the app's
 * J2000 ecliptic frame (rotation supplied by the main thread), in km and km/s.
 * Objects not in orbit at the requested time (before launch, after decay, SGP4 failure) get
 * HIDDEN in their x coordinate, as does any physically implausible result. Times beyond the
 * element set's validity window are propagated drag-free on the last known orbit (propagate.ts).
 */
import type { OMMJsonObject, SatRec } from 'satellite.js';
import { buildSatrec as build, maxRadiusOf, propagateSafe, windowDaysOf } from './propagate';
import { HIDDEN, type WorkerRequest, type WorkerResponse } from './protocol';

let baseOmms: OMMJsonObject[] = [];
let omms: OMMJsonObject[] = [];
let base: (SatRec | null)[] = [];
let recs: (SatRec | null)[] = [];
/** Drag-free copies, built on first use (undefined: not built yet). */
let free: (SatRec | null | undefined)[] = [];
/** Per object: trusted distance from the element epoch (days) and maximum plausible radius (km). */
let windowDays = new Float32Array(0);
let maxRadius = new Float32Array(0);

function limits(i: number, rec: SatRec | null): void {
  if (!rec) return;
  windowDays[i] = windowDaysOf(rec);
  maxRadius[i] = maxRadiusOf(rec);
}
function dragFree(i: number): SatRec | null {
  let r = free[i];
  if (r === undefined) r = free[i] = build(omms[i], true);
  return r;
}
let launch: Float64Array<ArrayBufferLike> = new Float64Array(0);
let decay: Float64Array<ArrayBufferLike> = new Float64Array(0);

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (msg.type === 'init') {
    baseOmms = msg.omms;
    omms = baseOmms.slice();
    base = msg.omms.map((o) => build(o));
    recs = base.slice();
    free = new Array(recs.length);
    const failed = base.filter((r) => !r).length;
    windowDays = new Float32Array(recs.length);
    maxRadius = new Float32Array(recs.length);
    recs.forEach((r, i) => limits(i, r));
    launch = msg.launchJd;
    decay = msg.decayJd;
    (self as unknown as Worker).postMessage({ type: 'ready', failed } satisfies WorkerResponse);
    return;
  }

  if (msg.type === 'elements') {
    recs = msg.omms.map((o, i) => {
      const r = o ? build(o) : null;
      omms[i] = r ? o! : baseOmms[i];
      return r ?? base[i];
    });
    free = new Array(recs.length);
    recs.forEach((r, i) => limits(i, r));
    return;
  }

  const { jdUtc, rot: R } = msg;
  const n = recs.length;
  const pos = new Float32Array(n * 3);
  const vel = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const rec = recs[i];
    const ok = rec && jdUtc >= launch[i] && jdUtc <= decay[i];
    const pv = ok ? propagateSafe(rec, () => dragFree(i), jdUtc, windowDays[i], maxRadius[i]) : null;
    if (!pv) {
      pos[3 * i] = HIDDEN;
      continue;
    }
    const p = pv.position, v = pv.velocity;
    // R is row-major [r00 r01 r02 r10 …] of astronomy-engine's rot[i][j]; out_j = Σ_i rot[i][j]·in_i.
    pos[3 * i] = R[0] * p.x + R[3] * p.y + R[6] * p.z;
    pos[3 * i + 1] = R[1] * p.x + R[4] * p.y + R[7] * p.z;
    pos[3 * i + 2] = R[2] * p.x + R[5] * p.y + R[8] * p.z;
    vel[3 * i] = R[0] * v.x + R[3] * v.y + R[6] * v.z;
    vel[3 * i + 1] = R[1] * v.x + R[4] * v.y + R[7] * v.z;
    vel[3 * i + 2] = R[2] * v.x + R[5] * v.y + R[8] * v.z;
  }
  (self as unknown as Worker).postMessage({ type: 'result', id: msg.id, pos, vel } satisfies WorkerResponse, [pos.buffer, vel.buffer]);
};
