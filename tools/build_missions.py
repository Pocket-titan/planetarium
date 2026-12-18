#!/usr/bin/env python3
"""
Build the mission catalog and spacecraft trajectories from tools/missions.py and JPL Horizons.

For each mission Horizons has, state vectors (J2000 ecliptic, km, km/s, TDB) are sampled daily
(hourly through flybys, and for short missions) over its Horizons coverage, relative to the Sun and to every body it visits (plus Earth, for
launch and flybys). Each sample is then kept relative to the body whose sphere of influence the
craft is in — so a Mars orbiter is stored around Mars, a lunar mission around Earth or the Moon,
cruise around the Sun. The app moves the craft from the nearest sample with two-body motion
about that body, which is accurate between daily samples.

Output (public/data/missions/):
  index.json.gz   the catalog: missions, targets, links, trajectory spans
  <id>.bin.gz     little-endian float64 records [tdb days past J2000, centre NAIF id, x, y, z, vx, vy, vz]

Usage: python3 tools/build_missions.py [--refresh] [--only id,id]
"""
from __future__ import annotations

import argparse
import gzip
import io
import json
import math
import re
import sys
import time
import urllib.parse
import urllib.request
from array import array
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from missions import COSPAR, MISSIONS  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "missions"
OUT = ROOT / "public" / "data" / "missions"
API = "https://ssd.jpl.nasa.gov/api/horizons.api"
UA = {"User-Agent": "solar-system-sim-data-pipeline/0.1"}
J2000 = 2451545.0
MAX_STEPS = 20000
LATEST = "2040-01-01"  # predicted trajectories stop at Horizons' own coverage anyway

# App body id → (Horizons/NAIF centre, sphere-of-influence radius km).
CENTERS = {
    "sun": (10, math.inf), "mercury": (199, 1.12e5), "venus": (299, 6.16e5), "earth": (399, 9.25e5),
    "moon": (301, 6.61e4), "mars": (499, 5.77e5), "jupiter": (599, 4.82e7), "saturn": (699, 5.48e7),
    "uranus": (799, 5.18e7), "neptune": (899, 8.67e7), "pluto": (999, 3.1e6), "titan": (606, 4.3e4),
    "ganymede": (503, 2.4e4),
}
# Moons of giant planets: flybys are stored around the planet (their spheres of influence are tiny);
# only orbiters/landers get the moon itself as a centre.
PARENT = {"io": "jupiter", "europa": "jupiter", "ganymede": "jupiter", "callisto": "jupiter", "titan": "saturn",
          "enceladus": "saturn", "iapetus": "saturn", "miranda": "uranus", "triton": "neptune", "charon": "pluto",
          "phobos": "mars"}
MONTHS = {m: i for i, m in enumerate(["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"], 1)}


def horizons(params: dict) -> str:
    q = {"format": "text", **params}
    req = urllib.request.Request(f"{API}?{urllib.parse.urlencode(q)}", headers=UA)
    for attempt in range(4):
        try:
            return urllib.request.urlopen(req, timeout=300).read().decode("utf-8", "replace")
        except Exception:  # noqa: BLE001
            if attempt == 3:
                raise
            time.sleep(5 * (attempt + 1))
    raise RuntimeError("unreachable")


def vectors(cid: int, center: int, start: str, stop: str, step: str = "1d") -> str:
    return horizons({
        "COMMAND": f"'{cid}'", "EPHEM_TYPE": "VECTORS", "CENTER": f"'500@{center}'", "START_TIME": f"'{start}'",
        "STOP_TIME": f"'{stop}'", "STEP_SIZE": f"'{step}'", "REF_PLANE": "ECLIPTIC", "REF_SYSTEM": "J2000",
        "OUT_UNITS": "KM-S", "VEC_TABLE": "2", "TIME_TYPE": "TDB", "CSV_FORMAT": "YES",
    })


def coverage_bound(text: str) -> tuple[str, str] | None:
    """Parse Horizons' 'No ephemeris for target … prior to / after A.D. 1977-SEP-05 14:10:49' errors."""
    m = re.search(r"(prior to|after)\s+A\.D\.\s+(\d{4})-([A-Z]{3})-(\d{2})\s+(\d{2}:\d{2})", text)
    if not m:
        return None
    return m.group(1), f"{m.group(2)}-{MONTHS[m.group(3)]:02d}-{m.group(4)} {m.group(5)}"


