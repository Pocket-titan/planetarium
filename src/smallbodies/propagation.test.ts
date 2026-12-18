import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { AU_KM } from '../math/constants';
import { keplerState, type KeplerElements } from '../math/kepler';
import { decodeElements } from './AsteroidLayer';

/**
 * Checks the built catalog + two-body propagation against JPL Horizons heliocentric
 * ecliptic J2000 vectors (fetched 2026-12-09). Skipped when the catalog hasn't been built.
 *
 * Measured 183 days after the catalog epoch: float32 catalog (SSB1) Ceres 20,400 km, Apophis 24,100 km;
 * u16-quantised catalog (SSB2, refreshed 2026-12-18) Ceres 10,700 km, Apophis 23,100 km.
 * Two-body motion ignores planetary perturbations, so error grows with |t − epoch|.
 */
const DIR = resolve(import.meta.dirname, '../../public/data/asteroids');
const haveCatalog = existsSync(`${DIR}/manifest.json`);

function findByName(fragment: string): { el: KeplerElements; epoch: number } {
  const manifest = JSON.parse(readFileSync(`${DIR}/manifest.json`, 'utf8'));
  for (const c of manifest.chunks) {
    const names = gunzipSync(readFileSync(`${DIR}/${c.names}`)).toString('utf8').split('\n');
    const i = names.findIndex((l: string) => l.split('\t')[0].includes(fragment));
    if (i < 0) continue;
    const src = readFileSync(`${DIR}/${c.file}`);
    const buf = src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength);
    const n = c.count;
    const el = decodeElements(new Float32Array(buf, 8, n), new Uint16Array(buf, 8 + n * 4, n * 4), new Uint16Array(buf, 8 + n * 12, n), i);
    return { el, epoch: manifest.epochJdTdb };
  }
  throw new Error(`${fragment} not found`);
}

function errorKm(fragment: string, jd: number, ref: [number, number, number]): number {
  const { el, epoch } = findByName(fragment);
  const p = keplerState(el, jd - epoch, new Vector3());
  return p.distanceTo(new Vector3(...ref)) * AU_KM;
}

describe.skipIf(!haveCatalog)('asteroid catalog vs JPL Horizons', () => {
  it('Ceres half a year from the epoch: within 50,000 km', () => {
    expect(errorKm('1 Ceres', 2461383.5, [-0.4453694355323933, 2.580176565263192, 0.1637206821804811])).toBeLessThan(50_000);
  });

  it('Apophis half a year from the epoch: within 50,000 km', () => {
    expect(errorKm('Apophis', 2461383.5, [0.759915189107059, -0.01749339574760851, 0.01890159054677298])).toBeLessThan(50_000);
  });

  it('documents two-body drift a decade out (Ceres ~0.04 AU; Apophis diverges after its 2029 Earth flyby)', () => {
    const ceres = errorKm('1 Ceres', 2464845.5, [-1.418222988854484, 2.1328428398128, 0.3308903036242011]);
    const apophis = errorKm('Apophis', 2464845.5, [0.1890365314130213, -0.8746440530129601, 0.03403688714423077]);
    console.info(`2036-06-01 two-body error: Ceres ${Math.round(ceres).toLocaleString()} km, Apophis ${Math.round(apophis).toLocaleString()} km`);
    expect(ceres / AU_KM).toBeLessThan(0.1);
    expect(apophis / AU_KM).toBeGreaterThan(0.1); // if this fails, the propagator gained perturbations — update the docs
  });
});
