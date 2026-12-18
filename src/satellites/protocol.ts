import type { OMMJsonObject } from 'satellite.js';

/** Marker in a position's x coordinate for objects that aren't in orbit at the requested time. */
export const HIDDEN = 1e30;

export type WorkerRequest =
  | { type: 'init'; omms: OMMJsonObject[]; launchJd: Float64Array; decayJd: Float64Array }
  | { type: 'propagate'; id: number; jdUtc: number; rot: number[] };

export type WorkerResponse =
  | { type: 'ready'; failed: number }
  | { type: 'result'; id: number; pos: Float32Array; vel: Float32Array };
