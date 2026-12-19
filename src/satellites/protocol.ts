import type { OMMJsonObject } from 'satellite.js';

/** Marker in a position's x coordinate for objects that aren't in orbit at the requested time. */
export const HIDDEN = 1e30;

export type WorkerRequest =
  | { type: 'init'; omms: OMMJsonObject[]; launchJd: Float64Array; decayJd: Float64Array }
  /** Replace element sets (historical snapshot): one entry per object in the worker's slice, null = the catalog's own. */
  | { type: 'elements'; omms: (OMMJsonObject | null)[] }
  | { type: 'propagate'; id: number; jdUtc: number; rot: number[] };

export type WorkerResponse =
  | { type: 'ready'; failed: number }
  | { type: 'result'; id: number; pos: Float32Array; vel: Float32Array };
