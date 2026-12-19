#!/usr/bin/env python3
"""
Build the asteroid catalog served to the browser.

Source: NASA/JPL Small-Body Database Query API (https://ssd-api.jpl.nasa.gov/doc/sbdb_query.html).
Osculating elements are heliocentric, J2000 mean ecliptic, the same frame the app uses.

Output (public/data/asteroids/):
  manifest.json          epoch, class table, list of chunks
  chunk_NNN.bin          'SSB2' | u32 count | f32[count] a (AU) | u16[count*4] (e, i, node, peri) | u16[count] M
                         | u8[count*2] (Hcode, class | composition << 4)                    — 16 bytes per object
  names_NNN.tsv.gz       gzip; one line per object: name \t H \t diameter_km \t flags (N = NEO, P = PHA)
                         \t albedo \t spectral type (e.g. "Sk (Bus)")

Composition (high nibble of the class byte; 0 = not measured, the client then uses the
compositional gradient of the belt for the orbit): from the measured spectral type (SMASSII/Bus,
else Tholen) where SBDB has one, else from the measured geometric albedo (NEOWISE/IRAS/AKARI).
See COMP_* below.

Quantisation (u16): e = q/65535; i = q/65535·π; node, peri, M = q/65536·2π. The angle step is
9.6e-5 rad, i.e. ≲ 45,000 km at 3 AU: invisible at any zoom where the belt is visible, and of the
same order as the two-body drift half a year from the epoch. a stays float32 because the mean
motion (and therefore the along-track drift over years) depends on it.

Objects are sorted by absolute magnitude H (brightest first), so the client can stream chunks
progressively. Every mean anomaly is moved to one common epoch, so the GPU only needs a single
"days since epoch" uniform.

Usage:
  python3 tools/build_asteroids.py            # download (cached in data/raw/sbdb) + build
  python3 tools/build_asteroids.py --refresh  # force re-download
  python3 tools/build_asteroids.py --limit 50000   # only fetch the first N rows (quick dev build)

Python >= 3.9, standard library only.
"""
from __future__ import annotations

import argparse
import collections
import gzip
import json
import math
import struct
import io
import sys
import time
import urllib.parse
import urllib.request
from array import array
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "data" / "raw" / "sbdb"
OUT_DIR = ROOT / "public" / "data" / "asteroids"

API = "https://ssd-api.jpl.nasa.gov/sbdb_query.api"
FIELDS = ["full_name", "a", "e", "i", "om", "w", "ma", "epoch", "H", "class", "neo", "pha", "diameter"]
PAGE_SIZE = 100_000
USER_AGENT = "planetarium-data-pipeline/0.1"

# Gaussian gravitational constant in degrees/day: n = K_DEG / a^1.5 for a massless body.
K_DEG = math.degrees(0.01720209895)

# SBDB orbit classes. Index = value stored in the binary; keep in sync with src/smallbodies/classes.ts.
CLASSES = ["AST", "IEO", "ATE", "APO", "AMO", "MCA", "IMB", "MBA", "OMB", "TJN", "CEN", "TNO", "PAA", "HYA"]
CLASS_INDEX = {c: i for i, c in enumerate(CLASSES)}

# Chunk sizes: small first chunks so the brightest objects appear immediately.
FIRST_CHUNKS = [20_000, 80_000, 150_000]
CHUNK_SIZE = 250_000

H_UNKNOWN = 255

# Composition codes (keep in sync with src/smallbodies/composition.ts).
COMP_NONE, COMP_C, COMP_S, COMP_X, COMP_E, COMP_DP, COMP_V = 0, 1, 2, 3, 4, 5, 6
PHYS_FIELDS = ["full_name", "albedo", "spec_B", "spec_T"]


def composition(spec_b: str | None, spec_t: str | None, albedo: float | None, a: float) -> int:
    """Taxonomic complex from a measured spectral type, else a coarse one from the albedo.

    Complexes as in DeMeo & Carry (2014, Nature 505:629): C (C, B, F, G), S (S, Q, A, K, L, R, O),
    X (X, M), E (E, Xe), D/P (D, P, T), V (V). Albedo alone: dark (< 0.1) is C-like, or D/P-like
    beyond 3.3 AU where dark objects are mostly D/P; 0.1-0.3 S-like; > 0.3 bright (E/V-like).
    """
    for spec in (spec_b, spec_t):
        t = (spec or "").strip().rstrip(":").upper()
        if not t:
            continue
        if t.startswith("XE") or t[0] == "E":
            return COMP_E
        c = t[0]
        if c in "CBFG":
            return COMP_C
        if c in "SQAKLRO":
            return COMP_S
        if c in "XM":
            return COMP_X
        if c in "DPT":
            return COMP_DP
        if c == "V" or c == "J":
            return COMP_V
    if albedo is not None:
        if albedo < 0.1:
            return COMP_DP if a > 3.3 else COMP_C
        if albedo < 0.3:
            return COMP_S
        return COMP_E
    return COMP_NONE


