#!/usr/bin/env python3
"""
Build spacecraft trajectories from JPL Horizons (https://ssd.jpl.nasa.gov/horizons/).

Heliocentric state vectors (J2000 ecliptic, km, km/s, TDB) are sampled at a per-mission step
(daily for cruise-only missions; hours for missions with fast close passes) over each
spacecraft's Horizons coverage, which is probed automatically. The client interpolates with
cubic Hermite splines (position + velocity).

Output (public/data/spacecraft/):
  manifest.json     list of craft: name, Horizons id, colour, description, span, sample count, file
  <slug>.bin        little-endian float64 records: [tdb_days_past_J2000, x, y, z, vx, vy, vz]

Usage: python3 tools/build_spacecraft.py [--refresh]
"""
from __future__ import annotations

import argparse
import json
import re
import time
import urllib.parse
import urllib.request
from array import array
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "horizons"
# Not under public/: spacecraft are not shown in the app (yet), so the data is not deployed.
OUT = ROOT / "data" / "spacecraft"
API = "https://ssd.jpl.nasa.gov/api/horizons.api"
J2000 = 2451545.0
MAX_STEPS_PER_REQUEST = 20000

# (slug, name, Horizons id, wanted start, wanted end, step, colour, description)
CRAFT = [
    ("voyager1", "Voyager 1", -31, "1977-09-06", "2030-01-01", "1d", "#ffd36b", "Jupiter & Saturn flybys; first craft in interstellar space (2012)."),
    ("voyager2", "Voyager 2", -32, "1977-08-21", "2030-01-01", "1d", "#ffb36b", "Only visitor to Uranus and Neptune; interstellar since 2018."),
    ("pioneer10", "Pioneer 10", -23, "1972-03-04", "2030-01-01", "1d", "#c8d0dc", "First to cross the asteroid belt and fly by Jupiter (1973)."),
    ("pioneer11", "Pioneer 11", -24, "1973-04-07", "2030-01-01", "1d", "#aab4c4", "Jupiter and first Saturn flyby (1979)."),
    ("newhorizons", "New Horizons", -98, "2006-01-20", "2030-01-01", "1d", "#8fe3ff", "Pluto flyby 2015, Arrokoth 2019."),
    ("cassini", "Cassini", -82, "1997-10-16", "2017-09-15", "6h", "#e8c37a", "Saturn orbiter 2004–2017."),
    ("juno", "Juno", -61, "2011-08-06", "2030-01-01", "6h", "#d9a0ff", "Jupiter polar orbiter since 2016."),
    ("parker", "Parker Solar Probe", -96, "2018-08-13", "2030-01-01", "2h", "#ff8a5c", "Closest approach to the Sun of any spacecraft."),
    ("jwst", "James Webb Space Telescope", -170, "2021-12-26", "2030-01-01", "1d", "#ffe08a", "Infrared observatory at Sun–Earth L2."),
    ("rosetta", "Rosetta", -226, "2004-03-03", "2016-09-30", "1d", "#9fe0b0", "Orbited comet 67P/Churyumov–Gerasimenko 2014–2016."),
]

STEP_DAYS = {"1d": 1.0, "6h": 0.25, "2h": 1 / 12}


def horizons(command: int, start: str, stop: str, step: str) -> str:
    params = {
        "format": "text", "COMMAND": f"'{command}'", "EPHEM_TYPE": "VECTORS", "CENTER": "'500@10'",
        "START_TIME": f"'{start}'", "STOP_TIME": f"'{stop}'", "STEP_SIZE": f"'{step}'", "REF_PLANE": "ECLIPTIC",
        "REF_SYSTEM": "J2000", "OUT_UNITS": "KM-S", "VEC_TABLE": "2", "TIME_TYPE": "TDB", "CSV_FORMAT": "YES",
    }
    req = urllib.request.Request(f"{API}?{urllib.parse.urlencode(params)}", headers={"User-Agent": "solar-system-sim-data-pipeline/0.1"})
    for attempt in range(3):
        try:
            return urllib.request.urlopen(req, timeout=300).read().decode("utf-8", "replace")
        except Exception:  # noqa: BLE001
            if attempt == 2:
                raise
            time.sleep(5 * (attempt + 1))
    raise RuntimeError("unreachable")


MONTHS = {m: i for i, m in enumerate(["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"], 1)}


