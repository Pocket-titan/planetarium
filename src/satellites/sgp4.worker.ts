/// <reference lib="webworker" />
/**
 * SGP4 worker: owns a slice of the satellite catalog and propagates it on request.
 * Output positions/velocities are Earth-centred, already rotated from TEME into the app's
 * J2000 ecliptic frame (rotation supplied by the main thread), in km and km/s.
 * Objects not in orbit at the requested time (before launch, after decay, SGP4 failure) get
 * HIDDEN in their x coordinate. So do objects whose element set is too far from the requested time
 * to be trusted (validityDays: ~30 days for low orbits, where drag makes SGP4 diverge) and any
 * result that is physically implausible for the orbit, so stale elements never put a satellite on
 * a wild orbit.
 */
import { json2satrec, sgp4, type OMMJsonObject, type SatRec } from 'satellite.js';
import { validityDays } from './history';
import { HIDDEN, type WorkerRequest, type WorkerResponse } from './protocol';

let base: (SatRec | null)[] = [];
let recs: (SatRec | null)[] = [];
/** Per object: trusted distance from the element epoch (days) and maximum plausible radius (km). */
let windowDays = new Float32Array(0);
let maxRadius = new Float32Array(0);

function build(o: OMMJsonObject): SatRec | null {
  try {
    return json2satrec(o);
  } catch {
    return null;
  }
}

function limits(i: number, rec: SatRec | null): void {
  if (!rec) return;
  const nRevDay = (rec.no * 1440) / (2 * Math.PI);
  windowDays[i] = validityDays(nRevDay, rec.ecco);
  maxRadius[i] = rec.a * 6378.135 * (1 + rec.ecco) * 1.25 + 200; // apogee with slack
}
let launch: Float64Array<ArrayBufferLike> = new Float64Array(0);
let decay: Float64Array<ArrayBufferLike> = new Float64Array(0);

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (msg.type === 'init') {
    base = msg.omms.map(build);
    recs = base.slice();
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
    recs = msg.omms.map((o, i) => (o ? (build(o) ?? base[i]) : base[i]));
    recs.forEach((r, i) => limits(i, r));
    return;
  }

  const { jdUtc, rot: R } = msg;
  const n = recs.length;
  const pos = new Float32Array(n * 3);
  const vel = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const rec = recs[i];
    const ok = rec && jdUtc >= launch[i] && jdUtc <= decay[i] && Math.abs(jdUtc - rec.jdsatepoch) <= windowDays[i];
    const pv = ok ? sgp4(rec, (jdUtc - rec.jdsatepoch) * 1440) : null;
    const r = pv ? Math.hypot(pv.position.x, pv.position.y, pv.position.z) : 0;
    if (!pv || !(r > 6378.135 + 80 && r < maxRadius[i])) {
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
