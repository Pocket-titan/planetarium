"""Tests for build_sat_history.py (no network)."""
import gzip
import os
import struct
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import build_sat_history as h

STARLINK = {  # a real-looking low orbit (~350 km)
    "NORAD_CAT_ID": 49743, "EPOCH": "2026-12-18T08:00:00.000000", "MEAN_MOTION": 15.733,
    "ECCENTRICITY": 0.0001, "INCLINATION": 53.16, "RA_OF_ASC_NODE": 281.3, "ARG_OF_PERICENTER": 78.4,
    "MEAN_ANOMALY": 79.3, "BSTAR": 0.0031, "MEAN_MOTION_DOT": 0.0047,
}


class HelpersTest(unittest.TestCase):
    def test_epoch_to_jd(self):
        self.assertAlmostEqual(h.epoch_to_jd("2000-01-01T12:00:00"), 2451545.0, places=6)
        self.assertAlmostEqual(h.epoch_to_jd("2000-01-01T12:00:00Z"), 2451545.0, places=6)

    def test_validity_by_perigee(self):
        self.assertEqual(h.validity_days(15.7, 0.0001), 30)  # ~350 km
        self.assertEqual(h.validity_days(12.0, 0.001), 90)  # ~1500 km
        self.assertEqual(h.validity_days(1.0027, 0.0002), 365)  # geostationary

    def test_thin_keeps_one_per_week_nearest_middle(self):
        mid = h.J0 + 7 * 3000 + 3.5
        rows = [[mid - 3, 15.7, 0.0001, 53, 0, 0, 0, 0, 0], [mid + 0.2, 15.7, 0.0001, 53, 0, 0, 1, 0, 0], [mid + 2, 15.7, 0.0001, 53, 0, 0, 2, 0, 0]]
        thinned = h.thin(rows)
        self.assertEqual(len(thinned), 1)
        self.assertAlmostEqual(thinned[0][0], mid + 0.2)

    def test_thin_uses_four_week_buckets_above_leo(self):
        base = h.J0 + 28 * 700
        rows = [[base + d, 2.0, 0.01, 55, 0, 0, 0, 0, 0] for d in (1, 8, 15, 22)]
        self.assertEqual(len(h.thin(rows)), 1)

    def test_thin_drops_invalid(self):
        self.assertEqual(h.thin([[h.J0, 0, 0.1, 0, 0, 0, 0, 0, 0], [h.J0, 15, 1.2, 0, 0, 0, 0, 0, 0]]), [])

    def test_window_path(self):
        # Week 0 starts Monday 1970-01-05: its window is Wednesday 1970-01-07 to Friday 1970-01-09.
        p = h.window_path(0)
        self.assertIn("/class/gp_history/EPOCH/1970-01-07--1970-01-09/", p)
        self.assertIn("/predicates/NORAD_CAT_ID,EPOCH,", p)
        self.assertNotIn(" ", p)

    def test_sample_weeks(self):
        now = h.epoch_to_jd("2026-12-19T00:00:00")
        weeks = h.sample_weeks(now, set())
        self.assertEqual(weeks, sorted(weeks, reverse=True))  # newest first
        self.assertEqual(weeks[0], int((now - h.J0) // 7) - 2)  # current weeks left to the catalog
        era = int((h.STARLINK_ERA_JD - h.J0) // 7)
        self.assertTrue(all(w >= era or w % 4 == 0 for w in weeks))
        self.assertIn(era + 1, weeks)  # weekly in the Starlink era
        self.assertLess(len(weeks), 1300)
        self.assertNotIn(weeks[0], h.sample_weeks(now, {weeks[0]}))


class PipelineTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        d = Path(self.dir.name)
        self.patches = [
            mock.patch.object(h, "STORE", d / "store.json.gz"),
            mock.patch.object(h, "OUT_DIR", d / "history"),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.dir.cleanup()

    def test_store_roundtrip_and_snapshots(self):
        store = h.load_store(h.STORE)
        h.merge(store, 49743, [h.row_from_omm(STARLINK)])
        h.save_store(store, h.STORE)
        self.assertEqual(len(h.load_store(h.STORE)["objects"]["49743"]), 1)
        h.cmd_snapshots(None)
        files = sorted(h.OUT_DIR.glob("w*.bin"))
        # A low orbit is valid for ±30 days: 9 or 10 weeks around its epoch.
        self.assertIn(len(files), (9, 10))
        data = gzip.decompress(files[0].read_bytes())
        self.assertEqual(data[:4], b"SH01")
        count, mid = struct.unpack("<Id", data[4:16])
        self.assertEqual(count, 1)
        norad, depoch, n = struct.unpack("<I2f", data[16:28])
        self.assertEqual(norad, 49743)
        self.assertLessEqual(abs(depoch), 30)
        self.assertAlmostEqual(n, 15.733, places=3)

    def test_backfill_with_a_fake_session(self):
        catalog = h.STORE.parent / "catalog.json"
        catalog.write_text('{"objects": [%s]}' % __import__("json").dumps(STARLINK))

        class FakeSession:
            def __init__(self, identity, password):
                self.requests = 0
                self.paths = []

            def get_json(self, path):
                self.requests += 1
                self.paths.append(path)
                epoch = path.split("/EPOCH/")[1].split("--")[0] + "T12:00:00"
                other = dict(STARLINK, NORAD_CAT_ID=1)  # not in the catalog: dropped
                return [dict(STARLINK, EPOCH=epoch), other]

            def logout(self):
                pass

        env = {"SPACETRACK_IDENTITY": "x", "SPACETRACK_PASSWORD": "y"}
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(h, "SpaceTrack", FakeSession):
            h.cmd_backfill(mock.Mock(catalog=str(catalog), max_requests=3))
        store = h.load_store()
        self.assertEqual(len(store["windows"]), 3)
        self.assertEqual(list(store["objects"]), ["49743"])
        self.assertEqual(len(store["objects"]["49743"]), 3)  # one per (weekly) bucket

    def test_backfill_without_credentials_is_a_no_op(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            h.cmd_backfill(mock.Mock(catalog="unused", max_requests=1, batch=1))
        self.assertFalse(h.STORE.exists())


if __name__ == "__main__":
    unittest.main()