def coverage_bound(text: str) -> tuple[str, str] | None:
    """Parse Horizons' 'No ephemeris for target … prior to / after A.D. 1977-SEP-05 14:10:49' errors."""
    m = re.search(r"(prior to|after)\s+A\.D\.\s+(\d{4})-([A-Z]{3})-(\d{2})\s+(\d{2}:\d{2})", text)
    if not m:
        return None
    iso = f"{m.group(2)}-{MONTHS[m.group(3)]:02d}-{m.group(4)} {m.group(5)}"
    return m.group(1), iso


def parse_rows(text: str) -> list[list[float]]:
    if "$$SOE" not in text:
        return []
    rows = []
    for line in text.split("$$SOE")[1].split("$$EOE")[0].strip().splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 8:
            continue
        jd = float(parts[0])
        rows.append([jd - J2000, *(float(x) for x in parts[2:8])])
    return rows


def jd_of(iso: str) -> float:
    y, mo, rest = iso.split("-", 2)
    d, *hm = rest.split(" ")
    h, mi = (hm[0].split(":") if hm else ("0", "0"))
    a = (14 - int(mo)) // 12
    yy, mm = int(y) + 4800 - a, int(mo) + 12 * a - 3
    jdn = int(d) + (153 * mm + 2) // 5 + 365 * yy + yy // 4 - yy // 100 + yy // 400 - 32045
    return jdn - 0.5 + (int(h) + int(mi) / 60) / 24


def iso_of(jd: float) -> str:
    z = int(jd + 0.5)
    f = jd + 0.5 - z
    a = z + 32044
    b = (4 * a + 3) // 146097
    c = a - 146097 * b // 4
    d = (4 * c + 3) // 1461
    e = c - 1461 * d // 4
    m = (5 * e + 2) // 153
    day = e - (153 * m + 2) // 5 + 1
    month = m + 3 - 12 * (m // 10)
    year = 100 * b + d - 4800 + m // 10
    minutes = round(f * 1440)
    return f"{year:04d}-{month:02d}-{day:02d} {minutes // 60:02d}:{minutes % 60:02d}"


def fetch_craft(cid: int, start: str, stop: str, step: str) -> list[list[float]]:
    # Probe coverage: shrink [start, stop] to what Horizons has.
    for _ in range(4):
        text = horizons(cid, start, stop, "1d" if step == "1d" else "10d")
        bound = coverage_bound(text)
        if not bound:
            break
        which, iso = bound
        if which == "prior to":
            start = iso_of(jd_of(iso) + 1 / 24)
        else:
            stop = iso_of(jd_of(iso) - 1 / 24)
    rows: list[list[float]] = []
    jd0, jd1 = jd_of(start), jd_of(stop)
    span = MAX_STEPS_PER_REQUEST * STEP_DAYS[step]
    t = jd0
    while t < jd1:
        t_end = min(jd1, t + span)
        part = parse_rows(horizons(cid, iso_of(t), iso_of(t_end), step))
        if rows and part and part[0][0] <= rows[-1][0]:
            part = [r for r in part if r[0] > rows[-1][0]]
        rows.extend(part)
        t = t_end
        time.sleep(0.2)
    return rows


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--refresh", action="store_true")
    args = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    RAW.mkdir(parents=True, exist_ok=True)
    manifest = []
    for slug, name, cid, start, stop, step, color, desc in CRAFT:
        cache = RAW / f"{slug}_{step}.json"
        if cache.exists() and not args.refresh:
            rows = json.loads(cache.read_text())
        else:
            t0 = time.time()
            rows = fetch_craft(cid, start, stop, step)
            cache.write_text(json.dumps(rows))
            print(f"  {name}: {len(rows):,} samples ({time.time() - t0:.0f}s)")
        if len(rows) < 2:
            print(f"  {name}: no data, skipped")
            continue
        flat = array("d", (x for r in rows for x in r))
        (OUT / f"{slug}.bin").write_bytes(flat.tobytes())
        manifest.append({
            "slug": slug, "name": name, "horizonsId": cid, "color": color, "description": desc,
            "t0": rows[0][0], "t1": rows[-1][0], "samples": len(rows), "file": f"{slug}.bin",
        })
        print(f"  {name:28s} {iso_of(rows[0][0] + J2000)} → {iso_of(rows[-1][0] + J2000)}  {len(rows):6d} samples")
    (OUT / "manifest.json").write_text(json.dumps({
        "source": "JPL Horizons", "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "frame": "heliocentric J2000 ecliptic, km, km/s", "time": "TDB days past J2000", "craft": manifest,
    }, indent=1), encoding="utf-8")
    total = sum((OUT / c["file"]).stat().st_size for c in manifest)
    print(f"wrote {len(manifest)} spacecraft, {total / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
