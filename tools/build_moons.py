#!/usr/bin/env python3
"""
Build mean orbital elements for major planetary moons from JPL's "Planetary Satellite Mean
Elements" table (https://ssd.jpl.nasa.gov/sats/elem/).

From the table we keep each moon's reference plane (Laplace-plane pole, or the planet's equator),
mean period, semi-major axis and apsidal / nodal precession periods. The table's angle
conventions are not uniform across planets, so the epoch orbit (e, i, node, ω, M at J2000 TDB) is
instead derived from JPL Horizons' exact state vector at J2000, expressed in the same reference
frame the app propagates in, and the in-orbit rate is calibrated from a second Horizons state 25
years later (the table's periods are rounded, e.g. Phobos to 4 digits). Output rates are in deg/day:
node (regression, sign-corrected for retrograde orbits), ω (apsidal minus nodal) and M. Positions are good to roughly 0.1–1° of orbit over decades, fine for
visualisation. The Galilean moons are computed in the app with astronomy-engine's L1.2 theory
instead; Earth's Moon comes from DE440.

Output: public/data/moons/moons.json

Usage: python3 tools/build_moons.py [--refresh]
"""
from __future__ import annotations

import argparse
import html
import json
import math
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "jpl" / "sat_elem.html"
OUT = ROOT / "public" / "data" / "moons" / "moons.json"
URL = "https://ssd.jpl.nasa.gov/sats/elem/"

# NAIF IDs to keep (Galilean moons are included for reference / fallback).
WANTED = {401, 402, 501, 502, 503, 504, 601, 602, 603, 604, 605, 606, 608, 701, 702, 703, 704, 705, 801, 901}
HORIZONS = "https://ssd.jpl.nasa.gov/api/horizons.api"
D = math.pi / 180
EPS = 84381.448 / 3600 * D
# Planet GM (km³/s²) and IAU north poles at J2000 (RA, Dec) for "equatorial"-frame elements.
PLANET = {4: (42828.375, None), 5: (126686534.0, None), 6: (37931207.0, None),
          7: (5793951.0, (257.311, -15.175)), 8: (6835100.0, (299.36, 43.46)), 9: (869.6, (132.993, -6.163))}
MOON_GM = {401: 7.1e-4, 402: 9.6e-5, 501: 5959.9, 502: 3202.7, 503: 9887.8, 504: 7179.3, 601: 2.5, 602: 7.21, 603: 41.2,
           604: 73.1, 605: 153.9, 606: 8978.1, 608: 120.5, 701: 83.5, 702: 85.1, 703: 226.9, 704: 205.3, 705: 4.3,
           801: 1428.5, 901: 106.1}


