import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { CHARON_MASS_FRACTION } from './bodies';
import { ChebyshevEphemeris, type ChebyshevManifest } from './ChebyshevEphemeris';
import { MoonModels } from './moons';

/**
 * Built ephemeris + moon models vs JPL Horizons (heliocentric / planetocentric, ecliptic J2000,
 * km, TDB; fetched 2026-12-09). Skipped if the data hasn't been built.
 */
const DATA = resolve(import.meta.dirname, '../../public/data');
const have = existsSync(`${DATA}/ephemeris/manifest.json`) && existsSync(`${DATA}/moons/moons.json`);
const tdbOf = (jd: number) => (jd - 2451545.0) * 86400;
const JD = 2461383.5; // 2026-12-09 00:00 TDB
const UTC_MS = Date.UTC(2026, 11, 9) - 69_184; // same instant in UTC (TT − UTC = 69.184 s)

const de = new ChebyshevEphemeris('');
const moons = new MoonModels('');

function helio(body: string, tdb: number): Vector3 {
  const p = new Vector3(), s = new Vector3();
  expect(de.evaluate(body, tdb, p)).toBe(true);
  expect(de.evaluate('sun', tdb, s)).toBe(true);
  return p.sub(s);
}

describe.skipIf(!have)('DE440 chunks vs Horizons', () => {
  beforeAll(() => {
    const manifest = JSON.parse(readFileSync(`${DATA}/ephemeris/manifest.json`, 'utf8')) as ChebyshevManifest;
    de.manifest = manifest;
    for (const c of manifest.chunks) {
      const buf = readFileSync(`${DATA}/ephemeris/${c.file}`);
      de.addChunk(c.file, new Float64Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
    }
    moons.ingest(JSON.parse(readFileSync(`${DATA}/moons/moons.json`, 'utf8')));
  });

  it('Mars (heliocentric) within 1 km, velocity within 0.1 m/s', () => {
    const tdb = tdbOf(JD);
    expect(helio('mars', tdb).distanceTo(new Vector3(-1.14883958313114e8, 2.150298108838968e8, 7.323147422010928e6))).toBeLessThan(1);
    const v = new Vector3(), vs = new Vector3();
    de.evaluate('mars', tdb, new Vector3(), v);
    de.evaluate('sun', tdb, new Vector3(), vs);
    expect(v.sub(vs).distanceTo(new Vector3(-20.45467615622033, -9.3570056313799, 0.3054377111769102))).toBeLessThan(1e-4);
  });

  it('Moon (geocentric) within 1 km', () => {
    const tdb = tdbOf(JD);
    const m = new Vector3(), e = new Vector3();
    de.evaluate('moon_emb', tdb, m);
    de.evaluate('earth_emb', tdb, e);
    expect(m.sub(e).distanceTo(new Vector3(-96704.15443662874, -391560.52394945, -32509.9357117973))).toBeLessThan(1);
  });

  it('Neptune barycentre in 1600 within 1 km', () => {
    const p = helio('neptune', tdbOf(2305447.5));
    expect(p.distanceTo(new Vector3(-3.977275885750384e9, 2.12220243996288e9, 4.786225244779062e7))).toBeLessThan(1);
  });

  it('Pluto centre (barycentre − Charon offset) within 200 km', () => {
    const tdb = tdbOf(JD);
    const c = new Vector3(), cv = new Vector3();
    moons.relState('charon', UTC_MS, tdb / 86400, c, cv);
    const p = helio('pluto_bary', tdb).addScaledVector(c, -CHARON_MASS_FRACTION);
    expect(p.distanceTo(new Vector3(3.014224422366478e9, -4.382682255007841e9, -4.028184630940869e8))).toBeLessThan(200);
  });

  it('Io (L1.2) within 300 km of Jupiter-centred Horizons', () => {
    const p = new Vector3(), v = new Vector3();
    moons.relState('io', UTC_MS, tdbOf(JD) / 86400, p, v);
    expect(p.distanceTo(new Vector3(38666.78289617736, 420380.5203029966, 15785.69027117419))).toBeLessThan(300);
  });

  // Mean-element moons 27 years after their J2000 epoch, as a fraction of orbit radius
  // (1% of the orbit ≈ 0.6° of arc).
  const moonCases: [string, number, [number, number, number], number][] = [
    ['titan', 1221900, [-1001340.478475056, 705937.6839063813, -264389.2647121191], 0.02],
    ['iapetus', 3561700, [-2595649.602094894, -2334857.073069233, 1057763.125267945], 0.02],
    ['triton', 354800, [-2972.623081668376, 262336.2851396963, 238732.8467519181], 0.02],
    ['ariel', 190929, [-124191.3861625625, 46240.38469237008, 137561.6436437464], 0.05],
    ['charon', 19600, [-6967.557267437805, 3620.824825165561, 17953.64815821011], 0.02],
    ['phobos', 9375, [6664.290844547048, 5706.637654881784, -2883.218467177867], 0.1],
  ];
  for (const [id, a, ref, frac] of moonCases) {
    it(`${id} (mean elements) within ${frac * 100}% of its orbit radius in 2026`, () => {
      const p = new Vector3(), v = new Vector3();
      expect(moons.relState(id as never, UTC_MS, tdbOf(JD) / 86400, p, v)).toBe(true);
      expect(p.distanceTo(new Vector3(...ref)) / a).toBeLessThan(frac);
    });
  }
});
