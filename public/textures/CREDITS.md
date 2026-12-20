# Texture credits

- `earth_day.jpg` — NASA Visible Earth, "Blue Marble: Land Surface, Shallow Water, and Shaded Topography"
  (https://visibleearth.nasa.gov/view.php?id=57752). Public domain (NASA). Downloaded as a 3840×1920
  scaled copy via Wikimedia Commons (File:Land_shallow_topo_2048.jpg).

- `mercury.jpg`, `venus.jpg` (cloud tops), `moon.jpg`, `mars.jpg`, `jupiter.jpg`, `saturn.jpg` — Solar System Scope (https://www.solarsystemscope.com/textures/), 2k versions, based on NASA
  mission data. Licensed **CC BY 4.0**: attribution required ("Textures: Solar System Scope, CC BY 4.0").
  Downloaded via Wikimedia Commons (File:Solarsystemscope texture 2k *.jpg); moon, mercury and mars re-encoded
  at lower JPEG quality to keep them under ~550 kB.

- `earth_night.jpg` (city lights), `earth_clouds.jpg` (cloud cover, stored as greyscale) — Solar System Scope
  2k textures (based on NASA Black Marble / Blue Marble), **CC BY 4.0**, via Wikimedia Commons
  (File:Solarsystemscope texture 2k earth nightmap.jpg / earth clouds.jpg); re-encoded.

- `moons/*.jpg` — Caltech/JPL/USGS global mosaics from Voyager (Jupiter's, Saturn's, Uranus' moons, Triton) and
  Viking (Phobos, Deimos), 1440×720, via JPL's Solar System Simulator texture library
  (https://maps.jpl.nasa.gov/). NASA/JPL/USGS imagery. Voyager 2 saw only the southern hemispheres of the
  Uranian moons and of Triton: the unimaged parts (shown black in the source maps) were filled with each moon's
  mean tone, with a soft edge. Titan and Charon have no real global map there and keep a plain colour.

# Shape models (`public/shapes/`)

- `phobos.json`, `deimos.json` — global shape models by Ernst et al. (2023), "Stereophotoclinometry on Phobos
  and Deimos", Earth, Planets and Space 75:103, distributed by the JHU/APL Small Body Mapping Tool
  (https://sbmt.jhuapl.edu/shared-files/; Phobos v004 296 m, Deimos v002 167 m), resampled to a 5° grid of radii.

Uranus and Neptune have no texture: their cloud tops are procedural (src/scene/iceGiantShader.ts), and
their rings are drawn from published radii (src/scene/rings.ts); sources are listed in those files.

- `pluto.jpg` — New Horizons global colour map of Pluto, PIA11707 (NASA/JHUAPL/SwRI), public domain.
  Recentred to longitude 0° and resized by tools/build_pluto_texture.py; the unseen south (dark during
  the 2015 flyby) is a smooth fill, not data.
