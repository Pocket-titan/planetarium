#!/usr/bin/env python3
"""
Build orbits for every other known planetary moon (~440: small inner moons and the irregular
moons of the giant planets) from JPL's "Planetary Satellite Mean Elements" table
(https://ssd.jpl.nasa.gov/sats/elem/), plus mean radii where JPL lists them
(https://ssd.jpl.nasa.gov/sats/phys_par/). The 20 major moons are left to build_moons.py.

- "ecliptic"-frame rows (the irregular moons): the table's elements are used as they are, in the
  J2000 ecliptic, moved from their epoch to J2000 with the table's rates.
- "Laplace" / "equatorial" rows (small inner moons): as in build_moons.py, the angles come from
  JPL Horizons' J2000 state expressed in the table's reference plane (the table's own angle
  conventions differ between planets); the table supplies a, the period and precession periods.
  If Horizons has no ephemeris for a moon, the table's angles are kept.

Accuracy is visualisation-grade: irregular moons are strongly perturbed by the Sun, so mean
elements drift by degrees over decades and by much more over centuries.

Output: public/data/moons/minor.json.gz — {"fields": [...], "data": [[...], ...]}, angles in
degrees at J2000 TDB, rates in deg/day, pole null for the J2000 ecliptic.

Usage: python3 tools/build_minor_moons.py [--refresh]
"""
from __future__ import annotations

import argparse
import gzip
import html
import io
import json
import math
import re
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_moons as bm  # noqa: E402

ROOT = bm.ROOT
RAW_PHYS = ROOT / "data" / "raw" / "jpl" / "sat_phys_par.html"
PHYS_URL = "https://ssd.jpl.nasa.gov/sats/phys_par/"
OUT = ROOT / "public" / "data" / "moons" / "minor.json.gz"
PLANET_NAMES = {4: "Mars", 5: "Jupiter", 6: "Saturn", 7: "Uranus", 8: "Neptune", 9: "Pluto"}
PLANET_INDEX = {v: k for k, v in PLANET_NAMES.items()}
# IAU north poles at J2000 (RA, Dec in degrees) for "equatorial"-frame rows.
EQUATOR_POLE = {4: (317.681, 52.887), 5: (268.057, 64.495), 6: (40.589, 83.537),
                7: (257.311, -15.175), 8: (299.36, 43.46), 9: (132.993, -6.163)}
J2000 = 2451545.0
EPOCH_IRREGULAR = 2460676.5  # 2025-01-01 TDB
ECLIPTIC_POLE = (270.0, 90 - bm.EPS / bm.D)  # J2000 ecliptic pole in RA/Dec: its node on the equator is the equinox


