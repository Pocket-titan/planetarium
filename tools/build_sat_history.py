#!/usr/bin/env python3
"""
Historical satellite element sets, so satellites are drawn on realistic orbits far from "now".

The catalog (build_satellites.py) holds one current element set per object; SGP4 run years away
from it gives nonsense (high-drag LEO objects end up beyond the Moon). This keeps a thinned
history per object and publishes weekly snapshots the app loads when you travel in time.

Source: Space-Track.org (USSPACECOM), GP_HISTORY. Space-Track asks that each object's history is
downloaded once and then stored by the user ("store it on your own servers; do not download it
again"), with API use under 30 requests/minute and 300/hour. So:
  * the history lives in a store (data/sat_history/store.json.gz), kept between CI runs as a
    GitHub release asset (see .github/workflows/sat-history.yml);
  * `backfill` fetches, for one 2-day window per sampled week, every element set issued in that
    window (all objects at once; only catalog objects are kept). Weeks are sampled weekly from
    2019 (the Starlink era) and every 4th week before, newest first; each window is fetched once
    (the store records which), paced at one request every 3 s and at most --max-requests per run.
    One small window per week instead of whole per-object histories keeps the total download
    to a few GB, which is what the snapshots need anyway;
  * `update` adds the current catalog's element sets, so the history keeps growing without asking
    Space-Track again;
  * `snapshots` writes the files the site loads.
Credentials come only from the SPACETRACK_IDENTITY / SPACETRACK_PASSWORD environment variables
and are never printed.

Store (gzip JSON): {"version": 1, "windows": [week…], "objects": {"norad": [[jd, n, e, i, raan,
argp, M, bstar, ndot], …]}} — angles in degrees, n in rev/day, sorted by epoch, thinned to one
element set per week (LEO, n > 11.25 rev/day) or per 4 weeks (higher orbits).

Snapshots (public/data/satellites/history/):
  manifest.json      {"version", "generated", "j0", "weeks": [w…], "source"}
  w{w}.bin           gzip; 'SH01' | u32 count | f64 week-middle JD (UTC) | per object: u32 norad,
                     f32 epoch − middle (days), f32 n, e, i, raan, argp, M, bstar, ndot   (40 bytes)
  Week w covers JD [j0 + 7w, j0 + 7w + 7), j0 = 2440591.5 (Monday 1970-01-05 00:00 UTC). An object is
  in a week's snapshot if it has an element set within its validity window of the week's middle.

Usage:
  python3 tools/build_sat_history.py backfill [--max-requests 200]
  python3 tools/build_sat_history.py update [--catalog PATH_OR_URL]
  python3 tools/build_sat_history.py snapshots
  python3 tools/build_sat_history.py status [--json data/sat_history/status.json]

Python >= 3.9, standard library only.
"""
from __future__ import annotations

import argparse
import gzip
import http.cookiejar
import io
import json
import math
import os
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STORE = ROOT / "data" / "sat_history" / "store.json.gz"
CATALOG = ROOT / "public" / "data" / "satellites" / "catalog.json.gz"
OUT_DIR = ROOT / "public" / "data" / "satellites" / "history"
USER_AGENT = "planetarium-data-pipeline/0.1"

ST_BASE = "https://www.space-track.org"
ST_FIELDS = [
    "NORAD_CAT_ID", "EPOCH", "MEAN_MOTION", "ECCENTRICITY", "INCLINATION", "RA_OF_ASC_NODE",
    "ARG_OF_PERICENTER", "MEAN_ANOMALY", "BSTAR", "MEAN_MOTION_DOT",
]
REQUEST_INTERVAL_S = 3.0  # 20 requests/minute, under Space-Track's 30/minute

J0 = 2440591.5  # Monday 1970-01-05 00:00 UTC: week 0
UNIX_EPOCH_JD = 2440587.5
LEO_MEAN_MOTION = 11.25  # rev/day (period < 128 min)
EARTH_RADIUS_KM = 6378.135
MU_EARTH = 398600.4418


# --- Element helpers --------------------------------------------------------------------------

