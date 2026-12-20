"""
Pluto texture (public/textures/pluto.jpg) from the New Horizons global colour map, PIA11707
(NASA/JHUAPL/SwRI, MVIC colour, 2017): https://photojournal.jpl.nasa.gov/catalog/PIA11707
JPG: https://d2pn8kiwq2w21t.cloudfront.net/original_images/jpegPIA11707.jpg (5926×2963).

- Resized to 2048×1024 and shifted half a turn: the map has 180°E (Sputnik Planitia) in the
  middle, the app's textures have longitude 0° there.
- Near-black seams inside the imaged area are filled from their surroundings.
- South of the imaged area (in darkness during the 2015 flyby, roughly south of 30°S) the map is
  black; it is filled with the colour at the edge fading into a muted average. That part is
  invented, not observed.

Usage: uv run --with numpy --with pillow python tools/build_pluto_texture.py [path/to/PIA11707.jpg]
"""
import numpy as np
from PIL import Image, ImageFilter
import sys
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
src = sys.argv[1] if len(sys.argv) > 1 else str(ROOT / 'data' / 'raw' / 'PIA11707.jpg')
out = str(ROOT / 'public' / 'textures' / 'pluto.jpg')
im = Image.open(src).convert('RGB').resize((2048, 1024), Image.LANCZOS)
a = np.asarray(im).astype(np.float32)
h, w, _ = a.shape
# Centre longitude 0° (the map has 180°E — Sputnik Planitia — in the middle).
a = np.roll(a, w // 2, axis=1)
valid = a.max(axis=2) > 12
# Inpaint dark specks and seams inside the imaged area from their surroundings (normalised blur).
def gblur(x, r):
    k = np.exp(-0.5 * (np.arange(-3 * r, 3 * r + 1) / r) ** 2); k /= k.sum()
    x = np.apply_along_axis(lambda v: np.convolve(v, k, mode='same'), 0, x)
    return np.apply_along_axis(lambda v: np.convolve(v, k, mode='same'), 1, x)
lastraw = np.array([np.nonzero(valid[:, x])[0].max() if valid[:, x].any() else 0 for x in range(w)])
for R in (6, 18):
    dark = a.max(axis=2) < 22
    good = (~dark).astype(np.float32)
    num = np.stack([gblur(a[..., c] * good, R) for c in range(3)], 2)
    den = gblur(good, R)[..., None]
    inpaint = num / np.maximum(den, 1e-3)
    fixable = dark & (np.arange(h)[:, None] < lastraw[None, :] - 4) & (den[..., 0] > 0.15)
    a = np.where(fixable[..., None], inpaint, a)
    valid = valid | fixable
# Southern edge of the imaged area per column, a little inside to avoid the dark rim.
last = np.array([np.nonzero(valid[:, x])[0].max() if valid[:, x].any() else h // 2 for x in range(w)]) - 6
# Colour just above the edge, smoothed along longitude.
edge = np.stack([a[max(last[x] - 30, 0):last[x], x].mean(0) for x in range(w)])
k = 161
pad = np.concatenate([edge[-k:], edge, edge[:k]])
edge = np.stack([np.convolve(pad[:, c], np.ones(k) / k, mode='same')[k:-k] for c in range(3)], 1)
band = a[int(h * 0.55):int(h * 0.65)][valid[int(h * 0.55):int(h * 0.65)]].mean(0)
fill_to = band * 0.85  # unseen south: a muted average of the imaged mid-southern latitudes
y = np.arange(h)[:, None]
t = np.clip((y - last[None, :]) / (h * 0.12), 0, 1)[..., None]  # fade over ~22° of latitude
fill = edge[None, :, :] * (1 - t) + fill_to * t
mask = (y > last[None, :])[..., None]
res = np.where(mask, fill, a)
# Soften the seam between imaged and filled terrain.
blur = np.asarray(Image.fromarray(res.clip(0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(4))).astype(np.float32)
seam = (np.abs(y - last[None, :]) < 8)[..., None]
res = np.where(seam, blur, res)
Image.fromarray(res.clip(0, 255).astype(np.uint8)).save(out, quality=85, optimize=True, progressive=True)
print('ok')