def encode_h(h: float | None) -> int:
    """H → u8 with 1/7 mag steps over −2…34.4; 255 = unknown."""
    if h is None:
        return H_UNKNOWN
    return max(0, min(254, round((h + 2.0) * 7.0)))


def q_unit(x: float) -> int:
    """[0, 1] → u16 (decoded as q / 65535)."""
    return max(0, min(65535, round(x * 65535.0)))


def q_angle(deg: float) -> int:
    """Angle in degrees → u16 (decoded as q / 65536 · 2π)."""
    return round((deg % 360.0) / 360.0 * 65536.0) % 65536


def write_gzip(path: Path, data: bytes) -> None:
    """Deterministic gzip (no timestamp), so unchanged data gives identical files."""
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", compresslevel=9, mtime=0) as g:
        g.write(data)
    path.write_bytes(buf.getvalue())


def fetch_page(index: int, refresh: bool, limit: int) -> list[list]:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    path = RAW_DIR / f"asteroids_{index:03d}.json.gz"
    if path.exists() and not refresh:
        with gzip.open(path, "rt", encoding="utf-8") as f:
            cached = json.load(f)["data"]
        # A short cached page is either the final page or a --limit build; refetch it then.
        if len(cached) >= limit:
            return cached[:limit]

    params = {
        "fields": ",".join(FIELDS),
        "sb-kind": "a",
        "full-prec": "1",
        "limit": str(limit),
        "limit-from": str(index * PAGE_SIZE),
    }
    url = f"{API}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    for attempt in range(4):
        try:
            t0 = time.time()
            with urllib.request.urlopen(req, timeout=600) as resp:
                body = resp.read()
            payload = json.loads(body)
            break
        except Exception as exc:  # noqa: BLE001 - retry any network/parse failure
            if attempt == 3:
                raise
            wait = 5 * (attempt + 1)
            print(f"  page {index}: {exc}; retrying in {wait}s", file=sys.stderr)
            time.sleep(wait)
    if payload.get("fields") != FIELDS:
        raise RuntimeError(f"unexpected fields in API response: {payload.get('fields')}")
    with gzip.open(path, "wt", encoding="utf-8") as f:
        json.dump({"fields": FIELDS, "data": payload.get("data", [])}, f)
    print(f"  page {index}: {len(payload.get('data', []))} rows in {time.time() - t0:.1f}s")
    return payload.get("data", [])


def fetch_physical(refresh: bool) -> dict[str, tuple]:
    """Albedo and spectral types, only for the ~10% of asteroids that have any (one small query)."""
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    out: dict[str, tuple] = {}
    index = 0
    while True:
        path = RAW_DIR / f"physical_{index:03d}.json.gz"
        if path.exists() and not refresh:
            with gzip.open(path, "rt", encoding="utf-8") as f:
                data = json.load(f)["data"]
        else:
            params = {
                "fields": ",".join(PHYS_FIELDS),
                "sb-kind": "a",
                "sb-cdata": json.dumps({"OR": ["albedo|DF", "spec_B|DF", "spec_T|DF"]}),
                "limit": str(PAGE_SIZE),
                "limit-from": str(index * PAGE_SIZE),
            }
            req = urllib.request.Request(f"{API}?{urllib.parse.urlencode(params)}", headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=600) as resp:
                payload = json.loads(resp.read())
            if payload.get("fields") != PHYS_FIELDS:
                raise RuntimeError(f"unexpected fields in API response: {payload.get('fields')}")
            data = payload.get("data", [])
            with gzip.open(path, "wt", encoding="utf-8") as f:
                json.dump({"fields": PHYS_FIELDS, "data": data}, f)
            print(f"  physical page {index}: {len(data)} rows")
        for name, albedo, spec_b, spec_t in data:
            out[(name or "").strip()] = (fnum(albedo), spec_b or None, spec_t or None)
        if len(data) < PAGE_SIZE:
            return out
        index += 1


def fetch_all(refresh: bool, max_rows: int | None) -> list[list]:
    rows: list[list] = []
    index = 0
    while True:
        want = PAGE_SIZE if max_rows is None else min(PAGE_SIZE, max_rows - len(rows))
        if want <= 0:
            break
        page = fetch_page(index, refresh, want)
        rows.extend(page)
        if len(page) < want:
            break
        index += 1
    return rows


def fnum(s) -> float | None:
    if s is None or s == "":
        return None
    try:
        return float(s)
    except ValueError:
        return None


def parse_row(row: list) -> dict | None:
    rec = dict(zip(FIELDS, row))
    a, e, i, om, w, ma, epoch = (fnum(rec[k]) for k in ("a", "e", "i", "om", "w", "ma", "epoch"))
    if None in (a, e, i, om, w, ma, epoch) or a <= 0 or not (0 <= e < 1):
        return None  # hyperbolic / parabolic / incomplete orbits are skipped
    flags = ("N" if rec["neo"] == "Y" else "") + ("P" if rec["pha"] == "Y" else "")
    return {
        "name": (rec["full_name"] or "").strip(),
        "a": a,
        "e": e,
        "i": i,
        "om": om,
        "w": w,
        "ma": ma,
        "epoch": epoch,
        "H": fnum(rec["H"]),
        "cls": CLASS_INDEX.get(rec["class"] or "AST", 0),
        "diameter": fnum(rec["diameter"]),
        "flags": flags,
    }


