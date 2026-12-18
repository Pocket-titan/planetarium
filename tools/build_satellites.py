#!/usr/bin/env python3
"""
Build the artificial-satellite catalog served to the browser.

Two sources:
  * Space-Track (https://www.space-track.org), used when credentials are available: the full public
    catalog of on-orbit objects (payloads, rocket bodies, all tracked debris), ~30k+ objects, with
    launch/decay dates, country and object type included.
    Credentials come from the environment or the repo's .env file (see .env.example):
    SPACETRACK_USERNAME, SPACETRACK_PASSWORD.
  * CelesTrak (https://celestrak.org), with no account: GP element sets for the "active" group plus
    the large public debris groups, joined with SATCAT for dates / owner / type.

Both providers ask clients not to re-download the same data more often than about every 1–2 hours,
so raw downloads are cached in data/raw/ and reused while fresh (override with --force).
Browsers never talk to these services: the output is served statically.

Space-Track's user agreement restricts redistributing its data; check it before publishing the
generated catalog on a public website.

Output: public/data/satellites/catalog.json
  { generated, source, categories: [...], objects: [ {OMM fields…, cat, launch, decay, owner, type} ] }

Usage:
  python3 tools/build_satellites.py                  # Space-Track if credentials exist, else CelesTrak
  python3 tools/build_satellites.py --source celestrak
  python3 tools/build_satellites.py --source spacetrack --force

Python >= 3.9, standard library only.
"""
from __future__ import annotations

import argparse
import csv
import http.cookiejar
import io
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "data" / "raw" / "celestrak"
OUT_DIR = ROOT / "public" / "data" / "satellites"
USER_AGENT = "solar-system-sim-data-pipeline/0.1"
MAX_AGE_S = 2 * 3600

ST_BASE = "https://www.space-track.org"
# All current element sets for objects still in orbit (Space-Track's recommended "full catalog" query).
ST_GP_QUERY = "/basicspacedata/query/class/gp/decay_date/null-val/epoch/%3Enow-30/orderby/norad_cat_id/format/json"
ST_OBJECT_TYPES = {"PAYLOAD": "PAY", "ROCKET BODY": "R/B", "DEBRIS": "DEB"}
OMM_INT_FIELDS = {"NORAD_CAT_ID", "ELEMENT_SET_NO", "REV_AT_EPOCH", "EPHEMERIS_TYPE"}
OMM_FLOAT_FIELDS = {"MEAN_MOTION", "ECCENTRICITY", "INCLINATION", "RA_OF_ASC_NODE", "ARG_OF_PERICENTER",
                    "MEAN_ANOMALY", "BSTAR", "MEAN_MOTION_DOT", "MEAN_MOTION_DDOT"}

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


def load_credentials() -> tuple[str, str] | None:
    """SPACETRACK_USERNAME / SPACETRACK_PASSWORD from the environment, else from ROOT/.env."""
    env = dict(os.environ)
    dotenv = ROOT / ".env"
    if dotenv.exists():
        for line in dotenv.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            env.setdefault(key.strip(), value.strip().strip('"').strip("'"))
    user, password = env.get("SPACETRACK_USERNAME", ""), env.get("SPACETRACK_PASSWORD", "")
    return (user, password) if user and password else None


def fetch_spacetrack(creds: tuple[str, str], force: bool) -> list[dict]:
    """Full on-orbit GP catalog from Space-Track (cached 2 h). Never logs the password."""
    cache = RAW_DIR.parent / "spacetrack" / "gp_full.json"
    if cache.exists() and not force and time.time() - cache.stat().st_mtime < MAX_AGE_S:
        return json.loads(cache.read_bytes())
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    opener.addheaders = [("User-Agent", USER_AGENT)]
    form = urllib.parse.urlencode({"identity": creds[0], "password": creds[1]}).encode()
    with opener.open(f"{ST_BASE}/ajaxauth/login", data=form, timeout=60) as resp:
        body = resp.read().decode("utf-8", "replace")
    # Success returns an empty body plus a session cookie; failure returns {"Login":"Failed"}.
    if '"Login":"Failed"' in body.replace(" ", "") or len(jar) == 0:
        raise SystemExit("Space-Track login failed: check SPACETRACK_USERNAME / SPACETRACK_PASSWORD in .env")
    try:
        t0 = time.time()
        with opener.open(f"{ST_BASE}{ST_GP_QUERY}", timeout=600) as resp:
            raw = resp.read()
        print(f"  downloaded Space-Track GP catalog ({len(raw) / 1e6:.1f} MB, {time.time() - t0:.1f}s)")
    finally:
        try:
            opener.open(f"{ST_BASE}/ajaxauth/logout", timeout=30).read()
        except Exception:  # noqa: BLE001 - logout is best effort
            pass
    data = json.loads(raw)
    if not isinstance(data, list):
        raise SystemExit(f"unexpected Space-Track response: {str(data)[:200]}")
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_bytes(raw)
    return data


