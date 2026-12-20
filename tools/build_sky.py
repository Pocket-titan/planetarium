#!/usr/bin/env python3
"""
Build the background sky: real stars and the Milky Way.

Sources
  Stars:     Hipparcos, the New Reduction (van Leeuwen 2007; ESA), VizieR catalogue I/311/hip2,
             every star with Hp < 8.5 (~57k). Queried from the VizieR service (CDS, Strasbourg;
             Harvard mirror).
  Milky Way: NASA/Goddard Space Flight Center Scientific Visualization Studio, "Deep Star Maps
             2020" (Ernie Wright), milkyway_2020_4k.exr: the Milky Way's diffuse light with the
             point stars removed, from Hipparcos-2, Tycho-2 and Gaia DR2; plate carrée in ICRF
             right ascension / declination, 0h at the centre, RA increasing to the left.

Output (committed; the sky doesn't change):
  public/sky/stars.bin      'STR1' | u32 count | per star: i16 x, y, z (unit vector in the J2000
                            ecliptic frame, × 32767) | u8 magnitude ((Hp + 2) × 20) | u8 B−V
                            ((B−V + 0.5) × 100, 255 = unknown); brightest first.
  public/sky/milkyway.jpg   4096×2048 sRGB, same projection as the NASA map, stretched for display.

Usage: uv run --with numpy --with pillow --with OpenEXR python tools/build_sky.py
"""
from __future__ import annotations

import math
import struct
import urllib.request
from pathlib import Path

import numpy as np
import OpenEXR
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "sky"
OUT = ROOT / "public" / "sky"
USER_AGENT = "planetarium-data-pipeline/0.1"

HIP_URL = (
    "https://vizier.cfa.harvard.edu/viz-bin/asu-tsv?-source=I/311/hip2"
    "&-out=HIP&-out=RArad&-out=DErad&-out=Hpmag&-out=B-V&Hpmag=%3C8.5&-out.max=unlimited"
)
MW_URL = "https://assets.science.nasa.gov/content/dam/science/cds/svs/a000000/a004800/a004851/milkyway_2020_4k.exr"

EPS = math.radians(23.4392911)  # J2000 obliquity (IAU 1976), as in the rest of the app


def download(url: str, path: Path) -> Path:
    if not path.exists():
        RAW.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=600) as resp:
            path.write_bytes(resp.read())
        print(f"downloaded {path.name}: {path.stat().st_size / 1e6:.1f} MB")
    return path


def equatorial_to_ecliptic(ra: np.ndarray, dec: np.ndarray) -> np.ndarray:
    x = np.cos(dec) * np.cos(ra)
    y = np.cos(dec) * np.sin(ra)
    z = np.sin(dec)
    c, s = math.cos(EPS), math.sin(EPS)
    return np.stack([x, c * y + s * z, -s * y + c * z], axis=1)


def build_stars() -> None:
    rows = []
    for line in download(HIP_URL, RAW / "hip2.tsv").read_text().splitlines():
        if not line or line.startswith("#"):
            continue
        parts = line.split("\t")
        if len(parts) < 5:
            continue
        try:
            ra, dec, hp = float(parts[1]), float(parts[2]), float(parts[3])
        except ValueError:
            continue  # header / units / separator lines
        bv = float(parts[4]) if parts[4].strip() else None
        rows.append((hp, ra, dec, bv))
    rows.sort()
    hp = np.array([r[0] for r in rows])
    ra = np.radians([r[1] for r in rows])
    dec = np.radians([r[2] for r in rows])
    xyz = np.round(equatorial_to_ecliptic(ra, dec) * 32767).astype("<i2")
    mag = np.clip(np.round((hp + 2) * 20), 0, 254).astype(np.uint8)
    bv = np.array([255 if r[3] is None else min(254, max(0, round((r[3] + 0.5) * 100))) for r in rows], dtype=np.uint8)
    rec = np.zeros(len(rows), dtype=[("xyz", "<i2", 3), ("mag", "u1"), ("bv", "u1")])
    rec["xyz"], rec["mag"], rec["bv"] = xyz, mag, bv
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "stars.bin").write_bytes(b"STR1" + struct.pack("<I", len(rows)) + rec.tobytes())
    print(f"stars: {len(rows):,} (Hp {hp.min():.2f} … {hp.max():.2f}), {(OUT / 'stars.bin').stat().st_size / 1e3:.0f} kB")


def build_milky_way() -> None:
    exr = OpenEXR.File(str(download(MW_URL, RAW / "milkyway_2020_4k.exr")))
    channels = exr.channels()
    if "RGB" in channels:
        rgb = np.asarray(channels["RGB"].pixels, dtype=np.float32)
    else:
        rgb = np.stack([np.asarray(channels[c].pixels, dtype=np.float32) for c in ("R", "G", "B")], axis=-1)
    rgb = np.nan_to_num(np.maximum(rgb, 0))
    W = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    lum = rgb @ W
    # Display stretch, final on screen (the sky shader draws it at intensity 1):
    # - White balance: the source's disc is strongly red (old stars, dust reddening). Gains bring
    #   the bright disc (90–99.9th percentile) to a near-neutral, faintly warm white.
    # - Colour fades out in the dim parts: reddened lane edges at low brightness otherwise read as
    #   brown. Full saturation (0.4 of the white-balanced colour) only in the bright core.
    # - A soft toe removes the grainy all-sky glow; a mild asinh curve (k = 4) keeps the core's
    #   structure instead of flattening it, with the brightest part at ~92% white.
    a, b = np.percentile(lum, [90, 99.9])
    m = (lum >= a) & (lum < b)
    mean = rgb[m].mean(0)
    gains = np.array([1.06, 1.0, 0.92], dtype=np.float32) / (mean / (mean @ W))
    rgb = rgb * gains
    l = np.maximum(rgb @ W, 1e-12)
    toe = float(np.percentile(l, 55))
    white = float(np.percentile(l, 99.95))
    lt = np.maximum(l - toe, 0) + toe * np.clip(l / toe, 0, 1) ** 3 * 0.15  # soft toe
    k, peak, sat = 4.0, 0.92, 0.4
    y = np.arcsinh(lt / white * k) / np.arcsinh(k) * peak
    chroma = rgb / l[..., None]
    s = sat * np.clip(y / peak, 0, 1) ** 0.7
    out = y[..., None] * (1 + (chroma - 1) * s[..., None])
    img = Image.fromarray((np.clip(out, 0, 1) * 255).round().astype(np.uint8), "RGB")
    OUT.mkdir(parents=True, exist_ok=True)
    img.save(OUT / "milkyway.jpg", quality=86, optimize=True, progressive=True)
    print(f"milky way: {img.size[0]}×{img.size[1]}, {(OUT / 'milkyway.jpg').stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    build_stars()
    build_milky_way()