def chunk_bounds(n: int) -> list[tuple[int, int]]:
    bounds, start = [], 0
    sizes = iter(FIRST_CHUNKS)
    while start < n:
        size = next(sizes, CHUNK_SIZE)
        bounds.append((start, min(n, start + size)))
        start += size
    return bounds


def build(rows: list[list], physical: dict[str, tuple]) -> None:
    objs = [o for o in (parse_row(r) for r in rows) if o is not None]
    comp_counts = collections.Counter()
    for o in objs:
        albedo, spec_b, spec_t = physical.get(o["name"], (None, None, None))
        o["albedo"], o["spec"] = albedo, (f"{spec_b} (Bus)" if spec_b else f"{spec_t} (Tholen)" if spec_t else "")
        o["comp"] = composition(spec_b, spec_t, albedo, o["a"])
        comp_counts[o["comp"]] += 1
    skipped = len(rows) - len(objs)
    epoch_ref = collections.Counter(o["epoch"] for o in objs).most_common(1)[0][0]
    objs.sort(key=lambda o: (o["H"] if o["H"] is not None else 99.0))

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for old in OUT_DIR.glob("chunk_*.bin"):
        old.unlink()
    for pattern in ("names_*.tsv", "names_*.tsv.gz"):
        for old in OUT_DIR.glob(pattern):
            old.unlink()

    chunks = []
    class_counts = [0] * len(CLASSES)
    for k, (lo, hi) in enumerate(chunk_bounds(len(objs))):
        part = objs[lo:hi]
        semi = array("f")
        quant = array("H")
        mean = array("H")
        meta = bytearray()
        names = []
        for o in part:
            n_deg = K_DEG / o["a"] ** 1.5
            m_ref = (o["ma"] + n_deg * (epoch_ref - o["epoch"])) % 360.0
            semi.append(o["a"])
            quant.extend((q_unit(o["e"]), q_unit(o["i"] / 180.0), q_angle(o["om"]), q_angle(o["w"])))
            mean.append(q_angle(m_ref))
            meta += bytes((encode_h(o["H"]), o["cls"] | (o["comp"] << 4)))
            class_counts[o["cls"]] += 1
            h = "" if o["H"] is None else f"{o['H']:g}"
            d = "" if o["diameter"] is None else f"{o['diameter']:g}"
            alb = "" if o["albedo"] is None else f"{o['albedo']:g}"
            names.append(f"{o['name']}\t{h}\t{d}\t{o['flags']}\t{alb}\t{o['spec']}")
        if sys.byteorder != "little":
            for arr in (semi, quant, mean):
                arr.byteswap()
        bin_name, names_name = f"chunk_{k:03d}.bin", f"names_{k:03d}.tsv.gz"
        with open(OUT_DIR / bin_name, "wb") as f:
            f.write(b"SSB2")
            f.write(struct.pack("<I", len(part)))
            f.write(semi.tobytes())
            f.write(quant.tobytes())
            f.write(mean.tobytes())
            f.write(bytes(meta))
        write_gzip(OUT_DIR / names_name, ("\n".join(names) + "\n").encode("utf-8"))
        max_h = max((o["H"] for o in part if o["H"] is not None), default=None)
        chunks.append({"file": bin_name, "names": names_name, "count": len(part), "start": lo, "maxH": max_h})

    manifest = {
        "version": 2,
        "source": "NASA/JPL Small-Body Database Query API",
        "generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "frame": "heliocentric J2000 ecliptic",
        "epochJdTdb": epoch_ref,
        "count": len(objs),
        "classes": [{"code": c, "count": class_counts[i]} for i, c in enumerate(CLASSES)],
        "chunks": chunks,
    }
    (OUT_DIR / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    size_mb = sum((OUT_DIR / c["file"]).stat().st_size for c in chunks) / 1e6
    names_mb = sum((OUT_DIR / c["names"]).stat().st_size for c in chunks) / 1e6
    print(f"built {len(objs):,} asteroids ({skipped:,} skipped) in {len(chunks)} chunks, "
          f"{size_mb:.1f} MB binary + {names_mb:.1f} MB names")
    print(f"common epoch JD {epoch_ref} TDB")
    print("composition codes:", dict(sorted(comp_counts.items())))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--refresh", action="store_true", help="re-download even if cached")
    ap.add_argument("--limit", type=int, default=None, help="only use the first N rows")
    args = ap.parse_args()
    print("fetching SBDB asteroid elements…")
    rows = fetch_all(args.refresh, args.limit)
    print("fetching albedos and spectral types…")
    physical = fetch_physical(args.refresh)
    print(f"fetched {len(rows):,} rows, physical data for {len(physical):,}; building…")
    build(rows, physical)


if __name__ == "__main__":
    main()