def normalize_spacetrack(rec: dict) -> tuple[dict, dict]:
    """Space-Track GP record (all strings) → (OMM with numeric fields for satellite.js, SATCAT-like info)."""
    omm: dict = {}
    for k in OMM_FIELDS:
        v = rec.get(k)
        if v is None:
            continue
        if k in OMM_INT_FIELDS:
            v = int(float(v))
        elif k in OMM_FLOAT_FIELDS:
            v = float(v)
        omm[k] = v
    info = {
        "OBJECT_TYPE": ST_OBJECT_TYPES.get(rec.get("OBJECT_TYPE") or "", "UNK"),
        "LAUNCH_DATE": rec.get("LAUNCH_DATE") or "",
        "DECAY_DATE": rec.get("DECAY_DATE") or "",
        "OWNER": rec.get("COUNTRY_CODE") or "",
    }
    return omm, info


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
    ap.add_argument("--source", choices=["auto", "spacetrack", "celestrak"], default="auto")
    args = ap.parse_args()

    creds = load_credentials()
    source = args.source
    if source == "auto":
        source = "spacetrack" if creds else "celestrak"
    if source == "spacetrack" and not creds:
        raise SystemExit("--source spacetrack needs SPACETRACK_USERNAME / SPACETRACK_PASSWORD (see .env.example)")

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

    if source == "spacetrack":
        print("fetching Space-Track full GP catalog…")
        for raw in fetch_spacetrack(creds, args.force):
            omm, info = normalize_spacetrack(raw)
            if "MEAN_MOTION" in omm and "EPOCH" in omm:
                add(omm, info)
        source_label = "Space-Track GP (full on-orbit catalog)"
        groups = ["space-track:gp"]
    else:
        print("fetching SATCAT…")
        satcat_rows = csv.DictReader(io.StringIO(download(SATCAT_URL, RAW_DIR / "satcat.csv", args.force).decode("utf-8")))
        satcat = {int(r["NORAD_CAT_ID"]): r for r in satcat_rows if r.get("NORAD_CAT_ID", "").isdigit()}
        for group in GROUPS:
            print(f"fetching GP group {group}…")
            data = json.loads(download(GP_URL.format(group=group), RAW_DIR / f"gp_{group}.json", args.force))
            for omm in data:
                add(omm, satcat.get(int(omm["NORAD_CAT_ID"])))
        source_label = "CelesTrak GP (OMM) + SATCAT"
        groups = GROUPS

    counts: dict[str, int] = {}
    for o in objects.values():
        counts[o["cat"]] = counts.get(o["cat"], 0) + 1
    epochs = sorted(o["EPOCH"] for o in objects.values())
    out = {
        "version": 1,
        "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": source_label,
        "groups": groups,
        "medianEpoch": epochs[len(epochs) // 2] if epochs else None,
        "categories": [{"id": cid, "name": name, "count": counts.get(cid, 0)} for cid, name in CATEGORIES],
        "objects": sorted(objects.values(), key=lambda o: int(o["NORAD_CAT_ID"])),
    }
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    path = OUT_DIR / "catalog.json"
    path.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(f"built {len(objects):,} objects from {source_label} → {path.relative_to(ROOT)} ({path.stat().st_size / 1e6:.1f} MB)")
    print("  " + ", ".join(f"{c['id']}: {c['count']:,}" for c in out["categories"]))


if __name__ == "__main__":
    main()
