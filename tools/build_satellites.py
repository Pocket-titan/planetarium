#!/usr/bin/env python3
"""
Build the artificial-satellite catalog served to the browser.

Source: CelesTrak (https://celestrak.org), no account needed. GP element sets (OMM JSON) for the
"active" group plus the large public debris groups, joined with SATCAT for launch/decay dates,
owner and object type.

CelesTrak asks clients not to re-download the same data more often than about every 2 hours, so
raw downloads are cached in data/raw/celestrak and reused while fresh (override with --force).
Browsers never talk to CelesTrak: the output is served statically.

Output: public/data/satellites/catalog.json.gz (gzip; the app un-gzips it in the browser)
  { generated, source, categories: [...], objects: [ {OMM fields…, cat, launch, decay, owner, type} ] }

Usage:
  python3 tools/build_satellites.py
  python3 tools/build_satellites.py --force    # ignore the 2-hour cache

Python >= 3.9, standard library only.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import io
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "data" / "raw" / "celestrak"
OUT_DIR = ROOT / "public" / "data" / "satellites"
USER_AGENT = "solar-system-sim-data-pipeline/0.1"
MAX_AGE_S = 2 * 3600

GP_URL = "https://celestrak.org/NORAD/elements/gp.php?GROUP={group}&FORMAT=json"
SATCAT_URL = "https://celestrak.org/pub/satcat.csv"
GROUPS = ["active", "cosmos-1408-debris", "fengyun-1c-debris", "iridium-33-debris", "cosmos-2251-debris"]

# OMM fields needed by satellite.js json2satrec (plus identifiers).
OMM_FIELDS = [
    "OBJECT_NAME", "OBJECT_ID", "EPOCH", "MEAN_MOTION", "ECCENTRICITY", "INCLINATION", "RA_OF_ASC_NODE",
    "ARG_OF_PERICENTER", "MEAN_ANOMALY", "EPHEMERIS_TYPE", "CLASSIFICATION_TYPE", "NORAD_CAT_ID",
    "ELEMENT_SET_NO", "REV_AT_EPOCH", "BSTAR", "MEAN_MOTION_DOT", "MEAN_MOTION_DDOT",
]

# Display categories, in priority order (first match wins). Keep ids in sync with src/satellites/categories.ts.
CATEGORIES = [
    ("station", "Space stations"),
    ("starlink", "Starlink"),
    ("oneweb", "OneWeb"),
    ("kuiper", "Kuiper"),
    ("gnss", "Navigation (GNSS)"),
    ("geo", "Geostationary"),
    ("debris", "Debris"),
    ("rocket", "Rocket bodies"),
    ("other", "Other satellites"),
]
STATION_RE = re.compile(r"^(ISS \(|CSS \(|TIANGONG|TIANHE|WENTIAN|MENGTIAN)")
GNSS_RE = re.compile(r"(GPS |NAVSTAR|GLONASS|COSMOS 2[45]\d\d.*GLONASS|GALILEO|BEIDOU|IRNSS|NAVIC|QZS)")


def download(url: str, path: Path, force: bool) -> bytes:
    if path.exists() and not force and time.time() - path.stat().st_mtime < MAX_AGE_S:
        return path.read_bytes()
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    t0 = time.time()
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=300) as resp:
                body = resp.read()
            break
        except Exception as exc:  # noqa: BLE001
            if attempt == 2:
                if path.exists():
                    print(f"  {url}: {exc}; using stale cache", file=sys.stderr)
                    return path.read_bytes()
                raise
            time.sleep(10 * (attempt + 1))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(body)
    print(f"  downloaded {url} ({len(body) / 1e6:.1f} MB, {time.time() - t0:.1f}s)")
    return body


def categorize(omm: dict, satcat: dict | None) -> str:
    name = omm.get("OBJECT_NAME", "")
    obj_type = (satcat or {}).get("OBJECT_TYPE", "")
    if STATION_RE.search(name):
        return "station"
    if name.startswith("STARLINK"):
        return "starlink"
    if name.startswith("ONEWEB"):
        return "oneweb"
    if name.startswith("KUIPER"):
        return "kuiper"
    if obj_type == "DEB" or " DEB" in name:
        return "debris"
    if obj_type == "R/B" or "R/B" in name:
        return "rocket"
    if GNSS_RE.search(name):
        return "gnss"
    mm, ecc = float(omm["MEAN_MOTION"]), float(omm["ECCENTRICITY"])
    if 0.95 < mm < 1.05 and ecc < 0.05:
        return "geo"
    return "other"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--force", action="store_true", help="ignore the 2-hour cache")
    args = ap.parse_args()

    objects: dict[int, dict] = {}

    def add(omm: dict, sc: dict | None) -> None:
        norad = int(omm["NORAD_CAT_ID"])
        if norad in objects:
            return
        rec = {k: omm[k] for k in OMM_FIELDS if k in omm}
        rec["cat"] = categorize(omm, sc)
        if sc:
            rec["launch"] = sc.get("LAUNCH_DATE") or None
            rec["decay"] = sc.get("DECAY_DATE") or None
            rec["owner"] = sc.get("OWNER") or None
            rec["type"] = sc.get("OBJECT_TYPE") or None
        objects[norad] = rec

    print("fetching SATCAT…")
    satcat_rows = csv.DictReader(io.StringIO(download(SATCAT_URL, RAW_DIR / "satcat.csv", args.force).decode("utf-8")))
    satcat = {int(r["NORAD_CAT_ID"]): r for r in satcat_rows if r.get("NORAD_CAT_ID", "").isdigit()}
    for group in GROUPS:
        print(f"fetching GP group {group}…")
        data = json.loads(download(GP_URL.format(group=group), RAW_DIR / f"gp_{group}.json", args.force))
        for omm in data:
            add(omm, satcat.get(int(omm["NORAD_CAT_ID"])))
    source_label = "CelesTrak GP (OMM) + SATCAT"

    counts: dict[str, int] = {}
    for o in objects.values():
        counts[o["cat"]] = counts.get(o["cat"], 0) + 1
    epochs = sorted(o["EPOCH"] for o in objects.values())
    out = {
        "version": 1,
        "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": source_label,
        "groups": GROUPS,
        "medianEpoch": epochs[len(epochs) // 2] if epochs else None,
        "categories": [{"id": cid, "name": name, "count": counts.get(cid, 0)} for cid, name in CATEGORIES],
        "objects": sorted(objects.values(), key=lambda o: int(o["NORAD_CAT_ID"])),
    }
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "catalog.json").unlink(missing_ok=True)  # pre-gzip output
    path = OUT_DIR / "catalog.json.gz"
    with gzip.GzipFile(path, "wb", compresslevel=9, mtime=0) as g:
        g.write(json.dumps(out, separators=(",", ":")).encode("utf-8"))
    print(f"built {len(objects):,} objects from {source_label} → {path.relative_to(ROOT)} ({path.stat().st_size / 1e6:.1f} MB)")
    print("  " + ", ".join(f"{c['id']}: {c['count']:,}" for c in out["categories"]))


if __name__ == "__main__":
    main()