def epoch_to_jd(epoch: str) -> float:
    """'2026-12-18T04:33:01.892736' (UTC) → Julian date."""
    dt = datetime.fromisoformat(epoch.replace("Z", "")).replace(tzinfo=timezone.utc)
    return dt.timestamp() / 86400.0 + UNIX_EPOCH_JD


def perigee_km(n_rev_day: float, e: float) -> float:
    n = n_rev_day * 2 * math.pi / 86400.0
    a = (MU_EARTH / (n * n)) ** (1 / 3)
    return a * (1 - e) - EARTH_RADIUS_KM


def validity_days(n_rev_day: float, e: float) -> float:
    """How far from its epoch an element set is trusted (keep in sync with the app's worker)."""
    p = perigee_km(n_rev_day, e)
    return 30.0 if p < 600 else 90.0 if p < 2000 else 365.0


def bucket(jd: float, n_rev_day: float) -> int:
    week = math.floor((jd - J0) / 7)
    return week if n_rev_day > LEO_MEAN_MOTION else math.floor(week / 4)


def bucket_mid(b: int, n_rev_day: float) -> float:
    return J0 + (7 * b + 3.5 if n_rev_day > LEO_MEAN_MOTION else 28 * b + 14)


def row_from_omm(o: dict) -> list[float] | None:
    try:
        return [
            round(epoch_to_jd(o["EPOCH"]), 6),
            float(o["MEAN_MOTION"]), float(o["ECCENTRICITY"]), float(o["INCLINATION"]),
            float(o["RA_OF_ASC_NODE"]), float(o["ARG_OF_PERICENTER"]), float(o["MEAN_ANOMALY"]),
            float(o["BSTAR"]), float(o.get("MEAN_MOTION_DOT") or 0.0),
        ]
    except (KeyError, TypeError, ValueError):
        return None


def thin(rows: list[list[float]]) -> list[list[float]]:
    """One element set per bucket (the one nearest the bucket's middle), sorted by epoch."""
    best: dict[int, list[float]] = {}
    for r in rows:
        if not (r[1] > 0 and 0 <= r[2] < 1):
            continue
        b = bucket(r[0], r[1])
        cur = best.get(b)
        mid = bucket_mid(b, r[1])
        if cur is None or abs(r[0] - mid) < abs(cur[0] - mid):
            best[b] = r
    return sorted(best.values(), key=lambda r: r[0])


# --- Store ------------------------------------------------------------------------------------

def load_store(path: Path | None = None) -> dict:
    path = path or STORE
    if path.exists():
        with gzip.open(path, "rt", encoding="utf-8") as f:
            store = json.load(f)
        if store.get("version") == 1:
            store.setdefault("windows", [])
            store.pop("backfilled", None)
            return store
    return {"version": 1, "windows": [], "objects": {}}


def save_store(store: dict, path: Path | None = None) -> None:
    path = path or STORE
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", compresslevel=6, mtime=0) as g:
        g.write(json.dumps(store, separators=(",", ":")).encode("utf-8"))
    tmp.write_bytes(buf.getvalue())
    tmp.replace(path)  # atomic: an interrupted run never leaves a half-written store


def merge(store: dict, norad: int, rows: list[list[float]]) -> None:
    key = str(norad)
    store["objects"][key] = thin(store["objects"].get(key, []) + rows)


def load_catalog(src: str) -> list[dict]:
    if src.startswith("http"):
        req = urllib.request.Request(src, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=300) as resp:
            data = resp.read()
    else:
        data = Path(src).read_bytes()
    if data[:2] == b"\x1f\x8b":
        data = gzip.decompress(data)
    return json.loads(data)["objects"]


# --- Space-Track ------------------------------------------------------------------------------

