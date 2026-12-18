/// <reference lib="webworker" />
/**
 * SGP4 worker: owns a slice of the satellite catalog and propagates it on request.
 * Output positions/velocities are Earth-centred, already rotated from TEME into the app's
 * J2000 ecliptic frame (rotation supplied by the main thread), in km and km/s.
 * Objects not in orbit at the requested time (before launch, after decay, SGP4 failure) get
 * HIDDEN in their x coordinate.
 */
import { json2satrec, sgp4, type SatRec } from 'satellite.js';
import { HIDDEN, type WorkerRequest, type WorkerResponse } from './protocol';

let recs: (SatRec | null)[] = [];
let launch: Float64Array<ArrayBufferLike> = new Float64Array(0);
let decay: Float64Array<ArrayBufferLike> = new Float64Array(0);

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (msg.type === 'init') {
    let failed = 0;
    recs = msg.omms.map((o) => {
      try {
        return json2satrec(o);
      } catch {
        failed++;
        return null;
      }
    });
    launch = msg.launchJd;
    decay = msg.decayJd;
    (self as unknown as Worker).postMessage({ type: 'ready', failed } satisfies WorkerResponse);
    return;
  }

  const { jdUtc, rot: R } = msg;
  const n = recs.length;
  const pos = new Float32Array(n * 3);
  const vel = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const rec = recs[i];
    const pv = rec && jdUtc >= launch[i] && jdUtc <= decay[i] ? sgp4(rec, (jdUtc - rec.jdsatepoch) * 1440) : null;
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