def parse_rows(text: str) -> list[list[float]]:
    if "$$SOE" not in text:
        return []
    rows = []
    for line in text.split("$$SOE")[1].split("$$EOE")[0].strip().splitlines():
        p = [x.strip() for x in line.split(",")]
        if len(p) >= 8:
            rows.append([float(p[0]) - J2000, *(float(x) for x in p[2:8])])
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


def coverage(cid: int, start: str, stop: str) -> tuple[str, str] | None:
    """Shrink [start, stop] to Horizons' coverage of the craft (probing with a coarse step)."""
    for _ in range(5):
        step = "10d" if jd_of(stop) - jd_of(start) > 30 else "1h"  # Horizons refuses a step longer than the span
        text = vectors(cid, 10, start, stop, step)
        bound = coverage_bound(text)
        if not bound:
            return (start, stop) if "$$SOE" in text else None
        which, iso = bound
        if which == "prior to":
            start = iso_of(jd_of(iso) + 1 / 24)
        else:
            stop = iso_of(jd_of(iso) - 1 / 24)
        if jd_of(start) >= jd_of(stop):
            return None
        time.sleep(0.2)
    return None


def fetch(cid: int, center: int, start: str, stop: str, step: str = "1d") -> list[list[float]]:
    rows: list[list[float]] = []
    t, t1 = jd_of(start), jd_of(stop)
    days_per_step = 1 / 24 if step == "1h" else 1.0
    while t < t1:
        t_end = min(t1, t + MAX_STEPS * days_per_step)
        part = parse_rows(vectors(cid, center, iso_of(t), iso_of(t_end), step))
        if rows and part:
            part = [r for r in part if r[0] > rows[-1][0]]
        rows.extend(part)
        t = t_end
        time.sleep(0.2)
    return rows


def launch_date(cid: int) -> str | None:
    """Launch date from Horizons' object description, e.g. 'Date: 2018-Aug-12 07:31 UTC'."""
    text = horizons({"COMMAND": f"'{cid}'", "OBJ_DATA": "YES", "MAKE_EPHEM": "NO"})
    m = re.search(r"LAUNCH[^\n]*\n[^\n]*?Date:\s+(\d{4})-([A-Za-z]{3})-(\d{1,2})", text)
    return f"{m.group(1)}-{MONTHS[m.group(2).upper()]:02d}-{int(m.group(3)):02d}" if m else None


def centers_for(targets: list) -> list[str]:
    out = ["earth"]
    for body, role, _ in targets:
        if body.startswith("sb:") or body == "sun":
            continue
        if body in PARENT and not (body in CENTERS and role in ("orbiter", "lander", "sample return")):
            body = PARENT[body]
        if body in CENTERS and body not in out:
            out.append(body)
    if "moon" in out:  # the Moon's SOI sits inside Earth's: test it first
        out.remove("moon")
        out.insert(0, "moon")
    # Moons before their planets, planets before Earth (a craft near Earth is never near another planet).
    return sorted(out, key=lambda b: CENTERS[b][1])