def horizons_state(naif: int, jd: float = 2451545.0, planet_index: int | None = None, center: int | None = None) -> list[float]:
    """Planet-centred (or `center`-centred) geometric state (ecliptic J2000, km, km/s) from JPL Horizons."""
    planet = center if center is not None else (planet_index or naif // 100) * 100 + 99
    params = {"format": "text", "COMMAND": f"'{naif}'", "EPHEM_TYPE": "VECTORS", "CENTER": f"'500@{planet}'",
              "START_TIME": f"'JD{jd}'", "STOP_TIME": f"'JD{jd + 0.01}'", "STEP_SIZE": "'1 d'", "REF_PLANE": "ECLIPTIC",
              "REF_SYSTEM": "J2000", "OUT_UNITS": "KM-S", "VEC_TABLE": "2", "TIME_TYPE": "TDB"}
    req = urllib.request.Request(f"{HORIZONS}?{urllib.parse.urlencode(params)}", headers={"User-Agent": "solar-system-sim-data-pipeline/0.1"})
    text = urllib.request.urlopen(req, timeout=120).read().decode()
    block = text.split("$$SOE")[1].split("$$EOE")[0]
    return [float(x) for x in re.findall(r"=\s*(-?\d\.\d+E[+-]\d+)", block)][:6]


def vdot(a, b):
    return sum(x * y for x, y in zip(a, b))


def vcross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def vnorm(a):
    n = math.sqrt(vdot(a, a))
    return tuple(x / n for x in a)


def epoch_elements(state: list[float], pole: tuple[float, float], mu: float) -> dict:
    """Osculating e, i, node, ω, M (deg) in the plane with the given pole; node from the J2000-equator node."""
    ecl2eq = lambda v: (v[0], math.cos(EPS) * v[1] - math.sin(EPS) * v[2], math.sin(EPS) * v[1] + math.cos(EPS) * v[2])  # noqa: E731
    ra, dec = pole
    Z = (math.cos(dec * D) * math.cos(ra * D), math.cos(dec * D) * math.sin(ra * D), math.sin(dec * D))
    X = vnorm(vcross((0, 0, 1), Z))
    Y = vcross(Z, X)
    r, v = ecl2eq(state[:3]), ecl2eq(state[3:])
    rl = (vdot(r, X), vdot(r, Y), vdot(r, Z))
    vl = (vdot(v, X), vdot(v, Y), vdot(v, Z))
    h = vcross(rl, vl)
    rn = math.sqrt(vdot(rl, rl))
    ev = tuple(c / mu - x / rn for c, x in zip(vcross(vl, h), rl))
    e = math.sqrt(vdot(ev, ev))
    i = math.acos(h[2] / math.sqrt(vdot(h, h)))
    nvec = vcross((0, 0, 1), h)
    nlen = math.sqrt(vdot(nvec, nvec))
    node = math.atan2(nvec[1], nvec[0]) if nlen > 1e-12 else 0.0
    nn = (math.cos(node), math.sin(node), 0.0)
    hn = vnorm(h)
    # Argument of latitude u (node → body) and of periapsis ω (node → periapsis), measured in the orbit plane.
    u = math.atan2(vdot(vcross(nn, rl), hn), vdot(nn, rl))
    if e > 1e-6:
        w = math.atan2(vdot(vcross(nn, ev), hn), vdot(nn, ev))
        nu = u - w
        E = 2 * math.atan2(math.sqrt(1 - e) * math.sin(nu / 2), math.sqrt(1 + e) * math.cos(nu / 2))
        M = E - e * math.sin(E)
    else:
        w, M = 0.0, u
    deg = lambda x: (x / D) % 360  # noqa: E731
    return {"e": e, "i": i / D, "node": deg(node), "w": deg(w), "M": deg(M)}


def fetch(refresh: bool) -> str:
    if RAW.exists() and not refresh:
        return RAW.read_text(encoding="utf-8")
    req = urllib.request.Request(URL, headers={"User-Agent": "solar-system-sim-data-pipeline/0.1"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        text = resp.read().decode("utf-8")
    RAW.parent.mkdir(parents=True, exist_ok=True)
    RAW.write_text(text, encoding="utf-8")
    return text


def cells(row: str) -> list[str]:
    return [html.unescape(re.sub(r"<[^>]+>", "", c)).replace("\xa0", " ").strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--refresh", action="store_true")
    args = ap.parse_args()
    page = fetch(args.refresh)
    table = re.findall(r"<table.*?</table>", page, re.S)[0]
    heads = [html.unescape(re.sub(r"<[^>]+>", "", h)).replace("\xa0", " ").strip() for h in re.findall(r"<th[^>]*>(.*?)</th>", table, re.S)]
    expected = ["ID", "Planet", "Satellite", "Code", "Ephemeris", "Frame", "Epoch(TDB)", "a(km)", "e", "ω(deg)", "M(deg)",
                "i(deg)", "node(deg)", "P(days)", "Papsis(yr)", "Pnode(yr)", "R.A.(deg)", "Dec.(deg)", "Tilt(deg)", "Ref."]
    if heads[: len(expected)] != expected:
        raise SystemExit(f"table layout changed: {heads}")
    moons = []
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", table, re.S):
        c = cells(row)
        if len(c) < 19 or not c[3].isdigit() or int(c[3]) not in WANTED:
            continue
        num = lambda s: float(s) if s not in ("", "n/a", "-") else None  # noqa: E731
        moons.append({
            "naif": int(c[3]), "planet": c[1], "name": c[2], "source": c[4], "frame": c[5], "epoch": c[6],
            "a": num(c[7]), "e": num(c[8]), "w": num(c[9]), "M": num(c[10]), "i": num(c[11]), "node": num(c[12]),
            "periodDays": num(c[13]), "apsisYears": num(c[14]), "nodeYears": num(c[15]),
            "poleRa": num(c[16]), "poleDec": num(c[17]),
        })
    missing = WANTED - {m["naif"] for m in moons}
    if missing:
        raise SystemExit(f"moons missing from table: {sorted(missing)}")
    for m in moons:
        gm, eq_pole = PLANET[m["naif"] // 100]
        if m["poleRa"] is None:
            m["poleRa"], m["poleDec"] = eq_pole
        state = horizons_state(m["naif"])
        pole = (m["poleRa"], m["poleDec"])
        osc = epoch_elements(state, pole, gm + MOON_GM[m["naif"]])
        if abs(osc["i"] - m["i"]) > 90:  # table uses the opposite pole (e.g. Uranus): flip
            m["poleRa"], m["poleDec"] = (m["poleRa"] + 180) % 360, -m["poleDec"]
            osc = epoch_elements(state, (m["poleRa"], m["poleDec"]), gm + MOON_GM[m["naif"]])
        m["table"] = {k: m[k] for k in ("e", "w", "M", "i", "node")}
        m.update({k: round(v, 6) for k, v in osc.items()})
        # Rates. Nodes regress for prograde orbits and advance for retrograde ones (∝ −cos i).
        node_rate = -360 / (m["nodeYears"] * 365.25) * (1 if math.cos(osc["i"] * D) >= 0 else -1) if m["nodeYears"] else 0.0
        varpi_rate = 360 / (m["apsisYears"] * 365.25) if m["apsisYears"] else 0.0
        w_rate = varpi_rate - node_rate
        # Calibrate the mean-longitude rate λ = Ω ± (ω + M) (− for retrograde orbits); λ stays well
        # defined for near-equatorial orbits, where the node itself is not. Bootstrap over growing
        # baselines so the whole-revolution count is never ambiguous (Phobos' table period has 4 digits).
        sgn = 1 if math.cos(osc["i"] * D) >= 0 else -1
        lam = lambda o: o["node"] + sgn * (o["w"] + o["M"])  # noqa: E731
        lam0 = lam(osc)
        lam_rate = sgn * 360 / m["periodDays"]
        for dt in (2.0, 20.0, 200.0, 2000.0, 9131.5):
            o = epoch_elements(horizons_state(m["naif"], 2451545.0 + dt), (m["poleRa"], m["poleDec"]), gm + MOON_GM[m["naif"]])
            dl = lam(o) - lam0
            k = round((lam_rate * dt - dl) / 360)
            lam_rate = (dl + 360 * k) / dt
            time.sleep(0.1)
        # Where the node is well defined (inclination ≥ 3° from the plane), measure its rate directly.
        if abs(math.sin(osc["i"] * D)) > math.sin(3 * D):
            dn = ((o["node"] - osc["node"] + 180) % 360) - 180
            node_rate = dn / 9131.5
            w_rate = varpi_rate - node_rate
        u_rate = sgn * (lam_rate - node_rate)
        m["rates"] = {"node": node_rate, "w": w_rate, "M": u_rate - w_rate}
        m["calibration"] = {"tablePeriodDays": m["periodDays"], "fittedPeriodDays": round(360 / abs(lam_rate), 9)}
        m["frame"] = "plane with pole (poleRa, poleDec); angles from Horizons J2000 state"
        time.sleep(0.2)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"source": URL, "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                               "epochJdTdb": 2451545.0, "moons": sorted(moons, key=lambda m: m["naif"])}, indent=1), encoding="utf-8")
    print(f"wrote {len(moons)} moons → {OUT.relative_to(ROOT)}")
    for m in moons:
        print(f"  {m['naif']} {m['name']:10s} a={m['a']:>10}  P table={m['periodDays']} fitted={m['calibration']['fittedPeriodDays']} d  pole=({m['poleRa']:.3f}, {m['poleDec']:.3f})")


if __name__ == "__main__":
    main()
