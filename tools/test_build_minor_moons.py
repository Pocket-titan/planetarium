import unittest

import build_minor_moons as mm


class MinorMoonTests(unittest.TestCase):
    def test_display_name(self):
        self.assertEqual(mm.display_name("S2019_S_1"), "S/2019 S 1")
        self.assertEqual(mm.display_name("Nereid"), "Nereid")

    def test_epoch_jd(self):
        self.assertAlmostEqual(mm.epoch_jd("2000-01-01.5"), 2451545.0)
        self.assertAlmostEqual(mm.epoch_jd("2025-01-01.0"), 2460676.5)

    def test_radii_parse(self):
        row = "<table><tr><td>Neptune</td><td>Nereid</td><td>802</td><td>2.06 0.4</td><td>170 25 1</td></tr></table>"
        self.assertEqual(mm.radii(row), {802: 170.0})


if __name__ == "__main__":
    unittest.main()