class SpaceTrack:
    """Minimal Space-Track session: cookie login, paced GET queries. Never prints credentials."""

    def __init__(self, identity: str, password: str):
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        self.opener.addheaders = [("User-Agent", USER_AGENT)]
        self.last = 0.0
        self.requests = 0
        body = urllib.parse.urlencode({"identity": identity, "password": password}).encode()
        with self.opener.open(f"{ST_BASE}/ajaxauth/login", body, timeout=120) as resp:
            text = resp.read().decode("utf-8", "replace")
        if '"Login":"Failed"' in text.replace(" ", "") or not any(c.name for c in self.jar):
            raise SystemExit("Space-Track login failed (check the SPACETRACK_IDENTITY / SPACETRACK_PASSWORD secrets).")

    def get_json(self, path: str) -> list:
        wait = self.last + REQUEST_INTERVAL_S - time.time()
        if wait > 0:
            time.sleep(wait)
        self.last = time.time()
        self.requests += 1
        url = f"{ST_BASE}{path}"
        for attempt in range(3):
            try:
                with self.opener.open(url, timeout=600) as resp:
                    return json.loads(resp.read())
            except urllib.error.HTTPError as exc:
                if exc.code in (429, 500, 502, 503) and attempt < 2:
                    time.sleep(60 * (attempt + 1))  # back off well beyond the rate window
                    continue
                raise
        return []

    def logout(self) -> None:
        try:
            self.opener.open(f"{ST_BASE}/ajaxauth/logout", timeout=60).read()
        except Exception:  # noqa: BLE001 - logging out is best effort
            pass


STARLINK_ERA_JD = 2458484.5  # 2019-01-01: weekly sampling from here, every 4th week before
FIRST_JD = 2436115.5  # 1957-10-04, Sputnik 1


def jd_to_date(jd: float) -> str:
    return datetime.fromtimestamp((jd - UNIX_EPOCH_JD) * 86400.0, tz=timezone.utc).strftime("%Y-%m-%d")


def window_path(week: int) -> str:
    """All element sets issued Wednesday 00:00 – Friday 00:00 UTC of `week` (centred on the week's middle)."""
    start = J0 + 7 * week + 2  # Wednesday
    q = "/".join([
        "/basicspacedata/query/class/gp_history",
        "EPOCH", f"{jd_to_date(start)}--{jd_to_date(start + 2)}",
        "orderby", urllib.parse.quote("NORAD_CAT_ID asc"),
        "predicates", ",".join(ST_FIELDS),
        "format", "json",
    ])
    return q


def sample_weeks(now_jd: float, done: set[int]) -> list[int]:
    """Weeks still to fetch, newest first. The current and previous week are left to the catalog
    (Space-Track asks that GP_HISTORY isn't used for current elements)."""
    last = math.floor((now_jd - J0) / 7) - 2
    era = math.floor((STARLINK_ERA_JD - J0) / 7)
    first = math.floor((FIRST_JD - J0) / 7)
    return [w for w in range(last, first - 1, -1) if (w >= era or w % 4 == 0) and w not in done]


def cmd_backfill(args: argparse.Namespace) -> None:
    identity, password = os.environ.get("SPACETRACK_IDENTITY"), os.environ.get("SPACETRACK_PASSWORD")
    if not identity or not password:
        print("backfill: SPACETRACK_IDENTITY / SPACETRACK_PASSWORD not set; skipping.")
        return
    store = load_store()
    done = set(store["windows"])
    todo = sample_weeks(time.time() / 86400.0 + UNIX_EPOCH_JD, done)
    if not todo:
        print("backfill: every sampled week is in the store.")
        return
    wanted = {int(o["NORAD_CAT_ID"]) for o in load_catalog(args.catalog)}
    print(f"backfill: {len(todo):,} weeks to go; this run fetches up to {args.max_requests}")
    st = SpaceTrack(identity, password)
    weeks = sets = 0
    try:
        for w in todo[: args.max_requests]:
            rows_by_id: dict[int, list[list[float]]] = {}
            for rec in st.get_json(window_path(w)):
                nid = int(rec.get("NORAD_CAT_ID") or 0)
                r = row_from_omm(rec) if nid in wanted else None
                if r is not None:
                    rows_by_id.setdefault(nid, []).append(r)
            for nid, rows in rows_by_id.items():
                merge(store, nid, rows)
                sets += len(rows)
            done.add(w)
            store["windows"] = sorted(done)
            weeks += 1
            if weeks % 10 == 0 or weeks == len(todo):
                save_store(store)  # regularly: an interrupted run keeps most of its progress
        save_store(store)
    finally:
        st.logout()
    left = len(todo) - weeks
    print(f"backfill: {weeks} weeks ({sets:,} element sets kept) in {st.requests} requests; {left:,} weeks left")
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as f:
            f.write(f"remaining={left}\nfinished={'true' if left == 0 and weeks > 0 else 'false'}\n")


