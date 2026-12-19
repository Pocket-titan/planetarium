"""Tests for the composition classification in build_asteroids.py."""
import unittest

import build_asteroids as ba


class CompositionTest(unittest.TestCase):
    def test_spectral_types(self):
        self.assertEqual(ba.composition("C", "G", 0.09, 2.77), ba.COMP_C)  # Ceres
        self.assertEqual(ba.composition("B", "B", 0.155, 2.77), ba.COMP_C)  # Pallas: B is in the C complex
        self.assertEqual(ba.composition("Sk", "S", 0.21, 2.67), ba.COMP_S)  # Juno
        self.assertEqual(ba.composition("V", "V", 0.42, 2.36), ba.COMP_V)  # Vesta
        self.assertEqual(ba.composition("Xe", None, 0.5, 1.9), ba.COMP_E)
        self.assertEqual(ba.composition(None, "E", None, 1.9), ba.COMP_E)
        self.assertEqual(ba.composition(None, "D", None, 5.2), ba.COMP_DP)
        self.assertEqual(ba.composition(None, "M", None, 2.9), ba.COMP_X)

    def test_bus_type_wins_over_tholen(self):
        self.assertEqual(ba.composition("Ch", "S", None, 2.5), ba.COMP_C)

    def test_albedo_only(self):
        self.assertEqual(ba.composition(None, None, 0.05, 2.9), ba.COMP_C)
        self.assertEqual(ba.composition(None, None, 0.05, 5.2), ba.COMP_DP)  # dark Trojan
        self.assertEqual(ba.composition(None, None, 0.2, 2.3), ba.COMP_S)
        self.assertEqual(ba.composition(None, None, 0.45, 1.9), ba.COMP_E)

    def test_unknown(self):
        self.assertEqual(ba.composition(None, None, None, 2.5), ba.COMP_NONE)
        self.assertEqual(ba.composition("", "", None, 2.5), ba.COMP_NONE)


if __name__ == "__main__":
    unittest.main()
