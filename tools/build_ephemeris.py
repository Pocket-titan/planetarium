#!/usr/bin/env python3
"""
Build browser ephemeris chunks from JPL DE440 (https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/planets/).

DE440 stores Chebyshev coefficients tuned for millimetre precision (~10 MB per century). For a
visualisation, kilometre precision is plenty, so this script *re-fits* Chebyshev polynomials to
a tolerance (default 0.5 km), choosing per body the (degree, interval) pair with the fewest
coefficients per day. Positions are relative to the solar-system barycentre (the client subtracts
the Sun), except Earth and Moon which are relative to the Earth–Moon barycentre; fitting the Sun
separately keeps its short-period wobble out of the outer planets, which then get long intervals.
J2000 mean ecliptic, km, time argument TDB seconds past J2000, in 100-year chunks loaded on demand.

The SPK/DAF reader is a small pure-Python implementation of type-2 segments (no SPICE needed).

Output (public/data/ephemeris/):
  manifest.json       bodies (interval length, coefficient count, grid origin), chunk table
  de440_NNNN.bin      little-endian float64 coefficients: per body, per record, [x0..xn, y0..yn, z0..zn]

Usage:
  python3 tools/build_ephemeris.py [--kernel data/raw/naif/de440.bsp] [--tol-km 0.5]

Python >= 3.9, standard library only. Takes a few minutes.
"""
from __future__ import annotations

import argparse
import json
import math
import mmap
import struct
import time
import urllib.request
from array import array
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "data" / "ephemeris"
DAY = 86400.0
J2000_JD = 2451545.0
CHUNK_YEARS = 100
# Mean obliquity of the ecliptic at J2000 (IAU 1976, 84381.448″), as used for DE "ecliptic J2000".
EPS = math.radians(84381.448 / 3600)
CE, SE = math.cos(EPS), math.sin(EPS)