def fetch_phys(refresh: bool) -> str:
    if RAW_PHYS.exists() and not refresh:
        return RAW_PHYS.read_text(encoding="utf-8")
    req = urllib.request.Request(PHYS_URL, headers={"User-Agent": "solar-system-sim-data-pipeline/0.1"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        text = resp.read().decode("utf-8")
    RAW_PHYS.parent.mkdir(parents=True, exist_ok=True)
    RAW_PHYS.write_text(text, encoding="utf-8")
    return text


def radii(page: str) -> dict[int, float]:
    """NAIF id → mean radius (km), from the first table of the physical-parameters page."""
    table = re.findall(r"<table.*?</table>", page, re.S)[0]
    out = {}
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", table, re.S):
        c = [html.unescape(re.sub(r"<[^>]+>", " ", x)).split() for x in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)]
        if len(c) >= 5 and c[2] and c[2][0].isdigit() and c[4]:
            try:
                out[int(c[2][0])] = float(c[4][0])
            except ValueError:
                pass
    return out


def display_name(name: str) -> str:
    """'S2019_S_1' → 'S/2019 S 1'; other names unchanged."""
    m = re.fullmatch(r"S(\d{4})_([A-Z])_(\d+)", name)
    return f"S/{m.group(1)} {m.group(2)} {m.group(3)}" if m else name.replace("_", " ")


def epoch_jd(text: str) -> float:
    """'2020-01-01.0' (TDB calendar date with fractional day) → JD."""
    y, mo, d = text.split("-")
    y, mo, day = int(y), int(mo), float(d)
    a = (14 - mo) // 12
    yy, mm = y + 4800 - a, mo + 12 * a - 3
    jdn = int(day) + (153 * mm + 2) // 5 + 365 * yy + yy // 4 - yy // 100 + yy // 400 - 32045
    return jdn - 0.5 + (day - int(day))


def num(s: str) -> float | None:
    try:
        return float(s)
    except ValueError:
        return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--refresh", action="store_true")
    ap.add_argument("--planets", help="rebuild only these planets (e.g. 9 or 7,8), keeping the rest of the existing output")
    args = ap.parse_args()
    only = {int(x) for x in args.planets.split(",")} if args.planets else None
    page = bm.fetch(args.refresh)
    size = radii(fetch_phys(args.refresh))
    table = re.findall(r"<table.*?</table>", page, re.S)[0]
    rows = [bm.cells(r) for r in re.findall(r"<tr[^>]*>(.*?)</tr>", table, re.S)]
    rows = [c for c in rows if len(c) >= 19 and c[3].isdigit()]

    # Some moons appear twice (two ephemeris solutions): keep the later row, the newer solution.
    latest = {}
    for c in rows:
        latest[int(c[3])] = c
    out, via_horizons, fallback = [], 0, []
    for naif, c in latest.items():
        planet = PLANET_INDEX.get(c[1])  # not naif // 100: newer moons have 5-digit ids (e.g. 65067)
        if naif in bm.WANTED or planet is None:
            continue  # major moons (build_moons.py) and Earth's Moon (DE440)
        if only and planet not in only:
            continue
        a, e, w, M, inc, node, period = (num(c[k]) for k in (7, 8, 9, 10, 11, 12, 13))
        apsis_yr, node_yr, pra, pdec = num(c[14]), num(c[15]), num(c[16]), num(c[17])
        if None in (a, e, w, M, inc, node, period):
            print(f"  skip {c[2]}: incomplete elements")
            continue
        frame = c[5].lower()
        mu = bm.PLANET[planet][0]
        # Pluto's small moons circle the Pluto–Charon barycentre: fit them around it (Horizons
        # centre 9) with the system's mass; the app places them around the barycentre too.
        center = 9 if planet == 9 else None
        if planet == 9:
            mu += bm.MOON_GM[901]
        sgn = 1 if math.cos(inc * bm.D) >= 0 else -1
        # Table rates: P apsis is the period of ω itself, P node that of the node, which regresses
        # for prograde orbits and advances for retrograde ones (∝ −cos i).
        node_rate = -sgn * 360 / (node_yr * 365.25) if node_yr else 0.0
        w_rate = 360 / (apsis_yr * 365.25) if apsis_yr else 0.0
        lam_rate = sgn * 360 / period  # mean longitude Ω ± (ω + M), − for retrograde orbits

        def m_rate() -> float:
            return sgn * (lam_rate - node_rate) - w_rate

        pole = None
        if frame == "ecliptic":
            # Irregular moons. Their mean elements are long-term averages that can sit tens of
            # degrees from the real position (the Sun perturbs them strongly), so start instead from
            # Horizons' osculating orbit at a recent epoch, and carry it with the table's rates.
            try:
                state = bm.horizons_state(naif, EPOCH_IRREGULAR, planet_index=planet)
                osc = bm.epoch_elements(state, ECLIPTIC_POLE, mu)
                e, inc, node, w, M = osc["e"], osc["i"], osc["node"], osc["w"], osc["M"]
                sgn = 1 if math.cos(inc * bm.D) >= 0 else -1
                lam_rate = sgn * 360 / period
                epoch = EPOCH_IRREGULAR
                via_horizons += 1
            except Exception as err:  # noqa: BLE001 — keep the table's mean elements
                fallback.append(f"{c[2]} ({err.__class__.__name__})")
                epoch = epoch_jd(c[6])
            time.sleep(0.15)
            dt = J2000 - epoch
            node, w, M = node + node_rate * dt, w + w_rate * dt, M + m_rate() * dt
        else:
            # Small inner moons: J2000 state from Horizons in the table's plane, and the in-orbit
            # rate calibrated against Horizons over 25 years (as build_moons.py does).
            if pra is None or pdec is None:
                pra, pdec = EQUATOR_POLE[planet]
            pole = (pra, pdec)
            try:
                state = bm.horizons_state(naif, planet_index=planet, center=center)
                osc = bm.epoch_elements(state, pole, mu)
                if abs(osc["i"] - inc) > 90:  # the table uses the opposite pole: flip
                    pole = ((pra + 180) % 360, -pdec)
                    osc = bm.epoch_elements(state, pole, mu)
                lam = lambda o: o["node"] + sgn * (o["w"] + o["M"])  # noqa: E731
                lam0 = lam(osc)
                for dt in (2.0, 20.0, 200.0, 2000.0, 9131.5):
                    o = bm.epoch_elements(bm.horizons_state(naif, J2000 + dt, planet_index=planet, center=center), pole, mu)
                    dl = lam(o) - lam0
                    k = round((lam_rate * dt - dl) / 360)
                    lam_rate = (dl + 360 * k) / dt
                    time.sleep(0.15)
                e, inc, node, w, M = osc["e"], osc["i"], osc["node"], osc["w"], osc["M"]
                via_horizons += 1
            except Exception as err:  # noqa: BLE001 — keep the table's angles
                fallback.append(f"{c[2]} ({err.__class__.__name__})")
            time.sleep(0.15)
        r = lambda x, n=6: round(x, n)  # noqa: E731
        out.append([naif, display_name(c[2]), planet, size.get(naif), a, r(e), r(inc), r(node % 360), r(w % 360), r(M % 360),
                    r(node_rate, 9), r(w_rate, 9), r(m_rate(), 9),
                    None if pole is None else r(pole[0], 4), None if pole is None else r(pole[1], 4)])

    if only and OUT.exists():
        kept = [r for r in json.loads(gzip.decompress(OUT.read_bytes()))["data"] if r[2] not in only]
        out = kept + out
    out.sort(key=lambda m: m[0])
    doc = {
        "source": [bm.URL, PHYS_URL],
        "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "epochJdTdb": J2000,
        "fields": ["naif", "name", "planet", "radiusKm", "a", "e", "i", "node", "w", "M",
                   "nodeRate", "wRate", "MRate", "poleRa", "poleDec"],
        "data": out,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as gz:
        gz.write(json.dumps(doc, separators=(",", ":")).encode())
    OUT.write_bytes(buf.getvalue())
    counts = {}
    for m in out:
        counts[PLANET_NAMES[m[2]]] = counts.get(PLANET_NAMES[m[2]], 0) + 1
    print(f"wrote {len(out)} moons → {OUT.relative_to(ROOT)} ({OUT.stat().st_size / 1e3:.0f} kB): {counts}")
    print(f"  placed from Horizons: {via_horizons}; with sizes: {sum(1 for m in out if m[3])}")
    if fallback:
        print(f"  Horizons unavailable, table angles kept: {', '.join(fallback)}")


if __name__ == "__main__":
    main()
