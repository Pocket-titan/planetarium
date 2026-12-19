"""Tests for the composition classification in build_asteroids.py (run: python3 -m pytest tools)."""
import build_asteroids as ba


def test_spectral_types():
    assert ba.composition("C", "G", 0.09, 2.77) == ba.COMP_C  # Ceres
    assert ba.composition("B", "B", 0.155, 2.77) == ba.COMP_C  # Pallas: B is in the C complex
    assert ba.composition("Sk", "S", 0.21, 2.67) == ba.COMP_S  # Juno
    assert ba.composition("V", "V", 0.42, 2.36) == ba.COMP_V  # Vesta
    assert ba.composition("Xe", None, 0.5, 1.9) == ba.COMP_E
    assert ba.composition(None, "E", None, 1.9) == ba.COMP_E
    assert ba.composition(None, "D", None, 5.2) == ba.COMP_DP
    assert ba.composition(None, "M", None, 2.9) == ba.COMP_X


def test_bus_type_wins_over_tholen():
    assert ba.composition("Ch", "S", None, 2.5) == ba.COMP_C


def test_albedo_only():
    assert ba.composition(None, None, 0.05, 2.9) == ba.COMP_C
    assert ba.composition(None, None, 0.05, 5.2) == ba.COMP_DP  # dark Trojan
    assert ba.composition(None, None, 0.2, 2.3) == ba.COMP_S
    assert ba.composition(None, None, 0.45, 1.9) == ba.COMP_E


def test_unknown():
    assert ba.composition(None, None, None, 2.5) == ba.COMP_NONE
    assert ba.composition("", "", None, 2.5) == ba.COMP_NONE