class SPK:
    """Minimal DAF/SPK reader for type-2 (Chebyshev position) segments, little-endian files."""

    def __init__(self, path: Path):
        self.f = open(path, "rb")
        self.m = mmap.mmap(self.f.fileno(), 0, access=mmap.ACCESS_READ)
        locidw = self.m[0:8].decode()
        if not locidw.startswith("DAF/SPK"):
            raise ValueError(f"not an SPK file: {locidw!r}")
        if self.m[88:96].decode() != "LTL-IEEE":
            raise ValueError("only little-endian kernels are supported")
        nd, ni = struct.unpack_from("<ii", self.m, 8)
        fward = struct.unpack_from("<i", self.m, 76)[0]
        if (nd, ni) != (2, 6):
            raise ValueError(f"unexpected ND/NI {nd}/{ni}")
        ss = nd + (ni + 1) // 2
        self.segments: dict[tuple[int, int], list[dict]] = {}
        rec = fward
        while rec:
            base = (rec - 1) * 1024
            nxt, _prev, nsum = struct.unpack_from("<ddd", self.m, base)
            for k in range(int(nsum)):
                off = base + 24 + k * ss * 8
                et0, et1 = struct.unpack_from("<dd", self.m, off)
                target, center, _frame, typ, start, end = struct.unpack_from("<6i", self.m, off + 16)
                if typ != 2:
                    continue
                init, intlen, rsize, n = struct.unpack_from("<dddd", self.m, (end - 4) * 8)
                self.segments.setdefault((target, center), []).append(
                    {"et0": et0, "et1": et1, "start": start, "init": init, "intlen": intlen,
                     "rsize": int(rsize), "n": int(n), "ncoef": (int(rsize) - 2) // 3}
                )
            rec = int(nxt)

    def span(self, target: int, center: int) -> tuple[float, float]:
        segs = self.segments[(target, center)]
        return min(s["et0"] for s in segs), max(s["et1"] for s in segs)

    def pos(self, target: int, center: int, et: float) -> tuple[float, float, float]:
        for s in self.segments[(target, center)]:
            if s["et0"] <= et <= s["et1"]:
                break
        else:
            raise ValueError(f"{target}/{center}: no data at ET {et}")
        idx = min(int((et - s["init"]) // s["intlen"]), s["n"] - 1)
        off = (s["start"] - 1 + idx * s["rsize"]) * 8
        mid, radius = struct.unpack_from("<dd", self.m, off)
        nc = s["ncoef"]
        coef = struct.unpack_from(f"<{3 * nc}d", self.m, off + 16)
        tau = (et - mid) / radius
        return tuple(clenshaw(coef[c * nc:(c + 1) * nc], tau) for c in range(3))  # type: ignore[return-value]


def clenshaw(c, x: float) -> float:
    b1 = b2 = 0.0
    x2 = 2.0 * x
    for k in range(len(c) - 1, 0, -1):
        b1, b2 = x2 * b1 - b2 + c[k], b1
    return x * b1 - b2 + c[0]


def to_ecliptic(v):
    x, y, z = v
    return (x, CE * y + SE * z, -SE * y + CE * z)


def add(a, b):
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def body_functions(spk: SPK):
    """Barycentric (or EMB-relative) ecliptic position functions of ET (TDB s past J2000)."""
    planet = lambda bary, center_id: (lambda t: to_ecliptic(add(spk.pos(bary, 0, t), spk.pos(center_id, bary, t))))  # noqa: E731
    bary = lambda b: (lambda t: to_ecliptic(spk.pos(b, 0, t)))  # noqa: E731
    return {
        "sun": bary(10),
        "mercury": planet(1, 199),
        "venus": planet(2, 299),
        "emb": bary(3),
        "earth_emb": lambda t: to_ecliptic(spk.pos(399, 3, t)),
        "moon_emb": lambda t: to_ecliptic(spk.pos(301, 3, t)),
        "mars": bary(4),
        "jupiter": bary(5),
        "saturn": bary(6),
        "uranus": bary(7),
        "neptune": bary(8),
        "pluto_bary": bary(9),
    }


def fit(fn, a: float, b: float, deg: int):
    """Chebyshev coefficients of degree `deg` for fn on [a, b] (interpolation at Chebyshev nodes)."""
    n = deg + 1
    nodes = [math.cos(math.pi * (k + 0.5) / n) for k in range(n)]
    half, mid = (b - a) / 2, (a + b) / 2
    vals = [fn(mid + half * x) for x in nodes]
    coefs = []
    for comp in range(3):
        cs = []
        for j in range(n):
            s = sum(vals[k][comp] * math.cos(math.pi * j * (k + 0.5) / n) for k in range(n))
            cs.append(s * (1.0 if j else 0.5) * 2.0 / n)
        coefs.append(cs)
    return coefs


def max_error(fn, coefs, a: float, b: float, checks: int) -> float:
    half, mid = (b - a) / 2, (a + b) / 2
    worst = 0.0
    for k in range(checks + 1):
        x = -1.0 + 2.0 * k / checks
        truth = fn(mid + half * x)
        approx = [clenshaw(coefs[c], x) for c in range(3)]
        worst = max(worst, math.dist(truth, approx))
    return worst


DEGREES = (9, 13, 17, 21, 25)


def choose_fit(fn, t0: float, t1: float, tol: float) -> tuple[int, float]:
    """(degree, interval) with the fewest coefficients per day whose sample fits stay under 0.6·tol."""
    best: tuple[float, int, float] | None = None
    for deg in DEGREES:
        good = None
        for p in range(-2, 14):  # 0.25 d … 8192 d
            L = (2.0 ** p) * DAY
            if L > (t1 - t0) / 4:
                break
            starts = [t0 + (t1 - t0 - L) * k / 24 for k in range(25)]
            if all(max_error(fn, fit(fn, s, s + L, deg), s, s + L, 2 * deg) < 0.6 * tol for s in starts):
                good = L
            else:
                break
        if good:
            cost = (deg + 1) / good
            if best is None or cost < best[0]:
                best = (cost, deg, good)
    assert best, "no fit meets the tolerance"
    return best[1], best[2]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--kernel", type=Path, default=ROOT / "data" / "raw" / "naif" / "de440.bsp")
    ap.add_argument("--tol-km", type=float, default=0.5)
    args = ap.parse_args()

    if not args.kernel.exists():
        url = "https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/planets/de440.bsp"
        print(f"downloading {url} (~120 MB)…")
        args.kernel.parent.mkdir(parents=True, exist_ok=True)
        tmp = args.kernel.with_suffix(".part")
        urllib.request.urlretrieve(url, tmp)
        tmp.rename(args.kernel)
    spk = SPK(args.kernel)
    lo, hi = spk.span(301, 3)
    for key in spk.segments:
        a, b = spk.span(*key)
        lo, hi = max(lo, a), min(hi, b)
    lo += DAY  # stay clear of the very edges
    hi -= DAY
    print(f"kernel span: JD {lo / DAY + J2000_JD:.1f} – {hi / DAY + J2000_JD:.1f}")

    bodies = {}
    data: dict[str, array] = {}
    for name, fn in body_functions(spk).items():
        t0 = time.time()
        deg, L = choose_fit(fn, lo, hi, args.tol_km)
        grid0 = math.floor(lo / L) * L
        nrec = math.ceil((hi - grid0) / L)
        coeffs = array("d")
        worst = 0.0
        for k in range(nrec):
            a = grid0 + k * L
            b = a + L
            fa, fb = max(a, lo), min(b, hi)
            # Fit on the full grid interval, evaluating inside the kernel span only.
            clamp = (lambda f, lo_=fa, hi_=fb: (lambda t: f(min(max(t, lo_), hi_))))(fn)
            c = fit(clamp if (a < lo or b > hi) else fn, a, b, deg)
            if k % 7 == 0 and a >= lo and b <= hi:
                worst = max(worst, max_error(fn, c, a, b, 2 * deg))
            for comp in c:
                coeffs.extend(comp)
        bodies[name] = {"intervalDays": L / DAY, "ncoef": deg + 1, "grid0": grid0, "records": nrec, "maxErrKm": round(worst, 4)}
        data[name] = coeffs
        print(f"  {name:11s} deg={deg:2d} L={L / DAY:7.2f} d  records={nrec:6d}  max err≈{worst * 1000:7.1f} m  ({time.time() - t0:.0f}s)")

    # Chunk by calendar century in TDB seconds (≈ 36525 days).
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("de440_*.bin"):
        old.unlink()
    span_c = CHUNK_YEARS * 365.25 * DAY
    c0 = math.floor(lo / span_c) * span_c
    chunks = []
    while c0 < hi:
        c1 = c0 + span_c
        year = 2000 + round(c0 / (365.25 * DAY))
        out = array("d")
        table = {}
        for name, info in bodies.items():
            L, nc = info["intervalDays"] * DAY, info["ncoef"]
            first = max(0, math.floor((c0 - info["grid0"]) / L))
            last = min(info["records"] - 1, math.floor((c1 - info["grid0"]) / L))
            if last < first:
                continue
            per = 3 * nc
            table[name] = {"first": first, "count": last - first + 1, "offset": len(out)}
            out.extend(data[name][first * per:(last + 1) * per])
        fname = f"de440_{year:04d}.bin"
        (OUT / fname).write_bytes(out.tobytes())
        chunks.append({"file": fname, "t0": max(c0, lo), "t1": min(c1, hi), "bodies": table})
        c0 = c1

    manifest = {
        "version": 1,
        "source": "JPL DE440, re-fitted Chebyshev",
        "toleranceKm": args.tol_km,
        "frame": "J2000 mean ecliptic; solar-system barycentric, except earth_emb / moon_emb relative to the Earth–Moon barycentre",
        "timeArgument": "TDB seconds past J2000",
        "t0": lo,
        "t1": hi,
        "bodies": bodies,
        "chunks": chunks,
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    total = sum((OUT / c["file"]).stat().st_size for c in chunks)
    print(f"wrote {len(chunks)} chunks, {total / 1e6:.1f} MB total → {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
