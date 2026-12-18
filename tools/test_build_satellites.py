"""Unit tests for tools/build_satellites.py (no network). Run: python3 -m unittest tools/test_build_satellites.py"""
import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("bs", Path(__file__).with_name("build_satellites.py"))
bs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bs)

# Shape of a CelesTrak GP (OMM JSON) record, trimmed.
OMM = {
    "OBJECT_NAME": "ISS (ZARYA)", "OBJECT_ID": "1998-067A", "EPOCH": "2026-12-08T22:31:02.123456",
    "MEAN_MOTION": 15.4996, "ECCENTRICITY": 0.0007, "INCLINATION": 51.63, "RA_OF_ASC_NODE": 120.0,
    "ARG_OF_PERICENTER": 45.0, "MEAN_ANOMALY": 315.0, "EPHEMERIS_TYPE": 0, "CLASSIFICATION_TYPE": "U",
    "NORAD_CAT_ID": 25544, "ELEMENT_SET_NO": 999, "REV_AT_EPOCH": 49000, "BSTAR": 0.0003,
    "MEAN_MOTION_DOT": 0.00016, "MEAN_MOTION_DDOT": 0,
}
PAYLOAD = {"OBJECT_TYPE": "PAY"}


class Categories(unittest.TestCase):
    def test_station(self):
        self.assertEqual(bs.categorize(OMM, PAYLOAD), "station")

    def test_constellations(self):
        self.assertEqual(bs.categorize(dict(OMM, OBJECT_NAME="STARLINK-1234"), PAYLOAD), "starlink")
        self.assertEqual(bs.categorize(dict(OMM, OBJECT_NAME="ONEWEB-0101"), PAYLOAD), "oneweb")
        self.assertEqual(bs.categorize(dict(OMM, OBJECT_NAME="GPS BIIF-2 (PRN 01)"), PAYLOAD), "gnss")

    def test_debris_and_rocket_bodies(self):
        self.assertEqual(bs.categorize(dict(OMM, OBJECT_NAME="FENGYUN 1C DEB"), {"OBJECT_TYPE": "DEB"}), "debris")
        self.assertEqual(bs.categorize(dict(OMM, OBJECT_NAME="CZ-4 R/B"), None), "rocket")

    def test_geostationary_by_orbit(self):
        geo = dict(OMM, OBJECT_NAME="SOME COMSAT", MEAN_MOTION=1.0027, ECCENTRICITY=0.0002)
        self.assertEqual(bs.categorize(geo, PAYLOAD), "geo")
        self.assertEqual(bs.categorize(dict(geo, OBJECT_NAME="OTHER"), PAYLOAD), "geo")
        self.assertEqual(bs.categorize(dict(OMM, OBJECT_NAME="OTHER"), PAYLOAD), "other")


if __name__ == "__main__":
    unittest.main()
