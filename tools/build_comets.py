#!/usr/bin/env python3
"""
Build the comet catalog served to the browser (NASA/JPL SBDB Query API, ~4k comets).

Comets are kept as perihelion elements (q, e, i, node, peri, tp) because many orbits are
parabolic or hyperbolic (e >= 1), where a / mean anomaly are undefined. They are few enough to
propagate on the CPU every frame.

Output: public/data/comets/comets.json.gz (gzip; the app un-gzips it in the browser)
  { epochNote, fields: [...], data: [[name, q AU, e, i°, node°, peri°, tp JD TDB, M1, K1, class], ...] }

Usage: python3 tools/build_comets.py [--refresh]
"""
from __future__ import annotations

import argparse
import gzip
import json
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "sbdb" / "comets.json.gz"
OUT = ROOT / "public" / "data" / "comets" / "comets.json.gz"
API = "https://ssd-api.jpl.nasa.gov/sbdb_query.api"
FIELDS = ["full_name", "q", "e", "i", "om", "w", "tp", "M1", "K1", "class"]


def fetch(refresh: bool) -> list[list]:
    if RAW.exists() and not refresh:
        with gzip.open(RAW, "rt", encoding="utf-8") as f:
            return json.load(f)["data"]
    params = {"fields": ",".join(FIELDS), "sb-kind": "c", "full-prec": "1"}
    req = urllib.request.Request(f"{API}?{urllib.parse.urlencode(params)}", headers={"User-Agent": "solar-system-sim-data-pipeline/0.1"})
    with urllib.request.urlopen(req, timeout=300) as resp:
        payload = json.loads(resp.read())
    if payload.get("fields") != FIELDS:
        raise RuntimeError(f"unexpected fields: {payload.get('fields')}")
    RAW.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(RAW, "wt", encoding="utf-8") as f:
        json.dump(payload, f)
    return payload["data"]


def num(s):
    try:
        return float(s) if s not in (None, "") else None
    except ValueError:
        return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--refresh", action="store_true")
    args = ap.parse_args()
    rows = fetch(args.refresh)
    out, skipped = [], 0
    for r in rows:
        name, q, e, i, om, w, tp, m1, k1, cls = r
        vals = [num(x) for x in (q, e, i, om, w, tp)]
        if None in vals or vals[0] <= 0:
            skipped += 1
            continue
        out.append([name.strip(), *vals, num(m1), num(k1), cls or "COM"])
    OUT.parent.mkdir(parents=True, exist_ok=True)
    (OUT.parent / "comets.json").unlink(missing_ok=True)  # pre-gzip output
    payload = (
        json.dumps(
            {
                "source": "NASA/JPL Small-Body Database Query API",
                "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "fields": ["name", "q", "e", "i", "node", "peri", "tp", "M1", "K1", "class"],
                "data": out,
            },
            separators=(",", ":"),
        )
    ).encode("utf-8")
    with gzip.GzipFile(OUT, "wb", compresslevel=9, mtime=0) as g:
        g.write(payload)
    print(f"built {len(out):,} comets ({skipped} skipped) → {OUT.relative_to(ROOT)} ({OUT.stat().st_size / 1e3:.0f} kB)")


if __name__ == "__main__":
    main()