def build_trajectory(mid: str, cid: int, launch: str | None, end: str | None, targets: list, refresh: bool) -> list[list[float]]:
    cache = RAW / f"{mid}.json"
    if cache.exists() and not refresh:
        return json.loads(cache.read_text())
    start = launch or "1960-01-01"
    span = coverage(cid, start, iso_of(jd_of(end) + 2) if end else LATEST)
    if not span:
        cache.write_text("[]")
        return []
    short = jd_of(span[1]) - jd_of(span[0]) < 60
    step = "1h" if short else "1d"
    centers = centers_for(targets)
    helio = fetch(cid, 10, *span, step)
    local = {b: {round(r[0], 6): r for r in fetch(cid, CENTERS[b][0], *span, step)} for b in centers}
    if not short:
        # Flybys cross a sphere of influence in hours: re-sample each passage hourly, so the bend
        # around the planet is captured (orbit stays longer than 20 days keep daily samples).
        for b in centers:
            near = sorted(t for t, r in local[b].items() if math.hypot(r[1], r[2], r[3]) < 3 * CENTERS[b][1])
            runs, cur = [], []
            for t in near:
                if cur and t - cur[-1] > 1.5:
                    runs.append(cur)
                    cur = []
                cur.append(t)
            if cur:
                runs.append(cur)
            for run in runs:
                if run[-1] - run[0] > 20:
                    continue
                w0, w1 = iso_of(max(run[0] - 1.5, jd_of(span[0]) - J2000) + J2000), iso_of(min(run[-1] + 1.5, jd_of(span[1]) - J2000) + J2000)
                helio += fetch(cid, 10, w0, w1, "1h")
                for r in fetch(cid, CENTERS[b][0], w0, w1, "1h"):
                    local[b][round(r[0], 6)] = r
        dedup = {round(r[0], 6): r for r in helio}
        helio = [dedup[k] for k in sorted(dedup)]
    out = []
    for r in helio:
        key, chosen = round(r[0], 6), [r[0], 10, *r[1:]]
        for b in centers:
            s = local[b].get(key)
            if s and math.hypot(s[1], s[2], s[3]) < CENTERS[b][1]:
                chosen = [r[0], CENTERS[b][0], *s[1:]]
                break
        out.append(chosen)
    RAW.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(out))
    return out


def write_gzip(path: Path, data: bytes) -> None:
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as gz:
        gz.write(data)
    path.write_bytes(buf.getvalue())


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--refresh", action="store_true", help="re-fetch trajectories already cached in data/raw/missions")
    ap.add_argument("--only", help="comma-separated mission ids")
    args = ap.parse_args()
    only = set(args.only.split(",")) if args.only else None
    OUT.mkdir(parents=True, exist_ok=True)
    RAW.mkdir(parents=True, exist_ok=True)
    catalog = []
    for mid, name, agency, launch, end, status, cid, wiki, targets in MISSIONS:
        entry = {
            "id": mid, "name": name, "agency": agency, "launch": launch, "end": end, "status": status,
            "targets": [{"body": b.split("|")[0], **({"name": b.split("|")[1]} if "|" in b else {}), "role": r, "date": d}
                        for b, r, d in targets],
            "wiki": wiki, "cospar": COSPAR.get(mid), "horizons": cid, "trajectory": None,
        }
        if cid and (only is None or mid in only):
            t0 = time.time()
            hz_launch = launch_date(cid)
            if hz_launch and launch and abs(jd_of(hz_launch) - jd_of(launch)) > 1.5:
                print(f"  ! {name}: launch {launch} here, {hz_launch} in Horizons")
            rows = build_trajectory(mid, cid, launch, end, targets, args.refresh)
            if len(rows) >= 2:
                write_gzip(OUT / f"{mid}.bin.gz", array("d", (x for r in rows for x in r)).tobytes())
                used = sorted({int(r[1]) for r in rows})
                entry["trajectory"] = {"file": f"{mid}.bin.gz", "t0": rows[0][0], "t1": rows[-1][0], "samples": len(rows), "centers": used}
                print(f"  {name:34s} {iso_of(rows[0][0] + J2000)[:10]} → {iso_of(rows[-1][0] + J2000)[:10]}  "
                      f"{len(rows):6d} samples, centres {used}  ({time.time() - t0:.0f}s)")
            else:
                print(f"  {name:34s} no Horizons coverage")
        elif cid and (OUT / f"{mid}.bin.gz").exists() and (RAW / f"{mid}.json").exists():
            rows = json.loads((RAW / f"{mid}.json").read_text())
            if len(rows) >= 2:
                entry["trajectory"] = {"file": f"{mid}.bin.gz", "t0": rows[0][0], "t1": rows[-1][0], "samples": len(rows),
                                       "centers": sorted({int(r[1]) for r in rows})}
        catalog.append(entry)
    write_gzip(OUT / "index.json.gz", json.dumps({
        "source": "tools/missions.py; trajectories from JPL Horizons",
        "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "time": "TDB days past J2000", "frame": "J2000 ecliptic, km, km/s, relative to the centre body",
        "missions": catalog,
    }, separators=(",", ":"), ensure_ascii=False).encode())
    with_traj = sum(1 for m in catalog if m["trajectory"])
    size = sum(p.stat().st_size for p in OUT.glob("*.gz"))
    print(f"wrote {len(catalog)} missions ({with_traj} with trajectories), {size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