def cmd_update(args: argparse.Namespace) -> None:
    store = load_store()
    added = 0
    for o in load_catalog(args.catalog):
        r = row_from_omm(o)
        if r is not None:
            merge(store, int(o["NORAD_CAT_ID"]), [r])
            added += 1
    save_store(store)
    print(f"update: merged {added:,} current element sets")


def cmd_snapshots(_args: argparse.Namespace) -> None:
    store = load_store()
    objs = {int(k): v for k, v in store["objects"].items() if v}
    if not objs:
        print("snapshots: store is empty; nothing to write")
        return
    # Per object, walk only the weeks it could appear in (its epochs ± validity), choosing the
    # element set nearest each week's middle; collect records per week.
    per_week: dict[int, bytearray] = {}
    counts: dict[int, int] = {}
    for nid, rows in objs.items():
        span = max(validity_days(r[1], r[2]) for r in rows)
        w_start = math.floor((rows[0][0] - span - J0) / 7)
        w_end = math.floor((rows[-1][0] + span - J0) / 7)
        c = 0
        for w in range(w_start, w_end + 1):
            mid = J0 + 7 * w + 3.5
            while c + 1 < len(rows) and abs(rows[c + 1][0] - mid) <= abs(rows[c][0] - mid):
                c += 1
            r = rows[c]
            if abs(r[0] - mid) > validity_days(r[1], r[2]):
                continue
            per_week.setdefault(w, bytearray()).extend(struct.pack("<I9f", nid, r[0] - mid, *r[1:]))
            counts[w] = counts.get(w, 0) + 1
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for old in OUT_DIR.glob("w*.bin"):
        old.unlink()
    weeks, total = sorted(per_week), 0
    for w in weeks:
        mid = J0 + 7 * w + 3.5
        data = b"SH01" + struct.pack("<Id", counts[w], mid) + bytes(per_week[w])
        buf = io.BytesIO()
        with gzip.GzipFile(fileobj=buf, mode="wb", compresslevel=9, mtime=0) as g:
            g.write(data)
        (OUT_DIR / f"w{w}.bin").write_bytes(buf.getvalue())
        total += len(buf.getvalue())
    manifest = {
        "version": 1,
        "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": "Space-Track.org (USSPACECOM), GP history; current sets from CelesTrak",
        "j0": J0,
        "weeks": weeks,
        "objects": len(objs),
        "windows": len(store["windows"]),
    }
    (OUT_DIR / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":")), encoding="utf-8")
    print(f"snapshots: {len(weeks):,} weeks, {len(objs):,} objects, {total / 1e6:.1f} MB")


def cmd_status(args: argparse.Namespace) -> None:
    store = load_store()
    sets = sum(len(v) for v in store["objects"].values())
    left = len(sample_weeks(time.time() / 86400.0 + UNIX_EPOCH_JD, set(store["windows"])))
    print(f"store: {len(store['objects']):,} objects, {sets:,} element sets, {len(store['windows']):,} weeks fetched, {left:,} to go")
    if getattr(args, "json", None):
        # Small file kept next to the store, so the workflow can see whether a backfill is pending
        # without downloading the store.
        Path(args.json).write_text(json.dumps({
            "remaining": left, "windows": len(store["windows"]), "objects": len(store["objects"]),
            "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }), encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("backfill")
    b.add_argument("--max-requests", type=int, default=200, help="requests this run (Space-Track: < 300/hour)")
    b.add_argument("--catalog", default=str(CATALOG))
    u = sub.add_parser("update")
    u.add_argument("--catalog", default=str(CATALOG))
    sub.add_parser("snapshots")
    stp = sub.add_parser("status")
    stp.add_argument("--json", help="also write a small status file here")
    args = ap.parse_args()
    {"backfill": cmd_backfill, "update": cmd_update, "snapshots": cmd_snapshots, "status": cmd_status}[args.cmd](args)


if __name__ == "__main__":
    main()
