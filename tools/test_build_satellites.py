"""Unit tests for tools/build_satellites.py (no network). Run: python3 -m unittest tools/test_build_satellites.py"""
import importlib.util
import os
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("bs", Path(__file__).with_name("build_satellites.py"))
bs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bs)

# Shape of a Space-Track GP record (every value is a string), trimmed.
ST_RECORD = {
    "OBJECT_NAME": "ISS (ZARYA)", "OBJECT_ID": "1998-067A", "EPOCH": "2026-12-08T22:31:02.123456",
    "MEAN_MOTION": "15.49960000", "ECCENTRICITY": "0.00070000", "INCLINATION": "51.6300",
    "RA_OF_ASC_NODE": "120.0000", "ARG_OF_PERICENTER": "45.0000", "MEAN_ANOMALY": "315.0000",
    "EPHEMERIS_TYPE": "0", "CLASSIFICATION_TYPE": "U", "NORAD_CAT_ID": "25544", "ELEMENT_SET_NO": "999",
    "REV_AT_EPOCH": "49000", "BSTAR": "0.00030000", "MEAN_MOTION_DOT": "0.00016000", "MEAN_MOTION_DDOT": "0.0000000000000",
    "OBJECT_TYPE": "PAYLOAD", "COUNTRY_CODE": "ISS", "LAUNCH_DATE": "1998-11-20", "DECAY_DATE": None,
}


class NormalizeSpaceTrack(unittest.TestCase):
    def test_numeric_fields_and_info(self):
        omm, info = bs.normalize_spacetrack(ST_RECORD)
        self.assertIsInstance(omm["NORAD_CAT_ID"], int)
        self.assertIsInstance(omm["MEAN_MOTION"], float)
        self.assertEqual(omm["EPOCH"], ST_RECORD["EPOCH"])
        self.assertEqual(info, {"OBJECT_TYPE": "PAY", "LAUNCH_DATE": "1998-11-20", "DECAY_DATE": "", "OWNER": "ISS"})

    def test_categories(self):
        omm, info = bs.normalize_spacetrack(ST_RECORD)
        self.assertEqual(bs.categorize(omm, info), "station")
        deb = dict(ST_RECORD, OBJECT_NAME="FENGYUN 1C DEB", OBJECT_TYPE="DEBRIS")
        self.assertEqual(bs.categorize(*bs.normalize_spacetrack(deb)), "debris")
        rb = dict(ST_RECORD, OBJECT_NAME="CZ-4 R/B", OBJECT_TYPE="ROCKET BODY")
        self.assertEqual(bs.categorize(*bs.normalize_spacetrack(rb)), "rocket")
        geo = dict(ST_RECORD, OBJECT_NAME="SOME COMSAT", MEAN_MOTION="1.0027", ECCENTRICITY="0.0002")
        self.assertEqual(bs.categorize(*bs.normalize_spacetrack(geo)), "geo")


class Credentials(unittest.TestCase):
    def test_reads_dotenv_without_overriding_environment(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, ".env").write_text('# comment\nSPACETRACK_USERNAME="user@example.com"\nSPACETRACK_PASSWORD=secret\n')
            old_root, bs.ROOT = bs.ROOT, Path(d)
            saved = {k: os.environ.pop(k, None) for k in ("SPACETRACK_USERNAME", "SPACETRACK_PASSWORD")}
            try:
                self.assertEqual(bs.load_credentials(), ("user@example.com", "secret"))
                os.environ["SPACETRACK_PASSWORD"] = "from-env"
                self.assertEqual(bs.load_credentials(), ("user@example.com", "from-env"))
            finally:
                bs.ROOT = old_root
                for k, v in saved.items():
                    os.environ.pop(k, None)
                    if v is not None:
                        os.environ[k] = v

    def test_missing_credentials(self):
        with tempfile.TemporaryDirectory() as d:
            old_root, bs.ROOT = bs.ROOT, Path(d)
            saved = {k: os.environ.pop(k, None) for k in ("SPACETRACK_USERNAME", "SPACETRACK_PASSWORD")}
            try:
                self.assertIsNone(bs.load_credentials())
            finally:
                bs.ROOT = old_root
                for k, v in saved.items():
                    if v is not None:
                        os.environ[k] = v


if __name__ == "__main__":
    unittest.main()
